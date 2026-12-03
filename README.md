# TAO 3D Viewer (app)

Web app: Node.js server (Express) + TypeScript frontend (Vite, MapLibre). See `../docs/PROJECT_PLAN.md` for the full plan.

## Requirements

- Node.js 22.12 or later (required by Vite 8)

## Commands

```
npm install
npm run dev          # http://localhost:3000, hot reload for web/, server restarts on server/ changes
npm run build        # type-check + build web (dist/web) + compile server (dist/server)
npm run start        # run the production build
npm run typecheck
```

Environment variables: `PORT` (default 3000), `DATA_DIR` (default `../data`).

## Structure

```
server/          Node.js server: API, map data, serves the frontend
  index.ts       later: GTFS-RT feed polling + /api/vehicles
web/             frontend (Vite root)
  index.html
  main.ts        MapLibre map
shared/          constants used by both sides (base map style, Orléans view, feed URLs)
dist/            build output (ignored)
../data/         prepared map data served at /data (PMTiles, GeoJSON)
```

## Why a server

The TAO real-time feeds send no CORS header, so browsers cannot call them. The server polls them once, caches, and serves JSON to every client.

## Data sources

- Base map: IGN Plan IGN vector tiles (data.geopf.fr, no API key)
- Real-time: TAO GTFS-RT feeds on ara-api.enroute.mobi
