# Traces 4.0.13

A Runtime cancellation reads as who stopped the run, "Runtime stopped HH:MM at <source>'s request", never as the run's outcome: a Discovery run stopped on its passing check no longer reads "no-winner/cancelled" beside a solved settle record (#324).

Facts 14/19 at $0
Paired raw-files/traces run not required: every traces-arm output on the bench corpus is identical. Affected paths since v4.0.12: ["src/run-record.ts"]; outputs v4.0.12 sha256:e486906dc8f5e8e91c2bbd1080d0abee2f83b180001b292b7bd7b9ce30585b98, HEAD sha256:e486906dc8f5e8e91c2bbd1080d0abee2f83b180001b292b7bd7b9ce30585b98
