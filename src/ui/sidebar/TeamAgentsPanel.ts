import type { AgentStatus } from "./MyAgentPanel";

export interface TeamAgentInfo {
  id: string;
  name: string;
  role: string;
  agentName?: string;
  status: AgentStatus;
}

// Mock data for v1. Replace with real data source later.
export const mockTeamAgents: TeamAgentInfo[] = [
  { id: "user_1", name: "Alex Chen", role: "lead", agentName: "Gemini CLI", status: "online" },
  { id: "user_2", name: "Sarah Kumar", role: "backend", agentName: "Codex CLI", status: "online" },
  { id: "user_3", name: "Mike Johnson", role: "frontend", status: "offline" },
  { id: "user_4", name: "Lisa Wang", role: "backend", agentName: "Local HTTP", status: "error" },
];
