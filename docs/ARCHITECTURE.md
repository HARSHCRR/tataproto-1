# Architecture

## Processes

```
browser ── http://127.0.0.1:5180 ──► Vite dev server (static client, proxies /api)
                                         │
                                         ▼
                              FastAPI  http://127.0.0.1:8765
                               ├─ request thread: validation, preflight compile (fast, synchronous)
                               ├─ JobManager: ≤ 2 spawned worker processes (pack solver / PyBaMM)
                               └─ Store: SQLite (projects, runs, sweeps) + results/*.npz
```

Simulations never run inside the request handler or the event loop. Each job runs in its own spawned process. Cancelling sets a cooperative flag: the pack solver checks it between controller intervals, and the PyBaMM adapter checks it in its step callback. If the job hasn't stopped after a grace period, the process is terminated. On startup, any job left `queued` or `running` by a previous process is marked `interrupted`, and `/api/health` reports how many there were.

## Module boundaries

| Area | Path | Responsibility |
|---|---|---|
| Schemas | `services/api/volttwin/domain/schemas.py` | Strict Pydantic models for Project, Design, CellDefinition, components, ElectricalTopology, Scenario, protocol steps, RunRequest/RunInfo, PreflightReport and events. `extra="forbid"` everywhere. They are exported as OpenAPI, and `npm run gen:types` writes `apps/web/src/api/openapi.json` and `schema.d.ts`. |
| Compiler | `volttwin/compiler/` | Turns an immutable design + scenario into a `CompiledModel`, kept as three separate structures: (1) primitives, contacts, mass and cost; (2) the series chain of parallel groups with branch, tab, link and lead resistances; (3) the thermal network (nodes with C, conductances G, ambient hA, radiation, solar, fan streams, liquid loops, fixed-T plates). It also produces the preflight report: errors, warnings, info, summary and limitations. |
| Solvers | `volttwin/solvers/` | `pack_network.py` (ECM + thermal ODE system, `solve_ivp`), `bms.py` (state machine), `tables.py` (clamped lookups with extrapolation flags), `pybamm_cell.py` (PyBaMM experiment adapter). |
| Jobs | `volttwin/jobs/manager.py` | Worker processes, progress (real simulated time or completed steps, never a fake percentage), cancellation, retention. |
| Storage | `volttwin/storage/db.py` | SQLite tables plus compressed `.npz` result arrays. Keeps the newest 300 runs (`VOLTTWIN_MAX_RUNS`). |
| Reporting | `volttwin/reporting.py` | Result payloads with extrema-preserving decimation and time windows, CSV export, and the printable HTML report. |
| Compare / sweeps | `volttwin/compare.py`, `volttwin/sweeps.py` | Constraints first, then a weighted ranking of feasible runs only. Sweeps are grids of at most 2 parameters and at most 25 runs, and can be cancelled. |
| Client domain | `apps/web/src/domain/` | Layout generators (rect/hex/stack, polygon population), polygon validation, units, templates. These produce the same canonical schema as `builders.py`. |
| Client stores | `apps/web/src/store/` | `project.ts` holds only engineering state and records immer patches for undo/redo with labels and revision bumps. `ui.ts` holds presentation state (selection, camera, exploded view, clipping, hidden or isolated items). `results.ts` holds runs, the active result and playback. `backend.ts` holds health, the catalogue and preflight. |
| Viewport | `apps/web/src/viewport/` | R3F scene with instanced cells (one `InstancedMesh` per cell definition and part), hardware, busbars drawn from the electrical groups, TransformControls gizmo, Blender-style modal G/R, box select, measure, dimensions, clipping, a world-anchored label layer, and on-demand rendering. |
| Panels | `apps/web/src/panels/` | Header, left (scene tree and library), inspector, connections, environment, experiments, results, compare, bottom (timeline, events, validation, jobs), wizard, polygon editor, dialogs. |
| UI kit | `apps/web/src/ui/primitives.tsx`, `src/styles/index.css` | Buttons, fields, tabs, sections, tooltips (Radix) and the Tailwind 4 design tokens. Panels use only these primitives, so the visual design can be reworked without touching physics or stores. |

## Data flow for a run

1. Each edit applies a labelled command to `useProject`, which records immer patches. Design edits bump `design.revision`; scenario edits don't.
2. The client sends a debounced `POST /api/preflight` with the active design and scenario. Issues colour the cell rings, fill the Validation tab, and block Run when there is an error.
3. `POST /api/runs` sends `{design, scenario, engine, cell_def_id, label}`. The backend hashes the physics-relevant inputs (names are excluded). If an identical design hash, scenario hash and engine already have a result, it is reused; otherwise a job is queued.
4. The client polls `GET /api/runs` every 900 ms. A finished run is fetched with `GET /api/runs/{id}/result` (decimated, extrema kept) and `GET /api/runs/{id}/snapshot` (the exact design and scenario that were solved).
5. Result columns are mapped to viewport cells by `meta.cell_ids`, never by array position. If the snapshot's revision differs from the current design, the viewport shows the read-only snapshot with a "result belongs to revision N" banner instead of recolouring the edited geometry.

## API (all JSON)

```
GET  /api/health                     status, versions, workers, interrupted_on_start
GET  /api/capabilities               engines, models, limits
GET  /api/catalog/{cells|materials|scenarios|templates}
GET/POST /api/projects, GET/DELETE /api/projects/{id}, POST /api/projects/import (schema-version checked)
POST /api/preflight                  compile without solving → PreflightReport
POST /api/runs, GET /api/runs?project_id=, GET /api/runs/{id}, POST /api/runs/{id}/cancel, DELETE /api/runs/{id}
GET  /api/runs/{id}/result?max_points=&t0=&t1=   decimated / windowed result chunk
GET  /api/runs/{id}/snapshot | export.csv | export.json ; POST /api/runs/{id}/report (HTML, optional viewport PNG)
POST /api/compare                    constraints + weights → ranking
POST /api/sweeps, GET /api/sweeps[/{id}], POST /api/sweeps/{id}/cancel
```

Errors return a short message and a code. Tracebacks, server paths and environment details are never sent to the client. Imported JSON is parsed with `JSON.parse` and validated with Pydantic, and CSV is parsed by a strict numeric parser. Neither path executes code.

## State separation (what invalidates results)

| Change | Effect |
|---|---|
| Camera, selection, exploded view, transparency, wireframe, clipping, hide or isolate | Presentation only (`useUI`). Results stay valid. This is unit-tested. |
| Geometry, materials, topology, cell parameters, hardware | `design.revision` goes up, the design hash changes, and old results are shown only on their own snapshot. |
| Environment, protocol, solver settings | The scenario hash changes. A new run is required, and the cache is keyed on the hashes. |
