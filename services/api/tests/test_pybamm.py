"""Spec §20 item 11: a real PyBaMM reference experiment runs and returns finite outputs; identity is preserved."""

from __future__ import annotations

import numpy as np
import pybamm
import pytest

from volttwin.builders import grid_design, scenario
from volttwin.solvers.pybamm_cell import preflight_pybamm, run_pybamm

PROTO = [
    {"id": "d", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C", "until": {"v_cell_min_V": 3.0}},
    {"id": "r", "kind": "rest", "duration_s": 600},
    {"id": "c", "kind": "cccv", "value": 0.5, "unit": "C", "cv_voltage_cell_V": 4.2, "cutoff_value": 0.05,
     "cutoff_unit": "C"},
]


def test_pybamm_reference_experiment_end_to_end():
    d = grid_design(series=2, parallel=2)
    sc = scenario(PROTO, pybamm={"model": "SPMe", "thermal": "lumped", "heat_transfer_coefficient_W_m2K": 10})
    rep, cd = preflight_pybamm(d, sc)
    assert rep.ok
    assert cd.pybamm.parameter_set == "Chen2020"
    r = run_pybamm(d, sc)
    assert r.status == "succeeded", r.message
    for k in ("t", "V_pack", "I_act", "T_cell_max", "Q_gen", "soc_mean"):
        assert np.all(np.isfinite(r.arrays[k])), k
    assert r.meta["engine"] == "pybamm_cell"
    assert r.meta["model"]["parameter_set"] == "Chen2020"
    assert r.meta["model"]["electrochemical"] == "SPMe"
    assert pybamm.__version__ in r.meta["engine_version"]
    assert r.arrays["V_pack"].min() >= 3.0 - 1e-3
    assert r.arrays["V_pack"].max() <= 4.2 + 1e-3
    assert r.meta["metrics"]["T_max_C"] > 25.0  # heat generation warms the lumped cell
    assert r.meta["metrics"]["charge_duration_s"] > 0
    assert len(r.meta["steps"]) == 4  # discharge, rest, CC, CV


def test_pybamm_rejects_cell_without_parameter_set():
    d = grid_design(cell_id="demo-18650-nmc", series=1, parallel=1)
    rep, cd = preflight_pybamm(d, scenario(PROTO))
    assert not rep.ok
    assert any(i.code == "E_PYBAMM_UNSUPPORTED_CELL" for i in rep.issues)
    with pytest.raises(ValueError):
        run_pybamm(d, scenario(PROTO))


def test_pybamm_unsupported_inputs_are_reported():
    d = grid_design(series=1, parallel=1, enclosure=True, fan=True)
    sc = scenario(PROTO, events=[{"id": "e", "t_s": 10, "kind": "fan_failure"}])
    rep, _ = preflight_pybamm(d, sc)
    codes = {i.code for i in rep.issues}
    assert "W_PYBAMM_EVENTS" in codes and "I_PYBAMM_HARDWARE" in codes
    assert any("BMS" in x for x in rep.summary.not_modelled)
