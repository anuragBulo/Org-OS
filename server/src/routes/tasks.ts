import { Router, Request, Response } from "express";
import { v4 as uuidv4 } from "uuid";
import {
    getTasks,
    getTask,
    createTask,
    updateTask,
    deleteTask,
    getAuthState,
    getOrgById,
    claimTask,
} from "../store/LocalStore";
import {
    Task,
    CreateTaskRequest,
    UpdateTaskRequest,
    AddThreadMessageRequest,
    ApiResponse,
    ThreadMessage,
    Attachment,
} from "../types";

const router = Router();

// GET /api/tasks
router.get("/", (req: Request, res: Response) => {
    const { status, assigneeId } = req.query as { status?: string; assigneeId?: string };
    let tasks = getTasks();
    if (status) {
        tasks = tasks.filter((task) => task.status === status);
    }
    if (assigneeId) {
        tasks = tasks.filter((task) => task.assigneeId === assigneeId);
    }
    console.log(`[Tasks] GET all - ${tasks.length} tasks`);
    res.json({ success: true, data: tasks });
});

// POST /api/tasks
router.post("/", (req: Request, res: Response) => {
    const { title, description, assigneeId, assigneeRole, metadata } = req.body as CreateTaskRequest;

    if (!title?.trim()) {
        return res.status(400).json({ success: false, error: "Title is required" });
    }

    const now = Date.now();
    const task: Task = {
        id: `task_${now}_${uuidv4().slice(0, 8)}`,
        title: title.trim(),
        description: description?.trim() ?? "",
        status: "pending",
        assigneeId,
        assigneeRole: assigneeRole ?? "unassigned",
        createdAt: now,
        updatedAt: now,
        thread: [],
        metadata,
    };

    const created = createTask(task);
    console.log(`[Tasks] Created: ${created.id} - "${created.title}"`);

    res.status(201).json({ success: true, data: created });
});

// GET /api/tasks/:id
router.get("/:id", (req: Request, res: Response) => {
    const { id } = req.params;
    const task = getTask(id);

    if (!task) {
        return res.status(404).json({ success: false, error: "Task not found" });
    }

    res.json({ success: true, data: task });
});

// PUT /api/tasks/:id
router.put("/:id", (req: Request, res: Response) => {
    const { id } = req.params;
    const updates = req.body as UpdateTaskRequest;

    const updated = updateTask(id, updates);

    if (!updated) {
        return res.status(404).json({ success: false, error: "Task not found" });
    }

    console.log(`[Tasks] Updated: ${id}`);
    res.json({ success: true, data: updated });
});

// PATCH /api/tasks/:id
router.patch("/:id", (req: Request, res: Response) => {
    const { id } = req.params;
    const updates = req.body as UpdateTaskRequest;

    const updated = updateTask(id, updates);

    if (!updated) {
        return res.status(404).json({ success: false, error: "Task not found" });
    }

    console.log(`[Tasks] Patched: ${id}`);
    res.json({ success: true, data: updated });
});

// PATCH /api/tasks/:id/claim
router.patch("/:id/claim", (req: Request, res: Response) => {
    const { id } = req.params;
    const { claimedBy } = req.body as { claimedBy?: string };

    if (!claimedBy?.trim()) {
        return res.status(400).json({ success: false, error: "claimedBy is required" });
    }

    const existing = getTask(id);
    if (!existing) {
        return res.status(404).json({ success: false, error: "Task not found" });
    }

    const claimed = claimTask(id, claimedBy.trim(), Date.now());
    if (!claimed) {
        return res.status(409).json({ success: false, error: "Task already claimed or not pending" });
    }

    console.log(`[Tasks] Claimed: ${id} by ${claimedBy}`);
    res.json({ success: true, data: claimed });
});

// DELETE /api/tasks/:id
router.delete("/:id", (req: Request, res: Response) => {
    const { id } = req.params;

    // RBAC: Only Org Owner can delete tasks
    const state = getAuthState();
    if (state.currentOrgId) {
        const org = getOrgById(state.currentOrgId);
        if (org && org.ownerId && (!state.currentUserId || state.currentUserId !== org.ownerId)) {
            return res.status(403).json({ success: false, error: "Only the organization owner can delete tasks." });
        }
    }

    const deleted = deleteTask(id);

    if (!deleted) {
        return res.status(404).json({ success: false, error: "Task not found" });
    }

    console.log(`[Tasks] Deleted: ${id}`);
    res.json({ success: true });
});

// ============================================================================
// Thread Messages
// ============================================================================

// GET /api/tasks/:id/thread
router.get("/:id/thread", (req: Request, res: Response) => {
    const { id } = req.params;
    const task = getTask(id);

    if (!task) {
        return res.status(404).json({ success: false, error: "Task not found" });
    }

    res.json({ success: true, data: task.thread });
});

// POST /api/tasks/:id/thread
router.post("/:id/thread", (req: Request, res: Response) => {
    const { id } = req.params;
    const { text, senderRole, senderId, senderName, attachments } = req.body as AddThreadMessageRequest;

    const task = getTask(id);
    if (!task) {
        return res.status(404).json({ success: false, error: "Task not found" });
    }

    const safeAttachments: Attachment[] = Array.isArray(attachments)
        ? attachments
            .filter((item) => item && typeof item.filename === "string" && item.filename.trim())
            .slice(0, 10)
            .map((item) => ({
                id: `att_${Date.now()}_${uuidv4().slice(0, 8)}`,
                filename: item.filename.trim(),
                mime: typeof item.mime === "string" ? item.mime : undefined,
                size: typeof item.size === "number" ? item.size : undefined,
                content: typeof item.content === "string" ? item.content : undefined,
                contentBase64: typeof item.contentBase64 === "string" ? item.contentBase64 : undefined,
            }))
        : [];

    const cleanText = text?.trim() ?? "";
    if (!cleanText && safeAttachments.length === 0) {
        return res.status(400).json({ success: false, error: "Text or attachments are required" });
    }

    const message: ThreadMessage = {
        id: `msg_${Date.now()}_${uuidv4().slice(0, 8)}`,
        taskId: id,
        senderRole: senderRole ?? "unassigned",
        senderId,
        senderName,
        text: cleanText,
        attachments: safeAttachments.length > 0 ? safeAttachments : undefined,
        createdAt: Date.now(),
    };

    const updatedThread = [...task.thread, message];
    updateTask(id, { thread: updatedThread });

    console.log(`[Tasks] Message added to ${id}`);
    res.status(201).json({ success: true, data: message });
});

export default router;
