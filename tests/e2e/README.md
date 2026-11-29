# Online end-to-end test (real browsers)

`online.e2e.mjs` is deliberately **not** a vitest file. It builds `dist`, serves it
with `vite preview` on `127.0.0.1:5195`, launches **four separate browser
processes**, and plays a complete 1-year online game through the real UI.

```bash
npm run e2e:online
```

| Client | Browser process | Emulation |
|---|---|---|
| Host | Chromium | desktop 1280×720 |
| Guest | WebKit | iPhone 13 (`isMobile`, touch) |
| Guest | Firefox | desktop 1280×720 |
| Guest | Chromium (second process) | Pixel 7 (`isMobile`, touch) |

The test also:

1. Creates the room through the title → オンライン → ルームをつくる UI and reads
   the invite URL via the lobby copy button.
2. Joins with `?room=<CODE>` in each browser, takes seats and picks characters
   through the UI, sets **1 year / 20-second turns / 4 human seats**, and starts.
3. Plays every turn with UI clicks/taps (roll, first move chip, cheapest
   property on every other city visit, end buying, first event choice, shop
   leave, year-end acknowledge, discard/sell/target dialogs).
4. Sends chat from WebKit and asserts Firefox receives it; sends an emote and a
   targeted tomato poke and asserts the DOM bubbles on the other clients.
5. Closes the Firefox **page** mid-game and reopens the invite URL in the same
   browser context (same `localStorage` identity) and asserts it resumes the
   same seat.
6. Kills the host browser mid-game, asserts migration/reconnect evidence, and
   asserts the remaining three clients reach the result screen.
7. Compares final rankings (rank, name, total assets) across the three clients
   and fails on uncaught page errors or non-benign console errors.

## QA build (debug seams)

The probes drive `window.__fableGame`, `__fableFx`, `__fableEnding`, `__fableMood`,
`__audioDebug`, `__fableNetDebug` and the canvas `__fableMapView` handle. Those
seams are compiled in only for **dev** (`vite dev`) and the **QA build**:

```bash
npm run build:qa        # tsc --noEmit && vite build --mode qa
npm run preview         # serves dist/ on 127.0.0.1:5181
```

`npm run build` (the Pages build) defines the build-time `__QA_HOOKS__` flag as
`false`, so the hooks are stripped from `dist/assets/index-*.js`; a `?debug`
query can no longer enable them in the distributed app. The Pages workflow runs
`npm run check:dist` (also usable locally) after the build and fails if any hook
name survives. Manual check:

```bash
npm run build && npm run check:dist            # 0 QA hooks
npm run build:qa && npm run check:dist         # fails: hooks are intentional
grep -c '__fableGame' dist/assets/index-*.js   # production build: 0
```

Probe usage:

- Dev-server probes (`fx-showcase*`, `map-*`, `event-tone-preview`…): hooks are
  always on, `?debug=…` is accepted and ignored.
- `online.e2e.mjs` builds with `vite build --mode qa` itself; `save-slots-probe.mjs
  --build=1` does the same.
- `ending-talk-probe.mjs` starts `vite preview` on `dist/`: run `npm run build:qa`
  first.
- Any manual `vite build` intended for a probe needs `--mode qa`.

## Artifacts

Everything is written under `.tmp/e2e/`:

- `lobby-*.png`, `midgame-*.png`, `migration-*.png`, `result-*.png`,
  `firefox-rejoined.png`
- `report.json`: timings, room code/invite URL, seats, characters, transport
  chip text (`P2P 直結` / `中継`), final rankings, migration evidence,
  console/page errors, and screenshot paths. It also records
  `maxModals`/`maxModalsNonActor` (visible `.modal-backdrop` depth sampled
  during play), `canvasLimitWarnings` (browser `Canvas area exceeds` messages),
  `mobileDpr`, `events.byClient`/`events.unique` (event ids seen), and
  `fxObserved` (counts of `piper_roulette` / `piper_disaster` / `skill` /
  `buyout` / `final_year` / `errand` / `errand_done`; `errand_done` is counted
  from its “依頼を達成” toast). Since the play-view UI round it also records
  `playViewCheck` (world-map open/close + own-piece recenter exercise),
  `playViewUi` (per-client samples of `.map-screen` / `.map-home-*` /
  `.map-edge-hint` visibility and primary-button overlap/blocker classes; its
  `pressInterceptions` lists forced clicks that a floating layer received
  instead of the intended element). With `E2E_DEBUG_NET=1` it also records
  `netTimelines` (per-client `__fableNetDebug` samples: role/generation/
  applied seq/frozen/tasks/deadline plus the HUD primary label),
  `authorityLogs` (quorum/promotion/authority warnings) and `stallEvidence`
  (DOM + net snapshot + screenshot when a skippable cutscene exceeds 45 s).
  Full `[debug:net]` console streams and bot action logs are written per client
  to `<label>-net-<client>.json`; they are not embedded in `report.json`.
  `fxSlowWarnings`/`fxSlowLog` count the client's `[fx] slow update ...` safety
  net (3x the speed-scaled budget), `targetCancels` counts warp pickers closed
  because every candidate was disabled, and `canvasStats`/`canvasStatsStart`
  sample the play-map canvas (size + unique colours) at midgame and at game
  start so a blank/failed render is visible. `canvasStats.seam` also reports the
  per-column colour-jump statistics (`meanColDiff`, `maxColDiff`,
  `maxHighFraction` and the top-5 columns) to catch a shifted/patched terrain
  raster: a stale band raises the jump across most rows at one x.
  `serviceWorker` records, per client, `navigator.webdriver`,
  `navigator.serviceWorker.controller` and `getRegistrations().length` (sampled
  after game start and at midgame); automated browsers must show
  `registrations: 0` and `controller: false`. `eventArt` records every
  `.event-panel.is-open img.event-image` load (`title`, `src`, `hidden`,
  `naturalWidth/Height`) with per-client lists and a deduped `unique` array, so
  event artwork that fails to load shows up as `naturalWidth: 0`.
  `clients[].eventScreenshots` lists the real event-panel captures taken while
  the panel was open (one `first` per client, one `image` once the art had
  loaded, and one `choice` taken just before the acting human clicks a choice);
  the files are `<label>-event-{first,image,choice}-<client>.png`. `choice`
  entries also record `enabled`/`total`, `allChoicesInViewport`,
  `choicesBelowFold`, the message-window and choice-area rects, so a squeezed
  layout is visible in `report.json`. `cpuSubstitute` collects chat lines
  containing 「代行」 per client (CPU takeover after a turn timeout), with a
  deduped `unique` list. `choiceCommits` records the bot's event-choice clicks
  per client (`clicks`, `log`) and flags two clicks on the same event within
  2.5 s as `retries`; `choiceSubmitSamples`/`choiceSubmitMaxStreak` count 3 s
  samples where 「選択を送信しました…」 stayed visible (a stuck submission would
  keep the streak growing while the event never advances).

## Feature coverage (pegasus / rocket / piper confiscation)

`feature-coverage.mjs` is a staged single-client UI test for the ticket features
that are hard to reach by playing:

```bash
PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 \
  node tests/e2e/feature-coverage.mjs --viewport=both   # or pc / phone
```

`--phone-dpr=N` selects the phone emulation DPR (default `1`; pass `3` for a
native iPhone 13 raster). DPR 1 is the workaround for the renderer's known
map-canvas over-allocation crash (`Canvas area exceeds the maximum limit`,
tracked for the renderer owner); the CSS viewport stays 390×844 and the touch
UI is unchanged.

It starts its own `vite dev` server on `127.0.0.1:5281`, starts a real local
game through the UI, then for each scenario writes a **real save** into
`localStorage['fable.local']` (same envelope/`room` format as the game), reloads,
and drives the visible picker/event/shop UI with clicks. It never calls core
functions to change the game; all assertions read the engine state exposed to
development builds as `window.__fableGame` (see `src/ui/app.ts`) plus the DOM.

Covered checks:

| Area | What is asserted |
|---|---|
| 飛行機 (pegasus) | picker lists airports, every offered row is ≥4 steps from the destination, the destination and near cities are absent, landing actually moves the player; destination is 東京 |
| ロケット | same for 356 cities + 宇宙へ; forced destination via `state.players[0].pendingDestination` |
| 取り立て屋 Lv1 | offer shows 2 choices, plan excludes a 3,000億 property above the 5% cap, 差し出す loses one property and refunds 20% of its price |
| 取り立て屋 Lv2 | plan picks the two cheap properties, 示談 costs 60% of price, both properties stay owned and cash drops |
| 略奪 Lv1/Lv2 | when no property fits the cap, the event never opens, cash is taken instead, the over-cap property stays owned |

Outputs live in `.tmp/e2e/feature-coverage/`: `pc-*.png` / `phone-*.png`
(picker, landing, offer, result), `sheet-*.png` pairs and `report.json`.
A viewport attempt is retried once automatically because the shared worktree
may reload the app mid-run (`attempt N failed` in the log); partial checks from
a failed attempt are discarded.

Known finding (2026-11-27): `src/core/engine.ts` `cardTargetOptions()` filters
out destinations <4 steps away (`filterWarpTargets`), so the
`disabled + 目的地に近すぎる` row branch in `src/ui/components/phaseDialogs.ts`
is not reachable in real play; the picker instead explains the rule in its
header and simply omits those cities.

## Jump-fallback hole audit

`map-jump-fallback.mjs` drives a local game through four camera jumps
(`warp-far`, `warp-seam`, `realm-roundtrip`, `zoom-out-in`) and captures the map
canvas at 0/100/300/1000 ms after each jump. Every capture is scored for
**alpha-0 pixels** and **32x32 blocks that are ≥90% near-black** (missing
terrain/ocean); the run fails if either is nonzero. It needs a dev server
(`DEV_URL`, default `http://127.0.0.1:5299/`):

```bash
DEV_URL=http://127.0.0.1:5272/ node tests/e2e/map-jump-fallback.mjs \
  --browser=chromium,firefox --view=pc,phone --label=run
```

Screenshots and `report.json` land in `.tmp/jump-fallback/<label>/`.
`--verify=<png>` runs the same detector over an image to prove it can see a
black hole. The online E2E's `canvasStats` now records the same
`alphaZero`/`black`/`blackPct`/`blackBlocks` values for the play map at game
start and at midgame, so `report.json` carries an automatic hole verdict next to
the `seam` numbers.

## Environment

- Browsers run **headless and muted** by default: Chromium gets
  `--mute-audio`, Firefox `media.volume_scale=0.0`, and WebKit
  `PULSE_SERVER=unix:/nonexistent`. `E2E_HEADFUL=1` shows the four windows for
  live viewing (slowMo 150 ms, speed 4, result held 20 s).
- `E2E_CLIENTS` limits browsers for a quick/watch run, e.g.
  `E2E_CLIENTS=host-chromium,firefox-desktop,chromium-pixel` (3 humans + 1 CPU).
  The default is all four browsers. The host is always included.
- `E2E_CPU_GAP=1` fills seat 1 with a CPU **before** guests join so guests land
  on seats 2 and 3 (humans 0,2,3 + CPU 1; exercises seat↔player mapping).
  `E2E_RUN_LABEL` prefixes screenshots/reports; `E2E_SCENARIO` tags the report.
- `E2E_SKIP_HOST_KILL=1` plays the full game with the host alive (no migration);
  default `0` kills the host mid-game and requires migration evidence.
- `E2E_SKIP_AFTER_MS` (default `15000`) taps the map when a cutscene stays in
  `演出中` longer than this, mirroring the in-game “タップでスキップ”. Set `0`
  to disable auto-skip and measure stalls; `report.cutscene` records skips and
  the max continuous cutscene per client either way.
- `E2E_MOBILE_DPR` selects mobile emulation DPR: `native` (**default**, real
  device descriptor: iPhone 13 = 3, Pixel 7 = 2.625) or `1`. Use `1` only as a
  temporary workaround for the map-canvas over-allocation crash
  (`Canvas area exceeds the maximum limit`), which is reported to the renderer
  owner; the chosen value is recorded as `mobileDpr` in `report.json`.
- `E2E_SKIP_BUILD=1` reuses the existing `dist/`.
- `E2E_PORT` (default `5195`), `E2E_SPEED` (default `4` headful / `8`
  headless), `E2E_SLOWMO` (default `150` headful / `0` headless),
  `E2E_RESULT_TIMEOUT_MS` (default 720000), `E2E_MIGRATION_TIMEOUT_MS`.
  The 1-year game with the fun-overhaul content (48 skills, piper events,
  buyouts, final-year rules) needs ~900 s of wall time at 8x; the 720 s default
  expires during the final month. Use `E2E_RESULT_TIMEOUT_MS=1200000` for
  full-length runs.
- `?speed=N` only accelerates client-side fx playback. Online turn deadlines,
  CPU pacing, and host migration timers stay host-driven.
- `live-<client>.png` is overwritten every 30 seconds during the run so the
  desktop can be watched (and a run can be followed remotely).
- Public MQTT brokers are used exactly as in production. Transient
  WebSocket/MQTT reconnect errors are classified as benign and recorded
  separately in `report.json`.
- Event stage screenshots wait two animation frames plus 120 ms after the
  hero image reports `complete`, so a loaded-but-unpainted image is not
  captured as a blank panel (seen on host Chromium, final24).
- `errors.readbackWarnings` (console warnings mentioning `willReadFrequently`)
  are counted separately from page/console errors. They coincide with the
  harness's own `canvasStats` `getImageData` sampling at the mid-game capture;
  the game's canvas probe already opts into `willReadFrequently`.
- Round 5 puts the ending conversation (`.ending-talk`, masthead 決算パーティー)
  between game over and the result board. The harness records its first
  appearance per client (a DOM observer, so a very fast pass is still caught),
  takes one screenshot, then presses its real スキップ button; the presence is
  asserted for every surviving client before the rankings are compared. Without
  that, `waitForResult` would sit out the whole conversation.
- By default the Firefox client is designated (`E2E_FINISH_TALK`) to let
  `.ending-talk` run to its last line instead of pressing スキップ; the harness
  records `endingTalk.completed` and the following `.fx-coronation`, and fails
  the run if either is missing. Other clients still skip straight to the
  result board.

### WebKit on Arch Linux

Playwright's WebKit bundle targets Ubuntu 24.04 (`libicu74`, `libxml2.so.2`).
On Arch, the harness downloads those two Ubuntu `.deb` packages once into
`.tmp/e2e/weblibs`/`.tmp/e2e/webkit-debs` and launches WebKit with
`LD_PRELOAD`. No system packages are modified. If the download fails, WebKit is
still attempted; the resulting launch error is reported verbatim.