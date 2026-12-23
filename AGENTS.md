## Git and GitHub workflow

**Factory jobs are the exception.** If your working directory is under `.factory/worktrees/`, commit on the
branch you are given. Do not create another one, push or open a PR: the factory does that. The branch and
pull request rules below do not apply; the commit rules do.

### Branches

- Never commit to `main`. Work on a new branch for every task.
- Name branches `agent/$AGENT_NAME/<issue-number>-<short-slug>`,
  e.g. `agent/codex/42-fix-login-timeout`.
  Read `AGENT_NAME` from the environment; if it is unset, use your own name (`claude` or `codex`).
- If there is no issue, use `agent/$AGENT_NAME/<short-slug>`.

### Commits

- Subject line in the imperative mood, max 72 characters ("Fix login timeout", not "Fixed…").
- Reference the issue in the body: `Refs #42`.
- Never use `--no-verify`. If a hook fails, stop and report the error.

### Pull requests

- Open PRs with `gh pr create --draft --label agent --reviewer teopenna`.
- Write the body following `.github/pull_request_template.md` and fill in every section;
  pass it with `--body-file`. Write "None" rather than deleting a section.
- Put `Closes #<issue>` in the body when the PR fully resolves the issue.
- Never merge, approve, or mark your own PR as ready for review.

## Software factory

This project has a software factory in `factory/`, run with the `/factory` skill.

- `/factory run` processes open GitHub issues labelled `factory`. `/factory <description>` builds one feature without an issue.
- `node factory/bin/job.mjs` is the only writer of job state. Never edit `factory/jobs/*/job.json`.
- Do not change `factory/` or `.claude/agents/factory-*.md` as part of feature work. Changes to the factory are reviewed by a human.
- Checks the factory enforces are in `factory/factory.config.json`. Run them with `node factory/bin/checks.mjs`.
- The stage agents live in `.claude/agents/factory-*.md`. The copies in `.github/agents` are generated from them.
