@AGENTS.md

## Software factory

This project has a software factory in `factory/`, run with the `/factory` skill.

- `/factory run` processes open GitHub issues labelled `factory`. `/factory <description>` builds one feature without an issue.
- `node factory/bin/job.mjs` is the only writer of job state. Never edit `factory/jobs/*/job.json`.
- Do not change `factory/` or `.claude/agents/factory-*.md` as part of feature work. Changes to the factory are reviewed by a human.
- Checks the factory enforces are in `factory/factory.config.json`. Run them with `node factory/bin/checks.mjs`.
- The stage agents live in `.claude/agents/factory-*.md`. The copies in `.github/agents` are generated from them.
