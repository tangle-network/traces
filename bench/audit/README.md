# Audit benchmark

A public, dependency-free benchmark for one question: on a coding-agent session, does an
audit arm answer factual questions correctly and cheaply?

The point of comparison is an agent turned loose on the raw session files. That agent is a
real arm here (`raw-files`), not a straw man. Every claim that `traces` beats it has to come
from a scored run of both arms on this benchmark, with the costs reported.

## What is in here

| File | Owns |
|---|---|
| `fixtures.ts` | The generator. Writes three synthetic sessions and the gold answers. |
| `questions.ts` | The questions, their held-out paraphrases, and one JSON answer schema each. |
| `score.ts` | The exact-match scorer and the per-arm tally. |
| `citations.ts` | Resolves an answer's citation to the source record it names. |
| `cli.ts` | The runner: write fixtures, write gold, run an arm, score an answers file. |
| `arms.ts` | The facts, raw-files and traces arms. |
| `large.ts` | The large-session arm: one session of about 50,000 spans and its four questions. |
| `outputs.ts` | A digest of every output `pnpm check:release` compares with the previous release. |
| `facts-score.json` | The facts arm's committed score; a release may not fall below the previous tag's. |

Everything the fixtures contain is invented. No content from any real session appears in
this directory, in its tests, or in anything it generates.

### Why the gold does not come from an adapter

`fixtures.ts` records each planted fact at the moment it writes the record that carries it.
The answer key therefore comes from the plan, never from parsing the files back through
`src/adapters/`. An adapter defect shows up here as a wrong answer, which is the point; if
the gold went through the adapter, the same defect would quietly rewrite the answer key and
the benchmark would score nothing.

`fixtures.test.ts` closes the other half of that loop: it reads the generated JSONL
directly, with no adapter and no access to the generator's bookkeeping, and fails when the
plan and the bytes disagree.

Seventeen of the nineteen answers are re-derived that way, counted or read straight back
out of the bytes: `op.status-polls`, `op.subagents`, `op.pull-requests`, `op.runs`,
`op.role`, `op.last-human-turn`, `op.changed-files`, `op.exit-codes`, `op.tokens`,
`op.time-bounds`, `op.large-output`, `child.lineage`, `child.own-work`, `child.spawned`,
`claude.tasks`, `claude.bash` and `claude.first-bash-error`. Every leaf is covered, not
just the keys: for `op.pull-requests` that means each create time, each merge time and each
`reviewed_before_merge`, re-derived by pairing calls with the outputs that answered them,
including the two links that exist only through a later poll of a backgrounded process.

Two are asserted by construction instead. `op.corrections` rests on a judgement the
generator makes, which human messages are corrections; the test checks that each quoted
correction is the verbatim text of the record it cites, not that the set is complete.
`op.local-copy` is a literal.

## Sessions and what they plant

**`codex-operator`** — a Codex operator session, over 600 spans, eight turns.

- One command repeated past any single page of matches: 523 `labctl status` calls, two of
  which name a run that does not exist.
- 16 `spawn_agent` calls, one of which fails on an agent thread limit.
- Three pull requests opened three ways: one inside an `exec` script, one straight from
  `exec_command`, and one whose URL never appears in the create command's own output and
  shows up only in a later `write_stdin` poll of the backgrounded process.
- Three merges, the same three ways, plus one earlier merge the harness refused.
- Runs launched, relaunched with different arguments after a failure, and cancelled, with a
  cancel of a run id that does not exist.
- Injected text that is not a human turn: an `AGENTS.md` block, `environment_context`
  blocks, and `subagent_notification` blocks, including two after the last human turn.
- A short last human turn (`ya?`) following a substantive one.
- `apply_patch` both as its own tool call and nested inside an `exec` script.
- One tool output over 16 KiB whose answer is its last line.
- A repeated `token_count` record with an unchanged cumulative total, so summing deltas
  double-counts.

**`codex-child`** — the session forked from one of those spawns. It starts with the
parent's history rewritten to the fork timestamp, so any count that includes inherited
records is wrong.

**`claude`** — a Claude Code session with three `Task` subagents, each with its own
sidechain transcript, and `Bash` results carrying `is_error`, in the main transcript and
inside the subagents.

## Failure classes

`probes` on each question names the failure classes from the improvement brief it
exercises.

| Class | What it is | Questions |
|---|---|---|
| F1 | Ordered human turns, told apart from injected text | `op.last-human-turn`, `op.corrections` |
| F2 | Enumeration over a session longer than one read | `op.subagents`, `op.runs`, `op.role`, `op.status-polls`, `op.exit-codes`, `op.pull-requests`, `child.own-work`, `claude.tasks`, `claude.bash` |
| F3 | Timestamps of specific records | `op.pull-requests`, `op.time-bounds`, `child.own-work` |
| F4 | Facts linked across spans and across sessions | `op.pull-requests`, `child.lineage` |
| F5 | Files a session changed | `op.local-copy`, `op.changed-files` |
| F6 | Verbatim tool output | `claude.first-bash-error` |
| F9 | Output past a truncation boundary | `op.large-output` |
| F11 | Derived fields, including the correct empty answer | `op.exit-codes`, `op.tokens`, `child.spawned` |

## Scoring

Exact match. No model judges any answer.

- Counts, numbers, names, paths, booleans: equality.
- Times: correct within 1 s. Every timestamp the gold scores is more than 1 s from any
  other record time in its file, so the tolerance can never accept a neighboring record's
  time; `fixtures.test.ts` asserts that. The spacing is not uniform everywhere: the child's
  inherited history all carries the fork timestamp, as Codex rewrites it, and no scored
  time is read from that block.
- Sets: set equality, order ignored, no missing and no extra member.
- Quotes: the text verbatim (whitespace-insensitive) **and** a citation that resolves to
  the gold record. A citation may be `<file>:<line>`, a span id, or a
  `trace://<trace>/span/<span>` URI; span ids resolve through the source-record offsets the
  adapters attach, so a span id counts only when the span really came from that record.
- A leaf the trace has no value for: `null`, and only `null`, is correct.
- A question is `correct` when every leaf is correct, `wrong` when none is, `partial`
  otherwise.

Three things are counted rather than averaged away. A leaf answered `null` where the gold
has a value is reported separately as a false "not in trace"; a confident wrong answer and
a refusal are different failures. An unreported cost stays `missing` — it never becomes
zero. And the two aggregate rows are scored over every wording the benchmark asks, not over
the attempts made, so an arm that answers only the easy questions reports its skips in the
same cell a reader compares. The per-question rows under them keep their own attempts as
the denominator, so three repeats of one wording read `3/0/0 of 3`; compare arms on the
two aggregate rows, not on those.

## Running it

```sh
# The tree an arm may read. It does not contain the gold.
pnpm bench:audit fixtures --out /tmp/audit-bench

# The answer key, written somewhere the arm cannot see.
pnpm bench:audit gold --out /tmp/audit-gold.json

# Score an arm.
pnpm bench:audit score /tmp/arm-answers.json --fixtures /tmp/audit-bench --out /tmp/report.md
```

`--fixtures` is optional; without it the runner regenerates the tree in a temporary
directory. When it is given, every file the runner wrote into it — the sessions,
`manifest.json` and `prompts.jsonl` — must still match the generated bytes, so an arm
cannot be scored against a tree it edited, or against prompts it reworded. Files the arm
added are ignored: scoring reads the session paths from the manifest it regenerates in
memory, never from the directory listing.

`prompts.jsonl` in the fixtures directory holds one row per question wording: the canonical
question at `variant: 0` and each held-out paraphrase above it, each with the exact prompt
text and the JSON Schema the answer must match. An arm that only handles the canonical
wordings is scored on those alone; the paraphrase tally is reported separately.

### The answers file

```json
{
  "arm": "raw-files",
  "notes": "claude -p, model sonnet, $0.25 per question, no traces on PATH",
  "answers": [
    {
      "question": "op.status-polls",
      "variant": 0,
      "answer": { "status_commands": 523 },
      "wall_ms": 41200,
      "model_calls": 18,
      "tool_calls": 96,
      "cost_usd": 0.83,
      "cost_basis": "observed"
    }
  ]
}
```

`answer` is the object the question's schema describes, or `null` when the arm produced
none. `wall_ms`, `model_calls`, `tool_calls` and `cost_usd` are optional; leave one out
rather than guessing, because an omitted measure is reported as missing and a guessed one
is reported as a number. `cost_basis` says whether `cost_usd` was observed or estimated.

## The three arms

`pnpm bench:audit arm` answers every question with one arm and writes the answers file
`score` reads. Each arm reads the same fixture tree (`--fixtures DIR`, or a fresh one).

| Arm | What answers | Cost |
|---|---|---|
| `facts` | `traces facts --format json` over the three sessions (and one `--match` search), mapped to each answer by fixed rules in `arms.ts`. A leaf the sheet has no field for is `null`. | $0, deterministic |
| `raw-files` | One headless agent per question (`claude -p`), in a copy of the fixture tree, with no `traces` on PATH | the agent's own reported cost |
| `traces` | The same agent, model, prompt and budget, with `traces` on PATH, one line telling it so, and the `inspect-agent-traces` skill installed in the agent's own HOME | the agent's own reported cost |

```sh
pnpm build
pnpm bench:audit fixtures --out /tmp/audit-bench
pnpm bench:audit arm --arm facts --variants all --fixtures /tmp/audit-bench --out /tmp/facts.json
pnpm bench:audit arm --arm raw-files --model sonnet --budget-usd 0.25 --fixtures /tmp/audit-bench --out /tmp/raw.json
pnpm bench:audit arm --arm traces --model sonnet --budget-usd 0.25 --fixtures /tmp/audit-bench --out /tmp/traces.json
pnpm bench:audit score /tmp/raw.json --fixtures /tmp/audit-bench
```

The model arms run `claude -p --output-format stream-json` with `--max-budget-usd` per
question, no session persistence, none of the machine's user settings, hooks or MCP servers, and the
tools `Bash`, `Read`, `Grep` and `Glob`.

The traces arm loads the skill the way an installed skill reaches `claude -p`. Its agent runs with a
HOME of its own whose `.claude/skills/inspect-agent-traces/` holds the package's skill, where Claude
Code reads a user's installed skills, with `--setting-sources user,project` (the user settings are
that HOME's) and the `Skill` tool. That HOME's `.claude/settings.json` sets `disableBundledSkills`:
otherwise the Skill tool lists Claude Code's 19 bundled skills in every question, about 5,400 more
cache-write tokens each that the raw-files arm never pays (2026-10-17, run 1 of the traces arm:
15/19 correct at $1.15 with them listed, 16/19 at $0.74 with them off). It also sets `syncClaudeAiSkills: false`: the
login account's claude.ai skills (docs, xlsx, pdf, …) otherwise reach the Skill tool after the first request, as a
`commands_changed` event, and the changed listing rewrites the prompt cache on every question's second turn (2026-10-17,
`op.tokens` with the same two calls in both arms: raw-files $0.0171, traces $0.0310). Three built-in skills (`design`, `doctor`,
`plugin-authoring`) stay listed. On macOS the agent's HOME links `Library/Keychains`, where Claude
Code reads its login; elsewhere it links `~/.claude/.credentials.json`. Pass `--skills <dir>` when the
runner is bundled away from the package's `skills/`. The traces arm's `traces` runs with HOME set to a
store home over its fixture copy, so it reads the fixtures and never the machine's own
sessions; a stub `traces` that exits 127 keeps any other `traces` on PATH out of the raw-files
arm. Each answer records the harness's own cost, model calls (assistant messages) and tool
calls, the skills the agent loaded (`skills_loaded`) and each `traces` command it ran
(`traces_commands`; `facts:help` is `traces facts --help`); the notes line counts the answers that
loaded the skill, ran a traces command, read only help, or never ran traces. Each question's
transcript stays under `--work`. The notes line counts tool calls that
named a session store outside the fixture copy or searched from `/`.

Citations: a span id from either read path resolves. traces' own readers attach each span's
source records; `traces facts <file>` reads through the shared reader (harness-sessions),
whose spans resolve through the span of traces' own reader that is the same event (the same
readable call id, else the one span of that name starting at that time) until harness-sessions
captures sources (U18).

## The large-session arm

`pnpm bench:audit large --arm facts|raw-files|traces` writes one synthetic Codex session of 40,000
tool calls (about 50,000 spans, 27 MB) under `--work` and answers four questions about it: the
`exec_command` calls and their non-zero exits (a `write_stdin` poll's exit is not one), the pull
requests created and merged, the `pnpm test` runs, and the last typed turn. The gold comes from the
plan, as in `fixtures.ts`, and the arm prints its score. It is reported apart from the 19 and does not
decide the release rule. `--tool-calls N` writes a smaller session; `tests/bench-audit-large.test.ts`
runs the facts arm on one.

## The decision rule (U11)

- `pnpm test` runs the facts arm (`tests/bench-audit-facts.test.ts`) and fails when any question
  `facts-score.json` lists as correct is not, or the canonical or held-out count falls below it.
  Raise `facts-score.json` in the change that raises the score. One pull request can lower both,
  so the release check reads the score from the previous tag.
- Before a release tag, `pnpm check:release` compares the candidate with the last `vX.Y.Z` tag on its
  first-parent history. It ignores any other tag, so a prerelease is also compared with the last full
  release.
- It refuses the release when a canonical question the previous tag's `facts-score.json` lists as
  correct is no longer answered correctly, or when the count fell. Questions are compared one by one,
  so a question added since cannot hide a lost one. A question that is no longer asked is left out of
  the comparison, and the notes must list it like a changed output. A previous tag with no
  `facts-score.json` fails the check.
- It builds both commits and compares every output listed in [`outputs.ts`](outputs.ts) over the
  fixture sessions: the facts arm on every wording, the skill, every command's help, and the
  deterministic commands. It runs the candidate's corpus twice, because an output that varies between
  runs cannot be compared. An output it cannot compute fails the check.
- **A fault outside those outputs is invisible to this check.** It reads three synthetic Codex and
  Claude Code sessions with a few options of each command. A broken `check --share-safe`, `graphs`
  table or OpenCode reader changes none of the outputs, and the check reports no difference.
  `0 outputs differ` means these outputs are the same, not that the release is. Only `pnpm test`
  covers the rest.
- The release notes carry the facts arm's canonical score on a line of its own, `Facts X/N at $0`.
- When outputs differ, the check prints their names. The release notes list each one, in backticks as
  printed, on a line with the pull request that caused it, for example
  ``- #123: `traces facts --help`, `traces list --help` ``. The number counts only when main's own
  history since the previous tag has that pull request's merge or squash commit. An issue, another
  repository's number or a pull request merged by rebase does not count. The check cannot tell
  whether it is the right pull request; the release's reviewer reads that. To see what changed in an
  output, run `pnpm bench:audit outputs --work <dir> --json <file> --raw <dir>` with `--traces` and
  `--skills` from each build.
- No release check runs a model. Whether an agent answers better with traces than with raw files is
  measured only when someone runs the model arms by hand.

## What `pnpm test` covers

- `fixtures.test.ts`: the generator is byte-identical across runs, every planted fact is
  present, and each re-derived answer above equals a re-derivation of the fixtures that never
  touches the generator's bookkeeping or an adapter.
- `score.test.ts`: the gold, submitted as an arm, scores every question correct through the
  same path a real arm takes; and the scorer's leaf rules, citation resolution, answers-file
  validation, tallies, and the runner end to end.
- `tests/bench-audit-facts.test.ts`: the facts arm against `facts-score.json`.
- `tests/release-audit.test.mjs`: the release check, on real builds of a made-up release history.

The model arms are not in `pnpm test` or any release check: they cost money, they are not
deterministic, and CI must not depend on a model provider. A single paired run supports a claim
about that run, not a general one; repeat before claiming an arm is better.
