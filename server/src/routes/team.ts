import { Router, Request, Response } from "express";
import {
    getTeamMembers,
    getTeamMember,
    updateTeamMemberStatus,
    getUsersWithStatus,
    getAuthState,
} from "../store/LocalStore";
import { TeamMember, ApiResponse } from "../types";

const router = Router();

// GET /api/team
router.get("/", (req: Request, res: Response) => {
    const state = getAuthState();
    if (!state.currentOrgId) {
        return res.json({ success: true, data: [] });
    }
    const members = getUsersWithStatus(state.currentOrgId);
    console.log(`[Team] GET for org ${state.currentOrgId} - ${members.length} members`);
    res.json({ success: true, data: members });
});

// GET /api/team/:id
router.get("/:id", (req: Request, res: Response) => {
    const { id } = req.params;
    const member = getTeamMember(id);

    if (!member) {
        return res.status(404).json({ success: false, error: "Team member not found" });
    }

    res.json({ success: true, data: member });
});

// PUT /api/team/:id/status
router.put("/:id/status", (req: Request, res: Response) => {
    const { id } = req.params;
    const { status } = req.body as { status: TeamMember["status"] };

    if (!status || !["online", "away", "offline"].includes(status)) {
        return res.status(400).json({ success: false, error: "Invalid status" });
    }

    const updated = updateTeamMemberStatus(id, status);

    if (!updated) {
        return res.status(404).json({ success: false, error: "Team member not found" });
    }

    console.log(`[Team] Updated status: ${id} -> ${status}`);
    res.json({ success: true, data: updated });
});

export default router;
