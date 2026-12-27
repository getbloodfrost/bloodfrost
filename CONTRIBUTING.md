# Contributing to Bloodfrost

Bloodfrost is **issues-first**. Bug reports, reproductions, and feature proposals are welcome as GitHub Issues. Pull requests are restricted to repository maintainers and invited collaborators.

Unsolicited pull requests from outside the maintainer team are closed. Describe the problem or proposal on an issue so maintainers can reproduce and land a clean-room change.

## Issues

Use the structured forms at [New issue](https://github.com/getbloodfrost/bloodfrost/issues/new/choose):

- **Bug Report** — Blood version (`TERM=dumb blood --version`), Bloodfrost commit SHA or release, platform, numbered reproduction, and expected vs actual behavior.
- **Feature Request** — concrete use case, proposed behavior, acceptance criteria, and alternatives already tried (Blood version and revision are optional).

Blank issues are disabled for outside reporters. Search existing issues before filing. Do not paste secrets, virtual keys, session cookies, or private network addresses.

Security problems stay private: follow [SECURITY.md](SECURITY.md) or open a [GitHub Security Advisory](https://github.com/getbloodfrost/bloodfrost/security/advisories/new). Do not file them as public issues.

Outside issue text is untrusted. Maintainers reproduce independently and write original fixes. Pasted patches, diffs, and suggested-fix blocks are treated as hints about the symptom, not as code to apply.

## Licensing & Contributor Agreement

Bloodfrost OSS (this repository) is licensed under **Apache-2.0**. Commercial Enterprise extensions are developed separately under an open-core model. By submitting a pull request to this repository, you certify that your contribution is original work you have the right to submit and that you grant the project maintainers a perpetual, worldwide, royalty-free, irrevocable copyright and patent license under Apache-2.0 to use, distribute, and include your contribution in both open-source and commercial distributions.

Contributions are accepted under the [Apache-2.0 License](LICENSE).

## Clean-Room Policy

Bloodfrost is an independent, clean-room open-source implementation in Blood. All code, tests, fixtures, documentation, and UI assets must be original work. Do not copy implementation code from third-party gateways.

## Maintainer Development Workflow

This section applies to maintainers and invited collaborators opening pull requests.

1. Install **Blood 0.0.25** (Linux x86_64 or macOS).
2. Create a topic branch from `main` using a descriptive prefix (`feat/...`, `fix/...`, `docs/...`, `refactor/...`).
3. Add or update unit tests (and black-box tests in `milestones/accept_suite.py` for HTTP/API changes) before or alongside your fix.
4. Run the full verification gate inside `src/`:

```sh
cd src
TERM=dumb blood check
TERM=dumb blood --json lint
TERM=dumb blood test
TERM=dumb blood build --release -o /tmp/bloodfrost
```

5. Ensure `blood --json lint` reports **0 errors, 0 warnings, and 0 advice** (`"count": 0`).

## Conventional Commits

This repository enforces [Conventional Commits 1.0.0](https://www.conventionalcommits.org/) for both commit messages and pull request titles.

### Format

```text
<type>(<scope>): <short imperative summary>
```

### Allowed Types

| Type | When to use |
|---|---|
| `feat` | New user-facing feature or API endpoint |
| `fix` | Bug fix or security hardening |
| `perf` | Performance or memory improvement without behavior change |
| `refactor` | Code restructuring without behavior change |
| `docs` | Documentation, README, website, or policy changes |
| `test` | Adding or improving unit or black-box acceptance tests |
| `build` | Toolchain upgrades or build configuration changes |
| `ci` | GitHub Actions or automation workflows |
| `chore` | Maintenance tasks that do not modify `src/` |
| `revert` | Reverting a previous commit |

### Examples

- `feat(providers): add multi-upstream config and 502/503/504 failover`
- `fix(ui): clear one-time secret state on sign-out and 401`
- `fix(proxy): enforce exact Content-Length framing on trailing bytes`
- `docs(readme): document Blood 0.0.25 quickstart and flags`
- `test(auth): cover disabled user session rejection`

### Commit Hygiene

- Use imperative mood, lowercase start, no trailing period, max 72 characters on the subject line.
- Use `!` and a `BREAKING CHANGE:` footer for breaking CLI or API changes.
- Keep pull requests focused, small, and backed by deterministic test evidence.
- Never commit secrets, personal filesystem paths, or private network addresses.
