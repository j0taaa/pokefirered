# ts-game (TypeScript Browser Port)

This folder contains the complete TypeScript browser port of Pokémon FireRed, maintaining strict 1:1 behavioral parity with the decompilation.

## Parity Contract

This port maintains **strict 1:1 behavioral parity** with the Pokemon FireRed decompilation.

**Baseline Commit**: `586f38ad14860d70c20fa58fc30a410818f2833f`

### Core Principles

1. **Preserve Everything**: Bugs, quirks, RNG order, timing, and observable behavior are intentionally preserved
2. **Hardware-Only Adaptations**: Browser technologies replace GBA hardware only at clear boundaries (Canvas/WebGL for PPU, Web Audio for APU, browser storage for save RAM, etc.)
3. **No Enhancements**: Non-parity improvements, QoL changes, and balance tweaks are excluded
4. **Test-Driven Parity**: All work follows TDD - tests first, implementation to pass

### Verification

The parity contract is enforced via automated tests:

```bash
# Core parity contract
npm run test -- --run test/parityContract.test.ts

# Full convergence coverage
npm run test -- --run test/convergence-coverage.test.ts

# All parity and inventory tests
npm run test -- --run test/*conversion*.test.* test/*coverage*.test.* test/*inventory*.test.*
```

Browser route verification (Playwright):

```bash
npx playwright test e2e/mainRoute.spec.ts e2e/postgameLinkRoute.spec.ts --reporter=line
```

See [roadmap/ROADMAP.md](roadmap/ROADMAP.md) for complete contract details.

## Text API (Node REST)

The accessible text API exposes the real game runtime through semantic options only. It is localhost-only in this phase and does not include auth.

### Quick start

```bash
npm run api:build
npm run api:start -- --port 3000
```

Use `--port 0` for an ephemeral port; the server prints the bound URL on startup.

### Endpoints

- `POST /sessions` — create a session
- `GET /sessions` — list active sessions for monitor UIs
- `GET /sessions/:id/state` — read the current snapshot
- `GET /sessions/:id/state?debug=true` — include debug metadata
- `POST /sessions/:id/actions` — apply a semantic option
- `POST /sessions/:id/link` — join a semantic link room for cable/wireless/e-Reader pairing
- `GET /sessions/:id/link/:linkSessionId` — poll link status
- `POST /sessions/:id/link/:linkSessionId/ready` — set local ready state
- `POST /sessions/:id/link/:linkSessionId/cancel` — cancel a link search
- `POST /sessions/:id/link/:linkSessionId/mystery-gift` — send or receive a Mystery Gift payload
- `POST /sessions/:id/link/:linkSessionId/e-reader` — send, receive, or cancel an e-Reader payload transfer
- `POST /sessions/:id/link/:linkSessionId/trade` — perform an established semantic link trade between two sessions
- `POST /sessions/:id/link/:linkSessionId/battle-result` — record an established semantic link battle outcome
- `POST /sessions/:id/link/:linkSessionId/union-room` — record an established semantic Union Room interaction
- `POST /sessions/:id/casino/slots/play` — play a semantic Celadon Game Corner slot-machine round
- `GET /sessions/:id/casino/prizes` — list Celadon Game Corner prizes
- `POST /sessions/:id/casino/prizes/redeem` — redeem item, TM, or Pokémon prizes for coins
- `GET /sessions/:id/teachy-tv` — list Teachy TV lessons
- `GET /sessions/:id/teachy-tv/:lessonId` — play a Teachy TV lesson as text
- `POST /sessions/:id/minigames/pokemon-jump/play` — play a semantic Pokémon Jump result and award eligible berry prizes
- `POST /sessions/:id/minigames/dodrio-berry-picking/play` — play a semantic Dodrio Berry Picking result
- `POST /sessions/:id/minigames/berry-crush/play` — play a semantic Berry Crush result, consume an optional pouch berry, and award Berry Powder
- `GET /sessions/:id/save` — export a save blob
- `POST /sessions/:id/load` — import a save blob
- `DELETE /sessions/:id` — remove a session
- `GET /health` — health check

### Curl examples

```bash
curl -X POST http://127.0.0.1:3000/sessions
curl http://127.0.0.1:3000/sessions
curl http://127.0.0.1:3000/sessions/<id>/state?debug=true
curl -X POST http://127.0.0.1:3000/sessions/<id>/actions \
  -H 'Content-Type: application/json' \
  --data '{"version":1,"actionId":"walk-north"}'
curl http://127.0.0.1:3000/sessions/<id>/save
curl -X DELETE http://127.0.0.1:3000/sessions/<id>
```

### Contract notes

- Public options are semantic only; no raw button names, keys, or input sequences appear in responses.
- Action requests must include the observed `version`; stale actions return `409`.
- `debug` is omitted by default and only appears when `?debug=true` is requested.
- Save blobs are portable JSON payloads with `schemaVersion`, `exportedAt`, optional `sessionId`/`checksum`, and `data`.
- Browser clients can call the API from the Vite dev server; the API responds to JSON CORS preflights for the documented endpoints.

### Browser text API client

Start the REST API and Vite UI in separate terminals:

```bash
npm run api:build
npm run api:start -- --port 3000
npm run dev
```

Open `http://127.0.0.1:5173/api.html`. The client discovers active API sessions with `GET /sessions`, stores known session IDs in `localStorage`, lets you create and switch between multiple sessions, applies only action IDs returned by the current snapshot, and shows the current summary/details, options, badges, party, location, mode, version, and Hall of Fame state. Live refresh is on by default, so a browser monitor follows progress made by an AI or script using the REST API directly.

### Verification commands

```bash
npm run test -- --run test/textApi*.test.ts test/api*.test.ts
npm run test -- --run
npm run build
npm run api:build
```

### Current text API audit status

The text API is proven through the full main-story Hall of Fame route and all required normal-game coverage categories listed in `src/api/coverageMatrix.ts`.

- `link/multiplayer` is covered by text API session pairing, readiness, status, cancel, Mystery Gift, e-Reader, semantic trades, link battle result records, and Union Room interaction records.
- `scripted services` are covered by semantic dialogue/menu/party primitives plus trace markers for daycare, in-game trades, move tutor/relearner, fossil lab, and Game Corner prize flows.
- `postgame facilities` are covered by map/warp registration plus trace markers for Trainer Tower, Sevii postgame events, Mystery Gift delivery paths, and legendary/event island flows.
- `minigames/casino` is covered by semantic slot-machine play, Game Corner prize redemption, Teachy TV playback, Pokémon Jump and Dodrio Berry Picking prize awards, and Berry Crush Berry Powder awards.

See `.sisyphus/evidence/text-api-normal-game-coverage-audit.md` for the current evidence-backed audit.

## Implementation overview

The TypeScript port implements complete FireRed gameplay with 1:1 parity:

- **Runtime core**: Vite + TypeScript app shell, fixed-step game loop, browser input adapter (WASD/Arrows + Shift run + Z/Enter interact)
- **World systems**: Map loading (`MapSource`) with 425 decomp-exported maps, player movement/facing/animation, NPC entities with patrols and collision probes, object-event interaction scripts, camera-follow viewport, trigger zones, warp system
- **Rendering**: Canvas renderer with visible-tile culling, decomp-backed metatile textures, object-event sprites, HUD for game state
- **UI/Menu systems**: START menu with dynamic option composition, OPTION panel (Text Speed / Battle Scene / Battle Style), BAG with `ITEMS` / `KEY ITEMS` / `POKé BALLS` / `TM CASE` / `BERRY POUCH` pockets, PC storage, party management, Pokédex, Trainer Card, save/load flow
- **Battle systems**: Decomp-backed move/learnset metadata, parsed battle scripts / AI / trainer data, VM-owned singles/doubles/partner/link turn execution, battler-derived compatibility views, terrain mapping, canvas battle scene renderer, deterministic trace serialization, seeded parity fixture runner, native `tools/battletrace` oracle
- **Field systems**: Complete field script interpreter (213 commands, 272 specials, 172 movement commands), `applymovement`, door/warp commands, camera objects, text printer with control codes, multichoice dialogs, PokéMart, in-game trades, daycare, move tutor/relearner
- **Save/Storage**: Checksum-protected save format, localStorage persistence, schema migration, all 20 save substates covered
- **Audio**: Deterministic audio event stream, Web Audio playback, script-triggered SE/BGM/fanfare/fade
- **Link/Multiplayer**: In-memory link hub, Mystery Gift, Union Room, Trainer Tower, wireless adapter simulation
- **Test coverage**: 4,384+ unit tests across movement, collisions, camera, NPCs, triggers, scripts, battles, inventory, saves, menus, rendering, audio, and link features

## Folder layout

- `src/core` — runtime primitives (loop, vectors, camera)
- `src/input` — browser input adapters / snapshots
- `src/world` — map and collision data structures
- `src/game` — gameplay state stepping, including decomp-backed battle data, decomp parser modules, and battle engine state
- `src/rendering` — canvas rendering adapter, including the battle scene renderer
- `src/ui` — lightweight DOM HUD bindings
- `test` — Vitest unit tests
- `roadmap` — tracked roadmap + per-step planning notes

## Commands

Run inside `ts-game/`:

### Development
- `npm ci` - Install dependencies from lockfile
- `npm run dev` - Start development server

### Verification
- `npm run test -- --run` - Run full test suite (4,384+ tests)
- `npm run test -- --run test/parityContract.test.ts` - Parity contract tests
- `npm run test -- --run test/convergence-coverage.test.ts` - Convergence coverage gate
- `npm run test -- --run test/*conversion*.test.* test/*coverage*.test.* test/*inventory*.test.*` - Conversion and inventory tests
- `npm run build` - TypeScript compilation and Vite build
- `npx playwright test e2e/mainRoute.spec.ts e2e/postgameLinkRoute.spec.ts --reporter=line` - Browser route verification

Use `npm ci` instead of `npm install` for bootstrap and CI. It installs exactly from `package-lock.json`.

## Decomp Exporter

`scripts/export-decomp-map.mjs` exports map data from the original decomp tree into the browser-port JSON shape used by the TypeScript runtime and parity tests.

Run it from `ts-game/`:

```bash
node scripts/export-decomp-map.mjs <MapName> [FireRed|LeafGreen]
```

Accepted `<MapName>` forms:

- Map folder name under `data/maps/`, for example `Route21_North`
- `map.json` `name`, for example `SSAnne_Exterior`
- Decomp `MAP_*` label, for example `MAP_ROUTE21_NORTH`

If the label cannot be resolved, the script throws an error that explicitly says it expected a folder name, map name, or `MAP_*` label from `data/maps`.

### Inputs

The exporter reads directly from the decomp repository at the repo root:

- `data/maps/<resolved-map>/map.json` for map metadata and events
- `data/layouts/layouts.json` plus the referenced layout blockdata file
- `data/tilesets/primary/*/metatile_attributes.bin` and `data/tilesets/secondary/*/metatile_attributes.bin`
- `src/data/wild_encounters.json` for wild encounter groups

The optional game argument defaults to `FireRed` and is currently only used when selecting map encounter data.

### Output Shape

The script prints one JSON object to stdout with this high-level structure:

- `id`
- `metadata`: `name`, `layout`, `music`, `regionMapSection`, `weather`, `mapType`, `allowCycling`, `allowEscaping`, `allowRunning`, `showMapName`, `battleScene`, `connections`
- `wildEncounters`: currently `land` only when encounter data exists
- `width`, `height`, `tileSize`
- `collisionRows`: `.` for passable tiles and `#` for blocked tiles
- `encounterRows`: `L` for land encounters, `W` for water encounters, `.` otherwise
- `behaviorRows`: hex-encoded metatile behavior values, two hex digits per tile
- `triggers`: merged `coord_events` and `bg_events`
- `warps`: `{ x, y, elevation, destMap, destWarpId }`
- `hiddenItems`: `{ x, y, elevation, item, quantity, flag, underfoot }`
- `berryTrees`: `{ x, y, elevation, berryTreeId, localId, scriptId, flag }`
- `cloneObjects`: `{ x, y, graphicsId, targetLocalId, targetMap }`
- `npcs`: exported non-clone object events with movement, script, flag, and trainer metadata

Notable trigger conversions:

- `coord_events` become step triggers with `conditionVar` and `conditionEquals`
- non-hidden `bg_events` become interact triggers
- hidden items also emit one-shot triggers gated by their decomp flag

### Parity Assumptions

The exporter is intentionally decomp-backed rather than hand-authored. Current assumptions are:

- Map identity and event data should match `data/maps/*/map.json` exactly after field renaming and light normalization.
- Warp destinations preserve the decomp `MAP_*` destination label and coerce `dest_warp_id` to a number.
- Hidden item quantity and trainer sight / berry tree ids are numeric in the exported output even if the decomp JSON stores them as strings.
- Collision, encounter markers, and behavior rows are derived from layout blockdata plus metatile attribute binaries, not from runtime heuristics.
- Wild encounters are filtered by both map id and the selected game suffix (`*_FireRed` or `*_LeafGreen`).
- Clone objects are exported separately and excluded from the normal NPC list.
- Berry trees are detected from object events that use `MOVEMENT_TYPE_BERRY_TREE_GROWTH`.

### Current State

- The exporter emits `land` wild encounters fully; `water` encounters export exists with full runtime consumption.
- It is a read-only extraction tool; it does not write generated files into the repo by itself.
- The runtime consumes collision rows, encounter rows, trigger data, and wild encounters from the exporter payload.
- **Exporter capability**: All 425 maps exportable and verified.
- **Runtime registry**: All 425 maps supported through the exporter (full parity verified).

## Parity verification

### Final convergence status

The port achieves **zero-missing parity** across all required FireRed systems:

| Category | Required | Status |
|----------|----------|--------|
| Maps | 425 | ✅ Complete |
| Warps | 1,294 | ✅ Complete |
| Connections | 120 | ✅ Complete |
| Script labels | 1,819 | ✅ Complete |
| Script commands | 213 | ✅ Complete |
| Field specials | 272 | ✅ Complete |
| Movement commands | 172 | ✅ Complete |
| Item flows | 360 | ✅ Complete |
| Battle behaviors | 855 | ✅ Complete |
| Menu scenes | 25 | ✅ Complete |
| Save substates | 20 | ✅ Complete |
| Render/text fixtures | 23 | ✅ Complete |
| Audio events | 23 | ✅ Complete |
| Link/hardware features | 17 | ✅ Complete |

**Total**: 5,655 required parity items verified. Missing: 0. Untracked: 0. Unresolved: 0.

Evidence locations:
- Convergence report: `.sisyphus/evidence/task-19-convergence-report.txt`
- Browser route specs: `e2e/mainRoute.spec.ts`, `e2e/postgameLinkRoute.spec.ts`
- Parity fixtures: `test/parity/`
- Native oracle: `tools/battletrace/`

### Documentation

- **Parity contract**: `roadmap/ROADMAP.md`
- **Decomp conversion tracking**: `DECOMP_SRC_CONVERSION_PROGRESS.md`
- **Evidence archive**: `.sisyphus/evidence/`

### Contributing

When modifying the port, maintain 1:1 parity:

1. Preserve bugs, quirks, RNG order, timing, and observable behavior
2. Browser adaptations only at hardware boundaries (canvas, web audio, storage, input)
3. No non-parity enhancements or QoL changes
4. Test-driven development: tests first, implementation to pass
5. All changes must pass the full verification suite
