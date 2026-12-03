"""PyBaMM Cell Study engine: a real electrochemical simulation of ONE cell.

* Uses an installed PyBaMM model (SPM / SPMe / DFN) and the cell definition's validated parameter set
  (e.g. "Chen2020" for LG M50). A cell without a parameter set is rejected; an unrelated set is never
  substituted.
* Pack-level protocol values are converted to cell level with disclosed equal-sharing assumptions.
* Pack hardware (cooling plates, fans, enclosure), BMS logic and scheduled events are NOT modelled in this
  engine and are listed as such in the preflight report and the result provenance.
"""

from __future__ import annotations

import math
import time
import warnings
from collections import Counter

import numpy as np

from ..compiler.compile import design_hash, scenario_hash
from ..domain.schemas import (
    CCCVStep,
    CCStep,
    CellInstance,
    CoolingPlateComponent,
    CPStep,
    CVStep,
    Design,
    EnclosureComponent,
    FanComponent,
    Issue,
    PreflightReport,
    PreflightSummary,
    ProfileStep,
    PulseStep,
    RepeatStep,
    RestStep,
    Scenario,
)
from .pack_network import SolverResult

warnings.filterwarnings("ignore", module="pybamm")


def pybamm_available() -> tuple[bool, str | None]:
    try:
        import pybamm

        return True, pybamm.__version__
    except Exception as exc:  # pragma: no cover
        return False, str(exc)


def select_cell_def(design: Design, cell_def_id: str | None):
    defs = {cd.id: cd for cd in design.cell_definitions}
    if cell_def_id:
        return defs.get(cell_def_id)
    cnt = Counter(c.cell_def_id for c in design.components if isinstance(c, CellInstance))
    if not cnt:
        return None
    return defs.get(cnt.most_common(1)[0][0])


def _topology_counts(design: Design) -> tuple[int, int]:
    groups = [g for g in design.electrical.groups if g.cell_ids]
    ns = max(len(groups), 1)
    nps = Counter(len(g.cell_ids) for g in groups)
    npar = nps.most_common(1)[0][0] if nps else 1
    return ns, npar


def preflight_pybamm(design: Design, scn: Scenario, cell_def_id: str | None = None):
    issues: list[Issue] = []
    not_modelled = [
        "pack geometry, cell-to-cell heat transfer and spatial gradients (cell-level study)",
        "cooling plates, forced air, enclosure and radiation boundaries",
        "BMS state machine, derating and protection logic",
        "scheduled failure events",
        "solar/external heat input",
        "busbar and interconnect losses",
    ]
    limitations = [
        "Cell-level electrochemical study: one representative cell; no pack spatial gradients are created.",
        "Lumped thermal option: one volume-averaged cell temperature with total heat transfer coefficient h "
        "over PyBaMM's 'Cell cooling surface area [m2]'.",
    ]
    ok, ver = pybamm_available()
    if not ok:
        issues.append(Issue(code="E_PYBAMM_UNAVAILABLE", severity="error", message=f"PyBaMM unavailable: {ver}"))
    cd = select_cell_def(design, cell_def_id)
    if cd is None:
        issues.append(Issue(code="E_NO_CELLS", severity="error", message="No cell definition to study."))
    else:
        ps = cd.pybamm.parameter_set
        if not ps:
            issues.append(Issue(code="E_PYBAMM_UNSUPPORTED_CELL", severity="error",
                                message=f"'{cd.name}' has no validated PyBaMM parameter set. The engine will not "
                                        "substitute an unrelated parameter set; use the Pack Network engine."))
        elif scn.pybamm.model not in cd.pybamm.compatible_models:
            issues.append(Issue(code="E_PYBAMM_MODEL", severity="error",
                                message=f"Model {scn.pybamm.model} is not listed as compatible with '{cd.name}'."))
    if scn.ambient.mode != "constant":
        issues.append(Issue(code="E_PYBAMM_AMBIENT", severity="error",
                            message="PyBaMM Cell Study supports a constant ambient temperature only in this build."))
    if scn.events:
        issues.append(Issue(code="W_PYBAMM_EVENTS", severity="warning",
                            message=f"{len(scn.events)} scheduled event(s) have no modelled effect in the PyBaMM "
                                    "Cell Study."))
    if any(isinstance(c, (CoolingPlateComponent, FanComponent, EnclosureComponent)) for c in design.components):
        issues.append(Issue(code="I_PYBAMM_HARDWARE", severity="info",
                            message="Cooling/enclosure components are not modelled in the cell-level PyBaMM study."))
    if scn.solar.irradiance_W_m2 > 0 or scn.radiation.enabled:
        issues.append(Issue(code="W_PYBAMM_SOLAR", severity="warning",
                            message="Solar input and radiation have no modelled effect in the PyBaMM Cell Study."))
    for s in _leaves(scn.protocol):
        u = getattr(s, "until", None)
        if u is not None and (u.soc_min is not None or u.soc_max is not None or u.T_max_K is not None):
            issues.append(Issue(code="E_PYBAMM_TERMINATION", severity="error",
                                message=f"Step {s.id}: SOC/temperature terminations are not supported by the "
                                        "PyBaMM adapter; use voltage, current or time terminations."))
        if isinstance(s, CVStep):
            limitations.append(f"Step {s.id}: CV charger current limit is not applied in PyBaMM (voltage hold only).")
    ns, npar = _topology_counts(design)
    if any((getattr(s, "unit", "C") == "A") or isinstance(s, (CPStep, ProfileStep)) for s in _leaves(scn.protocol)):
        limitations.append(f"Pack-level currents are divided by Np={npar} and pack powers by Ns×Np={ns * npar} "
                           "(equal sharing assumption).")
    limitations.append("C-rates are referenced to the catalogue nominal capacity of the selected cell.")
    summ = PreflightSummary(
        n_cells=1, n_series=1, n_parallel=[1], nominal_voltage_V=cd.nominal_voltage_V if cd else None,
        nominal_capacity_Ah=cd.nominal_capacity_Ah if cd else None,
        nominal_energy_Wh=(cd.nominal_voltage_V * cd.nominal_capacity_Ah) if cd else None, pack_resistance_ohm=None,
        n_thermal_nodes=1 if scn.pybamm.thermal == "lumped" else 0, n_interfaces=0, n_boundaries=1,
        total_mass_kg=cd.mass_kg if cd else None, mass_breakdown_kg={"cells": cd.mass_kg} if cd else {},
        bom_cost=cd.cost.unit_cost if cd else None, bom_breakdown={"cells": cd.cost.unit_cost or 0} if cd else {},
        currency="USD", bounding_box_m=None, min_cell_gap_m=None, min_wall_clearance_m=None,
        limitations=limitations, not_modelled=not_modelled)
    rep = PreflightReport(ok=not any(i.severity == "error" for i in issues), engine="pybamm_cell",
                          design_hash=design_hash(design), scenario_hash=scenario_hash(scn), issues=issues,
                          summary=summ)
    return rep, cd


def _leaves(protocol):
    for s in protocol:
        if isinstance(s, RepeatStep):
            yield from s.steps
        else:
            yield s


def build_experiment(scn: Scenario, cd, ns: int, npar: int):
    """Translate protocol steps into PyBaMM steps. Returns (steps, labels)."""
    import pybamm

    cap = cd.nominal_capacity_Ah

    def amps(value, unit):
        return value * cap if unit == "C" else value / npar

    out, labels = [], []

    def term(until, default_v=None, extra=None):
        t = []
        if until is not None and until.v_cell_min_V is not None:
            t.append(f"{until.v_cell_min_V} V")
        if until is not None and until.v_cell_max_V is not None:
            t.append(f"{until.v_cell_max_V} V")
        if not t and default_v is not None:
            t.append(f"{default_v} V")
        if extra:
            t.append(extra)
        return t or None

    def dur(until):
        return until.max_duration_s if until is not None and until.max_duration_s else None

    def add(step, label):
        out.append(step)
        labels.append(label)

    def leaf(s, tag):
        if isinstance(s, RestStep):
            add(pybamm.step.rest(duration=s.duration_s), f"{tag}rest {s.duration_s:.0f} s")
        elif isinstance(s, CCStep):
            sign = 1 if s.direction == "discharge" else -1
            dv = cd.v_min_V if s.direction == "discharge" else cd.v_max_V
            add(pybamm.step.current(sign * amps(s.value, s.unit), duration=dur(s.until), termination=term(s.until, dv)),
                f"{tag}CC {s.direction} {s.value:g} {s.unit}")
        elif isinstance(s, CPStep):
            sign = 1 if s.direction == "discharge" else -1
            dv = cd.v_min_V if s.direction == "discharge" else cd.v_max_V
            add(pybamm.step.power(sign * s.power_W / (ns * npar), duration=dur(s.until), termination=term(s.until, dv)),
                f"{tag}CP {s.direction} {s.power_W:g} W (pack)")
        elif isinstance(s, CCCVStep):
            add(pybamm.step.current(-amps(s.value, s.unit), termination=f"{s.cv_voltage_cell_V} V",
                                    duration=dur(s.until)), f"{tag}CC-CV: CC phase")
            add(pybamm.step.voltage(s.cv_voltage_cell_V, termination=f"{amps(s.cutoff_value, s.cutoff_unit)} A",
                                    duration=dur(s.until)), f"{tag}CC-CV: CV phase")
        elif isinstance(s, CVStep):
            add(pybamm.step.voltage(s.voltage_cell_V, termination=f"{amps(s.cutoff_value, s.cutoff_unit)} A",
                                    duration=dur(s.until)), f"{tag}CV hold {s.voltage_cell_V} V")
        elif isinstance(s, PulseStep):
            sign = 1 if s.direction == "discharge" else -1
            dv = cd.v_min_V if s.direction == "discharge" else cd.v_max_V
            for c in range(s.cycles):
                add(pybamm.step.current(sign * amps(s.high_value, s.unit), duration=s.t_high_s,
                                        termination=term(s.until, dv)), f"{tag}pulse {c + 1} high")
                if s.low_value > 0:
                    add(pybamm.step.current(sign * amps(s.low_value, s.unit), duration=s.t_low_s,
                                            termination=term(s.until, dv)), f"{tag}pulse {c + 1} low")
                else:
                    add(pybamm.step.rest(duration=s.t_low_s), f"{tag}pulse {c + 1} low (rest)")
        elif isinstance(s, ProfileStep):
            data = np.array(s.data, float)
            if s.interpolation == "previous":  # disclosed: 1 ms ramps reproduce the step profile
                rows = [data[0]]
                for i in range(1, len(data)):
                    rows.append([data[i, 0] - 1e-3, data[i - 1, 1]])
                    rows.append(data[i])
                data = np.array(rows)
            if s.quantity == "current_A":
                arr = np.column_stack([data[:, 0], data[:, 1] / npar])
                add(pybamm.step.current(arr, termination=term(s.until, cd.v_min_V)), f"{tag}current profile")
            else:
                arr = np.column_stack([data[:, 0], data[:, 1] / (ns * npar)])
                add(pybamm.step.power(arr, termination=term(s.until, cd.v_min_V)), f"{tag}power profile")
        else:
            raise ValueError(f"unsupported step kind {s.kind}")

    for s in scn.protocol:
        if isinstance(s, RepeatStep):
            for r in range(s.count):
                for ss in s.steps:
                    leaf(ss, f"[{r + 1}/{s.count}] ")
        else:
            leaf(s, "")
    return out, labels


def run_pybamm(design: Design, scn: Scenario, cell_def_id: str | None = None, progress=None,
               cancel_check=None) -> SolverResult:
    import pybamm

    progress = progress or (lambda **k: None)
    cancel_check = cancel_check or (lambda: False)
    rep, cd = preflight_pybamm(design, scn, cell_def_id)
    if not rep.ok:
        raise ValueError("; ".join(i.message for i in rep.issues if i.severity == "error"))
    wall0 = time.perf_counter()
    ns, npar = _topology_counts(design)
    steps, labels = build_experiment(scn, cd, ns, npar)
    opts = {"thermal": scn.pybamm.thermal}
    model = {"SPM": pybamm.lithium_ion.SPM, "SPMe": pybamm.lithium_ion.SPMe,
             "DFN": pybamm.lithium_ion.DFN}[scn.pybamm.model](options=opts)
    pv = pybamm.ParameterValues(cd.pybamm.parameter_set)
    pv["Ambient temperature [K]"] = scn.ambient.T_K
    pv["Initial temperature [K]"] = scn.initial_temperature_K
    if scn.pybamm.thermal == "lumped":
        pv["Total heat transfer coefficient [W.m-2.K-1]"] = scn.pybamm.heat_transfer_coefficient_W_m2K
    period = f"{max(scn.solver.output_dt_s, 0.1)} seconds"
    exp = pybamm.Experiment(steps, period=period)
    info: dict = {"error": None, "infeasible": None}

    class CB(pybamm.callbacks.Callback):
        def on_step_end(self, logs):
            progress(steps_done=int(logs.get("cycle number", (0, 0))[0]) if isinstance(logs.get("cycle number"), tuple)
                     else None, steps_total=len(steps), wall_time_s=time.perf_counter() - wall0,
                     message="PyBaMM step completed")
            if cancel_check():
                raise KeyboardInterrupt("cancelled")

        def on_experiment_error(self, logs):
            info["error"] = str(logs.get("error", "PyBaMM solver error"))

        def on_experiment_infeasible_event(self, logs):
            info["infeasible"] = str(logs.get("termination", "infeasible event"))

        def on_experiment_infeasible_time(self, logs):
            info["infeasible"] = str(logs.get("termination", "infeasible time"))

    progress(steps_done=0, steps_total=len(steps), message="PyBaMM solving (indeterminate per-step progress)")
    sim = pybamm.Simulation(model, parameter_values=pv, experiment=exp)
    try:
        sol = sim.solve(initial_soc=scn.initial_soc, callbacks=[CB()])
    except KeyboardInterrupt:
        return SolverResult("cancelled", "Cancelled by user.", {"engine": "pybamm_cell", "events": []}, {})
    if sol is None:
        raise RuntimeError(info["error"] or "PyBaMM returned no solution")

    def var(name):
        try:
            return np.asarray(sol[name].entries, float)
        except Exception:
            return None

    t = var("Time [s]")
    V = var("Voltage [V]")
    I = var("Current [A]")
    Qd = var("Discharge capacity [A.h]")
    T_vol = var("Volume-averaged cell temperature [K]")
    if T_vol is None or T_vol.ndim != 1:
        T_vol = np.full_like(t, scn.initial_temperature_K)
    Q_tot = var("Total heating [W]")
    Q_ohm = var("Ohmic heating [W]")
    Q_irr = var("Irreversible electrochemical heating [W]")
    Q_rev = var("Reversible heating [W]")
    n = len(t)
    soc = scn.initial_soc - Qd / cd.nominal_capacity_Ah
    P = V * I
    E_net = np.concatenate([[0.0], np.cumsum(0.5 * (P[1:] + P[:-1]) * np.diff(t))]) / 3600.0
    E_dis = np.concatenate([[0.0], np.cumsum(0.5 * (np.maximum(P[1:], 0) + np.maximum(P[:-1], 0)) * np.diff(t))]) / 3600
    E_chg = np.concatenate([[0.0], np.cumsum(0.5 * (np.maximum(-P[1:], 0) + np.maximum(-P[:-1], 0)) * np.diff(t))]) / 3600
    step_index = np.zeros(n, dtype=np.int32)
    step_rows = []
    for k, cyc in enumerate(sol.cycles):
        t0c, t1c = float(cyc.t[0]), float(cyc.t[-1])
        step_index[(t >= t0c - 1e-9) & (t <= t1c + 1e-9)] = k
        m = (t >= t0c - 1e-9) & (t <= t1c + 1e-9)
        if m.any():
            idx = np.where(m)[0]
            a, b = idx[0], idx[-1]
            step_rows.append({"index": k, "step_id": f"pybamm{k}", "kind": "pybamm_step",
                              "label": labels[k] if k < len(labels) else f"step {k}", "t_start_s": t0c,
                              "t_end_s": t1c, "end_reason": "completed",
                              "charge_Ah": float(Qd[b] - Qd[a]), "energy_Wh": float(E_net[b] - E_net[a]),
                              "T_max_K": float(np.max(T_vol[m]))})
    completed = len(sol.cycles)
    status, message = "succeeded", "PyBaMM experiment completed."
    events = [{"t_s": 0.0, "kind": "engine", "severity": "info",
               "message": f"PyBaMM {pybamm.__version__} {scn.pybamm.model} ({scn.pybamm.thermal} thermal) with "
                          f"parameter set {cd.pybamm.parameter_set}.", "component_ids": [], "data": {}}]
    if completed < len(steps):
        reason = info["error"] or info["infeasible"] or str(sol.termination)
        status = "failed" if info["error"] else "terminated_by_limit"
        message = f"PyBaMM stopped after {completed}/{len(steps)} steps: {reason}"
        events.append({"t_s": float(t[-1]), "kind": "pybamm_stop", "severity": "error", "message": message,
                       "component_ids": [], "data": {}})
    if step_rows:
        step_rows[-1]["end_reason"] = str(sol.termination)
    z = np.zeros(n)
    arrays = {
        "t": t, "I_req": np.full(n, np.nan), "I_act": I, "V_pack": V, "P_pack": P, "soc_mean": soc, "soc_min": soc,
        "soc_max": soc, "T_cell_max": T_vol, "T_cell_min": T_vol, "T_cell_mean": T_vol, "V_cell_min": V,
        "V_cell_max": V, "Q_gen": Q_tot if Q_tot is not None else np.full(n, np.nan), "Q_coolant": z, "Q_air": z,
        "T_ambient": np.full(n, scn.ambient.T_K), "bms_state": np.zeros(n, np.int8), "derate": np.ones(n),
        "step_index": step_index, "E_delivered_Wh": E_dis, "E_net_Wh": E_net, "charge_Ah": Qd,
        "cell_T": T_vol[:, None].astype(np.float32), "cell_soc": soc[:, None].astype(np.float32),
        "cell_I": I[:, None].astype(np.float32), "cell_V": V[:, None].astype(np.float32),
        "cell_Q": (Q_tot if Q_tot is not None else z)[:, None].astype(np.float32),
        "node_T": T_vol[:, None].astype(np.float32), "group_V": V[:, None].astype(np.float32),
        "probe_true": np.zeros((n, 0), np.float32), "probe_meas": np.zeros((n, 0), np.float32),
        "loop_outlet_T": np.zeros((n, 0), np.float32), "fan_outlet_T": np.zeros((n, 0), np.float32),
    }
    for nm, arr in (("Q_ohmic", Q_ohm), ("Q_irreversible", Q_irr), ("Q_reversible", Q_rev)):
        if arr is not None and arr.shape == t.shape:
            arrays[nm] = arr
    charge_rows = [r for r in step_rows if r["charge_Ah"] < 0]
    metrics = {
        "duration_s": float(t[-1]), "delivered_energy_Wh": float(E_dis[-1]), "accepted_energy_Wh": float(E_chg[-1]),
        "net_energy_Wh": float(E_net[-1]), "discharged_Ah": float(max(Qd[-1], 0)), "net_charge_Ah": float(Qd[-1]),
        "T_max_C": float(T_vol.max()) - 273.15, "T_min_C": float(T_vol.min()) - 273.15, "T_spread_max_K": None,
        "T_spread_note": "Not applicable: single-cell study (no spatial resolution).",
        "T_final_mean_C": float(T_vol[-1]) - 273.15, "V_cell_min": float(V.min()), "V_cell_max": float(V.max()),
        "V_pack_min": float(V.min()), "V_pack_max": float(V.max()),
        "cell_heat_Wh": float(np.trapezoid(Q_tot, t) / 3600) if Q_tot is not None else None,
        "interconnect_loss_Wh": None, "lead_loss_Wh": None, "coolant_heat_Wh": None, "forced_air_heat_Wh": None,
        "ambient_heat_Wh": None, "solar_heat_Wh": None, "auxiliary_energy_Wh": None,
        "charge_duration_s": float(sum(r["t_end_s"] - r["t_start_s"] for r in charge_rows)) if charge_rows else None,
        "charge_criterion": "; ".join(f"{r['label']}" for r in charge_rows) or None,
        "bms_time_in_state_s": None, "bms_cutoff": False, "n_warnings": sum(1 for i in rep.issues
                                                                           if i.severity == "warning"),
        "nominal_energy_Wh": rep.summary.nominal_energy_Wh, "mass_kg": cd.mass_kg, "bom_cost": cd.cost.unit_cost,
        "currency": cd.cost.currency, "bounding_box_m": None, "energy_balance_residual_J": None,
    }
    meta = {
        "engine": "pybamm_cell", "engine_version": f"pybamm {pybamm.__version__}", "status": status,
        "message": message,
        "model": {"electrochemical": scn.pybamm.model, "thermal": scn.pybamm.thermal,
                  "parameter_set": cd.pybamm.parameter_set, "options": opts,
                  "citations": list(pv.get("citations", []) or []) if hasattr(pv, "get") else []},
        "solver": {"solver": type(sim.solver).__name__, "period_s": scn.solver.output_dt_s,
                   "wall_time_s": time.perf_counter() - wall0},
        "design_hash": design_hash(design), "scenario_hash": scenario_hash(scn),
        "study_cell_def_id": cd.id, "study_cell_name": cd.name,
        "cell_ids": ["pybamm-cell"], "group_ids": [], "group_cells": [], "node_ids": ["pybamm-cell"],
        "node_kinds": ["cell"], "node_labels": [f"{cd.name} (volume-averaged)"], "cell_node_index": [0],
        "sensor_ids": [], "sensor_attached": [], "sensor_used_by_bms": [], "loop_ids": [], "fan_ids": [],
        "events": events, "steps": step_rows, "metrics": metrics,
        "parameter_sources": {cd.id: {"name": cd.name, "data_status": "verified_source",
                                      "sources": [s.model_dump() for s in cd.sources],
                                      "provenance": {"electrochemical parameters": {
                                          "status": "reference_unverified",
                                          "source": f"PyBaMM parameter set {cd.pybamm.parameter_set}"}}}},
        "assumptions": rep.summary.limitations, "not_modelled": rep.summary.not_modelled,
        "warnings": [i.model_dump() for i in rep.issues if i.severity != "info"],
        "units": {"t": "s", "V": "V", "I": "A (positive = discharge)", "T": "K", "Q": "W"},
        "seed": None, "soc_note": "SOC is capacity-derived: SOC0 − Q_discharged / catalogue nominal capacity.",
        "interpolation_note": "Playback may interpolate linearly between recorded samples only.",
        "pybamm_completed_steps": completed, "pybamm_total_steps": len(steps),
    }
    progress(steps_done=completed, steps_total=len(steps), wall_time_s=time.perf_counter() - wall0)
    return SolverResult(status, message, meta, arrays)
