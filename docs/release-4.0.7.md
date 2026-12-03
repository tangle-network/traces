# Traces 4.0.7

`traces behavior` reports operator and keeper requests from supervisor OTLP spans. When a resumed session exports a request again, the mail summary counts the request once and preserves the physical span count in `steer_spans`. Requests retain their sender and target when a native capture is available. A request alone leaves its read latency unknown.

Behavior policy version 2 records elapsed foreground sleeps as waiting, including shell calls that sleep and then check a worker's progress. Each waiting window identifies the underlying tool span. Background sleeps and time after the tool returned add no waiting time.
