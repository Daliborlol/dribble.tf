# The viewer and the live session server in one image: server/README.md says how to run it.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json yarn.lock ./
# No install scripts: only the map tools need them
RUN yarn install --frozen-lockfile --ignore-scripts
COPY . .
# The sessions are on the same address as the viewer. No TF2 assets: those are for one's own computer only.
ENV VITE_LIVE_URL=/live VITE_ASSET_PACK_URL=off VITE_APP_ASSET_URL=
RUN yarn build && node server/scripts/precompress.mjs dist

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/dist dist
COPY --from=build /app/server/package.json server/package.json
COPY --from=build /app/server/src server/src
COPY --from=build /app/src/live/shared src/live/shared
ENV PORT=8080 LIVE_DATA=/data
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT:-8080}/live/health" || exit 1
CMD ["node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "server/src/main.ts"]
