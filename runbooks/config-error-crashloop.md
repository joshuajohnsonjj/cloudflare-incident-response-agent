# Config error and crash loop

tags: config, crashloop, crashloopbackoff, env, secret, startup, deploy, missing-variable

## When to use
A service fails to start after a deploy or secret rotation: pods in CrashLoopBackOff, logs saying "missing required environment variable", "invalid configuration", or "permission denied" reading a secret. Often affects one service right after a rollout.

## Steps
1. Check pod state and the last exit reason: `kubectl get pods -l app=<service>` and `kubectl describe pod <pod>`.
2. Read the startup logs from the crashed container: `kubectl logs <pod> --previous | tail -50`. The first error is usually the cause.
3. Compare config between the working and the new release: environment variables, ConfigMap, and mounted secrets (`kubectl get deploy <service> -o yaml`).
4. Check whether a secret was rotated, deleted, or renamed, and whether the service account still has access.
5. Mitigate: restore the previous config or secret, or roll back the release with `kubectl rollout undo deploy/<service>`.
6. Fix forward: set the missing variable, then add a startup config validation step to the pipeline so this fails before rollout.
7. Verify pods are Ready, restarts have stopped, and dependent services recover.

## Escalation
Escalate to the platform team if secrets management is failing, or to the owning team if the config change cannot be reverted safely.
