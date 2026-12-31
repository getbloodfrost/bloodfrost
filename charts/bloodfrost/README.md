# Bloodfrost for Kubernetes

This Helm chart runs a single gateway with a ClusterIP service on 8081 and a persistent state directory. Recreate updates stop the old pod first, so upgrades briefly interrupt traffic. The default image follows the version in Chart.yaml. To use features from an unreleased checkout, set `image.repository` and `image.tag` to an image built from that checkout.

## Before installing

1. Validate your gateway configuration with `bloodfrost --validate-config gateway.json`. Use a reachable service address for your upstream. The container's loopback interface reaches only its pod.
2. Provide an existing Kubernetes Secret named `bloodfrost-config` in the release namespace. Include `gateway.json` and a nonempty `BLOODFROST_BOOTSTRAP_TOKEN`. Use the latter in the `X-Bootstrap-Token` header for the [first administrator](../../docs/console-v2-api.md). Supply the token without a trailing newline.
3. If you use `api_key_env`, PostgreSQL, or telemetry credentials, create a second Secret containing the configured environment variables. Pass its name as `credentialsSecret`. Keep credentials out of Helm values.
4. Provide a default storage class or set `persistence.storageClass`. The volume must be writable by UID and GID 65532. The chart requests 5 GiB by default. Size it for your log retention and back it up.

From the repository root, render and inspect the manifests before installing.

```sh
helm lint charts/bloodfrost --strict
helm template gateway charts/bloodfrost --set credentialsSecret=bloodfrost-credentials
helm upgrade --install gateway charts/bloodfrost --set credentialsSecret=bloodfrost-credentials
kubectl port-forward service/gateway-bloodfrost 8081:8081
```

Check `http://127.0.0.1:8081/health`. The service is internal. Limit network access to trusted clients and terminate HTTPS at a reverse proxy before exposing the UI. The gateway reads configuration at startup. Increment `configRevision` when you rotate Secrets. Use your existing Helm values on upgrades.

Helm keeps the generated persistent volume claim when uninstalling. To reuse it, set `persistence.existingClaim` to the claim name. This also supports operator-managed storage. Retain the single replica for local SQLite and process-local limits.

## Local check

With Helm, Python and PyYAML available, run `python3 scripts/test_helm.py --binary /tmp/bloodfrost` from the repository root. This checks rendered resources and runs the release executable with the chart's arguments mapped to temporary local paths. It does not create Kubernetes resources.
