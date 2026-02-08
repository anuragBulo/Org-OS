// Shared types for OrgOS API

export type TaskStatus = "pending" | "approved" | "in_progress" | "done" | "awaiting_approval" | "rejected";
export type Role = "backend" | "frontend" | "lead" | "unassigned";
export type MemberStatus = "online" | "away" | "offline";

export interface User {
    id: string;
    email: string;
    name: string;
    token?: string;
}

export interface TeamMember {
    id: string;
    name: string;
    email: string;
    role: Role;
    status: MemberStatus;
    orgId: string;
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

export interface Attachment {
    id: string;
    filename: string;
    mime?: string;
    size?: number;
    content?: string;
    contentBase64?: string;
}

export interface Task {
    id: string;
    title: string;
    description: string;
    status: TaskStatus;
    assigneeId?: string;
    assigneeRole: Role;
    createdAt: number;
    updatedAt: number;
    thread: ThreadMessage[];
    metadata?: TaskMetadata;
}

export interface TaskMetadata {
    type?: "context_request";
    kind?: "skill-result";
    skillId?: string;
    request?: {
        paths?: string[];
        query?: string;
        maxFiles?: number;
    };
    claimedBy?: string;
    claimedAt?: number;
    contextRequest?: {
        topic: string;
        questions?: string[];
        constraints?: {
            maxFiles?: number;
            maxBytes?: number;
        };
        targetRole?: "frontend" | "backend" | "lead";
    };
}

export interface Organization {
    id: string;
    name: string;
    inviteCode: string;
    ownerId: string; // The creator/admin
    members: string[]; // user IDs
}

export interface Skill {
    id: string;
    name: string;
    description: string;
    enabled: boolean;
    orgId: string;
    // Automation fields
    trigger?: "on_task_create" | "on_message" | "manual" | "on_task_assigned";
    action?: string; // e.g. "analyze_code"
    code?: string;   // The implementation
    schema?: unknown;
}

export interface AuthState {
    currentUserId: string | null;
    currentOrgId: string;
}

// API Request/Response types

export interface LoginRequest {
    email: string;
    password?: string;
}

export interface LoginResponse {
    success: boolean;
    user?: User;
    token?: string;
    error?: string;
}

export interface CreateTaskRequest {
    title: string;
    description?: string;
    assigneeId?: string;
    assigneeRole?: Role;
    metadata?: TaskMetadata;
}

export interface UpdateTaskRequest {
    title?: string;
    description?: string;
    status?: TaskStatus;
    assigneeId?: string;
    assigneeRole?: Role;
    metadata?: TaskMetadata;
}

export interface RunSkillRequest {
    taskTitle?: string;
    request?: TaskMetadata["request"];
}

export interface AddThreadMessageRequest {
    text: string;
    senderRole: Role;
    senderId?: string;
    senderName?: string;
    attachments?: Attachment[];
}

export interface ApiResponse<T> {
    success: boolean;
    data?: T;
    error?: string;
    reason?: string;
}
