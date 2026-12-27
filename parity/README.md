# Blood Gateway compatibility inventory

The [pinned public OpenAPI bundle](https://github.com/maximhq/bifrost/blob/1c061d1482ac5392adba2014a88d07049c4e1938/docs/openapi/openapi.json) describes 768 method and path pairs. The inventory flags 80 deprecated operations. A manual selection of ten identity, governance and audit tags groups 87 of the remaining 688 operations for account review. Tags overlap. An unmarked edition gives no evidence about licensing or availability. This inventory measures advertised surface area only. It does not show implementation progress, browser flows, deployment settings or undocumented behavior.

Run from this directory using Python 3.9 or later.

```sh
python3 -m unittest test_inventory
python3 inventory.py --against bifrost.json --out /tmp/bifrost-check.json
```

To compare a different upstream revision, add `--revision FULL_COMMIT_SHA --sha256 BUNDLE_SHA256`. Use `--spec PATH` for offline input. The reader only follows references inside the same document. Changes include documentation and shared schema edits. Review each delta before revising acceptance criteria.

## Proposed first build

1. Start a fresh repair job from the exported gateway candidate. Preserve the existing eleven checks and add regressions for slow clients, response length and disconnect cleanup. Require a fresh passing review.
2. In parallel, create an isolated account fixture with two teams, an administrator, two members and a mock provider. Choose a login authority and define ownership of API keys before implementing production identity. Use the public [permissions](https://docs.getbifrost.ai/enterprise/rbac) and [provisioning](https://docs.getbifrost.ai/enterprise/user-provisioning) documentation for behavioral requirements. Keep implementation and fixtures original.
3. Build the first user journey across the admin UI and API. Sign in, create a team, add a member, restrict it to one model, issue a key, stream a request, revoke the key, then confirm subsequent requests are denied and the audit history attributes the change. Verify another team's member cannot read or change the first team's keys or usage. Recheck after a restart.
4. Only after these checks pass, expand to budget enforcement, rate limiting, routing, provider fallback, usage reports and account lifecycle. Preserve model names used by current clients through synthetic compatibility tests. Keep migration and production cutover separate.

## Proposed runner integration

A planner can turn groups of operations into small independent jobs. Each job needs a stated behavior, a limited set of writable paths, explicit dependencies and trusted external tests. The planner can propose checks. A separate verifier should confirm that a new check fails on a known bad fixture and passes on a known good one before it can count toward completion. Keep checks outside builder workspaces. Record the upstream revision, operation IDs and test results for each verified behavior. Track partial compatibility separately. A job that needs a product decision can pause while the queue runs independent fixtures and tests.

The inventory currently produces a report and a delta. It does not schedule jobs, read accounts or connect to a running Bifrost service.
