# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.4] - 2026-12-29

### Added

- Quantity support (`0009_project_expense_quantity.sql`, default `1`, validated `1..=100,000` with overflow checks) for project expense items, treating `amount_cents` as unit price and computing `amount_cents * quantity` across project budget rollups, overview spend analytics, Home Timeline, and backup export/import (with legacy backup compatibility).
- Quantity input, Unit price field, and `Qty` / `Unit` / `Total` columns in the Project Detail Budget & Expenses view.

## [2.0.3] - 2026-12-29

### Added

- Optional `http(s)` link URL (`0008_project_expense_url.sql`, validated and preserved in backup export/import with legacy backup compatibility) and inline editing for project expense items.

### Fixed

- Projected circuit load calculations and electrical warnings (`circuit_overload`, `circuit_high_load`, `fixture_voltage_mismatch`) for planned panel upgrades before cutover across move, merge, split (with per-fixture overrides), and retire mappings on `GET /api/upgrades/{id}`, `GET /api/panels/{id}`, and `GET /api/breakers/{id}/loads`, without double-counting after cutover or leaking planned overloads into `GET /api/overview`.
- Updated the breaker delete confirmation dialog on planned panels to note that deleting removes upgrade circuit mappings rather than unlinking live floor-plan fixtures.

## [2.0.2] - 2026-12-29

### Added

- NEC 210.20(A) duty-cycle classification (`continuous`, `intermittent`, `temporary`) for outlet accessories with migration `0007_accessory_duty_cycle.sql` backfilling all 95 catalog items, inline duty-cycle selectors in the fixture editor, and a Continuous / Intermittent / Max Temp / NEC design / All-on peak breakdown in the breaker load card and tooltips.
- Home Ops application screenshots in `README.md` (#80).

### Changed

- Circuit load calculations now apply the NEC 125% (80%) continuous-load rule only to continuous loads (3h+ accessories and light fixtures), count temporary loads by the largest single-unit draw in operating/design load, and retain the simultaneous sum as `connected_peak_amps`.
- `GET /api/overview` overloaded circuits and panel `circuit_overload` / `circuit_high_load` warnings now use duty-cycle operating and NEC design loads so brief/temporary appliances no longer trigger false continuous-load or overload alerts.
- Backup export/import preserves and validates `duty_cycle` while remaining backwards-compatible with legacy backups lacking the field.

## [2.0.1] - 2026-12-27

### Added

- Overloaded electrical circuits count and list on `GET /api/overview` and in the Overview dashboard, linking directly to the affected breaker (#69, #76).
- Document metadata editing modal (`PUT /api/documents/{id}`) in the Document Vault (#69, #76).
- Global search hit jumping for Documents, Vendors, and Consumables with automatic filter clearing, highlighting, and scrolling into view (#70, #77).

### Changed

- SQLite now uses `temp_store = MEMORY`, and `docker-compose.yml` mounts a 64 MB `noexec,nosuid,nodev` `tmpfs` at `/tmp` (#66, #73).
- Backup `.zip` export and import now stream through temp files with RAII cleanup and startup orphan sweeping, using a dedicated 180s timeout separate from the 30s default API timeout (#66, #73).
- Renamed backup filenames to `home-ops-backup.zip` and `home-ops-backup.json`, and documented that instance-local user accounts, share links, and notification channels are excluded from backups (#66, #73).
- `Config::from_env()` now surfaces explicit errors for invalid `APP_PASSWORD_FILE` or non-UTF-8 env vars, and `reset-password` validates flags strictly without echoing `=value` secrets (#67, #74).
- Installed the Docker image binary at `/usr/local/bin/home-ops` (used by `ENTRYPOINT`, `HEALTHCHECK`, and CLI usage/docs) with a `/usr/local/bin/home-breaker-panel` compatibility symlink.

### Fixed

- Enforced read-only viewer gating across Floor Canvas, Floors, Split Trace, Project Detail, Upgrade Planner, and Panels views, and fixed the archived-panel banner condition (#65, #72).
- Resolved header overlap and overflow at `768px`–`899px` viewports, formatted source panel specs and omitted `STANDARD` protection labels on cutover sheets, and prevented dual floor/system-pin inspector collisions (#68, #75).
- Fixed `Purchased` vs `Installed` date labels on assets and timeline, and included active-project purchased/ordered expenses in the Home Timeline without duplicating completed project summaries (#69, #76).
- Added a nested-dialog `Tab`/`Shift+Tab` focus trap in `Modal`, bound `htmlFor`/`id` labels across all form components, disabled the Admin Settings close button while busy, added `#pin=` deep-link error alerts and race guards, improved print pagination/padding and dark-mode print contrast, and applied Light Mode styling to loading/error/login/setup screens (#70, #77).

### Security

- Hardened notification SSRF filtering to block loopback, unspecified, cloud metadata, Azure WireServer, NAT64, and IPv4-translated ranges while preserving RFC1918 LAN delivery; added `.no_proxy()`, send-time URL re-validation, typed `BlockedAddressError`, sanitized reqwest/HTTP errors (no URL or token leakage), digest error recording, 1-hour error backoff, and clearing status/error fields on destination or credential changes (#64, #71).

## [2.0.0] - 2026-12-24

### Added

- Home Ops dashboard with Overview, overdue/upcoming maintenance, active project budgets, 60-day warranty alerts, low-stock consumables alerts, and stacked monthly/category Annual Spend Analytics.
- Scheduled Maintenance with recurring interval/seasonal tasks, built-in templates, completion logs and photos, and `.ics` calendar export.
- Home Improvement Projects tracker with checklists, expenses, budgets, permits, and progress photos.
- Assets hub with Appliances & Assets, Room Specs (paint swatches/finishes), PDF/image Document Vault, Vendors directory, and Consumables & Parts inventory.
- Multi-layer house map (`Plumbing`, `HVAC & Gas`, `Network`, `Safety` pins with emergency shutoff flags and photos), Printable Emergency Shutoff Sheet, unified Home Timeline, hash deep-links, and CSP-safe SVG QR labels.
- Multi-user household RBAC (`admin`, `member`, `viewer`) and revocable read-only Emergency/Contractor share links (`#share=<token>`).
- Outbound HTTP reminder notifications (`ntfy`, Pushover, Discord, Slack, generic webhook) with SSRF/DNS validation and a 15-minute scheduled digest runner.

### Changed

- Rebranded UI from Home Breaker Panel to **Home Ops** while preserving existing crate, binary, and SQLite filenames (Docker image is now published at `ghcr.io/nathansucher/home-ops`).
- Enforced role-based access control on all API endpoints, moved backup export/import to admin-only, and updated `reset-password` CLI to support household accounts safely.

## [1.1.4] - 2026-12-14

### Fixed

- Widened the Trace view container (`1680px`) and enforced a `480px` minimum panel column width so the breaker panel is not squashed alongside the enlarged floor plan.

## [1.1.3] - 2026-12-14

### Changed

- Enlarged the floor plan pane in Trace view (`SplitTraceView`) and added zoom, fit, and expand/split controls.

## [1.1.2] - 2026-12-14

### Added

- Wall switches now support attaching 120V accessory loads (e.g., dishwasher or disposal switches) while defaulting to 0A when no loads are attached.

## [1.1.1] - 2026-12-14

### Added

- Expanded outlet accessory catalog with 120V furnace blower motor, 240V electric air handler/furnace, and additional household, homelab, utility, workshop, and 240V equipment options.

### Changed

- Circuit load calculations now include light fixtures (0.5A default per fixture) while excluding wall switches.

## [1.1.0] - 2026-12-13

### Added

- Outlet accessories catalog with per-circuit load calculation and overload warnings.
- Trace view fixture reassignment to move a fixture to a different breaker.
- SVG favicon and tooltips for the By Circuit and Gen floor plan buttons.

### Changed

- Floor plan canvas controls, SVG label layout, and split trace usability.
- Panel, search, and upgrade planner workflow ergonomics.
- Destructive actions, including fixture deletion, now ask for confirmation.
- Breakers now require a circuit label.
- Opening an empty half-slot defaults the breaker geometry to tandem.
- Clearer split-bus lower-bus main error message and modal hint.
- Multi-arch release images are built natively on amd64 and arm64 runners.

### Fixed

- Light mode SVG canvas, contrast, and theme persistence.
- Mobile (390px) panel and table overflow, plus modal accessibility (Escape to close, focus handling, accessible labels).
- Floor canvas interactions, polygon validation, and floor and fixture modal behavior.
- Cross-tab jump state and trace hover behavior.
- Print views: isolated sheets, deduplicated multi-pole rows, and cutover accessories included.
- Upgrade planner: mapping row sync, autosave before print, locked accessories, and ready status preserved on revert.
- Panel and breaker editor validation for slot counts, split-bus bounds, geometry snapping, and custom amperage.
- `index.html` is now revalidated so browsers load the new app bundle after an upgrade.

### Security

- Hardened authentication and sessions (password length limit, session rotation and caps, proxy header trust behind `TRUST_PROXY`).
- Hardened backup import and export, upload handling, and input validation.
- Added HTTP security headers, request timeouts, and per-route body limits.
- Hardened the reset-password CLI, Docker image, and CI workflows.

## [1.0.0] - 2026-12-10

Initial stable release of **Home Breaker Panel** — a self-hosted residential circuit breaker and house floor plan tracker running in a single lightweight Docker container with SQLite persistence.

### Added

- **Visual Electrical Panels**:
  - Modern toggle load centers, subpanels, and **Bulldog (ITE/Siemens) Pushmatic** split-bus ("Rule of Six") panels.
  - Multi-pole, tandem, and quad breaker layouts with amperage, wire gauge, and GFCI/AFCI protection tracking.
  - Panel accessories tracking (surge protectors, energy monitors, generator interlocks, etc.).
- **Interactive Multi-Floor Layout**:
  - Multi-floor SVG room builder with optional floor-plan image underlay.
  - Typed electrical fixture pins (outlets, switches, lights, appliances, hardwired loads, junction boxes) linked to circuits.
- **Bidirectional Circuit Tracing & Search**:
  - Split-view trace from any breaker to its fixtures and rooms, or from any fixture back to its breaker and upstream GFCI.
  - Global search across panels, breakers, rooms, and fixtures.
  - Printable breaker panel directory sheets.
- **Panel Upgrade & Replacement Planner**:
  - Side-by-side panel upgrade planning with circuit mapping, automatic parts lists, printable cutover sheets, and atomic cutover execution.
- **Backup & Restore**:
  - Full `.zip` export and restore of the SQLite database and uploaded floor plan images with safety validation.
- **Security, Auth & Single-Container Deployment**:
  - Single-user Argon2id password authentication with `HttpOnly` session cookies and configurable `COOKIE_SECURE` handling.
  - CLI subcommands for Docker healthchecks (`--healthcheck`) and local password resets (`reset-password`).
  - Multi-stage non-root Docker image with automated GHCR release publishing.
