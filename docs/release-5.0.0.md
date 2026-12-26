# Traces 5.0.0

**Breaking for SDK users:** the public type of `SessionFacts.agent` changed. `agent.value.source` can now also be `'transcript'`, so code that handles every source by name needs one more case. `agent.value` can also be filled where it was `null` before. The commands and their flags are unchanged.

`traces facts` says who acted in a Claude Code session from the transcript itself when no identity record exists, and `agent.value.turns` says it turn by turn: model, effort, instruction digest and the skills opened (#339).

Traces opens a Claude Code session whose Workflow subagents do not all link to a call. A Workflow agent's transcript can open with the user's relayed request, stamped before the call that started the agent; that row no longer counts as the agent's start. A subagent that still cannot be linked is a row of its own that names the session it was read with and the reason, instead of failing the whole session (#336).

`traces facts` that finds no session says why on stderr (#337). A Discovery run's line leads with its settle record, and Runtime's own result kind is labelled as Runtime's (#334). `traces behavior` counts repeated Runtime tool input and result pairs apart from model calls (#332).

Facts 14/19 at $0

Outputs that changed since 4.0.15:

- #336: `traces analyze <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`, `traces analyze <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-00-00-019ceb92-ea80-738b-bd56-5254eb4ed397.jsonl --format json`, `traces analyze <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-02-15-019ceb94-f96e-7c48-b11f-c8b9ca6bee7d.jsonl --format json`, `traces facts <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`, `traces facts <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-00-00-019ceb92-ea80-738b-bd56-5254eb4ed397.jsonl --format json`, `traces facts <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-02-15-019ceb94-f96e-7c48-b11f-c8b9ca6bee7d.jsonl --format json`
- #337: `traces facts <work>/fixtures/codex/sessions/2026/03/14/rollout-2026-03-14T09-02-15-019ceb94-f96e-7c48-b11f-c8b9ca6bee7d.jsonl --format jsonl`
- #339: `traces analyze <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`, `traces facts <work>/fixtures/claude/projects/-work-ledger/b29f5855-f7e9-46f9-b186-26fa1b123521.jsonl --format json`
