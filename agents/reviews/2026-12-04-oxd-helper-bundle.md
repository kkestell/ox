# Review: run oxd from its own helper app inside Ox.app

## Scope and coverage

Reviewed the uncommitted changes on `oxd-helper-bundle` against base
`8b6bbcf` (`git merge-base origin/main HEAD`), checked against
`agents/plans/2026-12-04-oxd-helper-bundle.md` and issue #315. The working tree
modifies `AGENTS.md`, `Makefile`, `apple/Sources/Ox/OxApp.swift`,
`apple/build.sh`, `cmd/oxd/menubar.go`, and `docs/architecture.md`, deletes
`cmd/oxd/dock_darwin.go` and `cmd/oxd/dock_other.go`, and adds
`apple/bundle_test.py` and `apple/oxd-Info.plist`.

The change was small enough to review in this session without concern
reviewers. Checked:

- Intent: the helper layout, bundle ID, `LSUIElement`, launch path, inside-out
  signing, and `install` guard match the plan's Decisions. No requirement
  changes, and `docs/functional-requirements.md` is untouched. **Starting oxd
  from Ox.app** and **oxd in the menu bar** hold.
- Construction: `LSUIElement` in `apple/oxd-Info.plist` is the one source of
  "no Dock icon"; nothing else sets the activation policy. `findBeside` still
  finds `ox-mcp` and `ur` beside `oxd`.
- Signing: `codesign --verify --deep --strict` on the built
  `apple/build/Ox.app` passes, and the helper is signed with identifier
  `com.kkestell.ox.oxd` and the development team identity.
- LaunchServices: a probe started the bundle test copy's helper `oxd` with
  `-menu-bar` and read `lsappinfo list`. The process registered as
  `com.kkestell.ox.bundletest.oxd` with type `UIElement`, so it is apart from
  Ox.app and out of the Dock.
- Documentation: `docs/architecture.md` "Starting oxd" and the `AGENTS.md`
  source map and Verification list carry the new facts. `README.md` stays
  correct.
- Checks: the implementing session reports `make test`, `make mac-test`, and
  `make mac-bundle-test` passed on the final tree, and that the bundle test
  failed on an old-layout build.

Gaps:

- The plan's hand check with the installed app (`make install`, ⌘Q, reopen)
  and the one-time Keychain prompt for the re-identified `oxd` were not
  observed. Installing would replace the `/Applications/Ox.app` that runs every
  session on this Mac. `make mac-bundle-test` and the probe above cover the
  same LaunchServices behavior on a copy.

## Summary

No findings.
