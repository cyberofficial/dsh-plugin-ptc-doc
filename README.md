# dsh-plugin-ptc-doc

Adds one new session mode to the mode dropdown: **PTC mode + dsh-doc** (preset id `ptc-doc`). It sits directly after PTC mode in the list.

The mode is the PTC mode plugin list copied 1:1, with two additions: the bundled `dsh-doc` skill is enabled, and sessions in this mode automatically authorize every configured provider/model route for subagent selection. Plain PTC mode has neither.

## What is in PTC mode

Everything the shipped PTC mode has, unchanged:

- The PTC persona prefix (`You are a coding agent powered by the {{model}} model.`)
- Workspace instruction loading (`AGENTS.md` / `CLAUDE.md`, 64 KiB cap)
- Time context
- `pwsh` on Windows, `bash` elsewhere (the same platform gates)
- Filesystem tools (`read` / `write` / `edit`, `glob` / `grep`), jobs, schedule
- The filesystem skill provider and the `skill` tool
- Goals (slash command + tools), plan mode, compaction with tool-result pruning
- Delegation (`subagent`, `subagent_fork`; the workflow tool stays disabled, as shipped)
- `ask_user_question`, `todo_write`, web search/fetch, the PTC tool executor, `present`, Office tools
- `plugin_manager` and `plugin_market` tools disabled, as shipped

Beyond the preset copy, the bundle does two things the shipped PTC mode does not:

1. Points the preset's `skill-filesystem` row at the dsh installation's bundled skill root, which provides `dsh-doc`.
2. Mounts a small Host plugin that lets agents in `ptc-doc` sessions list and select other configured providers for subagents.

## Provider and model selection for subagents

DeepSeek Harness gates model-facing child route selection behind a per-session `subagent/model-selection-policy` event. The built-in `subagent-model-selection-settings` owner records that event only when the user enables **Model selection** under **Plugins > Subagent**, and that preference ships disabled. A session with no recorded policy can call `list_subagent_models` and select a `subagent` route only for its own parent provider/model, so a `ptc-doc` session could not route teammates to another configured provider.

The bundle's `plugin-ptc-doc` Host row fixes that for `ptc-doc` sessions:

- On Agent creation, it reads the running `ctx.llm` runtime's providers and their advertised models and records a `subagent/model-selection-policy` event listing all of those exact routes when the session has no policy yet.
- It leaves an existing policy alone. If the user enabled the built-in Subagent model selection setting, that allowlist wins for the session; the plugin does not widen it.
- It leaves other presets alone, and leaves child sessions alone because the built-in owner copies the parent's policy into each child.
- Providers switched off through `dsh-plugin-provider-disable` are skipped when its `$DSH_HOME/provider-disable.json` (default `~/.dsh/provider-disable.json`) is present, so disabled providers do not reappear in model discovery.
- A provider whose model listing fails is skipped while the remaining providers are still listed; if no routes are available at all, the plugin logs one warning and leaves the session restricted.
- A blank session that switches from another mode to `ptc-doc` before its first turn gets the same policy once the preset selection publishes.
- The policy event is recorded before the first model request, so `list_subagent_models` and `subagent` both see it. Existing `ptc-doc` sessions without a policy receive one the next time they are activated or resumed.

The watched preset ids come from the Host row's `presets` config and default to `['ptc-doc']`. If you override the shipped `preset-ptc` row in place instead of adding a mode (see below), change that list to `[ptc]`. An empty list disables the Host half.

If you prefer to restrict subagent routes instead of allowing every configured provider/model, enable **Plugins > Subagent > Model selection** and choose the exact routes. New `ptc-doc` sessions then keep that allowlist, and the plugin defers to it.

## How the skill is enabled

Preset modes are declarations carried by bundle patches. Standard and Creator modes point the `skill-filesystem` plugin's `customSkillDirs` at the skills directory that ships inside the `@deepseek-ai/dsh-agent-preset` package. That directory is what provides `dsh-doc`. PTC mode mounts `skill-filesystem` without that config, so it never sees the bundled skills.

This bundle adds the same `customSkillDirs` entry to the copied `skill-filesystem` row. On the current dsh version that directory contains exactly one skill (`dsh-doc`), so enabling the root enables exactly what was asked for. Note one provider limitation: skill discovery is one level deep (`<root>/<name>/SKILL.md`), so pointing at a narrower directory than the skills root cannot filter to a single skill. If a future dsh version ships more skills in that root, they appear in this mode too, exactly as they do in Standard and Creator modes.

### Path resolution

The shipped presets resolve that directory with a `!!js` expression anchored on `createRequire(baseUrl)`. That works inside the dsh installation tree, but a profile-installed bundle sits in the profile's `node_modules`, where the `@deepseek-ai` scope is not resolvable by plain Node resolution. So the expression in this patch tries three anchors in order:

1. The bundle patch's own `baseUrl`. Correct if the bundle ever ends up inside a dsh installation.
2. The running Host's entry file (`process.argv[1]`). Correct for the common cases: a source checkout (`node apps\cli\lib\bin.js web`) and an npm-global `dsh`.
3. `$DSH_INSTALL_DIR/package.json`, if that variable is set in the Host process environment.

If no anchor resolves, the expression yields an empty list. The preset still composes and behaves exactly like plain PTC mode instead of failing activation, and the Host logs nothing louder than a missing optional skill root.

## Install

1. In DSH, open **Plugins** and use **Add plugin**, then select the directory that contains this repository's checkout.
2. If the plugin was already installed before this version (the bundle used to have no Host module), restart `dsh web` so the new Host half loads. A fresh install can activate through the normal plugin flow, but a new session is still needed for the mode.
3. **Start a new session** and pick **PTC mode + dsh-doc** in the mode dropdown. Existing sessions keep the mode they started with.
4. Check that typing `/dsh-doc` in the composer offers the skill, and that an agent in the mode can call `list_subagent_models` to see every configured provider.

To remove: uninstall the bundle from **Plugins**. The mode row and the Host row disappear on the next composition; sessions already running in it keep their composed revision.

## If you would rather replace PTC mode itself

This bundle adds a new mode and leaves the shipped PTC mode untouched. To override the shipped one instead, change the patch's Loader row id from `preset-ptc-doc` to `preset-ptc` and the preset `config.id` from `ptc-doc` to `ptc`, keep the full plugin list (an override replaces the complete config), set the `plugin-ptc-doc` row's `config.presets` to `[ptc]`, and drop the custom `name`/`description` so the shipped localized labels return. Installing the bundle then rewrites PTC mode in place. Uninstalling the bundle restores the shipped definition.

## Files and conventions

| File | Purpose |
|---|---|
| `package.json` | Bundle manifest: declares `dsh.bundle.patch`, exports `.` (Host module), `./icon`, and `./locale/*.json`. No dependencies, no build step. |
| `cordis.patch.yml` | One `insert` with the `plugin-ptc-doc` Host row and the `preset-ptc-doc` declaration (the copied PTC plugin list plus `customSkillDirs`). |
| `lib/index.js` | Host half: on Agent creation, records the all-routes `subagent/model-selection-policy` event for watched presets when no policy or enabled built-in allowlist exists. |
| `test/host.test.mjs` | Unit tests for route collection, disabled-provider filtering, settings precedence, scoped preset handling, and blank-session preset switches. |
| `icon.svg` | Icon for the Plugins page: a flat `#4D6BFE` document page carrying the white PTC prompt `>_`. The mode's added capability rendered onto the mode it extends. 36 by 36 viewBox, no tile, no text elements, 542 bytes. The preset row itself shows its package's generic artwork; this icon belongs to the bundle row. |
| `locale/en.json` | `meta.title` and `meta.description` for the Plugins page. |
| `README.md` | This document. |

Folder naming follows the DeepSeek Harness local plugin convention: the folder `dsh-plugin-ptc-doc` matches the package name, like the other `dsh-plugin-*` bundles it was developed beside.

## Verification status

- Preset row activation, dropdown entry (name, description, position after PTC mode): verified live on this machine during an earlier test install.
- `customSkillDirs` expression: dry-tested against this machine's Host launch layout; resolves to `packages/preset/agent-preset/skills` in the checkout, and to an empty list when nothing resolves.
- Host provider selection: `node --test test/*.test.mjs` passes 11 unit tests. An integration check against the built DSH 0.2.2-rc.3 `tool-subagent` stack with the built-in Subagent model selection setting disabled confirmed that a `ptc-doc` agent records the all-routes policy, `list_subagent_models` lists every registered provider and its models, selecting `beta` succeeds, and an agent in another preset stays restricted. That integration fixture was a temporary test and is not part of this package.
- Live verification in the running Web profile after installing this version (restart plus a new `ptc-doc` session) has not been performed in this change; the browser UI and existing-session resume path remain unverified live.
- Icon rendering: verified legible at 36 px in dark and light. Its appearance inside the Plugins panel is unverified until you install.
