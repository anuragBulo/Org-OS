export type AgentType = "CLI" | "HTTP" | "IDE" | "Unknown";
export type AgentStatus = "online" | "offline" | "error";

export interface MyAgentInfo {
  name: string;
  type: AgentType;
  status: AgentStatus;
  lastHeartbeatAt: number;
  supportedRoles: string[];
  lastError?: string;
}

// Mock data for v1. Replace with real data source later.
export const mockMyAgent: MyAgentInfo = {
  name: "Codex CLI",
  type: "CLI",
  status: "online",
  lastHeartbeatAt: Date.now() - 5000,
  supportedRoles: ["frontend", "backend", "lead"],
};
