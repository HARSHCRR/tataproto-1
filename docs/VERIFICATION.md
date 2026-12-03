# Verification

This page covers **numerical and functional verification only**. No result has been compared with measured cell or pack data, so **physical validation is pending**. Nothing here is an accuracy figure for real hardware. The analytical fixtures use synthetic cells (flat OCV, constant resistance), defined in `services/api/tests/conftest.py` and labelled "SYNTHETIC".

Latest run: 2026-12-02, Apple M3 / 8 GB, macOS 26.5, Python 3.14.4, Node 26.11, Chromium (Playwright 1.65, SwiftShader WebGL).

| Suite | Command | Result |
|---|---|---|
| Backend: physics, compiler, API, PyBaMM | `cd services/api && .venv/bin/python -m pytest` | **48 passed**, 0 failed (~3 min; most of that is PyBaMM) |
| Frontend unit (Vitest) | `cd apps/web && npm test` | **25 passed**, 0 failed |
| Type check | `cd apps/web && npm run typecheck` | clean |
| End-to-end walkthrough (Playwright) | `cd apps/web && npm run e2e` | **passed** (12 steps, 46–55 s). Re-run after the last code change; see the flakiness note below. |

## Spec §20 checks and the tests that cover them

| # | Requirement | Test(s) | Assertion / tolerance |
|---|---|---|---|
| 1 | Series/parallel V, capacity, R, cell count | `test_series_parallel_nominal_values` | Exact against Ns·V, Np·Q, Ns·R/Np |
| 2 | Equal sharing for identical cells; unequal sharing and KCL | `test_equal_sharing_identical_cells`, `test_unequal_sharing_conserves_current` | Branch currents equal; Σ I_branch = I_pack |
| 3 | SOC change and energy integration under constant current | `test_soc_and_energy_integration_constant_current` | ΔSOC = I·t/(3600·Q); energy = ∫V·I dt |
| 4 | 2× current → 4× resistive heat (fixed R) | `test_doubling_current_quadruples_resistive_heat` | Ratio 4 (synthetic constant-R cell only) |
| 5 | One-node analytic response | `test_one_node_analytic_response` | max \|T − T_analytic\| < 2 mK over 3000 s |
| 6 | Adiabatic hold / heated body stores energy | `test_adiabatic_rest_holds_temperature`, `test_adiabatic_heated_body_stores_energy` | Hold to solver tolerance; C·ΔT = ∫Q |
| 7 | Internal exchange and coolant conserve energy | `test_internal_exchange_conserves_energy`, `test_coolant_exchange_conserves_energy` | ΣC·T conserved to rel 1e-9; energy residual < 1e-5; coolant ∫Q matches ṁ·cp·(T_out − T_in) to 2 %; T_out > T_in under finite flow |
| 8 | Symmetry; imposed asymmetry gives the expected response | `test_symmetry_and_imposed_asymmetry` | Mirror cells equal; the cooled side is cooler |
| 9 | Tolerance refinement converges | `test_tolerance_refinement_converges` | rtol 1e-4 vs 1e-8: ΔT_max < 0.02 K, Δduration < 5 s, Δenergy < 0.2 % |
| 10 | CC-CV, derating, cutoff, hysteresis, distinct charge/discharge limits | `test_cccv_transition_holds_voltage_and_tapers`, `test_temperature_derating_reduces_actual_current_and_heat`, `test_undervoltage_protection_terminates_by_limit`, `test_bms_hysteresis_state_machine`, `test_cold_scenario_blocks_charge_but_allows_discharge`, `test_step_voltage_termination_is_normal_completion`, `test_soc_bound_stops_run_instead_of_extrapolating`, `test_infeasible_constant_power_is_detected`, `test_pulse_train_and_repeat`, `test_profile_step_current_interpolation`, `test_fan_failure_event_and_recalculated_response` | As named |
| 11 | Real PyBaMM experiment; identity reaches the UI | `test_pybamm_reference_experiment_end_to_end`, `test_pybamm_rejects_cell_without_parameter_set`, `test_pybamm_unsupported_inputs_are_reported`; e2e step 11 | Finite outputs; engine, model, version and `Chen2020` shown in provenance |
| 12 | Geometry/environment changes invalidate results; camera/explode don't | `test_design_hash_tracks_physics_not_names`, `test_moving_cell_onto_plate_recompiles_contacts`, `test_spacing_changes_thermal_coupling`; Vitest "presentation state never touches the project", "design edits bump the revision" | Hash changes only on physics edits; presentation leaves the project object identical |
| 13 | Save/reopen and JSON export/import preserve everything | `test_project_roundtrip_preserves_everything`, `test_import_rejects_unknown_schema`; e2e step 12 | Deep equality of IDs, geometry, topology, parameters and schema version |
| 14 | Cell IDs map to the right result series after selection, duplication and reordering | `test_result_series_follow_ids_not_order`; Vitest "reordering components…", "duplicate gives new stable ids…" | Columns follow `meta.cell_ids` |
| 15 | Cancel stops computation, with an honest status | `test_cancel_stops_computation` | The worker exits and the status is `cancelled` |

Also tested on the backend: polygon validation and L-shape containment, overlap/unassigned/duplicate/polarity errors, mixed-chemistry groups rejected, prismatic face contacts and pouch, conservative handling of non-axis-aligned rotations, event-target validation, BMS-probe disclosure, the run lifecycle and HTML report, compare constraints and ranking, bounded sweeps, and redaction of server paths from client error messages.

The frontend unit tests cover: undo/redo and revision tracking, scenario edits not bumping the design revision, quaternion rotation about a pivot, duplicate/delete/auto-assign/group reorder commands, bounding boxes, assembly generation (counts, hex density, explicit empty slots, prismatic stacking), polygon lattice population (no cell in the L notch; self-intersecting polygons refused), custom cell derivatives losing their PyBaMM set, the CSV parser rejecting formulas and non-increasing time, playback sampling that never extrapolates, and duration formatting.

## End-to-end walkthrough (spec §21), automated

`apps/web/e2e/walkthrough.spec.ts` drives the real UI, the real backend and both solvers. It runs on its own ports (5181/8766) with a temporary data directory. Result assertions read what the solver returned; nothing is injected.

| Step | What is done and asserted | Time |
|---|---|---|
| 1 | Open the app; the sample 4S3P module loads and the preflight summary shows 4S/3P | 6.3 s |
| 2 | Click a cell in 3D, then **G X 10 Enter** moves it +10 mm and undo restores it; **R Z 90 Enter** rotates it 90° | 1.4 s |
| 3 | Prismatic and pouch templates added as designs; the cell shape checked | 2.8 s |
| 4 | L-shaped template; polygon editor reports a valid polygon; populate gives a 24-cell variant; preflight reports no outside/overlap issues | 3.1 s |
| 5 | Shift+D duplicate moved −60 mm in Y gives a validation **error** and a disabled Run button; Delete re-enables Run; auto-assign produces 4 groups | 2.6 s |
| 6 | Ambient 30 °C and initial 30 °C stored as 303.15 K; plate cooling present; protocol has 3 steps | 1.1 s |
| 7 | Pack Network run reaches `succeeded` and opens in Results | 3.5 s |
| 8 | Scrubber End/Home spans more than 60 s; play advances time; hottest-cell navigation opens a cell readout in °C; probe traces in the temperature chart; voltage chart drawn | 3.4 s |
| 9 | Clone design; plate set to passive; rerun; compare ranks both runs | 6.0 s |
| 10 | Forced-air template + fan-failure scenario; the result contains a `fan_failure` event and the event log shows it | 5.5 s |
| 11 | PyBaMM Cell Study (LG M50, Chen2020) `succeeded`; provenance names PyBaMM | 3.3 s |
| 12 | Ctrl+S gives "Saved"; reload keeps the project and designs; listed in the backend Open dialog; JSON export parses; CSV export has the header and rows; HTML report embeds the viewport PNG; JSON re-import works | 5.0 s |

The screenshots in `docs/screenshots/e2e-*.png` were captured by this test from the live app.

**Flakiness note.** Once, step 7 timed out waiting for the run to open. That was the first run after the test's backend and dev server were freshly started. It did not happen again in the following runs, including 3 consecutive `--repeat-each 3` passes, and the cause was not determined. A plausible explanation is Vite's first-run dependency optimisation reloading the page mid-test, but this was not confirmed.

## Manual browser checks (Chromium, 1440×900)

These were run before the automated walkthrough existed, with screenshots in the session scratchpad:
- Click and box select (16 items)
- Gizmo drag snapped and undoable
- Measure tool (42.53 mm between adjacent cell axes)
- Stale-revision banner when opening an old run
- Compare with 3 runs: 2 feasible, and the run terminated by limit (passive plate, 53 °C) correctly excluded from the ranking
- Passive-plate run trips the BMS at its cutoff

## Observed solver results in the e2e run (illustrative, not validation)

| Run | Engine | Status | Notes |
|---|---|---|---|
| Sample 4S3P M50, lab protocol, 30 °C ambient and initial, liquid plate | Pack Network | succeeded | 3 h 01 min; 187.5 Wh delivered; peak 30.0 °C at t = 0 (cooled toward the 25 °C inlet); spread 3 mK; energy residual −1.7e-7 relative |
| Clone with passive plate | Pack Network | terminated_by_limit | Peak 51.5 °C during the 1C discharge; when the CC-CV charge step began, the BMS blocked it ("max probe 48.2 °C ≥ charge cutoff 45.0 °C"). This is the intended behaviour, not a failure. |
| 5S4P illustrative 18650, fan failure at 15 min, 35 °C | Pack Network | terminated_by_limit | `fan_failure` warning at 900 s; a cell reached SOC 0 at 3600 s, before any voltage limit (illustrative cell tables), so the run stopped rather than extrapolate; peak 46.7 °C |
| LG M50 hot ambient 45 °C, 1C | PyBaMM SPMe | succeeded | One representative cell; peak 56.3 °C (lumped) |
