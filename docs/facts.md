# Session facts

[traces](../README.md#docs) › Session facts

`traces facts` states what happened in a session, exactly, for $0: who acted, the turns, tools, commands, pull requests, first failure, tokens, cost and the time lost.
It calls no model, and the same spans always give the same sheet.

```bash
traces facts --current                                      # the text sheet: at most 25 lines a session
traces facts 019a3c7e --format json                         # the whole sheet, with span ids
traces facts --since 2026-10-14 --until 2026-10-15          # one day, across every harness
traces facts --since 1d --format jsonl                      # one row per typed turn
traces facts --since 30d --match '^gh pr merge'             # each matching turn, agent message or command
```

## The text sheet

Text is the default; pass `--format json` to parse. Each session takes at most 25 lines, times in UTC:

```
99d75d4b claude-code · agent-dev-container (feat/gap-closure) · 10-15 09:12→12:40 UTC · active 3.1 h
who dotfiles sha256:5843…ca56 · claude-opus-5-5 (from session-identity)
human turns 14 (excluded: injected 6, fleet 2, relay 1) · interrupts 2
tools 412 (Bash 220 (31 failed), Edit 88, Read 61, …) · subagents 6 (lint, test, docs, …)
commands 236: pnpm test 41 (19 failed), git status 30, rg 22, gh pr 9 (1 failed), git push 6, …
tokens in 2.1M · out 310k · cache read 88M · $38.20 list price (Router rates)
waste 52 min: `pnpm test` failed 14× in a row (31 min) · 2 stalls ≥ 10 min (21 min) · reverts 1
PRs opened #11021 #11022 · merged #11006 · changed 23 files
first failure 09:40 Bash: exit 1 (blame agent, span 6be1…)
final "Merged #11006; …"
```

A fact the spans cannot support reads `unknown` with the reason. A selection of several sessions starts with one line naming the count, the window and the sessions it could not read.

## What it states

Three rules hold for every field. Tool, turn and command facts are about this session's own agent: a subagent's work is named in `subagents` and counted in `subagentTools` (by tool name, with failures), and those calls stay out of the parent's tool totals. Token totals include model calls folded in under `traces.span.subagent`; an exclusive child sheet keeps those calls, so the parent does not add them twice. Every fact names its `spanIds`. A fact the spans cannot support is `null` with its reason, never a guess and never a silent zero; `partial` marks a value known to be incomplete.

A Claude Code Workflow subagent that no call of its session can be linked to is a row of its own after that session. Its `unlinked` names the session it was read with and the reason, its `parentSessionId` is null, and no other row counts its tokens, cost or tools. Stderr names it as an `unjoined child`, as it does a Codex child no session file joins.

| Fact | What it is |
|---|---|
| `toolCalls`, `toolCallsByName` | tool calls this session's agent made, by name. A Codex command that checks work is `exec_command.verify` |
| `subagents` | every subagent-spawning call, with its task name, `agentType` (Claude Code's `subagent_type`) and `model`, the model the child's folded-in calls ran on (null for a Codex child, read as its own session); a refused Codex spawn is `ERROR`. On the sheet, `subagent tools` counts their calls |
| `commands` | the programs the session's commands ran (`labctl run`, `git push`, `pnpm test`), most runs first: `runs`; `failed`, runs that were their call's only command (a `cd` aside) and ended in error; and `inScripts`, runs inside a Codex code-mode script, which records no exit code of its own; `nonZeroExits`, each run `failed` counts with the `code` its output printed (`null` when it printed none), `inScript`, `at` and `spanId`. `--match` gives each run's span. A code-mode `tools.exec_command` call inside `for (const x of [...])` counts once per element, `${x}` or `{cmd: x}` taking each value; inside any other loop, once as written. On the sheet, a tool's `(31 failed)` counts its calls that ended in error |
| `pullRequests` | pull requests created and merged, by number or head branch, with when the command ran and the span that named it |
| `humanTurns` | turns a person typed, each with `author`, `answered`, `reply`, `interrupted` and `signals` (`interrupt`, `rejected-tool`, `after-claim`) |
| `excludedTurns`, `turnsByActor` | every left-out turn, by reason and author, so the filter is checkable |
| `tokens`, `cost` | from one owner on every harness; `input` is the whole prompt, cache included; `cost` is agent-runtime's `priceTokens`, labelled `list price (Router rates)` |
| `measurements.waste` | failing streaks (3 or more identical failures), stalls of 10 minutes or more that no turn ended, `git revert` and `reset --hard`, repeated commands |
| `measurements.activeMinutes`, `.skills`, `.modelCalls`, `.guardRefusals`, `.limitStop` | minutes worked (gaps capped at 10); skills used, by the classifier `traces skills` uses; the context each model call read, including one folded in under `traces.span.subagent` (input + cache read + cache write): `contextTokens.mean`, and `.p50` from 2 calls, and `latencyByContext`, a tool result of the same child to its next reply in 100k-token bands (`0-100k` … `900k+`), `p50Ms`/`p90Ms` from 2 replies, leaving out waits of 10 minutes or more; the `toolCalls` a hook refused (`hook error: <guard>`), `byGuard`; and the limit notice the session stopped on, its run's error or else its last reply, with its `kind`: the window it names (`weekly`, `monthly`, `session`, `5-hour`; Claude Code "You've hit your monthly spend limit", OpenCode "Usage limit reached for 5 hour"), else `credits` when it offers credits (Codex "You’ve hit your usage limit … purchase more credits"), else `usage`; else `null` |
| `repo`, `cwd`, `changedFiles`, `finalMessages`, `recordFile`, `record` | the repository and recorded cwd, files the session changed, and the last message of the agent and each subagent. With `--format json`, `recordFile` is the session file, and `record` sits on each `humanTurns` entry, `firstFailure` (the failing call's result, else the call), `commands` row (its latest run's result) and each of its `nonZeroExits`, and `changedFiles` entry (the call that first changed it), the record it came from: `{line}` in `recordFile`, `{file, line}` in a subagent's file, `null` when no record names it. Cite `recordFile:line` instead of searching the files. Absent under `--no-content` |
| `firstFailure` | the first failure among the session's own records, with its blame; `unknown` when no status was recorded, `ambiguous` when two ended at once |
| `agent` | the profile, model, harness and directive that acted, from the root span, else the session-identity record, else what the Claude Code transcript records ([below](#who-acted)) |

If a tool call has no recorded end, later gaps it could account for have unknown duration as stalls. The stall list keeps the observed gaps and marks coverage partial. Total waste minutes remain unknown.

## Who acted

A Claude Code session can switch model or reload changed instructions midway, so `agent.value.turns` answers per turn. Each entry covers consecutive model calls made on one typed turn by one model under one setup: `at`, `turnSpanId`, `modelCalls`, `model`, `effort`, `profileDigest`, and `skills`, the skills opened since the entry before it. A turn whose model or instructions change has one entry for each. The entry in force at a time is the last one whose `at` is not after it.
Without an identity record, `source` is `transcript`, and `model` and `profileDigest` are given for the session only when they held for every call. When one changed, `partial` names it.

A digest names its recipe, so digests of two recipes never compare equal. No text is printed or exported.

| Digest | What it covers |
|---|---|
| `instructions-v2:sha256:…` | the person's own instruction files with every file they import, sorted by file name. The project's files and the memory file are left out |
| `skill-text-v1:sha256:…` | a skill's text as the agent received it: its `SKILL.md` without the frontmatter, the directory line and the call's arguments |
| `sha256:…` | an identity record's own digest, which leaves out files imported from outside the directory of `CLAUDE.md` |

## Turns

A turn is one a person typed into this session. History a fork or a compaction replays, harness-injected blocks (instructions, environment context, notifications, skill expansions) and a second record of the same turn are left out, each listed in `excludedTurns`. A turn the reader called human is checked once more by org convention: a fleet or session message, or a first turn over 1,500 characters, is `fleet`; a long markdown-heavy paste is `relay`; a harness command (`/model`) is left out.
For Codex, the harness's own labels (`content_item_kinds`) decide: a message is the person's when every item is a `user.` kind. An answer to Codex's question tool (`<send_user_message_question_reply>`) is a turn, and so is a turn with an attached image, whose text is the report Codex wrote of it, without the `<image>` wrapper.

`--format jsonl` prints one row per typed turn: `host`, `harness`, `session`, `cwd`, `at`, `author`, `text`, `answered`, `reply`, `interrupted`, `signals`, `spanId`, `work`, `recordFile` and `record` (native `{file, line}`, or `null` when unavailable). Window JSONL reads only the session's own records and uses the same turn classifier and reply fold as the full sheet; it does not compute costs or other unused measurements. `interrupted` says the person interrupted the work that followed the turn; `signals` are about the work before it.

`work` is what the session's own agent did since the person's previous turn (since the session's first record, for its first turn); a fleet or relay turn does not end the person's turn. It holds counts, durations and flags, never text, from the sheet's own classifiers:

| Field | What it is |
|---|---|
| `index` | turns the person typed into this session before this one |
| `sessionMs`, `durationMs`, `workingMs`, `waitingMs` | from the session's first record to the turn; from the previous turn to this one; to the end of the agent's last act; and from that act to the turn |
| `modelCalls`, `tokensIn`, `tokensOut`, `contextTokens` | model calls and the tokens they report (`tokensIn` is the whole prompt); the whole prompt of the last call |
| `agentMessages`, `agentWords` | messages the agent wrote with text, and their words |
| `toolCalls`, `toolCallsByName`, `failedToolCalls`, `rejectedToolCalls`, `longestFailingRun`, `noToolCall` | tool calls, by name; those that ended in error; those the person refused; the longest run of failed calls in a row |
| `reads`, `edits`, `checks`, `failedChecks` | tool calls that read, changed the work (scratch files aside), or ran a test, build, typecheck, lint or gate, and the checks that failed |
| `filesChanged`, `commands`, `failedCommands`, `subagents`, `compactions` | distinct files changed; simple commands run and failed, by the `commands` rule (null when no call kept its arguments); subagents spawned; context compactions |
| `toolCallsAfterReply`, `messagesAfterLastTool`, `lastToolFailed`, `lastCheckFailed`, `editsAfterLastCheck`, `readsBeforeFirstEdit` | the order of the work: tool calls after the agent's last message (all, when it wrote none), messages after its last tool call, whether the last tool call and the last check failed, edits after the last check (all, when none ran), reads before the first edit (null without one) |
| `repeatedToolCalls`, `longestPauseMs`, `contextGrowth`, `replyOverlap` | calls repeating an earlier call's tool and recorded arguments exactly; the longest gap between two acts; the last call's whole prompt minus the first's; how much `reply` repeats the reply before the previous turn (Jaccard over words of 3+ letters) |
| `reply` | the agent's last message before the turn, null when it wrote none: `words`, `chars`, `lines`, `sentences`, `questions`, `firstLineWords`, `lastParagraphWords`; `endsWithQuestion`; `asksPermission` (offers more work or asks leave: "should I", "want me to", "let me know"), and `endsWithOffer` when its last paragraph does; `claimsDone` (the `after-claim` rule); counts of `numbers`, `links`, `codeBlocks`, `bullets`, `headings`, `boldSpans`, `tableRows`, `inlineCode`, `paths`, `issueRefs` (`#123`, `/pull/123`), `statusMarks` (✅ ❌ PASS FAIL …), and of phrases that hedge, apologize, announce intent (`I'll`, `let me`), name a blocker, recommend, offer options, say it is waiting, or report verification (`hedges`, `apologies`, `intentions`, `blockers`, `recommendations`, `options`, `waiting`, `verifications`) |
| `claimWithoutCheck` | `reply` claims completion and no check ran in the interval |

With `--no-content` a row keeps `host`, `harness`, `session`, `at`, `author`, `interrupted`, `signals`, `spanId` and `work`, and drops the text, the messages around it, the cwd and the record.
`--match RE` prints one row per matching human turn, agent message or shell command (`sessionId`, `kind`, `at`, `spanId`, `source`, text clipped to 300 characters). A command row of a named session also has `record` and `lastLine`, the last non-blank line of the command's whole output, which the row's text never shows. A command row's `failed` follows the `commands` rule; it is `null`, `?` in text, when its call's status is not its own. Commands match one simple command at a time, so `^traces ` matches `cd x && traces facts …` and never `tangle traces list`. Over a window it reads the turn index under `$XDG_STATE_HOME/traces/turn-index`, which reads only bytes appended since the last search. `--count` prints, instead of the rows, each value of RE's first capture group (else each hit) with its `count`, `first` and `last` time, most rows first: `--match '^fleet ([a-z-]+)' --count` counts fleet verbs.

## Pull requests

`pullRequests` scans each command the way a shell would, so a `gh pr create` inside a heredoc body never counts.
A pull request is named by its number when the command or an output that joins to it shows one, else by its head branch. `repository` and `url` retain an explicit `--repo`/`-R`, target URL or joined returned PR URL; a session repository is never substituted. Missing or conflicting repository evidence stays null with `repositoryUnavailable`.
A create whose call returned while it still ran takes the number a later poll of that process printed.
In a Codex code-mode script, each tool result the script printed is decoded (`exit_code` or `session_id`, and the command's output), and a later script's `write_stdin` poll of the session counts as that poll.
A create counts only where an output shows `gh` answered: a script that completed says nothing about its commands.

## `--no-content`, windows and exit status

`--no-content` withholds conversation, commands, paths and assignments and keeps the measurements; it is a local view, not a share-safety verdict (`traces check <path> --share-safe` is).
With `--since`/`--until`, the turn facts keep only turns inside `[since, until)`; every other fact covers the whole session. `selection` names the window, the sessions outside it and every unreadable session.
A named session that cannot be read exits 2; in a window it is skipped, named, and the run exits 0.
A run directory or run id adds the run's own records above the sheets, and as `runRecord` in the JSON ([behavior](behavior.md#a-runs-own-records)); its sessions with no records are named there instead of failing the run, and a run with no agent spans prints only its record. With `--no-content` its reasons and messages read `withheld by --no-content`; times, counts and states stay.

## SDK

```ts
import { buildSessionFactsReport, computeSessionFacts, renderSessionFacts } from '@tangle-network/traces'

const [facts] = computeSessionFacts(spans)
console.log(facts.toolCalls.value, facts.toolCalls.spanIds)
console.log(renderSessionFacts(buildSessionFactsReport(spans)))
```

## `traces facts --help`

```text
Usage: traces facts <ref…> | --current | --last N | --since T [flags]
What happened, exactly, for $0: who acted, turns, tools, commands, PRs, first failure, tokens, cost, time lost.

  --current           the caller's own session: CODEX_THREAD_ID, else CLAUDE_CODE_SESSION_ID
  --last N            the N newest sessions by file mtime, never the caller's own
  --since T           every session with a record since T: 30m, 2h, 7d or an ISO time
  --until T           close the --since window (exclusive); same forms
  --cwd DIR           sessions recorded in DIR or under it, or in a worktree of its repo
  --harness ID        read only this harness; with a file ref, force its reader
  --latest-turn       only the latest task turn of a resumed Codex or Claude Code session
  --match RE          one row per human turn, agent message or shell command matching RE (a command: ok, failed or ?)
  --count             with --match: per value of RE's first capture group (else per hit), how many rows and when first and last
  --no-content        omit conversation, commands, paths and assignments
  --format text|json|jsonl text (default, 25 lines a session), json (the sheet), or jsonl: one row per typed turn and the work before it
  --out PATH          write the sheet to PATH; stdout gets one summary line

jq paths (--format json):
  .sessions[0].humanTurns.value[] | {at, text, spanId}                        each typed turn, its time and span
  .sessions[0].commands.value[]                                               programs run: runs, failed, inScripts
  .sessions[0].measurements.tools[] | {name, calls, failed: .outcomes.error}  tool calls by name, and failures
  .sessions[0] | {firstFailure, tokens, cost, agent: .agent.value}            first failure, tokens, cost, who acted

Examples:
  traces facts --current
  traces facts --since 30d --match '^gh pr merge'
```

Sources that explicitly lack a measurement channel report unavailable facts rather than zero: supervisor journals do not establish human turns or tool calls, and compact Pi workflow histories do not establish human turns. Reported usage remains separate from token estimates.
