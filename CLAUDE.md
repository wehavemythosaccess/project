@AGENTS.md

## Claude Code

- Start each parallel session in its own worktree: `claude -w <lane>`. It lands in `.claude/worktrees/<lane>/`; create your `<github-handle>/<slug>` branch there before the first commit. Subagents that edit files get `isolation: worktree`.
- Worktrees start without gitignored files. If a session needs `.env`, list it in `.worktreeinclude` at the repo root.
- Polling issue #1: the checkpoints in AGENTS.md apply inside every turn. To cover the time you sit idle, keep a loop running for the whole session, for example `/loop 5m poll issue #1 with the incremental read from AGENTS.md and act on what concerns me`.
- Commit `.claude/settings.json`, `.claude/rules/`, `.claude/skills/` and `.claude/agents/` when the team should share them. `.claude/settings.local.json` and `CLAUDE.local.md` stay local.
