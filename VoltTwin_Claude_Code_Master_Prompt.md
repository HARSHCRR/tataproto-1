# VoltTwin Studio — master implementation prompt

Paste this prompt into Claude Code, or attach this file and ask the coding agent to execute it. This is an implementation brief: build and verify the application, not just a proposal. Research basis checked on 2 December 2026. Official documentation links are at the end.

## 1. Your role and the product

Act as a senior full-stack engineer with experience in interactive 3D editors, numerical simulation, and battery modelling. Build **VoltTwin Studio**, a modern browser-based 3D battery design and simulation workbench.

The central experience should feel like working inside a focused Blender-style engineering editor: I choose cell shapes, assemble a battery, edit its physical arrangement and enclosure, place cooling components and sensors, define environmental and electrical conditions, run a simulation, and inspect the calculated heat and electrical behaviour directly on the same 3D model.

The main workflow is:

**Create project → select cell → construct geometry and electrical topology → configure materials, cooling, and environment → define charge/discharge experiment → simulate → inspect animated results → compare designs → export a reproducible report.**

Build a complete local application with a real frontend and Python simulation backend. Do not stop after producing a landing page, static mockup, architecture document, or animated battery illustration. Begin with a short implementation plan, then implement and test the workflow in stages. Make routine implementation decisions autonomously and record significant assumptions.

If an existing repository is provided, inspect its instructions, architecture, dependencies, and working features before changing anything. Reuse suitable infrastructure. Otherwise create a maintainable monorepo. Do not overwrite unrelated work.

## 2. Research-informed engineering direction

Use these established workflows as inspiration, without copying proprietary branding or claiming equivalent solver fidelity:

- **MathWorks Simscape Battery / Battery Builder:** hierarchical construction from cells through parallel assemblies, modules, and packs; editable geometry; 3D inspection; thermal boundaries; selectable model resolution; generation of simulation models. Apply the principle that an editable design compiles into a numerical model.
- **COMSOL Battery Design Module:** coupling electrical/electrochemical behaviour to heat transfer, material properties, geometry, and operating conditions. Apply explicit physics domains and boundary conditions rather than unexplained temperature sliders.
- **Ansys Fluent battery tools:** separation of geometry, mesh/materials, operating conditions, boundary conditions, solution, and postprocessing; multiple battery model fidelities. Reproduce the clear study workflow, not an imitation CFD solver.
- **PyBaMM:** actual Python battery models, parameter sets, charge/discharge experiments, termination conditions, and thermal submodels. Integrate a working, supported cell simulation path.
- **liionpack:** pack-level configurations, netlists, cell variation, and position-dependent heat-transfer inputs. Evaluate it as an optional adapter after verifying version compatibility; do not make the core editor depend on it.
- **Argonne BatPaC:** transparent performance/cost trade-offs. Implement an explicit bill-of-materials estimate initially; do not call that a validated BatPaC manufacturing-cost prediction.

The deliverable is an integrated preliminary engineering workbench. Its first solver must be a documented reduced-order electrical/thermal model, with a functioning PyBaMM path for supported cells. Full CFD, arbitrary CAD meshing, structural FEA, and validated abuse propagation are separate future integrations, not claims about the first implementation.

## 3. Non-negotiable implementation rules

1. The 3D model must be genuinely editable and inspectable, not a video or decorative model.
2. Cell geometry, electrical connectivity, material data, environment, and cooling must feed the numerical model through explicit mappings.
3. Every plotted result and heatmap value must come from a completed or explicitly partial solver result. No random temperatures, fabricated curves, simulated progress bars, or hardcoded winning designs.
4. Unsupported inputs must be unavailable or clearly marked as having no modelled effect. Do not offer controls that silently do nothing.
5. Keep `verified source data`, `user inputs`, `engineering assumptions`, and `illustrative demo data` distinct.
6. A real-cell datasheet is not a complete electrochemical parameter set. Never silently assign an unrelated PyBaMM cell model to a selected commercial cell.
7. Results are estimates under the displayed model and assumptions. Passing configured checks is not safety certification.
8. Do not depend on paid proprietary solvers, external API keys, login, or commercial cloud infrastructure for the local core workflow.
9. Make UI components, design tokens, physics, and storage independent so I can later iterate the interface with AI without rewriting the simulator.

## 4. Application layout and visual direction

Open directly into the workbench with an editable sample module. Offer New Project and Templates from the application header; avoid a marketing landing page.

Design a polished desktop-first interface with a large central viewport occupying roughly 60–70% of the workspace. Use graphite backgrounds, restrained blue/teal accents, clear typography, subtle borders, compact tools, and strong contrast. Reserve orange/red for actual warnings and high temperatures. Avoid excessive glass effects, neon gradients, and floating dashboard cards obstructing the model.

Use resizable, collapsible panels:

- **Top:** project name, save status, undo/redo, workspace modes, run/cancel, compare, export, command palette.
- **Left:** scene hierarchy and component library. Tree nodes include pack, module, parallel group, cell, enclosure, cooling plate, fan boundary, busbar, and sensor.
- **Centre:** 3D editor, orientation gizmo, scale/grid, view controls, selection tools, and contextual measurement tools.
- **Right:** selected-object inspector with Geometry, Electrical, Thermal, Material, Limits, and Source tabs as applicable.
- **Bottom:** collapsible simulation timeline, charts, event log, validation messages, and job status.

Workspace modes: **Design, Connections, Environment, Experiments, Results, Compare**. Maintain camera and selection when switching modes.

Provide professional tooltips with units and short explanations. Expose equations and provenance in an expandable details panel. Technical stack names and backend internals belong in diagnostics, not the main product flow.

Support keyboard navigation and non-colour warning indicators. Desktop interaction must work at approximately 1440×900 and 1920×1080. At narrow widths collapse panels into drawers; do not pretend that a phone offers the same CAD-style workspace.

## 5. Blender-style 3D interaction

Implement all of the following:

- Orbit, pan, dolly/zoom, perspective/orthographic switching, and front/top/side/isometric views.
- Mouse and trackpad-friendly navigation with a visible shortcut reference.
- Click and multi-select; box selection; selection synchronized with the scene tree and property inspector.
- Hover tooltip showing component ID, type, and relevant values.
- Translate and rotate gizmos; axis locks, numeric transforms, and grid snapping.
- Duplicate, delete, group/ungroup where valid, hide/show, isolate selection, and frame selection.
- Undo/redo of geometry, property, topology, and boundary-condition edits.
- Dimension overlays, bounding box, clearances, and a two-point measurement tool.
- Exploded view, enclosure transparency, wireframe overlay, and a clipping plane for inspecting interior components.
- Geometry, temperature, SOC, voltage, current, topology-group, and material display modes when corresponding data exists.

Keyboard examples: G move, R rotate, F frame selection, Shift+D duplicate, Delete remove, Escape cancel, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z redo. Do not capture shortcuts while typing in a field. Provide toolbar alternatives.

Exploded view, transparency, camera movements, visibility, and clipping are presentation-only operations. They must not alter physical positions, model properties, or simulation validity. Physical transforms do affect the design and invalidate affected results.

## 6. Cell shapes, enclosure shapes, and pack construction

Implement parametric cells:

- **Cylindrical:** diameter, height, terminal orientation, terminal dimensions, spacing.
- **Prismatic:** width, depth, height, terminal dimensions and position.
- **Pouch:** width, height, thickness, tab position and dimensions; simple visual seams are optional.

Render physically readable terminals and polarity markers. Chemistry and form factor are separate properties: a cylinder is not automatically NMC, and a prism is not automatically LFP.

For a sourced commercial cell, lock physical specification values by default. A geometry edit creates an explicitly custom/unvalidated derivative. Stretching a mesh must never silently scale capacity, resistance, mass, or electrochemical parameters. Require those properties to be supplied or calculated with a disclosed model.

Implement an assembly wizard with series count, parallel count, row/column/layer arrangement, cell pitch, orientation, and layout choice. Support rectangular and staggered/hexagonal cylindrical layouts and stacked prismatic/pouch layouts. Layout occupancy and electrical cell count must agree, or show explicit empty slots and invalid assignments.

Support rectangular and L-shaped pack envelopes. Also implement a simple 2D polygon footprint editor that extrudes to a specified height and can populate valid cell positions on a selected lattice. Reject self-intersecting polygons and cells outside the envelope. This provides custom pack shapes without pretending to implement a full freeform CAD kernel.

Allow manual repositioning of cells and modules after generation. Add basic parametric enclosures, holders/spacers, busbars, and cooling plates. Detect overlaps, invalid dimensions, enclosure violations, and unsupported thermal-contact geometry. Use conservative bounds where exact collision geometry is unavailable and disclose that choice.

An imported GLB/STL, if implemented, is initially reference geometry only. It must not automatically become an electrically or thermally valid battery. Require component/material mapping before simulation; arbitrary meshed CAD simulation is outside the core scope.

## 7. Scene graph, topology, and model compilation

Use stable component IDs across editor, electrical graph, thermal graph, result arrays, probes, exports, and saved files. Never use mesh indices as permanent component identities.

Keep three explicit structures:

1. Physical assembly: component types, dimensions, transforms, materials, contacts, and boundaries.
2. Electrical connectivity: cell/group membership, polarity, terminals, connections, and resistances.
3. Thermal network: thermal nodes, capacitances, heat sources, contact conductances, and environmental/cooling boundaries.

Moving a cell does not automatically rewire its electrical connections. Touching meshes does not establish an electrical connection. Visual wiring must correspond to the electrical graph.

Compile a validated immutable design snapshot into a solver model. Expose a preflight summary: number of cells, active electrical branches, thermal nodes, interfaces, boundary conditions, missing data, and model limitations.

Start with balanced series chains of parallel groups. Validate disconnected components, reversed polarity, impossible counts, duplicate membership, and incompatible cells. An unsupported arbitrary circuit must fail clearly rather than being approximated as S×P without notice.

## 8. Component data and provenance

Create a small curated catalogue rather than an invented large commercial database. Include illustrative cylindrical, prismatic, and pouch presets, plus at least one genuinely supported PyBaMM reference-cell preset.

Each cell definition should include:

- Identity, manufacturer/model if applicable, chemistry, form factor, source URL/document revision, and data status.
- Dimensions, mass, nominal capacity, nominal voltage, voltage limits, and continuous charge/discharge limits.
- Distinct charging and discharging temperature limits; recommended vs absolute limits where available.
- OCV versus SOC and resistance parameters/tables with validity ranges and interpolation method.
- Thermal capacitance inputs, effective conductances or thermal properties, emissivity where used, and contact assumptions.
- Model compatibility, PyBaMM parameter-set identifier when applicable, and explicit missing fields.
- Unit cost, currency, date, source or assumption label.

Store provenance at parameter level where values have different origins. Do not treat missing data as zero. Validate units, positive dimensions, ranges, finite values, and lookup-table ordering. Allow JSON import/export and documented CSV tables, not arbitrary executable expressions.

Use SI internally: metres, kilograms, seconds, amperes, watts, joules, kelvin. Display convenient units such as mm, Ah, Wh/kWh, °C, and mΩ with explicit conversions. Define coordinate handedness and vertical axis once.

## 9. Electrical solver — mandatory functional core

Implement a documented equivalent-circuit pack model. An Rint model is the minimum; add a one-RC Thevenin model when parameters are available. Include SOC evolution, terminal voltage, per-cell current, electrical losses, and cutoffs.

Use positive current for discharge consistently:

`dSOC_i/dt = -I_i / (3600 * capacity_Ah_i)`

`V_i = OCV_i(SOC_i, T_i) - I_i * R0_i(SOC_i, T_i) - Vrc_i`

For a one-RC model:

`dVrc_i/dt = -Vrc_i/(R1_i*C1_i) + I_i/C1_i`

For ideal matched cells:

`V_nominal = Ns * V_cell_nominal`

`capacity_Ah = Np * cell_capacity_Ah`

`I_cell = I_pack / Np`

`R_pack = Ns * R_cell / Np` before additional interconnect losses.

If cell variation is enabled, solve parallel-branch currents from common terminal voltage and Kirchhoff's current law. Do not continue to divide current equally. Define contact/busbar resistance treatment explicitly and verify current conservation. Reject mixed-chemistry groups in the initial implementation.

Calculate delivered/accepted energy from the time integral of terminal power, not only nominal V×Ah. Distinguish nominal energy, usable energy under a selected SOC window, and energy delivered in a simulated experiment. Report signed electrical flows consistently and expose auxiliary fan/pump energy separately.

Support current and power control with solver/charger limits. Detect infeasible constant-power demands rather than generating negative or nonphysical voltages. End or transition experiments on appropriate cell-level voltage, SOC, time, and temperature events.

## 10. Transient thermal solver — mandatory functional core

Implement a thermal network with at least one temperature state per cell and separate relevant enclosure/cooling nodes. This must generate genuine cell-to-cell differences when heat sources or thermal paths differ. A core/surface two-node cell option is desirable, but never label a one-node temperature as a resolved internal hotspot.

The general energy balance is:

`C_i * dT_i/dt = Qgen_i + sum_j[G_ij*(T_j-T_i)] + h_i*A_i*(Tamb_i-T_i) + Qsolar_i + Qradiation_i + Qcoolant_i`

Here `C_i = m_i * cp_i`, conductance `G_ij` has units W/K, and `h_i*A_i` also has units W/K. Radiation, when used, must use absolute kelvin temperatures. Model solar absorption on exposed enclosure surfaces and conduct the heat inward; do not apply solar power independently to every hidden cell.

For the Rint model, irreversible heat is `I_i²*R0_i`. If the RC branch is included, account for resistor dissipation and energy stored in the RC branch consistently; do not double-count polarization energy as heat. Reversible/entropic heat is optional and must be omitted with a recorded limitation when the required parameter data is absent.

Build thermal connections from explicit physical interfaces or a documented geometry-derived approximation. Use contact area, interface thickness, conductivity, and/or user-specified contact resistance where supported. Do not create solid thermal conduction through arbitrary air gaps or overlaps. An enclosure surface blocked from airflow must not receive the same exposed convection area as a fully exposed surface without explanation.

Initial implementations may use simple, documented exposed-area and neighbour rules. Label their calibration status and validity. Changing position, spacing, contact material, or cooling placement must recompile affected thermal connections. If an edit has no effect in the selected approximation, explain why.

Use a stable numerical integration method with configurable tolerances, max internal timestep, event handling, and separate output sampling. Split integration at discontinuities such as fan failure or load-step changes. Detect divergence, nonfinite outputs, invalid extrapolation, and unsupported operating ranges. Return errors and partial results honestly.

Do not use `T = Tamb + Q*Rth` as the transient solver. Retain it as a separate steady-state sanity check. Heatmap colours must be calculated from actual temperatures, not distance from the pack centre.

## 11. Cooling and environment

Implement the following supported boundary-condition models:

- Passive convection with explicit heat-transfer coefficient or a documented correlation.
- Forced-air boundary with region/direction selection, declared h mapping, and optional fan-control schedule. Direction arrows illustrate the prescribed boundary, not a solved velocity field.
- Cooling plate with material, contact area/resistance, placement, and a finite thermal node.
- A reduced-order liquid-cooling option using inlet temperature, mass flow, coolant heat capacity, and a documented plate-to-coolant transfer relation. Conserve coolant heat exchange; do not make the outlet stay at inlet temperature under finite flow. Handle zero flow as a separate stagnant condition.
- A clearly labelled fixed-temperature boundary as a distinct idealization, not silently substituted for liquid cooling.
- Optional radiation and external enclosure heat input if fully implemented.

Environment controls: ambient temperature constant or time series, initial battery temperature, external heat/solar input, cooling conditions, and scheduled failures. Ambient temperature and initial cell temperature are different inputs.

Provide editable scenario presets: laboratory ambient, hot ambient, cold ambient, ambient ramp, charging heat load, repeated discharge pulses, and fan/cooling failure at a chosen time. A cold scenario may correctly block charging because of cell limits; do not suppress that behaviour to make the demo look successful.

Do not add humidity, altitude, rain, vibration, or weather sliders unless a documented implemented model uses them. These can be future extensions. Scenarios are user-defined conditions, not live weather predictions.

## 12. Experiments and BMS behaviour

Provide a visual protocol builder with ordered steps:

- Constant-current discharge or charge.
- Constant-power discharge within supported limits.
- Constant-voltage hold, including current taper and cutoff.
- Rest.
- Pulse train.
- Imported timestamp/current or timestamp/power CSV with explicit units and interpolation.
- Repetition of a bounded sequence.

Implement real CC-CV charging transitions. Report charge time for the specified starting SOC, ending criterion, and charger constraints; do not assume every 1C charge lasts exactly 60 minutes.

Include a simple configurable BMS state machine with normal, warning, derating, cutoff, and recovery states; threshold hysteresis; charge/discharge-specific limits; and a complete event log. Distinguish requested current from actual current after control action. Recalculate heat from actual current.

Add virtual temperature probes attached to physical nodes. Show the actual modelled maximum separately from measured/probe temperature. Optional sensor delay/noise must be seeded and documented. If a controller uses only selected probes, display that fact rather than secretly using every model temperature.

Protection defaults should follow available component data. Do not use the pitch's 55°C threshold universally. Missing protection data must be disclosed and supplied or treated as illustrative, not invented as a manufacturer rating.

## 13. Real PyBaMM integration

Provide two clearly distinguished engines:

**Pack Network:** the fast equivalent-circuit and thermal-network solver described above. This is the default for editable multi-cell layouts.

**PyBaMM Cell Study:** a real backend simulation using an installed supported SPM or SPMe model and compatible parameter set; DFN can be an advanced option. Include a complete charge/discharge/rest experiment and export voltage, current, SOC or capacity-derived state, available temperature outputs, and supported heat-generation outputs with correct units.

At least one PyBaMM study must run successfully end-to-end through the UI and automated integration tests. Pin tested dependency versions and report engine/model/version/parameter set for each result. Validate the actual APIs in the installed version rather than copying outdated code blindly.

`Chen2020`, for example, represents an LG M50 parameterization; do not relabel it as Samsung 50E or reuse it as LFP by changing a display name. Source thermal parameters separately where required. Offer custom parameter sets only through validated supported formats.

Keep the initial PyBaMM study visibly cell-level. If a homogeneous pack scaling mode is added, disclose its equal-cell/uniform assumptions and do not create fictitious spatial gradients. Two-way coupling of individual PyBaMM cells to a pack thermal/electrical network is an additional model adapter requiring explicit coupling, conservation tests, and timestep validation.

Evaluate liionpack only if compatible with the selected dependency versions. If unavailable, leave it as a documented extension; never silently substitute a different engine and label it liionpack.

Installing or running Python should not block use of the frontend editor, but backend unavailability must be visible. Do not fabricate successful simulations when services are offline. The requested deliverable includes the working Python backend and local setup instructions.

## 14. Results and scientific visualization

Connect all results to the immutable design snapshot used for that run.

Provide:

- A synchronized time scrubber, play/pause, playback speed, and jump-to-event controls.
- Per-cell temperature colouring with a labelled °C scale, min/max markers, and selected-cell numerical readout.
- A fixed shared colour scale when comparing runs; explicit manual/automatic legend controls.
- Linked voltage, current, SOC, temperature, heat generation, energy, and controller-state charts.
- Click a cell to inspect its history; click a chart timestamp to update the viewport.
- Max/min/mean temperature, cell-to-cell temperature spread, voltage range, delivered energy, threshold events, and actual experiment duration.
- Probe traces, hottest-cell navigation, and per-step summaries.
- Model resolution and run provenance in a details drawer.

Interpolate playback only between recorded samples and label any interpolation. Do not invent values beyond the simulated horizon. Preserve threshold extrema when downsampling charts. Never smooth away a failed limit.

Within-cell colour gradients, airflow streamlines, continuous-volume contours, and fire effects must not masquerade as solved fields. A single cell node should display a single computed temperature. Schematic airflow should be labelled schematic. Do not include theatrical flame animations in the core application.

## 15. Design comparisons and engineering checks

Allow cloning a design, preserving a baseline, running multiple variants under the same scenario, and comparing at least three results.

Compare usable/delivered energy, peak and spread of temperature, charge duration to a stated criterion, mass, bounding dimensions, BOM cost, electrical/cooling losses, and constraint violations. Show missing or incomplete metrics explicitly.

Use mandatory constraints first. Rank only feasible candidates by optional user-selected weighted preferences. Expose normalization and weights. If no design passes, say so. If a run is incomplete, a limit was crossed, or data is missing, do not award an unexplained green score.

Provide a real small parameter sweep, such as ambient temperature × charge current or spacing × cooling coefficient. Bound job counts and allow cancellation. Display trends and sensitivity without claiming a global optimum from a coarse grid.

Mass must include cells, enclosure, interconnects, holders, BMS/sensors, and cooling components for which data exists. Derive simple component masses from valid geometry and density where appropriate. Cost is a transparent BOM estimate with currency/date/assumptions. Do not invent absolute pricing or manufacturing yield.

The original VoltTwin poster's 13S9P and 15S13P configurations can appear as clearly labelled legacy illustrative templates. Recompute results; do not hardcode the poster's 43.4°C, 59.6°C, 60-minute charge, or preferred option. Do not treat the old steady-state results as validation of a transient simulation.

## 16. Data model, reproducibility, and persistence

Define typed schemas for Project, CellDefinition, ComponentInstance, ElectricalTopology, ThermalInterface, BoundaryCondition, Sensor, Scenario, ProtocolStep, DesignRevision, Study, Run, ResultMetadata, and Event.

Store canonical design inputs rather than serialized Three.js scene objects. A result must carry design/scenario hashes, schema version, engine version, model type, parameter sources, assumptions, solver settings, timestamps, random seed where used, warnings, completion status, and stable cell/node IDs.

Separate editor/UI state from engineering state and run results. Camera or panel changes must not invalidate physics. Material, topology, geometry, protocol, or environmental changes must mark old results as belonging to an earlier revision. Never silently recolour a new geometry with an incompatible old result array.

Implement autosave, reopen, project cloning, JSON project export/import with version checks, CSV timeseries export, viewport PNG export, and a readable printable HTML report. The report should include design image, conditions, model, key results, warnings, assumptions, and source references. Browser print-to-PDF is sufficient initially.

Use SQLite plus local result files for simple local deployment unless an existing project requires another store. Do not introduce MongoDB, cloud auth, or multiple infrastructure services just because they appeared in the pitch.

## 17. Backend jobs and API

Run simulations outside the web request/event loop in bounded worker processes. Support queued, running, succeeded, terminated-by-limit, failed, and cancelled states; distinguish successful early protocol completion from a protection trip.

Expose typed endpoints for capabilities, component data, project save/load, preflight validation, create run, get run status, cancel run, get result metadata, fetch result chunks, and export. Generate or share frontend types from the backend schema where practical.

Use SSE, WebSocket, or polling for real job status. Show actual simulated time/steps when available; otherwise show indeterminate status. Never fabricate percentage progress for an opaque solver call. Cancellation must stop or cooperatively interrupt computation, not just hide the spinner.

Use immutable job inputs, size/time limits, deterministic seeds, bounded result retention, and useful error messages. Validate uploads and numeric ranges. Imported JSON/CSV must not execute Python or JavaScript. Keep server paths and secrets out of client errors. On backend restart, identify interrupted jobs honestly.

## 18. Suggested technical architecture

Unless the repository already has a suitable stack, use:

- React + TypeScript + Vite for the client application.
- Three.js through React Three Fiber and Drei for rendering and editor controls.
- Zustand or an equivalent structured store for editor state; command-based undo/redo.
- Tailwind CSS plus accessible UI primitives, with centralized design tokens.
- A focused chart library suitable for time-series interaction.
- Python + FastAPI + Pydantic for API and validation.
- NumPy/SciPy for the network solver and PyBaMM for supported electrochemical studies.
- SQLite and local compressed numerical result files.
- Vitest/appropriate frontend tests, pytest for physics/backend, and Playwright for end-to-end workflow checks.

Choose mutually compatible versions, commit lockfiles, and include tested startup commands. Next.js is also acceptable if already present, but no SSR requirement should obstruct the interactive editor.

Keep domain schemas, geometry generation, model compilation, solvers, result adapters, UI panels, and viewport rendering in separate modules. Suggested areas: `apps/web`, `services/api`, `services/simulation`, `packages/domain`, `data/presets`, `tests`, and `docs`. Adjust to the actual tooling rather than forcing an invalid monorepo setup.

Provide a normal local startup path and optionally Docker Compose. Do not require Docker if Python/Node setup is sufficient. Explain which processes run and provide health checks.

## 19. Performance and reliability

Use instanced rendering for repeated cells, reused geometry/materials, stable ID-to-instance mappings, appropriate level of detail, and bounded pixel ratio. Render on demand when idle. Do not update the entire React tree for every playback frame.

Target smooth editing of approximately 200 cells on an ordinary laptop, then measure larger scenes. Record hardware/browser and measured performance rather than claiming universal 60 FPS. Large numerical studies must not freeze the viewport.

Debounce preflight and cheap summary calculations. Require an explicit run for expensive transient studies or offer a clearly enabled preview mode. Cache by complete model/scenario/solver hashes; changed assumptions must invalidate cached runs.

Handle loading, empty states, backend offline, solver error, bad import, missing cell parameters, invalid design, cancelled jobs, and WebGL context loss. Preserve project data where possible. Active controls must work; omit unfinished functionality from the primary UI rather than shipping deceptive buttons.

## 20. Verification: test the physics, not just the interface

Implement meaningful automated checks:

1. Series/parallel voltage, capacity, resistance, and cell count on small known circuits.
2. Equal current sharing for identical parallel cells; unequal sharing and Kirchhoff conservation for unequal resistance/OCV.
3. SOC change under constant current and energy integration under a known load.
4. With fixed resistance and all else equal, doubling current quadruples resistive heat. Do not assert this for nonlinear changing-resistance cases without qualification.
5. A one-node body with constant heat and linear heat loss matches `T(t)=Tamb+Q/(hA)+(T0-Tamb-Q/(hA))*exp(-(hA/C)*t)` within declared tolerance.
6. An adiabatic zero-input body holds temperature; an adiabatic heated body stores the expected energy.
7. Internal heat exchange between two isolated nodes conserves total thermal energy. Coolant exchange conserves energy across the relevant boundaries.
8. Symmetric geometry and identical inputs remain symmetric. An imposed cooling asymmetry produces the expected response in a controlled test.
9. Timestep/tolerance refinement converges within stated bounds; numerical errors do not silently become valid results.
10. CC-CV transition, temperature derating, voltage cutoff, and hysteresis behave as defined. Use distinct charge/discharge temperature-limit fixtures.
11. A real PyBaMM reference experiment runs and returns finite outputs; its identity and selected model reach the UI unchanged.
12. Geometry or environment changes invalidate results; camera movement and exploded view do not.
13. Saving/reopening and JSON export/import preserve IDs, geometry, topology, parameters, and schema version.
14. Viewport cell IDs map to the correct result series after selection, duplication, and changes to instance ordering.
15. Cancelling a job stops computation and preserves an honest status.

Use synthetic data for analytical fixtures and label it. Distinguish numerical verification from experimental validation. Without measured data, report that physical validation is pending. Do not invent RMSE, accuracy percentages, or manufacturer validation.

## 21. End-to-end acceptance walkthrough

The finished app must support this entire sequence:

1. Start locally and open a real editable module in the workbench.
2. Create a small cylindrical module; select individual cells in 3D and edit their arrangement.
3. Switch to prismatic and pouch templates and see geometry/parameters update correctly.
4. Create an L-shaped or custom polygon enclosure and populate/check the fit.
5. Configure series/parallel groups and inspect their connections; resolve validation errors.
6. Set ambient and initial temperatures, cooling boundary, and a discharge or CC-CV protocol.
7. Run the pack network solver and obtain actual time-series results.
8. Play/scrub the 3D temperature history and inspect one cell's chart and probe data.
9. Clone the design and change cooling or a thermally relevant physical interface; rerun and compare actual differences under the same scenario.
10. Run a scheduled fan failure and observe control events and recalculated actual current/heat.
11. Run a supported PyBaMM reference-cell study through the same experiment/results workflow.
12. Save, reload, export numerical results, and generate the report with assumptions and provenance.

Demonstrate these with actual automated browser interactions where possible, supplemented by manual review of rendering and controls. Record unresolved limitations accurately.

## 22. Delivery sequence and scope discipline

Implement a complete vertical slice early, then expand without replacing working features:

**Phase 1:** typed domain model, application shell, cylindrical geometry editor, persistence, small valid electrical topology, basic Rint plus transient multi-node thermal solve, and linked result playback.

**Phase 2:** remaining cell shapes, pack/enclosure editing, contacts/cooling, protocols, BMS events, sensors, comparisons, and exports.

**Phase 3:** functioning PyBaMM cell-study adapter, parameter provenance, sweeps, numerical verification, performance work, and UI polish.

All three phases belong to the requested core delivery. Do not stop after Phase 1 and claim the entire project is complete. Keep advanced arbitrary CAD meshing, full CFD, structural stress, calibrated thermal-runaway propagation, and physical hardware connections as explicitly separate extensions. These are not required to finish the core application.

If a dependency or runtime is genuinely unavailable, implement independent work and document the precise blocked capability. Do not replace real physics with invented demo outputs or hide the blocker behind a successful-state UI.

At completion provide the running application, source, dependency locks, sample projects, setup instructions, architecture notes, model equations/assumptions, parameter-source inventory, verification results, measured performance notes, and an honest feature matrix. Include screenshots of the actual application, not generated mockups, if the environment supports capture.

Finish by reporting what works, how to run it, what was tested, and what remains unsupported. Begin the implementation now.

## Official references for implementation research

Consult current official documentation and the versions actually installed. These links are research starting points, not proof of parity or validation:

1. MathWorks Battery Builder: https://www.mathworks.com/help/simscape-battery/ref/batterybuilder-app.html
2. MathWorks cylindrical cell-to-pack construction: https://www.mathworks.com/help/simscape-battery/ug/build-battery-pack-from-cylindrical-cells.html
3. COMSOL Battery Design Module: https://www.comsol.com/battery-design-module
4. COMSOL Lithium Battery Designer example: https://www.comsol.com/model/lithium-battery-designer-51301
5. Ansys Fluent battery-model overview: https://ansyshelp.ansys.com/public/Views/Secured/corp/v252/en/flu_ug/flu_bat_chp_overview.html
6. PyBaMM thermal models: https://docs.pybamm.org/en/stable/source/examples/notebooks/models/thermal-models.html
7. PyBaMM experiment protocols: https://docs.pybamm.org/en/stable/source/examples/notebooks/getting_started/tutorial-5-run-experiments.html
8. PyBaMM parameter sets: https://docs.pybamm.org/en/stable/source/api/parameters/parameter_sets.html
9. liionpack documentation: https://liionpack.readthedocs.io/en/latest/
10. Argonne BatPaC: https://www.anl.gov/cse/electrochemical-chemical-TEA/BatPaC
11. React Three Fiber performance: https://r3f.docs.pmnd.rs/advanced/scaling-performance
12. Three.js documentation: https://threejs.org/docs/
