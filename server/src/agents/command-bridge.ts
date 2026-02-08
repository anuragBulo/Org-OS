const API_BASE = "http://localhost:3333";
const POLL_INTERVAL_MS = Number(process.env.ORGOS_POLL_INTERVAL_MS ?? "2000");
const POLL_TIMEOUT_MS = Number(process.env.ORGOS_POLL_TIMEOUT_MS ?? "120000");

const DEFAULT_MAX_FILES = 10;
const DEFAULT_MAX_BYTES = 200000;

const ROLE_TARGETS = new Set(["frontend", "backend", "lead", "unassigned"]);

type ParsedCommand = {
  target: string;
  assigneeRole: string;
  assigneeId?: string;
  topic: string;
  questions: string[];
  constraints?: { maxFiles: number; maxBytes: number };
};

function shortTopic(text: string): string {
  const cleaned = text.trim().replace(/\s+/g, " ");
  if (cleaned.length <= 80) return cleaned;
  return `${cleaned.slice(0, 77)}...`;
}

function parseSingleLine(body: string): { target: string; question: string } | null {
  const match = body.match(/^(\S+)\s*:\s*(.+)$/);
  if (!match) return null;
  return { target: match[1], question: match[2].trim() };
}

function parseMultiLine(body: string): {
  target: string;
  topic?: string;
  role?: string;
  questions: string[];
  constraints?: { maxFiles?: number; maxBytes?: number };
  fallbackBody: string;
} {
  const lines = body.split(/\r?\n/);
  const target = lines[0]?.trim() || "";
  const rest = lines.slice(1);
  let topic: string | undefined;
  let role: string | undefined;
  const questions: string[] = [];
  const constraints: { maxFiles?: number; maxBytes?: number } = {};
  let mode: "questions" | "constraints" | null = null;
  const fallbackLines: string[] = [];

  for (const rawLine of rest) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^Topic:/i.test(line)) {
      topic = line.replace(/^Topic:/i, "").trim();
      mode = null;
      continue;
    }
    if (/^Role:/i.test(line)) {
      role = line.replace(/^Role:/i, "").trim();
      mode = null;
      continue;
    }
    if (/^Questions:/i.test(line)) {
      mode = "questions";
      continue;
    }
    if (/^Constraints:/i.test(line)) {
      mode = "constraints";
      continue;
    }

    if (mode === "questions") {
      const qMatch = line.match(/^-\s*(.+)$/);
      if (qMatch) {
        questions.push(qMatch[1].trim());
      } else {
        questions.push(line);
      }
      continue;
    }

    if (mode === "constraints") {
      const cMatch = line.match(/^-\s*(.+)$/);
      const token = cMatch ? cMatch[1].trim() : line;
      const [key, value] = token.split("=").map((part) => part.trim());
      const num = Number(value);
      if (key === "maxFiles" && Number.isFinite(num)) constraints.maxFiles = num;
      if (key === "maxBytes" && Number.isFinite(num)) constraints.maxBytes = num;
      continue;
    }

    fallbackLines.push(line);
  }

  return {
    target,
    topic,
    role,
    questions,
    constraints: Object.keys(constraints).length ? constraints : undefined,
    fallbackBody: fallbackLines.join(" ").trim(),
  };
}

function parseCommand(input: string): ParsedCommand | null {
  const trimmed = input.trimStart();
  if (!/^@orgos\b/i.test(trimmed)) return null;

  const afterOrgos = trimmed.replace(/^@orgos\b/i, "").trim();
  if (!afterOrgos.toLowerCase().startsWith("get_context")) return null;

  const afterCmd = afterOrgos.slice("get_context".length).trim();
  if (!afterCmd) return null;

  if (!afterCmd.includes("\n")) {
    const parsed = parseSingleLine(afterCmd);
    if (!parsed || !parsed.target || !parsed.question) return null;

    const topic = shortTopic(parsed.question);
    return buildParsed(parsed.target, topic, [parsed.question], undefined, undefined);
  }

  const multi = parseMultiLine(afterCmd);
  if (!multi.target) return null;

  let questions = multi.questions;
  if (questions.length === 0 && multi.fallbackBody) {
    questions = [multi.fallbackBody];
  }
  if (questions.length === 0) return null;

  const topic = shortTopic(multi.topic || questions[0]);
  return buildParsed(multi.target, topic, questions, multi.constraints, multi.role);
}

function buildParsed(
  target: string,
  topic: string,
  questions: string[],
  constraints?: { maxFiles?: number; maxBytes?: number },
  roleOverride?: string
): ParsedCommand | null {
  const cleanTarget = target.trim();
  if (!cleanTarget) return null;

  if (ROLE_TARGETS.has(cleanTarget)) {
    return {
      target: cleanTarget,
      assigneeRole: cleanTarget,
      topic,
      questions,
      constraints: {
        maxFiles: constraints?.maxFiles ?? DEFAULT_MAX_FILES,
        maxBytes: constraints?.maxBytes ?? DEFAULT_MAX_BYTES,
      },
    };
  }

  if (cleanTarget.startsWith("@")) {
    const role = roleOverride && ROLE_TARGETS.has(roleOverride) ? roleOverride : "unassigned";
    return {
      target: cleanTarget,
      assigneeRole: role,
      assigneeId: cleanTarget,
      topic,
      questions,
      constraints: {
        maxFiles: constraints?.maxFiles ?? DEFAULT_MAX_FILES,
        maxBytes: constraints?.maxBytes ?? DEFAULT_MAX_BYTES,
      },
    };
  }

  return null;
}

type CliOptions = {
  input: string;
  wait: boolean;
};

async function readInput(): Promise<CliOptions> {
  const args = process.argv.slice(2);
  const wait = !args.includes("--no-wait");
  const filtered = args.filter((arg) => arg !== "--no-wait");
  if (filtered.length > 0) return { input: filtered.join(" "), wait };

  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve({ input: data, wait }));
  });
}

async function postTask(payload: any): Promise<{ ok: boolean; json?: any; status?: number }> {
  const res = await fetch(`${API_BASE}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, json, status: res.status };
  if (json && json.success === false) return { ok: false, json, status: res.status };
  return { ok: true, json, status: res.status };
}

async function getTask(taskId: string): Promise<{ ok: boolean; json?: any; status?: number }> {
  const res = await fetch(`${API_BASE}/api/tasks/${taskId}`);
  const json = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, json, status: res.status };
  if (json && json.success === false) return { ok: false, json, status: res.status };
  return { ok: true, json, status: res.status };
}

async function getThread(taskId: string): Promise<{ ok: boolean; json?: any; status?: number }> {
  const res = await fetch(`${API_BASE}/api/tasks/${taskId}/thread`);
  const json = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, json, status: res.status };
  if (json && json.success === false) return { ok: false, json, status: res.status };
  return { ok: true, json, status: res.status };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function selectFinalMessage(messages: any[]): any | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const nonDraft = [...messages].reverse().find((msg) => {
    const text = typeof msg?.text === "string" ? msg.text : "";
    return !text.startsWith("[CONTEXT_BUNDLE_DRAFT]");
  });
  return nonDraft ?? messages[messages.length - 1];
}

async function waitForCompletion(taskId: string): Promise<void> {
  console.log(`⏳ Waiting for OrgOS response... Task: ${taskId}`);
  const startedAt = Date.now();

  while (Date.now() - startedAt < POLL_TIMEOUT_MS) {
    const taskRes = await getTask(taskId);
    if (taskRes.ok && taskRes.json?.data) {
      const task = taskRes.json.data;
      const status = task.status;

      if (status === "done" || status === "rejected") {
        const threadRes = await getThread(taskId);
        const messages = threadRes.ok ? threadRes.json?.data ?? [] : task.thread ?? [];
        const finalMessage = selectFinalMessage(messages);

        if (status === "done") {
          console.log(`✅ OrgOS response received (Task: ${taskId})`);
          if (finalMessage?.senderName) {
            console.log(`From: ${finalMessage.senderName}`);
          }
          if (finalMessage?.text) {
            console.log(finalMessage.text);
          }
          process.exit(0);
        }

        console.log(`❌ OrgOS task rejected (Task: ${taskId})`);
        if (finalMessage?.text) {
          console.log(finalMessage.text);
        }
        process.exit(1);
      }
    }

    await sleep(POLL_INTERVAL_MS);
  }

  const finalCheck = await getTask(taskId);
  const status = finalCheck.ok ? finalCheck.json?.data?.status ?? "unknown" : "unknown";
  console.log(`⌛ Timed out waiting for response. Task is still ${status}.`);
  process.exit(2);
}

async function main(): Promise<void> {
  const { input, wait } = await readInput();
  const parsed = parseCommand(input);
  if (!parsed) {
    console.log(
      "Parsing failed. Use one of these formats:\n" +
        "@orgos get_context frontend: Where is token generated?\n" +
        "\n" +
        "@orgos get_context backend\n" +
        "Topic: Auth tokens\n" +
        "Questions:\n" +
        "- Where is token generated?\n" +
        "Constraints:\n" +
        "- maxFiles=10\n" +
        "- maxBytes=200000\n"
    );
    process.exit(1);
  }

  const description =
    parsed.questions.length === 1
      ? parsed.questions[0]
      : `Questions:\n- ${parsed.questions.join("\n- ")}`;

  const payload: Record<string, any> = {
    title: `[Context Request] ${parsed.topic}`,
    description,
    status: "pending",
    assigneeRole: parsed.assigneeRole,
    metadata: {
      type: "context_request",
      contextRequest: {
        topic: parsed.topic,
        questions: parsed.questions,
        constraints: parsed.constraints,
      },
    },
  };

  if (parsed.assigneeId) {
    payload.assigneeId = parsed.assigneeId;
  }

  try {
    let result = await postTask(payload);
    if (!result.ok) {
      result = await postTask(payload);
    }
    if (!result.ok) {
      console.log(
        `Failed to create task. ${result.json?.error ?? "Unknown error"}`
      );
      process.exit(1);
    }

    const taskId = result.json?.data?.id ?? "unknown";
    console.log(`✅ Sent context request to ${parsed.target}. Task: ${taskId}`);
    if (wait) {
      await waitForCompletion(taskId);
    } else {
      console.log("Next: Receiver will respond in the OrgOS task thread (no waiting/polling in v1).");
    }
  } catch (error) {
    console.log(`❌ Could not reach OrgOS API at ${API_BASE}. Is the server running?`);
    process.exit(1);
  }
}

main();
