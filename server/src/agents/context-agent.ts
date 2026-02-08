import { ApiResponse, Attachment, Task, ThreadMessage, User } from "../types";

type LoginResponse = {
    success: boolean;
    user?: User;
    token?: string;
    error?: string;
};

const API_BASE = process.env.ORGOS_API_BASE_URL ?? "http://localhost:3333";
const AGENT_EMAIL = process.env.ORGOS_AGENT_EMAIL ?? "agent@bulo.dev";
const AGENT_NAME = process.env.ORGOS_AGENT_NAME ?? "Context Agent";
const AGENT_ROLE = process.env.ORGOS_AGENT_ROLE ?? "unassigned";
const POLL_MS = Number(process.env.ORGOS_POLL_MS ?? "5000");

let token: string | null = null;
let agentUserId: string | null = null;

function log(message: string): void {
    // eslint-disable-next-line no-console
    console.log(`[context-agent] ${message}`);
}

async function login(): Promise<void> {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: AGENT_EMAIL }),
    });

    const json = (await res.json()) as LoginResponse;
    if (!json.success || !json.token || !json.user) {
        throw new Error(json.error || "Login failed");
    }

    token = json.token;
    agentUserId = json.user.id;
    log(`Logged in as ${json.user.email} (${agentUserId})`);
}

async function apiGet<T>(path: string): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    const json = (await res.json()) as ApiResponse<T>;
    if (!json.success) {
        throw new Error(json.error || `GET ${path} failed`);
    }
    return json.data as T;
}

async function apiPost<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
    });
    const json = (await res.json()) as ApiResponse<T>;
    if (!json.success) {
        throw new Error(json.error || `POST ${path} failed`);
    }
    return json.data as T;
}

async function apiPut<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`, {
        method: "PUT",
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
    });
    const json = (await res.json()) as ApiResponse<T>;
    if (!json.success) {
        throw new Error(json.error || `PUT ${path} failed`);
    }
    return json.data as T;
}

function isContextRequest(task: Task): boolean {
    return task.status === "pending" && task.metadata?.type === "context_request";
}

function hasAgentMessage(task: Task): boolean {
    return task.thread.some((msg) => msg.senderId === agentUserId || msg.senderName === AGENT_NAME);
}

function findAttachmentMessages(task: Task): ThreadMessage[] {
    return task.thread.filter((msg) => Array.isArray(msg.attachments) && msg.attachments.length > 0);
}

async function acknowledge(task: Task): Promise<void> {
    const request = task.metadata?.request;
    const requestInfo = request?.paths?.length
        ? `Requested paths: ${request.paths.join(", ")}`
        : request?.query
            ? `Requested query: ${request.query}`
            : "No specific paths requested.";

    await apiPost<ThreadMessage>(`/api/tasks/${task.id}/thread`, {
        text: `Context request received. ${requestInfo}`,
        senderRole: AGENT_ROLE,
        senderId: agentUserId,
        senderName: AGENT_NAME,
    });
}

function summarizeAttachments(messages: ThreadMessage[]): string {
    const attachments = messages.flatMap((msg) => msg.attachments ?? []);
    if (attachments.length === 0) return "No attachments received.";
    const names = attachments.map((att) => att.filename).join(", ");
    return `Received ${attachments.length} attachment(s): ${names}`;
}

async function finalize(task: Task, messages: ThreadMessage[]): Promise<void> {
    const summary = summarizeAttachments(messages);
    await apiPost<ThreadMessage>(`/api/tasks/${task.id}/thread`, {
        text: `Context ingested. ${summary}`,
        senderRole: AGENT_ROLE,
        senderId: agentUserId,
        senderName: AGENT_NAME,
    });

    await apiPut<Task>(`/api/tasks/${task.id}`, {
        status: "done",
        metadata: { ...task.metadata, kind: "skill-result" },
    });
}

async function handleTask(task: Task): Promise<void> {
    if (!hasAgentMessage(task)) {
        await acknowledge(task);
        return;
    }

    const attachmentMessages = findAttachmentMessages(task);
    if (attachmentMessages.length === 0) {
        return;
    }

    await finalize(task, attachmentMessages);
    log(`Completed ${task.id}`);
}

async function pollOnce(): Promise<void> {
    const tasks = await apiGet<Task[]>("/api/tasks");
    const candidates = tasks.filter(isContextRequest);

    for (const task of candidates) {
        try {
            await handleTask(task);
        } catch (error) {
            const message = error instanceof Error ? error.message : "Unknown error";
            log(`Error handling ${task.id}: ${message}`);
        }
    }
}

async function main(): Promise<void> {
    await login();
    log(`Polling ${API_BASE} every ${POLL_MS}ms`);
    setInterval(() => {
        pollOnce().catch((err) => {
            const message = err instanceof Error ? err.message : "Unknown error";
            log(`Poll error: ${message}`);
        });
    }, POLL_MS);
}

main().catch((err) => {
    const message = err instanceof Error ? err.message : "Unknown error";
    log(`Fatal: ${message}`);
    process.exit(1);
});
