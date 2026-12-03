<p align="center">
  <img src="frontend/public/favicon.svg" alt="Aurum Logo" width="76" height="76" />
</p>

<h1 align="center">Aurum</h1>

<p align="center">
  <strong>Real-Time OSRS Grand Exchange Intelligence Terminal</strong><br />
  <sub>Active Flipping · Timezone-Aware Overnight Swings · 3-Horizon Walk-Forward ML · Deterministic Arbitrage</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/FastAPI-Async%20WebSockets-009688?style=flat-square&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/React-18%20%C2%B7%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18 & TypeScript" />
  <img src="https://img.shields.io/badge/SQLite-WAL%20Mode-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite WAL" />
  <img src="https://img.shields.io/badge/GE%20Tax-2%25%20Exact%20(5M%20Cap)-F59E0B?style=flat-square" alt="2% GE Tax Exact" />
</p>

<p align="center">
  <img src="docs/aurum-hero.png" alt="Aurum — Real-Time OSRS Grand Exchange Terminal Preview" width="920" />
</p>

---

**Aurum** is a self-hosted, real-time Old School RuneScape (OSRS) Grand Exchange market intelligence terminal powered by the [OSRS Wiki Real-Time Prices API](https://oldschool.runescape.wiki/w/RuneScape:Real-time_Prices).

Designed with an **Obsidian Quant** interface for speed and signal clarity, Aurum streams live updates across **4,600+ tradeable items** over WebSockets, enforces exact **May 2025+ 2% Grand Exchange tax rules** (including the 5M GP cap and Jagex's tax-exempt item list), trains leak-free **walk-forward ML** models across `30m`, `4h`, and `12h` horizons, and shifts **30-day hourly diurnal curves** into your local timezone for overnight flipping.

---

## Highlights

| Module | What It Does |
| :--- | :--- |
| **Market** | Unified 6-column live tape with instant presets (`Top Flips`, `Fast`, `Big Margin`, `Alch`, `All`), collapsible filters, bankroll & P2P/F2P sizing, `ML Boost` ranking, 1-click price copy, and a persistent **Watch Bar** with 24h SVG sparklines. |
| **Overnight** | Timezone-aware **Master–Detail Sleep-to-Day Planner** — auto-detects your browser timezone (`Intl.DateTimeFormat`) with inline Bed/Wake controls, overlays 30-day local diurnal waves with `SLEEP` & `MORNING` zones and ML 12h targets, provides an interactive **Safe / Balanced / Bold** pricing ladder, and saves lightweight **Tonight's Picks** in SQLite. |
| **Drops** | Dedicated panic-dump & mean-reversion monitor with live staleness grading (`Fresh <30m`, `Active <3h`, `Aging <12h`, `Stale 12h+`), 1-gp fat-finger/junk filtering, and realistic bounce targets. |
| **Item Terminal** | Full-width curved TradingView `lightweight-charts` view (`LIVE`, `24H`, `7D`, `30D`, `90D`, `1Y`) with seamless left-edge history continuation, glowing non-overlapping **AI Path** milestone pills, optional **VWAP** & **Tax Breakeven** lines, **A→B Tax-Adjusted Measure** tool, synced **Volume / CVD / OFI Pressure** pane, and 3 streamlined visual decision cards (**AI Flip Odds**, **Buying vs. Selling**, **48h Price Zone**). |
| **Arbitrage** | Real-time deterministic post-tax margins for **GE Item Sets**, **Bob Barter Potion Decanting**, **Zahur Herb Cleaning**, **Processing**, and **High Alchemy** (anchored to live Nature Rune prices). |
| **ML & System** | Strictly causal walk-forward **HistGradientBoosting** lab (`30m` 5m-candle microstructure, `4h` intraday, `12h` overnight) with out-of-sample equity curves, live accuracy grading, and 1-click SQLite WAL maintenance & backfill tools. |

---

## Architecture

```text
OSRS Wiki Real-Time Prices API (/mapping, /latest, /5m, /1h, /timeseries)
        │
        ▼
┌──────────────────────────────────────────────────────────────┐
│  FastAPI Backend (Python 3.11+ · asyncio · httpx · NumPy)    │
│  • Tiered 20s Cold Bootstrap + Downtime Gap-Filler           │
│  • In-Memory Market Engine (4,600+ items, <40ms recompute)   │
│  • Exact 2% GE Tax Engine & Deterministic Arbitrage Scanner  │
│  • 30-Day Local Diurnal Profiles & Walk-Forward GBDT ML      │
│  • REST API + Live WebSocket Push                            │
└───────────────┬──────────────────────────────┬───────────────┘
                │                              │
                ▼                              ▼
      SQLite (WAL Mode)              React 18 + TypeScript SPA
   • 5m: 14d · 1h: 90d            • Tailwind CSS v4 (Obsidian Quant)
   • 24h: Permanent Rollups       • Code-Split Vite Bundle
   • Picks, Watchlist & ML Logs   • TradingView Lightweight Charts
```

### Tiered Bootstrap & Data Pipeline
- **Fast Cold Start (~20s):** Fetches `/mapping`, `/latest`, 24h of `/1h`, and 2h of `/5m` (~50 API calls) so the terminal is tradable immediately.
- **Background Enrichment:** Quietly backfills up to **90 days of hourly candles**, computes permanent daily (`24h`) rollups and **30-day hour-of-day diurnal profiles**, and serves deep chart windows (`30D`, `90D`, `1Y`) seamlessly via SQLite + `/timeseries` merge.
- **Warm Restarts (~1–2s):** Only missing buckets since last shutdown are pulled.

### Grand Exchange 2% Tax Engine
Accurately models OSRS's May 2025+ Grand Exchange tax rules everywhere (Market, Overnight, Drops, Arbitrage, ML targets, and Chart Measure):
- **2%** seller tax, floored per unit (`floor(sell_price * 0.02)`).
- **5,000,000 GP** maximum tax cap per unit (reached at `250M+` GP mega-rares).
- **0 GP** tax below `50 GP` and across Jagex's explicit tax-exempt list (Bonds, Mind runes, Energy potions, listed foods, low-tier ammo, standard teleports, and basic tools).

---

## Quick Start

### Option 1: Docker (Recommended — Single Container)

```bash
git clone https://github.com/Ario98/aurum-osrs.git
cd aurum-osrs
cp .env.example .env
```

Edit `.env` and set a descriptive `WIKI_USER_AGENT` (required by OSRS Wiki API etiquette, e.g., app name + GitHub/Discord contact), and set `APP_PASSWORD` if exposing publicly:

```bash
docker compose up -d --build
```

Open **http://localhost:8000**.

### Option 2: Local Development (Hot Reload)

**Backend (Python 3.11+):**
```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8000
```

**Frontend (Node 20+):**
```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173** (Vite proxies `/api` and `/ws` to port `8000`).

---

## Configuration (`.env`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `WIKI_USER_AGENT` | *(required)* | Descriptive `User-Agent` header with contact info per OSRS Wiki API policy. |
| `PORT` | `8000` | HTTP port exposed by Docker Compose. |
| `DATABASE_PATH` | `./data/osrs_terminal.db` | Path to the SQLite WAL database file. |
| `APP_PASSWORD` | *(empty)* | Enables session-cookie login when set. Leave blank for local or private Tailnet use. |
| `SESSION_SECRET` | *(change in prod)* | Random 32-byte hex secret used to sign auth cookies. |
| `DEFAULT_CASH_STACK` | `25000000` | Starting bankroll used for trade sizing (editable live in the top bar). |
| `DEFAULT_GE_SLOTS` | `8` | Default slot count (`8` for P2P, `3` for F2P). |
| `DEFAULT_MEMBERS` | `true` | Starting P2P/F2P market mode (toggleable live in the top bar). |
| `DOMAIN` | `flip.yourdomain.com` | Optional public domain for automatic Let's Encrypt HTTPS via `deploy/docker-compose.prod.yml`. |

---

## Self-Hosting & Deployment

Aurum runs smoothly on an inexpensive Linux VPS (e.g., Hetzner CX22 — 2 vCPU / 4 GB RAM, using ~500 MB SQLite storage at 90 days of hourly history):
- **One-Command VPS Deploy:** `deploy/deploy-vps.ps1` compiles the frontend locally, uploads code atomically (preserving `.env` and SQLite DB), installs dependencies via `uv`, restarts `osrs-terminal.service`, and verifies `/health`.
- **Private Tailnet HTTPS (Zero Open Ports):** Serve privately over `tailscale serve` for instant encrypted desktop & mobile access.
- **Public HTTPS with Caddy:** See [deploy/hetzner-setup.md](deploy/hetzner-setup.md) and `deploy/docker-compose.prod.yml` for automatic Let's Encrypt TLS + rolling SQLite backups.

---

## Verification

```bash
# Backend unit & API suite
cd backend && pytest -v

# Frontend strict TypeScript & production bundle check
cd frontend && npm run build
```

---

## Disclaimer & API Etiquette

- Aurum is a **read-only market analytics terminal**. It never automates, injects into, or interacts with the Old School RuneScape game client.
- Always set a unique, descriptive `WIKI_USER_AGENT` in `.env` and follow the [OSRS Wiki Real-Time Prices API](https://oldschool.runescape.wiki/w/RuneScape:Real-time_Prices) acceptable use guidelines.

<p align="center">
  <sub>Forged by <a href="https://github.com/Ario98">Ario</a> ♥</sub>
</p>
