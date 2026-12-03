"""Derive a 1-RC equivalent-circuit parameterisation from PyBaMM's Chen2020 (LG M50) set.

Method (disclosed in the cell preset provenance):
  * Capacity & OCV(SOC): isothermal SPMe C/25 discharge 4.2 V -> 2.5 V at 25 degC, using PyBaMM's
    "Bulk open-circuit voltage [V]" against capacity-derived SOC.
  * R0, R1, C1 (SOC, T): isothermal SPMe 1C discharge pulse of 60 s from rest at each SOC/T.
    R0 = overpotential at the first sample (0.1 s) / I.  R1, tau fitted by least squares to
    (eta(t)/I - R0) over 0.1..60 s with a single exponential; C1 = tau / R1.
  * Results are a MODEL-DERIVED reduced-order fit, not measured cell data.

Usage:  .venv/bin/python scripts/derive_ecm_lgm50.py  > ../../data/presets/derived/lgm50_ecm.json
"""

from __future__ import annotations

import json
import sys
import warnings

import numpy as np
import pybamm
from scipy.optimize import curve_fit

warnings.filterwarnings("ignore")

SOC_GRID = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.98]
T_GRID_C = [0.0, 10.0, 25.0, 40.0]


def base_params(T_K: float) -> pybamm.ParameterValues:
    pv = pybamm.ParameterValues("Chen2020")
    pv["Ambient temperature [K]"] = T_K
    pv["Initial temperature [K]"] = T_K
    return pv


def ocv_curve():
    model = pybamm.lithium_ion.SPMe()
    pv = base_params(298.15)
    exp = pybamm.Experiment(["Discharge at C/25 until 2.5 V"])
    sim = pybamm.Simulation(model, parameter_values=pv, experiment=exp)
    sol = sim.solve(initial_soc=1.0)
    q = sol["Discharge capacity [A.h]"].entries
    ocv = sol["Bulk open-circuit voltage [V]"].entries
    cap = float(q[-1])
    soc = 1.0 - q / cap
    order = np.argsort(soc)
    soc, ocv = soc[order], ocv[order]
    grid = np.linspace(0.0, 1.0, 41)
    table = np.interp(grid, soc, ocv)
    return cap, [round(float(g), 4) for g in grid], [round(float(v), 5) for v in table]


def pulse(soc0: float, T_K: float, I: float):
    model = pybamm.lithium_ion.SPMe()
    pv = base_params(T_K)
    exp = pybamm.Experiment([pybamm.step.current(I, duration=60, period=0.1)])
    sim = pybamm.Simulation(model, parameter_values=pv, experiment=exp)
    sol = sim.solve(initial_soc=soc0)
    t = sol["Time [s]"].entries
    eta = sol["Bulk open-circuit voltage [V]"].entries - sol["Voltage [V]"].entries
    return t, eta


def fit_rc(t, eta, I):
    m = t > 0
    t, eta = t[m], eta[m]
    r_total = eta / I
    r0 = float(r_total[0])
    y = r_total - r0

    def f(tt, r1, tau):
        return r1 * (1.0 - np.exp(-tt / tau))

    try:
        (r1, tau), _ = curve_fit(f, t, y, p0=[max(y[-1], 1e-4), 10.0], bounds=([1e-6, 0.5], [1.0, 1000.0]))
    except Exception:
        r1, tau = max(float(y[-1]), 1e-5), 10.0
    return r0, float(r1), float(tau)


def main():
    cap, soc_grid, ocv = ocv_curve()
    I = cap  # 1C
    r0 = np.zeros((len(SOC_GRID), len(T_GRID_C)))
    r1 = np.zeros_like(r0)
    c1 = np.zeros_like(r0)
    for j, Tc in enumerate(T_GRID_C):
        for i, s in enumerate(SOC_GRID):
            t, eta = pulse(s, Tc + 273.15, I)
            a, b, tau = fit_rc(t, eta, I)
            r0[i, j], r1[i, j], c1[i, j] = a, b, tau / b
            print(f"SOC {s:.2f} T {Tc:5.1f}C  R0 {a*1e3:.2f} mOhm  R1 {b*1e3:.2f} mOhm  tau {tau:.1f}s", file=sys.stderr)
    out = {
        "generator": "services/api/scripts/derive_ecm_lgm50.py",
        "pybamm_version": pybamm.__version__,
        "parameter_set": "Chen2020",
        "model": "SPMe (isothermal)",
        "capacity_Ah_C25": round(cap, 4),
        "ocv": {"x": soc_grid, "y": ocv, "x_name": "soc"},
        "soc_grid": SOC_GRID,
        "temperature_K": [round(Tc + 273.15, 2) for Tc in T_GRID_C],
        "r0": np.round(r0, 6).tolist(),
        "r1": np.round(r1, 6).tolist(),
        "c1": np.round(c1, 2).tolist(),
    }
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
