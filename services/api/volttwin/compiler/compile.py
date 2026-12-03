"""Compile an immutable design snapshot + scenario into an explicit solver model.

Three structures are kept separate and explicit:
  1. Physical assembly  -> primitives, contacts, mass/cost
  2. Electrical topology -> series chain of parallel groups with branch/link resistances
  3. Thermal network     -> nodes (C), conductances (G), boundaries (hA, radiation, solar, streams)

Nothing in the thermal network is inferred from mesh contact for electrical purposes, and touching
meshes never create electrical connections.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections import Counter
from dataclasses import dataclass, field

import numpy as np

from .. import data
from ..domain.schemas import (
    CCCVStep,
    CCStep,
    CellDefinition,
    CellInstance,
    CoolingPlateComponent,
    CPStep,
    CVStep,
    Design,
    EnclosureComponent,
    FanComponent,
    HolderComponent,
    Issue,
    PreflightReport,
    PreflightSummary,
    PulseStep,
    RepeatStep,
    Scenario,
    SensorComponent,
)
from .geometry import (
    TOL,
    Prim,
    SpatialHash,
    box_prim,
    cell_prim,
    conductance,
    contact_between,
    overlaps,
    point_in_polygon,
    polygon_area,
    polygon_problems,
)

SIGMA = 5.670374419e-8
TIM_GAP_TOLERANCE = 0.0005  # m: gap up to TIM thickness + this is considered filled by the TIM


def canonical_hash(obj: dict) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]


def design_hash(design: Design) -> str:
    d = design.model_dump(mode="json")
    for k in ("name", "notes", "revision", "parent_design_id"):
        d.pop(k, None)
    for c in d["components"]:
        c.pop("name", None)
    return canonical_hash(d)


def scenario_hash(scn: Scenario) -> str:
    d = scn.model_dump(mode="json")
    d.pop("name", None)
    d.pop("description", None)
    return canonical_hash(d)


@dataclass
class ThermalNode:
    id: str
    kind: str  # cell, cell_core, cell_surface, wall, air, plate
    label: str
    C: float
    component_id: str | None = None
    fixed_T: float | None = None


@dataclass
class FanStream:
    id: str
    m_dot: float
    cp: float
    bands: list[tuple[np.ndarray, np.ndarray]]  # (node indices, hA W/K) per band, upstream first
    off_links: list[tuple[int, int, float]]  # links active only when the fan is OFF


@dataclass
class LiquidLoopModel:
    plate_id: str
    node: int
    m_dot: float
    cp: float
    UA: float
    T_in: float


@dataclass
class SensorModel:
    id: str
    node: int
    attached_to: str
    delay_s: float
    noise_sigma_K: float
    used_by_bms: bool


@dataclass
class CompiledModel:
    design: Design
    scenario: Scenario
    design_hash: str
    scenario_hash: str
    issues: list[Issue]
    summary: PreflightSummary | None
    interfaces: list[dict]
    # electrical
    cell_ids: list[str] = field(default_factory=list)
    cell_def_of: list[str] = field(default_factory=list)
    defs: dict[str, CellDefinition] = field(default_factory=dict)
    capacity_Ah: np.ndarray | None = None
    r0_scale: np.ndarray | None = None
    groups: list[np.ndarray] = field(default_factory=list)
    group_ids: list[str] = field(default_factory=list)
    R_tab: np.ndarray | None = None
    R_links: np.ndarray | None = None
    R_lead: float = 0.0
    # thermal
    nodes: list[ThermalNode] = field(default_factory=list)
    cell_node: np.ndarray | None = None  # node holding heat/electrical temperature (core or single)
    cell_surface_node: np.ndarray | None = None
    links: list[tuple[int, int, float]] = field(default_factory=list)
    amb_links: list[tuple[int, float]] = field(default_factory=list)
    rad_links: list[tuple[int, float]] = field(default_factory=list)
    solar_W: np.ndarray | None = None
    fans: list[FanStream] = field(default_factory=list)
    loops: list[LiquidLoopModel] = field(default_factory=list)
    sensors: list[SensorModel] = field(default_factory=list)
    air_node: int | None = None
    wall_nodes: list[int] = field(default_factory=list)
    plate_nodes: dict[str, int] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return not any(i.severity == "error" for i in self.issues)

    def report(self, engine: str = "pack_network") -> PreflightReport:
        return PreflightReport(ok=self.ok, engine=engine, design_hash=self.design_hash,
                               scenario_hash=self.scenario_hash, issues=self.issues, summary=self.summary,
                               interfaces=self.interfaces)


def _nominal_r0(cd: CellDefinition) -> float:
    t = cd.electrical.r0
    T = t.temperature_K
    j = int(np.argmin(np.abs(np.array(T) - 298.15)))
    col = [row[j] for row in t.values]
    return float(np.interp(0.5, t.soc, col))


def compile_design(design: Design, scenario: Scenario) -> CompiledModel:  # noqa: C901
    issues: list[Issue] = []
    limitations: list[str] = []
    not_modelled: list[str] = [
        "holder thermal conduction (holders contribute mass and cost only)",
        "terminal/tab geometry in collision checks",
        "humidity, altitude, vibration, ageing",
        "thermal runaway and abuse propagation",
        "solved airflow / CFD velocity fields",
    ]

    def err(code, msg, ids=()):
        issues.append(Issue(code=code, severity="error", message=msg, component_ids=list(ids)))

    def warn(code, msg, ids=()):
        issues.append(Issue(code=code, severity="warning", message=msg, component_ids=list(ids)))

    def info(code, msg, ids=()):
        issues.append(Issue(code=code, severity="info", message=msg, component_ids=list(ids)))

    mats = {**data.materials()}
    defs = {cd.id: cd for cd in design.cell_definitions}
    th = design.thermal

    cells = [c for c in design.components if isinstance(c, CellInstance)]
    encls = [c for c in design.components if isinstance(c, EnclosureComponent)]
    plates = [c for c in design.components if isinstance(c, CoolingPlateComponent)]
    fans = [c for c in design.components if isinstance(c, FanComponent)]
    holders = [c for c in design.components if isinstance(c, HolderComponent)]
    sensors = [c for c in design.components if isinstance(c, SensorComponent)]
    comp_by_id = {c.id: c for c in design.components}

    model = CompiledModel(design=design, scenario=scenario, design_hash=design_hash(design),
                          scenario_hash=scenario_hash(scenario), issues=issues, summary=None, interfaces=[])

    if not cells:
        err("E_NO_CELLS", "Design contains no cells.")
    for c in cells:
        if c.cell_def_id not in defs:
            err("E_CELL_DEF_MISSING", f"Cell {c.id} references unknown cell definition '{c.cell_def_id}'.", [c.id])

    def material(mid: str, who: str):
        m = mats.get(mid)
        if m is None:
            err("E_MATERIAL_MISSING", f"{who}: unknown material '{mid}'.")
        return m

    medium = material(th.interstitial_material_id, "Interstitial medium")
    k_med = medium.conductivity_W_mK if medium else 0.0263

    # ------------------------------------------------------------------ primitives
    prims: dict[str, Prim] = {}
    for c in cells:
        cd = defs.get(c.cell_def_id)
        if cd is None:
            continue
        p = cell_prim(c.id, cd.geometry, c.position, c.rotation, c.polarity)
        prims[c.id] = p
        if not p.aligned:
            warn("W_NON_AXIS_ALIGNED", f"Cell {c.id} rotation is not a multiple of 90°: conservative bounding box used "
                 "for collisions and no automatic thermal contacts are generated.", [c.id])
    for pl in plates:
        prims[pl.id] = box_prim(pl.id, pl.size, pl.position, pl.rotation)
        material(pl.material_id, f"Cooling plate {pl.id}")
        if pl.tim.material_id:
            material(pl.tim.material_id, f"TIM of {pl.id}")

    # ------------------------------------------------------------------ enclosure
    enc = None
    wall_prims: list[Prim] = []
    wall_info: list[dict] = []
    if len(encls) > 1:
        err("E_MULTIPLE_ENCLOSURES", "Only one enclosure per design is supported in this build.", [e.id for e in encls])
    if encls:
        enc = encls[0]
        poly = [list(map(float, p)) for p in enc.footprint]
        probs = polygon_problems(poly)
        for pr in probs:
            err("E_BAD_POLYGON", f"Enclosure footprint invalid: {pr}.", [enc.id])
        if not probs and polygon_area(poly) < 0:
            poly = poly[::-1]
            info("I_POLYGON_REORIENTED", "Enclosure footprint was clockwise; treated as counter-clockwise.", [enc.id])
        enc_mat = material(enc.material_id, f"Enclosure {enc.id}")
        t = enc.wall_thickness
        z0 = enc.base_z
        z_floor_in = z0 + t
        z_top_in = z0 + enc.height - (t if enc.has_lid else 0.0)
        if z_top_in - z_floor_in <= 0:
            err("E_ENCLOSURE_DIMS", "Enclosure height must exceed wall thickness.", [enc.id])
        if not probs:
            xs = [p[0] for p in poly]
            ys = [p[1] for p in poly]
            lo2, hi2 = (min(xs), min(ys)), (max(xs), max(ys))
            fp_area = abs(polygon_area(poly))
            wall_info.append({"id": f"{enc.id}:floor", "label": "Enclosure floor", "area": fp_area,
                              "prim": Prim(f"{enc.id}:floor", "box",
                                           np.array([(lo2[0] + hi2[0]) / 2, (lo2[1] + hi2[1]) / 2, z0 + t / 2]),
                                           np.array([(hi2[0] - lo2[0]) / 2, (hi2[1] - lo2[1]) / 2, t / 2])),
                              "face": "floor"})
            if enc.has_lid:
                wall_info.append({"id": f"{enc.id}:lid", "label": "Enclosure lid", "area": fp_area,
                                  "prim": Prim(f"{enc.id}:lid", "box",
                                               np.array([(lo2[0] + hi2[0]) / 2, (lo2[1] + hi2[1]) / 2,
                                                         z0 + enc.height - t / 2]),
                                               np.array([(hi2[0] - lo2[0]) / 2, (hi2[1] - lo2[1]) / 2, t / 2])),
                                  "face": "lid"})
            n = len(poly)
            hz = (z_top_in - z_floor_in) / 2
            zc = (z_top_in + z_floor_in) / 2
            for i in range(n):
                a, b = poly[i], poly[(i + 1) % n]
                L = math.hypot(b[0] - a[0], b[1] - a[1])
                nin = np.array([-(b[1] - a[1]) / L, (b[0] - a[0]) / L])  # inward normal for CCW
                prim = None
                if abs(a[1] - b[1]) < 1e-9 or abs(a[0] - b[0]) < 1e-9:
                    mid = (np.array(a) + np.array(b)) / 2 + nin * t / 2
                    if abs(a[1] - b[1]) < 1e-9:
                        half = np.array([L / 2, t / 2, hz])
                    else:
                        half = np.array([t / 2, L / 2, hz])
                    prim = Prim(f"{enc.id}:side{i}", "box", np.array([mid[0], mid[1], zc]), half)
                else:
                    limitations.append(f"Enclosure side {i} is not axis-aligned: no conduction contacts to it are "
                                       "generated (convection via interior air only).")
                wall_info.append({"id": f"{enc.id}:side{i}", "label": f"Enclosure side {i}",
                                  "area": L * enc.height, "prim": prim, "face": "side", "edge": (a, b), "L": L})
            wall_prims = [w["prim"] for w in wall_info if w["prim"] is not None]

            # containment of cells and plates
            min_clear = math.inf
            for cid, p in list(prims.items()):
                inside, clear = _contained(p, poly, t, z_floor_in, z_top_in if enc.has_lid else math.inf)
                min_clear = min(min_clear, clear)
                if not inside:
                    err("E_OUTSIDE_ENCLOSURE", f"{cid} lies outside the enclosure interior or intersects a wall.", [cid])
            model_min_clear = None if min_clear == math.inf else min_clear
        else:
            model_min_clear = None
    else:
        model_min_clear = None
        enc_mat = None

    # ------------------------------------------------------------------ overlaps & contacts
    all_prims = [prims[k] for k in prims]
    if all_prims:
        size = max(float(np.max(2 * p.half)) for p in all_prims)
        sh = SpatialHash(all_prims, size)
        pairs = sh.candidate_pairs(pad=th.max_conduction_gap_m)
    else:
        pairs = set()
    cell_ids_set = {c.id for c in cells}
    contacts = []
    min_gap = math.inf
    overlap_found = set()
    for i, j in pairs:
        a, b = all_prims[i], all_prims[j]
        if overlaps(a, b):
            overlap_found.add((a.id, b.id))
            err("E_OVERLAP", f"{a.id} overlaps {b.id}" + ("" if a.aligned and b.aligned else
                " (conservative bounding-box check)"), [a.id, b.id])
            continue
        ct = contact_between(a, b, th.max_conduction_gap_m)
        if ct is not None:
            contacts.append(ct)
            if a.id in cell_ids_set and b.id in cell_ids_set:
                min_gap = min(min_gap, ct.gap)
    # cell gaps for cells that are not in conduction range: compute nearest via AABB distance (display only)
    if min_gap == math.inf and len(cells) > 1:
        min_gap = None
    elif min_gap == math.inf:
        min_gap = None

    # contacts with enclosure panels (walls, floor, lid)
    for w in wall_info:
        wp = w["prim"]
        if wp is None:
            continue
        for p in all_prims:
            ct = contact_between(p, wp, th.max_conduction_gap_m)
            if ct is not None:
                contacts.append(ct)

    # ------------------------------------------------------------------ electrical topology
    groups_idx: list[np.ndarray] = []
    cell_index = {c.id: i for i, c in enumerate(cells)}
    membership: dict[str, str] = {}
    topo = design.electrical
    if not topo.groups and cells:
        err("E_NO_GROUPS", "Electrical topology has no parallel groups.")
    for g in topo.groups:
        if not g.cell_ids:
            err("E_GROUP_EMPTY", f"Parallel group {g.name} is empty.")
            continue
        idx = []
        chems = set()
        dirs = []
        for cid in g.cell_ids:
            if cid not in cell_index:
                err("E_UNKNOWN_CELL_IN_GROUP", f"Group {g.name} references missing cell {cid}.", [cid])
                continue
            if cid in membership:
                err("E_DUPLICATE_MEMBERSHIP", f"Cell {cid} is in both {membership[cid]} and {g.name}.", [cid])
                continue
            membership[cid] = g.name
            idx.append(cell_index[cid])
            cd = defs.get(cells[cell_index[cid]].cell_def_id)
            if cd:
                chems.add(cd.chemistry)
            if cid in prims:
                dirs.append((cid, tuple(np.round(prims[cid].plus_dir).astype(int).tolist())))
        if len(chems) > 1:
            err("E_MIXED_CHEMISTRY", f"Group {g.name} mixes chemistries {sorted(chems)}; not supported.", g.cell_ids)
        if dirs:
            cnt = Counter(d for _, d in dirs)
            major = cnt.most_common(1)[0][0]
            bad = [cid for cid, d in dirs if d != major]
            if bad:
                err("E_REVERSED_POLARITY", f"Group {g.name}: {len(bad)} cell(s) have reversed polarity relative to "
                    "the group (parallel busbar would short + to −).", bad)
        groups_idx.append(np.array(idx, dtype=int))
    unassigned = [c.id for c in cells if c.id not in membership]
    if unassigned:
        err("E_UNASSIGNED_CELL", f"{len(unassigned)} cell(s) are not assigned to any electrical group (disconnected).",
            unassigned)
    nps = [len(g) for g in groups_idx]
    if nps and len(set(nps)) > 1:
        warn("W_UNEQUAL_PARALLEL", f"Parallel groups have unequal cell counts {nps}; the series current is shared "
             "unequally per cell (solved, but unbalanced).")
    used_defs = {c.cell_def_id for c in cells if c.cell_def_id in defs}
    if len(used_defs) > 1:
        warn("W_MIXED_CELL_DEFS", "Design uses more than one cell definition; each group must be chemistry-consistent.")
    for cdid in used_defs:
        cd = defs[cdid]
        if cd.electrical.entropic_dUdT is None:
            limitations.append(f"Reversible (entropic) heat omitted for '{cd.name}': no dU/dT data.")
        if cd.data_status == "illustrative_demo":
            info("I_ILLUSTRATIVE_CELL", f"'{cd.name}' uses illustrative demo data, not a real product.")
        if cd.data_status == "custom_unvalidated":
            warn("W_CUSTOM_CELL", f"'{cd.name}' is a custom, unvalidated derivative.")

    # interconnect resistances (derived from busbar geometry and group positions)
    ic = topo.interconnect
    bus_mat = material(ic.busbar_material_id, "Busbar")
    rho_e = bus_mat.electrical_resistivity_ohm_m if bus_mat and bus_mat.electrical_resistivity_ohm_m else None
    if bus_mat and rho_e is None:
        err("E_BUSBAR_MATERIAL", f"Busbar material '{bus_mat.name}' has no electrical resistivity.")
    centroids = []
    for g in groups_idx:
        pts = [cells[i].position for i in g]
        centroids.append(np.mean(np.array(pts), axis=0) if pts else np.zeros(3))
    link_lengths = [float(np.linalg.norm(centroids[k + 1] - centroids[k])) for k in range(len(centroids) - 1)]
    A_bus = ic.busbar_width_m * ic.busbar_thickness_m
    R_links = np.array([(rho_e or 0.0) * max(L, 0.005) / A_bus for L in link_lengths])
    intra_len = 0.0
    for g in groups_idx:
        pts = np.array([cells[i].position for i in g])
        if len(pts) > 1:
            d = np.linalg.norm(pts[:, None, :] - pts[None, :, :], axis=-1)
            np.fill_diagonal(d, np.inf)
            intra_len += float(np.sum(np.min(d, axis=1)))
    limitations.append("Inter-group busbar resistance = rho*L/A with L = distance between group centroids; intra-group "
                       "busbar resistance is neglected (per-cell tab resistance is included in each branch).")
    limitations.append("Busbar Joule heat is distributed equally to the cells of the two connected groups.")

    # ------------------------------------------------------------------ cell variation
    ncell = len(cells)
    cap = np.array([defs[c.cell_def_id].nominal_capacity_Ah if c.cell_def_id in defs else 1.0 for c in cells])
    r0s = np.ones(ncell)
    if design.variation.enabled and ncell:
        rng = np.random.default_rng(design.variation.seed)
        cap = cap * np.clip(1 + design.variation.capacity_sigma_frac * rng.standard_normal(ncell), 0.5, 1.5)
        r0s = np.clip(1 + design.variation.r0_sigma_frac * rng.standard_normal(ncell), 0.3, 3.0)
        info("I_VARIATION", f"Cell variation enabled (seed {design.variation.seed}): capacity σ="
             f"{design.variation.capacity_sigma_frac:.1%}, R0 σ={design.variation.r0_sigma_frac:.1%}.")
    else:
        not_modelled.append("cell-to-cell manufacturing variation (disabled: all cells of a definition identical)")

    # ------------------------------------------------------------------ thermal network
    nodes: list[ThermalNode] = []
    links: list[tuple[int, int, float]] = []
    amb_links: list[tuple[int, float]] = []
    rad_links: list[tuple[int, float]] = []
    solar: list[float] = []
    cell_node = np.zeros(ncell, dtype=int)
    cell_surf = np.zeros(ncell, dtype=int)
    node_of: dict[str, int] = {}  # component id -> surface/exchange node

    def add_node(n: ThermalNode, q_solar: float = 0.0) -> int:
        nodes.append(n)
        solar.append(q_solar)
        return len(nodes) - 1

    two = th.cell_node_model == "two_node"
    for i, c in enumerate(cells):
        cd = defs.get(c.cell_def_id)
        if cd is None:
            continue
        Ctot = cd.mass_kg * cd.thermal.specific_heat_J_kgK
        if two:
            f = cd.thermal.core_mass_fraction
            ci = add_node(ThermalNode(f"{c.id}:core", "cell_core", f"{c.id} core (volume-avg)", Ctot * f, c.id))
            si = add_node(ThermalNode(f"{c.id}:surf", "cell_surface", f"{c.id} surface", Ctot * (1 - f), c.id))
            g = cd.geometry
            if g.shape == "cylindrical":
                Gcs = 8 * math.pi * cd.thermal.k_radial_W_mK * g.height
            else:
                thick = g.depth if g.shape == "prismatic" else g.thickness
                Gcs = 12 * cd.thermal.k_radial_W_mK * g.width * g.height / thick
            links.append((ci, si, Gcs))
            cell_node[i], cell_surf[i] = ci, si
        else:
            ni = add_node(ThermalNode(f"{c.id}", "cell", f"{c.id}", Ctot, c.id))
            cell_node[i] = cell_surf[i] = ni
        node_of[c.id] = int(cell_surf[i])
    if two:
        limitations.append("Two-node cells: core = volume-averaged jelly-roll temperature from a lumped radial "
                           "conductance (8πkH cylinder / 12kA/t slab); it is not a resolved hotspot.")
    else:
        limitations.append("One-node cells: each cell has a single lumped temperature (not an internal hotspot).")

    plate_nodes = {}
    loops: list[LiquidLoopModel] = []
    for pl in plates:
        m = mats.get(pl.material_id)
        if m is None:
            continue
        V = float(np.prod(pl.size))
        C = m.density_kg_m3 * m.specific_heat_J_kgK * V
        fixed = None
        if pl.mode == "liquid" and pl.liquid:
            C += pl.liquid.coolant_density_kg_m3 * pl.liquid.coolant_volume_m3 * pl.liquid.coolant_cp_J_kgK
        if pl.mode == "fixed_temperature":
            fixed = pl.fixed_temperature_K
            info("I_FIXED_T", f"{pl.name}: fixed-temperature boundary (idealisation, infinite capacity).", [pl.id])
        ni = add_node(ThermalNode(pl.id, "plate", pl.name, C, pl.id, fixed))
        plate_nodes[pl.id] = ni
        node_of[pl.id] = ni
        if pl.mode == "liquid" and pl.liquid:
            loops.append(LiquidLoopModel(pl.id, ni, pl.liquid.mass_flow_kg_s, pl.liquid.coolant_cp_J_kgK,
                                         pl.liquid.ua_W_K, pl.liquid.inlet_temperature_K))
            if pl.liquid.mass_flow_kg_s == 0:
                info("I_STAGNANT", f"{pl.name}: coolant flow is zero (stagnant: no advective heat removal).", [pl.id])
    if loops:
        limitations.append("Liquid cooling: plate-to-coolant exchange Q = ε·ṁ·cp·(T_plate − T_in), "
                           "ε = 1 − exp(−UA/(ṁ·cp)); outlet T_out = T_in + Q/(ṁ·cp).")

    air_node = None
    wall_nodes = []
    h_int = th.internal_h_W_m2K
    h_ext = scenario.external_h_W_m2K
    if enc is not None and wall_info and enc_mat is not None:
        t = enc.wall_thickness
        # interior free air volume
        perim = sum(w.get("L", 0.0) for w in wall_info if w["face"] == "side")
        A_in = max(abs(polygon_area([list(map(float, p)) for p in enc.footprint])) - perim * t, 1e-6)
        H_in = enc.height - t * (2 if enc.has_lid else 1)
        V_free = A_in * H_in - sum(p.volume() for p in all_prims)
        if V_free <= 1e-6:
            warn("W_NO_FREE_AIR", "Enclosure has almost no free air volume.", [enc.id])
            V_free = 1e-6
        air = mats["air"]
        air_node = add_node(ThermalNode(f"{enc.id}:air", "air", "Interior air (well mixed)",
                                        air.density_kg_m3 * air.specific_heat_J_kgK * V_free, enc.id))
        limitations.append("Interior air is one well-mixed node (no stratification).")
        rad_eps = scenario.radiation.emissivity
        for w in wall_info:
            A = w["area"]
            C = enc_mat.density_kg_m3 * enc_mat.specific_heat_J_kgK * A * t
            q_sol = 0.0
            if w["face"] == "lid":
                q_sol = scenario.solar.absorptivity * scenario.solar.irradiance_W_m2 * A
            ni = add_node(ThermalNode(w["id"], "wall", w["label"], C, enc.id), q_sol)
            w["node"] = ni
            wall_nodes.append(ni)
            node_of[w["id"]] = ni
            links.append((ni, air_node, h_int * A))
            exposed = 1.0
            if w["face"] == "floor" and enc.mounting == "on_surface":
                exposed = 0.0
            if exposed > 0:
                amb_links.append((ni, h_ext * A * exposed))
                if scenario.radiation.enabled:
                    rad_links.append((ni, rad_eps * SIGMA * A * exposed))
        if enc.mounting == "on_surface":
            limitations.append("Enclosure floor is mounted on a surface and treated as adiabatic to the outside "
                               "(no external convection or radiation on the floor).")
        if scenario.radiation.enabled:
            limitations.append("Radiation: exposed enclosure exterior to surroundings at ambient temperature "
                               "(view factor 1, absolute temperatures).")
        # wall-to-wall in-plane conduction (approximate)
        sides = [w for w in wall_info if w["face"] == "side"]
        kwall = enc_mat.conductivity_W_mK
        for k in range(len(sides)):
            s1, s2 = sides[k], sides[(k + 1) % len(sides)]
            if s1 is s2:
                continue
            links.append((s1["node"], s2["node"], kwall * t * enc.height / max((s1["L"] + s2["L"]) / 2, 1e-3)))
        for w in wall_info:
            if w["face"] in ("floor", "lid"):
                char = math.sqrt(max(w["area"], 1e-6)) / 2
                for s in sides:
                    links.append((w["node"], s["node"], kwall * t * s["L"] / (enc.height / 2 + char)))
        limitations.append("Enclosure panels: one node per panel with approximate in-plane conduction between "
                           "adjacent panels.")

    if scenario.radiation.enabled and enc is None:
        warn("W_RADIATION_NO_ENCLOSURE", "Radiation is only modelled on enclosure exterior surfaces; with no "
             "enclosure it has no modelled effect.")
    if scenario.solar.irradiance_W_m2 > 0 and enc is not None and not enc.has_lid:
        limitations.append("Open-top enclosure: solar input is applied to exposed cell top faces.")

    # contact conductances
    interfaces = []
    blocked = Counter()
    plate_by_id = {p.id: p for p in plates}
    plate_contact_count = Counter()
    for ct in contacts:
        a_is_cell, b_is_cell = ct.a in cell_ids_set, ct.b in cell_ids_set
        # choose medium
        kind_note = "interstitial"
        plate = plate_by_id.get(ct.b) or plate_by_id.get(ct.a)
        if plate is not None and (a_is_cell or b_is_cell):
            if ct.gap <= plate.tim.thickness_m + TIM_GAP_TOLERANCE:
                tm = plate.tim
                if ct.kind in ("face", "end_face"):
                    G = ct.area / (tm.thickness_m / tm.conductivity_W_mK + tm.contact_resistance_m2K_W
                                   + (th.contact_resistance_m2K_W if tm.thickness_m == 0 and tm.contact_resistance_m2K_W == 0 else 0))
                else:
                    G = conductance(ct.__class__(**{**ct.__dict__, "gap": max(ct.gap, tm.thickness_m)}),
                                    tm.conductivity_W_mK, th.min_effective_gap_m, tm.contact_resistance_m2K_W)
                kind_note = "TIM"
                plate_contact_count[plate.id] += 1
            else:
                G = conductance(ct, k_med, th.min_effective_gap_m, th.contact_resistance_m2K_W)
                warn("W_PLATE_AIR_GAP", f"{ct.a if a_is_cell else ct.b} is {ct.gap*1e3:.2f} mm from {plate.name}; "
                     "beyond the TIM thickness, so conduction is through the interstitial medium only.",
                     [ct.a, ct.b])
        else:
            G = conductance(ct, k_med, th.min_effective_gap_m, th.contact_resistance_m2K_W)
        if not math.isfinite(G) or G <= 0:
            continue
        na, nb = node_of.get(ct.a), node_of.get(ct.b)
        if na is None or nb is None:
            continue
        links.append((na, nb, G))
        decay_a = math.exp(-ct.gap / th.shading_length_m)
        blocked[ct.a] += ct.shading_a * decay_a
        blocked[ct.b] += ct.shading_b * decay_a
        interfaces.append({"a": ct.a, "b": ct.b, "kind": ct.kind, "medium": kind_note,
                           "gap_m": round(ct.gap, 7), "area_m2": round(ct.area, 8), "G_W_K": G})
    for pl in plates:
        if plate_contact_count[pl.id] == 0:
            warn("W_PLATE_NO_CONTACT", f"{pl.name} has no TIM contact with any cell (check placement/height).", [pl.id])
    for ei in design.explicit_interfaces:
        na, nb = node_of.get(ei.a), node_of.get(ei.b)
        if na is None or nb is None:
            err("E_INTERFACE_TARGET", f"Explicit interface {ei.id} references unknown component.", [ei.a, ei.b])
            continue
        links.append((na, nb, ei.conductance_W_K))
        interfaces.append({"a": ei.a, "b": ei.b, "kind": "explicit", "medium": "user", "gap_m": 0, "area_m2": 0,
                           "G_W_K": ei.conductance_W_K})
    limitations.append(f"Exposed-area rule (uncalibrated heuristic): each neighbour blocks its geometric fraction × "
                       f"exp(−gap/{th.shading_length_m*1e3:.1f} mm) of a surface from convection.")
    limitations.append(f"Gap conduction through '{medium.name if medium else '?'}' (k={k_med:g} W/m·K) for gaps ≤ "
                       f"{th.max_conduction_gap_m*1e3:.1f} mm using conduction shape factors; larger gaps exchange heat "
                       "only by convection.")

    # convection of exposed areas, fans
    fan_streams: list[FanStream] = []
    swept: dict[str, str] = {}
    for fan in fans:
        lo = np.array(fan.region_min) if fan.region_min else None
        hi = np.array(fan.region_max) if fan.region_max else None
        members = []
        for c in cells:
            if c.id in swept or c.id not in prims:
                continue
            p = np.array(c.position)
            if lo is None or (np.all(p >= lo) and np.all(p <= hi)):
                members.append(c)
                swept[c.id] = fan.id
        if not members:
            warn("W_FAN_NO_CELLS", f"{fan.name} region contains no cells; it has no modelled effect.", [fan.id])
    exposed_area = {}
    for i, c in enumerate(cells):
        if c.id not in prims:
            continue
        A = prims[c.id].surface_area()
        exposed_area[c.id] = A * max(0.05, 1.0 - min(blocked[c.id], 0.95))
    for pl in plates:
        p = prims[pl.id]
        exposed_area[pl.id] = p.surface_area() * max(0.05, 1.0 - min(blocked[pl.id], 0.95))
        if pl.mode == "fixed_temperature":
            continue
        ni = node_of[pl.id]
        if air_node is not None:
            links.append((ni, air_node, h_int * exposed_area[pl.id]))
        else:
            amb_links.append((ni, h_ext * exposed_area[pl.id]))

    for fan in fans:
        members = [c for c in cells if swept.get(c.id) == fan.id]
        if not members:
            continue
        ax = 0 if fan.direction in ("+x", "-x") else 1
        sign = 1 if fan.direction.startswith("+") else -1
        coords = sorted({round(sign * c.position[ax], 4) for c in members})
        # merge coordinates closer than half the smallest cell dimension into one band
        min_dim = min(float(np.min(2 * prims[c.id].half[[0, 1]])) for c in members)
        band_keys = []
        for x in coords:
            if band_keys and x - band_keys[-1][-1] < 0.5 * min_dim:
                band_keys[-1].append(x)
            else:
                band_keys.append([x])
        bands = []
        off_links = []
        for keys in band_keys:
            ids = [c for c in members if band_keys and min(keys) - 1e-9 <= round(sign * c.position[ax], 4) <= max(keys) + 1e-9]
            nidx = np.array([node_of[c.id] for c in ids], dtype=int)
            hA = np.array([fan.h_forced_W_m2K * exposed_area[c.id] for c in ids])
            bands.append((nidx, hA))
            for c in ids:
                if air_node is not None:
                    off_links.append((node_of[c.id], air_node, h_int * exposed_area[c.id]))
                else:
                    off_links.append((node_of[c.id], -1, h_ext * exposed_area[c.id]))  # -1 => ambient
        air = mats["air"]
        fan_streams.append(FanStream(fan.id, air.density_kg_m3 * fan.volumetric_flow_m3_s, air.specific_heat_J_kgK,
                                     bands, off_links))
    if fan_streams:
        limitations.append("Forced air: prescribed h and volumetric flow; air enters at ambient temperature and warms "
                           "band-by-band along the flow direction (upwind energy balance). Arrows are schematic, not "
                           "a solved velocity field. Swept air does not mix with the interior air node.")

    for i, c in enumerate(cells):
        if c.id not in prims or c.id in swept:
            continue
        ni = node_of[c.id]
        A = exposed_area[c.id]
        if air_node is not None:
            links.append((ni, air_node, h_int * A))
        else:
            amb_links.append((ni, h_ext * A))
    # solar without lid: on exposed top faces of cells
    if scenario.solar.irradiance_W_m2 > 0 and (enc is None or not enc.has_lid):
        for i, c in enumerate(cells):
            if c.id not in prims:
                continue
            p = prims[c.id]
            top = (2 * p.half[0]) * (2 * p.half[1]) if not (p.kind == "cyl" and p.axis == 2) else math.pi * p.radius**2
            solar[node_of[c.id]] += scenario.solar.absorptivity * scenario.solar.irradiance_W_m2 * top
        limitations.append("Solar input applied only to upward-facing exposed top faces (no lid).")
    if enc is None:
        limitations.append(f"No enclosure: exposed cell and plate surfaces exchange heat with ambient at "
                           f"h = {h_ext:g} W/m²K.")

    # sensors
    sens_models = []
    for s in sensors:
        tgt = comp_by_id.get(s.attached_to)
        if tgt is None:
            err("E_SENSOR_TARGET", f"Sensor {s.id} is attached to unknown component {s.attached_to}.", [s.id])
            continue
        if isinstance(tgt, CellInstance) and tgt.id in cell_index:
            i = cell_index[tgt.id]
            nidx = int(cell_node[i] if s.node == "core" else cell_surf[i])
            if s.node == "core" and not two:
                info("I_SENSOR_NODE", f"Sensor {s.id}: one-node cells — core and surface are the same node.", [s.id])
        elif tgt.id in node_of:
            nidx = node_of[tgt.id]
        else:
            err("E_SENSOR_TARGET", f"Sensor {s.id} must be attached to a cell or cooling plate.", [s.id])
            continue
        sens_models.append(SensorModel(s.id, nidx, s.attached_to, s.delay_s, s.noise_sigma_K, s.used_by_bms))
    if design.bms.enabled and design.bms.temperature_source == "probes":
        if not any(s.used_by_bms for s in sens_models):
            warn("W_BMS_NO_PROBES", "BMS temperature source is 'probes' but no sensor is used by the BMS: "
                 "temperature protection is inactive.")
        else:
            info("I_BMS_PROBES", f"BMS acts on {sum(s.used_by_bms for s in sens_models)} probe(s) only, not on every "
                 "modelled cell temperature.")

    # scenario validation
    fan_ids = {f.id for f in fans}
    loop_ids = {pl.id for pl in plates if pl.mode == "liquid"}
    for ev in scenario.events:
        if ev.kind.startswith("fan"):
            if not fans:
                err("E_EVENT_TARGET", f"Event {ev.id} ({ev.kind}) but the design has no fan boundary.")
            elif ev.target_id and ev.target_id not in fan_ids:
                err("E_EVENT_TARGET", f"Event {ev.id} targets unknown fan {ev.target_id}.")
        if ev.kind.startswith("coolant"):
            if not loop_ids:
                err("E_EVENT_TARGET", f"Event {ev.id} ({ev.kind}) but the design has no liquid-cooled plate.")
            elif ev.target_id and ev.target_id not in loop_ids:
                err("E_EVENT_TARGET", f"Event {ev.id} targets unknown liquid loop {ev.target_id}.")
    if cells and used_defs:
        _validate_protocol(scenario, defs, cells, groups_idx, warn, err)

    # ------------------------------------------------------------------ summary: mass & cost
    mass = Counter()
    cost = Counter()
    missing_cost = []
    for c in cells:
        cd = defs.get(c.cell_def_id)
        if cd:
            mass["cells"] += cd.mass_kg
            if cd.cost.unit_cost is not None:
                cost["cells"] += cd.cost.unit_cost
            else:
                missing_cost.append(f"cell cost ({cd.name})")
    if enc is not None and enc_mat is not None and wall_info:
        m = sum(w["area"] for w in wall_info) * enc.wall_thickness * enc_mat.density_kg_m3
        mass["enclosure"] += m
        cost["enclosure"] += m * (enc_mat.cost_per_kg or 0)
    for pl in plates:
        m_ = mats.get(pl.material_id)
        if m_:
            m = float(np.prod(pl.size)) * m_.density_kg_m3
            mass["cooling"] += m
            cost["cooling"] += m * (m_.cost_per_kg or 0)
            if pl.mode == "liquid" and pl.liquid:
                mass["cooling"] += pl.liquid.coolant_density_kg_m3 * pl.liquid.coolant_volume_m3
            if pl.tim.material_id and pl.tim.material_id in mats:
                tm = mats[pl.tim.material_id]
                mt = pl.size[0] * pl.size[1] * pl.tim.thickness_m * tm.density_kg_m3
                mass["cooling"] += mt
                cost["cooling"] += mt * (tm.cost_per_kg or 0)
    if bus_mat:
        m = (sum(link_lengths) + intra_len) * A_bus * bus_mat.density_kg_m3
        mass["interconnects"] += m
        cost["interconnects"] += m * (bus_mat.cost_per_kg or 0)
    for h in holders:
        m_ = mats.get(h.material_id)
        if m_:
            m = float(np.prod(h.size)) * h.solid_fraction * m_.density_kg_m3
            mass["holders"] += m
            cost["holders"] += m * (m_.cost_per_kg or 0)
    if design.bms.enabled:
        mass["bms_sensors"] += design.bms_mass_kg
        cost["bms_sensors"] += design.bms_cost
    mass["bms_sensors"] += len(sensors) * design.sensor_mass_kg
    if fans:
        not_modelled.append("fan hardware mass/cost and auxiliary fan electrical power (no fan power data)")
    if loops:
        not_modelled.append("pump electrical power and coolant loop hardware outside the plate")
    if missing_cost:
        limitations.append("BOM cost incomplete: missing " + ", ".join(sorted(set(missing_cost))))

    # electrical nominal summary
    nom_V = nom_Ah = nom_E = R_pack = None
    if groups_idx and all(len(g) for g in groups_idx) and not any(c.cell_def_id not in defs for c in cells):
        nom_V = 0.0
        caps = []
        R_pack = 0.0
        for g in groups_idx:
            gd = [defs[cells[i].cell_def_id] for i in g]
            nom_V += float(np.mean([d.nominal_voltage_V for d in gd]))
            caps.append(float(sum(cap[i] for i in g)))
            R_pack += 1.0 / sum(1.0 / (_nominal_r0(defs[cells[i].cell_def_id]) * r0s[i] + ic.cell_tab_resistance_ohm)
                                for i in g)
        R_pack += float(np.sum(R_links)) + ic.lead_resistance_ohm
        nom_Ah = min(caps)
        nom_E = nom_V * nom_Ah

    bbox = None
    allp = all_prims + wall_prims
    if allp:
        lo = np.min([p.lo for p in allp], axis=0)
        hi = np.max([p.hi for p in allp], axis=0)
        bbox = (hi - lo).round(6).tolist()

    n_bound = len(amb_links) + len(rad_links) + len(loops) + len(fan_streams) + sum(1 for n in nodes if n.fixed_T)
    currency = "USD"
    model.summary = PreflightSummary(
        n_cells=ncell, n_series=len(groups_idx), n_parallel=nps, nominal_voltage_V=nom_V, nominal_capacity_Ah=nom_Ah,
        nominal_energy_Wh=nom_E, pack_resistance_ohm=R_pack, n_thermal_nodes=len(nodes), n_interfaces=len(interfaces),
        n_boundaries=n_bound, total_mass_kg=float(sum(mass.values())) if mass else None,
        mass_breakdown_kg={k: round(v, 5) for k, v in mass.items()},
        bom_cost=float(sum(cost.values())) if cost else None,
        bom_breakdown={k: round(v, 3) for k, v in cost.items()}, currency=currency, bounding_box_m=bbox,
        min_cell_gap_m=min_gap, min_wall_clearance_m=model_min_clear, limitations=limitations,
        not_modelled=not_modelled)
    model.interfaces = interfaces

    # ------------------------------------------------------------------ fill solver arrays
    model.cell_ids = [c.id for c in cells]
    model.cell_def_of = [c.cell_def_id for c in cells]
    model.defs = defs
    model.capacity_Ah = cap
    model.r0_scale = r0s
    model.groups = groups_idx
    model.group_ids = [g.id for g in topo.groups if g.cell_ids]
    model.R_tab = np.full(ncell, ic.cell_tab_resistance_ohm)
    model.R_links = R_links
    model.R_lead = ic.lead_resistance_ohm
    model.nodes = nodes
    model.cell_node = cell_node
    model.cell_surface_node = cell_surf
    model.links = links
    model.amb_links = amb_links
    model.rad_links = rad_links
    model.solar_W = np.array(solar, dtype=float)
    model.fans = fan_streams
    model.loops = loops
    model.sensors = sens_models
    model.air_node = air_node
    model.wall_nodes = wall_nodes
    model.plate_nodes = plate_nodes
    return model


def _contained(p: Prim, poly, t: float, z_lo: float, z_hi: float) -> tuple[bool, float]:
    """Whether the primitive lies inside the enclosure interior; returns (inside, min clearance m)."""
    from .geometry import point_seg_dist, rect_seg_dist

    n = len(poly)
    if p.kind == "cyl" and p.axis == 2:
        cx, cy = p.center[0], p.center[1]
        if not point_in_polygon(cx, cy, poly):
            return False, -1.0
        d = min(point_seg_dist(cx, cy, *poly[i], *poly[(i + 1) % n])[0] for i in range(n))
        clear = d - t - p.radius
    else:
        lo, hi = p.lo[:2], p.hi[:2]
        corners = [(lo[0], lo[1]), (hi[0], lo[1]), (hi[0], hi[1]), (lo[0], hi[1])]
        if not all(point_in_polygon(x, y, poly) for x, y in corners):
            return False, -1.0
        d = min(rect_seg_dist(lo, hi, poly[i], poly[(i + 1) % n]) for i in range(n))
        clear = d - t
    zc = min(p.lo[2] - z_lo, z_hi - p.hi[2])
    inside = clear >= -TOL and zc >= -TOL
    return inside, min(clear, zc)


def _expand_leaf_steps(protocol):
    for s in protocol:
        if isinstance(s, RepeatStep):
            for _ in range(min(s.count, 2)):
                yield from s.steps
        else:
            yield s


def _validate_protocol(scn: Scenario, defs, cells, groups_idx, warn, err):
    used = {c.cell_def_id for c in cells if c.cell_def_id in defs}
    vmax = min(defs[d].v_max_V for d in used)
    vmin = max(defs[d].v_min_V for d in used)
    cap_pack = None
    if groups_idx:
        cap_pack = min(sum(defs[cells[i].cell_def_id].nominal_capacity_Ah for i in g) for g in groups_idx if len(g))
    np_min = min((len(g) for g in groups_idx if len(g)), default=1)
    lim_d = [defs[d].limits.max_continuous_discharge_A for d in used]
    lim_c = [defs[d].limits.max_continuous_charge_A for d in used]
    for s in _expand_leaf_steps(scn.protocol):
        if isinstance(s, (CCCVStep,)) and s.cv_voltage_cell_V > vmax + 1e-9:
            err("E_PROTOCOL_CV", f"Step {s.id}: CV voltage {s.cv_voltage_cell_V} V exceeds cell maximum {vmax} V.")
        if isinstance(s, CVStep) and s.voltage_cell_V > vmax + 1e-9:
            err("E_PROTOCOL_CV", f"Step {s.id}: CV voltage {s.voltage_cell_V} V exceeds cell maximum {vmax} V.")
        u = getattr(s, "until", None)
        if u is not None:
            if u.v_cell_min_V is not None and u.v_cell_min_V < vmin - 1e-9:
                warn("W_PROTOCOL_VMIN", f"Step {s.id}: termination {u.v_cell_min_V} V is below the cell minimum "
                     f"{vmin} V; the protection limit will act first.")
            if u.v_cell_max_V is not None and u.v_cell_max_V > vmax + 1e-9:
                warn("W_PROTOCOL_VMAX", f"Step {s.id}: termination {u.v_cell_max_V} V exceeds cell maximum {vmax} V.")
        if isinstance(s, (CCStep, CCCVStep)) and cap_pack:
            I = s.value * (cap_pack if s.unit == "C" else 1.0)
            direction = "charge" if isinstance(s, CCCVStep) else s.direction
            lims = lim_c if direction == "charge" else lim_d
            if all(x is not None for x in lims) and lims:
                Imax = min(lims) * np_min
                if I > Imax * 1.0001:
                    warn("W_CURRENT_LIMIT", f"Step {s.id}: requested {I:.2f} A exceeds the cell continuous "
                         f"{direction} limit ({Imax:.2f} A for the pack); the BMS will limit actual current.")
        if isinstance(s, PulseStep) and s.high_value <= 0:
            warn("W_PULSE_ZERO", f"Step {s.id}: pulse high value is zero.")
        if isinstance(s, CPStep) and s.direction == "discharge" and s.until.v_cell_min_V is None:
            pass
