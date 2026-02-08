import * as vscode from "vscode";
import { Skill } from "./skillsClient";

export type Role = "backend" | "frontend" | "lead" | "unassigned";

export interface TaskMetadata {
  type?: "context_request";
  contextRequest?: {
    topic: string;
    questions?: string[];
    constraints?: { maxFiles?: number; maxBytes?: number };
    targetRole?: "frontend" | "backend" | "lead";
    targetMemberId?: string;
    targetMemberName?: string;
    agentPreference?: "any" | "online_only";
  };
}

export interface AskSkillApi {
  createTask(
    title: string,
    description?: string,
    assigneeId?: string,
    assigneeRole?: Role,
    metadata?: TaskMetadata
  ): Promise<{ id: string } | null>;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: Role;
  status?: "online" | "away" | "offline";
}

export async function runAskSkill(
  api: AskSkillApi,
  skills: Skill[],
  teamMembers: TeamMember[],
  log: (message: string) => void,
  onTaskCreated?: (taskId: string) => void
): Promise<void> {
  const topic = await vscode.window.showInputBox({
    prompt: "Context topic",
    placeHolder: "e.g., Auth module login flow",
    validateInput: (value) => (!value?.trim() ? "Topic is required" : null),
  });
  if (!topic) return;

  const questionsRaw = await vscode.window.showInputBox({
    prompt: "Questions (optional, comma or newline separated)",
    placeHolder: "Where are login routes? How is token stored?",
  });
  const questions = questionsRaw
    ? questionsRaw
        .split(/\n|,/)
        .map((q) => q.trim())
        .filter((q) => q.length > 0)
    : undefined;

  const targetRole = await vscode.window.showQuickPick(
    [
      { label: "frontend", value: "frontend" },
      { label: "backend", value: "backend" },
      { label: "lead", value: "lead" },
      { label: "unassigned", value: "unassigned" },
    ],
    { placeHolder: "Target role (optional)" }
  );

  const agentPreferencePick = await vscode.window.showQuickPick(
    [
      { label: "Any available agent", value: "any" as const },
      { label: "Only agents online", value: "online_only" as const },
    ],
    { placeHolder: "Agent preference (optional)" }
  );

  const maxFilesRaw = await vscode.window.showInputBox({
    prompt: "Max files (optional)",
    placeHolder: "10",
  });
  const maxBytesRaw = await vscode.window.showInputBox({
    prompt: "Max bytes (optional)",
    placeHolder: "200000",
  });

  const maxFiles = maxFilesRaw ? Number(maxFilesRaw) : undefined;
  const maxBytes = maxBytesRaw ? Number(maxBytesRaw) : undefined;

  const resolvedTargetRole =
    targetRole?.value === "frontend" || targetRole?.value === "backend" || targetRole?.value === "lead"
      ? targetRole.value
      : undefined;

  const teammateOptions: {
    label: string;
    description: string;
    member?: TeamMember;
    any?: boolean;
    autoPick?: boolean;
  }[] = [
    {
      label: "Any",
      description: resolvedTargetRole
        ? `Assign by role (${resolvedTargetRole})`
        : "No specific member",
      any: true,
    },
  ];

  if (resolvedTargetRole) {
    teammateOptions.push({
      label: "Auto-pick by role",
      description: `Auto-select a ${resolvedTargetRole} teammate`,
      autoPick: true,
    });
  }

  teamMembers.forEach((member) => {
    teammateOptions.push({
      label: member.name,
      description: `${member.role} • ${member.email}`,
      member,
    });
  });

  const selected = await vscode.window.showQuickPick(teammateOptions, {
    placeHolder: "Target member (optional)",
  });

  if (!selected) return;

  let assignee = selected.member;
  if (!assignee && selected.autoPick && resolvedTargetRole) {
    const candidates = teamMembers.filter((m) => m.role === resolvedTargetRole);
    const online = candidates.find((m) => m.status === "online");
    assignee = online || candidates[0];
  }

  if (!assignee && !resolvedTargetRole && !selected.any) {
    vscode.window.showErrorMessage("No teammate found for the selected role.");
    return;
  }

  if (assignee && !assignee.id.startsWith("user_")) {
    vscode.window.showErrorMessage("Selected teammate has an invalid user id.");
    return;
  }

  const metadata: TaskMetadata = {
    type: "context_request",
    contextRequest: {
      topic: topic.trim(),
      questions,
      constraints: {
        maxFiles: Number.isFinite(maxFiles) ? maxFiles : undefined,
        maxBytes: Number.isFinite(maxBytes) ? maxBytes : undefined,
      },
      targetRole: resolvedTargetRole,
      targetMemberId: assignee?.id,
      targetMemberName: assignee?.name,
      agentPreference: agentPreferencePick?.value ?? "any",
    },
  };

  const task = await api.createTask(
    `[Context Request] ${topic.trim()}`,
    questions ? `Questions:\n- ${questions.join("\n- ")}` : "",
    assignee?.id,
    assignee ? assignee.role : resolvedTargetRole,
    metadata
  );

  if (!task) {
    vscode.window.showErrorMessage("Failed to create context request task.");
    return;
  }

  const assignmentLabel = assignee
    ? assignee.id
    : resolvedTargetRole
      ? `role:${resolvedTargetRole}`
      : "unassigned";
  log(`[ask-skill] Assigned to ${assignmentLabel}. Created task ${task.id}`);
  onTaskCreated?.(task.id);
  vscode.window.showInformationMessage(`Context request created: ${task.id}`);
}
