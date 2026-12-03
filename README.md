# VoltTwin Studio

A local battery-pack workbench for early design work. You build a module in an interactive 3D editor, set the environment and a test protocol, and run a real simulation. You can then inspect the results on the 3D model, compare design variants, and save or export everything.

Two simulation engines are included:

- **Pack Network** (the default): an equivalent-circuit electrical model of every cell (Rint or 1-RC) in a series chain of parallel groups. It is coupled to a transient thermal network built from the geometry: cells, contacts, enclosure panels, interior air, cooling plates, liquid loops and forced-air streams. A BMS state machine sits on top.
- **PyBaMM Cell Study**: a real PyBaMM 26.11 electrochemical simulation (SPM, SPMe or DFN) of one representative cell. It runs only for cells that have a validated parameter set (LG M50 / Chen2020).

Every number, curve and heatmap colour in the UI comes from a solver result returned by the backend. Results are model estimates under the stated assumptions. They are not measured data and not a safety certification.

![Results view](docs/screenshots/e2e-08-results.png)

## Quick start (macOS / Linux)

Requirements:
- Python 3.12–3.14 with [uv](https://docs.astral.sh/uv/)
- Node 20 or newer with npm
- No API keys, accounts, cloud services or paid solvers

```bash
./scripts/dev.sh            # installs deps on first run, starts both processes
# open http://127.0.0.1:5180/
```

Or start the two processes by hand:

```bash
# 1. backend: FastAPI + solvers + SQLite, on http://127.0.0.1:8765
cd services/api
uv sync
.venv/bin/uvicorn volttwin.api.app:app --host 127.0.0.1 --port 8765

# 2. web client: Vite dev server, which proxies /api to the backend
cd apps/web
npm ci
npx vite --host 127.0.0.1 --port 5180
```

| Process | Default address | Health check | Notes |
|---|---|---|---|
| Backend | `127.0.0.1:8765` | `GET /api/health` returns status, PyBaMM version, worker count and the number of jobs interrupted by the last restart | Data is stored in `services/api/var/` (set `VOLTTWIN_DATA` to change). Runs execute in 2 worker processes. |
| Web | `127.0.0.1:5180` | page loads; the status dot in the header turns green | `VOLTTWIN_API` points the proxy at another backend. Vite allows only one dev server per checkout unless you pass `--bypass-lock`. |

The editor still loads if the backend is down. The header then shows "backend offline", Run is disabled, and nothing is simulated or faked. Projects autosave to the browser's localStorage, and to the backend 1.5 s after each edit.

## Tests

```bash
cd services/api && .venv/bin/python -m pytest          # 47 physics / compiler / API / PyBaMM tests (~3 min)
cd apps/web && npm test                                 # 25 Vitest unit tests (domain, store, undo, ID mapping)
cd apps/web && npx playwright install chromium && npm run e2e   # §21 walkthrough in a real browser (~50 s)
cd apps/web && npm run typecheck
cd services/api && .venv/bin/python scripts/bench.py    # solver timing on this machine
```

The e2e test starts its own backend and dev server on ports 8766 and 5181, with a throw-away data directory. It never touches a session you have open.

## Repository layout

```
apps/web/            React 19 + TypeScript + Vite client
  src/viewport/      R3F scene, instanced cells, gizmos, modal G/R, labels, overlays
  src/panels/        header, scene tree/library, inspector, environment, experiments, results, compare, dialogs
  src/store/         zustand stores: project (immer patches → undo/redo), UI, results/playback, backend
  src/domain/        schema types, layout generators, polygon tools, units
  e2e/               Playwright walkthrough
services/api/        Python backend
  volttwin/domain/   Pydantic schemas (source of truth; TS types generated via `npm run gen:types`)
  volttwin/compiler/ design + scenario → electrical topology + thermal network + preflight report
  volttwin/solvers/  pack_network.py, bms.py, tables.py, pybamm_cell.py
  volttwin/jobs/     bounded worker-process job manager with real cancellation
  volttwin/storage/  SQLite + compressed .npz result files
  scripts/           catalogue builder, LG M50 ECM derivation from PyBaMM, benchmark
data/presets/        cells, materials, scenarios, templates (JSON, with per-parameter provenance)
docs/                architecture, model, parameters, verification, performance, features, screenshots
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): processes, modules, data flow, state separation, API.
- [docs/MODEL.md](docs/MODEL.md): electrical, thermal, cooling, BMS and PyBaMM equations and assumptions.
- [docs/PARAMETERS.md](docs/PARAMETERS.md): where every preset value comes from, and its data status.
- [docs/VERIFICATION.md](docs/VERIFICATION.md): what is tested, how, and the latest results.
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md): measured timings and the hardware they were measured on.
- [docs/FEATURES.md](docs/FEATURES.md): an honest list of what is implemented, partial, or missing.

## Conventions

- **Units:** SI internally (m, kg, s, A, W, J, K). The UI converts for display (mm, Ah, Wh, °C, mΩ).
- **Axes:** right-handed, +Z up. Euler angles are XYZ, and rotations are stored as quaternions in commands.
- **Current sign:** positive current means discharge.
- **IDs:** stable component IDs are used everywhere: editor, electrical graph, thermal nodes, result columns, probes, exports. Mesh indices are never used as identities.
