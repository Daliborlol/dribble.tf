# Live session server

It lets people open the viewer together by one link: they see the same demo at the same moment, follow each other's view and draw on the map. One Node program, no dependencies, no database. It also serves the built viewer, so one address is all you need.

## Try it on your computer

```
npx yarn@1.22.22 install --frozen-lockfile --ignore-scripts     # once
npm run dev
```

starts the viewer with a session server inside. Open the address it prints, press "Watch together" (the two people on the left), then "Start session". To try it alone, open the link in a second tab. For other devices in your network run `npm run dev -- --host`, open the "Network" address yourself, start the session there and send its link: a link made on `localhost` works only on your own computer. (Over plain http the "Copy link" button cannot copy; it marks the link for you to copy.)

`npm install` does not work in this repository, because one of its packages does not know React 18.

## Run it for others

### With Docker

```
docker build -t dribble .
docker run -d --name dribble -p 8080:8080 -v dribble-data:/data --restart unless-stopped dribble
```

Then open `http://<your server>:8080`. The first build takes a few minutes, and the image is large because all maps are in it.

If you use a folder of your own instead of the volume (`-v /srv/dribble:/data`), it has to belong to the user in the image: `chown -R 1000:1000 /srv/dribble`.

### Without Docker

You need Node 22.18 or newer.

```
npx yarn@1.22.22 install --frozen-lockfile --ignore-scripts
VITE_LIVE_URL=/live npm run build
node server/scripts/precompress.mjs dist
npm run live
```

`npm run live` serves `dist/` and the sessions on port 8080. The third line is optional and makes the page load faster. Run it again after every build.

### With a domain and https

You want https: browsers copy links to the clipboard and lock the mouse only there. Put a reverse proxy in front, and make sure that only the proxy can reach the server itself. With `LIVE_TRUST_PROXY=1` it believes what the proxy says about the address of a visitor, and anyone who could talk to it directly would get past its limits.

```
docker rm -f dribble      # if it runs already; the data stays in the volume
docker run -d --name dribble -p 127.0.0.1:8080:8080 -e LIVE_TRUST_PROXY=1 \
  -v dribble-data:/data --restart unless-stopped dribble
```

Without Docker: `HOST=127.0.0.1 LIVE_TRUST_PROXY=1 npm run live`. The `127.0.0.1` matters in both: ports that Docker opens are open to everyone even when a firewall like ufw says otherwise.

With [Caddy](https://caddyserver.com) this is the whole configuration, certificates included:

```
dribble.example.com {
	reverse_proxy localhost:8080
}
```

With nginx the WebSocket needs a few lines of its own, and large demo files must be let through:

```
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 1h;
    client_max_body_size 300m;
    proxy_request_buffering off;
    proxy_buffering off;
}
```

Whatever is in front has to let files of the size of `LIVE_MAX_DEMO_MB` through. Cloudflare's free plan stops at 100 MB.

### The viewer somewhere else

If the viewer is on Netlify or another static host, build it with the full address of this server and let that site in:

```
VITE_LIVE_URL=https://live.example.com/live npm run build      # the viewer
LIVE_ORIGINS=https://dribble.example.com npm run live           # the server
```

A viewer built without `VITE_LIVE_URL` shows no session button and makes no request.

## Settings

Environment variables, all optional. The server says at the start or in its log when one of them makes no sense.

| Name | Default | |
|---|---|---|
| `PORT`, `HOST` | `8080`, `0.0.0.0` | Where it listens |
| `LIVE_DATA` | `server/data` | Folder for sessions and demo files |
| `LIVE_SITE` | `dist` | The built viewer to serve |
| `LIVE_KEEP_DAYS` | `7` | Days a session is kept after the last visit |
| `LIVE_MAX_DEMO_MB` | `300` | Largest demo file someone can share, at most 300. `0` turns sharing files off; demos.tf and link demos still work |
| `LIVE_MAX_DISK_MB` | `20480` | Room for all sessions together. When it is used up, or the disk has less than 512 MB left, there are no new sessions, files or large boards until some go |
| `LIVE_MAX_SESSIONS` | `2000` | Sessions kept at the same time. When there are more, the oldest empty one makes room |
| `LIVE_ORIGINS` | | Other sites whose viewer may use this server, like `https://dribble.example.com`, separated by commas. `*` for all |
| `LIVE_TRUST_PROXY` | `0` | `1` behind a reverse proxy, and only when nothing else can reach the port |

`GET /live/health` answers 200 while the server runs. `"stores": false` in the answer means that its last write failed: look at the disk, and do not restart it before that, because the newest drawings are only in its memory then.

## What it stores

One folder per session with `session.json` (drawings, names, colours, who is the host) and the demo file, if someone shared one from their disk. Everything is deleted 7 days (`LIVE_KEEP_DAYS`) after the last visit. Whoever has the link can join, so treat it like a password; the host can close the door ("Nobody new") and remove people. The server keeps no log of who was there.

To back it up, copy the data folder. To move it, copy the folder and start the server there: links stay the same as long as the address does.

## Traffic

A session of 10 people costs about 30 KB a second for each of them while everyone moves. A demo file goes up once and down once for each guest: a 60 MB demo for 9 guests is 540 MB. Demos from demos.tf do not go through the server.

## For developers

`npm run test:live` runs the tests, `node_modules/.bin/tsc --noEmit -p server` checks the types (run `npm install --no-package-lock` in `server/` once for Node's own). `scripts/live/` has tests with real browsers. The design is in `specs/live-sessions.md`.
