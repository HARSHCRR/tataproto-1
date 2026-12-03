"""Canonical VoltTwin domain schemas.

Conventions (defined once, used everywhere):
  * SI units internally: m, kg, s, A, V, W, J, K, Ohm, F.
  * Coordinate frame: right-handed, +Z is vertical (up). X/Y span the floor plane.
  * Current sign: positive current = DISCHARGE (current leaving the positive terminal).
  * Component positions are the centre of the component's bounding box in the pack frame.
  * Rotations are intrinsic XYZ Euler angles in radians.

These Pydantic models are the single source of truth: the frontend types are generated
from the OpenAPI schema produced by these models (see apps/web/scripts/gen-types.mjs).
"""

from __future__ import annotations

import math
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SCHEMA_VERSION = "1.0.0"

DataStatus = Literal[
    "verified_source",  # transcribed from a cited source that was checked
    "reference_unverified",  # from a public reference, not checked against a controlled revision
    "model_derived",  # computed from another model with a disclosed method
    "user_input",
    "engineering_assumption",
    "illustrative_demo",  # synthetic/demo values, not a real product
    "custom_unvalidated",  # derivative edited by the user
    "missing",
]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _finite(v: float | None, name: str = "value") -> float | None:
    if v is None:
        return v
    if not math.isfinite(v):
        raise ValueError(f"{name} must be finite")
    return v


# ---------------------------------------------------------------------------
# Provenance
# ---------------------------------------------------------------------------


class Provenance(Strict):
    status: DataStatus
    source: str | None = None  # citation, URL, document revision, or script path
    note: str | None = None


class SourceRef(Strict):
    title: str
    url: str | None = None
    revision: str | None = None
    accessed: str | None = None


# ---------------------------------------------------------------------------
# Lookup tables
# ---------------------------------------------------------------------------


class Table1D(Strict):
    """y = f(x) with linear interpolation; x strictly increasing. Outside range: clamped + flagged."""

    x: list[float]
    y: list[float]
    x_name: str = "soc"
    interpolation: Literal["linear"] = "linear"

    @model_validator(mode="after")
    def _check(self) -> "Table1D":
        if len(self.x) < 2 or len(self.x) != len(self.y):
            raise ValueError("Table1D needs >=2 points and len(x)==len(y)")
        for a, b in zip(self.x, self.x[1:]):
            if not b > a:
                raise ValueError("Table1D x must be strictly increasing")
        for v in [*self.x, *self.y]:
            _finite(v)
        return self


class Table2D(Strict):
    """z = f(soc, T) bilinear. values[i][j] corresponds to soc[i], temperature_K[j]."""

    soc: list[float]
    temperature_K: list[float]
    values: list[list[float]]
    interpolation: Literal["bilinear"] = "bilinear"

    @model_validator(mode="after")
    def _check(self) -> "Table2D":
        if len(self.soc) < 2 or len(self.temperature_K) < 1:
            raise ValueError("Table2D needs >=2 SOC points and >=1 temperature point")
        for arr in (self.soc, self.temperature_K):
            for a, b in zip(arr, arr[1:]):
                if not b > a:
                    raise ValueError("Table2D axes must be strictly increasing")
        if len(self.values) != len(self.soc) or any(len(r) != len(self.temperature_K) for r in self.values):
            raise ValueError("Table2D values shape must be len(soc) x len(temperature_K)")
        for r in self.values:
            for v in r:
                _finite(v)
        return self


# ---------------------------------------------------------------------------
# Cell definitions
# ---------------------------------------------------------------------------


class TerminalCyl(Strict):
    diameter: float = Field(gt=0)
    height: float = Field(ge=0)


class CylindricalGeometry(Strict):
    shape: Literal["cylindrical"] = "cylindrical"
    diameter: float = Field(gt=0, le=0.2)
    height: float = Field(gt=0, le=0.5)
    terminal: TerminalCyl


class TerminalBox(Strict):
    width: float = Field(gt=0)
    depth: float = Field(gt=0)
    height: float = Field(ge=0)
    offset: float = 0.0  # offset of each terminal from centre along width (m); +/- for pos/neg


class PrismaticGeometry(Strict):
    shape: Literal["prismatic"] = "prismatic"
    width: float = Field(gt=0, le=1.0)  # along local X
    depth: float = Field(gt=0, le=0.5)  # along local Y (thickness direction)
    height: float = Field(gt=0, le=0.5)  # along local Z
    terminal: TerminalBox


class PouchGeometry(Strict):
    shape: Literal["pouch"] = "pouch"
    width: float = Field(gt=0, le=1.0)  # local X
    thickness: float = Field(gt=0, le=0.05)  # local Y
    height: float = Field(gt=0, le=1.0)  # local Z (body, excluding tabs)
    tab: TerminalBox  # tabs protrude from top face (+Z)


CellGeometry = Annotated[
    Union[CylindricalGeometry, PrismaticGeometry, PouchGeometry], Field(discriminator="shape")
]


class CellLimits(Strict):
    max_continuous_discharge_A: float | None = Field(default=None, gt=0)
    max_continuous_charge_A: float | None = Field(default=None, gt=0)
    charge_T_min_K: float | None = None
    charge_T_max_K: float | None = None
    discharge_T_min_K: float | None = None
    discharge_T_max_K: float | None = None
    recommended_note: str | None = None


class CellElectrical(Strict):
    model: Literal["rint", "thevenin1rc"]
    ocv: Table1D | Table2D  # OCV(SOC) or OCV(SOC, T)  [V]
    r0: Table2D  # ohmic resistance [Ohm]
    r1: Table2D | None = None  # RC resistance [Ohm]
    c1: Table2D | None = None  # RC capacitance [F]
    entropic_dUdT: Table1D | None = None  # [V/K]; None -> reversible heat omitted (recorded)

    @model_validator(mode="after")
    def _check(self) -> "CellElectrical":
        if self.model == "thevenin1rc" and (self.r1 is None or self.c1 is None):
            raise ValueError("thevenin1rc requires r1 and c1 tables")
        for t in (self.r0, self.r1, self.c1):
            if t is not None and any(v <= 0 for r in t.values for v in r):
                raise ValueError("resistances/capacitances must be > 0")
        return self


class CellThermal(Strict):
    specific_heat_J_kgK: float = Field(gt=0)
    k_radial_W_mK: float = Field(gt=0)  # through-thickness/radial conductivity
    k_axial_W_mK: float = Field(gt=0)
    emissivity: float = Field(ge=0, le=1)
    core_mass_fraction: float = Field(default=0.9, gt=0, lt=1)  # used only by the two-node option


class CostInfo(Strict):
    unit_cost: float | None = Field(default=None, ge=0)
    currency: str = "USD"
    date: str | None = None
    label: str = "assumption"


class PyBaMMInfo(Strict):
    parameter_set: str | None = None
    compatible_models: list[Literal["SPM", "SPMe", "DFN"]] = []
    note: str | None = None


class CellDefinition(Strict):
    id: str
    name: str
    manufacturer: str | None = None
    model_number: str | None = None
    chemistry: Literal["NMC", "NCA", "LFP", "LMO", "LTO", "other"]
    form_factor: Literal["cylindrical", "prismatic", "pouch"]
    data_status: DataStatus
    sources: list[SourceRef] = []
    locked: bool = False  # sourced physical specification locked
    derived_from: str | None = None
    geometry: CellGeometry
    mass_kg: float = Field(gt=0, le=10)
    nominal_capacity_Ah: float = Field(gt=0, le=2000)
    nominal_voltage_V: float = Field(gt=0, le=10)
    v_min_V: float = Field(gt=0)
    v_max_V: float = Field(gt=0)
    limits: CellLimits
    electrical: CellElectrical
    thermal: CellThermal
    cost: CostInfo = CostInfo()
    pybamm: PyBaMMInfo = PyBaMMInfo()
    provenance: dict[str, Provenance] = {}  # parameter-path -> provenance
    missing_fields: list[str] = []
    description: str | None = None

    @model_validator(mode="after")
    def _check(self) -> "CellDefinition":
        if self.geometry.shape != self.form_factor:
            raise ValueError("geometry.shape must equal form_factor")
        if not self.v_max_V > self.v_min_V:
            raise ValueError("v_max_V must exceed v_min_V")
        return self


# ---------------------------------------------------------------------------
# Materials
# ---------------------------------------------------------------------------


class Material(Strict):
    id: str
    name: str
    category: Literal["metal", "polymer", "interface", "fluid", "gas", "foam"]
    density_kg_m3: float = Field(gt=0)
    specific_heat_J_kgK: float = Field(gt=0)
    conductivity_W_mK: float = Field(gt=0)
    electrical_resistivity_ohm_m: float | None = Field(default=None, gt=0)
    emissivity: float | None = Field(default=None, ge=0, le=1)
    cost_per_kg: float | None = Field(default=None, ge=0)
    currency: str = "USD"
    provenance: Provenance


# ---------------------------------------------------------------------------
# Components
# ---------------------------------------------------------------------------

Vec3 = Annotated[list[float], Field(min_length=3, max_length=3)]


class ComponentBase(Strict):
    id: str
    name: str
    position: Vec3 = [0.0, 0.0, 0.0]
    rotation: Vec3 = [0.0, 0.0, 0.0]
    parent_id: str | None = None  # physical group (module) id

    @field_validator("position", "rotation")
    @classmethod
    def _fin(cls, v: list[float]) -> list[float]:
        for x in v:
            _finite(x)
        return v


class CellInstance(ComponentBase):
    type: Literal["cell"] = "cell"
    cell_def_id: str
    # polarity: which way the positive terminal points along the cell's local +Z after rotation
    polarity: Literal["up", "down"] = "up"


class EnclosureComponent(ComponentBase):
    type: Literal["enclosure"] = "enclosure"
    shape: Literal["box", "l_shape", "polygon"]
    # footprint polygon in the XY plane, pack frame, counter-clockwise, outer wall boundary (m)
    footprint: list[Annotated[list[float], Field(min_length=2, max_length=2)]]
    base_z: float = 0.0  # z of the outer bottom face
    height: float = Field(gt=0, le=3)  # outer height
    wall_thickness: float = Field(gt=0, le=0.05)
    material_id: str
    has_lid: bool = True
    mounting: Literal["on_surface", "suspended"] = "on_surface"
    shape_params: dict[str, float] = {}


class LiquidLoop(Strict):
    inlet_temperature_K: float = Field(gt=200, lt=400)
    mass_flow_kg_s: float = Field(ge=0, le=5)
    coolant_cp_J_kgK: float = Field(gt=0)
    ua_W_K: float = Field(gt=0)  # plate-to-coolant conductance at design flow
    coolant_volume_m3: float = Field(ge=0)
    coolant_density_kg_m3: float = Field(gt=0)
    coolant_material_id: str | None = None


class TIM(Strict):
    material_id: str | None = None
    thickness_m: float = Field(ge=0, le=0.01)
    conductivity_W_mK: float = Field(gt=0)
    contact_resistance_m2K_W: float = Field(default=0.0, ge=0)


class CoolingPlateComponent(ComponentBase):
    type: Literal["cooling_plate"] = "cooling_plate"
    size: Vec3  # full extents (m) along X, Y, Z
    material_id: str
    tim: TIM
    mode: Literal["passive", "liquid", "fixed_temperature"] = "passive"
    liquid: LiquidLoop | None = None
    fixed_temperature_K: float | None = None

    @model_validator(mode="after")
    def _check(self) -> "CoolingPlateComponent":
        if any(s <= 0 for s in self.size):
            raise ValueError("cooling plate size must be positive")
        if self.mode == "liquid" and self.liquid is None:
            raise ValueError("liquid mode requires liquid loop parameters")
        if self.mode == "fixed_temperature" and self.fixed_temperature_K is None:
            raise ValueError("fixed_temperature mode requires fixed_temperature_K")
        return self


class FanComponent(ComponentBase):
    """Forced-air boundary: a prescribed h and air mass flow through a region along a direction.

    The arrow is a schematic of the prescribed boundary, not a solved velocity field.
    """

    type: Literal["fan"] = "fan"
    direction: Literal["+x", "-x", "+y", "-y"] = "+x"
    h_forced_W_m2K: float = Field(gt=0, le=500)
    volumetric_flow_m3_s: float = Field(gt=0, le=5)
    region_min: Vec3 | None = None  # optional AABB region of affected cells; None = all cells
    region_max: Vec3 | None = None


class HolderComponent(ComponentBase):
    """Cell holder/spacer. Modelled for mass and cost only (thermally insulating assumption)."""

    type: Literal["holder"] = "holder"
    size: Vec3
    material_id: str
    solid_fraction: float = Field(default=0.35, gt=0, le=1)  # holder plate with cell holes


class SensorComponent(ComponentBase):
    type: Literal["sensor"] = "sensor"
    attached_to: str  # component id (cell or cooling plate)
    node: Literal["surface", "core"] = "surface"
    delay_s: float = Field(default=0.0, ge=0, le=600)  # first-order lag time constant
    noise_sigma_K: float = Field(default=0.0, ge=0, le=10)
    used_by_bms: bool = True


Component = Annotated[
    Union[
        CellInstance,
        EnclosureComponent,
        CoolingPlateComponent,
        FanComponent,
        HolderComponent,
        SensorComponent,
    ],
    Field(discriminator="type"),
]


class PhysicalGroup(Strict):
    id: str
    name: str
    kind: Literal["module"] = "module"


# ---------------------------------------------------------------------------
# Electrical topology
# ---------------------------------------------------------------------------


class ParallelGroup(Strict):
    id: str
    name: str
    cell_ids: list[str]


class Interconnect(Strict):
    busbar_material_id: str = "copper"
    busbar_width_m: float = Field(default=0.008, gt=0, le=0.2)
    busbar_thickness_m: float = Field(default=0.0003, gt=0, le=0.02)
    cell_tab_resistance_ohm: float = Field(default=0.0005, ge=0, le=1)  # per cell weld/tab, in branch
    lead_resistance_ohm: float = Field(default=0.001, ge=0, le=1)  # total pack leads


class ElectricalTopology(Strict):
    architecture: Literal["series_of_parallel"] = "series_of_parallel"
    groups: list[ParallelGroup]  # list order = series order
    interconnect: Interconnect = Interconnect()


# ---------------------------------------------------------------------------
# Thermal configuration
# ---------------------------------------------------------------------------


class ThermalSettings(Strict):
    cell_node_model: Literal["one_node", "two_node"] = "one_node"
    interstitial_material_id: str = "air"  # medium filling gaps between cells
    max_conduction_gap_m: float = Field(default=0.005, gt=0, le=0.05)
    min_effective_gap_m: float = Field(default=0.0001, gt=0, le=0.005)
    contact_resistance_m2K_W: float = Field(default=5e-4, ge=0, le=1)  # touching faces
    internal_h_W_m2K: float = Field(default=4.0, gt=0, le=100)  # natural convection inside enclosure
    shading_length_m: float = Field(default=0.002, gt=0, le=0.05)


class CellVariation(Strict):
    """Seeded manufacturing variation. When enabled, parallel currents differ and are solved by KCL."""

    enabled: bool = False
    capacity_sigma_frac: float = Field(default=0.01, ge=0, le=0.2)
    r0_sigma_frac: float = Field(default=0.03, ge=0, le=0.5)
    seed: int = 7


class ExplicitInterface(Strict):
    """User-specified thermal path between two components (e.g. a thermal strap)."""

    id: str
    a: str
    b: str
    conductance_W_K: float = Field(gt=0, le=1e4)
    note: str | None = None


# ---------------------------------------------------------------------------
# BMS
# ---------------------------------------------------------------------------


class BMSThresholds(Strict):
    T_min_K: float  # below: direction blocked
    T_warn_K: float
    T_derate_K: float
    T_cutoff_K: float

    @model_validator(mode="after")
    def _order(self) -> "BMSThresholds":
        if not (self.T_min_K < self.T_warn_K <= self.T_derate_K < self.T_cutoff_K):
            raise ValueError("BMS thresholds must satisfy T_min < T_warn <= T_derate < T_cutoff")
        return self


class BMSConfig(Strict):
    enabled: bool = True
    temperature_source: Literal["probes", "all_cells_ideal"] = "probes"
    charge: BMSThresholds
    discharge: BMSThresholds
    hysteresis_K: float = Field(default=3.0, ge=0, le=30)
    derate_min_factor: float = Field(default=0.3, ge=0, le=1)  # factor reached at T_cutoff (linear)
    on_cutoff: Literal["terminate", "hold_and_recover"] = "terminate"
    enforce_cell_current_limits: bool = True
    threshold_provenance: Provenance = Provenance(status="engineering_assumption")


# ---------------------------------------------------------------------------
# Design / project
# ---------------------------------------------------------------------------


class Design(Strict):
    id: str
    name: str
    revision: int = 0
    parent_design_id: str | None = None
    notes: str = ""
    cell_definitions: list[CellDefinition]
    components: list[Component]
    groups: list[PhysicalGroup] = []
    electrical: ElectricalTopology
    thermal: ThermalSettings = ThermalSettings()
    explicit_interfaces: list[ExplicitInterface] = []
    variation: CellVariation = CellVariation()
    bms: BMSConfig
    bms_mass_kg: float = Field(default=0.05, ge=0)
    bms_cost: float = Field(default=0.0, ge=0)
    sensor_mass_kg: float = Field(default=0.002, ge=0)

    @model_validator(mode="after")
    def _unique_ids(self) -> "Design":
        ids = [c.id for c in self.components]
        if len(ids) != len(set(ids)):
            raise ValueError("component ids must be unique")
        return self


# ---------------------------------------------------------------------------
# Scenario: environment + experiment
# ---------------------------------------------------------------------------


class AmbientSpec(Strict):
    mode: Literal["constant", "series"] = "constant"
    T_K: float = Field(default=298.15, gt=150, lt=450)
    series: list[Annotated[list[float], Field(min_length=2, max_length=2)]] = []  # [[t_s, T_K], ...]

    @model_validator(mode="after")
    def _check(self) -> "AmbientSpec":
        if self.mode == "series":
            if len(self.series) < 2:
                raise ValueError("ambient series needs >= 2 points")
            ts = [p[0] for p in self.series]
            if any(b <= a for a, b in zip(ts, ts[1:])):
                raise ValueError("ambient series times must be strictly increasing")
            if any(not (150 < p[1] < 450) for p in self.series):
                raise ValueError("ambient series temperatures out of range")
        return self


class SolarSpec(Strict):
    irradiance_W_m2: float = Field(default=0.0, ge=0, le=1500)
    absorptivity: float = Field(default=0.5, ge=0, le=1)


class RadiationSpec(Strict):
    enabled: bool = False
    emissivity: float = Field(default=0.85, ge=0, le=1)  # enclosure exterior surface


class ScheduledEvent(Strict):
    id: str
    t_s: float = Field(ge=0)
    kind: Literal["fan_failure", "fan_restore", "coolant_failure", "coolant_restore"]
    target_id: str | None = None  # None = all fans/loops


CurrentUnit = Literal["C", "A"]


class Termination(Strict):
    max_duration_s: float | None = Field(default=None, gt=0)
    v_cell_min_V: float | None = None
    v_cell_max_V: float | None = None
    soc_min: float | None = Field(default=None, ge=0, le=1)
    soc_max: float | None = Field(default=None, ge=0, le=1)
    T_max_K: float | None = None


class CCStep(Strict):
    id: str
    kind: Literal["cc"] = "cc"
    direction: Literal["discharge", "charge"]
    value: float = Field(gt=0)
    unit: CurrentUnit = "C"
    until: Termination = Termination()


class CPStep(Strict):
    id: str
    kind: Literal["cp"] = "cp"
    direction: Literal["discharge", "charge"]
    power_W: float = Field(gt=0)  # pack terminal power magnitude
    until: Termination = Termination()


class CCCVStep(Strict):
    id: str
    kind: Literal["cccv"] = "cccv"
    value: float = Field(gt=0)
    unit: CurrentUnit = "C"
    cv_voltage_cell_V: float = Field(gt=0)
    cutoff_value: float = Field(gt=0)
    cutoff_unit: CurrentUnit = "C"
    until: Termination = Termination()


class CVStep(Strict):
    id: str
    kind: Literal["cv"] = "cv"
    voltage_cell_V: float = Field(gt=0)
    max_value: float = Field(gt=0)  # charger current limit
    max_unit: CurrentUnit = "C"
    cutoff_value: float = Field(gt=0)
    cutoff_unit: CurrentUnit = "C"
    until: Termination = Termination()


class RestStep(Strict):
    id: str
    kind: Literal["rest"] = "rest"
    duration_s: float = Field(gt=0)


class PulseStep(Strict):
    id: str
    kind: Literal["pulse"] = "pulse"
    direction: Literal["discharge", "charge"] = "discharge"
    high_value: float = Field(ge=0)
    low_value: float = Field(ge=0)
    unit: CurrentUnit = "C"
    t_high_s: float = Field(gt=0)
    t_low_s: float = Field(gt=0)
    cycles: int = Field(ge=1, le=10000)
    until: Termination = Termination()


class ProfileStep(Strict):
    id: str
    kind: Literal["profile"] = "profile"
    quantity: Literal["current_A", "power_W"]  # pack-level, positive = discharge
    interpolation: Literal["linear", "previous"] = "linear"
    data: list[Annotated[list[float], Field(min_length=2, max_length=2)]]
    until: Termination = Termination()

    @model_validator(mode="after")
    def _check(self) -> "ProfileStep":
        if len(self.data) < 2:
            raise ValueError("profile needs >= 2 rows")
        ts = [r[0] for r in self.data]
        if ts[0] != 0:
            raise ValueError("profile time must start at 0 s")
        if any(b <= a for a, b in zip(ts, ts[1:])):
            raise ValueError("profile times must be strictly increasing")
        for r in self.data:
            _finite(r[0]), _finite(r[1])
        return self


LeafStep = Annotated[
    Union[CCStep, CPStep, CCCVStep, CVStep, RestStep, PulseStep, ProfileStep],
    Field(discriminator="kind"),
]


class RepeatStep(Strict):
    id: str
    kind: Literal["repeat"] = "repeat"
    count: int = Field(ge=1, le=1000)
    steps: list[LeafStep] = Field(min_length=1, max_length=50)


ProtocolStep = Annotated[
    Union[CCStep, CPStep, CCCVStep, CVStep, RestStep, PulseStep, ProfileStep, RepeatStep],
    Field(discriminator="kind"),
]


class SolverSettings(Strict):
    method: Literal["BDF", "LSODA", "RK45", "Radau"] = "BDF"
    rtol: float = Field(default=1e-5, gt=0, le=1e-1)
    atol: float = Field(default=1e-6, gt=0, le=1e-1)
    max_step_s: float = Field(default=5.0, gt=0, le=600)
    control_dt_s: float = Field(default=2.0, gt=0, le=60)  # BMS/controller sample period
    # While the BMS is 'normal', noise-free and current limits are not binding, the controller may use
    # longer intervals; exact threshold-crossing events end the interval early (see docs/MODEL.md).
    bms_event_driven: bool = True
    quiet_dt_s: float = Field(default=30.0, gt=0, le=600)
    output_dt_s: float = Field(default=10.0, gt=0, le=3600)
    max_sim_time_s: float = Field(default=6 * 3600, gt=0, le=7 * 24 * 3600)
    max_wall_time_s: float = Field(default=300, gt=0, le=3600)
    seed: int = 1234


class PyBaMMSettings(Strict):
    model: Literal["SPM", "SPMe", "DFN"] = "SPMe"
    thermal: Literal["isothermal", "lumped"] = "lumped"
    heat_transfer_coefficient_W_m2K: float = Field(default=10.0, gt=0, le=1000)


class Scenario(Strict):
    id: str
    name: str
    description: str = ""
    ambient: AmbientSpec = AmbientSpec()
    initial_temperature_K: float = Field(default=298.15, gt=150, lt=450)
    initial_soc: float = Field(default=1.0, ge=0, le=1)
    external_h_W_m2K: float = Field(default=6.0, gt=0, le=1000)
    solar: SolarSpec = SolarSpec()
    radiation: RadiationSpec = RadiationSpec()
    events: list[ScheduledEvent] = []
    protocol: list[ProtocolStep] = Field(min_length=1, max_length=200)
    solver: SolverSettings = SolverSettings()
    pybamm: PyBaMMSettings = PyBaMMSettings()


class Project(Strict):
    schema_version: str = SCHEMA_VERSION
    id: str
    name: str
    created: str
    modified: str
    designs: list[Design]
    active_design_id: str
    scenarios: list[Scenario]
    active_scenario_id: str
    baseline_design_id: str | None = None
    assumptions: list[str] = []


# ---------------------------------------------------------------------------
# Preflight / runs / results
# ---------------------------------------------------------------------------

Severity = Literal["error", "warning", "info"]


class Issue(Strict):
    code: str
    severity: Severity
    message: str
    component_ids: list[str] = []


class PreflightSummary(Strict):
    n_cells: int
    n_series: int
    n_parallel: list[int]
    nominal_voltage_V: float | None
    nominal_capacity_Ah: float | None
    nominal_energy_Wh: float | None
    pack_resistance_ohm: float | None
    n_thermal_nodes: int
    n_interfaces: int
    n_boundaries: int
    total_mass_kg: float | None
    mass_breakdown_kg: dict[str, float]
    bom_cost: float | None
    bom_breakdown: dict[str, float]
    currency: str
    bounding_box_m: list[float] | None
    min_cell_gap_m: float | None
    min_wall_clearance_m: float | None
    limitations: list[str]
    not_modelled: list[str]


class PreflightReport(Strict):
    ok: bool
    engine: Literal["pack_network", "pybamm_cell"]
    design_hash: str
    scenario_hash: str
    issues: list[Issue]
    summary: PreflightSummary | None
    interfaces: list[dict] = []  # thermal interfaces for display (a, b, kind, G)


RunStatus = Literal["queued", "running", "succeeded", "terminated_by_limit", "failed", "cancelled", "interrupted"]


class RunRequest(Strict):
    project_id: str | None = None
    engine: Literal["pack_network", "pybamm_cell"] = "pack_network"
    design: Design
    scenario: Scenario
    label: str | None = None
    sweep_id: str | None = None
    cell_def_id: str | None = None  # PyBaMM cell study: which cell definition to study


class Event(Strict):
    t_s: float
    kind: str
    severity: Severity
    message: str
    component_ids: list[str] = []
    data: dict = {}


class StepSummary(Strict):
    index: int
    step_id: str
    kind: str
    t_start_s: float
    t_end_s: float
    end_reason: str
    charge_Ah: float  # signed, positive = discharged
    energy_Wh: float  # signed, positive = delivered
    T_max_K: float


class RunProgress(Strict):
    sim_time_s: float | None = None
    steps_done: int | None = None
    steps_total: int | None = None
    wall_time_s: float | None = None
    message: str | None = None


class RunInfo(Strict):
    id: str
    project_id: str | None
    sweep_id: str | None
    label: str | None
    engine: str
    status: RunStatus
    design_id: str
    design_name: str
    design_revision: int
    design_hash: str
    scenario_id: str
    scenario_name: str
    scenario_hash: str
    created: str
    started: str | None
    finished: str | None
    progress: RunProgress
    error: str | None
    summary: dict | None
