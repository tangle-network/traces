# Traces 4.0.15

`traces behavior` reads a Lab steer request at the round whose input delivered it. Its read latency runs to the earliest span the producer linked `steered_by` to the request, so a steered run no longer reads "read 0" while its root took the steer; a request no round delivered still reads unknown (#330).

Facts 14/19 at $0
Paired raw-files/traces run not required. Touched paths since v4.0.14: ["docs/behavior.md","docs/release-4.0.15.md","package.json","scripts/check-release-audit.mjs","src/behavior.ts","tests/behavior.test.ts","tests/fixtures/behavior-delivered-steer.otlp.jsonl","tests/release-audit.test.mjs"]
