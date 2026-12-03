"""Sampled BMS state machine: normal / warning / derating / cutoff / recovery with hysteresis.

The BMS acts only on the temperatures it can measure (selected probes, or — if configured — every
modelled cell temperature, disclosed as 'ideal sensing'). Charge and discharge use separate thresholds.
Requested current and actual current are tracked separately by the solver.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from ..domain.schemas import BMSConfig

STATES = ["normal", "warning", "derating", "cutoff", "recovery"]
STATE_CODE = {s: i for i, s in enumerate(STATES)}


@dataclass
class BMSDecision:
    factor: float
    allowed: bool
    state: str


@dataclass
class BMS:
    cfg: BMSConfig
    state: str = "normal"
    events: list[tuple[str, str, str]] = field(default_factory=list)  # (severity, kind, message)
    cutoff_reason: str | None = None

    def _set(self, new: str, msg: str, severity: str = "info"):
        if new != self.state:
            self.events.append((severity, f"bms_{new}", f"BMS {self.state} → {new}: {msg}"))
            self.state = new

    def update(self, direction: str, T_hi: float | None, T_lo: float | None) -> BMSDecision:
        """direction: 'charge' | 'discharge' | 'rest'. Temperatures in K (None = no measurement)."""
        cfg = self.cfg
        if not cfg.enabled:
            return BMSDecision(1.0, True, "normal")
        if T_hi is None or T_lo is None:
            return BMSDecision(1.0, True, self.state)
        th = cfg.charge if direction == "charge" else cfg.discharge
        h = cfg.hysteresis_K
        C = lambda k: f"{k - 273.15:.1f} °C"  # noqa: E731

        if self.state == "cutoff":
            if direction == "rest":
                return BMSDecision(0.0, True, self.state)
            low_block = T_lo < th.T_min_K + h
            if T_hi <= th.T_cutoff_K - h and not low_block:
                self._set("recovery", f"max probe {C(T_hi)} ≤ cutoff − hysteresis", "info")
            else:
                return BMSDecision(0.0, False, self.state)
        if direction != "rest" and T_lo < th.T_min_K:
            self.cutoff_reason = f"{direction} blocked: min probe {C(T_lo)} below {direction} minimum {C(th.T_min_K)}"
            self._set("cutoff", self.cutoff_reason, "error")
            return BMSDecision(0.0, False, self.state)
        if T_hi >= th.T_cutoff_K:
            self.cutoff_reason = f"max probe {C(T_hi)} ≥ {direction} cutoff {C(th.T_cutoff_K)}"
            self._set("cutoff", self.cutoff_reason, "error")
            return BMSDecision(0.0, False, self.state)
        if self.state == "recovery":
            if T_hi <= th.T_warn_K - h:
                self._set("normal", f"max probe {C(T_hi)} ≤ warning − hysteresis")
            else:
                return BMSDecision(cfg.derate_min_factor, True, self.state)
        span = max(th.T_cutoff_K - th.T_derate_K, 1e-6)
        if self.state in ("normal", "warning"):
            if T_hi >= th.T_derate_K:
                self._set("derating", f"max probe {C(T_hi)} ≥ derate threshold {C(th.T_derate_K)}", "warning")
            elif self.state == "normal" and T_hi >= th.T_warn_K:
                self._set("warning", f"max probe {C(T_hi)} ≥ warning threshold {C(th.T_warn_K)}", "warning")
            elif self.state == "warning" and T_hi < th.T_warn_K - h:
                self._set("normal", f"max probe {C(T_hi)} < warning − hysteresis")
        elif self.state == "derating":
            if T_hi < th.T_derate_K - h:
                self._set("warning", f"max probe {C(T_hi)} < derate − hysteresis")
        if self.state == "derating":
            frac = min(max((T_hi - th.T_derate_K) / span, 0.0), 1.0)
            return BMSDecision(1.0 - (1.0 - cfg.derate_min_factor) * frac, True, self.state)
        return BMSDecision(1.0, True, self.state)
