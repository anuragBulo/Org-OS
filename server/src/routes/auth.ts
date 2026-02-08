import { Router, Request, Response } from "express";
import {
    getUserByEmail,
    getUserById,
    issueTokenForUser,
    validateToken,
    invalidateToken,
    setCurrentUser,
    getAuthState,
    registerHeartbeat,
    createUser,
    getUserOrganizations,
    setCurrentOrg,
    ensureTeamMemberForOrg,
} from "../store/LocalStore";
import { LoginRequest, LoginResponse, ApiResponse, User } from "../types";

const router = Router();

// POST /api/auth/login
router.post("/login", (req: Request, res: Response) => {
    const { email } = req.body as LoginRequest;

    if (!email) {
        const response: LoginResponse = { success: false, error: "Email is required" };
        return res.status(400).json(response);
    }

    // Find or create user (mock - any email works)
    let user = getUserByEmail(email);

    if (!user) {
        user = createUser(email);
    }

    // Manual test: login twice -> old token invalid, new token works.
    const token = issueTokenForUser(user.id);
    setCurrentUser(user.id);
    const orgs = getUserOrganizations(user.id);
    if (orgs.length > 0) {
        setCurrentOrg(orgs[0].id);
        ensureTeamMemberForOrg(user, orgs[0].id);
    }
    registerHeartbeat(user.id);

    const response: LoginResponse = {
        success: true,
        user: { ...user, token: undefined },
        token,
    };

    console.log(`[Auth] User logged in: ${user.email}`);
    res.json(response);
});

// POST /api/auth/logout
router.post("/logout", (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.replace("Bearer ", "");

    if (token) {
        invalidateToken(token);
    }

    setCurrentUser(null);

    console.log("[Auth] User logged out");
    res.json({ success: true });
});

// GET /api/auth/me
router.get("/me", (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.replace("Bearer ", "");

    if (!token) {
        const response: ApiResponse<User> = { success: false, error: "Unauthorized", reason: "token_missing" };
        return res.status(401).json(response);
    }

    const userId = validateToken(token);
    if (!userId) {
        const response: ApiResponse<User> = { success: false, error: "Unauthorized", reason: "token_not_found" };
        return res.status(401).json(response);
    }

    const user = getUserById(userId);
    if (!user) {
        const response: ApiResponse<User> = { success: false, error: "Unauthorized", reason: "user_not_found" };
        return res.status(404).json(response);
    }

    registerHeartbeat(user.id);
    const state = getAuthState();
    if (!state.currentOrgId) {
        const orgs = getUserOrganizations(user.id);
        if (orgs.length > 0) {
            setCurrentOrg(orgs[0].id);
        }
    }

    res.json({ success: true, user, currentOrgId: getAuthState().currentOrgId });
});

// POST /api/auth/heartbeat
router.post("/heartbeat", (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.replace("Bearer ", "");
    if (token) {
        const userId = validateToken(token);
        if (userId) {
            registerHeartbeat(userId);
            return res.json({ success: true });
        }
    }
    res.status(401).json({ success: false });
});

// GET /api/auth/state
router.get("/state", (req: Request, res: Response) => {
    const state = getAuthState();
    res.json({ success: true, data: state });
});

export default router;
