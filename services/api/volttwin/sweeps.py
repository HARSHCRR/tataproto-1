"""Small bounded parameter sweeps (grid over <= 2 parameters, <= MAX_POINTS runs)."""

from __future__ import annotations

import itertools

import numpy as np

from .domain.schemas import (
    CCCVStep,
    CCStep,
    CellInstance,
    CoolingPlateComponent,
    Design,
    FanComponent,
    PulseStep,
    RepeatStep,
    Scenario,
)

MAX_POINTS = 25

PARAMS = {
    "ambient_C": {"label": "Ambient temperature", "unit": "°C"},
    "initial_temperature_C": {"label": "Initial cell temperature", "unit": "°C"},
    "current_scale": {"label": "Protocol current scale", "unit": "×"},
    "external_h": {"label": "External h", "unit": "W/m²K"},
    "fan_h": {"label": "Forced-air h (all fans)", "unit": "W/m²K"},
    "coolant_flow": {"label": "Coolant mass flow (all loops)", "unit": "kg/s"},
    "coolant_inlet_C": {"label": "Coolant inlet temperature", "unit": "°C"},
    "plate_ua": {"label": "Plate-to-coolant UA", "unit": "W/K"},
    "spacing_scale": {"label": "Cell pitch scale (about layout centroid)", "unit": "×"},
}


def apply_param(design: Design, scn: Scenario, key: str, value: float) -> tuple[Design, Scenario]:
    d = design.model_copy(deep=True)
    s = scn.model_copy(deep=True)
    if key == "ambient_C":
        s.ambient.mode = "constant"
        s.ambient.T_K = value + 273.15
    elif key == "initial_temperature_C":
        s.initial_temperature_K = value + 273.15
    elif key == "current_scale":
        def scale(st):
            if isinstance(st, (CCStep, CCCVStep)):
                st.value *= value
            elif isinstance(st, PulseStep):
                st.high_value *= value
                st.low_value *= value
        for st in s.protocol:
            if isinstance(st, RepeatStep):
                for ss in st.steps:
                    scale(ss)
            else:
                scale(st)
    elif key == "external_h":
        s.external_h_W_m2K = value
    elif key == "fan_h":
        for c in d.components:
            if isinstance(c, FanComponent):
                c.h_forced_W_m2K = value
    elif key in ("coolant_flow", "coolant_inlet_C", "plate_ua"):
        for c in d.components:
            if isinstance(c, CoolingPlateComponent) and c.liquid is not None:
                if key == "coolant_flow":
                    c.liquid.mass_flow_kg_s = value
                elif key == "coolant_inlet_C":
                    c.liquid.inlet_temperature_K = value + 273.15
                else:
                    c.liquid.ua_W_K = value
    elif key == "spacing_scale":
        cells = [c for c in d.components if isinstance(c, CellInstance)]
        if cells:
            cen = np.mean([[c.position[0], c.position[1]] for c in cells], axis=0)
            for c in cells:
                c.position = [float(cen[0] + (c.position[0] - cen[0]) * value),
                              float(cen[1] + (c.position[1] - cen[1]) * value), c.position[2]]
    else:
        raise ValueError(f"unsupported sweep parameter {key}")
    return d, s


def grid(params: list[dict]) -> list[dict]:
    if not 1 <= len(params) <= 2:
        raise ValueError("a sweep needs 1 or 2 parameters")
    for p in params:
        if p["key"] not in PARAMS:
            raise ValueError(f"unsupported sweep parameter {p['key']}")
        if not p["values"]:
            raise ValueError("each sweep parameter needs at least one value")
    combos = list(itertools.product(*[p["values"] for p in params]))
    if len(combos) > MAX_POINTS:
        raise ValueError(f"sweep has {len(combos)} points; the limit is {MAX_POINTS}")
    return [{p["key"]: v for p, v in zip(params, c)} for c in combos]
