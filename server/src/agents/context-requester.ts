import { ApiResponse, Task, ThreadMessage, User } from "../types";

type LoginResponse = {
    success: boolean;
    user?: User;
    token?: string;
    error?: string;
};

const API_BASE = process.env.ORGOS_API_BASE_URL ?? "http://localhost:3333";
const REQUESTER_EMAIL = process.env.ORGOS_REQUESTER_EMAIL ?? "requester@bulo.dev";
const ASSIGNEE_ID = process.env.ORGOS_ASSIGNEE_ID ?? "";
const TARGET_ROLE = process.env.ORGOS_TARGET_ROLE ?? "";
const TOPIC = process.argv[2] ?? "Project context";
const QUESTION = process.argv[3];
const POLL_MS = Number(process.env.ORGOS_POLL_MS ?? "5000");

let token: string | null = null;

function log(message: string): void {
    // eslint-disable-next-line no-console
    console.log(`[context-requester] ${message}`);
}

async function login(): Promise<void> {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: REQUESTER_EMAIL }),
    });
    const json = (await res.json()) as LoginResponse;
    if (!json.success || !json.token) {
        throw new Error(json.error || "Login failed");
    }
    token = json.token;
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

async function createContextTask(): Promise<Task> {
    const metadata = {
        type: "context_request",
        contextRequest: {
            topic: TOPIC,
            questions: QUESTION ? [QUESTION] : undefined,
            constraints: { maxFiles: 10, maxBytes: 200 * 1024 },
            targetRole: TARGET_ROLE ? (TARGET_ROLE as "frontend" | "backend" | "lead") : undefined,
        },
    };
    const body: any = {
        title: `[Context Request] ${TOPIC}`,
        description: QUESTION ? `Question: ${QUESTION}` : "",
        metadata,
    };
    if (ASSIGNEE_ID) {
        body.assigneeId = ASSIGNEE_ID;
    } else if (TARGET_ROLE) {
        body.assigneeRole = TARGET_ROLE;
    }
    return apiPost<Task>("/api/tasks", body);
}

function findFinalBundle(thread: ThreadMessage[]): ThreadMessage | undefined {
    return thread.find((msg) => msg.text.startsWith("[CONTEXT_BUNDLE_FINAL]"));
}

async function pollForCompletion(taskId: string): Promise<void> {
    while (true) {
        const task = await apiGet<Task>(`/api/tasks/${taskId}`);
        if (task.status === "done" || task.status === "rejected") {
            const thread = await apiGet<ThreadMessage[]>(`/api/tasks/${taskId}/thread`);
            const finalBundle = findFinalBundle(thread);
            if (finalBundle) {
                log("Final context bundle:");
                // eslint-disable-next-line no-console
                console.log(finalBundle.text);
            } else {
                log(`Task completed with status: ${task.status}, but no final bundle found.`);
            }
            return;
        }
        await new Promise((r) => setTimeout(r, POLL_MS));
    }
}

async function main(): Promise<void> {
    await login();
    const task = await createContextTask();
    log(`Created task ${task.id}`);
    await pollForCompletion(task.id);
}

main().catch((err) => {
    const message = err instanceof Error ? err.message : "Unknown error";
    log(`Fatal: ${message}`);
    process.exit(1);
});
