
[![Live website](https://img.shields.io/badge/-View%20Live-%2300C7B7?logo=Netlify&style=flat-square&logoColor=white)](https://dribble.tf/)
[![Trello board](https://img.shields.io/badge/-Trello-%230079BF?logo=trello&style=flat-square)](https://trello.com/b/u7ru88YG/dribbletf)

## TF2 Demo Replay in Browser / [dribble.tf](https://dribble.tf/)

View your Team Fortress 2 STV demo files directly in the browser.

Utilizes [three.js](https://threejs.org) for browser based 3D rendering.

Models are primarily served as glTF assets.

### Draw on the map

Press `F` to draw on the 3D map: arrows and pen strokes follow the ground people walk on, through doors and under roofs. There are jump arcs, sightlines that show where they are blocked, circles, areas, texts, stickers, pings and a laser pointer. Click a player with the arrow to trace the path they took. `J` opens the roof of the building under the pointer. `?` lists all keys.

### Live sessions

Invite others with a link. Everyone sees the same demo at the same moment, follows someone's view or flies their own camera, and draws on the same map. This needs the small server in [`server/`](server/README.md), which `npm run dev` starts by itself:

```
npx yarn@1.22.22 install --frozen-lockfile --ignore-scripts
npm run dev
```

[`server/README.md`](server/README.md) explains how to host it, with or without Docker.

### Credits

- [@dylansq](https://github.com/dylansq) - solving map models, textures, skyboxes and grinding map exports
- [demos.tf](https://github.com/demostf/demos.tf) by [@icewind1991](https://github.com/icewind1991) - 2D viewer as basis for the project
- [parser](https://github.com/Hona/parser) by [@Hona](https://github.com/Hona) (Rust/WASM fork of [demostf/parser](https://github.com/demostf/parser)) - parsing .dem files
- [io_import_vmt](https://github.com/lasa01/io_import_vmf) by [@lasa01](https://github.com/lasa01) - import maps into Blender, for exporting as .gltf
- [react-canvas-draw](https://github.com/embiem/react-canvas-draw) by [embiem](https://github.com/embiem) - canvas drawing tools

-----

<img alt="dribble interface normal" src="https://github.com/bryjch/dribble.tf/assets/9291779/4b6d62ed-52bb-4302-86c2-bb9e44664d76">
<img alt="dribble interface drawing" src="https://github.com/bryjch/dribble.tf/assets/9291779/36d990f8-d310-4f84-b5be-cfdccea70554">
