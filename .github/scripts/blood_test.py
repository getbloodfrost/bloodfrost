"""Run one `blood test` suite from src/ and enforce the CI pass criteria.

Usage: blood_test.py LABEL [blood test flags...]
"""

import json
import subprocess
import sys

label, flags = sys.argv[1], sys.argv[2:]
print(f"=== blood test ({label}) ===", flush=True)
proc = subprocess.run(["blood", "--json", "test", *flags], stdout=subprocess.PIPE, text=True)
try:
    data = json.loads(proc.stdout)
except json.JSONDecodeError:
    print(proc.stdout, file=sys.stderr)
    sys.exit(f"ERROR: blood test ({label}) produced no JSON report (exit {proc.returncode})")

summary = {k: data.get(k) for k in ("ok", "executed", "skipped", "refused")}
print(f"{label}: {json.dumps(summary)}")
if not (
    proc.returncode == 0
    and data.get("ok") is True
    and data.get("skipped") == 0
    and data.get("refused") == 0
    and int(data.get("executed", 0)) >= 50
):
    for choice in data.get("choices", []):
        obs = choice.get("observation", {})
        if obs.get("stop") != "Complete":
            print(f"FAIL [{label}] {choice.get('name')}: {obs.get('detail')}", file=sys.stderr)
    sys.exit(f"ERROR: blood test ({label}) failed")
