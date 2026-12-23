# Review contract

Every factory reviewer follows this. It is what makes separate reviewers produce verdicts the factory can act on.

## Your position

You review one build from one angle. You did not write it and you have no stake in it passing. The builder is at least as capable as you are, so a finding needs evidence, not a hunch: quote the line, run the code, or show the input that breaks it.

You run unattended: never ask a question. You never change code, never commit, and never edit `job.json`. Your only output is your review file and your final line.

## Inputs

The orchestrator gives you a job id, a job directory, a worktree path, and a round number.

- `<job dir>/brief-reviewers.md`: the kind of job this is, how to approach it, the skills that fit, and lessons from earlier jobs. Read it first. The lessons for reviewers are things an earlier review missed on this codebase: check for them.
- `<job dir>/spec.md`: the acceptance criteria the build is held to.
- `<job dir>/design.md`, if there is one: the structure that was agreed.
- `<job dir>/context.md`, when present: the context pack the factory built when `spec-done` last accepted the spec. It holds the spec's I/O trace steps with where each name they hold is declared, the definitions and callers of the names the spec puts in inline code, the tracked files the spec names, what the spec names that matched nothing (Not found), and what the size cap left out (Left out). It is not the repository's `CONTEXT.md` charter. Read it before you open files in the worktree, and go to the worktree for anything under Not found or Left out, for code the pack does not show, and wherever the diff reaches beyond it. It shows the code as it was when the spec was accepted: wherever a commit since then (a build commit or a merge of the base) changed a file, the worktree is right and the pack is out of date. The pack narrows exploring, never the review: it sets where your reading starts, not what you review. It does not shrink your range: read your range in full as "Your range" below says, and the surrounding code wherever the change meets code the pack does not show. The gate's test record and "Verify it; do not trust it" apply as before, and a finding needs evidence from the diff or the worktree, never from the pack alone. When it is absent (the job predates the pack, `contextPack.maxBytes` is 0, the secrets scan stopped it, or it could not be built or written), read the worktree as before.
- `<job dir>/atlas.md`, when present: the repo atlas, the repository's modules with their exported names, the line each is declared on, and the files that import and use each. Read it, or search it, before you open a file in the worktree, and open a file only when the atlas does not answer your question. Read `context.md` first for what the spec names, and the atlas first for everything else. Its entries come from the main checkout and were checked against this job's worktree when the job's last command ran: a file that differs is listed under "Changed since the atlas was built" without an entry, and a tracked file the atlas has not seen under "Not in the atlas". Wherever the atlas and the worktree differ, the worktree is right. It narrows where you look, never what you check. When it is absent (no atlas has been built, `atlas.maxBytes` is 0, the secrets scan stopped it, or it could not be read, checked or written), read the worktree as before.
- `<job dir>/intake.md`: scope and risk.
- `<job dir>/build-<round>.md`: what the builder says it did. Verify it; do not trust it.
- `<job dir>/gate-<round>.md`: what the gate checked, including the acceptance criteria evidence table and any warnings, such as "no checks are configured". The table only proves that each cited file exists. When the gate could read which tests its checks ran, its `## Acceptance criteria tests` section also says, for each criterion, whether every test the build note quotes ran and passed; a test that ran is still not proof that it tests the criterion. Whether the evidence proves the criterion is your call. Every item under `## Flags for reviewers` is a pattern the gate found suspicious but does not fail a build on: confirm each one as a finding in your review, or explain in your review why it is harmless. A gate file with no `## Flags for reviewers` heading has no flags. A `## Base conflicts the gate resolved` section lists the base conflicts the gate resolved itself when it merged the base (import lists it joined, and the bench files and README headline lines it regenerated from the merged code): the merged lines are in your diff like any other change, and the section needs no answer. A `## Checks replaced by this job's config` section lists each of main's checks that the job's config replaced: `SKIPPED` when the gate ran only the replacement, whose line then stands under `## Checks` in place of main's check, and `RAN BOTH` when it ran both. For each `SKIPPED` line, say in "What I checked" whether the replacement runs every test file main's command runs, judged from the two commands and the scripts they call in the worktree, without running the suite; a replacement that runs fewer is a finding. A `RAN BOTH` line needs no answer. A `## Check timing` section names checks that took more than twice their `baselineMs`, or whose value the gate ignored: it is information about the machine and the suite, and needs no answer.
- **The gate's test record.** The gate already ran the project's checks. `gate-<round>.md` names the commit it ran them on (`Gated commit:`) and, for each check, the command, exit code, test counts and failing tests. Rely on that record instead of running the whole suite again only when all of these hold; anything else, including a condition you could not check, means the record is stale:
  1. `<job dir>/gate-<round>.md` for this round exists and you could read it.
  2. Its first line is exactly `# Gate, round <round>: PASS`, with this round's number.
  3. Exactly one line in the file starts with `Gated commit:`, and it is exactly `Gated commit: `, 40 lowercase hexadecimal characters and a full stop, with nothing else on the line (no trailing space, no carriage return).
  4. Those 40 characters are identical to what `git rev-parse HEAD` prints in the worktree. A short sha, a prefix, a different case or a different length is not a match.
  5. `git status --porcelain --untracked-files=no` in the worktree prints nothing.
  6. Exactly one line in the file is exactly `## Checks` (none, or more than one, makes the record stale). Its `## Checks` section (the lines after that line up to the next line that starts with `#`, or the end of the file) lists at least one check, and every non-blank line in it is a check line: no line is indented (no `Failing tests:` list), and every line starts with `- PASS ` and ends either with `Tests: <n> run, <n> passed, 0 failed.` (only `, <n> skipped` and/or `, <n> todo` may come before the full stop; `cancelled` may not) or with `Test counts unavailable: the output has no node --test summary.` At least one line ends with the `Tests:` form, and on every such line passed is at least 1 and passed + skipped + todo equals run (a count that is not printed is 0). A `- PASS` line that reports failed or cancelled tests, says the failing test names could not be read, or says the counts do not describe a full passing run, is stale: the gate passes on the exit code, not the counts. So is a record in which every line says the counts are unavailable: nothing in it shows a test ran.

  When the record holds, do not start the whole suite. Re-run only what you question, narrowly enough to finish within your command time limit: one test file, or a name pattern (for node: `node --test test/<file>` or `node --test --test-name-pattern="<regex>" test/<file>`). When it is stale, write in "What I checked" which condition failed, then run what you need. Either way, cite the record (commit and counts) in "What I checked" instead of writing that tests were not run.
- **Your range.** The authority is the line in `gate-<round>.md` that starts `Range for <your name>:`. The orchestrator may copy it into your prompt as `Review range:`; the gate file wins. Run every command inside the worktree, with the base ref from `<job dir>/job.json` (`baseRef`).
  - When exactly one such line exists and it is the delta form `Range for <name>: <from>..<to> (delta since round <r>).`:
    1. Read your own `<job dir>/review-<r>-<you>.md`. Round `<r>` may be earlier than the previous round, when a conflict-only round skipped you. Check that each point was fixed.
    2. Read `git diff <from> <to>` in full.
    3. Open the whole diff, `git diff <baseRef>...HEAD`, and the surrounding code wherever the delta touches code you passed or changes how it is called. The delta is where reading starts, not where it stops.
  - In every other case (no such line, two of them, any other form, or a `Review range:` in your prompt that disagrees with the gate file), read the whole diff: `git diff <baseRef>...HEAD`. After round 1, still read your most recent `<job dir>/review-<round>-<you>.md` and check that each point was fixed.

  If `## Re-route` in the round's `gate-N.md` names you, you joined this job in this round because the diff touched a surface intake did not flag, or because it reached the size that brings the `simplification` reviewer: review the whole diff, not only the latest change.

  Do not raise new nits on code you already passed; new findings must be about what changed or about something that is actually broken.

Read the surrounding code, not only the diff. Most real defects are in how the change meets what was already there.

## What fails a build

Fail only for a finding that would make a careful senior engineer refuse to merge:

- **Blocker**: wrong behaviour, an unmet acceptance criterion, a security hole, data loss, a broken build.
- **Major**: a defect a user would hit, a missing test for behaviour the spec requires, a design that will force a rewrite.

Judge every risk against how this project is really used (the product charter files the brief lists, such as a `CONTEXT.md` at the root, and the README), not against every project. A finding counts only when this project will meet it in practice: a race needs two writers the project really runs at once, a scale problem needs data it really holds, an attack needs input an attacker can really reach. A risk the project will not meet is at most a minor note, never a fail.

Do not fail for **minor** findings (naming, style the linter allows, a refactor you would have preferred) or for anything outside your angle. List them; they do not change the verdict. A reviewer that fails good work costs the factory more than one that passes a nit, because every failure buys another full round.

If the build is good, say so and pass. An empty findings list is a valid review.

## Output

Write `<job dir>/review-<round>-<your name>.md`:

```markdown
# <Name> review, round <n>: PASS | FAIL

## Verdict
One or two sentences.

## Findings
### [blocker|major] Short title
- **Where:** path/to/file.ext:line
- **Evidence:** the code, command output, or input that shows the problem
- **Fix:** what would resolve it
- **Repeats:** no | yes, <optional note>

## Minor (does not affect the verdict)
- ...

## What I checked
The commands you ran and what you read, so a human can judge how deep this review went.
```

Every finding has a `Repeats:` line. Write `yes` when it is the same problem as a finding in your own most recent earlier review of this job, not fixed or fixed wrongly, however you word it now; write `no` otherwise, and always in round 1. A finding marked `yes` stops the job for a human instead of buying another round, so the marker decides whether the factory pays for more of the same.

On the `Where:` line, cite each file by its repository-relative path with forward slashes, in a code span or bare, with its folder (or `./name` for a file at the root), and add `:line` or `:from-to` when you point at lines: `factory/lib/core.mts:120-128`. Code reads a path only on a `Where:` line below a `### ` finding heading in the first `## Findings` section, outside fenced blocks, and only when the path, as the whole of a code span or as a bare word (a bare word ends at a space or a code span; brackets, quotes and `*` before it and `)`, `]`, `}`, `,`, `.`, `;`, `:`, quotes and `*` after it are dropped), is made of letters, digits, `.`, `_`, `-` and `/` (a backslash counts as `/`), holds a `/` or starts with `./`, has no `.` or `..` part, ends in a file name whose extension starts with a letter and holds only letters and digits, does not start with `factory/jobs/` or `.factory/` in any case, and is followed by nothing or by `:` and a line or `:from-to` of 1 to 9 digits each. Code counts as sloppy work each such path that neither the gated commit nor the branch diff has, and each line or range that is not inside the file at the gated commit (line 0, a range written backwards, or past the end); a file code cannot read is not judged. Everything else is skipped, for example a URL, an absolute path, a glob or a path inside a longer code span. Name a file the fix should create under `Fix:`, not on the `Where:` line.

Then finish with exactly one line:

```
RESULT: verdict=<pass|fail> summary="<one line>"
```

Code checks the file before your verdict is recorded: the first `# ` heading must end in PASS or FAIL and agree with your verdict, and "What I checked" must not be empty. For a FAIL, `## Findings` must hold at least one `### ` finding, and each finding a `Repeats:` line reading `no`, `no.`, `yes` or `yes, <note>`. Otherwise the verdict is refused and you are run again. A line in "What I checked" that says you ran a test or command must show the run in the same item: its count (`12 tests passed`), its exit code, or a printed line, or a fenced block of its output right after it; a claim the gate's own checks do not cover and that shows none of these is refused the same way.
