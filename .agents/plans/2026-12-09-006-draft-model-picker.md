# Group draft models by harness

## Goal

Deliver the [Milestone 4 Settings menu rule](../../docs/dev/web-ui/milestones/4-composer.md#settings-menu): a draft's Model picker groups the offered models by harness. Selecting a model selects its harness too; an existing session's picker remains confined to its harness.

## Related code

- `cmd/ox/web/src/settings.ts`, `SettingsControl.tsx`: shared settings projection and picker; currently they identify models by ID alone and project only the current harness.
- `NewSessionDetail.tsx`, `drafts.ts`, `store.ts`: the draft form already carries harness, model and effort together. Its settings are local, persisted with the prompt, and passed to `session/create`; command completion already receives the form's harness.
- `Menu.tsx`, `Menu.module.css`: shared flat menu; keyboard movement queries enabled buttons across the menu. The protocol catalog supplies harness IDs and models, not harness display names. The `web-modules` tag's `newSession.ts` confirms the current draft effort selection rule.

## Decisions

- Model IDs are only unique within a harness (a catalog can offer the same Haiku model in Claude Code and Pi). Identify a model choice by its harness and model, not a concatenated model ID or display name. Show group labels Claude Code, Pi and Ur for the corresponding catalog keys, using the key itself for any other entry. Sort groups by harness key and keep the catalog's model order within each group; omit empty groups. No extra Harness field or second picker.
- Retain the current effort if the chosen model offers it, otherwise use its first effort, or the empty string for no efforts. Recompute from the chosen harness even if the model ID stays the same. Keep permission mode, workspace, worktree and prompt unchanged. Draft selection is immediate and local; no configure RPC or pending spinner.

## Check your assumptions

None.

## Implementation plan

All paths below are relative to `cmd/ox/web`.

1. In `src/settings.ts`, make `Selection` a discriminated union: `{field: "model", value: string, harness: string}` or `{field: "effort" | "permission_mode", value: string}`. Project each field into ordered choice groups (one unlabelled group for flat fields), each choice carrying its typed selection, display name and checked state derived from the current configuration. Use a shared projection for `settingMenus` (session, one unlabelled model group) and `draftSettingMenus` (draft, labelled model groups across the catalog). Derive the displayed label from the checked choice or retain the existing raw value when unavailable. Enable fields by the total offered choice count and existing minimums. `canChoose` matches a currently offered, unchecked selection in an enabled field, including harness equality for models. Add a pure `chooseDraftSettings` operation that validates against the draft projection and returns the next `Defaults` with the effort rule above, or no change. Keep the pending session projection unchanged.
2. In `src/store.ts`, add `chooseDraftSetting(id, selection)` using the current draft, catalog and creation state, applying the pure operation to the current form in a single `editForm`-equivalent update. `src/NewSessionDetail.tsx` uses `draftSettingMenus` and this action instead of computing effort in the render callback. The same form flows to command completion, reload storage and create; no wire or storage changes. Existing `beginConfigure` validates through the session projection and continues to construct the patch from only `field` and `value`; a model selection for another harness is invalid for an existing session.
3. Extend the shared `src/Menu.tsx` with a `MenuGroup` entry (label and list of `MenuItem`s) alongside the existing flat items. Render labelled `role="group"` containers with visible noninteractive headings, using `src/Menu.module.css` and existing typography, color and spacing tokens. Keep keyboard focus and selection behavior across groups. Bound the menu's height by the current visual viewport before measuring/positioning it and allow vertical scrolling, so every offered model stays reachable on a short phone viewport. `src/SettingsControl.tsx` maps the projected choice groups to the shared menu, using model IDs as keys within their harness group and checked state as projected. Pass typed choices to the owner for validation. Keep the root and other session/effort/permission menus flat; leave the existing shrinkable trigger alone.

## Test plan

- Extend `src/settings.test.ts`'s existing projection case (adapt assertions to grouped choices and typed selections): flat session choices stay in their harness, a same-ID model in another harness is not a valid session selection, pending and unavailable values and effort enablement retain their existing behavior. Add a draft-specific case with multiple harnesses, an empty harness and a shared model ID: only the current pair is checked; the other pair can be selected; same-harness selection is a no-op when already current; effort is preserved, replaced with the offered first effort, or cleared as appropriate; invalid/disabled choices do not change settings. No existing unit test projects or changes draft settings.
- Update typed model selections in `src/calls.test.ts` while retaining the existing exact configure payload and refusal/pending assertions. Extend `src/store.test.ts`'s existing independent draft forms case to exercise `chooseDraftSetting`: only the selected draft changes, workspace/worktree and prompt stay intact, and a creating draft cannot be edited.
- Extend `tests/drafts.spec.ts`'s pending-create/image-only test: from the default draft, open Settings → Model, verify the catalog's three named groups and selected model, select an Ur model and verify its label/effort. The base scene offers GLM 5.3 Flash with High available. With `/` in the editor, verify built-ins but no skills for Ur; clear the text before the image-only send. Reopen the picker after reload and see the selected pair checked in its group. Assert the settings button is disabled during create, no `session/configure` was sent, and the refused and accepted create requests both carry the new harness/model/effort with the unchanged permission/workspace/worktree and exact image bytes. Capture the open grouped menu at desktop and phone widths. Extend `tests/controls.spec.ts`'s existing parked session Model test to assert it has no harness groups or other-harness choices.
- Compare `new-session` and `parity-new-session` in their supported platforms and both schemes; there is no reference for the open grouped picker. Inspect the new menu captures and exercise scrolling/selection on desktop, phone and Safari in the iOS Simulator. Keep captures, logs and any failure traces under checkout `.state/`.
