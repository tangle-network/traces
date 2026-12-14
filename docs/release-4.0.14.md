# Traces 4.0.14

A Discovery run's record reads the lifecycle's `submit` rows as release candidates with their pusher, not as the root's submissions: the Lab's 30-minute clock tags candidates on its own, and the readout had counted those tags as submissions and re-entries the run never made. It now prints the root's turns from Runtime's result (attempts, reprompts, continuations, what closed it) and the submissions the Lab declined, and reads a candidate's unsolved check as "not solved"; the settle check's verdict still reads "failed" (#326).

Facts 14/19 at $0
Paired raw-files/traces run not required: every traces-arm output on the bench corpus is identical.
