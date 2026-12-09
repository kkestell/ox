# 6. Settings

Settings, and a last look at the whole client.

**Scenes:** `parity-settings-openrouter`, `parity-settings-openrouter-empty`,
`parity-settings-key-error`, then `hero` and `first-session`, which show the
whole client.

## Rules

- Settings opens from the gear and holds OpenRouter.
- OpenRouter takes a key with the placeholder `sk-or-v1-…`, shows a saved key
  masked, and removes it.
- `oxd` keeps its pairing as it is, for later use.

## Decisions made during the build

- Settings places the API Key label above a full-width password input, with Done
  and Save (or Remove) in a separate footer. This replaces the cramped
  single-line reference arrangement and heading's Done button.
- Header icon buttons share the same bordered track in both layouts, including
  the phone’s New Session, Back and Files controls.
