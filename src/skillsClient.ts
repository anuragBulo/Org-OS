export type SkillTrigger = "on_task_create" | "on_message" | "manual" | "on_task_assigned";

export interface Skill {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  orgId: string;
  trigger?: SkillTrigger;
  action?: string;
  code?: string;
  schema?: unknown;
}

export interface SkillsApi {
  getSkills(): Promise<Skill[]>;
}

export async function fetchSkills(api: SkillsApi): Promise<Skill[]> {
  return api.getSkills();
}
