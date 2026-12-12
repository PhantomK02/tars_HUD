# TARS HUD

**A local hub for your AI agents.** Talk to one assistant, by voice or text, and it hands each job to the right
team of agents: personal agents that read your mail, calendar and meetings, or code agents that plan, write, test
and review a change. You watch them work live around an animated core.

[Leer en español](README.es.md)

![TARS delegating to the personal assistant: the Mail agent lights up around the core](docs/hud-flow.png)

![The answer in split screen, with the systems and tasks on the left](docs/hud-answer.png)

## What it does

- **One conversation, many agent systems.** TARS (the orchestrator) decides which system should do each job,
  delegates it and reports back. It never does the work itself.
- **Live work flow.** When a system works, the core shrinks and the flow unfolds around it: the system on the inner
  orbit, its agents on the outer one, with pulses along the edges. Hover a node to see what it is doing.
- **Two systems included:**
  - **Personal assistant**: Mail, Calendar and Meetings agents. It summarises your day, finds what needs a reply
    and extracts your action items. It can write reply drafts and never sends anything.
  - **Code agents**: Plan, Code, Tests and Review agents. They implement a change, run the tests, review it and,
    when the project is a git repository with a remote, open a pull request.
- **Modular.** A system is just a folder with a `system.toml` and a Claude Code project. Add yours and it appears
  in the HUD.
- **Voice.** Push to talk (hold Space) and spoken answers, using the browser's Web Speech API.
- **Safe by default.** It listens on 127.0.0.1 only. Each project has a safety hook, and tools that are not
  pre-approved need your OK in the HUD.

## How it works

```mermaid
flowchart LR
    You["You<br/>voice or text"] --> HUD["TARS HUD<br/>browser + FastAPI on 127.0.0.1"]
    HUD <-->|Claude Agent SDK| TARS["TARS<br/>orchestrator/"]
    TARS -->|delegate.py| P["Personal assistant<br/>systems/personal"]
    TARS -->|delegate.py| C["Code agents<br/>systems/code"]
    P --> PA["Mail · Calendar · Meetings"]
    C --> CA["Plan · Code · Tests · Review"]
    P & C -.->|Claude Code transcripts, read-only| HUD
```

- **`orchestrator/`** is TARS's own Claude Code project: its `CLAUDE.md` (role and rules), permissions, a safety
  hook and `scripts/delegate.py`, which runs `claude -p "<task>"` inside a system's folder and records the task in
  `orchestrator/registry/`.
- **`systems/<id>/`** is one Claude Code project per agent system: `system.toml` (name, icon, agents shown in the
  HUD), `CLAUDE.md` (how the coordinator works), `.claude/agents/*.md` (the subagents) and `.claude/settings.json`
  (permissions and safety hook).
- **`server/`** (FastAPI) keeps one long-lived TARS session through the Claude Agent SDK and streams it to the
  browser over a WebSocket. It follows the systems' Claude Code transcripts to draw the live flow and reads the
  task registry, without writing anything or calling the model on its own.
- **`frontend/`** (React 19, Vite, Tailwind v4) is the HUD: the animated canvas core, the chat, voice, the systems
  rail, the task list and a command palette (Ctrl K).

## Requirements

- [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and logged in (`claude` on your PATH).
  TARS uses your own Claude account; usage is billed or counted as with any Claude Code session.
- Python 3.11 or later.
- Node.js 18 or later (for the web UI and the safety hooks).
- Optional: the GitHub CLI (`gh`), so the code agents can open pull requests.

## Getting started

```bash
git clone https://github.com/PhantomK02/tars_HUD.git
cd tars_HUD
```

**1. Trust the folder once.** Run `claude` in the repository root and accept the trust prompt, then exit. Claude
Code ignores a project's permissions and safety hooks until its folder is trusted, and without them the delegated
systems cannot run their tools (tests, git...).

**2. Start the HUD.**

```powershell
# Windows
.\start.ps1
```

```bash
# macOS / Linux
./start.sh
```

The first run creates a Python virtual environment, installs the dependencies and builds the web UI. Then open
<http://127.0.0.1:8770>.

**3. Try it.** Click a suggestion or ask:

- "What do I have today?"
- "Summarise my inbox: what needs a reply?"
- "Add a dark mode to the portfolio site, with tests."

The personal assistant reads the example data in `systems/personal/data/` and the code agents work on the sample
site in `systems/code/workspace/portfolio/`, so everything works out of the box.

You can also delegate from a terminal: `python orchestrator/scripts/delegate.py --list`.

## Use your own data

**Mail and calendar.** Replace the files in `systems/personal/data/` with your own (Markdown: one e-mail per file
in `inbox/`, a weekly `calendar.md`, one note per meeting in `meetings/`), or connect real services through MCP:
copy `systems/personal/.mcp.json.example` to `.mcp.json` (git-ignored), add the MCP servers for your mail and
calendar provider and keep their credentials in environment variables. The agents use the MCP tools when they are
available and fall back to the local files otherwise.

**Your own repository.** In `systems/code/system.toml`, point `workspace` at your project and set `test_command`
to how its tests run. If it lives outside the TARS folder, add it to `additionalDirectories` in
`systems/code/.claude/settings.json`, and add its test command to the allow list there: background runs cannot ask
for approval. When the workspace is its own git repository with a remote and `gh` is installed, the code agents
work on a `tars/<name>` branch and open a pull request. Merging stays with you.

## Add your own system

1. Create `systems/<id>/` with:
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

   - `CLAUDE.md`: what the system does and how its coordinator should use the agents.
   - `.claude/agents/<agent>.md`: one file per subagent (name, description, tools, model).
   - `.claude/settings.json`: the commands it may run without asking, and a safety hook (copy one from the
     existing systems; `shared/guard.mjs` holds the common rules).
2. Restart the HUD. TARS sees the new system in its context and in `delegate.py --list`.

## Safety

- The server only listens on 127.0.0.1 and rejects requests from other origins, so other websites cannot drive
  TARS.
- TARS only writes in `orchestrator/`. Each system has its own hook: the personal assistant only writes drafts and
  never sends mail, and the code agents only write in their workspace, never push to `main` or `master`, never
  force-push and never merge.
- Tools that are not pre-approved need your OK through a prompt in the HUD.
- The HUD never calls the model on its own. Panels refresh by reading files.

These hooks are guard rails, not a sandbox. Review what you allow in each `settings.json`, especially when you
point the code agents at real repositories.

## Configuration

Everything lives in `config.toml`: port, models (Sonnet by default; subagents choose their own in their front
matter, and the light ones use Haiku), the systems folder, the task timeout, the Claude Code CLI path and the voice
language.

## Development

```bash
# backend (accepts the Vite dev server's origin)
TARS_HUD_DEV=1 .venv/bin/python server/app.py
# frontend with hot reload on http://127.0.0.1:5173
cd frontend && npm run dev
```

## Credits

- [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) components, copied unchanged into `frontend/src/components/liquid-glass/`.
  MIT, © 2026 Bilal Abdullah Gürşen, see the `LICENSE` in that folder.
- [UI SDK](https://github.com/vercel-labs/ui) by Vercel Labs, the behaviours those components are built on.
- [React](https://react.dev), [Vite](https://vite.dev) and [Tailwind CSS](https://tailwindcss.com).
- [Iconoir](https://iconoir.com) icons (MIT).
- [Inter](https://rsms.me/inter/) and [Space Grotesk](https://github.com/floriankarsten/space-grotesk) fonts (SIL
  Open Font License), bundled through Fontsource.
- Backend on [FastAPI](https://fastapi.tiangolo.com) and [Uvicorn](https://www.uvicorn.org).
- Built on the [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview) and Claude Code.

Promo video:

- [Higgsfield](https://higgsfield.ai) for the AI-generated cinematic shots of the core.
- [Playwright](https://playwright.dev) to record the interface shots.
- [FFmpeg](https://ffmpeg.org) for the edit, grading and transitions.
- The music is original, generated with code.

The design is original. "TARS" is just the assistant's name; this project is not affiliated with any film or
studio.

## License

[MIT](LICENSE)
