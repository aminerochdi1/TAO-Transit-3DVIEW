# TAO 3D Viewer Transit

A live 3D map of Orléans with the TAO tram and bus network. Every tram and bus moves on its real route,
stops at its stations, and shows its line, destination, next stops and delay. Tap a stop to see the next
departures for the direction you want, follow a vehicle with "Ride along", or switch to the timetable,
which also works with no internet.

Live: https://167-233-29-166.sslip.io

![New map, live overview](docs/screenshots/new-map/overview-live.jpg)

## Features

- 3D buildings of the whole métropole (IGN), with churches, monuments and museums named and coloured.
- Live trams and buses, refreshed from TAO's real-time feeds; they follow the rails and wait at stops.
- Stop details: lines served, both directions, next departures with real-time times and delays.
- Search for any stop, line filter, "Ride along" camera that follows a vehicle.
- Live or timetable data, and "Save for offline" (PWA): the map and 7 days of timetables without internet.
- Map style: light (Auto, Day, Dusk, Night) and look (Standard, Faded, Mono).
- Works on phones, tablets and desktops.

## From the old map to the new map

The first version used **MapLibre GL JS** with the free **Dark Matter** base map (OpenMapTiles, hosted by
Etalab on data.gouv.fr) and a hand-made night sky. It now uses **Mapbox GL JS** with **Mapbox Standard**:
real lighting with a Day / Dusk / Night choice, 3D trees, better roads and labels, and the tram and bus
lines drawn under the trees. Our own data stays the same: IGN buildings, TAO network, live vehicles.
Without internet the app falls back to the Dark Matter map, which is the one saved for offline use.

| Old map (MapLibre, Dark Matter) | New map (Mapbox Standard) |
|---|---|
| ![Old overview](docs/screenshots/old-map/overview.jpg) | ![New overview](docs/screenshots/new-map/overview-live.jpg) |
| ![Old ride along](docs/screenshots/old-map/ride-along.jpg) | ![New ride along](docs/screenshots/new-map/ride-along.jpg) |

Older screens: [network lines](docs/screenshots/old-map/lines.jpg), [stop departures](docs/screenshots/old-map/departures.jpg).

New map light settings:

| Day | Dusk | Night |
|---|---|---|
| ![Day](docs/screenshots/new-map/light-day.jpg) | ![Dusk](docs/screenshots/new-map/light-dusk.jpg) | ![Night](docs/screenshots/new-map/light-night.jpg) |

More: [2D view](docs/screenshots/new-map/2d-view-live.jpg), [monuments in their own colours](docs/screenshots/new-map/monuments.jpg).

## Tech tree

```
Browser (TypeScript, Vite 8)
├── Mapbox GL JS 3.36 ............ map, 3D buildings, 3D trams and buses (fill-extrusion layers)
│   └── Mapbox Standard style .... base map, lighting presets, 3D trees
├── Service worker + manifest .... PWA, offline copy of map, data and timetables
└── Server-Sent Events ........... one open connection per visitor for live vehicles

Server (Node.js 22, Express 5, TypeScript)
├── GTFS-RT decoder (own code) ... vehicle positions every 20 s, trip updates every 60 s
├── GTFS timetable ............... daily timetable, vehicle timelines along route shapes
├── Live broadcast ............... fetched once for all visitors, gzip, pushed only when it changes
└── Daily log files .............. logs/, one file per day, 7 days kept

Data preparation (Python)
├── build_buildings.py ........... IGN BD TOPO -> vector tiles of buildings and landmark names
└── build_network.py ............. TAO GTFS -> route lines and stops (GeoJSON)

Hosting (Ubuntu 24.04)
├── nginx ........................ HTTPS, gzip, caching, rate limit on the API
├── Let's Encrypt (certbot) ...... free certificate, renewed automatically
├── systemd ...................... app service, weekly timetable refresh
└── deploy/deploy.sh ............. one-command deploy from git
```

Earlier version: MapLibre GL JS 6.20 with the Dark Matter style (kept in `../OldMap/` for reference).

## Open data and sources

| What | Source | Licence / terms |
|---|---|---|
| 3D buildings, heights, landmarks | IGN BD TOPO v3.5, Loiret (D045) | Licence Ouverte 2.0 (Etalab) |
| Network: lines, stops, timetable, route shapes (the rails and bus routes) | TAO GTFS on transport.data.gouv.fr | Licence Ouverte 2.0 |
| Live delays and predicted times | TAO GTFS-RT trip updates (ara-api.enroute.mobi) | Licence Ouverte 2.0 |
| Live vehicle positions | TAO GTFS-RT vehicle positions (ara-api.enroute.mobi) | Not stated by the operator |
| Orléans Métropole outline | geo.api.gouv.fr (EPCI 244500468) | Licence Ouverte 2.0 |
| Online base map, 3D trees, fonts | Mapbox Standard, © Mapbox © OpenStreetMap contributors | Mapbox Terms of Service; OSM data under ODbL |
| Offline base map | Dark Matter on openmaptiles.geo.data.gouv.fr (Etalab), © OpenMapTiles © OpenStreetMap contributors | OSM data under ODbL |
| 3D tram and bus models | Built in code from photos of the Orléans tram (no external model files) | This project |

## Run locally

Node.js 22.12 or later.

```
cp .env.example .env     # then put your Mapbox public token (pk.) in .env
npm install
npm run dev              # http://localhost:3000
npm run build            # type check and production build
npm start                # run the production build
```

The server expects the prepared map data in `../data` and the TAO timetable in `../gtfs`
(see `../docs/DEPLOYMENT.md` and the scripts in `../scripts`, next to this repository).

## Deploy

```
git push origin main
./deploy/deploy.sh           # update the server
./deploy/deploy.sh --data    # also upload map data
./deploy/deploy.sh --setup   # first time: nginx, HTTPS, service
```

Settings go in `deploy/deploy.env` (copy `deploy/deploy.env.example`). Details: `../docs/DEPLOYMENT.md`.

## Licence

The code of this project is under the **PolyForm Noncommercial License 1.0.0** (see `LICENSE.md`):
free for personal use, study and research, and for charities, schools, public research bodies and
government institutions; **no commercial use**.
For any commercial use, ask the author for a separate licence.

The data the app shows is not covered by this licence: it stays under its own terms
(see "Open data and sources" above).
