# OrgOS

OrgOS is an organizational coordination layer for humans and AI agents, delivered as a VS Code extension with a lightweight local API server. It provides a structured sidebar experience for authentication, organizations, tasks, and skills, and stores task artifacts as markdown.

## What You Get
- VS Code sidebar with org-scoped workspace UI
- Inline task creation and task detail editing
- Threaded task messages
- Local markdown artifacts for tasks
- Simple local API server for auth/session + org data

## Quick Start
### Requirements
- Node.js (LTS)
- npm
- VS Code

### 1) Install dependencies
```bash
npm install
```

### 2) Build the extension
```bash
npm run compile
```

### 3) Run the server (in a separate terminal)
```bash
npm run server
```

### 4) Launch the extension
Press `F5` in VS Code to open the Extension Development Host, then open the OrgOS sidebar.

## Configuration
The extension uses a configurable API base URL:
- `Orgos: Api Base Url`

When running locally, keep the server running and use the default base URL. If you are testing remotely, set the base URL to your public endpoint.

## Project Structure
- `src/` VS Code extension source
- `server/` local API server
- `assets/` icons and images
- `docs/` project phase notes (excluded from the public repo)

## Development Notes
- The UI is intentionally lightweight and focuses on task flow.
- Task artifacts are saved as markdown for easy sharing and review.

## License
MIT. See `LICENSE`.
