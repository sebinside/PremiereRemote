# AGENTS.md

PremiereRemote exposes Premiere Pro UXP functions via HTTP, WebSocket and MCP. `client/` is the UXP plugin, `server/` the bridge, `shared/` the config (ports).

## Writing actions (`client/src/actions/**`)

- `scripts/generate-api.js` turns every **exported function with a JSDoc description** into an endpoint. Params must be `string | number | boolean` (string literal unions become enums), returns must be JSON. Building blocks that take or return UXP objects are exported **without** JSDoc description (see the top of each `common/*.ts`).
- Follow the conventions in `client/src/actions/common/utils.ts`: clips addressed by `(trackType, trackIndex, clipIndex)` or the whole selection (never just the first selected clip), times in seconds, project items by bin path.
- All modifications go through `runTransaction` (one `[PR]`-prefixed undo step).
- New actions (e.g. custom ones in `samples/` or your own folders) should reuse the building blocks and actions in `common/` (e.g. `resolveClips`, `findProjectItemByPath`, `splitClips`) instead of re-implementing them. Extend `common/` if a generally useful building block is missing.

## Testing against the running Premiere

Setup (one-time host steps are done by the user; ask them if something is missing):

1. **Build target:** Premiere's UXP tooling on Windows can't watch files inside WSL or the dev container, so builds are copied to a Windows-visible folder. Set `PREMIERE_REMOTE_SYNC_DIR` in the repo root `.env` (see `.env.example`). In the dev container, `.devcontainer/link-sync-dir.sh` links it before startup and it is mounted at `/uxp-sync`; changing it requires a container rebuild/restart (`client/scripts/sync-build.js` warns otherwise).
2. **Dev servers:** `pnpm dev` in `client/` (generates the API, bundles, syncs to the target on every change) and in `server/` (restarts when `server/openapi.json` changes).
3. **UXP Developer Tool:** add the plugin via the `manifest.json` in the sync folder, then **Load** and **Watch** so it reloads after each sync. Premiere needs an open project with an active sequence.
4. **Check:** `curl http://localhost:42401/common/app/getHostInfo`. "Premiere Pro is not connected" means the plugin isn't loaded or connected; "Unknown operation" means the server hasn't picked up the new `openapi.json` yet.

Usage:

- Call `http://localhost:42401/<namespace>/<function>?<params>`, e.g. `/common/clips/getClips?trackType=video`.
- Check `common/app/getHostInfo` first: APIs differ between Premiere versions (e.g. razor actions only exist from 27.1).
- Never experiment on the user's sequence. Sandbox: `cloneActiveSequence?name=__EXPERIMENT_x&activate=true`, test (scoped to one track), compare against `getClips` snapshots, then `setActiveSequence?nameOrGuid=<original guid>` and `deleteSequence?nameOrGuid=<clone guid>`. Prefix project-level test items with `__EXPERIMENT_` and remove them with `removeProjectItem`. Don't call `saveProject`.

## UXP findings (Premiere 27.0)

- Actions are computed against the state at their **creation**: several actions on the same clip in one transaction add up like deltas (two `createSetEndAction(E)` extend twice). Validation also uses that state: a move that is only valid after a preceding trim fails with "Invalid parameter".
- `TrackItem.createSetInPointAction` trims the head (start moves along). Only `createMoveAction` changes the start/in relation.
- `createCloneTrackItemAction` returns no handle; find the clone by its start time after the transaction.
- Passing `undefined` explicitly to optional UXP parameters can fail ("Illegal Parameter type"); omit the argument.
- No API for linking clips, track lock or track targeting. Display names are localized, prefer match names.

## Inspiration

- Adobe samples: https://github.com/AdobeDocs/uxp-premiere-pro-samples/tree/main/sample-panels/premiere-api/src
- Typings: `client/node_modules/@adobe/premierepro/src/premierepro.d.ts` (newer/beta versions on npm show upcoming APIs).
- Legacy CEP functions: https://github.com/sebinside/PremiereRemote/tree/legacy/host/src
