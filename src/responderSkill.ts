import * as vscode from "vscode";
import { collectContext } from "./contextCollector";
import { startPoller } from "./poller";

export type Role = "backend" | "frontend" | "lead" | "unassigned";

export interface Attachment {
  id: string;
  filename: string;
  mime?: string;
  size?: number;
  content?: string;
  contentBase64?: string;
}

export interface ThreadMessage {
  id: string;
  taskId: string;
  senderRole: Role;
  senderId?: string;
  senderName?: string;
  text: string;
  attachments?: Attachment[];
  createdAt: number;
}

export interface TaskMetadata {
  type?: "context_request";
  contextRequest?: {
    topic: string;
    questions?: string[];
    constraints?: { maxFiles?: number; maxBytes?: number };
    targetRole?: "frontend" | "backend" | "lead";
  };
  claimedBy?: string;
  claimedAt?: number;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: string;
  assigneeId?: string;
  assigneeRole: Role;
  createdAt: number;
  updatedAt: number;
  thread: ThreadMessage[];
  metadata?: TaskMetadata;
}

export interface User {
  id: string;
  name: string;
  email: string;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface ResponderApi {
  getTasksFiltered(params: { status?: string; assigneeId?: string }): Promise<Task[]>;
  patchTask(id: string, updates: Partial<Task>): Promise<Task | null>;
  claimTask(id: string, claimedBy: string): Promise<Task | null>;
  addThreadMessage(
    taskId: string,
    text: string,
    senderRole: Role,
    senderName?: string,
    attachments?: Attachment[]
  ): Promise<ThreadMessage | null>;
}

export interface ResponderDeps {
  api: ResponderApi;
  getCurrentUser: () => User | null;
  getTeamMembers: () => TeamMember[];
}

const allowlistGlobs = ["docs/**", "src/**", "server/src/**"];
const denylistNames = [".env"];
const denylistGlobs = [
  "**/*.pem",
  "**/id_rsa*",
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
];

const responderProcessing = new Set<string>();
const responderDrafts = new Map<
  string,
  {
    summary: string;
    files: { path: string; content: string; size: number; redactions: number }[];
    redactions: number;
  }
>();

function getCurrentUserRole(user: User | null, members: TeamMember[]): Role | null {
  if (!user) return null;
  const byId = members.find((m) => m.id === user.id);
  if (byId) return byId.role;
  const byEmail = members.find((m) => m.email.toLowerCase() === user.email.toLowerCase());
  return byEmail?.role ?? null;
}

function getReceiverId(user: User): string {
  return `${user.id}@${vscode.env.machineId}`;
}

function getAutoApprovalSetting(): boolean {
  const config = vscode.workspace.getConfiguration("orgos");
  return config.get<boolean>("receiver.autoApproval") ?? false;
}

function buildKeywords(task: Task): string[] {
  const topic = task.metadata?.contextRequest?.topic ?? "";
  const questions = task.metadata?.contextRequest?.questions ?? [];
  return [topic, ...questions]
    .map((k) => k?.trim())
    .filter((k): k is string => !!k);
}

function matchesAssignment(task: Task, user: User, role: Role | null): boolean {
  if (task.assigneeId) {
    return task.assigneeId === user.id;
  }
  if (role && task.assigneeRole && task.assigneeRole !== "unassigned") {
    return task.assigneeRole === role;
  }
  return false;
}

async function postAudit(api: ResponderApi, taskId: string, senderName: string, text: string): Promise<void> {
  await api.addThreadMessage(taskId, `[AUDIT] ${text}`, "unassigned", senderName);
}

async function sendFinalBundle(api: ResponderApi, task: Task, senderName: string): Promise<void> {
  const draft = responderDrafts.get(task.id);
  if (!draft) return;
  const lines = ["[CONTEXT_BUNDLE_FINAL]", draft.summary, ""];
  for (const file of draft.files) {
    lines.push(`// path: ${file.path}`);
    lines.push("```");
    lines.push(file.content);
    lines.push("```");
    lines.push("");
  }
  await api.addThreadMessage(task.id, lines.join("\n"), "unassigned", senderName);
  await postAudit(api, task.id, senderName, `approved by ${senderName}`);
  await api.patchTask(task.id, { status: "done" });
}

async function rejectBundle(api: ResponderApi, task: Task, senderName: string): Promise<void> {
  await postAudit(api, task.id, senderName, `rejected by ${senderName}`);
  await api.patchTask(task.id, { status: "rejected" });
}

async function handleContextRequest(api: ResponderApi, task: Task, user: User): Promise<void> {
  if (responderProcessing.has(task.id)) return;
  responderProcessing.add(task.id);
  try {
    const claimed = await api.claimTask(task.id, getReceiverId(user));
    if (!claimed) {
      return;
    }
    const keywords = buildKeywords(task);
    const collected = await collectContext({
      metadata: task.metadata?.contextRequest,
      allowlistGlobs,
      denylistGlobs,
      denylistNames,
      maxFilesDefault: 10,
      maxBytesDefault: 200 * 1024,
      maxFileBytes: 50 * 1024,
      keywords,
    });

    const summary = `Summary: ${collected.files.length} file(s), ${collected.totalBytes} bytes, ${collected.redactions} redaction(s).`;
    responderDrafts.set(task.id, {
      summary,
      files: collected.files,
      redactions: collected.redactions,
    });

    const autoApproval = getAutoApprovalSetting();
    if (autoApproval) {
      await sendFinalBundle(api, task, user.name);
      return;
    }

    const draftLines = ["[CONTEXT_BUNDLE_DRAFT]", summary, "Files:"];
    for (const file of collected.files) {
      draftLines.push(`- ${file.path} (${file.size} bytes, redactions: ${file.redactions})`);
      if (file.preview) {
        draftLines.push("Preview:");
        draftLines.push(file.preview);
      }
    }
    await api.addThreadMessage(task.id, draftLines.join("\n"), "unassigned", user.name);
    await api.patchTask(task.id, { status: "awaiting_approval" });

    const choice = await vscode.window.showInformationMessage(
      `Context request received: ${task.metadata?.contextRequest?.topic ?? task.title}`,
      "Approve & Send",
      "Reject"
    );

    if (choice === "Approve & Send") {
      await sendFinalBundle(api, task, user.name);
    } else if (choice === "Reject") {
      await rejectBundle(api, task, user.name);
    }
  } finally {
    responderProcessing.delete(task.id);
  }
}

export function startResponderPoller(deps: ResponderDeps): { dispose: () => void } {
  const poll = async () => {
    const user = deps.getCurrentUser();
    if (!user) return;
    const members = deps.getTeamMembers();
    const role = getCurrentUserRole(user, members);
    const tasks = await deps.api.getTasksFiltered({ status: "pending" });
    const eligible = tasks.filter(
      (task) =>
        task.metadata?.type === "context_request" &&
        matchesAssignment(task, user, role)
    );
    for (const task of eligible) {
      await handleContextRequest(deps.api, task, user);
    }
  };

  return startPoller(poll, 4000);
}
