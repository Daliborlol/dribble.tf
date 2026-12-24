# Live sessions and drawing on the map

People open the viewer by one link, watch the same demo at the same moment, follow each other's view or fly their own camera, and draw on the 3D map to discuss plays. The drawing tools also work alone, without a session.

This file is the design. `server/README.md` says how to run the server, `AGENTS.md` lists what a change must not break.

## Decisions

| Question | Answer |
|---|---|
| Server | A small Node server in `server/`, self-hosted, no dependencies. `npm run dev` starts it with the viewer. |
| The demo | demos.tf and link demos load from their link. The host's own file goes through the server and is deleted with the session. |
| Playback | One person drives, everyone is at the same tick. The host can hand over. Anyone can leave the shared playback and press one button to come back. |
| Drawings and time | They stay until someone clears them. A drawing can be pinned to its moment and then shows only around it. |
| Keeping boards | The link works until 7 days after the last visitor. A board can be saved to a file and loaded again. |
| Rights | Everyone draws and changes only their own. The host changes anything, locks drawing for all or one, closes the door and kicks. |
| People | Up to 24, nickname and colour, no accounts. |
| Left out on purpose | Text chat, voice chat, saved views. |

## Parts

```
server/                  the session server
src/live/shared/         used by the server and the browser: protocol.ts, board.ts, syncedBoard.ts
src/live/                the session in the browser: connection, playback, demo, following, UI
src/board/               drawing: store, editing and undo, picking, tools, rendering, UI
```

`src/live/shared` runs in Node as it is: no aliases, DOM or three.js, `.ts` in imports, no enums and no parameter properties. Everything that comes from the network, a file or storage goes through its `parse...` functions.

Three kinds of state, kept apart because every change to `useStore` or `useInstance` runs hundreds of selectors:

| What | Where | How often |
|---|---|---|
| Finished drawings, tool, colour, cut, selection | `useBoard` (`src/board/store.ts`) | when someone does something |
| People, room, source, who follows whom | `useLive` (`src/live/store.ts`) | when people come, go or press something |
| Strokes in progress, pings, lasers, cameras, cursors | plain maps in `src/board/drafts.ts` and `src/live/presence.ts` | up to 20 times a second each, read in `useFrame` |

Only `src/board/edit.ts` changes drawings. It knows undo and the session.

The drawing layer and the tools are loaded when someone first draws (`BoardCanvas`, `BoardHud` are the gates). A site built without `VITE_LIVE_URL` has no session button, loads no session code and makes no request. One with it loads the panel and `session.ts`, about 60 KB, at the start.

## Coordinates

Everything on the board and on the wire is in Source map units: `source = scene + scene.bounds.min` (`src/board/scene.ts`). The scene's own origin differs between a demo and the empty map. The drawing layer puts one group at `-bounds.min` and keeps all geometry in Source units, so nothing is rebuilt when a demo replaces the empty map.

A drawing belongs to a map (`boardMapOf`: versions that share geometry share a board). Drawings of other maps are kept but not shown.

## Drawing: how a stroke finds its depth

Drawing in 3D with a mouse is hard because a point on the screen is a line in the world. We looked at 3D creation tools, CAD review viewers, map tools, game tactics tools, TV telestrators and shared whiteboards. None guesses the depth of a free stroke well, and all that follow the visible surface break at ledges. We measured the candidates on 400 real routes over `koth_product_final` and `pl_upward_f12`, drawn from an RTS view at 40 to 75 degrees. How many routes had at least 95 % of their ink within 32 units of the ground people walk on:

| Rule | product | upward |
|---|---|---|
| Stick to the visible surface, bridging ledges | 5 % | 6 % |
| The same with the roof cut away perfectly | 45 % | 43 % |
| **Follow the floor** | **67 %** | **80 %** |

These were prototypes on routes whose start is in view. The rule as it is built, over 200 routes a map with 1.5 px of tremble (`scripts/live/floorRule.test.ts` measures it again):

| | product, pen | product, arrow | upward, pen | upward, arrow |
|---|---|---|---|---|
| The start is in view | 77 % | 71 % | 78 % | 82 % |
| All routes, `J` pressed once where the start is hidden | 69 % | 62 % | 59 % | 60 % |
| All routes, no `J` | 40 % | 32 % | 34 % | 32 % |

About 60 % of real routes begin under a roof or behind a wall as seen from an RTS camera, and then the press lands on the roof. That is what `J` is for.

### Floor rule (default for arrow, pen, circle, area)

- A floor is a surface with a normal of z ≥ 0.7. Doors, walls and ceilings never take floor ink.
- On press, take the first visible hit. A floor sets the height `h`. On a wall, arrow, circle and area take the floor at its base; the pen changes to the surface rule for this stroke, unless the press is 32 units or less above that floor, where it means the floor.
- A floor with another wide floor less than 83 units above it is skipped: nobody walks there. A rail or beam that lies on a floor is passed under.
- The pointer looks through fences, windows, leaves and light beams, unless they are floors, such as a grate people walk on.
- For every 4 px of pointer travel: meet the camera ray with the plane `z = h`, take the floor nearest to `h` within 48 units above or below at that x, y, set `h` to it, repeat up to 4 times. The point stays under the pointer and follows ramps and stairs, through doors and under roofs.
- No floor within 48 units: keep drawing at `h`. After the larger of 24 px and 48 units, drop to the floor that is seen under the pointer, or to the next one below when the ink is behind what is seen. While the pointer is on the face of the cliff the ink waits at the edge. What was drawn in the air within the last 24 px is taken back. Never climb more than 48 units by itself.
- An arrow stays joined across a drop. A pen stroke stores a break there.
- When the ray is less than 15 degrees from level, use the first visible floor hit, else keep the last point.
- Ink under a roof shows as hidden ink while drawing.

### Surface rule (`L` or the button; back to the default with another tool)

For arrow, pen and area. Circles always lie on the floor.

The first visible hit, walls and roofs too. When two neighbouring hits are over 48 units apart, halve the gap on the screen up to 6 times. If it closes it is a slope or stairs; if not it is an edge: draw on level at the last height, go over to the new surface after it has held for the larger of 24 px and 48 units, and store a break. Railings and poles are bridged this way.

### For both

- Smooth in screen space before the ray (lerp factor 0.575; arrows a little more), so that points stay on the surface. On release even out the tremble of the hand by at most 2 px (`smooth.ts`; from the overview a pixel is many units, and the zigzag shows to everyone who stands next to the ink), then simplify in 3D (0.2 px at that distance, more until at most 1200 points are left).
- The preview is the result: nothing but the last 24 px may still move while drawing, and nothing one could see at release.
- When the camera moves during a stroke, the map goes by under the pointer and the ink goes on over it. Right or middle drag takes the map along with the pointer, so nothing is drawn meanwhile.
- Lift ink 2 units off the surface along its normal, never scaled with zoom.
- Drawing waits until the map's bounds trees are built (`ready` below).
- Before the press, a ring lies on the map where the ink will land, with a dot in the colour of the pen: filled when one can draw, hollow when not. It shows a small clock while pinning is on.

## Tools

| Key | Tool | |
|---|---|---|
| `5` | Arrow | Follows the floor. A path that is nearly straight (off by at most 8 % of its length and 5 px) becomes straight. **A click on a player traces** the path they really took in the last 10 s of the demo (buttons for 5, 10, 20), broken at respawns and teleports. |
| | Arc | For jumps: from a surface to a surface, both the first visible hit. Its top is the higher end plus the larger of 96 units and 20 % of the level distance, and can be dragged later. It ends in an arrow head. A shadow on the ground below shows where it is. |
| `6` | Pen | Follows the floor. |
| `7` | Sightline | Drag, or click and click again; the camera and `J` work in between. An end on a floor is at eye height, 68 units. On a player it is at their eyes. Solid up to the first wall in the way, dashed behind it, with a cross where it is blocked. |
| `8` | Circle | Drag a radius, or click to ring the nearest player, building or kit within 24 px, else 96 units around the spot. |
| | Area | A closed shape with tinted ground. |
| `9` | Text | On the first visible hit, faces everyone at a constant size. |
| `0` | Eraser | Whole drawings, within 10 px, only where the ink is visible. They dim while the button is down and go on release, as one step to undo. |
| `G` | Stickers | As before. They are part of the board, and a saved setup keeps the drawings of its map with it. |
| `K` | Ping and laser | A tap pings, holding is the laser. With any tool or none. A middle click pings too. |
| | Screen brush | The flat brush on the glass, not on the map and never shared (`Shift+F`). |

- `F` turns drawing on or off. Held for more than 250 ms, or when something was drawn meanwhile, releasing it goes back to before. (The setting "Activation: hold" of the old brush keeps its meaning.)
- `Shift` while drawing: straight, in steps of 15 degrees. Holding still for 400 ms makes a stroke straight too. The camera's boost is off then.
- `Esc` drops the stroke, then leaves drawing. `Z` undoes one's own last step, `Shift+Z` redoes, `Delete` removes the selected drawing.
- A tool stays on after each drawing. While a tool is on, no handles show and nothing can be grabbed, so that arrows can be chained head to tail.
- With no tool, or while `F` is held, a click on a drawing that one may change selects it: it can be moved, recoloured, dropped to the floor, raised a storey or deleted.

### Mouse, keys and fingers with a tool on

| Input | RTS | Free flight | POV |
|---|---|---|---|
| Left | draws | draws, the cursor stays free | draws |
| Right drag | pans | looks around | |
| Middle drag, Shift + right drag | rotates | looks around | |
| Wheel | zooms to the pointer | | |
| `W A S D`, `Q E`, `C` | move the camera, also during a stroke | the same | |

One finger draws, two move the camera. A second finger drops a shape in progress; it keeps a pen stroke that is older than 300 ms and longer than 40 px. The double tap that seeks is off while a tool is on. `pointercancel` and a lost focus end a stroke the same way, and so does a change of the camera mode or of the player in POV.

`RtsControls.pointerTool` and `SpectatorControls.setPointerTool()` give the left button away; `DemoViewer` sets them from `useBoard`. `boostWithShift` turns the boost off during a stroke.

### Looking into buildings

`J` opens the storey under the pointer: from the hit, straight down, the next floor at least 72 units lower that a player can stand on. Everything higher than that floor + 100 (at most 8 under the hit) within 700 units to each side is cut away. Again for the next storey, `Shift+J` for one step back, `J` + wheel for the height, an X to close the roof. Only there: a map-wide cut would hide the other fights and often the place the arrow leads to.

- `useBoard.cut` is in Source units, `sceneCut` (`cutState.ts`) the same in scene units for raycasts. Cameras, picking and erasing look through what is cut; the floor rule still knows all floors.
- Only the map is cut, by clipping planes on its materials. Players stay.
- It works in RTS and free flight. POV ignores it.
- While someone draws inside the cut its height rises to the pen's floor + 100. It never falls by itself.
- Everyone has their own. Who follows someone sees theirs meanwhile (`followedCut`).

## Look

- Strokes on a surface are flat ribbons lying on it, strokes through the air face the viewer. Widths of 6, 10 and 18 units, never under 2.5, 3.5 and 5 px or over 24 px, with a thin dark rim.
- What a wall hides is drawn at 25 % and dashed, in a second pass.
- Arrows: the body starts at half its width, the head is 4.5 widths long, at least 14 px and at most 40 % of the arrow, and points along the last 48 units.
- Arcs and traced jumps have a thin shadow at 30 % on the ground.
- Texts at 14 px on a short stem, at half opacity when hidden.
- Everything is drawn after the map and before the players, or hidden ink would show on their bodies.
- With the HUD hidden (`U`) drawings stay; names, cursors and cameras of others go.

## Drawings and time

- The driver's press on a shape pauses the demo for everyone, and it stays paused until someone who drives presses play. Pings and the laser do not pause. The press of anyone else only holds their own picture until release.
- `Y` within 5 s after drawing, or with a drawing selected, pins that one to the tick on screen when it was begun. Otherwise it switches pinning for the next ones.
- A pinned drawing shows from 0.5 s before its tick to 6 s after it, in match time, and fades over the last second. It depends only on the tick, so everyone sees the same after a seek.
- It has a mark on the timeline, which seeks there.

## Session

### Coming in

The link is `#session=<id>`: a hash reaches no server log and no statistics. The id is 16 random letters and digits and is all one needs to get in. "Start session" asks the server for an id and a token; the browser keeps the token (`identity.ts`), which is what makes someone the host, also after a reload. Everyone gets their own token on the first visit. A second tab of the same browser is a second person; a connection that has died is taken over.

### Messages

JSON over one WebSocket, see `protocol.ts`. The server checks each message and every right. `welcome` has everything: room, people, source, playback, board, cameras. After that:

- `op`: a change to the board. The browser shows its own changes at once (`SyncedBoard`), numbers them and sends them again after a reconnect. The server applies what is allowed and tells everyone in one order; its answer to the author says what counted.
- `pose` and `draft` are never stored. The server puts all cameras into one message every 50 ms.
- `source`: what the driver has on screen. `playback`: play, pause, seek, speed.

### Shared playback

A point on a clock, not a stream: at server time `at` the demo was at `tick`, and it has gone on at `speed` since. Every browser, the driver's too, works out the tick from that, so nobody stops when the driver changes tabs. The server's clock is estimated from quick round trips. Ticks are demo ticks (playback tick + `startDemoTick`).

- Under 40 ms off, nothing happens. Up to 1 s, the loop runs up to 8 % faster or slower (`transport.rate`). More than that, or after a hidden tab, one seek.
- User input on the transport goes through `transport.gate` (`src/zustand/transport.ts`): the driver's is sent, anyone else's takes them off the shared playback.

### The demo

The driver's viewer announces what it has loaded. A file is offered, the server gives a place and a token for it, and the browser uploads it over HTTP. Guests can download it from the first byte on. A demo that a guest has open already (same key, `getDemoBookmarksKey`) is not loaded again. Playback starts paused, and the list of people shows who is still loading.

Guests cannot open something else while they are in the session (`pickGuard`).

### Following

The follower's camera mode becomes the same as the other's: in RTS the orbit is copied (`RtsControls.followOrbit`), in free flight the pose, in POV the same player is watched, so the picture there is the follower's own, exact and smooth. Others are shown 110 ms behind, between two poses. A narrower screen widens its field of view so that nothing at the sides is missing.

Only moving the camera ends it: a drag of over 5 px, the wheel, a pinch, the move and camera keys. Drawing, pinging, clicking and panels do not. The view goes on from there, and a button to go back stays for 10 s. "Bring everyone here" gives everyone 3 s to say no.

### When things break

- A lost connection is made again, by itself, for as long as the page is open. Drawings made meanwhile are sent then.
- The driver has 15 s to come back; then the host drives, or whoever has been there the longest until the host is back.
- A server that restarts has everything on disk.

## Limits

Messages of 512 KB, 120 messages and 768 KB a second for each browser (more is slowed down, not cut off), 3000 drawings and 900,000 numbers on a board, 1500 points in a stroke, demo files of 300 MB, 20 GB for all sessions together, 12 new sessions at once and then one a minute for each address. The server's settings are in `server/README.md`.
