# traces

`traces` is the CLI and SDK surface over agent trace data: OTLP spans any system emits, or a coding
agent's own on-disk session log. It reads traces; it does not decide what a run means or redact/gate
content itself — see Ownership.

## Read for the task

- For a command, read its page from the table in [README.md](README.md) (one page per command, each
  embedding its `--help`); `traces <command> --help` is the inventory. For the SDK, read
  [docs/sdk.md](docs/sdk.md), which names every export and shows how to run your own analyst through
  `analyzeSpans({ registry })`. Do not duplicate command inventories here.
- The [inspect-agent-traces](skills/inspect-agent-traces/SKILL.md) skill maps each question an agent asks
  about a session to its command. [docs/parsers.md](docs/parsers.md) lists every session parser outside
  traces and the command that retires it.
- Every 0.x command and flag that 1.0 removed is a row in [src/moved.ts](src/moved.ts): using it exits 2
  and prints the replacement (`traces help moved`). Remove a spelling only by adding its row.
- Resolve current exports and signatures from [src/index.ts](src/index.ts) and the command table in
  [src/commands.ts](src/commands.ts) (`traces --help`, `traces <command> --help`), not from memory of an
  older version. A command's flags, help and parsing come from its one row there.

## Ownership

This package is the integration surface. It does not reimplement logic that another package already
owns:

- `@tangle-network/agent-trace-contract` (in `agent-sdk`) owns the span shape and kind vocabulary.
  Emit spans through its builders (`llmSpan`, `toolSpan`, `loopSpan`, `steeredBy`, …); do not construct
  a raw OTLP object by hand and call it conforming.
- `@tangle-network/agent-eval` owns the trace-contract checker (`traces check` calls it), the analyst
  suite (`analyzeSpans`, `runTraceInvestigation`, …), and the one redaction/share-safety core
  (`redactSpans`, `assessSpans`). `traces upload` and `traces mcp` call that core; they never carry a
  parallel credential-matching or PII implementation here.
- `agent-runtime` owns execution and applying an approved improvement. `traces analyze --out DIR` writes a
  reviewable packet; it does not execute a candidate change.
- This package's own job: adapt one more harness's on-disk format into spans (`src/adapters/`), read
  and validate OTLP from any producer, and render/report/gate over the result.
- A run's own records (`src/run-record.ts`) are read, never interpreted: Runtime's through Runtime's
  readers or layout, Discovery's retained lifecycle, check and settle records in the format they were
  written. A stop's cause is the request's own source, operator and reason; traces adds no classifier.

A harness adapter is the legacy edge, for a format this project does not control. A system you do
control should emit the contract and pass its file as a ref, never get a new adapter.

## Invariants

- **`parent_span_id` is containment; `links` is causality.** A span's parent is what it happened
  inside. A `links` entry is what caused it (e.g. a verdict that triggered a retry round). Never encode
  a causal edge as a parent pointer — it claims a nesting that never existed and cannot round-trip.
- **0 yes, 1 no, 2 could not answer, on every command; error objects on stderr**.
  Under `--format json|jsonl` an error is one JSON object `{error, code}` on stderr and stdout stays
  empty (`tests/cli-contract.test.ts`). Scripts and CI gates branch on exact exit codes; do not
  repurpose a code's meaning.
- **Every moved row prints its replacement.** A 0.x command or flag 1.0 removed is a row in
  [src/moved.ts](src/moved.ts); using it exits 2 and prints the rewritten argv (`tests/cli-contract.test.ts`).
- **Nothing is written outside `--out` and `$XDG_STATE_HOME/traces`**: no temp OTLP copy, no
  `.traces/` in the cwd, no stderr noise (`tests/side-effects.test.ts`).
- **One unreadable session never fails a sweep.** In a window, `--last` or a machine-wide selection it is
  skipped and named in `selection.unreadSessions`; only a named ref that cannot be read exits 2
  (`tests/select.test.ts`).
- **Every `--no-content` output contains no content**: facts, convert and upload `--dry-run` share one
  metadata-only rule, `src/metadata-only.ts` (`tests/no-content.test.ts`).
- **A gate fails closed.** `check` with no gate exits 2 and names `--contract` and `--share-safe`; a
  gate that could not decide exits 2, never 0 (`tests/check.test.ts`).
- **Each doc page's embedded help equals the CLI's** (`tests/docs-help.test.ts`), and every command line
  the shipped markdown teaches still runs (`tests/docs-commands.test.ts`).
- **Nothing on the ingest path is repaired or invented.** A span with an unreadable timestamp is
  reported and excluded from analysis, never given a synthesized value — a repaired value would put
  invented work into a total. A re-export carries `traces.source.unreadable_rows` forward; it never
  reports cleaner than its source.
- **Redact before anything leaves the machine, then check the redacted copy.** `upload` and `mcp` both
  redact first and then require a `SAFE`/`SAFE_WITH_WARNINGS` verdict on the *redacted* result before
  sending or serving anything. `UNSAFE` or `UNKNOWN` is refused, not sent with a warning.
- **The turn index answers exactly what a whole read answers.** `list` and `facts --since … --match`
  read the index under `$XDG_STATE_HOME/traces/turn-index`, which reads only what each session file
  appended since the last run. Its rows come from the same fold, projection and row functions as a
  whole read, never a second classifier; `tests/turn-index.test.ts` holds it to a whole read, row for
  row, after every appended record.
- **`facts` owns every session number; the other commands render it.** Tokens and cost have one owner,
  `src/execution.ts`: `tokens.input` is the whole prompt on every harness, and `cost` is agent-runtime's
  `priceTokens` (`list price (Router rates)`). `analyze` prints the sum of the sessions' facts, never a
  second count; `tests/facts-owner.test.ts` checks the numbers against jq over the raw records. The
  waste measures (failing streaks, rollbacks, stalls, active minutes, rework) are facts' too, checked
  against the planted records in `tests/facts-measures.test.ts`, and a session's skill counts come from
  the classifier `traces skills` uses (`skill-usage.ts`), never a second one.
- **Until harness-sessions reads every view (U18), both read paths state every number the same.**
  `traces facts <f>` (the shared reader), `--latest-turn` (traces' own reader) and a bundle of `<f>`
  agree on tokens, cost, tool calls, human turns, subagents, pull requests, skills, rework, rollbacks
  and failing streaks (`tests/dual-path.test.ts`).
- **The `traces.stream.*` envelope is a stable API.** `traces watch --format jsonl` prints session,
  finding and tick events at `schemaVersion` 1, and trustgate reads them. `tests/watch-jsonl-contract.test.ts`
  pins every field a consumer reads and keeps `docs/watch-jsonl.v1.example.jsonl` equal to the CLI's output.
- **The SDK is the committed list.** [src/index.ts](src/index.ts) exports its committed functions and types, each
  by name (no `export *`). `tests/sdk-surface.test.ts` holds `dist/index.js` and `dist/index.d.ts` to that
  list and `docs/sdk.md` to naming every entry. A name joins only when a command is built on it, it is the
  analyst extension point, or a named consumer imports it.
- **Unknown is never rendered as a measured zero.** An unpriced turn reads `cost unknown`, never
  `$0.0000`; a fact the spans cannot support is `null` with its reason, never a guessed value.

## What not to do

- Do not add a new harness adapter for a system this org controls. Emit
  `@tangle-network/agent-trace-contract` spans and pass the file as a ref instead.
- Do not hand-write a credential or PII pattern here. Extend agent-eval's redaction core
  ([its docs/redaction.md](https://github.com/tangle-network/agent-eval/blob/main/docs/redaction.md))
  and depend on the new version; a second regex list drifts from the first.
- Do not treat a `warn` validation finding as a failure, or an `UNKNOWN` share-safety verdict as safe.
  Both mean "the input could not fully answer this," not "answer negative."
- Do not call `readSpanSource` (or otherwise read original bytes) as a way to route around the
  redaction the rest of this package applies. It is withheld from `traces mcp` entirely, and no
  command grants it.
- Do not assume `@tangle-network/agent-eval`'s published version matches this package's declared range
  without checking; run `npm view @tangle-network/agent-eval version` before pinning a bridge
  (`agent-eval-rpc[dspy]`) to a version.

## Validation

Before merging, run the [local merge gate](docs/develop.md#local-merge-gate) against the pushed commit.
It owns the frozen install, source-text check, typecheck, build, public-boundary tests,
real-trace contract corpus and packed CLI check. Pull requests and pushes do not run CI.
The tag publication path retains its own qualification before publishing.

`pnpm bench:audit` (see [How quality is measured](docs/develop.md#how-quality-is-measured)): its $0 facts
arm is in `pnpm test`. The [U11 release rule](bench/audit/README.md#the-decision-rule-u11) uses no model; the paid model arms run only by hand.
