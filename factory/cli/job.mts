#!/usr/bin/env node
// The deterministic spine of the factory, and the ONLY writer of factory/jobs/<id>/job.json.
// Agents never edit job state. They do their work, then the orchestrator calls a command here,
// and this script decides what stage the job is in and what happens next.
import { dig } from '../lib/core/values.mts';
import { parseArgs } from './job/args.mts';
import { SELF, commands, fail } from './job/session.mts';
import { shareSaved } from './job/shared-jobs.mts';
import { queueCommand } from './job/queue.mts';
import { planCommand } from './job/planner.mts';
import { createCommand, intakeCommand, splitCommand } from './job/create.mts';
import { acceptanceDoneCommand, designDoneCommand, specDoneCommand } from './job/spec.mts';
import { grillCommand } from './job/grill.mts';
import { gateCommand } from './job/gate.mts';
import { verdictCommand } from './job/review.mts';
import { approveCommand, approveHumanCommand, mergeCommand } from './job/approve.mts';
import { blockCommand, feedbackCommand, rejectCommand } from './job/feedback.mts';
import { usageCommand } from './job/usage.mts';
import { briefCommand, listCommand, nextCommand, noteCheckCommand, prPreviewCommand, statsCommand, statusCommand } from './job/status.mts';
import { atlasCommand } from './job/atlas.mts';
import { noteCommand } from './job/note.mts';
import { proseCommand } from './job/prose.mts';
import { lessonCommand } from './job/lesson.mts';
import { correctionsCommand, learnCommand, learnedCommand } from './job/learn.mts';
import { adoptCommand, recordCommand, restoreCommand, teamCommand } from './job/team.mts';
import { helpCommand } from './job/help.mts';

commands.queue = queueCommand;
commands.plan = planCommand;
commands.create = createCommand;
commands.intake = intakeCommand;
commands.split = splitCommand;
commands['design-done'] = designDoneCommand;
commands['spec-done'] = specDoneCommand;
commands['acceptance-done'] = acceptanceDoneCommand;
commands.grill = grillCommand;
commands.gate = gateCommand;
commands.verdict = verdictCommand;
commands.approve = approveCommand;
commands.merge = mergeCommand;
commands['approve-human'] = approveHumanCommand;
commands.feedback = feedbackCommand;
commands.block = blockCommand;
commands.reject = rejectCommand;
commands.usage = usageCommand;
commands.next = nextCommand;
commands.status = statusCommand;
commands.list = listCommand;
commands.stats = statsCommand;
commands['pr-preview'] = prPreviewCommand;
commands['note-check'] = noteCheckCommand;
commands.brief = briefCommand;
commands.atlas = atlasCommand;
commands.note = noteCommand;
commands.prose = proseCommand;
commands.lesson = lessonCommand;
commands.corrections = correctionsCommand;
commands.learn = learnCommand;
commands.learned = learnedCommand;
commands.team = teamCommand;
commands.adopt = adoptCommand;
commands.restore = restoreCommand;
commands.record = recordCommand;
commands.help = helpCommand;

const [cmd = 'help', ...rest] = process.argv.slice(2);
const command = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
if (!command) fail(`Unknown command "${cmd}". Run: ${SELF} help`);
try { command(parseArgs(rest)); } catch (e) { fail(String(dig(e, 'stderr') || dig(e, 'message')).trim()); }
// A job saved by this command is shared after it, once, whatever the command (team.share).
shareSaved();
