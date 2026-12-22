# MourningStar Command

Fork of [World Monitor](https://github.com/koala73/worldmonitor) by Elie Habib / koala73,
rebranded for Knightmare Productions (MourningStar). Upstream commit cloned Dec 21, 2026:
`7f892c7538a15f069f9f9283e2d8c6c2ff46c1de`.

Adam's rulings: runtime on CashSurface (home node), **no sign-in** — the dashboard
opens straight to the map; the frontend's anonymous session token is minted
automatically and is not a login. Visible name: **MourningStar Command**
(formerly Knightmare Monitor; repo rename is a GitHub Settings step).

## License
AGPL-3.0, preserved intact (see LICENSE). Copyright (C) 2026 Elie Habib for upstream code.
If this is hosted publicly, the corresponding source must remain available under AGPL-3.0.
Upstream name/trademark not claimed.

## Architecture on CashSurface (no Docker)
- Static shell: Vite `dist/` served by `km_server.py` on :8780 (LAN + Tailscale),
  `/api/*` proxied to the sidecar with the internal local token; `/api/local-` blocked.
- API sidecar: upstream `src-tauri/sidecar/local-api-server.mjs` (LOCAL_API_MODE=docker,
  :8781) dispatching bundled handlers from `api/` (built with `docker/build-handlers.mjs`,
  217 routes, no node_modules needed at runtime).
- Redis replacement: `knightmare/redis-shim.mjs` — in-memory Upstash-REST-compatible
  shim (127.0.0.1:8079, bearer token, JSON snapshot persistence, 256MB LRU cap).
  Implements the seed-lock EVAL family; other Lua returns `Command not allowed: EVAL`
  so @upstash/ratelimit falls back to fixed-window INCR+EXPIRE, same as upstream's
  redis-rest proxy.
- Supervisor: `knightmare/km-supervisor.mjs` — generates `km-secrets.json` on the host
  (never committed), runs shim + sidecar with restart, and seeds core keyless feeds
  every 30 minutes (earthquakes, natural events, weather alerts, crypto/stablecoins,
  prediction markets, cyber threats, submarine cables, fear/greed, FX, market and
  commodity quotes, climate, unrest, military flights, GDELT, BIS).
- No paid keys. Keyed feeds (ACLED, NASA FIRMS, AISStream vessels, FRED/EIA,
  OpenRouter AI briefs, X/Telegram) stay degraded/empty until free keys are added.
  AIS relay not run yet, so live vessel layer is degraded.

## Next modifications
1. Knightmare black/red gothic theme, signature ◈.
2. Six desks as layers/panels: Geopolitics, US, World, Tech, Science, Local.
3. Local layer: Stephenville/Erath County — Beneath the Surface News, Erath Comanche Scanner.
4. Council panel owners (Paimon signals, Watcher conflicts, Bune markets...).
5. Embed as KnightmareHomeDashboard center, replacing current globe frame.
6. Existing Knightmare Globe repo (adamdcash2k-sudo/news) stays separate until Adam rules merge/replace.
