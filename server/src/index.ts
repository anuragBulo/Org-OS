import express from "express";
import cors from "cors";

import authRoutes from "./routes/auth";
import tasksRoutes from "./routes/tasks";
import teamRoutes from "./routes/team";
import orgsRoutes from "./routes/orgs";

const app = express();
const PORT = process.env.PORT || 3333;

import skillsRoutes from "./routes/skills";

// Middleware
app.use(cors());
app.use(express.json());

// Request logging
app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
    next();
});

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/tasks", tasksRoutes);
app.use("/api/team", teamRoutes);
app.use("/api/orgs", orgsRoutes);
app.use("/api/skills", skillsRoutes);

// Health check
app.get("/api/health", (req, res) => {
    res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        version: "0.1.0",
    });
});

// Root
app.get("/", (req, res) => {
    res.json({
        name: "OrgOS API Server",
        version: "0.1.0",
        endpoints: {
            health: "/api/health",
            auth: "/api/auth/*",
            tasks: "/api/tasks/*",
            team: "/api/team/*",
            orgs: "/api/orgs/*",
            skills: "/api/skills/*",
        },
    });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({ success: false, error: "Not found" });
});

// Start server
app.listen(PORT, () => {
    console.log("=".repeat(50));
    console.log(`🚀 OrgOS API Server running on http://localhost:${PORT}`);
    console.log("=".repeat(50));
    console.log("");
    console.log("Available endpoints:");
    console.log("  GET  /api/health          - Health check");
    console.log("  POST /api/auth/login      - Login");
    console.log("  POST /api/auth/logout     - Logout");
    console.log("  GET  /api/auth/me         - Current user");
    console.log("  GET  /api/tasks           - List tasks");
    console.log("  POST /api/tasks           - Create task");
    console.log("  GET  /api/tasks/:id       - Get task");
    console.log("  PUT  /api/tasks/:id       - Update task");
    console.log("  PATCH /api/tasks/:id/claim - Claim task");
    console.log("  DELETE /api/tasks/:id     - Delete task");
    console.log("  GET  /api/tasks/:id/thread - Get thread");
    console.log("  POST /api/tasks/:id/thread - Add message");
    console.log("  GET  /api/team            - List team members");
    console.log("  GET  /api/orgs            - List organizations");
    console.log("  PUT  /api/orgs/current    - Switch organization");
    console.log("  GET  /api/skills          - List skills");
    console.log("  POST /api/skills          - Create skill");
    console.log("");
});
