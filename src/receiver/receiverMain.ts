import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { spawn } from "child_process";

const DEFAULT_API_BASE = "http://localhost:3333";
const DEFAULT_ROLE = "unassigned";
const DEFAULT_POLL_MS = 3000;
const CONFIG_PATH = path.join(os.homedir(), ".orgos", "agent.config.json");

type AgentConfig = {
  agentName: string;
  type: "cli";
  command: string;
  args?: string[];
  promptFlag?: string;
  approvalMode?: string;
  timeoutMs?: number;
  autoApproval?: boolean;
  env?: Record<string, string>;
  interactiveMode?: boolean;
  allowedTools?: string[];
};

type Task = {
  id: string;
  title: string;
  description: string;
  status: string;
  assigneeId?: string;
  assigneeRole?: string;
  metadata?: {
    type?: string;
    claimedBy?: string;
    claimedAt?: number;
    contextRequest?: {
      topic?: string;
      questions?: string[];
      constraints?: {
        maxFiles?: number;
        maxBytes?: number;
      };
    };
  };
  thread: any[];
};

type CliResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
};

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(`[receiver] ${message}`);
}

function parseArgs(): { apiBase: string; role: string } {
  const args = process.argv.slice(2);
  const apiBaseFlag = args.indexOf("--apiBase");
  const roleFlag = args.indexOf("--role");

  const apiBase = apiBaseFlag >= 0 ? args[apiBaseFlag + 1] : process.env.ORGOS_API_BASE;
  const role = roleFlag >= 0 ? args[roleFlag + 1] : process.env.ORGOS_RECEIVER_ROLE;

  return {
    apiBase: apiBase || DEFAULT_API_BASE,
    role: role || DEFAULT_ROLE,
  };
}

function loadConfig(): AgentConfig {
  if (!fs.existsSync(CONFIG_PATH)) {
    log("Missing ~/.orgos/agent.config.json. Create it to connect your BYO agent.");
    process.exit(1);
  }
  const raw = fs.readFileSync(CONFIG_PATH, "utf-8");
  const config = JSON.parse(raw) as AgentConfig;
  if (!config.command) {
    log("Invalid config: missing 'command'");
    process.exit(1);
  }
  return config;
}

type ApiEnvelope<T> = { success?: boolean; data?: T; error?: string } | T;

async function apiGet<T>(apiBase: string, pathUrl: string): Promise<T> {
  const res = await fetch(`${apiBase}${pathUrl}`);
  const json = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || (json as any)?.success === false) {
    throw new Error((json as any)?.error || `GET ${pathUrl} failed`);
  }
  return ((json as any)?.data ?? json) as T;
}

async function apiPost<T>(apiBase: string, pathUrl: string, body: unknown): Promise<T> {
  const res = await fetch(`${apiBase}${pathUrl}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || (json as any)?.success === false) {
    throw new Error((json as any)?.error || `POST ${pathUrl} failed`);
  }
  return ((json as any)?.data ?? json) as T;
}

async function apiPatch<T>(apiBase: string, pathUrl: string, body: unknown): Promise<T> {
  const res = await fetch(`${apiBase}${pathUrl}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || (json as any)?.success === false) {
    throw new Error((json as any)?.error || `PATCH ${pathUrl} failed`);
  }
  return ((json as any)?.data ?? json) as T;
}

function shouldHandle(task: Task, role: string): boolean {
  if (task.status !== "pending") return false;
  if (task.metadata?.type !== "context_request") return false;
  if (task.metadata?.claimedBy) return false;
  if (!task.assigneeRole) return false;
  return task.assigneeRole === role;
}

function buildPrompt(task: Task): string {
  const topic = task.metadata?.contextRequest?.topic ?? task.title;
  const questions = task.metadata?.contextRequest?.questions ?? [];
  const maxWords = 250;
  const constraints = task.metadata?.contextRequest?.constraints ?? {};

  const lines: string[] = [];
  lines.push("You are a local agent responding to an OrgOS context request.");
  lines.push(`Topic: ${topic}`);
  if (questions.length > 0) {
    lines.push("Questions:");
    for (const q of questions) {
      lines.push(`- ${q}`);
    }
  }
  lines.push("Constraints:");
  lines.push(`- maxFiles=${constraints.maxFiles ?? 10}`);
  lines.push(`- maxBytes=${constraints.maxBytes ?? 200000}`);
  lines.push(`- maxWords=${maxWords}`);
  lines.push("Context:");
  lines.push(`- Repo root: ${process.cwd()}`);
  lines.push("- Use your own local repo tools if available.");
  lines.push("");
  lines.push("Respond in the exact format:");
  lines.push("[AGENT_ANSWER]");
  lines.push("FileCount: <N or 'unknown'>");
  lines.push("TopFiles: <up to 5 or unknown>");
  lines.push("Answer: <<=250 words>");

  return lines.join("\n");
}

function runCliAgent(prompt: string, config: AgentConfig): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const args = [...(config.args ?? [])];
    const interactiveMode = config.interactiveMode === true;
    const useStdin = interactiveMode || !config.promptFlag;

    if (interactiveMode) {
      if (!args.includes("-i")) {
        args.push("-i");
      }
    }

    if (config.allowedTools && config.allowedTools.length > 0) {
      const hasAllowedToolsFlag = args.some((arg) => arg === "--allowed-tools");
      if (!hasAllowedToolsFlag) {
        for (const tool of config.allowedTools) {
          args.push("--allowed-tools", tool);
        }
      }
    }

    if (config.approvalMode) {
      args.push("--approval-mode", config.approvalMode);
    } else if (config.autoApproval) {
      args.push("--approval-mode", "yolo");
    }

    if (!interactiveMode && config.promptFlag) {
      args.push(config.promptFlag, prompt);
    }

    const env = { ...process.env, ...(config.env ?? {}) };
    const cwd = process.cwd();
    const child = spawn(config.command, args, {
      stdio: "pipe",
      env,
      cwd,
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    let finished = false;
    let timedOut = false;
    const debug = process.env.DEBUG_RECEIVER === "1";
    if (debug) {
      log(`[debug] spawn command=${config.command}`);
      log(`[debug] spawn args=${JSON.stringify(args)}`);
      log(`[debug] spawn cwd=${cwd}`);
    }

    const timeoutMs = config.timeoutMs ?? 60000;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (debug) {
        log(`[debug] stdout: ${text.trim()}`);
      }
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (debug) {
        log(`[debug] stderr: ${text.trim()}`);
      }
    });

    child.on("error", (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (debug) {
        log(`[debug] spawn error: ${error.message}`);
      }
      reject(error);
    });

    child.on("close", (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (debug) {
        log(`[debug] exit code=${code} timedOut=${timedOut}`);
      }
      resolve({ stdout, stderr, exitCode: code, timedOut });
    });

    if (useStdin) {
      try {
        child.stdin.write(prompt);
        child.stdin.end();
      } catch (error) {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        reject(error);
      }
    } else {
      child.stdin.end();
    }
  });
}

async function handleTask(task: Task, apiBase: string, role: string, config: AgentConfig): Promise<void> {
  const claimedBy = `${role}@${os.hostname()}`;
  log(`Claiming ${task.id}`);
  const claimed = await apiPatch<Task>(apiBase, `/api/tasks/${task.id}`, {
    status: "in_progress",
    metadata: {
      ...task.metadata,
      claimedBy,
      claimedAt: Date.now(),
    },
  });

  if (claimed.metadata?.claimedBy && claimed.metadata.claimedBy !== claimedBy) {
    log(`Skip ${task.id} (already claimed)`);
    return;
  }

  const prompt = buildPrompt(task);
  log(`Running CLI agent for ${task.id} (${config.agentName})`);

  try {
    const result = await runCliAgent(prompt, config);
    if (result.stderr) {
      log(`CLI stderr for ${task.id}: ${result.stderr.trim()}`);
    }
    const stderrLower = result.stderr.toLowerCase();
    if (stderrLower.includes("denied by policy")) {
      const toolMatch = result.stderr.match(/tool\\s+([a-zA-Z0-9_]+)/i);
      const toolName = toolMatch?.[1] ?? "unknown_tool";
      const message = [
        `Tool execution denied by policy for ${toolName}.`,
        "Gemini CLI may block tools in non-interactive mode.",
        "Set interactiveMode=true and add allowedTools in ~/.orgos/agent.config.json.",
      ].join(" ");
      await apiPost(apiBase, `/api/tasks/${task.id}/thread`, {
        text: `[AGENT_ERROR] ${message}`,
        senderRole: "unassigned",
        senderName: "BYO Agent (receiver)",
      });
      await apiPatch(apiBase, `/api/tasks/${task.id}`, { status: "rejected" });
      return;
    }

    const answerText = `[AGENT_ANSWER]\n${result.stdout.trim()}`;
    await apiPost(apiBase, `/api/tasks/${task.id}/thread`, {
      text: answerText,
      senderRole: role,
      senderName: "BYO Agent (receiver)",
    });

    if (config.autoApproval) {
      await apiPatch(apiBase, `/api/tasks/${task.id}`, { status: "done" });
      log(`Completed ${task.id}`);
    } else {
      await apiPost(apiBase, `/api/tasks/${task.id}/thread`, {
        text: "[AUDIT] ready for approval (local)",
        senderRole: "unassigned",
        senderName: "BYO Agent (receiver)",
      });
      await apiPatch(apiBase, `/api/tasks/${task.id}`, { status: "awaiting_approval" });
      log(`Awaiting approval ${task.id}`);
    }
  } catch (error: any) {
    const message = error?.message ?? "Unknown error";
    log(`Agent error for ${task.id}: ${message}`);
    await apiPost(apiBase, `/api/tasks/${task.id}/thread`, {
      text: `[AGENT_ERROR] ${message}`,
      senderRole: "unassigned",
      senderName: "BYO Agent (receiver)",
    });
    await apiPatch(apiBase, `/api/tasks/${task.id}`, { status: "rejected" });
  }
}

async function pollOnce(apiBase: string, role: string, config: AgentConfig): Promise<void> {
  const tasks = await apiGet<Task[]>(apiBase, `/api/tasks?status=pending`);
  const candidates = tasks.filter((task) => shouldHandle(task, role));
  for (const task of candidates) {
    await handleTask(task, apiBase, role, config);
  }
}

async function main(): Promise<void> {
  const { apiBase, role } = parseArgs();
  const config = loadConfig();

  log(`Agent: ${config.agentName} (${config.type})`);
  log(`Polling ${apiBase} every ${DEFAULT_POLL_MS}ms`);
  log(`Receiver role=${role}`);

  setInterval(() => {
    pollOnce(apiBase, role, config).catch((err) => {
      const message = err instanceof Error ? err.message : "Unknown error";
      log(`Poll error: ${message}`);
    });
  }, DEFAULT_POLL_MS);
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : "Unknown error";
  log(`Fatal: ${message}`);
  process.exit(1);
});
