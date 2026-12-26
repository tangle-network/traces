# Traces 4.0.16

Traces opens a Claude Code session whose Workflow subagents do not all link to a call. A Workflow agent's transcript can open with the user's relayed request, stamped before the call that started the agent; that row no longer counts as the agent's start. A subagent that still cannot be linked is a row of its own that names the session it was read with and the reason, instead of failing the whole session (#336).

`traces facts` that finds no session says why on stderr (#337). A Discovery run's line leads with its settle record, and Runtime's own result kind is labelled as Runtime's (#334). `traces behavior` counts repeated Runtime tool input and result pairs apart from model calls (#332).

Facts 14/19 at $0
