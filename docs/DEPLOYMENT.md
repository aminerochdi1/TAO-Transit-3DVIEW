
## Admin dashboard and visit statistics

`/admin` shows the server status (open maps, live feed, memory, load, disk, latest log lines) and the
visit statistics (daily totals only, kept 90 days, in `/opt/tao3d/stats/stats.db`).

Set the login once on the server (asks for a user name and a password, stored hashed in `.env`):

    cd /opt/tao3d/app && sudo -u tao npm run admin-password && sudo systemctl restart tao3d

`deploy.sh` keeps these lines when it updates the Mapbox token. Locally: `npm run admin-password` in `src/`.

Country and region come from the free DB-IP "IP to City Lite" database (CC BY 4.0, credit on the
privacy pages), in `/opt/tao3d/geoip/`, refreshed on the 3rd of each month by the `tao3d-geoip` timer
(`deploy/update-geoip.sh`). Without it, visits are still counted, without region.
