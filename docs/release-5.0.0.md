# Traces 5.0.0

**Breaking for SDK users:** the public type of `SessionFacts.agent` changed. `agent.value.source` can now also be `'transcript'`, so code that handles every source by name needs one more case. `agent.value` can also be filled where it was `null` before. The public type `BehaviorCategory` has a new value, `'unknown'`, with the same effect. The commands and their flags are unchanged.

`traces facts` says who acted in a Claude Code session from the transcript itself when no identity record exists, and `agent.value.turns` says it turn by turn: model, effort, instruction digest and the skills opened (#339).

Traces opens a Claude Code session whose Workflow subagents do not all link to a call. A Workflow agent's transcript can open with the user's relayed request, stamped before the call that started the agent; that row no longer counts as the agent's start. A subagent that still cannot be linked is a row of its own that names the session it was read with and the reason, instead of failing the whole session (#336).

`traces facts` that finds no session says why on stderr (#337). A Discovery run's line leads with its settle record, and Runtime's own result kind is labelled as Runtime's (#334). `traces behavior` counts repeated Runtime tool input and result pairs apart from model calls (#332).

Time after a tool call with no recorded end counts as unknown (#344). `traces behavior` lists it as `unknown`, no longer as idle time or a stall. In `traces facts` the stall list and the active minutes are marked partial, and the total of wasted minutes is empty with the reason. Totals can be lower or empty for sessions that 4.0.15 gave a number.

It accepts agent-eval 4 and agent-runtime 17 beside the earlier majors (#338).

A run that Runtime kept on a retained Sandbox now shows its OpenCode workers: their prompts, model calls and tools, read from the capture the box itself recorded. The run's journal must confirm the same node, attempt, profile and run; a capture it cannot confirm is left out with the reason (#347).

A run id finds the same run as its path, also when the run directory has no journal (#348). `facts` and `behavior` then still print the run's own records: who stopped it, its checks and its cost (#353). With `--no-content` the recorded reasons and messages are withheld (#354). An empty directory under a run root no longer ends the search; the next root, resolver or remote is asked (#353).

`intelligence:<trace-id>` names one trace that Tangle Intelligence holds, in `facts`, `analyze`, `behavior`, `ask`, `convert` and `diff`. It uses the settings of `traces upload`. `watch` refuses it (#349, #352). `traces --help` lists it among the references (#349). It was tested against a local server with the service's response format.

`traces ask` sends each model key to its own endpoint. With `OPENAI_BASE_URL` set, a Tangle key no longer replaces the OpenAI key (#350).

Facts 14/19 at $0

Outputs that changed since 4.0.15:

- #336: `traces analyze <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`, `traces analyze <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-00-00-019ceb92-ea80-738b-bd56-5254eb4ed397.jsonl --format json`, `traces analyze <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-02-15-019ceb94-f96e-7c48-b11f-c8b9ca6bee7d.jsonl --format json`, `traces facts <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`, `traces facts <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-00-00-019ceb92-ea80-738b-bd56-5254eb4ed397.jsonl --format json`, `traces facts <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-02-15-019ceb94-f96e-7c48-b11f-c8b9ca6bee7d.jsonl --format json`
- #337: `traces facts <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-02-15-019ceb94-f96e-7c48-b11f-c8b9ca6bee7d.jsonl --format jsonl`
- #339: `traces analyze <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`, `traces facts <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`
