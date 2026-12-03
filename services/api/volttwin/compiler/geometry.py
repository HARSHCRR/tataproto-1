"""Geometric primitives, polygon utilities and contact geometry.

All geometry is axis-aligned after rotation snapping. A component whose rotation is not a multiple of
90 degrees is represented by a conservative axis-aligned bounding box (AABB) for collision checks and
gets NO automatic thermal contacts (recorded as a limitation).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

TOL = 1e-5  # 0.01 mm geometric tolerance


def rotation_matrix(rx: float, ry: float, rz: float) -> np.ndarray:
    """Intrinsic XYZ Euler rotation matrix (matches three.js Euler order 'XYZ')."""
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rx @ Ry @ Rz


def is_axis_aligned(R: np.ndarray, tol: float = 1e-6) -> bool:
    a = np.abs(R)
    return bool(np.all((a < tol) | (np.abs(a - 1) < tol)))


@dataclass
class Prim:
    """Axis-aligned primitive: a box, or a cylinder whose axis is one of the coordinate axes."""

    id: str
    kind: str  # "box" | "cyl"
    center: np.ndarray
    half: np.ndarray  # AABB half extents
    axis: int = 2  # cylinder axis index
    radius: float = 0.0
    length: float = 0.0  # cylinder length along axis
    aligned: bool = True
    plus_dir: np.ndarray = field(default_factory=lambda: np.array([0.0, 0.0, 1.0]))  # +terminal direction

    @property
    def lo(self) -> np.ndarray:
        return self.center - self.half

    @property
    def hi(self) -> np.ndarray:
        return self.center + self.half

    def surface_area(self) -> float:
        if self.kind == "cyl":
            return 2 * math.pi * self.radius * self.length + 2 * math.pi * self.radius**2
        e = 2 * self.half
        return 2 * (e[0] * e[1] + e[1] * e[2] + e[0] * e[2])

    def volume(self) -> float:
        if self.kind == "cyl":
            return math.pi * self.radius**2 * self.length
        return float(np.prod(2 * self.half))


def cell_prim(cid: str, geom, position, rotation, polarity: str) -> Prim:
    R = rotation_matrix(*rotation)
    aligned = is_axis_aligned(R)
    c = np.array(position, dtype=float)
    up = R @ np.array([0.0, 0.0, 1.0])
    plus = up if polarity == "up" else -up
    if geom.shape == "cylindrical":
        r, L = geom.diameter / 2, geom.height
        if aligned:
            axis = int(np.argmax(np.abs(up)))
            half = np.full(3, r)
            half[axis] = L / 2
            return Prim(cid, "cyl", c, half, axis=axis, radius=r, length=L, aligned=True, plus_dir=np.round(plus))
        local_half = np.array([r, r, L / 2])
    elif geom.shape == "prismatic":
        local_half = np.array([geom.width, geom.depth, geom.height]) / 2
    else:
        local_half = np.array([geom.width, geom.thickness, geom.height]) / 2
    half = np.abs(R) @ local_half  # exact for aligned R, conservative AABB otherwise
    return Prim(cid, "box", c, half, aligned=aligned, plus_dir=np.round(plus) if aligned else plus)


def box_prim(cid: str, size, position, rotation) -> Prim:
    R = rotation_matrix(*rotation)
    half = np.abs(R) @ (np.array(size, dtype=float) / 2)
    return Prim(cid, "box", np.array(position, dtype=float), half, aligned=is_axis_aligned(R))


# ---------------------------------------------------------------------------
# Polygon utilities (XY plane)
# ---------------------------------------------------------------------------


def polygon_area(poly: list[list[float]]) -> float:
    a = 0.0
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return a / 2


def _seg_intersect(p1, p2, p3, p4) -> bool:
    def orient(a, b, c):
        v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        return 0 if abs(v) < 1e-14 else (1 if v > 0 else -1)

    def on_seg(a, b, c):
        return min(a[0], b[0]) - 1e-12 <= c[0] <= max(a[0], b[0]) + 1e-12 and min(a[1], b[1]) - 1e-12 <= c[1] <= max(a[1], b[1]) + 1e-12

    o1, o2, o3, o4 = orient(p1, p2, p3), orient(p1, p2, p4), orient(p3, p4, p1), orient(p3, p4, p2)
    if o1 != o2 and o3 != o4:
        return True
    if o1 == 0 and on_seg(p1, p2, p3):
        return True
    if o2 == 0 and on_seg(p1, p2, p4):
        return True
    if o3 == 0 and on_seg(p3, p4, p1):
        return True
    if o4 == 0 and on_seg(p3, p4, p2):
        return True
    return False


def polygon_problems(poly: list[list[float]]) -> list[str]:
    problems = []
    n = len(poly)
    if n < 3:
        return ["polygon needs at least 3 vertices"]
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        if math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6:
            problems.append(f"edge {i} has zero length")
    for i in range(n):
        for j in range(i + 1, n):
            if j == i + 1 or (i == 0 and j == n - 1):
                continue
            if _seg_intersect(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n]):
                problems.append(f"edges {i} and {j} intersect (self-intersecting polygon)")
    if abs(polygon_area(poly)) < 1e-8:
        problems.append("polygon has zero area")
    return problems


def point_in_polygon(x: float, y: float, poly) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y):
            xint = (xj - xi) * (y - yi) / (yj - yi) + xi
            if x < xint:
                inside = not inside
        j = i
    return inside


def point_seg_dist(px, py, ax, ay, bx, by) -> tuple[float, float]:
    """Distance from point to segment and the projection parameter t in [0,1]."""
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
    qx, qy = ax + t * dx, ay + t * dy
    return math.hypot(px - qx, py - qy), t


def rect_seg_dist(lo, hi, a, b) -> float:
    """Minimum distance between an axis-aligned rectangle [lo,hi] (2D) and a segment a-b."""
    corners = [(lo[0], lo[1]), (hi[0], lo[1]), (hi[0], hi[1]), (lo[0], hi[1])]
    # intersection test
    for i in range(4):
        if _seg_intersect(corners[i], corners[(i + 1) % 4], a, b):
            return 0.0
    if lo[0] <= a[0] <= hi[0] and lo[1] <= a[1] <= hi[1]:
        return 0.0
    d = min(point_seg_dist(c[0], c[1], a[0], a[1], b[0], b[1])[0] for c in corners)
    for p in (a, b):
        cx = min(max(p[0], lo[0]), hi[0])
        cy = min(max(p[1], lo[1]), hi[1])
        d = min(d, math.hypot(p[0] - cx, p[1] - cy))
    return d


# ---------------------------------------------------------------------------
# Pairwise geometry between primitives
# ---------------------------------------------------------------------------


def aabb_overlap(a: Prim, b: Prim, tol: float = TOL) -> np.ndarray:
    """Per-axis overlap length (negative = separation)."""
    return np.minimum(a.hi, b.hi) - np.maximum(a.lo, b.lo)


def overlaps(a: Prim, b: Prim, tol: float = TOL) -> bool:
    ov = aabb_overlap(a, b)
    if np.any(ov <= tol):
        return False
    if a.kind == "cyl" and b.kind == "cyl" and a.aligned and b.aligned and a.axis == b.axis:
        ax = a.axis
        others = [i for i in range(3) if i != ax]
        d = float(np.linalg.norm((a.center - b.center)[others]))
        return d < a.radius + b.radius - tol
    if a.kind == "cyl" and b.kind == "box" and a.aligned and b.aligned:
        return _cyl_box_overlap(a, b, tol)
    if b.kind == "cyl" and a.kind == "box" and a.aligned and b.aligned:
        return _cyl_box_overlap(b, a, tol)
    return True  # boxes, or conservative AABB for non-aligned / crossed cylinders


def _cyl_box_overlap(c: Prim, b: Prim, tol: float) -> bool:
    ax = c.axis
    others = [i for i in range(3) if i != ax]
    # closest point on box cross-section to cylinder axis
    p = c.center[others]
    q = np.clip(p, b.lo[others], b.hi[others])
    return float(np.linalg.norm(p - q)) < c.radius - tol


@dataclass
class Contact:
    a: str
    b: str
    kind: str  # cyl_cyl, face, cyl_plane, end_face
    gap: float
    area: float  # face area (m2) or 0 for line-type
    length: float  # overlap length for cylinder line-type contacts
    shading_a: float  # fraction of a's exposed area this contact blocks (before exp decay)
    shading_b: float
    normal_axis: int = -1
    radius: float = 0.0  # for cylinder-type shape factors
    radius2: float = 0.0


def circle_rect_overlap_area(cx, cy, r, lo, hi, n: int = 24) -> float:
    """Area of a circle intersected with an axis-aligned rectangle (grid quadrature)."""
    if cx - r >= lo[0] and cx + r <= hi[0] and cy - r >= lo[1] and cy + r <= hi[1]:
        return math.pi * r * r
    xs = cx - r + (np.arange(n) + 0.5) * (2 * r / n)
    X, Y = np.meshgrid(xs, cy - r + (np.arange(n) + 0.5) * (2 * r / n))
    inside_c = (X - cx) ** 2 + (Y - cy) ** 2 <= r * r
    inside_r = (X >= lo[0]) & (X <= hi[0]) & (Y >= lo[1]) & (Y <= hi[1])
    cell = (2 * r / n) ** 2
    return float(np.count_nonzero(inside_c & inside_r)) * cell


def contact_between(a: Prim, b: Prim, max_gap: float) -> Contact | None:
    """Geometric contact/proximity between two aligned primitives, or None.

    Returns gap (>=0) and the relevant area/length for conduction through an interstitial medium.
    """
    if not (a.aligned and b.aligned):
        return None
    ov = aabb_overlap(a, b)
    # cylinder–cylinder, parallel axes
    if a.kind == "cyl" and b.kind == "cyl":
        if a.axis != b.axis:
            return None
        ax = a.axis
        L = float(ov[ax])
        if L <= TOL:
            return None
        others = [i for i in range(3) if i != ax]
        d = float(np.linalg.norm((a.center - b.center)[others]))
        gap = d - a.radius - b.radius
        if gap > max_gap or gap < -TOL:
            return None
        sa = (2 * math.asin(min(1.0, b.radius / max(d, 1e-9))) / (2 * math.pi)) * (L / a.length)
        sb = (2 * math.asin(min(1.0, a.radius / max(d, 1e-9))) / (2 * math.pi)) * (L / b.length)
        return Contact(a.id, b.id, "cyl_cyl", max(gap, 0.0), 0.0, L, sa, sb, ax, a.radius, b.radius)
    if a.kind == "cyl" or b.kind == "cyl":
        c, bx = (a, b) if a.kind == "cyl" else (b, a)
        res = _cyl_box_contact(c, bx, max_gap)
        if res is None:
            return None
        if c is b:  # restore order a,b
            res = Contact(a.id, b.id, res.kind, res.gap, res.area, res.length, res.shading_b, res.shading_a,
                          res.normal_axis, res.radius, res.radius2)
        return res
    # box–box: exactly one separating axis with small gap and positive overlap on the other two
    sep_axes = [i for i in range(3) if ov[i] <= TOL]
    if len(sep_axes) != 1:
        return None
    n = sep_axes[0]
    gap = -float(ov[n])
    if gap > max_gap:
        return None
    others = [i for i in range(3) if i != n]
    area = float(ov[others[0]] * ov[others[1]])
    if area <= 0:
        return None
    fa = area / a.surface_area()
    fb = area / b.surface_area()
    return Contact(a.id, b.id, "face", max(gap, 0.0), area, 0.0, fa, fb, n)


def _cyl_box_contact(c: Prim, b: Prim, max_gap: float) -> Contact | None:
    ax = c.axis
    ov = aabb_overlap(c, b)
    others = [i for i in range(3) if i != ax]
    # End-face contact: separation along the cylinder axis
    if ov[ax] <= TOL and all(ov[i] > TOL for i in others):
        gap = -float(ov[ax])
        if gap > max_gap:
            return None
        lo2, hi2 = b.lo[others], b.hi[others]
        area = circle_rect_overlap_area(c.center[others[0]], c.center[others[1]], c.radius, lo2, hi2)
        if area <= 0:
            return None
        return Contact(c.id, b.id, "end_face", max(gap, 0.0), area, 0.0, area / c.surface_area(),
                       area / b.surface_area(), ax, c.radius)
    # Lateral contact against a box face parallel to the cylinder axis
    if ov[ax] <= TOL:
        return None
    L = float(ov[ax])
    for n in others:
        m = [i for i in others if i != n][0]
        # box face perpendicular to n; cylinder centre must project inside the face along m
        if not (b.lo[m] - TOL <= c.center[m] <= b.hi[m] + TOL):
            continue
        if c.center[n] <= b.lo[n]:
            gap = b.lo[n] - c.center[n] - c.radius
        elif c.center[n] >= b.hi[n]:
            gap = c.center[n] - b.hi[n] - c.radius
        else:
            continue
        if -TOL <= gap <= max_gap:
            shade_c = 0.25 * (L / c.length)
            return Contact(c.id, b.id, "cyl_plane", max(gap, 0.0), 0.0, L, shade_c,
                           (2 * c.radius * L) / b.surface_area(), n, c.radius)
    return None


def conductance(ct: Contact, k_medium: float, min_gap: float, contact_R: float) -> float:
    """Conductance (W/K) across an interstitial medium for a geometric contact.

    * cyl_cyl: conduction shape factor between parallel cylinders S = 2*pi*L / acosh((d^2-r1^2-r2^2)/(2 r1 r2))
    * cyl_plane: S = 2*pi*L / acosh(D/r), D = r + gap
    * face / end_face: G = A / (gap/k + R''_contact) ; touching faces (gap ~ 0) use R''_contact.
    Gaps below min_gap are clamped to min_gap for the shape-factor formulas (finite line contact).
    """
    if ct.kind == "cyl_cyl":
        g = max(ct.gap, min_gap)
        d = ct.radius + ct.radius2 + g
        arg = (d * d - ct.radius**2 - ct.radius2**2) / (2 * ct.radius * ct.radius2)
        return k_medium * 2 * math.pi * ct.length / math.acosh(max(arg, 1 + 1e-12))
    if ct.kind == "cyl_plane":
        g = max(ct.gap, min_gap)
        return k_medium * 2 * math.pi * ct.length / math.acosh((ct.radius + g) / ct.radius)
    # planar
    if ct.gap <= 1e-5:
        r = contact_R if contact_R > 0 else min_gap / k_medium
        return ct.area / r
    return ct.area * k_medium / ct.gap


class SpatialHash:
    def __init__(self, prims: list[Prim], cell: float):
        self.cell = max(cell, 1e-3)
        self.prims = prims
        self.grid: dict[tuple[int, int, int], list[int]] = {}
        for idx, p in enumerate(prims):
            for key in self._keys(p.lo, p.hi):
                self.grid.setdefault(key, []).append(idx)

    def _keys(self, lo, hi):
        a = np.floor(lo / self.cell).astype(int)
        b = np.floor(hi / self.cell).astype(int)
        for i in range(a[0], b[0] + 1):
            for j in range(a[1], b[1] + 1):
                for k in range(a[2], b[2] + 1):
                    yield (i, j, k)

    def candidate_pairs(self, pad: float) -> set[tuple[int, int]]:
        pairs: set[tuple[int, int]] = set()
        for idx, p in enumerate(self.prims):
            for key in self._keys(p.lo - pad, p.hi + pad):
                for j in self.grid.get(key, ()):
                    if j > idx:
                        pairs.add((idx, j))
        return pairs
