"""Shared fixtures. Analytical fixtures use SYNTHETIC cells (flat OCV, constant resistance) — labelled as such."""

from __future__ import annotations

import copy
import math

import pytest

from volttwin import data
from volttwin.builders import grid_design, scenario
from volttwin.domain.schemas import CellDefinition


def synthetic_cell(r0=0.02, ocv=3.6, cap=2.0, rc=False, r1=0.01, c1=2000.0, mass=0.05, cp=1000.0,
                   charge_T=(273.15, 318.15), discharge_T=(253.15, 333.15), Idis=None, Ich=None,
                   cid="synthetic") -> CellDefinition:
    base = copy.deepcopy(data.cells()["demo-18650-nmc"]).model_dump()
    base.update({
        "id": cid, "name": f"SYNTHETIC test cell ({cid})", "data_status": "illustrative_demo",
        "nominal_capacity_Ah": cap, "nominal_voltage_V": ocv, "v_min_V": 2.0, "v_max_V": 4.5, "mass_kg": mass,
        "limits": {"max_continuous_discharge_A": Idis, "max_continuous_charge_A": Ich,
                   "charge_T_min_K": charge_T[0], "charge_T_max_K": charge_T[1],
                   "discharge_T_min_K": discharge_T[0], "discharge_T_max_K": discharge_T[1]},
        "electrical": {
            "model": "thevenin1rc" if rc else "rint",
            "ocv": {"x": [0.0, 1.0], "y": [ocv, ocv], "x_name": "soc"},
            "r0": {"soc": [0.0, 1.0], "temperature_K": [298.15], "values": [[r0], [r0]]},
            **({"r1": {"soc": [0.0, 1.0], "temperature_K": [298.15], "values": [[r1], [r1]]},
                "c1": {"soc": [0.0, 1.0], "temperature_K": [298.15], "values": [[c1], [c1]]}} if rc else {}),
        },
        "thermal": {"specific_heat_J_kgK": cp, "k_radial_W_mK": 0.2, "k_axial_W_mK": 30.0, "emissivity": 0.8,
                    "core_mass_fraction": 0.9},
    })
    return CellDefinition.model_validate(base)


def lone_cell_area(cd: CellDefinition) -> float:
    g = cd.geometry
    r = g.diameter / 2
    return 2 * math.pi * r * g.height + 2 * math.pi * r * r


@pytest.fixture
def synth():
    return synthetic_cell


@pytest.fixture
def build():
    return grid_design


@pytest.fixture
def scen():
    return scenario
