// Part of the job program (factory/cli/job.mts): the help command (#582).
import { say } from './session.mts';
import type { Args } from './args.mts';

export const helpCommand: (args: Args) => void = () => say(`Factory job control. The only writer of factory/jobs/<id>/job.json.

  queue                                   What is running, what is waiting, what to start
  create <issue#> | --title "..."         Start a job from a GitHub issue, or a local job
  create --parent <job> --ticket <key>    Start the local job for one ticket of a local split (queue offers these)
  intake <job> --decision --type --risk --pain --surfaces --reason
  split <job>                             File the tickets a decompose run proposed, in dependency order; a local job's become local tickets
  design-done <job>                       Design is written
  spec-done <job>                         Spec is written; it goes to the spec check
  grill <job> --result <clear|revise|ask> Record the spec check (may stop for answers or plan review)
  acceptance-done <job>                   Acceptance tests are written; the build starts
  gate <job>                              Run the deterministic checks on the build
  verdict <job> <reviewer> <pass|fail>    Record one reviewer's verdict
  approve <job> --decision <merge|escalate> --reason
  approve-human <job>                     A human approved the plan, the recommended answers, the merge, or a planner pick
  merge <job>                             Wait for the host's checks on an approved merge, then merge (queue offers it)
  feedback <job> "<text>" [--to stage]    Record human guidance and resume a blocked job
  block <job> --reason "..."              Stop and wait for a human
  reject <job> --reason "..."             Drop the job
  plan                                    Start a planning run of the backlog planner, or show the open one
  plan apply <run> [--no-setup]           Apply the planner's ranking: pick, create the job, comment, label
  usage <job> --stage --transcript <f>    Record an agent run's or the session's spend and who ran it (--agent, --cli, --cli-version; --tokens <n> [--model] if no transcript)
  lesson add|seen|edit|draft|landed|file|remove|list|unarchive  The factory's memory of its own mistakes
  corrections                             Record human commits that changed lines a merged job added, and people's comments on a merged or rejected job's pull request, within learning.correctionWindowDays; each sends the job back to the retro
  learn                                   Offer the retro now over the oldest jobs waiting to be learned, at most max(memory.retroBatch, 15)
  learned <job> [<job> ...] | --pending   The retro over finished jobs is done; files lesson tickets once
  pr-preview <job>                        Check pr.md and print the pull request description as it will be posted
  note-check <job>                        Check build-<round>.md and the commit trailers as the gate will, against the worktree's HEAD; exits 1 on any problem
  brief <job> [--role <role>]             Print the job's brief, or one stage's (intake, design, spec, grill, builder, reviewers)
  atlas [--full]                          Refresh the repo atlas of the main checkout in .factory/atlas.json; --full rebuilds it whole
  note add|update|verify|remove|list|show Research notes: facts from outside sources, with their source and when they were last verified
  prose set|remove                        Module prose: a purpose line and conventions for one atlas module, stamped with its file's hash
  stats [--split <date>]                  Totals across jobs as JSON, with overspent jobs and their causes ranked under overspend (a cause's excess is its jobs' whole excess, so it does not add up across causes); --split adds input tokens and cache-read share for jobs finished before <date> (YYYY-MM-DD or a UTC time) and on or after it; context lists, per stage, the kinds of tool call that filled the agents' context; corrections counts merged jobs a person corrected after the merge
  team [--json]                           Every job any instance shared on origin (team.share), with its stage and who last moved it
  adopt <job> [--force]                   Resume here a job another instance shared; --force takes over a live claim
  restore                                 Bring back every job this instance shared and this checkout lacks (a CI run's fresh clone)
  record <job> | record --pending         Publish a job's record (its stage files) on the records branch now, or retry every pending one (records.enabled)
  status <job>                            One job's state, time and spend, and whether it cost over 1.5x the median of merged jobs like it, with the causes
  next <job> [--json] | status [job] | list`);
