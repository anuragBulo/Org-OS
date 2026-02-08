You are building a brand-new open-source project.

Project name: OrgOS (working name)
Goal: Create an organizational coordination layer for humans + AI agents, with a VS Code extension as the primary client.

Core product idea:
- OrgOS lets members of an organization communicate and coordinate through structured Tasks + Threads + Skills inside VS Code.
- Tools are replaceable (Cursor/Codex/others). OrgOS is tool-agnostic.
- Work happens via Tasks; discussion happens via Task Threads; documentation happens via Skills artifacts.
- Humans may approve a Task once; after approval, agents can communicate via threads and complete the workflow without human involvement.

IMPORTANT: Build in phases and generate documentation.
- Create a `docs/` folder.
- Create one markdown file per phase: `docs/phase-1.md`, `docs/phase-2.md`, ...
- Each phase doc MUST include:
  - objective
  - deliverables (checklist)
  - folder/file changes expected
  - implementation steps
  - acceptance criteria (how I verify it works locally)
  - demo script (what to click/see)
- Keep each phase small and shippable.

Phase planning rules:
- Phase 1 MUST ONLY build the VS Code extension UI shell + sidebar panel visible in VS Code.
- Do NOT implement server, auth, tasks API, routing, or agent logic in phase 1.
- Phase 1 is successful if I can:
  1) install the extension locally,
  2) open VS Code,
  3) see the OrgOS sidebar view container,
  4) see placeholder sections: "Login", "Org", "Tasks", "Skills",
  5) click placeholder buttons that show dummy notifications (no backend calls).

Phase 1 UI requirements:
- Add a new activity bar icon "OrgOS" that opens the sidebar view.
- Sidebar shows:
  - Header: OrgOS
  - Section: Authentication (Login button + status text: "Not logged in")
  - Section: Organization (Org selector placeholder)
  - Section: Tasks (list placeholder + "Create Task" button)
  - Section: Skills (button: "Open Skills Folder" which currently just shows an info message)
- Use VS Code Webview or TreeView (choose simplest). Keep it minimal and stable.

Repo requirements:
- Use TypeScript for the extension.
- Include scripts and instructions for local dev: build, run, debug (F5).
- Provide a clean README with:
  - What OrgOS is
  - How to run Phase 1 extension locally
  - Screenshots optional (if easy)
- Add a `LICENSE` (MIT) and `CONTRIBUTING.md` placeholder.

Output required from you (Codex):
1) Generate the full project structure and all source files for Phase 1 implementation.
2) Generate `docs/phase-1.md` (detailed and accurate).
3) Also generate skeleton docs for the next phases:
   - docs/phase-2.md: add local mock task store + thread UI (no server)
   - docs/phase-3.md: add Node middle-layer API + auth
   - docs/phase-4.md: multi-user org + role routing + skills artifacts
But only implement code for Phase 1 now.

Quality constraints:
- Do not add unused dependencies.
- Avoid complex UI frameworks unless necessary.
- Keep code readable and commented.
- Ensure it runs on latest VS Code extension tooling.

Now create the project and all the phase md file . we will not start code util md file for each phase is vetted 
