<!--
Bloodfrost is issues-first. Pull requests are restricted to repository
maintainers and invited collaborators. Open a structured issue instead:
https://github.com/getbloodfrost/bloodfrost/issues/new/choose
-->

## Summary

<!-- Briefly describe what changed and why. Link the issue this pull request resolves. -->

Closes #

## Type of Change

- [ ] `feat`: New feature
- [ ] `fix`: Bug fix or security hardening
- [ ] `refactor`: Internal restructuring
- [ ] `docs`: Documentation or website update
- [ ] `test`: Tests or acceptance checks
- [ ] `chore` / `ci` / `build`: Tooling or maintenance

## Verification

Run inside `src/` on Blood 0.0.25 and paste or confirm results:

- [ ] `TERM=dumb blood check` passes
- [ ] `TERM=dumb blood --json lint` reports `count: 0` (`errors: 0`, `warnings: 0`, `advice: 0`)
- [ ] `TERM=dumb blood test` passes
- [ ] `TERM=dumb blood build --release -o /tmp/bloodfrost` succeeds
- [ ] No external CDN URLs or `innerHTML` introduced in `src/admin_ui.blood`
- [ ] No secrets, personal paths, or private network addresses committed

## Checklist

- [ ] PR title follows [Conventional Commits](https://www.conventionalcommits.org/)
- [ ] All code and tests are original clean-room Apache-2.0 work
- [ ] I am a repository maintainer or invited collaborator
