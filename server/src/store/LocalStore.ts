import * as fs from "fs";
import * as path from "path";
import {
    Task,
    TeamMember,
    Organization,
    AuthState,
    User,
} from "../types";

const DATA_DIR = path.join(__dirname, "../../data");

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

// File paths
const TASKS_FILE = path.join(DATA_DIR, "tasks.json");
const TEAM_FILE = path.join(DATA_DIR, "team.json");
const ORGS_FILE = path.join(DATA_DIR, "orgs.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const TOKENS_FILE = path.join(DATA_DIR, "tokens.json");

// Generic read/write helpers
function readJsonFile<T>(filePath: string, defaultValue: T): T {
    try {
        if (fs.existsSync(filePath)) {
            const content = fs.readFileSync(filePath, "utf-8");
            return JSON.parse(content) as T;
        }
    } catch (error) {
        console.error(`Error reading ${filePath}:`, error);
    }
    return defaultValue;
}

function writeJsonFile<T>(filePath: string, data: T): void {
    try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    } catch (error) {
        console.error(`Error writing ${filePath}:`, error);
    }
}

// ============================================================================
// Tasks
// ============================================================================

export function getTasks(): Task[] {
    const tasks = readJsonFile<Task[]>(TASKS_FILE, []);
    let changed = false;
    const normalized = tasks.map((task) => {
        const kind = task.metadata?.kind;
        if (kind === "context-request") {
            const { kind: _kind, ...rest } = task.metadata ?? {};
            changed = true;
            return {
                ...task,
                metadata: {
                    ...rest,
                    type: "context_request",
                },
            };
        }
        return task;
    });
    if (changed) {
        writeJsonFile(TASKS_FILE, normalized);
    }
    return normalized;
}

export function getTask(id: string): Task | undefined {
    const tasks = getTasks();
    return tasks.find((t) => t.id === id);
}

export function createTask(task: Task): Task {
    const tasks = getTasks();
    tasks.unshift(task);
    writeJsonFile(TASKS_FILE, tasks);
    return task;
}

export function updateTask(id: string, updates: Partial<Task>): Task | null {
    const tasks = getTasks();
    const index = tasks.findIndex((t) => t.id === id);
    if (index === -1) {
        return null;
    }
    tasks[index] = { ...tasks[index], ...updates, updatedAt: Date.now() };
    writeJsonFile(TASKS_FILE, tasks);
    return tasks[index];
}

export function claimTask(id: string, claimedBy: string, claimedAt: number): Task | null {
    const tasks = getTasks();
    const index = tasks.findIndex((t) => t.id === id);
    if (index === -1) {
        return null;
    }
    const task = tasks[index];
    const existingClaim = task.metadata?.claimedBy;
    if (task.status !== "pending" || existingClaim) {
        return null;
    }
    const metadata = {
        ...(task.metadata ?? {}),
        claimedBy,
        claimedAt,
        type: task.metadata?.type,
    };
    tasks[index] = {
        ...task,
        status: "in_progress",
        metadata,
        updatedAt: Date.now(),
    };
    writeJsonFile(TASKS_FILE, tasks);
    return tasks[index];
}

export function deleteTask(id: string): boolean {
    const tasks = getTasks();
    const index = tasks.findIndex((t) => t.id === id);
    if (index === -1) {
        return false;
    }
    tasks.splice(index, 1);
    writeJsonFile(TASKS_FILE, tasks);
    return true;
}

// ============================================================================
// Team Members
// ============================================================================

const DEFAULT_TEAM: TeamMember[] = [
    { id: "user_1", name: "Alex Chen", email: "alex@bulo.dev", role: "lead", status: "online", orgId: "org_bulo" },
    { id: "user_2", name: "Sarah Kumar", email: "sarah@bulo.dev", role: "backend", status: "online", orgId: "org_bulo" },
    { id: "user_3", name: "Mike Johnson", email: "mike@bulo.dev", role: "frontend", status: "away", orgId: "org_bulo" },
    { id: "user_4", name: "Lisa Wang", email: "lisa@bulo.dev", role: "backend", status: "offline", orgId: "org_bulo" },
    { id: "agent_1", name: "AI Agent", email: "agent@bulo.dev", role: "unassigned", status: "online", orgId: "org_bulo" },
];

function getDefaultOrgId(): string {
    const orgs = getOrganizations();
    if (orgs.length > 0) return orgs[0].id;
    return "org_bulo";
}

function migrateTeamOrgIds(members: TeamMember[], orgId: string): TeamMember[] {
    let changed = false;
    const updated = members.map((m) => {
        if (!m.orgId) {
            changed = true;
            return { ...m, orgId };
        }
        return m;
    });
    if (changed) {
        writeJsonFile(TEAM_FILE, updated);
    }
    return updated;
}

export function getTeamMembers(orgId?: string): TeamMember[] {
    let members = readJsonFile<TeamMember[]>(TEAM_FILE, []);
    if (members.length === 0) {
        writeJsonFile(TEAM_FILE, DEFAULT_TEAM);
        members = DEFAULT_TEAM;
    }

    const fallbackOrgId = orgId || getAuthState().currentOrgId || getDefaultOrgId();
    members = migrateTeamOrgIds(members, fallbackOrgId);

    if (!orgId) {
        return members;
    }

    return members.filter((m) => m.orgId === orgId);
}

export function getTeamMember(id: string): TeamMember | undefined {
    const members = getTeamMembers();
    return members.find((m) => m.id === id);
}

export function updateTeamMemberStatus(id: string, status: TeamMember["status"]): TeamMember | null {
    const members = getTeamMembers();
    const index = members.findIndex((m) => m.id === id);
    if (index === -1) {
        return null;
    }
    members[index].status = status;
    writeJsonFile(TEAM_FILE, members);
    return members[index];
}

export function ensureTeamMemberForOrg(user: User, orgId: string, role: Role = "unassigned"): void {
    const members = getTeamMembers();
    const existing = members.find((m) => m.id === user.id && m.orgId === orgId);
    if (existing) return;
    members.push({
        id: user.id,
        name: user.name,
        email: user.email,
        role,
        status: "online",
        orgId,
    });
    writeJsonFile(TEAM_FILE, members);
}

// ============================================================================
// Organizations
// ============================================================================

const DEFAULT_ORGS: Organization[] = [
    { id: "org_bulo", name: "Bulo", inviteCode: "BULO-2026", ownerId: "user_1", members: ["user_1", "user_2", "user_3", "user_4", "agent_1"] },
    { id: "org_personal", name: "Personal", inviteCode: "PERSONAL-001", ownerId: "user_1", members: [] },
    { id: "org_alpha", name: "Team Alpha", inviteCode: "ALPHA-TEAM", ownerId: "user_1", members: ["user_1", "user_2"] },
    { id: "org_beta", name: "Team Beta", inviteCode: "BETA-TEAM", ownerId: "user_3", members: ["user_3", "user_4"] },
];

export function getOrganizations(): Organization[] {
    const orgs = readJsonFile<Organization[]>(ORGS_FILE, []);
    if (orgs.length === 0) {
        writeJsonFile(ORGS_FILE, DEFAULT_ORGS);
        return DEFAULT_ORGS;
    }
    return orgs;
}

export function createOrganization(name: string, ownerId: string): Organization {
    const orgs = getOrganizations();

    // Generate simple invite code: Name-Year-Random
    const safeName = name.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 5);
    const random = Math.floor(1000 + Math.random() * 9000);
    const inviteCode = `${safeName}-${random}`;

    const newOrg: Organization = {
        id: `org_${Date.now()}`,
        name,
        inviteCode,
        ownerId,
        members: [ownerId],
    };

    orgs.push(newOrg);
    writeJsonFile(ORGS_FILE, orgs);
    return newOrg;
}

export function getOrgByInviteCode(inviteCode: string): Organization | undefined {
    const orgs = getOrganizations();
    return orgs.find((o) => o.inviteCode.toUpperCase() === inviteCode.toUpperCase());
}

export function getOrgById(orgId: string): Organization | undefined {
    const orgs = getOrganizations();
    return orgs.find((o) => o.id === orgId);
}

export function joinOrganization(inviteCode: string, userId: string): Organization | null {
    const orgs = getOrganizations();
    const index = orgs.findIndex((o) => o.inviteCode.toUpperCase() === inviteCode.toUpperCase());

    if (index === -1) {
        return null;
    }

    // Add user to org if not already a member
    if (!orgs[index].members.includes(userId)) {
        orgs[index].members.push(userId);
        writeJsonFile(ORGS_FILE, orgs);
    }

    return orgs[index];
}

export function getUserOrganizations(userId: string): Organization[] {
    const orgs = getOrganizations();
    return orgs.filter((o) => o.members.includes(userId));
}

// ============================================================================
// Users (for auth)
// ============================================================================

const DEFAULT_USERS: User[] = [
    { id: "user_1", email: "alex@bulo.dev", name: "Alex Chen" },
    { id: "user_2", email: "sarah@bulo.dev", name: "Sarah Kumar" },
    { id: "user_3", email: "mike@bulo.dev", name: "Mike Johnson" },
    { id: "user_4", email: "lisa@bulo.dev", name: "Lisa Wang" },
];

export function getUsers(): User[] {
    const users = readJsonFile<User[]>(USERS_FILE, []);
    if (users.length === 0) {
        writeJsonFile(USERS_FILE, DEFAULT_USERS);
        return DEFAULT_USERS;
    }
    return users;
}

export function getUserByEmail(email: string): User | undefined {
    const users = getUsers();
    return users.find((u) => u.email.toLowerCase() === email.toLowerCase());
}

export function getUserById(id: string): User | undefined {
    const users = getUsers();
    return users.find((u) => u.id === id);
}

export function createUser(email: string): User {
    const users = getUsers();
    const newUser: User = {
        id: `user_${Date.now()}`,
        email: email.toLowerCase(),
        name: email.split("@")[0],
    };
    users.push(newUser);
    writeJsonFile(USERS_FILE, users);
    return newUser;
}

// ============================================================================
// Auth State
// ============================================================================

const DEFAULT_STATE: AuthState = {
    currentUserId: null,
    currentOrgId: "org_bulo",
};

export function getAuthState(): AuthState {
    return readJsonFile<AuthState>(STATE_FILE, DEFAULT_STATE);
}

export function setCurrentUser(userId: string | null): AuthState {
    const state = getAuthState();
    state.currentUserId = userId;
    writeJsonFile(STATE_FILE, state);
    return state;
}

export function setCurrentOrg(orgId: string): AuthState {
    const state = getAuthState();
    state.currentOrgId = orgId;
    writeJsonFile(STATE_FILE, state);
    return state;
}

// ============================================================================
// Skills
// ============================================================================

const SKILLS_FILE = path.join(DATA_DIR, "skills.json");
import { Skill } from "../types";

export function getSkills(): Skill[] {
    return readJsonFile<Skill[]>(SKILLS_FILE, []);
}

export function getSkillById(id: string): Skill | undefined {
    const skills = getSkills();
    return skills.find(s => s.id === id);
}

export function getSkillsByOrg(orgId: string): Skill[] {
    const skills = getSkills();
    return skills.filter(s => s.orgId === orgId);
}

export function createSkill(skill: Skill): Skill {
    const skills = getSkills();
    skills.push(skill);
    writeJsonFile(SKILLS_FILE, skills);
    return skill;
}

export function updateSkill(id: string, updates: Partial<Skill>): Skill | null {
    const skills = getSkills();
    const index = skills.findIndex(s => s.id === id);
    if (index === -1) {
        return null;
    }
    skills[index] = { ...skills[index], ...updates };
    writeJsonFile(SKILLS_FILE, skills);
    return skills[index];
}

// ============================================================================
// Token Management (Simple)
// ============================================================================

// Token Management (Persistent)
// ============================================================================

function getTokensMap(): Record<string, string> {
    return readJsonFile<Record<string, string>>(TOKENS_FILE, {});
}

export function generateToken(userId: string): string {
    const tokens = getTokensMap();
    const token = `token_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    tokens[token] = userId;
    writeJsonFile(TOKENS_FILE, tokens);
    return token;
}

export function revokeTokensForUser(userId: string): void {
    const tokens = getTokensMap();
    let changed = false;
    for (const [token, ownerId] of Object.entries(tokens)) {
        if (ownerId === userId) {
            delete tokens[token];
            changed = true;
        }
    }
    if (changed) {
        writeJsonFile(TOKENS_FILE, tokens);
    }
}

export function issueTokenForUser(userId: string): string {
    revokeTokensForUser(userId);
    const tokens = getTokensMap();
    const token = `token_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    tokens[token] = userId;
    writeJsonFile(TOKENS_FILE, tokens);
    return token;
}

export function validateToken(token: string): string | null {
    const tokens = getTokensMap();
    return tokens[token] ?? null;
}

export function invalidateToken(token: string): void {
    const tokens = getTokensMap();
    delete tokens[token];
    writeJsonFile(TOKENS_FILE, tokens);
}

// ============================================================================
// Heartbeat & Dynamic Status
// ============================================================================

const heartbeats: Record<string, number> = {}; // userId -> timestamp (In-memory is fine for status)

export function registerHeartbeat(userId: string): void {
    heartbeats[userId] = Date.now();
    // Auto-update mock users for demo if needed, but let's keep them static or random
}

export function getUserStatus(userId: string): "online" | "away" | "offline" {
    const last = heartbeats[userId];
    if (!last) return "offline";

    const diff = Date.now() - last;
    if (diff < 2 * 60 * 1000) return "online"; // < 2m = online
    if (diff < 10 * 60 * 1000) return "away";   // < 10m = away
    return "offline";
}

export function getUsersWithStatus(orgId?: string): TeamMember[] {
    const members = getTeamMembers(orgId);
    return members.map((member) => ({
        ...member,
        status: getUserStatus(member.id),
    }));
}
