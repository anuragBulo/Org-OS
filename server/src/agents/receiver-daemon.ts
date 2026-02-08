import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { runCliAgent } from "./agent-adapters/cliAdapter";

const API_BASE = process.env.ORGOS_API_BASE ?? "http://localhost:3333";
const RECEIVER_ROLE = process.env.ORGOS_RECEIVER_ROLE;
const RECEIVER_ID = process.env.ORGOS_RECEIVER_ID;
const POLL_INTERVAL_MS = Number(process.env.ORGOS_POLL_INTERVAL_MS ?? "3000");

const CONFIG_PATH = path.join(os.homedir(), ".orgos", "agent.config.json");

type Task = {
  id: string;
  title: string;
  description: string;
  status: string;
  assigneeId?: string;
  assigneeRole?: string;
  createdAt: number;
  updatedAt: number;
  thread: any[];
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
};

type AgentConfig = {
  agentName: string;
  type: "cli";
  command: string;
  args?: string[];
  timeoutMs?: number;
  autoApproval?: boolean;
};

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(`[receiver] ${message}`);
}

function loadConfig(): AgentConfig {
  if (!fs.existsSync(CONFIG_PATH)) {
    log(`Missing config at ${CONFIG_PATH}`);
    log("Create ~/.orgos/agent.config.json with contents like:");
    log("{");
    log('  "agentName": "gemini-cli",');
    log('  "type": "cli",');
    log('  "command": "gemini",');
    log('  "args": ["--model=gemini-1.5-pro"],');
    log('  "timeoutMs": 60000,');
    log('  "autoApproval": true');
    log("}");
    process.exit(1);
  }

  const raw = fs.readFileSync(CONFIG_PATH, "utf-8");
  const parsed = JSON.parse(raw) as AgentConfig;
  if (!parsed.command) {
    throw new Error("agent.config.json missing 'command'");
  }
  return parsed;
}

async function apiGet<T>(pathUrl: string): Promise<T> {
  const res = await fetch(`${API_BASE}${pathUrl}`);
  const json = await res.json();
  if (!res.ok || json?.success === false) {
    throw new Error(json?.error || `GET ${pathUrl} failed`);
  }
  return json.data as T;
}

async function apiPost<T>(pathUrl: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${pathUrl}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok || json?.success === false) {
    throw new Error(json?.error || `POST ${pathUrl} failed`);
  }
  return json.data as T;
}

async function apiPatch<T>(pathUrl: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${pathUrl}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok || json?.success === false) {
    throw new Error(json?.error || `PATCH ${pathUrl} failed`);
  }
  return json.data as T;
}

function shouldHandle(task: Task): boolean {
  if (task.status !== "pending") return false;
  if (task.metadata?.type !== "context_request") return false;
  if (task.metadata?.claimedBy) return false;

  if (RECEIVER_ID && task.assigneeId) {
    return task.assigneeId === RECEIVER_ID;
  }
  if (RECEIVER_ROLE && task.assigneeRole) {
    return task.assigneeRole === RECEIVER_ROLE;
  }
  return false;
}

function buildPrompt(task: Task): string {
  const topic = task.metadata?.contextRequest?.topic ?? task.title;
  const questions = task.metadata?.contextRequest?.questions ?? [];
  const constraints = task.metadata?.contextRequest?.constraints ?? {};
  const maxWords = 250;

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
  lines.push("TopFiles: <up to 5>" );
  lines.push("Answer: <<=250 words>");
  lines.push("");

  return lines.join("\n");
}

async function handleTask(task: Task, config: AgentConfig): Promise<void> {
  const claimedBy = RECEIVER_ID || `${RECEIVER_ROLE ?? "unknown"}@${os.hostname()}`;
  if (task.metadata?.claimedBy) return;

  log(`Claiming ${task.id}`);
  const claimed = await apiPatch<Task>(`/api/tasks/${task.id}`, {
    status: "in_progress",
    metadata: {
      ...task.metadata,
      claimedBy,
      claimedAt: Date.now(),
    },
  });

  if (claimed.metadata?.claimedBy && claimed.metadata.claimedBy !== claimedBy) {
    log(`Skipping ${task.id} (already claimed)`);
    return;
  }

  const prompt = buildPrompt(task);
  log(`Running agent for ${task.id} (${config.agentName})`);
  const result = await runCliAgent(prompt, {
    command: config.command,
    args: config.args,
    timeoutMs: config.timeoutMs,
  });

  if (result.timedOut) {
    log(`Agent timed out for ${task.id}`);
  }

  const answerText = `[AGENT_ANSWER]\n${result.stdout.trim()}`;
  await apiPost(`/api/tasks/${task.id}/thread`, {
    text: answerText,
    senderRole: RECEIVER_ROLE ?? "unassigned",
    senderName: "BYO Agent",
  });

  if (config.autoApproval) {
    await apiPatch(`/api/tasks/${task.id}`, { status: "done" });
    log(`Completed ${task.id}`);
  } else {
    await apiPost(`/api/tasks/${task.id}/thread`, {
      text: "[AUDIT] ready for approval",
      senderRole: "unassigned",
      senderName: "BYO Agent",
    });
    await apiPatch(`/api/tasks/${task.id}`, { status: "awaiting_approval" });
    log(`Awaiting approval for ${task.id}`);
  }
}

async function pollOnce(config: AgentConfig): Promise<void> {
  const tasks = await apiGet<Task[]>(`/api/tasks?status=pending`);
  const candidates = tasks.filter(shouldHandle);
  for (const task of candidates) {
    try {
      await handleTask(task, config);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      log(`Error handling ${task.id}: ${message}`);
    }
  }
}

async function main(): Promise<void> {
  if (!RECEIVER_ROLE && !RECEIVER_ID) {
    log("Set ORGOS_RECEIVER_ROLE or ORGOS_RECEIVER_ID before running.");
    process.exit(1);
  }

  const config = loadConfig();

  log(`Agent: ${config.agentName} (${config.type})`);
  log(`Polling ${API_BASE} every ${POLL_INTERVAL_MS}ms`);
  log(`Receiver role=${RECEIVER_ROLE ?? "(none)"} id=${RECEIVER_ID ?? "(none)"}`);

  setInterval(() => {
    pollOnce(config).catch((err) => {
      const message = err instanceof Error ? err.message : "Unknown error";
      log(`Poll error: ${message}`);
    });
  }, POLL_INTERVAL_MS);
}

// README snippet:
// 1) Create ~/.orgos/agent.config.json (see loadConfig() for example).
// 2) Run: ORGOS_RECEIVER_ROLE=frontend npm run agent:receiver
// 3) Create a task via: npm run agent:bridge -- "@orgos get_context frontend: ..."

main().catch((err) => {
  const message = err instanceof Error ? err.message : "Unknown error";
  log(`Fatal: ${message}`);
  process.exit(1);
});
