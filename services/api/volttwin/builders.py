"""Programmatic design construction (used by tests, sweeps and fixtures).

The interactive editor has its own TypeScript generator (apps/web/src/domain/layout.ts) that produces
the same canonical schema. Both obey the conventions in domain/schemas.py.
"""

from __future__ import annotations

import copy

from . import data
from .domain.schemas import (
    BMSConfig,
    BMSThresholds,
    CellDefinition,
    CellInstance,
    CoolingPlateComponent,
    Design,
    ElectricalTopology,
    EnclosureComponent,
    FanComponent,
    LiquidLoop,
    ParallelGroup,
    Provenance,
    Scenario,
    SensorComponent,
    TIM,
)


def default_bms(cd: CellDefinition) -> BMSConfig:
    lim = cd.limits
    missing = any(v is None for v in (lim.charge_T_min_K, lim.charge_T_max_K, lim.discharge_T_min_K,
                                      lim.discharge_T_max_K))
    cmin = lim.charge_T_min_K if lim.charge_T_min_K is not None else 273.15
    cmax = lim.charge_T_max_K if lim.charge_T_max_K is not None else 318.15
    dmin = lim.discharge_T_min_K if lim.discharge_T_min_K is not None else 253.15
    dmax = lim.discharge_T_max_K if lim.discharge_T_max_K is not None else 333.15
    prov = Provenance(status="engineering_assumption" if missing else "user_input",
                      source=f"Derived from cell limits of '{cd.name}' ({cd.data_status}): cutoff = cell max, "
                             "derate = max − 5 K, warning = max − 10 K." + (" Missing limits replaced by "
                                                                           "illustrative defaults." if missing else ""))
    return BMSConfig(
        charge=BMSThresholds(T_min_K=cmin, T_warn_K=cmax - 10, T_derate_K=cmax - 5, T_cutoff_K=cmax),
        discharge=BMSThresholds(T_min_K=dmin, T_warn_K=dmax - 10, T_derate_K=dmax - 5, T_cutoff_K=dmax),
        threshold_provenance=prov,
    )


def grid_design(
    cell_id: str = "lg-m50-ref",
    series: int = 2,
    parallel: int = 2,
    gap: float = 0.002,
    enclosure: bool = False,
    plate: str | None = None,  # None | passive | liquid | fixed_temperature
    fan: bool = False,
    sensors: bool = True,
    name: str = "test",
    cell_def: CellDefinition | None = None,
) -> Design:
    """Rectangular cylindrical/prismatic grid: rows = series groups (along Y), columns = parallel (along X)."""
    cd = cell_def or copy.deepcopy(data.cells()[cell_id])
    g = cd.geometry
    if g.shape == "cylindrical":
        dx = dy = g.diameter + gap
        h = g.height
    elif g.shape == "prismatic":
        dx, dy, h = g.width + gap, g.depth + gap, g.height
    else:
        dx, dy, h = g.width + gap, g.thickness + gap, g.height
    comps = []
    groups = []
    z0 = 0.0
    plate_t = 0.004
    tim_t = 0.0005
    if plate:
        z0 = plate_t + tim_t
    wall = 0.003
    margin = 0.004
    W = parallel * dx
    D = series * dy
    x0, y0 = -W / 2 + dx / 2, -D / 2 + dy / 2
    base = 0.0
    if enclosure:
        base = -wall
    for s in range(series):
        ids = []
        for p in range(parallel):
            cid = f"c{s:02d}_{p:02d}"
            comps.append(CellInstance(id=cid, name=cid, cell_def_id=cd.id,
                                      position=[x0 + p * dx, y0 + s * dy, z0 + h / 2],
                                      polarity="up" if s % 2 == 0 else "down"))
            ids.append(cid)
        groups.append(ParallelGroup(id=f"g{s:02d}", name=f"P{s + 1}", cell_ids=ids))
    if plate:
        loop = None
        if plate == "liquid":
            loop = LiquidLoop(inlet_temperature_K=298.15, mass_flow_kg_s=0.02, coolant_cp_J_kgK=3300, ua_W_K=20.0,
                              coolant_volume_m3=2e-5, coolant_density_kg_m3=1070)
        comps.append(CoolingPlateComponent(
            id="plate1", name="Cooling plate", size=[W + 0.004, D + 0.004, plate_t],
            position=[0.0, 0.0, plate_t / 2], material_id="aluminium_6061",
            tim=TIM(material_id="gap_pad", thickness_m=tim_t, conductivity_W_mK=3.0),
            mode=plate, liquid=loop, fixed_temperature_K=298.15 if plate == "fixed_temperature" else None))
    if enclosure:
        hx, hy = W / 2 + margin + wall, D / 2 + margin + wall
        H = z0 + h + margin + 2 * wall
        comps.append(EnclosureComponent(
            id="enc1", name="Enclosure", shape="box",
            footprint=[[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]], base_z=base, height=H + 0.0,
            wall_thickness=wall, material_id="aluminium_6061", shape_params={"length": 2 * hx, "width": 2 * hy}))
    if fan:
        comps.append(FanComponent(id="fan1", name="Fan", direction="+x", h_forced_W_m2K=30.0,
                                  volumetric_flow_m3_s=0.005, position=[-W / 2 - 0.02, 0, h / 2]))
    if sensors:
        comps.append(SensorComponent(id="s1", name="Probe 1", attached_to=groups[0].cell_ids[0]))
        comps.append(SensorComponent(id="s2", name="Probe 2", attached_to=groups[-1].cell_ids[-1]))
    return Design(id="d1", name=name, cell_definitions=[cd], components=comps,
                  electrical=ElectricalTopology(groups=groups), bms=default_bms(cd))


def scenario(protocol: list[dict], **kw) -> Scenario:
    d = {"id": "sc1", "name": "test", "protocol": protocol}
    d.update(kw)
    return Scenario.model_validate(d)
