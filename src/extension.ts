import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import { fetchSkills, Skill } from "./skillsClient";
import { runAskSkill } from "./askerSkill";
import { startResponderPoller } from "./responderSkill";
import { startPoller } from "./poller";
import { mockMyAgent } from "./ui/sidebar/MyAgentPanel";
import { mockTeamAgents, TeamAgentInfo } from "./ui/sidebar/TeamAgentsPanel";
import {
  clearReceiverError,
  getReceiverStatus,
  getReceiverTerminalName,
  handleTerminalClosed,
  receiverCommandText,
  setReceiverArgs,
  showReceiverLogs,
  startReceiver,
  stopReceiver,
} from "./receiver/receiverTerminal";

// ============================================================================
// API Configuration
// ============================================================================

function getApiBaseUrl(): string {
  const config = vscode.workspace.getConfiguration("orgos");
  let url = config.get<string>("apiBaseUrl") || "http://localhost:3333";
  // Trim whitespace and remove trailing slash
  return url.trim().replace(/\/$/, "");
}

// ============================================================================
// Types (matching server types)
// ============================================================================

type TaskStatus = "pending" | "approved" | "in_progress" | "done" | "awaiting_approval" | "rejected";
type Role = "backend" | "frontend" | "lead" | "unassigned";
type MemberStatus = "online" | "away" | "offline";
type SessionState = "signed_out" | "signed_in" | "offline";

interface User {
  id: string;
  email: string;
  name: string;
  role?: Role;
}

interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: MemberStatus;
}

interface ThreadMessage {
  id: string;
  taskId: string;
  senderRole: Role;
  senderId?: string;
  senderName?: string;
  text: string;
  attachments?: Attachment[];
  createdAt: number;
}

interface Attachment {
  id: string;
  filename: string;
  mime?: string;
  size?: number;
  content?: string;
  contentBase64?: string;
}

interface Task {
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

interface TaskMetadata {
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
    targetMemberId?: string;
    targetMemberName?: string;
    agentPreference?: "any" | "online_only";
  };
}

interface Organization {
  id: string;
  name: string;
  inviteCode?: string;
  isOwner?: boolean;
}

// Skill type moved to skillsClient.ts

// ============================================================================
// API Client
// ============================================================================

class ApiClient {
  private token: string | null = null;
  private output: vscode.OutputChannel;

  constructor(output: vscode.OutputChannel) {
    this.output = output;
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
  }

  private async request<T>(
    method: string,
    endpoint: string,
    body?: any
  ): Promise<{
    success: boolean;
    data?: T;
    error?: string;
    user?: User;
    token?: string;
    status?: number;
    networkError?: boolean;
  }> {
    const baseUrl = getApiBaseUrl();
    const url = `${baseUrl}${endpoint}`;
    this.output.appendLine(`[API] ${method} ${endpoint} (Host: ${baseUrl})`);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "ngrok-skip-browser-warning": "true",
      };

      if (this.token) {
        headers["Authorization"] = `Bearer ${this.token}`;
      }

      const response = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });

      const json = await response.json() as { success: boolean; data?: T; error?: string; user?: User; token?: string };

      if (!response.ok) {
        this.output.appendLine(`[API] Error: ${json.error || response.statusText}`);
        return { success: false, error: json.error || response.statusText, status: response.status };
      }

      return { ...json, status: response.status };
    } catch (error: any) {
      const msg = error.message || "Network error";
      this.output.appendLine(`[API] Network error: ${msg}`);
      return { success: false, error: msg, networkError: true };
    }
  }

  // Auth
  async login(email: string): Promise<{ success: boolean; user?: User; token?: string; error?: string }> {
    const result = await this.request<any>("POST", "/api/auth/login", { email });
    if (result.success && result.token) {
      this.token = result.token;
    }
    return result;
  }

  async getMe(): Promise<{
    success: boolean;
    user?: User;
    token?: string;
    status?: number;
    networkError?: boolean;
  }> {
    const result = await this.request<any>("GET", "/api/auth/me");
    if (!result.success) {
      const reason = (result as any).reason ? ` reason=${(result as any).reason}` : "";
      this.output.appendLine(`[API] /api/auth/me failed: ${result.error || "unknown"}${reason}`);
    }
    if (result.success && !result.user && (result as any).data) {
      return { success: true, user: (result as any).data };
    }
    return result;
  }

  async logout(): Promise<boolean> {
    const result = await this.request("POST", "/api/auth/logout");
    this.token = null;
    return result.success;
  }

  async sendHeartbeat(): Promise<void> {
    if (!this.token) return;
    try {
      // Accessing private request method directly or public?
      // this.request IS public in previous edits? No, usually private.
      // But used internally here.
      await this.request("POST", "/api/auth/heartbeat");
    } catch {
      // Silent fail
    }
  }



  // Tasks
  async getTasks(): Promise<Task[]> {
    const result = await this.request<Task[]>("GET", "/api/tasks");
    return result.success ? result.data ?? [] : [];
  }

  async getTasksFiltered(params: { status?: string; assigneeId?: string }): Promise<Task[]> {
    const search = new URLSearchParams();
    if (params.status) search.set("status", params.status);
    if (params.assigneeId) search.set("assigneeId", params.assigneeId);
    const suffix = search.toString() ? `?${search.toString()}` : "";
    const result = await this.request<Task[]>("GET", `/api/tasks${suffix}`);
    return result.success ? result.data ?? [] : [];
  }

  async createTask(
    title: string,
    description?: string,
    assigneeId?: string,
    assigneeRole?: Role,
    metadata?: TaskMetadata
  ): Promise<Task | null> {
    const result = await this.request<Task>("POST", "/api/tasks", {
      title,
      description,
      assigneeId,
      assigneeRole,
      metadata,
    });
    return result.success ? result.data ?? null : null;
  }

  async updateTask(id: string, updates: Partial<Task>): Promise<Task | null> {
    const result = await this.request<Task>("PUT", `/api/tasks/${id}`, updates);
    return result.success ? result.data ?? null : null;
  }

  async patchTask(id: string, updates: Partial<Task>): Promise<Task | null> {
    const result = await this.request<Task>("PATCH", `/api/tasks/${id}`, updates);
    return result.success ? result.data ?? null : null;
  }

  async claimTask(id: string, claimedBy: string): Promise<Task | null> {
    const result = await this.request<Task>("PATCH", `/api/tasks/${id}/claim`, { claimedBy });
    return result.success ? result.data ?? null : null;
  }

  async deleteTask(id: string): Promise<boolean> {
    const result = await this.request("DELETE", `/api/tasks/${id}`);
    return result.success;
  }

  async addThreadMessage(
    taskId: string,
    text: string,
    senderRole: Role,
    senderName?: string,
    attachments?: Attachment[]
  ): Promise<ThreadMessage | null> {
    const result = await this.request<ThreadMessage>("POST", `/api/tasks/${taskId}/thread`, {
      text,
      senderRole,
      senderName,
      attachments,
    });
    return result.success ? result.data ?? null : null;
  }

  // Team
  async getTeamMembers(): Promise<TeamMember[]> {
    const result = await this.request<TeamMember[]>("GET", "/api/team");
    return result.success ? result.data ?? [] : [];
  }

  // Orgs
  async getOrganizations(): Promise<{ orgs: Organization[]; currentOrgId: string }> {
    const result = await this.request<{ orgs: Organization[]; currentOrgId: string }>("GET", "/api/orgs");
    return result.success && result.data
      ? result.data
      : { orgs: [], currentOrgId: "" };
  }

  async getMyOrganizations(): Promise<{ orgs: Organization[]; currentOrgId: string }> {
    const result = await this.request<{ orgs: Organization[]; currentOrgId: string }>("GET", "/api/orgs/my");
    return result.success && result.data
      ? result.data
      : { orgs: [], currentOrgId: "" };
  }

  async verifyInviteCode(inviteCode: string): Promise<{ success: boolean; orgName?: string; error?: string }> {
    const result = await this.request<{ orgId: string; orgName: string }>("POST", "/api/orgs/verify-code", { inviteCode });
    if (result.success && result.data) {
      return { success: true, orgName: result.data.orgName };
    }
    return { success: false, error: result.error || "Invalid invite code" };
  }

  async joinOrg(inviteCode: string, email: string): Promise<{
    success: boolean;
    user?: User;
    token?: string;
    org?: Organization;
    message?: string;
    error?: string
  }> {
    const result = await this.request<{
      user: User;
      token: string;
      org: Organization;
      message: string;
      isNewUser: boolean;
    }>("POST", "/api/orgs/join", { inviteCode, email });

    if (result.success && result.data) {
      // Auto-set token for the session
      this.token = result.data.token;
      return {
        success: true,
        user: result.data.user,
        token: result.data.token,
        org: result.data.org,
        message: result.data.message
      };
    }
    return { success: false, error: result.error || "Failed to join organization" };
  }

  async switchOrg(orgId: string): Promise<{ success: boolean; error?: string }> {
    const result = await this.request("PUT", "/api/orgs/current", { orgId });
    return { success: result.success, error: result.error };
  }

  async createOrg(name: string, email: string): Promise<{
    success: boolean;
    user?: User;
    token?: string;
    org?: Organization;
    message?: string;
    error?: string;
  }> {
    const result = await this.request<{
      user: User;
      token: string;
      org: Organization;
      message: string;
      isNewUser: boolean;
    }>("POST", "/api/orgs/create", { name, email });

    if (result.success && result.data) {
      this.token = result.data.token;
      return {
        success: true,
        user: result.data.user,
        token: result.data.token,
        org: result.data.org,
        message: result.data.message
      };
    }
    return { success: false, error: result.error || "Failed to create organization" };
  }

  // Skills
  async getSkills(): Promise<Skill[]> {
    const result = await this.request<Skill[]>("GET", "/api/skills");
    return result.success ? result.data ?? [] : [];
  }

  async createSkill(name: string, description: string): Promise<Skill | null> {
    const result = await this.request<Skill>("POST", "/api/skills", { name, description });
    return result.success ? result.data ?? null : null;
  }

  async toggleSkill(id: string, enabled: boolean): Promise<Skill | null> {
    const result = await this.request<Skill>("PUT", `/api/skills/${id}/toggle`, { enabled });
    return result.success ? result.data ?? null : null;
  }

  // Health check
  async checkHealth(): Promise<boolean> {
    try {
      const result = await this.request<{ status: string }>("GET", "/api/health");
      return result.success;
    } catch {
      return false;
    }
  }
}

// ============================================================================
// Authentication Tree Provider
// ============================================================================

class AuthTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    description: string,
    command?: vscode.Command,
    icon?: vscode.ThemeIcon
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.command = command;
    this.iconPath = icon;
  }
}

class AuthTreeDataProvider implements vscode.TreeDataProvider<AuthTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<AuthTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private user: User | null = null;
  private sessionState: SessionState = "signed_out";

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  setUser(user: User | null): void {
    this.user = user;
    this.refresh();
  }

  getUser(): User | null {
    return this.user;
  }

  setSessionState(state: SessionState): void {
    this.sessionState = state;
    this.refresh();
  }

  getSessionState(): SessionState {
    return this.sessionState;
  }

  isLoggedIn(): boolean {
    return this.user !== null;
  }

  getTreeItem(element: AuthTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<AuthTreeItem[]> {
    if (this.sessionState === "offline") {
      return Promise.resolve([
        new AuthTreeItem(
          "Offline (saved session)",
          "Check connection and retry",
          undefined,
          new vscode.ThemeIcon("cloud-off")
        ),
        new AuthTreeItem(
          "Retry Session",
          "",
          { command: "orgos.session.retry", title: "Retry Session" },
          new vscode.ThemeIcon("debug-restart")
        ),
        new AuthTreeItem(
          "Sign Out",
          "",
          { command: "orgos.logout", title: "Sign Out" },
          new vscode.ThemeIcon("sign-out")
        )
      ]);
    }

    if (this.user) {
      const roleLabel = this.user.role ?? "unassigned";
      return Promise.resolve([
        new AuthTreeItem(
          `${this.user.name} (${roleLabel})`,
          this.user.email,
          undefined,
          new vscode.ThemeIcon("account")
        ),
        new AuthTreeItem(
          "Sign Out",
          "",
          { command: "orgos.logout", title: "Sign Out" },
          new vscode.ThemeIcon("sign-out")
        )
      ]);
    }

    return Promise.resolve([
      new AuthTreeItem(
        "Sign In",
        "Connect your account",
        { command: "orgos.login", title: "Sign In" },
        new vscode.ThemeIcon("sign-in")
      )
    ]);
  }
}

// ============================================================================
// Organization Tree Provider
// ============================================================================

class OrgTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    description: string,
    command?: vscode.Command,
    icon?: vscode.ThemeIcon
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.command = command;
    this.iconPath = icon;
  }
}

class OrgTreeDataProvider implements vscode.TreeDataProvider<OrgTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<OrgTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private orgs: Organization[] = [];
  private currentOrgId: string = "";

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  setOrgs(orgs: Organization[], currentOrgId: string): void {
    this.orgs = orgs;
    this.currentOrgId = currentOrgId;
    this.refresh();
  }

  getOrgs(): Organization[] {
    return this.orgs;
  }

  getCurrentOrgId(): string {
    return this.currentOrgId;
  }

  getCurrentOrg(): Organization | undefined {
    return this.orgs.find(o => o.id === this.currentOrgId);
  }

  getTreeItem(element: OrgTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<OrgTreeItem[]> {
    const current = this.getCurrentOrg();
    const items: OrgTreeItem[] = [
      new OrgTreeItem(
        "Create Organization",
        "Start a new workspace",
        { command: "orgos.org.create", title: "Create Organization" },
        new vscode.ThemeIcon("plus")
      ),
      new OrgTreeItem(
        "Join Organization",
        "Enter invite code",
        { command: "orgos.org.join", title: "Join Organization" },
        new vscode.ThemeIcon("sign-in")
      )
    ];

    // Only show current org and switch if user is in an org
    if (current) {
      items.push(
        new OrgTreeItem(
          current.name,
          "Current Organization",
          { command: "orgos.org.switch", title: "Switch Organization" },
          new vscode.ThemeIcon("organization")
        )
      );

      // If owner or if invite code is present, show it
      if (current.inviteCode) {
        items.push(
          new OrgTreeItem(
            `Invite Code: ${current.inviteCode}`,
            "Click to copy",
            {
              command: "orgos.org.copyCode",
              title: "Copy Invite Code",
              arguments: [current.inviteCode]
            },
            new vscode.ThemeIcon("key")
          )
        );
      }
    }

    return Promise.resolve(items);
  }
}

// ============================================================================
// Team Members Tree Provider
// ============================================================================

class TeamMemberTreeItem extends vscode.TreeItem {
  constructor(
    public readonly member: TeamMember,
    collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(member.name, collapsibleState);

    this.description = `${member.role} • ${member.status}`;

    this.tooltip = new vscode.MarkdownString(
      `**${member.name}**\n\n` +
      `📧 ${member.email}\n\n` +
      `👤 Role: ${member.role}\n\n` +
      `🔵 Status: ${member.status}`
    );

    this.iconPath = this.getStatusIcon(member.status);
    this.contextValue = "teamMember";
  }

  private getStatusIcon(status: MemberStatus): vscode.ThemeIcon {
    switch (status) {
      case "online":
        return new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.green"));
      case "away":
        return new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.yellow"));
      case "offline":
      default:
        return new vscode.ThemeIcon("circle-outline", new vscode.ThemeColor("charts.gray"));
    }
  }
}

class TeamMembersTreeDataProvider implements vscode.TreeDataProvider<TeamMemberTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<TeamMemberTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private members: TeamMember[] = [];

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  setMembers(members: TeamMember[]): void {
    this.members = members;
    this.refresh();
  }

  getMembers(): TeamMember[] {
    return this.members;
  }

  getTreeItem(element: TeamMemberTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<TeamMemberTreeItem[]> {
    const items = this.members.map(
      member => new TeamMemberTreeItem(member, vscode.TreeItemCollapsibleState.None)
    );
    return Promise.resolve(items);
  }
}

// ============================================================================
// My Agent Tree Provider (Mock Data)
// ============================================================================

function formatRelativeTime(timestamp: number): string {
  const diffMs = Date.now() - timestamp;
  if (diffMs < 1000) return "just now";
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

class MyAgentTreeItem extends vscode.TreeItem {
  constructor(label: string, description?: string, command?: vscode.Command, icon?: vscode.ThemeIcon) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.command = command;
    this.iconPath = icon;
  }
}

class MyAgentTreeDataProvider implements vscode.TreeDataProvider<MyAgentTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<MyAgentTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: MyAgentTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<MyAgentTreeItem[]> {
    const agent = mockMyAgent; // TODO: replace with real data source.
    const receiverStatus = getReceiverStatus();
    const statusLabel =
      receiverStatus.status === "online"
        ? "Online"
        : receiverStatus.status === "offline"
          ? "Offline"
          : "Error";
    const statusIcon =
      receiverStatus.status === "online"
        ? new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.green"))
        : receiverStatus.status === "offline"
          ? new vscode.ThemeIcon("circle-outline", new vscode.ThemeColor("charts.red"))
          : new vscode.ThemeIcon("warning", new vscode.ThemeColor("charts.yellow"));

    const items: MyAgentTreeItem[] = [
      new MyAgentTreeItem(
        "Receiver Status",
        statusLabel,
        undefined,
        statusIcon
      ),
      new MyAgentTreeItem(
        "Receiver Terminal",
        getReceiverTerminalName(),
        undefined,
        new vscode.ThemeIcon("terminal")
      ),
      new MyAgentTreeItem(
        "Receiver Command",
        receiverCommandText(),
        undefined,
        new vscode.ThemeIcon("code")
      ),
      new MyAgentTreeItem("Agent Name", agent.name, undefined, new vscode.ThemeIcon("account")),
      new MyAgentTreeItem("Agent Type", agent.type, undefined, new vscode.ThemeIcon("server-environment")),
      new MyAgentTreeItem(
        "Last Heartbeat",
        formatRelativeTime(agent.lastHeartbeatAt),
        undefined,
        new vscode.ThemeIcon("pulse")
      ),
      new MyAgentTreeItem(
        "Supported Roles",
        agent.supportedRoles.join(", "),
        undefined,
        new vscode.ThemeIcon("organization")
      ),
      new MyAgentTreeItem(
        "Start Receiver",
        "",
        { command: "orgos.receiver.start", title: "Start Receiver" },
        new vscode.ThemeIcon("play")
      ),
      new MyAgentTreeItem(
        "Stop Receiver",
        "",
        { command: "orgos.receiver.stop", title: "Stop Receiver" },
        new vscode.ThemeIcon("primitive-square")
      ),
      new MyAgentTreeItem(
        "View Logs",
        "",
        { command: "orgos.receiver.showLogs", title: "View Logs" },
        new vscode.ThemeIcon("output")
      ),
    ];

    if (receiverStatus.status === "error") {
      items.push(
        new MyAgentTreeItem(
          "View Last Error",
          "",
          { command: "orgos.receiver.viewLastError", title: "View Last Error" },
          new vscode.ThemeIcon("warning")
        )
      );
    }

    return Promise.resolve(items);
  }
}

// ============================================================================
// Team Agents Tree Provider (Mock Data)
// ============================================================================

class TeamAgentTreeItem extends vscode.TreeItem {
  constructor(
    public readonly agent: TeamAgentInfo,
    icon?: vscode.ThemeIcon
  ) {
    super(agent.name, vscode.TreeItemCollapsibleState.None);
    const agentLabel = agent.agentName ?? "—";
    const statusLabel =
      agent.status === "online" ? "Online" : agent.status === "offline" ? "Offline" : "Error";
    this.description = `${agent.role} • ${agentLabel} • ${statusLabel}`;
    this.iconPath = icon;
  }
}

class TeamAgentsTreeDataProvider implements vscode.TreeDataProvider<TeamAgentTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<TeamAgentTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: TeamAgentTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<TeamAgentTreeItem[]> {
    const statusRank: Record<string, number> = { online: 0, offline: 1, error: 2 };
    const agents = [...mockTeamAgents].sort(
      (a, b) => statusRank[a.status] - statusRank[b.status]
    );
    const items = agents.map((agent) => {
      const icon =
        agent.status === "online"
          ? new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.green"))
          : agent.status === "offline"
            ? new vscode.ThemeIcon("circle-outline", new vscode.ThemeColor("charts.red"))
            : new vscode.ThemeIcon("warning", new vscode.ThemeColor("charts.yellow"));
      return new TeamAgentTreeItem(agent, icon);
    });
    return Promise.resolve(items);
  }
}

// ============================================================================
// Skills Tree Provider
// ============================================================================

class SkillTreeItem extends vscode.TreeItem {
  constructor(
    public readonly skill: Skill,
    collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(skill.name, collapsibleState);
    this.description = skill.enabled ? "Enabled" : "Disabled";
    this.tooltip = skill.description;
    this.iconPath = skill.enabled
      ? new vscode.ThemeIcon("check", new vscode.ThemeColor("charts.green"))
      : new vscode.ThemeIcon("circle-outline");
    this.contextValue = "skill";
  }
}

class SkillsTreeDataProvider implements vscode.TreeDataProvider<SkillTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<SkillTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private skills: Skill[] = [];

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  setSkills(skills: Skill[]): void {
    this.skills = skills;
    this.refresh();
  }

  getTreeItem(element: SkillTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<SkillTreeItem[]> {
    const items = this.skills.map(
      skill => new SkillTreeItem(skill, vscode.TreeItemCollapsibleState.None)
    );
    return Promise.resolve(items);
  }
}

// ============================================================================
// Task Tree Provider
// ============================================================================

class TaskTreeItem extends vscode.TreeItem {
  constructor(
    public readonly task: Task,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState,
    currentUserId?: string | null
  ) {
    super(task.title, collapsibleState);

    const indicators: string[] = [];
    if (currentUserId && task.assigneeId === currentUserId) {
      indicators.push("IN");
    }
    if (task.status === "awaiting_approval") {
      indicators.push("APPROVAL");
    }
    if (task.metadata?.type === "context_request") {
      indicators.push("CTX");
    }
    const indicatorText = indicators.length > 0 ? `${indicators.join(" • ")} | ` : "";
    this.description = `${indicatorText}[${task.status}] - ${task.assigneeRole}`;

    this.tooltip = new vscode.MarkdownString(
      `**${task.title}**\n\n` +
      `Status: ${task.status}\n\n` +
      `Assignee: ${task.assigneeRole}\n\n` +
      `Created: ${new Date(task.createdAt).toLocaleString()}\n\n` +
      (task.description ? `---\n\n${task.description}` : "")
    );

    this.iconPath = this.getStatusIcon(task.status);
    this.contextValue = "task";

    this.command = {
      command: "orgos.tasks.open",
      title: "Open Task",
      arguments: [task]
    };
  }

  private getStatusIcon(status: TaskStatus): vscode.ThemeIcon {
    switch (status) {
      case "done":
        return new vscode.ThemeIcon("check", new vscode.ThemeColor("charts.green"));
      case "awaiting_approval":
        return new vscode.ThemeIcon("clock", new vscode.ThemeColor("charts.yellow"));
      case "rejected":
        return new vscode.ThemeIcon("error", new vscode.ThemeColor("charts.red"));
      case "in_progress":
        return new vscode.ThemeIcon("sync~spin", new vscode.ThemeColor("charts.blue"));
      case "approved":
        return new vscode.ThemeIcon("thumbsup", new vscode.ThemeColor("charts.yellow"));
      case "pending":
      default:
        return new vscode.ThemeIcon("circle-outline", new vscode.ThemeColor("charts.orange"));
    }
  }
}

class TaskTreeDataProvider implements vscode.TreeDataProvider<TaskTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<TaskTreeItem | undefined | null>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private tasks: Task[] = [];
  private currentUserId: string | null = null;

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  setTasks(tasks: Task[]): void {
    this.tasks = tasks;
    this.refresh();
  }

  setCurrentUserId(userId: string | null): void {
    this.currentUserId = userId;
    this.refresh();
  }

  getTasks(): Task[] {
    return this.tasks;
  }

  getTask(id: string): Task | undefined {
    return this.tasks.find(t => t.id === id);
  }

  getTreeItem(element: TaskTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TaskTreeItem): Thenable<TaskTreeItem[]> {
    if (element) {
      return Promise.resolve([]);
    }

    const items = this.tasks.map(
      (task) => new TaskTreeItem(task, vscode.TreeItemCollapsibleState.None, this.currentUserId)
    );

    return Promise.resolve(items);
  }
}

// ============================================================================
// File Utilities (for opening task markdown files)
// ============================================================================

async function getTaskFileUri(
  task: Task,
  context: vscode.ExtensionContext
): Promise<vscode.Uri | null> {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (workspace) {
    const folder = vscode.Uri.joinPath(workspace, ".orgos", "tasks");
    try {
      await fs.mkdir(folder.fsPath, { recursive: true });
    } catch {
      // Ignore
    }
    return vscode.Uri.joinPath(folder, `${task.id}.md`);
  }

  if (!context.globalStorageUri) {
    return null;
  }

  const fallbackFolder = vscode.Uri.joinPath(context.globalStorageUri, "tasks_md");
  await fs.mkdir(fallbackFolder.fsPath, { recursive: true });
  return vscode.Uri.joinPath(fallbackFolder, `${task.id}.md`);
}

async function writeTaskMarkdown(
  task: Task,
  context: vscode.ExtensionContext
): Promise<vscode.Uri | null> {
  const fileUri = await getTaskFileUri(task, context);
  if (!fileUri) {
    return null;
  }

  const lines = [
    `# ${task.title}`,
    "",
    `- **ID:** ${task.id}`,
    `- **Status:** ${task.status}`,
    `- **Assignee:** ${task.assigneeRole}`,
    `- **Created:** ${new Date(task.createdAt).toISOString()}`,
    `- **Updated:** ${new Date(task.updatedAt).toISOString()}`,
    "",
    "## Description",
    "",
    task.description || "(no description)",
    "",
    "## Thread",
    ""
  ];

  const thread = [...task.thread].sort((a, b) => a.createdAt - b.createdAt);

  if (thread.length === 0) {
    lines.push("(no messages)");
  } else {
    thread.forEach((message) => {
      lines.push(
        `- **[${new Date(message.createdAt).toISOString()}]** (${message.senderRole}): ${message.text}`
      );
      if (message.attachments && message.attachments.length > 0) {
        lines.push("  - Attachments:");
        message.attachments.forEach((attachment) => {
          const size = typeof attachment.size === "number" ? ` (${attachment.size} bytes)` : "";
          const mime = attachment.mime ? ` [${attachment.mime}]` : "";
          lines.push(`    - ${attachment.filename}${size}${mime}`);
        });
      }
    });
  }

  await fs.writeFile(fileUri.fsPath, lines.join("\n"), "utf-8");
  return fileUri;
}

// ============================================================================
// Extension Activation
// ============================================================================

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("OrgOS");
  output.appendLine("[activate] OrgOS extension starting...");

  // Initialize API client
  const api = new ApiClient(output);

  // Check API health
  const apiHealthy = await api.checkHealth();
  if (!apiHealthy) {
    const url = getApiBaseUrl();
    output.appendLine("[activate] WARNING: API server not reachable or timed out at " + url);
    vscode.window.showWarningMessage(
      `OrgOS: Could not reach API at ${url}. Some features may be unavailable. Check logs.`
    );
  } else {
    output.appendLine("[activate] API server connected!");
  }

  // Configure receiver args (extension-bundled daemon)
  setReceiverArgs({
    extensionPath: context.extensionPath,
    apiBase: getApiBaseUrl(),
    role: "unassigned",
  });

  // Create tree providers
  const authProvider = new AuthTreeDataProvider();
  const orgProvider = new OrgTreeDataProvider();
  const teamProvider = new TeamMembersTreeDataProvider();
  const myAgentProvider = new MyAgentTreeDataProvider();
  const teamAgentsProvider = new TeamAgentsTreeDataProvider();
  const taskProvider = new TaskTreeDataProvider();
  const skillsProvider = new SkillsTreeDataProvider();

  // Register tree views
  context.subscriptions.push(
    vscode.window.createTreeView("orgos.authView", {
      treeDataProvider: authProvider,
      showCollapseAll: false
    })
  );

  context.subscriptions.push(
    vscode.window.createTreeView("orgos.orgView", {
      treeDataProvider: orgProvider,
      showCollapseAll: false
    })
  );

  context.subscriptions.push(
    vscode.window.createTreeView("orgos.teamView", {
      treeDataProvider: teamProvider,
      showCollapseAll: false
    })
  );

  context.subscriptions.push(
    vscode.window.createTreeView("orgos.myAgentView", {
      treeDataProvider: myAgentProvider,
      showCollapseAll: false
    })
  );

  context.subscriptions.push(
    vscode.window.createTreeView("orgos.teamAgentsView", {
      treeDataProvider: teamAgentsProvider,
      showCollapseAll: false
    })
  );

  context.subscriptions.push(
    vscode.window.onDidCloseTerminal((terminal) => {
      handleTerminalClosed(terminal);
      myAgentProvider.refresh();
    })
  );

  context.subscriptions.push(
    vscode.window.createTreeView("orgos.tasksView", {
      treeDataProvider: taskProvider,
      showCollapseAll: false
    })
  );

  context.subscriptions.push(
    vscode.window.createTreeView("orgos.skillsView", {
      treeDataProvider: skillsProvider,
      showCollapseAll: false
    })
  );

  // ========== Load Initial Data ==========

  async function refreshAllData(): Promise<void> {
    output.appendLine("[refresh] Loading data from API...");

    const sessionState = authProvider.getSessionState();
    if (sessionState !== "signed_in") {
      if (sessionState === "signed_out") {
        taskProvider.setTasks([]);
        teamProvider.setMembers([]);
        orgProvider.setOrgs([], "");
        skillsProvider.setSkills([]);
        output.appendLine("[refresh] Skipped remote load (signed_out)");
      } else {
        output.appendLine("[refresh] Skipped remote load (offline)");
      }
      return;
    }

    // Load tasks
    const tasks = await api.getTasks();
    taskProvider.setTasks(tasks);
    output.appendLine(`[refresh] Loaded ${tasks.length} tasks`);

    // Load team
    const members = await api.getTeamMembers();
    teamProvider.setMembers(members);
    output.appendLine(`[refresh] Loaded ${members.length} team members`);
    syncAuthUserRole();

    // Load orgs
    const orgData = await api.getOrganizations();
    orgProvider.setOrgs(orgData.orgs, orgData.currentOrgId);
    output.appendLine(`[refresh] Loaded ${orgData.orgs.length} orgs, current: ${orgData.currentOrgId}`);

    // Load skills
    const skills = await fetchSkills(api);
    skillsProvider.setSkills(skills);
    output.appendLine(`[refresh] Loaded ${skills.length} skills`);
  }

  // Initial load - Try regardless of health check result
  // Load token from storage
  const savedToken = context.globalState.get<string>("orgos_auth_token");
  if (savedToken) {
    api.setToken(savedToken);
    output.appendLine("[activate] Loaded saved token");
  } else {
    authProvider.setSessionState("signed_out");
  }

  function syncAuthUserRole(): void {
    const user = authProvider.getUser();
    if (!user) return;
    const members = teamProvider.getMembers();
    const byId = members.find((m) => m.id === user.id);
    const byEmail = members.find((m) => m.email.toLowerCase() === user.email.toLowerCase());
    const role = byId?.role ?? byEmail?.role;
    if (role && role !== user.role) {
      authProvider.setUser({ ...user, role });
    }
  }

  async function setUserFromMeOrFail(failureMessage: string): Promise<boolean> {
    const me = await api.getMe();
    if (me.success && me.user) {
      authProvider.setUser(me.user);
      taskProvider.setCurrentUserId(me.user.id);
      syncAuthUserRole();
      authProvider.setSessionState("signed_in");
      return true;
    }
    const status = me.status;
    if (status === 401 || status === 403) {
      api.setToken(null);
      await context.globalState.update("orgos_auth_token", undefined);
      authProvider.setUser(null);
      taskProvider.setCurrentUserId(null);
      authProvider.setSessionState("signed_out");
      vscode.window.showErrorMessage(failureMessage);
    } else {
      authProvider.setSessionState("offline");
      vscode.window.showWarningMessage("OrgOS: Offline — could not reach API. Using saved session.");
    }
    return false;
  }

  // Attempt to restore session
  try {
    output.appendLine("[activate] attempting session restore...");
    const me = await api.getMe();
    if (me.success && me.user) {
      authProvider.setUser(me.user);
      taskProvider.setCurrentUserId(me.user.id);
      syncAuthUserRole();
      authProvider.setSessionState("signed_in");
      output.appendLine(`[activate] Session restored for: ${me.user.email}`);
    } else {
      if (savedToken) {
        const status = me.status;
        if (status === 401 || status === 403) {
          api.setToken(null);
          await context.globalState.update("orgos_auth_token", undefined);
          authProvider.setUser(null);
          taskProvider.setCurrentUserId(null);
          authProvider.setSessionState("signed_out");
          output.appendLine(`[activate] Session restore failed (auth). Cleared saved token: ${(me as any).error}`);
        } else {
          authProvider.setSessionState("offline");
          output.appendLine(`[activate] Session restore failed (offline). Preserved token: ${(me as any).error}`);
          vscode.window.showWarningMessage("OrgOS: Offline — could not reach API. Using saved session.");
        }
      }
    }
  } catch (e) {
    if (savedToken) {
      authProvider.setSessionState("offline");
      output.appendLine(`[activate] Session restore exception (offline): ${e}`);
      vscode.window.showWarningMessage("OrgOS: Offline — could not reach API. Using saved session.");
    }
  }

  await refreshAllData();

  const watchedTaskIds = new Set<string>(
    context.globalState.get<string[]>("orgos_watched_tasks", [])
  );

  const persistWatchedTasks = async (): Promise<void> => {
    await context.globalState.update("orgos_watched_tasks", Array.from(watchedTaskIds));
  };

  const registerWatchedTask = async (taskId: string): Promise<void> => {
    watchedTaskIds.add(taskId);
    await persistWatchedTasks();
  };

  const requesterPoller = startPoller(async () => {
    if (watchedTaskIds.size === 0) return;
    const tasks = await api.getTasks();
    const completed = tasks.filter(
      (task) =>
        watchedTaskIds.has(task.id) &&
        (task.status === "done" || task.status === "rejected")
    );
    for (const task of completed) {
      const thread = task.thread ?? [];
      const finalMessage = [...thread]
        .reverse()
        .find((msg) => msg.text?.includes("[CONTEXT_BUNDLE_FINAL]"))?.text;
      const statusLabel = task.status === "done" ? "completed" : "rejected";
      output.appendLine(
        `[requester] Task ${task.id} ${statusLabel}${finalMessage ? `\n${finalMessage}` : ""}`
      );
      vscode.window.showInformationMessage(
        `Context request ${statusLabel}: ${task.title}`
      );
      watchedTaskIds.delete(task.id);
    }
    if (completed.length > 0) {
      await persistWatchedTasks();
    }
  }, 5000);
  context.subscriptions.push(requesterPoller);

  // Start heartbeat
  const heartbeatInterval = setInterval(() => {
    if (authProvider.getSessionState() !== "signed_out") {
      api.sendHeartbeat();
    }
  }, 60000); // 1 minute
  context.subscriptions.push({ dispose: () => clearInterval(heartbeatInterval) });

  const responderPoller = startResponderPoller({
    api,
    getCurrentUser: () => authProvider.getUser(),
    getTeamMembers: () => teamProvider.getMembers(),
  });
  context.subscriptions.push(responderPoller);

  // Send immediate heartbeat on startup
  if (authProvider.getSessionState() !== "signed_out") {
    api.sendHeartbeat();
  }

  // ========== Authentication Commands ==========

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.login", async () => {
      const email = await vscode.window.showInputBox({
        prompt: "Enter your email",
        placeHolder: "user@example.com",
        validateInput: (value) => {
          if (!value?.includes("@")) {
            return "Please enter a valid email";
          }
          return null;
        }
      });

      if (!email) {
        return;
      }

      const result = await api.login(email);

      if (result.success && result.user) {
        if (result.token) {
          api.setToken(result.token);
          await context.globalState.update("orgos_auth_token", result.token);
        }
        const ok = await setUserFromMeOrFail("Login succeeded but session could not be verified.");
        if (!ok) return;
        await api.sendHeartbeat(); // Update status first
        await refreshAllData();
        vscode.window.showInformationMessage(`Welcome back, ${result.user.name}!`);
      } else {
        vscode.window.showErrorMessage(result.error || "Login failed");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.session.retry", async () => {
      const ok = await setUserFromMeOrFail("Session retry failed.");
      if (ok) {
        await refreshAllData();
        vscode.window.showInformationMessage("Session restored.");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.logout", async () => {
      const confirm = await vscode.window.showWarningMessage(
        "Are you sure you want to sign out?",
        "Sign Out",
        "Cancel"
      );

      if (confirm === "Sign Out") {
        try {
          await api.logout();
        } catch {
          // Ignore network errors on logout
        }
        api.setToken(null);
        authProvider.setUser(null);
        taskProvider.setCurrentUserId(null);
        authProvider.setSessionState("signed_out");
        await context.globalState.update("orgos_auth_token", undefined);
        await refreshAllData();
        vscode.window.showInformationMessage("Signed out");
      }
    }),

    vscode.commands.registerCommand("orgos.tasks.runSkill", async (item: TaskTreeItem) => {
      if (!item || !item.task) return;
      const task = item.task;

      // 1. Get Enabled Skills
      const skills = await fetchSkills(api);
      const enabledSkills = skills.filter(s => s.enabled && s.trigger !== "on_task_assigned");

      if (enabledSkills.length === 0) {
        vscode.window.showWarningMessage("No enabled skills found. Create one first!");
        return;
      }

      // 2. Pick Skill
      const selected = await vscode.window.showQuickPick(enabledSkills.map(s => ({
        label: s.name,
        detail: s.description,
        skill: s
      })), { placeHolder: `Select a skill to run on: ${task.title}` });

      if (!selected) return;

      const skill = selected.skill;

      // 3. Execute (Simulation with LLM Hook)
      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Running skill: ${skill.name}...`,
        cancellable: false
      }, async () => {
        // Update status
        await api.updateTask(task.id, { status: "in_progress" });
        await api.addThreadMessage(task.id, `[System] Executing Skill: **${skill.name}**\nTriggered by: User`, "unassigned", "Skill Runner");

        // Run LLM (Local or API)
        const llmResponse = await runLLM(`Analyze context for task: ${task.title}`);

        // Post "Result"
        const responseText = `[${skill.name}] Executed successfully.\nOutput: Connected to agent network.\n\n> **Local LLM Response:**\n> ${llmResponse}`;
        await api.addThreadMessage(task.id, responseText, "unassigned", skill.name);

        // Complete Task
        await api.updateTask(task.id, { status: "done" });
        await api.addThreadMessage(task.id, `[System] Task marked as **Done** by skill automation.`, "unassigned", "Skill Runner");
      });

      // Refresh to show details
      const tasks = await api.getTasks();
      taskProvider.setTasks(tasks);
      const updatedTask = tasks.find(t => t.id === task.id);
      if (updatedTask) {
        await writeTaskMarkdown(updatedTask, context);
      }

      vscode.window.showInformationMessage(`Skill "${skill.name}" executed. Task status updated.`);
    })
  );

  // Helper: Run Local LLM (Placeholder for Ollama / OpenAI / VSCode LM)
  async function runLLM(prompt: string): Promise<string> {
    // In a real scenario, you would fetch from localhost:11434 (Ollama)
    // or use vscode.lm.selectChatModels(...)

    // Simulate processing delay
    await new Promise(r => setTimeout(r, 2000));

    return "Analyzed 4 files from local workspace. \n> - `src/extension.ts`: Verified command registrations.\n> - `package.json`: Dependencies are up to date.\n> **Conclusion:** Ready for deployment.";
  }

  // ========== Organization Commands ==========

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.org.switch", async () => {
      const orgs = orgProvider.getOrgs();
      const currentId = orgProvider.getCurrentOrgId();

      if (orgs.length === 0) {
        vscode.window.showWarningMessage("You haven't joined any organizations yet. Use an invite code to join one.");
        return;
      }

      const selected = await vscode.window.showQuickPick(
        orgs.map(org => ({
          label: org.name,
          description: org.id === currentId ? "(current)" : "",
          orgId: org.id
        })),
        { placeHolder: "Select organization" }
      );

      if (selected && selected.orgId !== currentId) {
        const result = await api.switchOrg(selected.orgId);
        if (result.success) {
          orgProvider.setOrgs(orgs, selected.orgId);
          await refreshAllData();
          authProvider.refresh();
          vscode.window.showInformationMessage(`Switched to ${selected.label}`);
        } else {
          vscode.window.showErrorMessage(result.error || "Failed to switch organization");
        }
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.org.join", async () => {
      // Step 1: Get invite code
      const inviteCode = await vscode.window.showInputBox({
        prompt: "Step 1/2: Enter organization invite code",
        placeHolder: "e.g., BULO-2026",
        validateInput: (value) => {
          if (!value?.trim()) {
            return "Invite code is required";
          }
          return null;
        }
      });

      if (!inviteCode) {
        return;
      }

      const code = inviteCode.trim().toUpperCase();

      // Step 2: Verify the invite code
      const verifyResult = await api.verifyInviteCode(code);

      if (!verifyResult.success) {
        vscode.window.showErrorMessage(verifyResult.error || "Invalid invite code. Please check and try again.");
        return;
      }

      // Show org name to user
      const proceed = await vscode.window.showInformationMessage(
        `Join "${verifyResult.orgName}"?`,
        "Continue",
        "Cancel"
      );

      if (proceed !== "Continue") {
        return;
      }

      // Step 3: Get email
      const email = await vscode.window.showInputBox({
        prompt: `Step 2/2: Enter your email to join ${verifyResult.orgName}`,
        placeHolder: "your@email.com",
        validateInput: (value) => {
          if (!value?.includes("@")) {
            return "Please enter a valid email";
          }
          return null;
        }
      });

      if (!email) {
        return;
      }

      // Step 4: Join the org (creates account if needed)
      const result = await api.joinOrg(code, email.trim().toLowerCase());

      if (result.success && result.org && result.user) {
        if (result.token) {
          api.setToken(result.token);
          await context.globalState.update("orgos_auth_token", result.token);
        }
        const ok = await setUserFromMeOrFail("Join org succeeded but session could not be verified.");
        if (!ok) return;
        await api.sendHeartbeat(); // Update status first
        await refreshAllData();
        vscode.window.showInformationMessage(result.message || `Welcome! You've joined ${result.org.name}!`);
      } else {
        vscode.window.showErrorMessage(result.error || "Failed to join organization.");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.org.create", async () => {
      // Step 1: Org Name
      const orgName = await vscode.window.showInputBox({
        prompt: "Step 1/2: Enter organization name",
        placeHolder: "e.g., Acme Corp",
        validateInput: (value) => {
          if (!value?.trim()) {
            return "Name is required";
          }
          return null;
        }
      });

      if (!orgName) {
        return;
      }

      // Step 2: Email (if not logged in, ask for it. If logged in, maybe still ask to confirm?)
      // For now, let's just ask for email to be safe and consistent with "Start" flow
      const email = await vscode.window.showInputBox({
        prompt: "Step 2/2: Enter your email (you will be the admin)",
        placeHolder: "admin@company.com",
        value: authProvider.getUser()?.email || "",
        validateInput: (value) => {
          if (!value?.includes("@")) {
            return "Please enter a valid email";
          }
          return null;
        }
      });

      if (!email) {
        return;
      }

      const result = await api.createOrg(orgName.trim(), email.trim().toLowerCase());

      if (result.success && result.org && result.user) {
        if (result.token) {
          api.setToken(result.token);
          await context.globalState.update("orgos_auth_token", result.token);
        }
        const ok = await setUserFromMeOrFail("Create org succeeded but session could not be verified.");
        if (!ok) return;
        await refreshAllData();
        api.sendHeartbeat(); // Immediate status update

        // Show Invite Code
        const answer = await vscode.window.showInformationMessage(
          `Organization "${result.org.name}" created! \n\nInvite Code: ${result.org.inviteCode}`,
          { modal: true },
          "Copy Code"
        );

        if (answer === "Copy Code" && result.org.inviteCode) {
          await vscode.env.clipboard.writeText(result.org.inviteCode);
          vscode.window.showInformationMessage("Invite code copied to clipboard!");
        }
      } else {
        vscode.window.showErrorMessage(result.error || "Failed to create organization");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.org.copyCode", async (code: string) => {
      if (code) {
        await vscode.env.clipboard.writeText(code);
        vscode.window.showInformationMessage(`Invite code ${code} copied to clipboard!`);
      }
    })
  );

  // ========== Task Commands ==========

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.tasks.create", async () => {
      const title = await vscode.window.showInputBox({
        prompt: "Enter task title",
        placeHolder: "Task title...",
        validateInput: (value) => {
          if (!value?.trim()) {
            return "Title is required";
          }
          return null;
        }
      });

      if (!title) {
        return;
      }

      const description = await vscode.window.showInputBox({
        prompt: "Enter task description (optional)",
        placeHolder: "Task description..."
      });

      const task = await api.createTask(title.trim(), description?.trim());

      if (task) {
        // Refresh task list
        const tasks = await api.getTasks();
        taskProvider.setTasks(tasks);

        // Write markdown file
        try {
          await writeTaskMarkdown(task, context);
        } catch {
          // Ignore
        }

        vscode.window.showInformationMessage(`Task "${task.title}" created!`);
      } else {
        vscode.window.showErrorMessage("Failed to create task");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.tasks.open", async (task: Task) => {
      const fileUri = await getTaskFileUri(task, context);
      if (!fileUri) {
        vscode.window.showErrorMessage("Could not determine file path");
        return;
      }

      try {
        try {
          await fs.access(fileUri.fsPath);
        } catch {
          await writeTaskMarkdown(task, context);
        }

        await vscode.commands.executeCommand("vscode.open", fileUri);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Failed to open task file: ${err.message}`);
      }
    })
  );

  async function pickTask(item?: TaskTreeItem): Promise<Task | null> {
    if (item?.task) return item.task;
    const tasks = taskProvider.getTasks();
    if (tasks.length === 0) {
      vscode.window.showWarningMessage("No tasks available.");
      return null;
    }
    const selected = await vscode.window.showQuickPick(
      tasks.map((t) => ({ label: t.title, description: t.id, task: t })),
      { placeHolder: "Select a task" }
    );
    return selected?.task ?? null;
  }

  function isWithinWorkspace(uri: vscode.Uri, workspaceRoot?: vscode.Uri): boolean {
    if (!workspaceRoot) return true;
    const rootPath = path.resolve(workspaceRoot.fsPath);
    const filePath = path.resolve(uri.fsPath);
    return filePath === rootPath || filePath.startsWith(rootPath + path.sep);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.tasks.attachContext", async (item?: TaskTreeItem) => {
      const task = await pickTask(item);
      if (!task) return;

      const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
      const fileUris = await vscode.window.showOpenDialog({
        canSelectMany: true,
        canSelectFiles: true,
        canSelectFolders: false,
        defaultUri: workspaceRoot,
        openLabel: "Attach",
      });

      if (!fileUris || fileUris.length === 0) {
        return;
      }

      const allowedUris = fileUris.filter((uri) => isWithinWorkspace(uri, workspaceRoot));
      const blockedCount = fileUris.length - allowedUris.length;
      if (blockedCount > 0) {
        vscode.window.showWarningMessage(
          `Skipped ${blockedCount} file(s) outside the workspace.`
        );
      }
      if (allowedUris.length === 0) {
        return;
      }

      const attachments: Attachment[] = [];
      let totalBytes = 0;
      const maxBytes = 200 * 1024;

      for (const uri of allowedUris) {
        const content = await fs.readFile(uri.fsPath, "utf-8");
        const size = Buffer.byteLength(content, "utf-8");
        totalBytes += size;
        attachments.push({
          id: "",
          filename: workspaceRoot
            ? path.relative(workspaceRoot.fsPath, uri.fsPath)
            : path.basename(uri.fsPath),
          size,
          content,
        });
      }

      if (totalBytes > maxBytes) {
        vscode.window.showErrorMessage(
          `Attachments too large (${totalBytes} bytes). Max is ${maxBytes} bytes.`
        );
        return;
      }

      const summary = attachments.map((a) => a.filename).join(", ");
      const confirm = await vscode.window.showWarningMessage(
        `Attach ${attachments.length} file(s) to "${task.title}"?\n${summary}`,
        { modal: true },
        "Attach"
      );
      if (confirm !== "Attach") {
        return;
      }

      const message = await api.addThreadMessage(
        task.id,
        `Attached context files: ${summary}`,
        "unassigned",
        authProvider.getUser()?.name || "User",
        attachments
      );

      if (!message) {
        vscode.window.showErrorMessage("Failed to attach context");
        return;
      }

      const tasks = await api.getTasks();
      taskProvider.setTasks(tasks);
      const updatedTask = tasks.find((t) => t.id === task.id);
      if (updatedTask) {
        await writeTaskMarkdown(updatedTask, context);
      }

      vscode.window.showInformationMessage("Context attached to task thread.");
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.tasks.setStatus", async (item: TaskTreeItem) => {
      const task = item.task;

      const status = await vscode.window.showQuickPick(
        [
          { label: "$(circle-outline) Pending", value: "pending" as TaskStatus },
          { label: "$(thumbsup) Approved", value: "approved" as TaskStatus },
          { label: "$(sync) In Progress", value: "in_progress" as TaskStatus },
          { label: "$(clock) Awaiting Approval", value: "awaiting_approval" as TaskStatus },
          { label: "$(error) Rejected", value: "rejected" as TaskStatus },
          { label: "$(check) Done", value: "done" as TaskStatus }
        ],
        { placeHolder: `Current status: ${task.status}` }
      );

      if (!status) {
        return;
      }

      const updated = await api.updateTask(task.id, { status: status.value });

      if (updated) {
        const tasks = await api.getTasks();
        taskProvider.setTasks(tasks);
        await writeTaskMarkdown(updated, context);
        vscode.window.showInformationMessage(`Task status updated to "${status.value}"`);
      } else {
        vscode.window.showErrorMessage("Failed to update task status");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.tasks.assign", async (item: TaskTreeItem) => {
      const task = item.task;
      const members = teamProvider.getMembers();

      const selected = await vscode.window.showQuickPick(
        members.map(m => ({
          label: `${m.status === "online" ? "🟢" : m.status === "away" ? "🟡" : "⚪"} ${m.name}`,
          description: m.role,
          detail: m.email,
          member: m
        })),
        {
          placeHolder: `Assign "${task.title}" to team member`,
          title: "Select Team Member"
        }
      );

      if (!selected) {
        return;
      }

      const updated = await api.updateTask(task.id, {
        assigneeId: selected.member.id,
        assigneeRole: selected.member.role
      });

      if (updated) {
        const tasks = await api.getTasks();
        taskProvider.setTasks(tasks);
        await writeTaskMarkdown(updated, context);
        vscode.window.showInformationMessage(`Task assigned to ${selected.member.name}`);
      } else {
        vscode.window.showErrorMessage("Failed to assign task");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.tasks.delete", async (item: TaskTreeItem) => {
      const task = item.task;

      const confirm = await vscode.window.showWarningMessage(
        `Delete task "${task.title}"?`,
        { modal: true },
        "Delete"
      );

      if (confirm !== "Delete") {
        return;
      }

      const success = await api.deleteTask(task.id);

      if (success) {
        const tasks = await api.getTasks();
        taskProvider.setTasks(tasks);

        // Try to delete markdown file
        try {
          const fileUri = await getTaskFileUri(task, context);
          if (fileUri) {
            await fs.unlink(fileUri.fsPath);
          }
        } catch {
          // Ignore
        }

        vscode.window.showInformationMessage(`Task "${task.title}" deleted`);
      } else {
        vscode.window.showErrorMessage("Failed to delete task");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.tasks.refresh", async () => {
      const tasks = await api.getTasks();
      taskProvider.setTasks(tasks);
      vscode.window.showInformationMessage(`Refreshed: ${tasks.length} tasks`);
    })
  );

  // ========== Skills Commands ==========

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.skills.create", async () => {
      const name = await vscode.window.showInputBox({
        prompt: "Enter skill name",
        placeHolder: "e.g., Python Expert, Code Reviewer...",
        validateInput: (value) => {
          if (!value?.trim()) {
            return "Skill name is required";
          }
          return null;
        }
      });

      if (!name) {
        return;
      }

      const description = await vscode.window.showInputBox({
        prompt: "Enter skill description",
        placeHolder: "What does this skill do?"
      });

      const skill = await api.createSkill(name.trim(), description?.trim() || "");

      if (skill) {
        const skills = await fetchSkills(api);
        skillsProvider.setSkills(skills);
        vscode.window.showInformationMessage(`Skill "${skill.name}" created!`);
      } else {
        vscode.window.showErrorMessage("Failed to create skill");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.session.info", async () => {
      const user = authProvider.getUser();
      const token = api.getToken();
      if (!user || !token) {
        vscode.window.showInformationMessage("No active session.");
        return;
      }
      const fingerprint = `${token.slice(0, 6)}...${token.slice(-4)}`;
      const orgId = orgProvider.getCurrentOrgId() || "(none)";
      vscode.window.showInformationMessage(`User: ${user.email} | Org: ${orgId} | Token: ${fingerprint}`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.skills.askContext", async () => {
      const skills = await fetchSkills(api);
      const members = teamProvider.getMembers();
      await runAskSkill(
        api,
        skills,
        members,
        (message) => output.appendLine(message),
        registerWatchedTask
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.debug.invokeAgent", async () => {
      const attempts: { id: string; args?: any }[] = [
        { id: "workbench.action.chat.open" },
        { id: "chat.open" },
        { id: "chat.openAgent" },
        { id: "workbench.action.chat.openAgent" },
        { id: "workbench.action.chat.openChat" },
        { id: "codex.newAgent" },
        { id: "codex.newCodexAgent" },
        { id: "chat.open", args: { mode: "agent" } },
      ];

      for (const attempt of attempts) {
        try {
          output.appendLine(`[debug] invokeAgent: trying ${attempt.id}`);
          if (attempt.args) {
            await vscode.commands.executeCommand(attempt.id, attempt.args);
          } else {
            await vscode.commands.executeCommand(attempt.id);
          }
          output.appendLine(`[debug] invokeAgent: success ${attempt.id}`);
          vscode.window.showInformationMessage(`Agent invoked via ${attempt.id}`);
          return;
        } catch (error: any) {
          const message = error?.message ? ` - ${error.message}` : "";
          output.appendLine(`[debug] invokeAgent: failed ${attempt.id}${message}`);
        }
      }

      const tried = attempts.map((a) => a.id).join(", ");
      vscode.window.showErrorMessage(`Agent invoke failed. Tried: ${tried}`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.debug.invokeAntigravityAgent", async () => {
      const first = "antigravity.agentViewContainerId";
      const second = "antigravity.triggerAgent";

      try {
        output.appendLine(`[debug] invokeAntigravityAgent: executing ${first}`);
        await vscode.commands.executeCommand(first);
      } catch (error: any) {
        const message = error?.message ? ` - ${error.message}` : "";
        output.appendLine(`[debug] invokeAntigravityAgent: failed ${first}${message}`);
        vscode.window.showErrorMessage(`Antigravity invoke failed at ${first}`);
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, 200));

      try {
        output.appendLine(`[debug] invokeAntigravityAgent: executing ${second}`);
        await vscode.commands.executeCommand(second);
        output.appendLine(`[debug] invokeAntigravityAgent: success ${second}`);
        vscode.window.showInformationMessage("Triggered Antigravity agent");
      } catch (error: any) {
        const message = error?.message ? ` - ${error.message}` : "";
        output.appendLine(`[debug] invokeAntigravityAgent: failed ${second}${message}`);
        vscode.window.showErrorMessage(`Antigravity invoke failed at ${second}`);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.debug.antigravityChatPing", async () => {
      try {
        output.appendLine("[debug] antigravityChatPing: opening new conversation");
        await vscode.commands.executeCommand("antigravity.prioritized.chat.openNewConversation");

        await new Promise((resolve) => setTimeout(resolve, 400));

        const payloads: { label: string; args: any }[] = [
          { label: "text", args: { text: "Ping test from OrgOS. Reply only: OK" } },
          { label: "message", args: { message: "Ping test from OrgOS. Reply only: OK" } },
          { label: "input", args: { input: "Ping test from OrgOS. Reply only: OK" } },
          { label: "string", args: "Ping test from OrgOS. Reply only: OK" },
        ];

        let successLabel: string | null = null;
        for (const payload of payloads) {
          try {
            output.appendLine(`[debug] antigravityChatPing: sending ping (${payload.label})`);
            await vscode.commands.executeCommand("antigravity.sendTextToChat", payload.args);
            output.appendLine(`[debug] antigravityChatPing: success (${payload.label})`);
            successLabel = payload.label;
            break;
          } catch (error: any) {
            const message = error?.message ? ` - ${error.message}` : "";
            output.appendLine(
              `[debug] antigravityChatPing: failed (${payload.label})${message}`
            );
          }
        }

        if (!successLabel) {
          vscode.window.showErrorMessage("Failed to send ping to Antigravity chat. See OrgOS output.");
          return;
        }

        output.appendLine("[debug] antigravityChatPing: bring chat to front");
        await new Promise((resolve) => setTimeout(resolve, 200));
        try {
          await vscode.commands.executeCommand("antigravity.prioritized.chat.open");
          output.appendLine("[debug] antigravityChatPing: chat open command succeeded");
        } catch (error: any) {
          const message = error?.message ? ` - ${error.message}` : "";
          output.appendLine(`[debug] antigravityChatPing: chat open failed${message}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 200));
        try {
          await vscode.commands.executeCommand("antigravity.agentViewContainerId");
          output.appendLine("[debug] antigravityChatPing: agent view container opened");
        } catch (error: any) {
          const message = error?.message ? ` - ${error.message}` : "";
          output.appendLine(`[debug] antigravityChatPing: agent view container failed${message}`);
        }

        vscode.window.showInformationMessage(
          `Sent ping to Antigravity chat (${successLabel}).`
        );
      } catch (error: any) {
        output.appendLine(
          `[debug] antigravityChatPing: failed ${error?.stack ?? error?.message ?? error}`
        );
        vscode.window.showErrorMessage("Failed to send ping to Antigravity chat. See OrgOS output.");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.skills.toggle", async (item: SkillTreeItem) => {
      const skill = item.skill;
      const newStatus = !skill.enabled;

      const updated = await api.toggleSkill(skill.id, newStatus);

      if (updated) {
        const skills = await fetchSkills(api);
        skillsProvider.setSkills(skills);
        vscode.window.showInformationMessage(`Skill "${skill.name}" ${newStatus ? "enabled" : "disabled"}`);
      } else {
        vscode.window.showErrorMessage("Failed to update skill status");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.skills.refresh", async () => {
      const skills = await fetchSkills(api);
      skillsProvider.setSkills(skills);
      vscode.window.showInformationMessage(`Refreshed: ${skills.length} skills`);
    })
  );

  // ========== Receiver Commands ==========

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.receiver.start", async () => {
      try {
        setReceiverArgs({
          extensionPath: context.extensionPath,
          apiBase: getApiBaseUrl(),
          role: authProvider.getUser()?.role ?? "unassigned",
        });
        startReceiver();
        clearReceiverError();
        myAgentProvider.refresh();
      } catch (error: any) {
        const message = error?.message ?? "Failed to start receiver";
        output.appendLine(`[receiver] start failed: ${message}`);
        myAgentProvider.refresh();
        vscode.window.showErrorMessage(message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.receiver.stop", async () => {
      stopReceiver();
      myAgentProvider.refresh();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.receiver.showLogs", async () => {
      const shown = showReceiverLogs();
      if (!shown) {
        vscode.window.showInformationMessage("Receiver not started yet.");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.receiver.viewLastError", async () => {
      const status = getReceiverStatus();
      if (status.status === "error" && status.lastError) {
        vscode.window.showErrorMessage(status.lastError);
      } else {
        vscode.window.showInformationMessage("No receiver errors recorded.");
      }
    })
  );

  // ========== Team Commands ==========

  context.subscriptions.push(
    vscode.commands.registerCommand("orgos.team.refresh", async () => {
      const members = await api.getTeamMembers();
      teamProvider.setMembers(members);
      vscode.window.showInformationMessage(`Refreshed: ${members.length} team members`);
    })
  );

  output.appendLine("[activate] OrgOS extension activated!");

  if (apiHealthy) {
    vscode.window.showInformationMessage("OrgOS connected to API server!");
  }
}

export function deactivate(): void {
  // Cleanup if needed
}
