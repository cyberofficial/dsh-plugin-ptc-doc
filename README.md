# dsh-plugin-ptc-doc

Adds one new session mode to the mode dropdown: **PTC mode + dsh-doc** (preset id `ptc-doc`). It sits directly after PTC mode in the list.

The mode is the PTC mode plugin list copied 1:1, with one addition: the bundled `dsh-doc` skill is enabled, so an agent in this mode can load `/dsh-doc` and answer DeepSeek Harness questions from the documentation and sources of the installed version. Plain PTC mode cannot do that.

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

The only functional difference is the skill root described below. The plugin list was copied from `packages/bundle/web-app/presets/ptc.patch.yml` in the dsh checkout and mechanically diffed against it; the only deltas are the preset identity fields (`id`, `name`, `description`, `order`) and the `customSkillDirs` config on the `skill-filesystem` row.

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
2. The bundle applies live. **Start a new session** and pick **PTC mode + dsh-doc** in the mode dropdown. Existing sessions keep the mode they started with.
3. Check that typing `/dsh-doc` in the composer offers the skill.

To remove: uninstall the bundle from **Plugins**. The mode row disappears on the next composition; sessions already running in it keep their composed revision.

## If you would rather replace PTC mode itself

This bundle adds a new mode and leaves the shipped PTC mode untouched. To override the shipped one instead, change the patch's Loader row id from `preset-ptc-doc` to `preset-ptc` and the preset `config.id` from `ptc-doc` to `ptc`, keep the full plugin list (an override replaces the complete config), and drop the custom `name`/`description` so the shipped localized labels return. Installing the bundle then rewrites PTC mode in place. Uninstalling the bundle restores the shipped definition.

## Files and conventions

| File | Purpose |
|---|---|
| `package.json` | Config-only bundle: declares `dsh.bundle.patch`, exports `./icon` and `./locale/*.json`. No code, no build, no dependencies. |
| `cordis.patch.yml` | One `insert` with the `preset-ptc-doc` declaration (the copied PTC plugin list plus `customSkillDirs`). |
| `icon.svg` | Icon for the Plugins page: a flat `#4D6BFE` document page carrying the white PTC prompt `>_`. The mode's one added capability rendered onto the mode it extends. 36 by 36 viewBox, no tile, no text elements, 542 bytes. The preset row itself shows its package's generic artwork; this icon belongs to the bundle row. |
| `locale/en.json` | `meta.title` and `meta.description` for the Plugins page. |
| `README.md` | This document. |

Folder naming follows the DeepSeek Harness local plugin convention: the folder `dsh-plugin-ptc-doc` matches the package name, like the other `dsh-plugin-*` bundles it was developed beside.

## Verification status

- Preset row activation, dropdown entry (name, description, position after PTC mode): verified live on this machine during a test install that was then uninstalled at the user's request.
- The `customSkillDirs` expression: dry-tested against this machine's Host launch layout; it resolves to `packages/preset/agent-preset/skills` in the checkout, and to an empty list when nothing resolves.
- Icon rendering: verified legible at 36 px in dark and light. Its appearance inside the Plugins panel is unverified until you install.
- `/dsh-doc` in the composer in a session that uses the mode: verify after install, step 3 above.
