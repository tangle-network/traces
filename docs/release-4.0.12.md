# Traces 4.0.12

A run scan tells a Discovery live stream by its path, plain or packed, so it never opens a stream Discovery is packing mid-read (#320). Releases whose traces-arm outputs on the bench corpus are byte-identical to the previous release's no longer need a paired model run (#321).

Facts 14/19 at $0
Paired raw-files/traces run not required: every traces-arm output on the bench corpus is identical. Affected paths since v4.0.11: ["src/otlp-input.ts"]; outputs v4.0.11 sha256:e486906dc8f5e8e91c2bbd1080d0abee2f83b180001b292b7bd7b9ce30585b98, HEAD sha256:e486906dc8f5e8e91c2bbd1080d0abee2f83b180001b292b7bd7b9ce30585b98
