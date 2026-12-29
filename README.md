# Home Ops (Home Breaker Panel) v2.0.2

Self-hosted home operations, electrical panel, maintenance, project, and asset platform running in a single lightweight Docker container with SQLite persistence.

![Home Ops Overview Dashboard](docs/screenshots/overview.png)

## Screenshots

| Visual Electrical Panel & Load Tracking | Multi-Layer House Map & Emergency Shutoffs |
| :---: | :---: |
| ![Visual Electrical Panel](docs/screenshots/electrical-panel.png) | ![Multi-Layer House Map](docs/screenshots/floor-map.png) |
| **Bidirectional Split Circuit Trace** | **Scheduled Maintenance & History** |
| ![Bidirectional Split Circuit Trace](docs/screenshots/trace-view.png) | ![Scheduled Maintenance](docs/screenshots/maintenance.png) |

## Features

- **Home Overview & Annual Spend Analytics**: At-a-glance dashboard for overdue/upcoming maintenance, active project budgets, expiring warranties (60 days), low-stock consumables, flagged electrical accessories, and stacked monthly/category spend charts.
- **Visual Electrical Panels & Upgrade Planner**: Modern toggle load centers, subpanels, and **Bulldog (ITE/Siemens) Pushmatic** split-bus ("Rule of Six") panels, outlet/appliance load tracking, bidirectional circuit tracing, and side-by-side upgrade cutover planning.
- **Multi-Layer House Map**: Interactive SVG floor plans with electrical fixtures plus toggleable **Plumbing**, **HVAC & Gas**, **Network**, and **Safety** pins (with emergency shutoff highlights, photos, and linked assets).
- **Scheduled Maintenance & Projects**: Recurring interval/seasonal tasks, built-in templates, completion logs with photos, `.ics` calendar export, and improvement projects with checklists, expenses, budgets, permits, and progress photos.
- **Assets, Consumables, Room Specs, Documents & Vendors**: Appliance/asset registry with warranties, parts/consumables stock tracking (filter sizes, bulbs, batteries, reorder alerts), paint swatches/finishes, PDF/image document vault, and contractor/vendor directory.
- **Emergency Sheet, Home Timeline & QR Labels**: Printable Emergency Shutoff & Quick-Reference Sheet, unified "Carfax for the house" Home Timeline, hash deep-links (`#panel=`, `#asset=`, `#project=`, `#task=`, `#pin=`), and CSP-safe printable SVG QR labels.
- **Multi-User Household Access & Share Links**: Role-based accounts (`admin`, `member`, `viewer`) plus revocable, optionally expiring read-only **Emergency** and **Contractor** share links (`#share=<token>`).
- **Outbound Reminder Notifications**: Scheduled and on-demand HTTP digests for overdue/due-soon tasks, expiring warranties, and low-stock consumables via **ntfy**, **Pushover**, **Discord**, **Slack**, or generic webhook.
- **Backups & Global Search**: Atomic `.zip`/`.json` export & restore (including uploaded images and documents) and `Cmd/Ctrl+K` search across all home records.

## Quick Start (Docker Compose)

Create a `docker-compose.yml` file (no repo clone required):

```yaml
services:
  home-ops:
    image: ghcr.io/nathansucher/home-ops:latest
    container_name: home-ops
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:8080"
    volumes:
      - ./data:/data
    environment:
      PORT: "8080"
      DATA_DIR: "/data"
      COOKIE_SECURE: "auto"
      TRUST_PROXY: "false"
      # Optional: seed initial admin credentials on first startup only (minimum 8-char password; remove after first boot)
      # APP_USERNAME: "admin"
      # APP_PASSWORD: "change-me-please"
      # APP_PASSWORD_FILE: "/run/secrets/app_password"
```

Pull the latest image and start it immediately:

```bash
docker compose pull && docker compose up -d
```

Then open `http://localhost:8080` (configure your admin login on first visit, or set `APP_USERNAME` and `APP_PASSWORD` above).

- **Persistence & Backups**: All data (`breaker-panel.db` and `uploads/`) is stored in `./data`. Admins can also export/import full ZIP backups from **Backup & Restore** in the top bar (backups cover household records, documents, and uploaded images; login credentials, household user accounts, share links, and notification channels remain instance-local and are preserved on restore).
- **Updating**: Run `docker compose pull && docker compose up -d`.
- **Building from source**: If you cloned the repository, run `docker compose up -d --build`.

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | Listen address inside the container. |
| `PORT` | `8080` | HTTP port inside the container. |
| `DATA_DIR` | `./data` (`/data` in Docker) | Directory storing `breaker-panel.db` and `uploads/`. |
| `STATIC_DIR` | `../client/dist` (`/app/static` in Docker) | Path to built frontend static assets. |
| `COOKIE_SECURE` | `auto` | `auto` (checks `X-Forwarded-Proto: https` when `TRUST_PROXY=true`), `true`, or `false`. |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For` / `X-Real-IP` / `X-Forwarded-Host` / `X-Forwarded-Proto` from a reverse proxy. |
| `APP_USERNAME` | *(unset)* | Optional initial admin username (seeded only when DB has no user). |
| `APP_PASSWORD` | *(unset)* | Optional initial admin password (min 8 chars, seeded only when DB has no user; must be paired with `APP_USERNAME`). |
| `APP_PASSWORD_FILE` | *(unset)* | Path to a file/Docker secret containing the initial admin password (preferred over `APP_PASSWORD`). |

## CLI Subcommands

- Healthcheck (used by Docker `HEALTHCHECK`):
  ```bash
  home-ops --healthcheck
  ```
- Reset a local owner or household user password directly against SQLite (reads password from stdin):
  ```bash
  printf '%s\n' '<new_password>' | docker compose exec -T home-ops home-ops reset-password <username> --password-stdin
  ```

## Local Development

**Backend (Rust):**
```bash
cd server
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo run
```

**Frontend (React + Vite + Tailwind CSS v4):**
```bash
cd client
npm ci
npm run build
npm run dev
```
