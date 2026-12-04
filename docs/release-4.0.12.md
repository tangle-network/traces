# Traces 4.0.12

A run scan tells a Discovery live stream by its path, plain or packed, so it never opens a stream Discovery is packing mid-read (#320). Releases whose traces-arm outputs on the bench corpus are byte-identical to the previous release's no longer need a paired model run (#321).

Facts 14/19 at $0
Paired raw-files/traces run not required: every traces-arm output on the bench corpus is identical. Affected paths since v4.0.11: ["src/otlp-input.ts"]; outputs v4.0.11 sha256:591dc0199a460112bc413db411ba1c48a5afbe2c232b63577bb4518d6a41e188, HEAD sha256:591dc0199a460112bc413db411ba1c48a5afbe2c232b63577bb4518d6a41e188
