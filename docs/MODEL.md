# Model equations and assumptions

This page states what the solvers compute. The same limitations are attached to every run: they appear in the preflight report, in the result's "Provenance & assumptions" section, and in the HTML report. Everything here is **numerical verification only**. No model has been validated against measured pack data in this build.

Conventions: SI units, temperatures in kelvin inside the solver, positive current = discharge, +Z up.

## 1. Compilation (design → model)

`services/api/volttwin/compiler/compile.py` turns an immutable design snapshot plus a scenario into three separate structures:

1. **Physical assembly.** Axis-aligned primitives (cylinder, box) built from each cell definition and component. Pairwise contacts are found with a spatial hash, and masses come from geometry × density. A component rotated by an angle that is not a multiple of 90° is treated as a conservative bounding box and gets **no** automatic thermal contacts (reported as a warning).
2. **Electrical topology.** An ordered series chain of parallel groups. Touching meshes never create electrical connections, and moving a cell never rewires it. The compiler rejects: unassigned cells, cells in two groups, empty groups, reversed polarity inside a group, mixed chemistries or definitions in one group, and any topology that is not a series chain of parallel groups. These are errors that block a run; nothing is approximated.
3. **Thermal network.** Nodes with capacitance C, conductances G (W/K), ambient links hA (W/K), radiation links εσA, solar inputs, fan streams, liquid loops and fixed-temperature nodes.

The preflight summary reports: cells, series groups, parallel counts, nominal voltage, capacity and energy, pack resistance, thermal node count, interfaces, boundaries, mass, BOM cost, bounding box, minimum wall clearance, missing data and limitations.

## 2. Electrical model (Pack Network)

Per cell *i*:

```
dSOC_i/dt = −I_i / (3600 · Q_i)
V_i       = OCV_i(SOC_i, T_i) − I_i · R0_i(SOC_i, T_i) − Vrc_i
dVrc_i/dt = −Vrc_i / (R1_i · C1_i) + I_i / C1_i          (1-RC cells only; Rint cells have Vrc ≡ 0)
```

`OCV`, `R0`, `R1` and `C1` are lookup tables over SOC (and T where the data has it), with linear interpolation. Outside a table's range the value is **clamped** and a `table_extrapolation` warning event is logged with the time and the table name. A cell whose SOC reaches 0 or 1 stops the run as `terminated_by_limit`, rather than extrapolating the tables.

**Parallel group *k*** (common node voltage, KCL). Each branch has resistance `Rb_j = R0_j + R_tab`:

```
E_k = Σ_j (Ep_j / Rb_j) / Σ_j (1 / Rb_j),   Ep_j = OCV_j − Vrc_j
R_k = 1 / Σ_j (1 / Rb_j)
V_k = E_k − I_pack · R_k
I_j = (Ep_j − V_k) / Rb_j        → Σ_j I_j = I_pack exactly
```

This means unequal cells (seeded variation, different temperatures, or different SOC) share current unequally. For identical cells it reduces to `I_pack / Np`.

**Pack:**

```
V_pack = Σ_k V_k − I_pack · (Σ R_link + R_lead)
R_link = ρ_busbar · max(L, 5 mm) / (w · t)    L = distance between the centroids of adjacent groups
```

Intra-group busbar resistance is neglected; each branch carries its own tab resistance instead. Busbar Joule heat is shared equally by the cells of the two groups it connects.

**Control modes:**
- Current: I is prescribed, in amps or as a C-rate of the catalogue capacity.
- Power: `I = (E − √(E² − 4·R_tot·P)) / (2·R_tot)`. A negative discriminant is detected as an **infeasible power demand**: the run terminates with that reason and never produces a nonphysical voltage.
- CV: holds the highest parallel-group (cell-level) voltage at `V_cv`. The current tapers, is limited by the charger current, and the step ends on a current cutoff.
- In every mode the current is also clipped to the cell-datasheet limits × Np, if enforcement is enabled.

**Energy:** delivered and accepted energy are time integrals of `V_pack · I_pack` over the simulation (discharge and charge separately). Nominal energy (Ns·Np·V_nom·Q) and OCV-integrated energy for the 0–100 % and 10–90 % windows are reported separately. Fan and pump auxiliary energy is **not modelled**; the UI shows "not modelled", not zero.

## 3. Thermal model

One energy balance per node:

```
C_i dT_i/dt = Qgen_i + Σ_j G_ij (T_j − T_i) + hA_i (T_amb − T_i) − ε σ A_i (T_i⁴ − T_amb⁴)
              + Qsolar_i − Qstream_i − Qcoolant_i
```

**Cells.** `C = m · cp`. In *one-node* mode (the default) each cell has a single lumped temperature, labelled as such and never as a hotspot. In *two-node* mode there is a core node (mass fraction f, default 0.9) and a surface node. They are linked by `G = 8πkH` for cylinders or `G = 12·k·A/t` for slabs. The core is the volume-averaged jelly-roll temperature, not a resolved hotspot.

**Heat generation** uses the *actual* current, after BMS derating:

```
Qgen_i = I_i² R0_i + Vrc_i² / R1_i + I_i² R_tab  (irreversible)  −  I_i · T_i · dU/dT  (reversible, only if data exists)
```

Energy stored in the RC branch is not counted as heat. The reference cell has no entropic data, so reversible heat is omitted and that is recorded as a missing field.

**Cell-to-cell and cell-to-hardware conduction** comes from geometric contacts, through the interstitial medium (air by default), for gaps up to `max_conduction_gap` (5 mm):
- cylinder–cylinder: `G = k · 2πL / acosh((d² − r1² − r2²) / (2 r1 r2))`
- cylinder–plane: `G = k · 2πL / acosh((r + gap) / r)`
- face–face: `G = A / (gap/k + R″_contact)`; touching faces use `R″_contact` (5×10⁻⁴ m²K/W by default).

Gaps are clamped below at 0.1 mm for the shape-factor formulas. Larger gaps exchange heat only by convection. Overlapping solids are a preflight error, not a free conduction path.

**Exposed area for convection** (an uncalibrated heuristic): each neighbour blocks its geometric fraction × `exp(−gap / 2 mm)` of a surface.

**Enclosure.** One node per panel: one per polygon edge, plus floor and lid. Each panel exchanges heat by `h_int · A` with one well-mixed interior-air node, and by `h_ext · A` (plus radiation if enabled) with ambient. Adjacent panels have approximate in-plane conduction. A floor marked "on surface" is adiabatic to the outside. Solar irradiance × absorptivity is applied to the **lid** and conducts inward; with an open top, it is applied to exposed cell top faces.

**Cooling plate.** A finite node (`ρ · cp · V` of the plate, plus the coolant inventory for liquid plates). Cells connect to it through the TIM (`A / (t/k + R″)`) if their gap is within the TIM thickness. A larger gap falls back to interstitial conduction and raises a `W_PLATE_AIR_GAP` warning. Plate modes:
- **passive**: a finite thermal mass only.
- **liquid** (reduced order):
  `Q = ε · ṁ · cp · (T_plate − T_in)`, `ε = 1 − exp(−UA / (ṁ · cp))`, `T_out = T_in + Q / (ṁ · cp)`.
  Zero flow is a separate *stagnant* state with no advection. A coolant failure event sets the flow to zero.
- **fixed temperature**: an infinite-capacity idealisation, labelled as such. It is never used silently in place of liquid cooling.

**Forced air.** A prescribed `h` and volumetric flow over a region and direction; this is not a solved velocity field. Cells are grouped into bands along the flow direction. Air enters at ambient temperature and warms band by band: `T_in,b+1 = T_in,b + Q_b / (ṁ · cp)`. A fan failure event switches the stream off, leaving only the passive exterior coefficient. The arrows in the viewport are labelled "schematic".

**Ambient** is constant or a time series from CSV, interpolated linearly. Initial cell temperature is a separate input, and all nodes start at it.

**Steady-state check.** The spec asks for `T = T_amb + Q·R_th` as a separate sanity check. It is **not implemented** in this build (see FEATURES.md). The transient solver never uses it.

## 4. Integration

- `scipy.integrate.solve_ivp`, method BDF by default (LSODA, Radau and RK45 are selectable), with configurable `rtol`, `atol` and `max_step`. An analytic Jacobian is used for the thermal, SOC and RC blocks; weak electro-thermal cross terms are left to Newton's method.
- The protocol is split into controller intervals of `control_dt` (2 s). While the BMS is provably quiet (state normal, no probe noise, current limits not binding, not a pulse or profile step), intervals stretch to `quiet_dt` (30 s). Exact event functions still end an interval at a threshold crossing. Integration is also split at every discontinuity: step changes, pulse edges, profile breakpoints, scheduled failures.
- Terminal events: cell voltage limits, step terminations (time, voltage, SOC, temperature), CV current cutoff, infeasible power, SOC bounds, and BMS thresholds.
- Output is sampled every `output_dt`, independently of the internal step. Limits: `max_sim_time` 6 h and `max_wall_time` 300 s by default. Non-finite states fail the run honestly; partial arrays are kept when available.
- **Energy-balance residual.** `ΔU_nodes − (∫Q_cells + ∫Q_links + ∫Q_solar − ∫Q_coolant − ∫Q_air − ∫Q_ambient − ∫Q_fixed)` is reported per run, both in J and relative to the largest term. In the runs recorded in VERIFICATION.md it stays below 1e-6 relative.

Run status is one of: `succeeded` (the protocol completed, including a normal voltage-terminated step), `terminated_by_limit` (protection trip, SOC bound, or infeasible demand), `failed`, `cancelled` or `interrupted`.

## 5. BMS

A sampled state machine with states **normal → warning → derating → cutoff → recovery**. Separate charge and discharge thresholds (minimum temperature, warning, derate, cutoff) and a hysteresis `h` (3 K by default):

- **Derating** scales the current linearly from 1 at `T_derate` down to `derate_min_factor` at `T_cutoff`. Heat is recomputed from the actual current.
- **Cutoff** happens at `T ≥ T_cutoff`, or below the minimum temperature for the current direction. A cold scenario therefore blocks charging but allows discharge. Cutoff then either terminates the run or holds and recovers, depending on configuration.
- **Recovery** happens below `T_cutoff − h`; the state returns to normal below `T_warn − h`.
- The BMS sees **only the selected probes** by default. Probes have optional delay and seeded Gaussian noise. "All cells (ideal sensing)" is a separate, disclosed option. The UI shows the true modelled maximum next to the probe readings.
- Default thresholds come from the cell's datasheet temperature limits, where these exist. They are not a universal 55 °C value.

## 6. PyBaMM Cell Study

`services/api/volttwin/solvers/pybamm_cell.py` runs a PyBaMM 26.11.0.1 `Experiment` on **one representative cell**:

- Models: SPM, SPMe (default) or DFN. Thermal: isothermal or lumped. Lumped thermal uses the total heat-transfer coefficient h over PyBaMM's "Cell cooling surface area".
- Parameter set: from the cell definition (`Chen2020` for the LG M50 reference). A cell without a set is rejected with `E_PYBAMM_UNSUPPORTED_CELL`. No other set is substituted.
- Protocol mapping: C-rates refer to the catalogue capacity of the selected cell. Pack currents are divided by Np and pack powers by Ns·Np; this equal-sharing assumption is disclosed.
- Not supported, and reported as such: SOC or temperature terminations (error), the CV charger current limit, and non-constant ambient (error).
- Not modelled in this engine (listed in preflight and provenance): pack geometry and gradients, cooling hardware, enclosure, BMS, scheduled events, solar and radiation, busbars.
- Outputs: voltage, current, discharge capacity, SOC = initial SOC − discharge capacity / catalogue capacity, volume-averaged cell temperature, and PyBaMM's total, ohmic, irreversible and reversible heating [W]. The engine, model, version and parameter set reach the UI unchanged.

## 7. Comparison and sweeps

- **Constraints first** (for example `T_max_C ≤ 45`, a minimum energy, a maximum mass). Runs that fail, were terminated by a limit, or are missing a metric are infeasible and are never ranked green.
- Feasible runs are ranked by a weighted sum of **min–max normalised** metrics. The weights and the normalisation range are shown. If nothing is feasible, the UI says so.
- **Sweeps**: grids over at most 2 parameters (for example ambient temperature × C-rate, spacing × h), at most 25 points, and cancellable. Trends are shown without claiming an optimum.

## 8. Mass and cost

Mass is the sum of: cells (catalogue mass); enclosure, plates, TIM, holders and busbars (geometry × material density); coolant inventory; and BMS + probes (design inputs `bms_mass_kg`, default 0.05 kg, and `sensor_mass_kg` per probe, default 2 g, both engineering assumptions). Cost is a transparent BOM estimate (material cost per kg, illustrative and dated 2026-12, plus cell unit cost where a source exists), with a breakdown and currency. It is not a manufacturing-cost prediction.
