import { Router, Request, Response } from "express";
import {
    getSkillsByOrg,
    getSkillById,
    createSkill,
    updateSkill,
    getAuthState,
    getUserOrganizations,
    validateToken,
    createTask,
} from "../store/LocalStore";
import { RunSkillRequest, Skill, Task } from "../types";

const router = Router();

// Middleware to check authentication
const checkAuth = (req: Request, res: Response, next: any) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.replace("Bearer ", "");

    if (!token) {
        return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const userId = validateToken(token);
    if (!userId) {
        return res.status(401).json({ success: false, error: "Invalid token" });
    }

    // Attach userId to request if needed
    (req as any).userId = userId;
    next();
};

// GET /api/skills - List skills for current org
router.get("/", checkAuth, (req: Request, res: Response) => {
    const state = getAuthState();

    if (!state.currentOrgId) {
        return res.status(400).json({ success: false, error: "No organization selected on server" });
    }

    const skills = getSkillsByOrg(state.currentOrgId);
    const staticSkills: Skill[] = [
        {
            id: "ask.context_request",
            name: "Ask for Context (Network)",
            description: "Create a context request task for the OrgOS network.",
            enabled: true,
            orgId: state.currentOrgId,
            trigger: "manual",
            action: "context_request.ask",
            schema: {
                topic: "string",
                questions: "string[]",
                targetRole: ["frontend", "backend", "lead"],
                constraints: { maxFiles: "number", maxBytes: "number" }
            }
        },
        {
            id: "respond.context_request",
            name: "Respond to Context Request",
            description: "Auto-respond to assigned context requests with approval step.",
            enabled: true,
            orgId: state.currentOrgId,
            trigger: "on_task_assigned",
            action: "context_request.respond",
            schema: {
                type: "context_request"
            }
        }
    ];

    const merged = new Map<string, Skill>();
    for (const skill of skills) {
        merged.set(skill.id, skill);
    }
    for (const skill of staticSkills) {
        if (!merged.has(skill.id)) {
            merged.set(skill.id, skill);
        }
    }

    console.log(`[Skills] GET for org ${state.currentOrgId}: ${merged.size} skills`);

    res.json({
        success: true,
        data: Array.from(merged.values()),
    });
});

// POST /api/skills - Create new skill
router.post("/", checkAuth, (req: Request, res: Response) => {
    const { name, description, trigger, action, code } = req.body as any;
    const state = getAuthState();

    if (!name) {
        return res.status(400).json({ success: false, error: "Skill name is required" });
    }

    if (!state.currentOrgId) {
        return res.status(400).json({ success: false, error: "No organization selected on server" });
    }

    const newSkill: Skill = {
        id: `skill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        description: description || "",
        enabled: true,
        orgId: state.currentOrgId,
        trigger: trigger || "manual",
        action,
        code
    };

    const created = createSkill(newSkill);

    console.log(`[Skills] Created skill: ${created.name}`);
    res.json({ success: true, data: created });
});

// PUT /api/skills/:id/toggle - Enable/Disable skill
router.put("/:id/toggle", checkAuth, (req: Request, res: Response) => {
    const { id } = req.params;
    const { enabled } = req.body as { enabled: boolean };

    const updated = updateSkill(id, { enabled });

    if (!updated) {
        return res.status(404).json({ success: false, error: "Skill not found" });
    }

    console.log(`[Skills] Toggled ${updated.name} to ${enabled}`);
    res.json({ success: true, data: updated });
});

// POST /api/skills/:id/run - Run skill (creates context-request task)
router.post("/:id/run", checkAuth, (req: Request, res: Response) => {
    const { id } = req.params;
    const body = req.body as RunSkillRequest;

    const skill = getSkillById(id);
    if (!skill) {
        return res.status(404).json({ success: false, error: "Skill not found" });
    }

    if (!skill.enabled) {
        return res.status(400).json({ success: false, error: "Skill is disabled" });
    }

    const title = body.taskTitle?.trim() || `[Context Request] ${skill.name}`;
    const now = Date.now();
    const task: Task = {
        id: `task_${now}_${Math.random().toString(36).slice(2, 8)}`,
        title,
        description: skill.description || "",
        status: "pending",
        assigneeRole: "unassigned",
        createdAt: now,
        updatedAt: now,
        thread: [],
        metadata: {
            type: "context_request",
            skillId: skill.id,
            request: body.request,
        },
    };

    const created = createTask(task);
    console.log(`[Skills] Run ${skill.name} -> task ${created.id}`);

    res.status(201).json({ success: true, data: created });
});

export default router;
