"""Numerical verification of the Pack Network engine (spec §20 items 1–10, 12, 14).

These are VERIFICATION tests against analytical solutions on synthetic fixtures. They are not
experimental validation; physical validation against measured data is pending.
"""

from __future__ import annotations

import math

import numpy as np
import pytest

from tests.conftest import lone_cell_area, synthetic_cell
from volttwin.builders import grid_design, scenario
from volttwin.compiler.compile import compile_design, design_hash
from volttwin.domain.schemas import CoolingPlateComponent
from volttwin.solvers.bms import BMS
from volttwin.solvers.pack_network import PackNetworkSolver, run_pack_network

ADIABATIC_H = 1e-9


def run(design, protocol, **kw):
    sc = scenario(protocol, **kw)
    cm = compile_design(design, sc)
    assert cm.ok, [i.message for i in cm.issues if i.severity == "error"]
    return cm, run_pack_network(cm)


# 1 ---------------------------------------------------------------------------------------------
def test_series_parallel_nominal_values():
    cd = synthetic_cell(r0=0.02, ocv=3.6, cap=2.0)
    d = grid_design(series=3, parallel=2, cell_def=cd, sensors=False)
    d.electrical.interconnect.cell_tab_resistance_ohm = 0.0
    d.electrical.interconnect.lead_resistance_ohm = 0.0
    cm = compile_design(d, scenario([{"id": "r", "kind": "rest", "duration_s": 10}]))
    s = cm.summary
    assert s.n_cells == 6 and s.n_series == 3 and s.n_parallel == [2, 2, 2]
    assert s.nominal_voltage_V == pytest.approx(3 * 3.6)
    assert s.nominal_capacity_Ah == pytest.approx(2 * 2.0)
    assert s.pack_resistance_ohm == pytest.approx(3 * 0.02 / 2 + float(np.sum(cm.R_links)))


# 2 ---------------------------------------------------------------------------------------------
def test_equal_sharing_identical_cells():
    cd = synthetic_cell()
    d = grid_design(series=1, parallel=3, cell_def=cd, sensors=False)
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 3.0, "unit": "A",
                     "until": {"max_duration_s": 60}}])
    I = r.arrays["cell_I"][1:]
    assert np.allclose(I, 1.0, atol=1e-4)


def test_unequal_sharing_conserves_current():
    cd = synthetic_cell(rc=True)
    d = grid_design(series=2, parallel=3, cell_def=cd, sensors=False)
    d.variation.enabled = True
    d.variation.r0_sigma_frac = 0.2
    d.variation.capacity_sigma_frac = 0.05
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 6.0, "unit": "A",
                     "until": {"max_duration_s": 600}}])
    I = r.arrays["cell_I"].astype(float)
    Ia = r.arrays["I_act"]
    for g in cm.groups:
        assert np.allclose(I[:, g].sum(axis=1), Ia, atol=1e-4)  # KCL within each parallel group
    assert np.ptp(I[-1, cm.groups[0]]) > 0.01  # unequal resistance -> unequal currents


# 3 ---------------------------------------------------------------------------------------------
def test_soc_and_energy_integration_constant_current():
    R, V0, Q, I = 0.02, 3.6, 2.0, 2.0
    cd = synthetic_cell(r0=R, ocv=V0, cap=Q)
    d = grid_design(series=1, parallel=1, cell_def=cd, sensors=False)
    d.electrical.interconnect.cell_tab_resistance_ohm = 0.0
    d.electrical.interconnect.lead_resistance_ohm = 0.0
    T = 1800.0
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": I, "unit": "A",
                     "until": {"max_duration_s": T}}], initial_soc=1.0)
    t = r.arrays["t"]
    soc = r.arrays["cell_soc"][:, 0]
    assert np.allclose(soc, 1.0 - I * t / (3600 * Q), atol=1e-6)
    E = r.meta["metrics"]["delivered_energy_Wh"]
    assert E == pytest.approx((V0 - I * R) * I * T / 3600.0, rel=1e-6)


# 4 ---------------------------------------------------------------------------------------------
def test_doubling_current_quadruples_resistive_heat():
    cd = synthetic_cell(r0=0.03)
    q = []
    for I in (1.0, 2.0):
        d = grid_design(series=1, parallel=1, cell_def=cd, sensors=False)
        cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": I, "unit": "A",
                         "until": {"max_duration_s": 20}}])
        q.append(r.arrays["Q_gen"][-1])
    assert q[1] / q[0] == pytest.approx(4.0, rel=1e-9)


# 5 ---------------------------------------------------------------------------------------------
def test_one_node_analytic_response():
    R, I, h = 0.05, 3.0, 8.0
    cd = synthetic_cell(r0=R, mass=0.05, cp=1000.0)
    d = grid_design(series=1, parallel=1, cell_def=cd, sensors=False)
    d.electrical.interconnect.cell_tab_resistance_ohm = 0.0
    d.bms.enabled = False
    Tamb, T0 = 298.15, 293.15
    tend = 3000.0
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": I, "unit": "A",
                     "until": {"max_duration_s": tend}}],
                initial_temperature_K=T0, ambient={"mode": "constant", "T_K": Tamb}, external_h_W_m2K=h,
                initial_soc=1.0, solver={"rtol": 1e-8, "atol": 1e-9})
    hA = h * lone_cell_area(cd)
    C = 0.05 * 1000.0
    Q = I * I * R
    t = r.arrays["t"]
    T = r.arrays["cell_T"][:, 0].astype(float)
    Ta = Tamb + Q / hA + (T0 - Tamb - Q / hA) * np.exp(-(hA / C) * t)
    assert np.max(np.abs(T - Ta)) < 2e-3  # declared tolerance: 2 mK (float32 storage + solver tolerance)


# 6 ---------------------------------------------------------------------------------------------
def test_adiabatic_rest_holds_temperature():
    cd = synthetic_cell()
    d = grid_design(series=1, parallel=2, cell_def=cd, sensors=False)
    cm, r = run(d, [{"id": "r", "kind": "rest", "duration_s": 3600}], initial_temperature_K=305.0,
                ambient={"mode": "constant", "T_K": 280.0}, external_h_W_m2K=ADIABATIC_H)
    assert np.max(np.abs(r.arrays["cell_T"] - 305.0)) < 1e-4


def test_adiabatic_heated_body_stores_energy():
    R, I = 0.04, 4.0
    cd = synthetic_cell(r0=R, mass=0.05, cp=1000.0)
    d = grid_design(series=1, parallel=1, cell_def=cd, sensors=False)
    d.electrical.interconnect.cell_tab_resistance_ohm = 0.0
    d.bms.enabled = False
    tend = 1200.0
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": I, "unit": "A",
                     "until": {"max_duration_s": tend}}], external_h_W_m2K=ADIABATIC_H,
                solver={"rtol": 1e-8, "atol": 1e-9})
    dT = float(r.arrays["cell_T"][-1, 0]) - 298.15
    assert 0.05 * 1000.0 * dT == pytest.approx(I * I * R * tend, rel=1e-4)


# 7 ---------------------------------------------------------------------------------------------
def test_internal_exchange_conserves_energy():
    cd = synthetic_cell(mass=0.05, cp=1000.0)
    d = grid_design(series=1, parallel=2, cell_def=cd, sensors=False, gap=0.0005)
    sc = scenario([{"id": "r", "kind": "rest", "duration_s": 7200}], external_h_W_m2K=ADIABATIC_H)
    cm = compile_design(d, sc)
    assert any(i["kind"] == "cyl_cyl" for i in cm.interfaces)
    solver = PackNetworkSolver(cm)
    T_hot, T_cold = 310.0, 290.0
    # direct integration of the thermal subsystem from an asymmetric start
    from scipy.integrate import solve_ivp
    from volttwin.solvers.pack_network import Ctrl
    y = np.zeros(solver.ny)
    y[:2] = 1.0
    y[solver.o_T + cm.cell_node[0]] = T_hot
    y[solver.o_T + cm.cell_node[1]] = T_cold
    ctrl = Ctrl("rest")
    sol = solve_ivp(lambda t, yy: solver.rhs(t, yy, ctrl), (0, 7200), y, method="BDF", rtol=1e-9, atol=1e-10,
                    jac=lambda t, yy: solver.jac(t, yy, ctrl))
    Tend = sol.y[solver.o_T + cm.cell_node, -1]
    C = solver.C[cm.cell_node]
    assert float(C @ Tend) == pytest.approx(float(C @ np.array([T_hot, T_cold])), rel=1e-9)
    assert abs(Tend[0] - Tend[1]) < abs(T_hot - T_cold)  # heat flowed hot -> cold


def test_coolant_exchange_conserves_energy():
    cd = synthetic_cell(r0=0.05)
    d = grid_design(series=2, parallel=2, cell_def=cd, plate="liquid", sensors=False)
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 4.0, "unit": "A",
                     "until": {"max_duration_s": 1800}}], external_h_W_m2K=ADIABATIC_H,
                solver={"rtol": 1e-7, "atol": 1e-8, "output_dt_s": 5})
    m = r.meta["metrics"]
    assert abs(m["energy_balance_relative"]) < 1e-5
    # coolant energy equals m*cp*integral(T_out - T_in): trapezoid on sampled outlet temperature
    lp = cm.loops[0]
    t = r.arrays["t"]
    tout = r.arrays["loop_outlet_T"][:, 0].astype(float)
    E_int = np.trapezoid(lp.m_dot * lp.cp * (tout - lp.T_in), t) / 3600.0
    assert E_int == pytest.approx(m["coolant_heat_Wh"], rel=2e-2)
    assert np.all(tout[1:] > lp.T_in)  # finite flow: outlet warmer than inlet


# 8 ---------------------------------------------------------------------------------------------
def test_symmetry_and_imposed_asymmetry():
    cd = synthetic_cell(r0=0.05)
    d = grid_design(series=1, parallel=2, cell_def=cd, plate="passive", sensors=False)
    proto = [{"id": "a", "kind": "cc", "direction": "discharge", "value": 4.0, "unit": "A",
              "until": {"max_duration_s": 1200}}]
    cm, r = run(d, proto)
    T = r.arrays["cell_T"][-1]
    assert abs(float(T[0]) - float(T[1])) < 1e-4
    # shrink the plate so that it only covers cell 0 -> cell 0 must be cooler
    d2 = grid_design(series=1, parallel=2, cell_def=cd, plate="passive", sensors=False)
    pl = next(c for c in d2.components if isinstance(c, CoolingPlateComponent))
    c0 = next(c for c in d2.components if c.id == "c00_00")
    pl.size = [cd.geometry.diameter + 0.001, pl.size[1], pl.size[2]]
    pl.position = [c0.position[0], 0.0, pl.position[2]]
    cm2, r2 = run(d2, proto)
    T2 = r2.arrays["cell_T"][-1]
    assert float(T2[0]) < float(T2[1]) - 0.05


# 9 ---------------------------------------------------------------------------------------------
def test_tolerance_refinement_converges():
    d = grid_design(series=2, parallel=2, plate="liquid")
    proto = [{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C",
              "until": {"v_cell_min_V": 2.7}}]
    res = []
    for rtol, atol in ((1e-4, 1e-5), (1e-8, 1e-9)):
        cm, r = run(d, proto, solver={"rtol": rtol, "atol": atol})
        res.append(r.meta["metrics"])
    assert abs(res[0]["T_max_C"] - res[1]["T_max_C"]) < 0.02
    assert abs(res[0]["duration_s"] - res[1]["duration_s"]) < 5.0
    assert abs(res[0]["delivered_energy_Wh"] - res[1]["delivered_energy_Wh"]) / res[1]["delivered_energy_Wh"] < 2e-3


# 10 --------------------------------------------------------------------------------------------
def test_cccv_transition_holds_voltage_and_tapers():
    d = grid_design(series=2, parallel=2)
    cm, r = run(d, [{"id": "c", "kind": "cccv", "value": 0.5, "unit": "C", "cv_voltage_cell_V": 4.2,
                     "cutoff_value": 0.05, "cutoff_unit": "C"}], initial_soc=0.2)
    I = -r.arrays["I_act"]
    Vg = r.arrays["group_V"]
    Icc = 0.5 * cm.capacity_Ah[:2].sum()
    assert I[1] == pytest.approx(Icc, rel=1e-6)  # CC phase at requested current
    assert np.max(Vg) <= 4.2 + 1e-4  # cell-level CV limit respected
    assert I[-1] == pytest.approx(0.05 * cm.capacity_Ah[:2].sum(), rel=5e-3)  # ended at cutoff current
    assert r.meta["steps"][0]["end_reason"] == "cv_cutoff_current"
    cap = cm.capacity_Ah[:2].sum()
    cv_phase = (I < 0.99 * Icc) & (I > 0.06 * cap)
    assert cv_phase.sum() > 3  # a genuine taper phase exists between CC and cutoff
    cc_end = r.arrays["t"][np.argmax(I < 0.99 * Icc)]
    assert r.meta["metrics"]["charge_duration_s"] > cc_end + 60  # duration includes the CV taper


def test_undervoltage_protection_terminates_by_limit():
    cd = synthetic_cell(r0=0.02)
    cd.electrical.ocv.y = [2.5, 3.8]  # synthetic sloped OCV so the voltage falls
    cd.v_min_V = 3.0
    d = grid_design(series=1, parallel=1, cell_def=cd, sensors=False)
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C"}])
    assert r.status == "terminated_by_limit"
    assert any(e["kind"] == "protection_trip" and "under-voltage" in e["message"] for e in r.meta["events"])
    assert float(np.min(r.arrays["V_cell_min"])) == pytest.approx(3.0, abs=1e-4)


def test_soc_bound_stops_run_instead_of_extrapolating():
    cd = synthetic_cell(r0=0.02)  # flat OCV: voltage never reaches its limit
    d = grid_design(series=1, parallel=1, cell_def=cd, sensors=False)
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C"}],
                initial_soc=0.5)
    assert r.status == "terminated_by_limit"
    assert r.meta["metrics"]["duration_s"] == pytest.approx(1800.0, rel=1e-4)
    assert float(np.min(r.arrays["cell_soc"])) >= -1e-6


def test_step_voltage_termination_is_normal_completion():
    d = grid_design(series=1, parallel=2)
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C",
                     "until": {"v_cell_min_V": 3.0}}])
    assert r.status == "succeeded"
    assert r.meta["steps"][0]["end_reason"] == "v_cell_min"
    assert float(np.min(r.arrays["V_cell_min"])) >= 3.0 - 1e-6


def test_temperature_derating_reduces_actual_current_and_heat():
    cd = synthetic_cell(r0=0.08, discharge_T=(253.15, 309.15))  # distinct (low) discharge max 36 degC
    d = grid_design(series=1, parallel=2, cell_def=cd)
    d.bms.temperature_source = "all_cells_ideal"
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 4.0, "unit": "A",
                     "until": {"max_duration_s": 3000}}], external_h_W_m2K=3.0)
    kinds = [e["kind"] for e in r.meta["events"]]
    assert "bms_warning" in kinds and "bms_derating" in kinds
    der = r.arrays["derate"] < 1.0
    assert der.any()
    assert np.all(np.abs(r.arrays["I_act"][der]) < np.abs(r.arrays["I_req"][der]) - 1e-6)
    # heat recomputed from actual current
    k = np.argmax(der)
    I_cells = r.arrays["cell_I"][k].astype(float)
    assert r.arrays["Q_gen"][k] == pytest.approx(float(np.sum(I_cells**2 * (0.08 + 0.0005))), rel=1e-3)


def test_cold_scenario_blocks_charge_but_allows_discharge():
    cd = synthetic_cell(charge_T=(273.15, 318.15), discharge_T=(253.15, 333.15))
    d = grid_design(series=1, parallel=2, cell_def=cd)
    d.bms.temperature_source = "all_cells_ideal"
    cold = dict(initial_temperature_K=268.15, ambient={"mode": "constant", "T_K": 268.15})
    cm, r = run(d, [{"id": "a", "kind": "cc", "direction": "discharge", "value": 0.5, "unit": "C",
                     "until": {"max_duration_s": 300}},
                    {"id": "b", "kind": "cc", "direction": "charge", "value": 0.5, "unit": "C",
                     "until": {"max_duration_s": 300}}], **cold)
    assert r.meta["steps"][0]["end_reason"] == "duration"
    assert r.status == "terminated_by_limit"
    assert r.meta["steps"][1]["end_reason"] == "bms_cutoff"
    assert any("charge blocked" in e["message"] for e in r.meta["events"])


def test_bms_hysteresis_state_machine():
    d = grid_design(series=1, parallel=1)
    b = BMS(d.bms)
    th = d.bms.discharge
    h = d.bms.hysteresis_K
    assert b.update("discharge", th.T_warn_K + 0.1, 298.0).state == "warning"
    assert b.update("discharge", th.T_warn_K - h / 2, 298.0).state == "warning"  # inside hysteresis band
    assert b.update("discharge", th.T_warn_K - h - 0.1, 298.0).state == "normal"
    assert b.update("discharge", th.T_derate_K + 1, 298.0).state == "derating"
    dec = b.update("discharge", th.T_cutoff_K + 0.1, 298.0)
    assert dec.state == "cutoff" and not dec.allowed
    assert b.update("discharge", th.T_cutoff_K - h / 2, 298.0).state == "cutoff"
    assert b.update("discharge", th.T_cutoff_K - h - 0.1, 298.0).state == "recovery"
    assert b.update("discharge", th.T_warn_K - h - 0.1, 298.0).state == "normal"


def test_fan_failure_event_and_recalculated_response():
    d = grid_design(series=2, parallel=3, enclosure=True, fan=True)
    proto = [{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C",
              "until": {"max_duration_s": 2400}}]
    cm, r_ok = run(d, proto)
    cm2, r_fail = run(d, proto, events=[{"id": "e1", "t_s": 600, "kind": "fan_failure", "target_id": "fan1"}])
    assert any(e["kind"] == "fan_failure" for e in r_fail.meta["events"])
    assert r_fail.meta["metrics"]["T_max_C"] > r_ok.meta["metrics"]["T_max_C"] + 0.2
    t = r_fail.arrays["t"]
    assert np.all(r_fail.arrays["Q_air"][t > 600.5] == 0)
    assert np.all(r_fail.arrays["Q_air"][(t > 10) & (t < 599)] > 0)
    assert np.isnan(r_fail.arrays["fan_outlet_T"][-1, 0])


def test_infeasible_constant_power_is_detected():
    cd = synthetic_cell(r0=0.05)
    d = grid_design(series=1, parallel=1, cell_def=cd, sensors=False)
    cm, r = run(d, [{"id": "p", "kind": "cp", "direction": "discharge", "power_W": 500.0}])
    assert r.status == "terminated_by_limit"
    assert any(e["kind"] == "cp_infeasible" for e in r.meta["events"])
    assert np.all(r.arrays["V_pack"] > 0)


def test_pulse_train_and_repeat():
    d = grid_design(series=1, parallel=2)
    cm, r = run(d, [{"id": "rep", "kind": "repeat", "count": 2, "steps": [
        {"id": "p", "kind": "pulse", "direction": "discharge", "high_value": 1.0, "low_value": 0.0, "unit": "C",
         "t_high_s": 30, "t_low_s": 30, "cycles": 3},
        {"id": "r", "kind": "rest", "duration_s": 60}]}], solver={"output_dt_s": 5})
    assert len(r.meta["steps"]) == 4
    I = r.arrays["I_act"]
    assert I.max() == pytest.approx(1.0 * cm.capacity_Ah[:2].sum(), rel=1e-6)
    assert I.min() == pytest.approx(0.0, abs=1e-9)


def test_profile_step_current_interpolation():
    d = grid_design(series=1, parallel=1)
    cm, r = run(d, [{"id": "pr", "kind": "profile", "quantity": "current_A", "interpolation": "linear",
                     "data": [[0, 0.0], [100, 5.0], [200, 0.0]]}], solver={"output_dt_s": 10})
    t, I = r.arrays["t"], r.arrays["I_act"]
    k = np.argmin(np.abs(t - 50))
    assert I[k] == pytest.approx(2.5, abs=1e-6)
    assert t[-1] == pytest.approx(200.0)


# 12 / 14 ---------------------------------------------------------------------------------------
def test_design_hash_tracks_physics_not_names():
    d = grid_design(series=2, parallel=2)
    h0 = design_hash(d)
    d2 = d.model_copy(deep=True)
    d2.name = "renamed"
    d2.components[0].name = "renamed cell"
    assert design_hash(d2) == h0
    d3 = d.model_copy(deep=True)
    d3.components[0].position[0] += 0.001
    assert design_hash(d3) != h0


def test_result_series_follow_ids_not_order():
    d = grid_design(series=2, parallel=2, plate="passive")
    proto = [{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C",
              "until": {"max_duration_s": 600}}]
    cm, r = run(d, proto)
    d2 = d.model_copy(deep=True)
    d2.components = list(reversed(d2.components))
    cm2, r2 = run(d2, proto)
    a = dict(zip(r.meta["cell_ids"], r.arrays["cell_T"][-1]))
    b = dict(zip(r2.meta["cell_ids"], r2.arrays["cell_T"][-1]))
    assert r.meta["cell_ids"] != r2.meta["cell_ids"]
    for k in a:
        assert a[k] == pytest.approx(b[k], abs=1e-4)


def test_moving_cell_onto_plate_recompiles_contacts():
    d = grid_design(series=1, parallel=2, plate="passive")
    sc = scenario([{"id": "r", "kind": "rest", "duration_s": 10}])
    n0 = sum(1 for i in compile_design(d, sc).interfaces if i["medium"] == "TIM")
    d2 = d.model_copy(deep=True)
    d2.components[0].position[2] += 0.01  # lift one cell 10 mm off the plate
    cm2 = compile_design(d2, sc)
    n1 = sum(1 for i in cm2.interfaces if i["medium"] == "TIM")
    assert n1 == n0 - 1
