import { Router, Request, Response } from "express";
import {
    getOrganizations,
    getAuthState,
    setCurrentOrg,
    setCurrentUser,
    joinOrganization,
    getOrgByInviteCode,
    getUserOrganizations,
    getUserByEmail,
    createUser,
    createOrganization,
    issueTokenForUser,
    ensureTeamMemberForOrg,
    getUserById,
} from "../store/LocalStore";

const router = Router();

// GET /api/orgs
router.get("/", (req: Request, res: Response) => {
    const orgs = getOrganizations();
    const state = getAuthState();

    console.log(`[Orgs] GET all - ${orgs.length} orgs, current: ${state.currentOrgId}`);

    // Return orgs - include inviteCode if user is owner/member (simplified check for now)
    // For now we still hide it in the general list for security,
    // but specific endpoints will return it.
    const safeOrgs = orgs.map(o => {
        const isMember = state.currentUserId ? o.members.includes(state.currentUserId) : false;
        return {
            id: o.id,
            name: o.name,
            memberCount: o.members.length,
            inviteCode: isMember ? o.inviteCode : undefined,
            isOwner: state.currentUserId ? o.ownerId === state.currentUserId : false,
        };
    });

    res.json({
        success: true,
        data: {
            orgs: safeOrgs,
            currentOrgId: state.currentOrgId,
        },
    });
});

// GET /api/orgs/my - Get orgs the current user belongs to
router.get("/my", (req: Request, res: Response) => {
    const state = getAuthState();

    if (!state.currentUserId) {
        return res.status(401).json({ success: false, error: "Not logged in" });
    }

    const orgs = getUserOrganizations(state.currentUserId);

    // Allow seeing invite codes for orgs I belong to
    const myOrgsData = orgs.map(o => ({
        id: o.id,
        name: o.name,
        memberCount: o.members.length,
        inviteCode: o.inviteCode, // Show invite code to members
        isOwner: o.ownerId === state.currentUserId
    }));

    console.log(`[Orgs] User ${state.currentUserId} belongs to ${orgs.length} orgs`);

    res.json({
        success: true,
        data: {
            orgs: myOrgsData,
            currentOrgId: state.currentOrgId,
        },
    });
});

// POST /api/orgs/create - Create a new organization
router.post("/create", (req: Request, res: Response) => {
    const { name, email } = req.body as { name: string; email: string };

    if (!name) {
        return res.status(400).json({ success: false, error: "Organization name is required" });
    }
    if (!email) {
        return res.status(400).json({ success: false, error: "Email is required" });
    }

    // Find or create user
    let user = getUserByEmail(email);
    let isNewUser = false;

    if (!user) {
        user = createUser(email);
        isNewUser = true;
    }

    // Create the org
    const org = createOrganization(name, user.id);
    ensureTeamMemberForOrg(user, org.id);

    // Auto-login and switch
    const token = issueTokenForUser(user.id);
    setCurrentUser(user.id);
    setCurrentOrg(org.id);

    console.log(`[Orgs] Created ${org.name} (${org.inviteCode}) for ${user.email}`);

    res.json({
        success: true,
        data: {
            user: { id: user.id, email: user.email, name: user.name },
            token,
            org: {
                id: org.id,
                name: org.name,
                inviteCode: org.inviteCode,
                memberCount: 1,
                isOwner: true,
            },
            isNewUser,
            message: `Created organization "${org.name}"!`,
        }
    });
});

// POST /api/orgs/verify-code - Verify invite code exists (before asking for email)
router.post("/verify-code", (req: Request, res: Response) => {
    const { inviteCode } = req.body as { inviteCode: string };

    if (!inviteCode) {
        return res.status(400).json({ success: false, error: "Invite code is required" });
    }

    const org = getOrgByInviteCode(inviteCode);

    if (!org) {
        console.log(`[Orgs] Invalid invite code: ${inviteCode}`);
        return res.status(404).json({ success: false, error: "Invalid invite code" });
    }

    console.log(`[Orgs] Valid invite code for: ${org.name}`);

    res.json({
        success: true,
        data: {
            orgId: org.id,
            orgName: org.name,
        },
    });
});

// POST /api/orgs/join - Join org with invite code + email (creates account if needed)
router.post("/join", (req: Request, res: Response) => {
    const { inviteCode, email } = req.body as { inviteCode: string; email: string };

    if (!inviteCode) {
        return res.status(400).json({ success: false, error: "Invite code is required" });
    }

    if (!email) {
        return res.status(400).json({ success: false, error: "Email is required" });
    }

    // Validate invite code
    const existingOrg = getOrgByInviteCode(inviteCode);
    if (!existingOrg) {
        console.log(`[Orgs] Invalid invite code: ${inviteCode}`);
        return res.status(404).json({ success: false, error: "Invalid invite code" });
    }

    // Find or create user
    let user = getUserByEmail(email);
    let isNewUser = false;

    if (!user) {
        // Create new user
        user = createUser(email);
        isNewUser = true;
        console.log(`[Orgs] Created new user: ${user.email}`);
    }

    // Join the org
    const org = joinOrganization(inviteCode, user.id);

    if (!org) {
        return res.status(500).json({ success: false, error: "Failed to join organization" });
    }

    // Log in the user and switch to the joined org
    const token = issueTokenForUser(user.id);
    setCurrentUser(user.id);
    setCurrentOrg(org.id);
    ensureTeamMemberForOrg(user, org.id);

    console.log(`[Orgs] User ${user.email} joined org: ${org.name}`);

    res.json({
        success: true,
        data: {
            user: { id: user.id, email: user.email, name: user.name },
            token,
            org: {
                id: org.id,
                name: org.name,
                memberCount: org.members.length,
            },
            isNewUser,
            message: isNewUser
                ? `Account created and joined ${org.name}!`
                : `Successfully joined ${org.name}!`,
        },
    });
});

// PUT /api/orgs/current - Switch current org
router.put("/current", (req: Request, res: Response) => {
    const { orgId } = req.body as { orgId: string };
    const state = getAuthState();

    if (!orgId) {
        return res.status(400).json({ success: false, error: "orgId is required" });
    }

    // Check if user is a member of this org
    if (state.currentUserId) {
        const userOrgs = getUserOrganizations(state.currentUserId);
        const isMember = userOrgs.some(o => o.id === orgId);

        if (!isMember) {
            return res.status(403).json({
                success: false,
                error: "You are not a member of this organization. Use an invite code to join first."
            });
        }
    }

    const orgs = getOrganizations();
    const org = orgs.find((o) => o.id === orgId);

    if (!org) {
        return res.status(404).json({ success: false, error: "Organization not found" });
    }

    const newState = setCurrentOrg(orgId);
    if (state.currentUserId) {
        const user = getUserById(state.currentUserId);
        if (user) {
            ensureTeamMemberForOrg(user, orgId);
        }
    }

    console.log(`[Orgs] Switched to: ${org.name}`);
    res.json({
        success: true,
        data: {
            currentOrgId: newState.currentOrgId,
            org: {
                id: org.id,
                name: org.name,
                memberCount: org.members.length,
            }
        }
    });
});

export default router;
