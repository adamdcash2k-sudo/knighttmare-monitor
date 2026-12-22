# Knightmare Monitor

Fork of [World Monitor](https://github.com/koala73/worldmonitor) by Elie Habib / koala73,
rebranded for Knightmare Productions (MourningStar). Upstream commit cloned Dec 21, 2026:
`7f892c7538a15f069f9f9283e2d8c6c2ff46c1de` (2026-12-22, "fix(news): preserve RSS charset through the relay (#12831)").

## License
AGPL-3.0, preserved intact (see LICENSE). Copyright (C) 2026 Elie Habib for upstream code.
If this is hosted publicly, the corresponding source must remain available under AGPL-3.0.
Upstream name/trademark not claimed; "Knightmare Monitor" is the fork's own name.

## Changes so far (minimal rebrand only)
- Name/title: World Monitor -> Knightmare Monitor (index.html title/meta, package name).
- No functional changes yet. Working like upstream first, per Adam's Dec 21, 2026 order.

## Run / deploy
- Local dev: Node 24, `npm install`, `npm run dev` (Vite, runs with no env vars; feature data sources may need keys, see .env.example).
- Full stack self-host: Docker (dashboard, Redis, AIS relay, seeded data) per SELF_HOSTING.md — candidate hosts: Leviathan / CashSurface.
- GitHub: source + Actions build. GitHub Pages static viability TBD by build test: the app is a Vite SPA, but live data layers call API/relay endpoints, so Pages alone likely serves the shell with degraded/keyless layers unless APIs point at a running server.

## Next modifications (after working on GitHub)
1. Knightmare black/red gothic theme, signature ◈.
2. Six desks as layers/panels: Geopolitics, US, World, Tech, Science, Local.
3. Local layer: Stephenville/Erath County — Beneath the Surface News, Erath Comanche Scanner.
4. Council panel owners (Paimon signals, Watcher conflicts, Bune markets...).
5. Embed as KnightmareHomeDashboard center, replacing current globe frame.
6. Existing Knightmare Globe repo (adamdcash2k-sudo/news) stays separate until Adam rules merge/replace.
