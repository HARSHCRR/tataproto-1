# Feature matrix

Each row is marked: ✅ implemented and exercised · 🟡 partial (the limitation is stated) · ❌ not implemented. Section numbers refer to `VoltTwin_Claude_Code_Master_Prompt.md`. Where a control has no modelled effect in the selected engine, the app says so (in preflight warnings and on the control itself) rather than silently ignoring it.

## §4 Layout and §5 3D interaction

| Feature | Status | Notes |
|---|---|---|
| Opens straight into an editable sample module; New/Templates in the header | ✅ | File menu, plus Library → Templates |
| Resizable, collapsible panels; 6 workspace modes; camera and selection kept across modes | ✅ | Drawers below 1200 px wide |
| Orbit / pan / zoom, perspective ↔ ortho, front/back/left/right/top/iso views | ✅ | Numpad-style keys 1/3/7/0 (Ctrl for the opposite side), 5 toggles projection |
| Click, Shift/Ctrl multi-select, box select; synced with the scene tree and inspector | ✅ | |
| Hover readout (ID, type, live values) | ✅ | |
| Translate/rotate gizmo with axis locks and snapping; Blender-style modal **G/R** with X/Y/Z lock, typed values and Ctrl to invert snap | ✅ | Typed values are in mm and degrees |
| Duplicate (Shift+D), delete, group/ungroup as module, hide/unhide, isolate, frame selected/all | ✅ | |
| Undo/redo of geometry, property, topology, scenario and boundary edits | ✅ | Labelled history (immer patches) |
| Dimension overlay (selection or design bounds), two-point measure | ✅ | |
| Clearance display | 🟡 | Minimum wall clearance appears in the preflight summary; there is no per-pair clearance overlay |
| Exploded view, enclosure transparency, wireframe, clipping plane, busbar/grid toggles | ✅ | Presentation only; unit-tested to leave the project unchanged |
| Display modes: geometry, temperature, SOC, voltage, current, heat, topology, material | ✅ | Result modes are enabled only when a result exists |
| Shortcut reference (?), command palette (Ctrl+K), toolbar alternatives; shortcuts ignored while typing | ✅ | |
| Scene tree nodes: pack, series groups, cells, enclosure, plates, fans, probes, holders | 🟡 | Busbars are drawn from the electrical groups and resistances are set in Connections, but busbars are not separate selectable tree nodes. "Module" exists as a component group, not as an electrical level. |
| Keyboard navigation, warnings that don't rely on colour | 🟡 | Severity words, icons and the issue list accompany ring colours. A full keyboard-only walkthrough was not audited. |
| Phone layout | ❌ | Not attempted (as the spec allows) |

## §6 Shapes and construction

| Feature | Status | Notes |
|---|---|---|
| Parametric cylindrical, prismatic and pouch cells, with terminals, tabs and polarity markers | ✅ | Chemistry is independent of form factor |
| Locked catalogue cells; editing creates a `custom_unvalidated` derivative with no silent rescaling | ✅ | The derivative also loses its PyBaMM set |
| Assembly wizard: S×P, rows×cols with explicit empty slots, layers, pitch/gap, orientation, alternating polarity; rect, hex and stacked layouts | ✅ | |
| Rectangular and L-shaped envelopes; 2D polygon editor (drag/insert/delete vertices, presets, validation) that extrudes and populates a lattice | ✅ | Self-intersecting polygons are rejected; cells must clear the wall by 1 mm |
| Manual repositioning; enclosures, holders, cooling plates (passive, liquid, fixed-T), fans, probes | ✅ | |
| Overlap, enclosure-violation and invalid-dimension detection | ✅ | Backend preflight |
| Arbitrary rotations | 🟡 | Treated as a conservative bounding box with no automatic thermal contacts, and a warning is raised |
| GLB/STL import | ❌ | Not implemented |

## §7 Topology and compilation, §8 data

| Feature | Status | Notes |
|---|---|---|
| Stable IDs through editor, electrical graph, thermal graph, results, probes and files | ✅ | Tested |
| Three explicit structures (assembly, electrical, thermal) and an immutable snapshot per run | ✅ | |
| Preflight summary: cells, groups, nodes, interfaces, boundaries, missing data, limitations | ✅ | |
| Validation: unassigned, duplicate membership, reversed polarity, impossible counts, mixed chemistry | ✅ | |
| Arbitrary (non S×P-chain) circuits | ❌ | Rejected with a clear error rather than approximated |
| Curated catalogue with per-parameter provenance; 1 PyBaMM-backed reference cell + 4 illustrative | ✅ | See PARAMETERS.md |
| JSON import/export with schema check; CSV for profiles and ambient (numeric only, no code execution) | ✅ | |
| `verified_source` data | ❌ | No preset has been checked against a controlled document revision |

## §9 Electrical, §10 thermal, §11 cooling

| Feature | Status | Notes |
|---|---|---|
| Rint and 1-RC cells, SOC, terminal voltage, per-cell current, cutoffs | ✅ | |
| KCL parallel sharing (with seeded capacity/R0 variation); tab, busbar and lead resistances | ✅ | Intra-group busbar resistance is neglected (stated) |
| Current, power (with infeasibility detection), CV and CC-CV control; charger and cell current limits | ✅ | |
| Delivered/accepted energy from ∫V·I; nominal and 0–100 % / 10–90 % OCV energy | ✅ | |
| Auxiliary fan/pump energy | ❌ | Shown as "not modelled" (no power data) |
| Thermal network: one or two nodes per cell, enclosure panels, interior air, plates, coolant | ✅ | |
| Geometry-derived contact conductances (shape factors, TIM, contact resistance), exposed-area rule | ✅ | The exposed-area rule is an uncalibrated heuristic (stated) |
| Radiation (absolute K) on the enclosure exterior; solar on the lid, conducted inward | ✅ | |
| Reversible (entropic) heat | 🟡 | Implemented, but the reference cell has no dU/dT data, so it is omitted and recorded as missing |
| Stiff integration with tolerances, max step, events, split at discontinuities, separate output sampling | ✅ | |
| Energy-balance residual reported per run | ✅ | |
| Steady-state `T = T_amb + Q·R_th` sanity check | ❌ | Not implemented |
| Passive h, forced air (prescribed h and flow, band-wise air heating), passive/liquid/fixed-T plates, stagnant flow | ✅ | Airflow arrows are labelled schematic |
| Ambient constant or time series (CSV); initial temperature as a separate input; fan/coolant failure and restore events | ✅ | |
| Scenario presets: lab, hot, cold, ramp, charging, pulses, fan failure, coolant failure | ✅ | |
| Humidity, altitude or weather inputs | ❌ | Deliberately absent (no model uses them) |

## §12 Experiments and BMS, §13 PyBaMM

| Feature | Status | Notes |
|---|---|---|
| Protocol builder: CC, CP, CV, CC-CV, rest, pulse train, CSV profile (current or power), nested repeat; terminations | ✅ | |
| BMS: normal / warning / derating / cutoff / recovery, hysteresis, separate charge/discharge limits, requested vs actual current | ✅ | |
| Virtual probes with delay and seeded noise; BMS acts on probes only unless "ideal sensing" is chosen | ✅ | The true model maximum is shown separately |
| PyBaMM Cell Study: SPM, SPMe, DFN; isothermal or lumped; Chen2020 for the LG M50; runs end to end in the UI | ✅ | Unsupported inputs are reported; no parameter-set substitution |
| PyBaMM pack scaling or two-way pack coupling | ❌ | Cell-level only, by design |
| liionpack adapter | ❌ | Not integrated. Its compatibility with PyBaMM 26.11 was not established, so it is documented as a future extension. |

## §14 Results, §15 compare

| Feature | Status | Notes |
|---|---|---|
| Scrubber, play/pause, speed, previous/next event, interpolation label, no extrapolation | ✅ | |
| Per-cell temperature colouring, labelled °C legend (auto or manual range), hottest now and hottest ever, cell readout | ✅ | |
| Linked charts: temperatures (with probes), voltage and current (requested vs actual), SOC, heat flows, group voltages; click a chart to seek | ✅ | |
| Dedicated energy and BMS-state charts | 🟡 | Energy totals are in the metrics and the BMS state appears in the events and "time in state", but there is no separate time-series chart for either |
| Per-step table, provenance and assumptions drawer, stale-revision snapshot banner | ✅ | |
| Downsampling that keeps extrema | ✅ | |
| Clone, baseline, compare ≥ 3 runs; shared colour scale; constraints first, then transparent weighted ranking | ✅ | |
| Mass (cells, enclosure, cooling, busbars, holders, BMS/probes) and BOM cost with breakdown | ✅ | Costs are illustrative assumptions |
| Bounded parameter sweep (≤ 2 parameters, ≤ 25 points), cancellable | ✅ | |
| Legacy 13S9P and 15S13P templates, recomputed | ✅ | |

## §16 persistence, §17 backend, §19 reliability

| Feature | Status | Notes |
|---|---|---|
| Autosave (local + backend), reopen, clone project or design, JSON export/import, CSV, PNG, printable HTML report | ✅ | |
| Results carry design/scenario hashes, schema/engine versions, model, sources, settings, seed, warnings, status | ✅ | |
| Worker processes, all spec job states, real progress, real cancellation, interrupted-on-restart, retention, result windows | ✅ | Polling, not SSE |
| Cache by design + scenario + engine hash | ✅ | |
| Typed frontend from the backend OpenAPI schema | ✅ | `npm run gen:types` |
| No server paths or tracebacks in client errors | ✅ | Tested |
| Backend-offline state, WebGL context-loss restore, bad-import errors | ✅ | |
| Docker Compose | ❌ | Not provided (local Python and Node setup only) |

## Out of scope for this build (per spec §2)

CFD, arbitrary CAD meshing, structural FEA, abuse and thermal-runaway propagation, and validated manufacturing cost. None of these are claimed.
