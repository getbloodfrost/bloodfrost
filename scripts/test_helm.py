"""Render with Helm, then run the packaged server arguments against disposable storage."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

import yaml

from integration_test import start_gateway, http_json

CHART = Path(__file__).resolve().parents[1] / "charts" / "bloodfrost"


def render(helm, *values):
    output = subprocess.check_output([helm, "template", "smoke", CHART, *values])
    return {item["kind"]: item for item in yaml.safe_load_all(output) if item}


def verify(helm, binary):
    subprocess.run([helm, "lint", CHART, "--strict"], check=True)
    resources = render(helm)
    assert set(resources) == {"Deployment", "Service", "PersistentVolumeClaim"}
    deployment = resources["Deployment"]["spec"]
    assert deployment["replicas"] == 1 and deployment["strategy"]["type"] == "Recreate"
    template = deployment["template"]
    service = resources["Service"]["spec"]
    assert service["type"] == "ClusterIP"
    assert service["selector"] == deployment["selector"]["matchLabels"]
    assert template["metadata"]["labels"] == service["selector"]
    pod = template["spec"]
    container, = pod["containers"]
    assert container["securityContext"]["readOnlyRootFilesystem"]
    assert pod["securityContext"]["runAsNonRoot"] and not pod["automountServiceAccountToken"]
    assert container["readinessProbe"]["httpGet"]["path"] == "/health"
    assert container["env"][0]["valueFrom"]["secretKeyRef"]["key"] == "BLOODFROST_BOOTSTRAP_TOKEN"
    assert container["ports"][0]["containerPort"] == 8081
    assert {v["mountPath"] for v in container["volumeMounts"]} == {"/config", "/data"}
    assert resources["PersistentVolumeClaim"]["metadata"]["annotations"]["helm.sh/resource-policy"] == "keep"
    reused = render(helm, "--set", "persistence.existingClaim=already-saved",
                    "--set", "credentialsSecret=credentials", "--set", "persistence.size=5Gi")
    assert "PersistentVolumeClaim" not in reused
    state = reused["Deployment"]["spec"]["template"]["spec"]
    assert {"secretRef": {"name": "credentials"}} in state["containers"][0]["envFrom"]
    assert any(v.get("persistentVolumeClaim", {}).get("claimName") == "already-saved" for v in state["volumes"])

    with tempfile.TemporaryDirectory() as td:
        cfg = Path(td) / "gateway.json"
        cfg.write_text(json.dumps({"upstreams": [{"name": "local", "addr": "127.0.0.1:1"}],
                                   "routes": [{"model": "chat", "targets": [{"upstream": "local", "model": "chat"}]}]}))
        remap = {"/data": td, "/config/gateway.json": str(cfg), "0.0.0.0:8081": "127.0.0.1:0"}
        args = [remap.get(arg, arg) for arg in container["args"]]
        env = {"BLOODFROST_BOOTSTRAP_TOKEN": "fixture-only"}
        creds = {"email": "operator@example.test", "password": "test-gateway-password"}
        with start_gateway(binary, args, env) as (port, _):
            assert http_json(port, "GET", "/health")[0] == 200
            assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 403
            assert http_json(port, "POST", "/api/auth/bootstrap", creds, {"X-Bootstrap-Token": "fixture-only"})[0] == 201
        with start_gateway(binary, args, env) as (port, _):
            assert http_json(port, "POST", "/api/auth/login", creds)[0] == 200
    print("PASS Helm resources, existing claim, server startup, bootstrap and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--helm", default="helm")
    parser.add_argument("--binary", required=True, type=Path)
    options = parser.parse_args()
    verify(options.helm, options.binary.resolve())
