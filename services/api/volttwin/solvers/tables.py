"""Vectorised lookup tables with clamping and explicit extrapolation flags."""

from __future__ import annotations

import numpy as np

from ..domain.schemas import Table1D, Table2D


class Lookup:
    """f(soc, T) for a group of cells. 1D tables ignore T. Out-of-range inputs are clamped and counted."""

    def __init__(self, table: Table1D | Table2D, name: str):
        self.name = name
        if isinstance(table, Table1D):
            self.is2d = False
            self.x = np.asarray(table.x, float)
            self.v = np.asarray(table.y, float)
            self.T = None
        else:
            self.is2d = len(table.temperature_K) > 1
            self.x = np.asarray(table.soc, float)
            self.T = np.asarray(table.temperature_K, float)
            vals = np.asarray(table.values, float)
            self.v = vals if self.is2d else vals[:, 0]
        self.soc_range = (float(self.x[0]), float(self.x[-1]))
        self.T_range = (float(self.T[0]), float(self.T[-1])) if self.T is not None and self.is2d else None

    def __call__(self, soc: np.ndarray, T: np.ndarray) -> np.ndarray:
        x = np.minimum(np.maximum(soc, self.x[0]), self.x[-1])
        if not self.is2d:
            return np.interp(x, self.x, self.v)
        Tc = np.minimum(np.maximum(T, self.T[0]), self.T[-1])
        i = np.minimum(np.maximum(np.searchsorted(self.x, x) - 1, 0), len(self.x) - 2)
        j = np.minimum(np.maximum(np.searchsorted(self.T, Tc) - 1, 0), len(self.T) - 2)
        x0, x1 = self.x[i], self.x[i + 1]
        T0, T1 = self.T[j], self.T[j + 1]
        fx = (x - x0) / (x1 - x0)
        fT = (Tc - T0) / (T1 - T0)
        v = self.v
        return ((1 - fx) * (1 - fT) * v[i, j] + fx * (1 - fT) * v[i + 1, j]
                + (1 - fx) * fT * v[i, j + 1] + fx * fT * v[i + 1, j + 1])

    def out_of_range(self, soc: np.ndarray, T: np.ndarray) -> tuple[bool, bool]:
        s_out = bool(np.any(soc < self.soc_range[0] - 1e-9) or np.any(soc > self.soc_range[1] + 1e-9))
        t_out = False
        if self.T_range is not None:
            t_out = bool(np.any(T < self.T_range[0] - 1e-9) or np.any(T > self.T_range[1] + 1e-9))
        return s_out, t_out
