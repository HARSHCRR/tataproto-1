"""Pack Network engine: equivalent-circuit pack model coupled to a transient thermal network.

Electrical (positive current = discharge):
    dSOC_i/dt = -I_i / (3600 * Q_i)
    V_i       = OCV_i(SOC_i, T_i) - I_i * R0_i(SOC_i, T_i) - Vrc_i
    dVrc_i/dt = -Vrc_i / (R1_i C1_i) + I_i / C1_i                      (one-RC cells only)
  Parallel group k (common node voltage V_k, KCL):  sum_j I_j = I_pack,
    I_j = (OCV_j - Vrc_j - V_k) / (R0_j + R_tab)   ->   V_k = E_k - I_pack * R_k
  Pack: V_pack = sum_k V_k - I_pack * (sum R_link + R_lead)

Thermal (one equation per node):
    C_i dT_i/dt = Qgen_i + sum_j G_ij (T_j - T_i) + hA_i (Tamb - T_i) - eps sigma A (T_i^4 - Tamb^4)
                  + Qsolar_i - Qstream_i - Qcoolant_i
  Irreversible heat per cell = I^2 R0 + Vrc^2/R1 (+ I^2 R_tab); RC energy storage is not counted as heat.

Integration: scipy.integrate.solve_ivp between controller sample instants and discontinuities (step
changes, pulse edges, scheduled failures), with terminal events for cutoffs, CV taper and infeasible
power demand. Outputs are sampled separately from the internal timestep.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field

import numpy as np
import scipy
from scipy import sparse
from scipy.integrate import solve_ivp

from .. import __version__
from ..compiler.compile import CompiledModel
from ..domain.schemas import (
    CCCVStep,
    CCStep,
    CPStep,
    CVStep,
    ProfileStep,
    PulseStep,
    RepeatStep,
    RestStep,
)
from .bms import BMS, STATE_CODE
from .tables import Lookup

N_ACC = 12
ACC = ["charge_As", "E_term_J", "E_cellheat_J", "E_link_J", "E_lead_J", "E_coolant_J", "E_air_J", "E_amb_J",
       "E_solar_J", "E_fixed_J", "E_dis_J", "E_chg_J"]
A_IDX = {n: i for i, n in enumerate(ACC)}


class Cancelled(Exception):
    pass


@dataclass
class SolverResult:
    status: str  # succeeded | terminated_by_limit | failed | cancelled
    message: str
    meta: dict
    arrays: dict[str, np.ndarray]


@dataclass
class Ctrl:
    mode: str  # current | power | cv | rest
    I_fn: object = None  # t -> requested pack current (A)
    P_fn: object = None  # t -> requested pack power (W)
    V_cv: float = 0.0
    I_max_ch: float = math.inf
    factor: float = 1.0
    I_lim_dis: float = math.inf
    I_lim_ch: float = math.inf
    allowed: bool = True


@dataclass
class LeafRun:
    index: int
    step: object
    label: str


def expand_protocol(protocol) -> list[LeafRun]:
    out: list[LeafRun] = []
    for s in protocol:
        if isinstance(s, RepeatStep):
            for r in range(s.count):
                for ss in s.steps:
                    out.append(LeafRun(len(out), ss, f"{s.id}[{r + 1}/{s.count}]:{ss.kind}"))
        else:
            out.append(LeafRun(len(out), s, f"{s.id}:{s.kind}"))
    return out


class PackNetworkSolver:
    def __init__(self, cm: CompiledModel, progress=None, cancel_check=None):
        if not cm.ok:
            raise ValueError("cannot solve an invalid design: " + "; ".join(i.message for i in cm.issues
                                                                           if i.severity == "error"))
        self.cm = cm
        self.scn = cm.scenario
        self.design = cm.design
        self.settings = cm.scenario.solver
        self.progress = progress or (lambda **k: None)
        self.cancel_check = cancel_check or (lambda: False)
        self.rng = np.random.default_rng(self.settings.seed)
        self._setup()

    # ------------------------------------------------------------------ setup
    def _setup(self):
        cm = self.cm
        self.N = N = len(cm.cell_ids)
        self.M = M = len(cm.nodes)
        self.group_of = np.zeros(N, dtype=int)
        for k, g in enumerate(cm.groups):
            self.group_of[g] = k
        self.Ns = len(cm.groups)
        self.np_per_group = np.array([len(g) for g in cm.groups])
        self.cap = cm.capacity_Ah.astype(float)
        self.r0s = cm.r0_scale.astype(float)
        self.R_tab = cm.R_tab.astype(float)
        self.R_links_sum = float(np.sum(cm.R_links))
        self.R_lead = float(cm.R_lead)
        # link heat distribution matrix: for each link k, half to cells in group k and k+1 (evenly)
        self.link_share = np.zeros((max(self.Ns - 1, 0), N))
        for k in range(self.Ns - 1):
            for gg in (cm.groups[k], cm.groups[k + 1]):
                self.link_share[k, gg] += 0.5 / len(gg)
        self.R_links = cm.R_links.astype(float)
        # per cell-definition lookups
        self.def_groups = []
        for did in sorted(set(cm.cell_def_of)):
            idx = np.array([i for i, d in enumerate(cm.cell_def_of) if d == did], dtype=int)
            cd = cm.defs[did]
            e = cd.electrical
            self.def_groups.append({
                "id": did, "idx": idx, "ocv": Lookup(e.ocv, "OCV"), "r0": Lookup(e.r0, "R0"),
                "rc": e.model == "thevenin1rc",
                "r1": Lookup(e.r1, "R1") if e.r1 else None, "c1": Lookup(e.c1, "C1") if e.c1 else None,
                "dudt": Lookup(e.entropic_dUdT, "dU/dT") if e.entropic_dUdT else None,
                "vmin": cd.v_min_V, "vmax": cd.v_max_V,
                "Idis": cd.limits.max_continuous_discharge_A, "Ich": cd.limits.max_continuous_charge_A,
            })
        self.vmin_cell = np.zeros(N)
        self.vmax_cell = np.zeros(N)
        self.Idis_cell = np.full(N, np.inf)
        self.Ich_cell = np.full(N, np.inf)
        for dg in self.def_groups:
            self.vmin_cell[dg["idx"]] = dg["vmin"]
            self.vmax_cell[dg["idx"]] = dg["vmax"]
            if dg["Idis"]:
                self.Idis_cell[dg["idx"]] = dg["Idis"]
            if dg["Ich"]:
                self.Ich_cell[dg["idx"]] = dg["Ich"]
        self.has_rc = np.zeros(N, dtype=bool)
        for dg in self.def_groups:
            self.has_rc[dg["idx"]] = dg["rc"]
        self.vmin_prot = float(np.max(self.vmin_cell))
        self.vmax_prot = float(np.min(self.vmax_cell))
        self.C_pack_Ah = float(min(self.cap[g].sum() for g in cm.groups))
        # thermal
        self.C = np.array([n.C for n in cm.nodes], float)
        self.fixed = np.array([n.fixed_T is not None for n in cm.nodes])
        self.T_fixed = np.array([n.fixed_T if n.fixed_T is not None else 0.0 for n in cm.nodes], float)
        self.invC = np.where(self.fixed, 0.0, 1.0 / np.maximum(self.C, 1e-12))
        self.cell_node = cm.cell_node
        self.solar = cm.solar_W
        self.rad_idx = np.array([i for i, _ in cm.rad_links], dtype=int)
        self.rad_k = np.array([k for _, k in cm.rad_links], float)
        self.fan_on = {f.id: True for f in cm.fans}
        self.loop_on = {lp.plate_id: lp.m_dot > 0 for lp in cm.loops}
        self._matrix_cache: dict = {}
        self.delay_sensors = [s for s in cm.sensors if s.delay_s > 0]
        self.S = len(self.delay_sensors)
        # state offsets
        self.o_soc, self.o_vrc, self.o_T = 0, N, 2 * N
        self.o_lag = 2 * N + M
        self.o_acc = self.o_lag + self.S
        self.ny = self.o_acc + N_ACC
        self._cache_key = None
        self._cache_val = None
        self.extrap_flags: set[str] = set()

    def _thermal_matrix(self):
        key = tuple(sorted(self.fan_on.items()))
        if key in self._matrix_cache:
            return self._matrix_cache[key]
        cm, M = self.cm, self.M
        rows, cols, vals = [], [], []
        amb = np.zeros(M)
        links = list(cm.links)
        for f in cm.fans:
            if not self.fan_on[f.id]:
                links += f.off_links
        for i, j, G in links:
            if j < 0:
                amb[i] += G
                continue
            rows += [i, j, i, j]
            cols += [j, i, i, j]
            vals += [G, G, -G, -G]
        for i, hA in cm.amb_links:
            amb[i] += hA
        A = sparse.csr_matrix((vals, (rows, cols)), shape=(M, M))
        A = (A - sparse.diags(amb)).tocsr()
        streams = [f for f in cm.fans if self.fan_on[f.id]]
        res = (A, amb, streams)
        self._matrix_cache[key] = res
        return res

    def ambient(self, t: float) -> float:
        a = self.scn.ambient
        if a.mode == "constant":
            return a.T_K
        ts = [p[0] for p in a.series]
        Ts = [p[1] for p in a.series]
        if t > ts[-1] and "ambient_series_end" not in self.extrap_flags:
            self.extrap_flags.add("ambient_series_end")
        return float(np.interp(t, ts, Ts))

    # ------------------------------------------------------------------ electrical algebra
    def cell_params(self, soc, T):
        N = self.N
        ocv = np.empty(N)
        r0 = np.empty(N)
        r1 = np.ones(N)
        c1 = np.ones(N)
        dudt = np.zeros(N)
        for dg in self.def_groups:
            ix = dg["idx"]
            s, Tc = soc[ix], T[ix]
            ocv[ix] = dg["ocv"](s, Tc)
            r0[ix] = dg["r0"](s, Tc)
            if dg["rc"]:
                r1[ix] = dg["r1"](s, Tc)
                c1[ix] = dg["c1"](s, Tc)
            if dg["dudt"] is not None:
                dudt[ix] = dg["dudt"](s, Tc)
        r0 = r0 * self.r0s
        return ocv, r0, r1, c1, dudt

    def group_thevenin(self, Ep, Rb):
        Ns = self.Ns
        Gsum = np.bincount(self.group_of, weights=1.0 / Rb, minlength=Ns)
        Ek = np.bincount(self.group_of, weights=Ep / Rb, minlength=Ns) / Gsum
        Rk = 1.0 / Gsum
        return Ek, Rk

    def solve_current(self, ctrl: Ctrl, t, Ek, Rk):
        E = float(Ek.sum())
        Rtot = float(Rk.sum()) + self.R_links_sum + self.R_lead
        infeas = 1.0
        if ctrl.mode == "rest" or not ctrl.allowed:
            I = 0.0
        elif ctrl.mode == "current":
            I = ctrl.I_fn(t) * ctrl.factor
        elif ctrl.mode == "power":
            P = ctrl.P_fn(t) * ctrl.factor
            disc = E * E - 4.0 * Rtot * P
            infeas = disc / max(E * E, 1e-9)
            I = (E - math.sqrt(max(disc, 0.0))) / (2.0 * Rtot)
        else:  # cv on parallel-group (cell-level) voltage
            Ireq = float(np.max((Ek - ctrl.V_cv) / Rk))
            I = min(max(Ireq, -ctrl.I_max_ch * ctrl.factor), 0.0)
        I = min(max(I, -ctrl.I_lim_ch), ctrl.I_lim_dis)
        return I, E, Rtot, infeas

    def evaluate(self, t, y, ctrl: Ctrl):
        """All algebraic quantities at (t, y). Cached on the exact state for event functions."""
        key = (id(ctrl), ctrl.factor, ctrl.allowed, ctrl.I_lim_dis, ctrl.I_lim_ch, t, y.tobytes())
        if key == self._cache_key:
            return self._cache_val
        N = self.N
        soc = y[self.o_soc:self.o_soc + N]
        vrc = y[self.o_vrc:self.o_vrc + N] * self.has_rc
        T = y[self.o_T:self.o_T + self.M]
        Tc = T[self.cell_node]
        ocv, r0, r1, c1, dudt = self.cell_params(soc, Tc)
        Rb = r0 + self.R_tab
        Ep = ocv - vrc
        Ek, Rk = self.group_thevenin(Ep, Rb)
        I, E, Rtot, infeas = self.solve_current(ctrl, t, Ek, Rk)
        Vk = Ek - I * Rk
        Ic = (Ep - Vk[self.group_of]) / Rb
        Vcell = Ep - Ic * r0
        Vpack = float(Vk.sum()) - I * (self.R_links_sum + self.R_lead)
        q_irr = Ic * Ic * r0 + np.where(self.has_rc, vrc * vrc / r1, 0.0)
        q_tab = Ic * Ic * self.R_tab
        q_rev = -Ic * Tc * dudt
        q_cell = q_irr + q_tab + q_rev
        q_link_cells = (I * I * self.R_links) @ self.link_share if self.Ns > 1 else np.zeros(N)
        val = dict(soc=soc, vrc=vrc, T=T, Tc=Tc, ocv=ocv, r0=r0, r1=r1, c1=c1, Ic=Ic, Vcell=Vcell, Vk=Vk, Ek=Ek,
                   Rk=Rk, I=I, Vpack=Vpack, q_cell=q_cell, q_link_cells=q_link_cells, infeas=infeas, E=E, Rtot=Rtot)
        self._cache_key, self._cache_val = key, val
        return val

    # ------------------------------------------------------------------ RHS
    def rhs(self, t, y, ctrl: Ctrl):
        ev = self.evaluate(t, y, ctrl)
        N, M = self.N, self.M
        dy = np.zeros(self.ny)
        Ic = ev["Ic"]
        dy[self.o_soc:self.o_soc + N] = -Ic / (3600.0 * self.cap)
        dy[self.o_vrc:self.o_vrc + N] = np.where(self.has_rc, -ev["vrc"] / (ev["r1"] * ev["c1"]) + Ic / ev["c1"], 0.0)
        T = ev["T"]
        Ta = self.ambient(t)
        A, amb, streams = self._thermal_matrix()
        Q = A @ T + amb * Ta + self.solar
        q_heat = ev["q_cell"] + ev["q_link_cells"]
        np.add.at(Q, self.cell_node, q_heat)
        q_amb = float(amb @ (T - Ta))
        if len(self.rad_idx):
            qr = self.rad_k * (T[self.rad_idx] ** 4 - Ta**4)
            np.subtract.at(Q, self.rad_idx, qr)
            q_amb += float(qr.sum())
        q_air = 0.0
        for f in streams:
            Tin = Ta
            for nidx, hA in f.bands:
                qb = hA * (T[nidx] - Tin)
                np.subtract.at(Q, nidx, qb)
                s = float(qb.sum())
                q_air += s
                Tin = Tin + s / (f.m_dot * f.cp)
        q_cool = 0.0
        for lp in self.cm.loops:
            if self.loop_on[lp.plate_id] and lp.m_dot > 0:
                mcp = lp.m_dot * lp.cp
                eps = 1.0 - math.exp(-lp.UA / mcp)
                q = eps * mcp * (T[lp.node] - lp.T_in)
                Q[lp.node] -= q
                q_cool += q
        q_fixed = float(Q[self.fixed].sum()) if self.fixed.any() else 0.0
        dy[self.o_T:self.o_T + M] = Q * self.invC
        for k, s in enumerate(self.delay_sensors):
            dy[self.o_lag + k] = (T[s.node] - y[self.o_lag + k]) / s.delay_s
        I, Vp = ev["I"], ev["Vpack"]
        a = self.o_acc
        P = Vp * I
        dy[a + A_IDX["charge_As"]] = I
        dy[a + A_IDX["E_term_J"]] = P
        dy[a + A_IDX["E_cellheat_J"]] = float(ev["q_cell"].sum())
        dy[a + A_IDX["E_link_J"]] = I * I * self.R_links_sum
        dy[a + A_IDX["E_lead_J"]] = I * I * self.R_lead
        dy[a + A_IDX["E_coolant_J"]] = q_cool
        dy[a + A_IDX["E_air_J"]] = q_air
        dy[a + A_IDX["E_amb_J"]] = q_amb
        dy[a + A_IDX["E_solar_J"]] = float(self.solar.sum())
        dy[a + A_IDX["E_fixed_J"]] = q_fixed
        dy[a + A_IDX["E_dis_J"]] = max(P, 0.0)
        dy[a + A_IDX["E_chg_J"]] = max(-P, 0.0)
        return dy

    def jac(self, t, y, ctrl: Ctrl):
        """Approximate analytic Jacobian for implicit methods.

        Exact for the linear thermal network (conduction, convection, liquid exchange, linearised radiation,
        stream self-terms) and the RC relaxation; weak electrical<->thermal cross terms are omitted (Newton
        still converges; accuracy is governed by the integrator's error control, not by the Jacobian).
        """
        A, amb, streams = self._thermal_matrix()
        key = ("jbase", tuple(sorted(self.fan_on.items())))
        base = self._matrix_cache.get(key)
        if base is None:
            base = A.tocsr()
            self._matrix_cache[key] = base
        M = self.M
        T = y[self.o_T:self.o_T + M]
        extra = np.zeros(M)
        if len(self.rad_idx):
            np.add.at(extra, self.rad_idx, -4.0 * self.rad_k * T[self.rad_idx] ** 3)
        for f in streams:
            for nidx, hA in f.bands:
                np.add.at(extra, nidx, -hA)
        for lp in self.cm.loops:
            if self.loop_on[lp.plate_id] and lp.m_dot > 0:
                mcp = lp.m_dot * lp.cp
                extra[lp.node] -= (1.0 - math.exp(-lp.UA / mcp)) * mcp
        JT = sparse.diags(self.invC) @ (base + sparse.diags(extra))
        ev = self.evaluate(t, y, ctrl)
        N = self.N
        jr = np.where(self.has_rc, -1.0 / (ev["r1"] * ev["c1"]), 0.0)
        JT = JT.tocoo()
        rows = np.concatenate([JT.row + self.o_T, np.arange(N) + self.o_vrc])
        cols = np.concatenate([JT.col + self.o_T, np.arange(N) + self.o_vrc])
        vals = np.concatenate([JT.data, jr])
        for k, sm in enumerate(self.delay_sensors):
            rows = np.append(rows, [self.o_lag + k, self.o_lag + k])
            cols = np.append(cols, [self.o_lag + k, self.o_T + sm.node])
            vals = np.append(vals, [-1.0 / sm.delay_s, 1.0 / sm.delay_s])
        return sparse.csc_matrix((vals, (rows, cols)), shape=(self.ny, self.ny))

    def jac_sparsity(self):
        N, M = self.N, self.M
        S = sparse.lil_matrix((self.ny, self.ny))
        cells = np.arange(N)
        # electrical states couple within groups and to cell temperature; groups couple via pack current
        S[:2 * N, :2 * N] = 1
        S[:2 * N, self.o_T + self.cell_node] = 1
        S[self.o_T:self.o_T + M, self.o_T:self.o_T + M] = self._thermal_pattern()
        S[self.o_T + self.cell_node[:, None], np.r_[cells, N + cells][None, :]] = 1
        S[self.o_T + self.cell_node[:, None], (self.o_T + self.cell_node)[None, :]] = 1
        for k, s in enumerate(self.delay_sensors):
            S[self.o_lag + k, self.o_lag + k] = 1
            S[self.o_lag + k, self.o_T + s.node] = 1
        S[self.o_acc:, :] = 1
        return S.tocsr()

    def _thermal_pattern(self):
        M = self.M
        P = sparse.lil_matrix((M, M))
        for i in range(M):
            P[i, i] = 1
        for i, j, _ in self.cm.links:
            if j >= 0:
                P[i, j] = P[j, i] = 1
        for f in self.cm.fans:
            for i, j, _ in f.off_links:
                if j >= 0:
                    P[i, j] = P[j, i] = 1
            allb = np.concatenate([b[0] for b in f.bands]) if f.bands else np.array([], int)
            for i in allb:
                for j in allb:
                    P[i, j] = 1
        return P.toarray() != 0

    # ------------------------------------------------------------------ control helpers
    def current_limits(self, y):
        """Pack-level current bounds so that no cell exceeds its continuous limit (affine KCL relation)."""
        if not self.design.bms.enforce_cell_current_limits:
            return math.inf, math.inf
        N = self.N
        soc = y[:N]
        vrc = y[N:2 * N] * self.has_rc
        Tc = y[self.o_T:self.o_T + self.M][self.cell_node]
        ocv, r0, *_ = self.cell_params(soc, Tc)
        Rb = r0 + self.R_tab
        Ep = ocv - vrc
        Ek, Rk = self.group_thevenin(Ep, Rb)
        a = (Ep - Ek[self.group_of]) / Rb
        b = Rk[self.group_of] / Rb
        with np.errstate(invalid="ignore"):
            dis = float(np.min((self.Idis_cell - a) / b))
            ch = float(-np.max((-self.Ich_cell - a) / b))
        return (max(dis, 0.0) if math.isfinite(dis) else math.inf), (max(ch, 0.0) if math.isfinite(ch) else math.inf)

    def measured_temps(self, y, T):
        """BMS-visible temperatures: selected probes (with lag + seeded noise) or every cell (ideal)."""
        meas = {}
        lag_idx = {s.id: k for k, s in enumerate(self.delay_sensors)}
        for s in self.cm.sensors:
            base = y[self.o_lag + lag_idx[s.id]] if s.id in lag_idx else T[s.node]
            noise = self.rng.normal(0.0, s.noise_sigma_K) if s.noise_sigma_K > 0 else 0.0
            meas[s.id] = base + noise
        bms = self.design.bms
        if bms.temperature_source == "all_cells_ideal":
            Tc = T[self.cell_node]
            return meas, float(Tc.max()), float(Tc.min())
        used = [meas[s.id] for s in self.cm.sensors if s.used_by_bms]
        if not used:
            return meas, None, None
        return meas, float(max(used)), float(min(used))

    def step_current(self, unit: str, value: float) -> float:
        return value * self.C_pack_Ah if unit == "C" else value

    # ------------------------------------------------------------------ main loop
    def run(self) -> SolverResult:  # noqa: C901
        st = self.settings
        scn = self.scn
        wall0 = time.perf_counter()
        N, M = self.N, self.M
        y = np.zeros(self.ny)
        y[:N] = scn.initial_soc
        T0 = np.where(self.fixed, self.T_fixed, scn.initial_temperature_K)
        y[self.o_T:self.o_T + M] = T0
        for k, s in enumerate(self.delay_sensors):
            y[self.o_lag + k] = T0[s.node]
        leaves = expand_protocol(scn.protocol)
        events_sched = sorted(scn.events, key=lambda e: e.t_s)
        sched_i = 0
        bms = BMS(self.design.bms)
        rec = Recorder(self)
        events: list[dict] = []
        steps: list[dict] = []
        status, message = "succeeded", "Protocol completed."
        t = 0.0
        next_out = 0.0
        meas, Thi, Tlo = self.measured_temps(y, y[self.o_T:self.o_T + M])
        ctrl = Ctrl(mode="rest")
        rec.sample(t, y, ctrl, 0, bms.state, 1.0, 0.0, meas)
        next_out = st.output_dt_s
        n_intervals = 0

        def log(t_, kind, sev, msg, ids=(), **data):
            events.append({"t_s": float(t_), "kind": kind, "severity": sev, "message": msg,
                           "component_ids": list(ids), "data": data})

        if not self.design.bms.enabled:
            log(0, "bms_disabled", "warning", "BMS disabled: no temperature protection or derating is applied.")
        elif self.design.bms.temperature_source == "all_cells_ideal":
            log(0, "bms_ideal_sensing", "info", "BMS uses every modelled cell temperature (ideal sensing).")
        stop_run = False
        for leaf in leaves:
            if stop_run:
                break
            s = leaf.step
            t_start = t
            acc0 = y[self.o_acc:].copy()
            Tmax_step = float(np.max(y[self.o_T:self.o_T + M][self.cell_node]))
            end_reason = None
            direction = "rest"
            # step definition
            dur = None
            until = getattr(s, "until", None)
            if isinstance(s, RestStep):
                dur = s.duration_s
            elif until is not None and until.max_duration_s:
                dur = until.max_duration_s
            pulse_edges: list[float] = []
            if isinstance(s, PulseStep):
                period = s.t_high_s + s.t_low_s
                total = period * s.cycles
                dur = min(dur, total) if dur else total
                for c in range(s.cycles):
                    pulse_edges += [t_start + c * period + s.t_high_s, t_start + (c + 1) * period]
            if isinstance(s, ProfileStep):
                tl = s.data[-1][0]
                dur = min(dur, tl) if dur else tl
                if s.interpolation == "previous":
                    pulse_edges += [t_start + r[0] for r in s.data[1:]]
            t_end = t_start + dur if dur else math.inf
            log(t, "step_start", "info", f"Step {leaf.index + 1}/{len(leaves)} started: {leaf.label}",
                step_index=leaf.index)

            while True:
                if self.cancel_check():
                    status, message = "cancelled", "Cancelled by user."
                    end_reason = "cancelled"
                    stop_run = True
                    break
                if time.perf_counter() - wall0 > st.max_wall_time_s:
                    status, message = "terminated_by_limit", f"Wall-time limit {st.max_wall_time_s:.0f} s reached."
                    end_reason = "wall_time_limit"
                    log(t, "solver_limit", "error", message)
                    stop_run = True
                    break
                if t >= st.max_sim_time_s - 1e-9:
                    status, message = "terminated_by_limit", f"Maximum simulated time {st.max_sim_time_s:.0f} s reached."
                    end_reason = "max_sim_time"
                    log(t, "solver_limit", "error", message)
                    stop_run = True
                    break
                if t >= t_end - 1e-9:
                    end_reason = "pulses_complete" if isinstance(s, PulseStep) else (
                        "profile_end" if isinstance(s, ProfileStep) else "duration")
                    break
                # scheduled events at t
                while sched_i < len(events_sched) and events_sched[sched_i].t_s <= t + 1e-9:
                    e = events_sched[sched_i]
                    self._apply_event(e, log, t)
                    sched_i += 1
                # build control
                ctrl = self._make_ctrl(s, t_start)
                direction = self._direction(s, ctrl, t)
                T_now = y[self.o_T:self.o_T + M]
                meas, Thi, Tlo = self.measured_temps(y, T_now)
                dec = bms.update(direction, Thi, Tlo)
                for sev, kind, msg in bms.events:
                    log(t, kind, sev, msg, bms_state=bms.state)
                bms.events.clear()
                ctrl.factor = dec.factor
                ctrl.allowed = dec.allowed
                if not dec.allowed and direction != "rest":
                    if self.design.bms.on_cutoff == "terminate":
                        status = "terminated_by_limit"
                        message = f"BMS cutoff: {bms.cutoff_reason}."
                        end_reason = "bms_cutoff"
                        log(t, "protection_trip", "error", message)
                        stop_run = True
                        break
                lim_d, lim_c = self.current_limits(y)
                ctrl.I_lim_dis, ctrl.I_lim_ch = lim_d, lim_c
                # interval end (event-driven long interval when the controller is provably quiet)
                quiet = self._quiet(s, ctrl, bms, t, y)
                t1 = min(t + (max(st.quiet_dt_s, st.control_dt_s) if quiet else st.control_dt_s), t_end,
                         st.max_sim_time_s)
                if sched_i < len(events_sched):
                    t1 = min(t1, max(events_sched[sched_i].t_s, t + 1e-6))
                for edge in pulse_edges:
                    if edge > t + 1e-9:
                        t1 = min(t1, edge)
                        break
                # piecewise-constant commands are frozen over the interval (edges are interval boundaries)
                if isinstance(s, PulseStep) or (isinstance(s, ProfileStep) and s.interpolation == "previous"):
                    tm = 0.5 * (t + t1)
                    if ctrl.mode == "current":
                        v_ = ctrl.I_fn(tm)
                        ctrl.I_fn = lambda tt, v_=v_: v_
                    else:
                        v_ = ctrl.P_fn(tm)
                        ctrl.P_fn = lambda tt, v_=v_: v_
                self._cache_key = None
                # events
                evs, names = self._events(s, ctrl, direction)
                if quiet and self._bms_has_measure():
                    self._bms_events(evs, names, direction)
                # already-violated termination at interval start?
                pre = self._check_now(t, y, ctrl, evs, names)
                if pre is not None:
                    end_reason, stop_run, status, message = self._handle_event(pre, t, y, ctrl, s, log, status,
                                                                               message, bms)
                    rec.sample(t, y, ctrl, leaf.index, bms.state, ctrl.factor, self._ireq(ctrl, t), meas, force=True)
                    break
                t_eval = []
                while next_out <= t1 + 1e-9:
                    if next_out > t + 1e-9:
                        t_eval.append(next_out)
                    next_out += st.output_dt_s
                if not t_eval or abs(t_eval[-1] - t1) > 1e-9:
                    t_eval_full = t_eval + [t1]
                else:
                    t_eval_full = t_eval
                try:
                    sol = solve_ivp(lambda tt, yy: self.rhs(tt, yy, ctrl), (t, t1), y, method=st.method,
                                    t_eval=t_eval_full, events=evs or None, rtol=st.rtol, atol=st.atol,
                                    max_step=st.max_step_s, jac=lambda tt, yy: self.jac(tt, yy, ctrl)) \
                        if st.method in ("BDF", "Radau") else solve_ivp(lambda tt, yy: self.rhs(tt, yy, ctrl), (t, t1), y, method=st.method,
                                       t_eval=t_eval_full, events=evs or None, rtol=st.rtol, atol=st.atol,
                                       max_step=st.max_step_s)
                except Exception as exc:  # pragma: no cover - defensive
                    status, message = "failed", f"Integrator error: {type(exc).__name__}: {exc}"
                    log(t, "solver_failure", "error", message)
                    stop_run = True
                    end_reason = "solver_failure"
                    break
                if sol.status == -1:
                    status, message = "failed", f"Integrator failed: {sol.message}"
                    log(t, "solver_failure", "error", message)
                    stop_run = True
                    end_reason = "solver_failure"
                    break
                n_intervals += 1
                # record sampled outputs
                for k_, tt in enumerate(sol.t):
                    yy = sol.y[:, k_]
                    if not np.all(np.isfinite(yy)):
                        break
                    if any(abs(tt - te) < 1e-9 for te in t_eval):
                        rec.sample(tt, yy, ctrl, leaf.index, bms.state, ctrl.factor, self._ireq(ctrl, tt), meas)
                hit = None
                if sol.status == 1:
                    for k_, te in enumerate(sol.t_events):
                        if len(te):
                            if hit is None or te[0] < hit[1]:
                                hit = (names[k_], float(te[0]), sol.y_events[k_][0])
                if hit is not None:
                    t, y = hit[1], hit[2].copy()
                else:
                    t, y = float(sol.t[-1]), sol.y[:, -1].copy()
                # numerical health
                Tn = y[self.o_T:self.o_T + M]
                if not np.all(np.isfinite(y)):
                    status, message = "failed", "Non-finite state detected (numerical divergence)."
                    log(t, "solver_failure", "error", message)
                    stop_run, end_reason = True, "nonfinite"
                    break
                if np.any(Tn < 150) or np.any(Tn > 900):
                    status, message = "failed", "Temperatures left the physically supported range (150–900 K)."
                    log(t, "solver_failure", "error", message)
                    stop_run, end_reason = True, "divergence"
                    break
                Tc = Tn[self.cell_node]
                Tmax_step = max(Tmax_step, float(Tc.max()))
                for dg in self.def_groups:
                    for lk in ("ocv", "r0", "r1", "c1"):
                        lu = dg[lk]
                        if lu is None:
                            continue
                        so, to = lu.out_of_range(y[:N][dg["idx"]], Tc[dg["idx"]])
                        if to:
                            flag = f"{dg['id']}:{lk}:T"
                            if flag not in self.extrap_flags:
                                self.extrap_flags.add(flag)
                                log(t, "table_extrapolation", "warning", f"{lu.name} table of '{dg['id']}' evaluated "
                                    f"outside its temperature range {lu.T_range[0]-273.15:.0f}–{lu.T_range[1]-273.15:.0f}"
                                    " °C: values clamped to the table edge.")
                if hit is not None and hit[0] == "bms_threshold":
                    continue  # interval ended exactly at a BMS threshold crossing; BMS re-evaluates now
                if hit is not None:
                    rec.sample(t, y, ctrl, leaf.index, bms.state, ctrl.factor, self._ireq(ctrl, t), meas, force=True)
                    end_reason, stop_run, status, message = self._handle_event(hit[0], t, y, ctrl, s, log, status,
                                                                               message, bms)
                    break
                if n_intervals % 25 == 0:
                    self.progress(sim_time_s=t, steps_done=leaf.index, steps_total=len(leaves),
                                  wall_time_s=time.perf_counter() - wall0)
            # step summary
            acc1 = y[self.o_acc:]
            rec.sample(t, y, ctrl, leaf.index, bms.state, ctrl.factor, self._ireq(ctrl, t), meas, force=True)
            steps.append({"index": leaf.index, "step_id": s.id, "kind": s.kind, "label": leaf.label,
                          "t_start_s": t_start, "t_end_s": t, "end_reason": end_reason or "completed",
                          "charge_Ah": float(acc1[A_IDX["charge_As"]] - acc0[A_IDX["charge_As"]]) / 3600.0,
                          "energy_Wh": float(acc1[A_IDX["E_term_J"]] - acc0[A_IDX["E_term_J"]]) / 3600.0,
                          "T_max_K": Tmax_step})
            log(t, "step_end", "info", f"Step {leaf.index + 1} ended after {t - t_start:.0f} s: {end_reason}",
                step_index=leaf.index, end_reason=end_reason)
        if "ambient_series_end" in self.extrap_flags:
            log(t, "ambient_extrapolation", "warning", "Simulation ran past the end of the ambient time series; the "
                "last ambient value was held.")
        self.progress(sim_time_s=t, steps_done=len(steps), steps_total=len(leaves),
                      wall_time_s=time.perf_counter() - wall0)
        arrays = rec.arrays()
        meta = self._meta(status, message, events, steps, arrays, y, T0, time.perf_counter() - wall0, n_intervals)
        return SolverResult(status, message, meta, arrays)

    def _ireq(self, ctrl: Ctrl, t: float) -> float:
        if ctrl.mode == "current":
            return float(ctrl.I_fn(t))
        if ctrl.mode == "power":
            return float("nan")
        return 0.0 if ctrl.mode == "rest" else float("nan")

    def _apply_event(self, e, log, t):
        if e.kind in ("fan_failure", "fan_restore"):
            on = e.kind == "fan_restore"
            for fid in self.fan_on:
                if e.target_id in (None, fid):
                    self.fan_on[fid] = on
            log(t, e.kind, "warning" if not on else "info",
                f"Scheduled {e.kind.replace('_', ' ')} ({e.target_id or 'all fans'}) at t={e.t_s:.0f} s.",
                [e.target_id] if e.target_id else [])
        else:
            on = e.kind == "coolant_restore"
            for pid in self.loop_on:
                if e.target_id in (None, pid):
                    self.loop_on[pid] = on
            log(t, e.kind, "warning" if not on else "info",
                f"Scheduled {e.kind.replace('_', ' ')} ({e.target_id or 'all loops'}) at t={e.t_s:.0f} s: "
                + ("flow stopped (stagnant coolant)." if not on else "flow restored."),
                [e.target_id] if e.target_id else [])

    def _make_ctrl(self, s, t_start) -> Ctrl:
        if isinstance(s, RestStep):
            return Ctrl("rest")
        if isinstance(s, CCStep):
            I = self.step_current(s.unit, s.value) * (1 if s.direction == "discharge" else -1)
            return Ctrl("current", I_fn=lambda t, I=I: I)
        if isinstance(s, CPStep):
            P = s.power_W * (1 if s.direction == "discharge" else -1)
            return Ctrl("power", P_fn=lambda t, P=P: P)
        if isinstance(s, CCCVStep):
            return Ctrl("cv", V_cv=s.cv_voltage_cell_V, I_max_ch=self.step_current(s.unit, s.value))
        if isinstance(s, CVStep):
            return Ctrl("cv", V_cv=s.voltage_cell_V, I_max_ch=self.step_current(s.max_unit, s.max_value))
        if isinstance(s, PulseStep):
            sign = 1 if s.direction == "discharge" else -1
            hi, lo = self.step_current(s.unit, s.high_value) * sign, self.step_current(s.unit, s.low_value) * sign
            period = s.t_high_s + s.t_low_s

            def f(t, t0=t_start, hi=hi, lo=lo, period=period, th=s.t_high_s):
                ph = (t - t0) % period
                # evaluate at interval midpoint semantics: edges are integration boundaries
                return hi if ph < th - 1e-9 else lo
            return Ctrl("current", I_fn=f)
        if isinstance(s, ProfileStep):
            ts = np.array([r[0] for r in s.data]) + t_start
            vs = np.array([r[1] for r in s.data])
            if s.interpolation == "linear":
                fn = lambda t, ts=ts, vs=vs: float(np.interp(t, ts, vs))  # noqa: E731
            else:
                fn = lambda t, ts=ts, vs=vs: float(vs[max(np.searchsorted(ts, t + 1e-9, side="right") - 1, 0)])  # noqa: E731
            if s.quantity == "current_A":
                return Ctrl("current", I_fn=fn)
            return Ctrl("power", P_fn=fn)
        raise ValueError(f"unsupported step {s}")

    def _direction(self, s, ctrl: Ctrl, t: float) -> str:
        if ctrl.mode == "rest":
            return "rest"
        if ctrl.mode == "cv":
            return "charge"
        v = ctrl.I_fn(t) if ctrl.mode == "current" else ctrl.P_fn(t)
        # pulses: direction of the step even during a zero-current phase
        if isinstance(s, PulseStep):
            return s.direction
        return "discharge" if v > 0 else ("charge" if v < 0 else "rest")

    def _bms_has_measure(self) -> bool:
        b = self.design.bms
        if not b.enabled:
            return False
        return b.temperature_source == "all_cells_ideal" or any(sm.used_by_bms for sm in self.cm.sensors)

    def _quiet(self, s, ctrl: Ctrl, bms: BMS, t: float, y) -> bool:
        st = self.settings
        if not st.bms_event_driven or isinstance(s, (PulseStep, ProfileStep)):
            return False
        b = self.design.bms
        if b.enabled:
            if bms.state != "normal":
                return False
            if any(sm.noise_sigma_K > 0 for sm in self.cm.sensors if sm.used_by_bms) and \
                    b.temperature_source == "probes":
                return False
        if ctrl.mode == "current":
            I = ctrl.I_fn(t) * ctrl.factor
            return (I >= 0 and I <= 0.98 * ctrl.I_lim_dis) or (I < 0 and -I <= 0.98 * ctrl.I_lim_ch)
        if ctrl.mode == "cv":
            return ctrl.I_max_ch * ctrl.factor <= 0.98 * ctrl.I_lim_ch
        if ctrl.mode == "power":
            self._cache_key = None
            I = self.evaluate(t, y, ctrl)["I"]
            self._cache_key = None
            return abs(I) <= 0.9 * (ctrl.I_lim_dis if I >= 0 else ctrl.I_lim_ch)
        return True

    def _bms_events(self, evs, names, direction):
        b = self.design.bms
        th = b.charge if direction == "charge" else b.discharge
        lag_idx = {sm.id: k for k, sm in enumerate(self.delay_sensors)}
        if b.temperature_source == "all_cells_ideal":
            def meas(y):
                return y[self.o_T:self.o_T + self.M][self.cell_node]
        else:
            used = [sm for sm in self.cm.sensors if sm.used_by_bms]
            idx = np.array([(self.o_lag + lag_idx[sm.id]) if sm.id in lag_idx else (self.o_T + sm.node) for sm in used])

            def meas(y, idx=idx):
                return y[idx]

        def hi(t, y, v=th.T_warn_K):
            return float(v - np.max(meas(y)))

        def lo(t, y, v=th.T_min_K):
            return float(np.min(meas(y)) - v)

        for f in (hi, lo):
            f.terminal = True
            f.direction = -1
            evs.append(f)
            names.append("bms_threshold")

    def _events(self, s, ctrl: Ctrl, direction: str):
        evs, names = [], []
        until = getattr(s, "until", None)

        def mk(name, fn, dirn):
            f = lambda t, y: fn(self.evaluate(t, y, ctrl))  # noqa: E731
            f.terminal = True
            f.direction = dirn
            evs.append(f)
            names.append(name)

        if ctrl.mode != "rest":
            vlow = self.vmin_prot
            vname = "protection_undervoltage"
            if until is not None and until.v_cell_min_V is not None and until.v_cell_min_V >= self.vmin_prot:
                vlow, vname = until.v_cell_min_V, "v_cell_min"
            mk(vname, lambda ev, v=vlow: float(np.min(ev["Vcell"]) - v), -1)
            if ctrl.mode != "cv":
                vhigh = self.vmax_prot
                hname = "protection_overvoltage"
                if until is not None and until.v_cell_max_V is not None and until.v_cell_max_V <= self.vmax_prot:
                    vhigh, hname = until.v_cell_max_V, "v_cell_max"
                mk(hname, lambda ev, v=vhigh: float(v - np.max(ev["Vcell"])), -1)
        if ctrl.mode != "rest":
            # physical state bounds: a cell cannot leave 0 <= SOC <= 1 (tables would be extrapolated)
            mk("protection_soc_empty", lambda ev: float(np.min(ev["soc"])), -1)
            mk("protection_soc_full", lambda ev: float(1.0 - np.max(ev["soc"])), -1)
        if until is not None:
            if until.soc_min is not None:
                mk("soc_min", lambda ev, v=until.soc_min: float(np.min(ev["soc"]) - v), -1)
            if until.soc_max is not None:
                mk("soc_max", lambda ev, v=until.soc_max: float(v - np.max(ev["soc"])), -1)
            if until.T_max_K is not None:
                mk("T_max", lambda ev, v=until.T_max_K: float(v - np.max(ev["Tc"])), -1)
        if isinstance(s, CCCVStep):
            Icut = self.step_current(s.cutoff_unit, s.cutoff_value)
            mk("cv_cutoff_current", lambda ev, c=Icut: float(abs(ev["I"]) - c), -1)
        if isinstance(s, CVStep):
            Icut = self.step_current(s.cutoff_unit, s.cutoff_value)
            mk("cv_cutoff_current", lambda ev, c=Icut: float(abs(ev["I"]) - c), -1)
        if ctrl.mode == "power":
            mk("cp_infeasible", lambda ev: float(ev["infeas"]), -1)
        return evs, names

    def _check_now(self, t, y, ctrl, evs, names):
        # root causes first: an infeasible power demand explains any simultaneous voltage violation
        order = sorted(range(len(names)), key=lambda k: 0 if names[k] == "cp_infeasible" else 1)
        for f, n in ((evs[k], names[k]) for k in order):
            v = f(t, y)
            if v < -1e-9 or (v <= 0 and n == "cv_cutoff_current"):
                return n
        return None

    def _handle_event(self, name, t, y, ctrl, s, log, status, message, bms):
        protection = name in ("protection_undervoltage", "protection_overvoltage", "cp_infeasible",
                              "protection_soc_empty", "protection_soc_full")
        if name.startswith("protection_soc"):
            which = "0 (fully discharged)" if name.endswith("empty") else "1 (fully charged)"
            msg = (f"A cell reached SOC {which} at t={t:.0f} s before any voltage limit; the run was stopped "
                   "rather than extrapolating the cell tables.")
            log(t, "protection_trip", "error", msg)
            return name, True, "terminated_by_limit", msg
        if name == "cp_infeasible":
            msg = "Constant-power demand exceeds the deliverable power of the pack at this state (infeasible)."
            log(t, "cp_infeasible", "error", msg)
            return name, True, "terminated_by_limit", msg
        if protection:
            lbl = "under-voltage" if "under" in name else "over-voltage"
            who = "BMS" if self.design.bms.enabled else "Solver (no BMS)"
            msg = f"{who} cell {lbl} protection at t={t:.0f} s (limit {self.vmin_prot if 'under' in name else self.vmax_prot} V)."
            log(t, "protection_trip", "error", msg)
            return name, True, "terminated_by_limit", msg
        note = ""
        if name == "cv_cutoff_current" and ctrl.factor < 1:
            note = " (current was limited by BMS derating)"
        log(t, "step_termination", "info", f"Step termination condition met: {name}{note}.")
        return name, False, status, message

    # ------------------------------------------------------------------ metadata
    def _meta(self, status, message, events, steps, arrays, y, T0, wall, n_intervals):
        cm = self.cm
        acc = {n: float(y[self.o_acc + i]) for i, n in enumerate(ACC)}
        Tn = y[self.o_T:self.o_T + self.M]
        dU = float(np.sum(np.where(self.fixed, 0.0, self.C * (Tn - T0))))
        inflow = acc["E_cellheat_J"] + acc["E_link_J"] + acc["E_solar_J"]
        outflow = acc["E_coolant_J"] + acc["E_air_J"] + acc["E_amb_J"] + acc["E_fixed_J"]
        resid = dU - (inflow - outflow)
        scale = max(abs(inflow), abs(outflow), abs(dU), 1.0)
        t = arrays["t"]
        Tmax = arrays["T_cell_max"]
        Tmin = arrays["T_cell_min"]
        spread = Tmax - Tmin
        bms_codes = arrays["bms_state"]
        dt = np.diff(t, prepend=t[0]) if len(t) else np.array([])
        time_in = {s: float(np.sum(dt[bms_codes == c])) for s, c in STATE_CODE.items()}
        charge_steps = [s for s in steps if s["kind"] in ("cccv", "cv") or (s["kind"] == "cc" and s["charge_Ah"] < 0)]
        ocv_E = self._ocv_energy()
        summ = cm.summary
        metrics = {
            "duration_s": float(t[-1]) if len(t) else 0.0,
            "delivered_energy_Wh": acc["E_dis_J"] / 3600.0,
            "accepted_energy_Wh": acc["E_chg_J"] / 3600.0,
            "net_energy_Wh": acc["E_term_J"] / 3600.0,
            "discharged_Ah": float(max(acc["charge_As"], 0.0)) / 3600.0,
            "net_charge_Ah": acc["charge_As"] / 3600.0,
            "T_max_C": float(np.max(Tmax)) - 273.15 if len(t) else None,
            "T_min_C": float(np.min(Tmin)) - 273.15 if len(t) else None,
            "T_spread_max_K": float(np.max(spread)) if len(t) else None,
            "T_final_mean_C": float(arrays["T_cell_mean"][-1]) - 273.15 if len(t) else None,
            "V_cell_min": float(np.min(arrays["V_cell_min"])) if len(t) else None,
            "V_cell_max": float(np.max(arrays["V_cell_max"])) if len(t) else None,
            "V_pack_min": float(np.min(arrays["V_pack"])) if len(t) else None,
            "V_pack_max": float(np.max(arrays["V_pack"])) if len(t) else None,
            "cell_heat_Wh": acc["E_cellheat_J"] / 3600.0,
            "interconnect_loss_Wh": acc["E_link_J"] / 3600.0,
            "lead_loss_Wh": acc["E_lead_J"] / 3600.0,
            "coolant_heat_Wh": acc["E_coolant_J"] / 3600.0,
            "forced_air_heat_Wh": acc["E_air_J"] / 3600.0,
            "ambient_heat_Wh": acc["E_amb_J"] / 3600.0,
            "solar_heat_Wh": acc["E_solar_J"] / 3600.0,
            "auxiliary_energy_Wh": None,
            "auxiliary_energy_note": "Fan/pump electrical power not modelled (no auxiliary power data).",
            "charge_duration_s": float(sum(s["t_end_s"] - s["t_start_s"] for s in charge_steps)) if charge_steps else None,
            "charge_criterion": "; ".join(f"{s['label']} ended by {s['end_reason']}" for s in charge_steps) or None,
            "bms_time_in_state_s": time_in,
            "bms_cutoff": any(e["kind"] == "protection_trip" for e in events),
            "n_warnings": sum(1 for e in events if e["severity"] == "warning"),
            "nominal_energy_Wh": summ.nominal_energy_Wh if summ else None,
            "ocv_energy_Wh_0_100": ocv_E[0],
            "ocv_energy_Wh_10_90": ocv_E[1],
            "mass_kg": summ.total_mass_kg if summ else None,
            "bom_cost": summ.bom_cost if summ else None,
            "currency": summ.currency if summ else None,
            "bounding_box_m": summ.bounding_box_m if summ else None,
            "energy_balance_residual_J": resid,
            "energy_balance_relative": resid / scale,
        }
        return {
            "engine": "pack_network",
            "engine_version": __version__,
            "status": status,
            "message": message,
            "model": {
                "electrical": sorted({("Rint" if not dg["rc"] else "1-RC Thevenin") for dg in self.def_groups}),
                "thermal": f"lumped network, {cm.design.thermal.cell_node_model.replace('_', '-')} cells",
                "n_nodes": self.M, "n_cells": self.N, "n_groups": self.Ns,
            },
            "solver": {**self.settings.model_dump(), "scipy": scipy.__version__, "numpy": np.__version__,
                       "intervals": n_intervals, "wall_time_s": wall},
            "design_hash": cm.design_hash,
            "scenario_hash": cm.scenario_hash,
            "cell_ids": cm.cell_ids,
            "group_ids": cm.group_ids,
            "group_cells": [[cm.cell_ids[i] for i in g] for g in cm.groups],
            "node_ids": [n.id for n in cm.nodes],
            "node_kinds": [n.kind for n in cm.nodes],
            "node_labels": [n.label for n in cm.nodes],
            "cell_node_index": cm.cell_node.tolist(),
            "sensor_ids": [s.id for s in cm.sensors],
            "sensor_attached": [s.attached_to for s in cm.sensors],
            "sensor_used_by_bms": [s.used_by_bms for s in cm.sensors],
            "loop_ids": [lp.plate_id for lp in cm.loops],
            "fan_ids": [f.id for f in cm.fans],
            "events": events,
            "steps": steps,
            "metrics": metrics,
            "parameter_sources": {did: {"name": cd.name, "data_status": cd.data_status,
                                        "sources": [s.model_dump() for s in cd.sources],
                                        "provenance": {k: v.model_dump() for k, v in cd.provenance.items()}}
                                  for did, cd in cm.defs.items() if did in set(cm.cell_def_of)},
            "assumptions": (summ.limitations if summ else []),
            "not_modelled": (summ.not_modelled if summ else []),
            "warnings": [i.model_dump() for i in cm.issues if i.severity != "info"],
            "units": UNITS,
            "seed": self.settings.seed,
            "interpolation_note": "Playback may interpolate linearly between recorded samples only.",
        }

    def _ocv_energy(self):
        out = []
        for lo, hi in ((0.0, 1.0), (0.1, 0.9)):
            s = np.linspace(lo, hi, 101)
            E = 0.0
            for dg in self.def_groups:
                ocv = dg["ocv"](s, np.full_like(s, 298.15))
                E += float(np.trapezoid(ocv, s)) * float(self.cap[dg["idx"]].sum())
            out.append(E)
        return out


UNITS = {
    "t": "s", "I_req": "A", "I_act": "A", "V_pack": "V", "P_pack": "W", "soc": "1", "T": "K", "Q": "W",
    "E": "Wh", "V_cell": "V", "I_cell": "A", "probe": "K",
}


class Recorder:
    def __init__(self, solver: PackNetworkSolver):
        self.s = solver
        self.rows: dict[str, list] = {k: [] for k in (
            "t", "I_req", "I_act", "V_pack", "P_pack", "soc_mean", "soc_min", "soc_max", "T_cell_max", "T_cell_min",
            "T_cell_mean", "V_cell_min", "V_cell_max", "Q_gen", "Q_coolant", "Q_air", "T_ambient", "bms_state",
            "derate", "step_index", "E_delivered_Wh", "E_net_Wh", "charge_Ah")}
        self.cell_T, self.cell_soc, self.cell_I, self.cell_V, self.cell_Q = [], [], [], [], []
        self.node_T, self.group_V, self.probe_true, self.probe_meas = [], [], [], []
        self.loop_out, self.fan_out = [], []
        self.last_t = -1.0

    def sample(self, t, y, ctrl, step_index, bms_state, factor, I_req, meas, force=False):
        if t <= self.last_t + 1e-9:
            if not force or t < self.last_t - 1e-9:
                return
            # replace the last sample at the same time (event/step boundary state is authoritative)
            for v in self.rows.values():
                v.pop()
            for arr in (self.cell_T, self.cell_soc, self.cell_I, self.cell_V, self.cell_Q, self.node_T, self.group_V,
                        self.probe_true, self.probe_meas, self.loop_out, self.fan_out):
                arr.pop()
        s = self.s
        s._cache_key = None
        ev = s.evaluate(t, y, ctrl)
        T = ev["T"]
        Tc = ev["Tc"]
        a = s.o_acc
        r = self.rows
        r["t"].append(t)
        r["I_req"].append(I_req)
        r["I_act"].append(ev["I"])
        r["V_pack"].append(ev["Vpack"])
        r["P_pack"].append(ev["Vpack"] * ev["I"])
        r["soc_mean"].append(float(ev["soc"].mean()))
        r["soc_min"].append(float(ev["soc"].min()))
        r["soc_max"].append(float(ev["soc"].max()))
        r["T_cell_max"].append(float(Tc.max()))
        r["T_cell_min"].append(float(Tc.min()))
        r["T_cell_mean"].append(float(Tc.mean()))
        r["V_cell_min"].append(float(ev["Vcell"].min()))
        r["V_cell_max"].append(float(ev["Vcell"].max()))
        qc = ev["q_cell"] + ev["q_link_cells"]
        r["Q_gen"].append(float(qc.sum()))
        Ta = s.ambient(t)
        qcool, louts = 0.0, []
        for lp in s.cm.loops:
            if s.loop_on[lp.plate_id] and lp.m_dot > 0:
                mcp = lp.m_dot * lp.cp
                q = (1 - math.exp(-lp.UA / mcp)) * mcp * (T[lp.node] - lp.T_in)
                qcool += q
                louts.append(lp.T_in + q / mcp)
            else:
                louts.append(float("nan"))
        r["Q_coolant"].append(qcool)
        qair, fouts = 0.0, []
        for f in s.cm.fans:
            if s.fan_on[f.id]:
                Tin = Ta
                for nidx, hA in f.bands:
                    qb = float((hA * (T[nidx] - Tin)).sum())
                    qair += qb
                    Tin += qb / (f.m_dot * f.cp)
                fouts.append(Tin)
            else:
                fouts.append(float("nan"))
        r["Q_air"].append(qair)
        r["T_ambient"].append(Ta)
        r["bms_state"].append(STATE_CODE.get(bms_state, 0))
        r["derate"].append(factor)
        r["step_index"].append(step_index)
        r["E_delivered_Wh"].append(float(y[a + A_IDX["E_dis_J"]]) / 3600.0)
        r["E_net_Wh"].append(float(y[a + A_IDX["E_term_J"]]) / 3600.0)
        r["charge_Ah"].append(float(y[a + A_IDX["charge_As"]]) / 3600.0)
        self.cell_T.append(Tc.copy())
        self.cell_soc.append(ev["soc"].copy())
        self.cell_I.append(ev["Ic"].copy())
        self.cell_V.append(ev["Vcell"].copy())
        self.cell_Q.append(qc.copy())
        self.node_T.append(T.copy())
        self.group_V.append(ev["Vk"].copy())
        self.probe_true.append([T[sm.node] for sm in s.cm.sensors])
        self.probe_meas.append([meas.get(sm.id, float("nan")) for sm in s.cm.sensors])
        self.loop_out.append(louts)
        self.fan_out.append(fouts)
        self.last_t = t

    def arrays(self) -> dict[str, np.ndarray]:
        out = {k: np.asarray(v, dtype=float) for k, v in self.rows.items()}
        out["bms_state"] = out["bms_state"].astype(np.int8)
        out["step_index"] = out["step_index"].astype(np.int32)
        f32 = np.float32
        n = len(self.rows["t"])
        out["cell_T"] = np.asarray(self.cell_T, f32).reshape(n, -1)
        out["cell_soc"] = np.asarray(self.cell_soc, f32).reshape(n, -1)
        out["cell_I"] = np.asarray(self.cell_I, f32).reshape(n, -1)
        out["cell_V"] = np.asarray(self.cell_V, f32).reshape(n, -1)
        out["cell_Q"] = np.asarray(self.cell_Q, f32).reshape(n, -1)
        out["node_T"] = np.asarray(self.node_T, f32).reshape(n, -1)
        out["group_V"] = np.asarray(self.group_V, f32).reshape(n, -1)
        out["probe_true"] = np.asarray(self.probe_true, f32).reshape(n, -1)
        out["probe_meas"] = np.asarray(self.probe_meas, f32).reshape(n, -1)
        out["loop_outlet_T"] = np.asarray(self.loop_out, f32).reshape(n, -1)
        out["fan_outlet_T"] = np.asarray(self.fan_out, f32).reshape(n, -1)
        return out


def run_pack_network(cm: CompiledModel, progress=None, cancel_check=None) -> SolverResult:
    return PackNetworkSolver(cm, progress, cancel_check).run()
