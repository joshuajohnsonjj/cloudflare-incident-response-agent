# Memory leak and OOM kills

tags: memory, oom, oomkilled, leak, heap, search, restarts

## When to use
A service restarts repeatedly with "OOMKilled" or exit code 137, memory climbs steadily between restarts, or garbage collection time grows. Often seen on search after an index rebuild or an unbounded cache.

## Steps
1. Confirm the pattern: `kubectl get pods -l app=<service>` for restart counts, and `kubectl describe pod <pod> | grep -A3 "Last State"` for the OOMKilled reason.
2. Chart memory per pod over several hours. A sawtooth that rises until each restart means a leak. A step up after a deploy means a regression.
3. Check what changed: recent deploys, a new cache, an index rebuild, or traffic with many unique queries.
4. Capture evidence before restarting if possible: a heap profile or `jcmd <pid> GC.heap_info`, and the largest in-memory structures.
5. Mitigate: raise the memory limit temporarily, cap unbounded caches (LRU size and TTL), or roll back the offending release.
6. Spread the risk: stagger restarts so replicas do not all die together, and keep enough replicas to serve traffic.
7. Verify memory is flat over at least one full former restart interval and restarts have stopped.

## Escalation
Escalate to the owning team if restarts affect availability or if no leak source is found after the heap analysis.
