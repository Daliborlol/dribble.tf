# Upstream sync

How this fork relates to the original project, bryjch/dribble.tf (git remote `upstream`, branch `dev`; `upstream/master` is the same commit).

- **Common ancestor**: `009cdb0` (2026-08-03, "load a demo from the URL"), the commit the fork's own work starts from.
- **Audited up to**: `9bc7ca7` (2026-12-22, merge of upstream PR #112). `009cdb0..9bc7ca7` has 140 commits, 36 of them merges.
- Update the audited commit and the tables below with every sync.
- D numbers are decisions in `specs/highlander/contract.md`; D1 is replaced by the one in `specs/assets/contract.md`.

## No plain merge

A trial merge (`git merge-tree`) conflicts in 72 files, 53 of them under `src/`, and both sides replaced the same foundations:

| Part | Upstream | This fork |
| --- | --- | --- |
| Base parser | `decoder/` (Rust around stvtf, `src/libs/decoder`) behind a `MatchSource` interface (`DemoSource`, `LiveSource`) | `src/libs/parser2`, with `src/libs/hlextras` for the Highlander extras and as the fallback, read through `AsyncParser` |
| Coordinates | the scene is in Source world coordinates (`b2f8793`) | the scene is Source minus the demo's `boundaryMin`; extras, map metadata and buildings follow it |
| Playback | a fractional clock in the render loop (`PlaybackDriver`), the store's tick follows every 50 ms | the store's `tick` and `frameProgress`; everything drawn is a pure function of them (D12) |
| Maps | built maps with hashed components on their asset host, the Blender-built GLBs retired | `public/models/maps`: 13 older maps (`textured_compressed.glb`) and 10 converted from the BSP by `scripts/convert-bsp.mjs` |
| UI | theme stylesheets (`src/theme`), a separate phone interface (`src/components/Mobile`), a docked events sidebar | Tailwind, the Highlander HUD (`src/highlander/hud`), one interface with width rules |

So features are ported by hand, one at a time.

## Ported

Only the 13 map GLBs are upstream's own files. Everything else is upstream's behaviour or idea rewritten for this fork's code, sometimes with another scope; "here" names where it lives: `Scene/`, `UI/`, `Misc/`, `Controls/` and `Analyse/` are in `src/components`, `scene/`, `combat/`, `hud/` and `perf/` in `src/highlander`, the rest in `src`.

| Upstream | What | Here |
| --- | --- | --- |
| `ada3fef` | meshopt-compressed models of the 13 older maps, 276 to 83 MB, byte-identical to upstream's | `public/models/maps/*/textured_compressed.glb`; `scripts/meshopt-map.mjs` is the converter's last step |
| `8cf12aa`, `419a176`, `abf1f46` | older maps: opaque surfaces front side only, as standard materials (`$nocull` ones stay two-sided, which upstream missed); all `toolsinvisible*` hidden; a mode switch keeps the original materials, so they get freed | `Scene/World.tsx` `prepareTexturedMap` |
| `62064a2`, `3be8eb5` | link box and paste-to-open; closable load notices instead of `alert()`; `?demoUrl=` from any http(s) host, checked for the demo header | `utils/matchLink.ts`, `utils/notice.ts`, `utils/embed.ts`, `utils/demoFile.ts` |
| `997010f` | `?map=` hint for `?demoUrl=` | `utils/embed.ts` |
| `abf1f46` | every download ends its overlay | `downloadFileAction` in `zustand/actions.ts` |
| `94c77a4`, `f539469` | recent demos, reopened where playback was left; five demos as Files in IndexedDB instead of Cache Storage | `utils/recentDemos.ts` |
| `572416c` | the timeline ends at the last tick with positions; demos with an unfinished header load (parser2 stays) | `Analyse/Data/ParseWorker.ts` |
| `a85489a` | 1v1 team check, worker transfer time | `Analyse/Data/AsyncParser.ts` |
| `2e31307`, `0067a2f` | actors, POV aim and the heal beam's start at the exact interpolated tick; one frame moves playback on by 250 ms at most | `Scene/Actors.tsx`, `components/DemoViewer.tsx` (`MAX_FRAME_MS`) |
| `a85489a`, `3b145e4` | round buttons jump to where play starts | `highlander/objectives/timelineTrack.ts` |
| `1a2c55d`, `62064a2` | rounds and kills on the timeline (`hud.timelineKills`) | `UI/PlaybackPanel.tsx`, `highlander/objectives/timelineTrack.ts` |
| `3b145e4` | time and tick under the mouse; bookmarks per demo; right click in text fields | `UI/PlaybackPanel.tsx`, `utils/bookmarks.ts`, `App.tsx` |
| `db41fdc` | the tick popup stays open while its field is in use (not the speed popup) | `UI/PlaybackPanel.tsx` |
| `95c28ff`, `62064a2` | playback bar greyed out without a demo | `UI/PlaybackPanel.tsx` |
| `0bd3a91` | RTS camera with ground pivot, grab-pan and zoom to the cursor; bounds trees for map raycasts. Own addition: zooming on through a roof | `Controls/RtsControls.ts`, `utils/bvh.ts`, `utils/rtsSettings.ts` |
| `b65bb86` | tabbed settings, a list of all keys (`?`), hide the HUD (`U`; upstream uses `H`, here the view style), `T` chat, `P` player columns (on or off; upstream has three steps), browser shortcuts left alone | `UI/SettingsPanel.tsx`, `constants/shortcuts.ts`, `UI/HudHidden.tsx`, `Scene/CanvasKeyHandler.tsx`, `Misc/GlobalKeyHandler.tsx` |
| `2b4e32b`, `a61d0f7` | phones: touch moves the camera, a camera button, a tap on the score opens the scoreboard, full-size controls | `components/DemoViewer.tsx`, `UI/CameraButton.tsx`, `index.scss` |
| `d34dd94`, `697c5e5` | the page fills the visible screen (`dvh`, else `vh`); missing or refused pointer lock | `pages/ViewerPage.tsx`, `Controls/SpectatorControls.js` |
| `abf1f46`, `95c28ff` | stickers: no crash when the width crosses 768 px, dragging in POV | `Scene/Stickers.tsx` |
| `e8c1b4f` | match feed follows the playhead, round rows, team colours from the time of the kill, suicides named once; "Show Chat"; names on the toolbar buttons | `UI/MatchKillfeedPanel.tsx`, `utils/matchEvents.ts`, `UI/ChatHud.tsx`, `UI/Shared/TogglePanel.tsx` |
| `d2dbbb7`, `ddef309` | damage direction arcs in POV (`pov.damageDirection`) | `scene/layers/DamageDirectionLayer.tsx`, `combat/hurtSource.ts` |
| `08b6ebe` | uber, fire, bleeding, Jarate and Milk on the POV screen (`pov.screenFx`) | `hud/widgets/PovScreenFx.tsx` |
| `a1482a0`, `d2dbbb7` | damage numbers: larger crits, stacking, optional batching (`pov.damageBatchSeconds`) | `scene/layers/DamageNumbersLayer.tsx` |
| `b2f8793` | setups load where they were saved; here each stores its scene origin | `utils/setups.ts`, `zustand/actions.ts` |
| `630eb3f`, `b2f8793` | orientation of new rockets, pipes and stickies on the path without extras | `Scene/Projectiles.tsx` |
| `23226c1` | the closed brush toolbar takes no clicks; long chat lines stop before the playback bar | `Misc/DemoDrawing.tsx`, `UI/ChatHud.tsx` |
| `abf1f46`, `ae01d6f` | one hide timer for the playback controls; player models remount by key; no request for a missing kill icon | `zustand/actions.ts`, `Scene/Actors.tsx`, `UI/Killfeed.tsx` |
| `e0e6c17` | three.js and React in chunks of their own, dead files deleted | `vite.config.mts` |

## Already here

These need no port; the fork's version covers at least the same.

- Conditions, mediguns, buildings, objectives, held weapon and shots (`src/highlander/extras`), all with changes at their own tick instead of upstream's sampling every 4 ticks.
- The Tab scoreboard, sniper scope with the networked zoom, damage numbers, uber and medic drop markers, condition effects on the player models.
- Viewmodels and TF2 building models, from the asset pack; placeholders without one.
- Moving doors (upstream only hides them), baked light with a brightness setting, files packed in the BSP.
- Actors keyed by entity id, and raycasts that ignore hidden parents (`isDrawnUnder`).
- Upstream's Safari lightmap fix (`45d63c4`) does not apply: it is for an exponent stored in alpha, and the fork's `lightmap.webp` uses no alpha.

## Worth taking later

Best first. Effort: S is a change in one or two files, M several files and a check in the browser with and without the pack, L a new subsystem or a parser change, XL a project of its own.

| What | Upstream | Effort | Catch |
| --- | --- | --- | --- |
| Convert more maps with this fork's converter, `pl_swiftwater_final1`, `pl_badwater` and `koth_ashville_final2` among the first | `159f06f`, `3998d49`, `b6c5bab` (only the choice of maps) | M | needs `npm run setup:bsp` and the BSPs. A second version of a family needs its own exact key in `MAP_NAME_SEARCH_MAP`, or old demos load the wrong one |
| Chase camera (key `4`) that stops at walls | idea from `0bd3a91` | S | `utils/bvh.ts` is there, but only `RtsControls` loads it and trees build over many frames. No easing over time (D12). `specs/highlander/contract.md` says "no wall collision", so change it and the comment at `placeChase` |
| `hlextras`' cache builder as the only base parser, parser2 dropped | instead of `572416c`, `a85489a` | M | overturns D2. Equal output and faster on the 6v6 sample only; run `scripts/hl/check-fallback.mjs` and timings on the largest Highlander demos first |
| Own outline pass in team colours, then buildings and stickies through walls | `95bc288`, `aef7eee` | M | the always mounted `EffectComposer` is what switches tone mapping off: without it set `flat` on the canvas, or ACES darkens every map. Use the drawn team, or a disguised spy is given away |
| Airshot tag on kills | `e8c1b4f` (`constants/airshotWeapons.ts`) | S | `HL.BLAST_JUMPING` is in the extras; check on a demo that it is still set just before the death |
| Nameplates shrink with distance | `3b145e4` | M | changes the default look and per-frame code in `perf/nameplates.ts`; make it a setting |
| Nearest built map version | `3709b17` (`utils/mapVersions.ts`) | S | no effect until a family has two builds. Keep the prefix table as the fallback for stock and workshop names |
| Material mode switch without loading the map again | `abf1f46` | M | only for maps without a pack world, which exists for the textured mode alone |
| Uber and crit tint on the POV viewmodel; the cloak fade on the placeholder viewmodel | `08b6ebe` | M | placeholder materials are shared between rigs; the pulse must follow the tick |
| Per-projectile tracks from the parser, for a lower load peak | `572416c` | L | a Rust change in the parser repository; only after parser2 is gone |
| Live stv.tf matches | `9eff49f`, `3be8eb5`, `feeacfb` | L | no Highlander extras; every cache keyed by the demo object needs a revision. Start from `9eff49f`, which still uses `AsyncParser` and `boundaryMin` |
| Phone interface with team rails and sheets | `2b4e32b` | XL | a rewrite for nine players a side; upstream's needs the package `vaul` |

Small ones, each S unless noted: heal beam from the medigun's muzzle and narrower near the camera in third person (`e8c1b4f`); followed player and points on the scoreboard (`3b145e4`); a header to drag the sticker palette by (`95c28ff`); average material colours in Plain on the older maps (`3b145e4`, M); a line from a sentry to its target (`630eb3f`); the followed player's card centred (`23226c1`); a script that lists the maps recent demos use (`1450ae6`); CPU throttling in the harness (`415228e`); converter fixes for odd BSPs, once one fails (`079395c`, `3709b17`, M); a probe that forces conditions no local demo has (idea from `766952e`).

## Skipped

- **Prebuilt maps** (`419a176`, `159f06f`, `079395c`, `3998d49`, `b6c5bab`): upstream lists 204 built maps (3.8 GB) in `public/models/maps/index.json`; 157 of them match no folder here. The files are not in git but on upstream's own asset host (`VITE_APP_ASSET_URL`; the address is not in the repository). They are not hot-linked: it is their bandwidth and needs their consent, and the files contain Valve textures and prop models, which D1 keeps out of the default deploy. They also lack `map-meta.json`, so no kits, respawn rings, door slabs or payload path. Convert the BSP here instead; both sides use bsp-to-glb at `7b7f7fc`.
- **Viewmodel and building GLBs** (`12c85eb`, `2a7b93a`, `630eb3f`): TF2 assets committed to git, against D1. The asset pack covers them.
- **stvtf decoder, `MatchSource`, `PlaybackDriver`, world coordinates** (`572416c`, `a85489a`, `2e31307`, `b2f8793`): the extras are aligned to the current parser's ticks and to `boundaryMin`. The decoder has no server tick for the start, no duck bits and only the yaw of projectiles.
- **Themes, docked events sidebar, layout setting** (`62064a2`, `403865f`, `e8c1b4f`, `d34dd94`): they restyle components that no longer match, and the HUD positions here assume the full window width.
- **Removing the narrow-window player strip** (`938c777`): the strip is the phone layout here.
- **Map files in Cache Storage** (`94c77a4`): relies on content-hashed names; the file names here are fixed, so a reconverted map would stay stale.
- **Outlines on by default** (`2bdcb65`): reconsider with the cheap outline pass.
- **CTF flags** (`ee7fdfc`): need parser work, and no CTF map is converted.
- **In-app changelog, `/debug` page, `render-check.mjs`, asset upload wizard** (`7f35f31`, `766952e`, `415228e`, `0782531`): tied to upstream's workflow. This fork has `window.__dribble` and `scripts/hl/harness`.
- **Removing unused packages** (`e0e6c17`, `abf1f46`): `bootstrap`, `moment`, `humanize-duration` and `worker-loader` are not in the bundle, and `yarn.lock` is frozen.
- **In-browser conversion and serveme.tf relay** (`cc49321`, `39e1b6c`): upstream removed them itself.

Setup links are not fully exchangeable: upstream writes version 2 (world coordinates), which this fork ignores. Links from here are version 1 with an origin field (`o`) that upstream does not know.

## Next sync

1. `git fetch upstream`, then `git log --no-merges --oneline 9bc7ca7..upstream/dev`.
2. Read what players would notice: `git diff --name-only --diff-filter=A 9bc7ca7 upstream/dev -- changelog/`, then `git show upstream/dev:<file>`. `changelog/.skip` lists the pull requests without an entry (tooling), `docs/adr/` the reasons for large changes.
3. For each change, look first whether the bug or feature exists here. Many upstream fixes repair their own decoder, themes or phone interface.
4. Port by hand from `git show <commit>:<path>`; do not cherry-pick. Check for:
   - positions: upstream's are world coordinates since `b2f8793`; subtract `boundaryMin`
   - ticks: upstream's decoder starts its timeline at another moment, so its tick numbers do not match
   - effects on wall-clock time: make them functions of the tick (D12)
   - class names from `src/theme`: use Tailwind
   - new packages (D15: only what `yarn.lock` already resolves, as `three-mesh-bvh` was) and TF2 assets (D1)
5. Name the upstream commit in the commit message, then update this file.
