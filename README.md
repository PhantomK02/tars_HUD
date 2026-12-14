# TARS HUD

**A local spatial hub for your AI agent systems.** Talk to one assistant, by voice or text, and it delegates each job to
the right team of agents: personal agents that read your mail, calendar and meetings, code agents that plan, implement,
test and review changes, or multi-project systems like CASE with isolated vaults and workspaces. Watch them work live
around an animated 3D core over an Abyssal Glass interface.

[Leer en español](README.es.md)

![TARS HUD main interface: Abyssal Glass theme, 3D core, systems rail, active project pill and recent orders](docs/hud-home.png)

## Highlights

- **One conversation, many agent systems.** TARS (the orchestrator) decides which system should handle each request,
  delegates it in the background or interactively, and reports back. It never does the work itself.
- **Live orbital work flow.** While a system works, the 3D core shrinks and the flow unfolds around it: the active
  system on the inner orbit, its agents on the outer orbit, with light pulses along the edges. Hover any node to see
  what it is doing.
- **Order health & no-cost judge.** The HUD tracks every delegated run from processes and session transcripts (never
  by calling a model): it distinguishes active work, long background commands (`Waiting on pytest · 2 min`), quiet
  stalls, crashed processes, and usage-limit cutoffs, and runs each system's `verify_command` automatically after
  `STATUS: DONE`.
- **Multi-project workspace view (CASE connector).** Systems with multiple isolated projects get a persistent project
  selector in the header and a full read-only workspace board (Kanban by status, rules, hub actions, orders,
  repositories, live agents, journal and research). Ships with fictional sample data out of the box when no external
  system is installed.
- **Modular & local-first.** Every system is just a folder with a `system.toml` and a Claude Code project. Private
  systems and machine-specific overrides live in `config.local.toml` (git-ignored).
- **Voice & keyboard-first.** Hold `Space` to talk (Web Speech API), spoken answers with instant mute (`M`), and a
  command palette (`Ctrl K`).
- **Safe by default.** Listens on `127.0.0.1` only, rejects foreign origins, runs safety hooks in every system, and
  prompts in the HUD for any tool that is not pre-approved.

## Interface tour

### Live agent flow & split-screen answers

When TARS delegates a job, the flow lights up around the core; once a conversation starts on wide screens, the layout
shifts smoothly into split screen with the systems rail on the left.

![TARS delegating to the personal assistant: the Mail agent lights up around the core](docs/hud-flow.png)

![The answer in split screen, with the systems and recent orders on the left](docs/hud-answer.png)

### Multi-project workspace & Kanban board

Open the project workspace from the header (**Tablero CASE**) or the system card to inspect projects grouped by vault,
active rules, current task, delegated orders, the 4-column Kanban board, repositories, live agents, journal and
research notes.

![CASE multi-project workspace in Abyssal Glass: vaults, rules, Kanban board, orders and live agents](docs/hud-projects.png)

### Project switcher & Command palette

Switch the active project from the header pill without leaving the conversation, or press `Ctrl K` to search prompts,
projects, hub actions and interface controls.

![Project switcher modal grouped by vault](docs/hud-picker.png)

![Command palette (Ctrl K) with prompts, project actions and shortcuts](docs/hud-palette.png)

## Architecture

```mermaid
flowchart LR
    You["You<br/>voice or text"] --> HUD["TARS HUD<br/>React + FastAPI on 127.0.0.1"]
    HUD <-->|Claude Agent SDK| TARS["TARS<br/>orchestrator/"]
    TARS -->|delegate.py| P["Personal assistant<br/>systems/personal"]
    TARS -->|delegate.py| C["Code agents<br/>systems/code"]
    TARS -->|delegate.py --project / --hub| K["Multi-project system<br/>e.g. CASE (external repo)"]
    P --> PA["Mail · Calendar · Meetings"]
    C --> CA["Plan · Code · Tests · Review"]
    K --> KA["PM · Developer · Code Review · Git · …"]
    P & C & K -.->|transcripts, status & PIDs, read-only| HUD
```

- **`orchestrator/`** — TARS's own Claude Code project (`CLAUDE.md`, permissions, safety hook) and
  `scripts/delegate.py`, which launches `claude -p`, tracks PIDs/sessions in `orchestrator/registry/`, parses the
  full JSON result + `STATUS:` line, and runs `verify_command`.
- **`systems/<id>/`** — One Claude Code project per system: `system.toml` (name, icon, agents, verification and
  optional project commands), `CLAUDE.md`, `.claude/agents/*.md`, and `.claude/settings.json`.
  - Ships with **Personal assistant** (`systems/personal`), **Code agents** (`systems/code`), and an optional
    connector for **CASE** (`systems/case`, an independent project connected via `config.local.toml`).
- **`server/`** — FastAPI + WebSocket backend:
  - `session.py`: long-lived TARS session via the Claude Agent SDK with streaming and permission prompts.
  - `flow.py`: read-only watcher over Claude Code transcripts (subagents and skills) for the live orbital flow.
  - `orders.py` & `shared/procs.py`: computes order health, silence detection, waiting-on-tool state, and crashes.
  - `projects.py`: polls multi-project `status_command` (validated against `server/schemas/case_status.schema.json`),
    strips local paths, and falls back to `server/sample/case_status.json` when uninstalled.
- **`frontend/`** — React 19, Vite, Tailwind v4, Liquid Glass UI components, and the 3D Canvas core (`lib/core.ts`).

## Requirements

- [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and logged in (`claude` on your PATH).
  TARS uses your own Claude account; usage counts like any normal Claude Code session.
- Python 3.11 or later.
- Node.js 18 or later (for the web UI and the safety hooks).
- Optional: the GitHub CLI (`gh`), so the code agents can open pull requests.

## Getting started

```bash
git clone https://github.com/PhantomK02/tars_HUD.git
cd tars_HUD
```

**1. Trust the folder once.** Run `claude` in the repository root and accept the trust prompt, then exit. Claude Code
ignores a project's permissions and safety hooks until its folder is trusted, and without them delegated systems
cannot run their tools (tests, git…).

**2. Start the HUD.**

```powershell
# Windows (PowerShell or double-click start.bat)
.\start.ps1
```

```bash
# macOS / Linux
./start.sh
```

The first run creates `.venv`, installs Python and Node dependencies, and builds the web UI. Then open
<http://127.0.0.1:8770>.

**3. Try it out of the box.** Click a suggestion or ask:

- "What do I have today?"
- "Summarise my inbox: what needs a reply?"
- "Add a dark mode to the portfolio site, with tests."

The personal assistant reads the example data in `systems/personal/data/` and the code agents work on the sample site
in `systems/code/workspace/portfolio/`, so everything works immediately after cloning.

You can also delegate from a terminal: `python orchestrator/scripts/delegate.py --list`.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl K` / `⌘ K` | Open / close the command palette |
| `Space` (hold, outside text box) | Push-to-talk voice input |
| `Enter` / `Shift+Enter` | Send message / new line |
| `M` | Mute / unmute spoken answers |
| `Esc` | Close open modal/drawer, or stop TARS while answering |

## Configuration & local overrides

Default settings live in `config.toml` (host, port, models, timeout, voice language). Machine-specific settings,
private systems, and overrides belong in **`config.local.toml`** (ignored by git, merged over `config.toml`):

```toml
# config.local.toml (git-ignored)

[voice]
lang = "es-ES"

[orchestrator]
# Optional private rules appended to TARS's prompt on this machine
local_instructions = "../my-private-tars/orchestrator.md"

[systems]
# Load private agent systems stored outside this repository
extra = ["../my-private-tars/systems"]
# Hide built-in demo systems on your machine without touching the repository
disabled = ["personal", "code"]

[systems.case]
# Connect an independent CASE checkout on this machine
system_dir = "C:/path/to/CASE"
```

## Use your own data

- **Mail and calendar.** Replace the Markdown files in `systems/personal/data/` (`inbox/`, `calendar.md`,
  `meetings/`), or copy `systems/personal/.mcp.json.example` to `.mcp.json` (git-ignored) to connect real mail and
  calendar MCP servers.
- **Your own repository.** In `systems/code/system.toml`, point `workspace` at your project and set `verify_command`
  to its test suite. If it lives outside `tars_HUD`, add it to `additionalDirectories` and allow its test command in
  `systems/code/.claude/settings.json`.

## Add your own system

1. Create `systems/<id>/` (or place it in a private folder listed under `[systems] extra` in `config.local.toml`)
   with:
   - `system.toml`:

     ```toml
     name = "Research"
     description = "Searches the web and writes short briefs."
     icon = "globe"   # bot, user, code, mail, calendar, meeting, plan, edit, test, review, search, file, folder, globe, chart, bell
     order = 3        # position in the HUD

     [[agents]]
     id = "searcher"  # matches .claude/agents/searcher.md
     name = "Search"
     icon = "search"
     ```

   - `CLAUDE.md`: role, workflow, and closing `STATUS:` rule.
   - `.claude/agents/<agent>.md`: one file per subagent (name, description, tools, model).
   - `.claude/settings.json`: pre-approved commands and safety hook (`shared/guard.mjs` holds common rules).
2. Restart the HUD. TARS sees the new system in its context and in `delegate.py --list`.

## Order states & verification judge

The HUD computes each delegated order's state from files and OS processes (never by calling a model):

| State | When |
|---|---|
| Working | Process is alive and had recent activity |
| Waiting on `pytest` · 2 min | A tool or background command is running: not a hang |
| No activity | Alive, no tool running, idle for `quiet_minutes` (`system.toml`, 5 by default) |
| Crashed | Marked running, but the process is gone (verified by PID and start time) |
| Interrupted | Cut short by usage limit, max turns, execution error, or timeout |
| Finished without confirming | Output is missing the required `STATUS:` closing line |
| Blocked / Needs confirmation | System closed with `STATUS: BLOCKED` or `STATUS: NEEDS_CONFIRMATION` |
| Done / Verified / Verification failed | `STATUS: DONE`, followed by `verify_command` without any model |
| Done · no verification configured | Check ran with nothing to verify (e.g. every repo skipped) |
| Done · verification not run | Check returned a config error (`verify_error_codes`) |

`STATUS: DONE` means the delegated order finished — it never alters a project task's status in CASE (only the user
marks CASE tasks done). Two Claude Code warnings are surfaced explicitly with their fix: an untrusted project folder
(open `claude` there once and accept) and an expiring/expired sign-in (run `claude setup-token` for unattended jobs).

```toml
# system.toml
verify_command = 'node --test "workspace/portfolio/tests/*.test.mjs"'   # or a list with {system_dir}, {project}, {task}
verify_timeout = 300
verify_error_codes = []
quiet_minutes = 5
```

Run the test suite (no network, no model): `python -m unittest discover -s tests`. With `CASE_DIR` pointing to a CASE
checkout, it also runs integration tests against CASE's real `status` and `workspace` commands.

## Systems with projects (CASE integration)

Systems that manage multiple isolated projects opt in via `system.toml` (`systems/case/system.toml` is the reference
adapter for the separate CASE project):

```toml
system_dir = ""
workspace_command = ["python", "{system_dir}/scripts/case.py", "workspace", "--project", "{project}"]
hub_command = ["python", "{system_dir}/scripts/case.py", "hub"]
requires_project = true
project_env = "CASE_PROJECT"
plugin = "case"
plugin_dir = "{system_dir}/plugin"
status_command = ["python", "{system_dir}/scripts/case.py", "status", "--json"]
status_sample = "../../server/sample/case_status.json"
status_schema = "../../server/schemas/case_status.schema.json"
```

- **Active project pill:** always visible in the header (`◆ CASE · billing-api ▾`). The HUD injects the active
  project into every message for TARS, and TARS passes `--project <slug>` (or `--hub` for cross-project briefings).
- **Read-only board:** refreshes every 60 s (every 10 s while open). Local filesystem paths never reach the browser.
  Live data is used only when `status_command` exits `0` and validates against the schema; otherwise fictional sample
  data marked **EJEMPLO / SAMPLE** is shown and TARS is told not to delegate to it.
- **Skills & subagents:** lights up agents whether launched via `Agent`, `Skill` (stripping the `plugin:` prefix),
  or `match_description` for generic subagents.

## Safety

- Listens on `127.0.0.1` only and rejects requests from foreign origins.
- TARS only writes inside `orchestrator/`. Each system enforces its own hook (drafts only for mail; workspace-only,
  no force-push, no push to `main`/`master` for code).
- Non-pre-approved tools require explicit approval in the HUD.
- The HUD never calls the model on its own; panels refresh strictly from local files and processes. The one
  exception: when an order TARS started in the background ends, TARS gets one turn to report its result without
  being asked (only while the HUD is open; `report_finished = false` in `[orchestrator]` turns it off).

These hooks are guard rails, not a sandbox. Review each `settings.json` before pointing code agents at real
repositories.

## Development

```bash
# backend (allows Vite dev server origin)
TARS_HUD_DEV=1 .venv/bin/python server/app.py

# frontend with hot reload on http://127.0.0.1:5173
cd frontend && npm run dev
```

## Credits

- [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) components (`frontend/src/components/liquid-glass/`).
  MIT, © 2026 Bilal Abdullah Gürşen.
- [UI SDK](https://github.com/vercel-labs/ui) by Vercel Labs.
- [React](https://react.dev), [Vite](https://vite.dev) and [Tailwind CSS](https://tailwindcss.com).
- [Iconoir](https://iconoir.com) icons (MIT).
- [Inter](https://rsms.me/inter/) and [Space Grotesk](https://github.com/floriankarsten/space-grotesk) fonts (SIL
  Open Font License), bundled via Fontsource.
- [FastAPI](https://fastapi.tiangolo.com) and [Uvicorn](https://www.uvicorn.org).
- [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview) and Claude Code.

Promo video: [Higgsfield](https://higgsfield.ai), [Playwright](https://playwright.dev), [FFmpeg](https://ffmpeg.org),
and original code-generated music.

The design is original. "TARS" is just the assistant's name; this project is not affiliated with any film or studio.

## License

[MIT](LICENSE)
