# Traces 4.0.9

A Discovery run read by its id reads an execution's live stream kept as one zstd frame (`evidence/live-stream/<agent>/<execution>.jsonl.zst`) as it reads the plain `<execution>.jsonl`. Discovery keeps a finished stream compressed; when a stream exists in both forms, the plain file is read. `facts` and `behavior` report a run whose finished streams are compressed exactly as they reported it with plain streams.
