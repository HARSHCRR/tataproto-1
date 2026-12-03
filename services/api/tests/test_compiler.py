"""Geometry, topology and model-compilation validation."""

from __future__ import annotations

import math

from volttwin.builders import grid_design, scenario
from volttwin.compiler.compile import compile_design
from volttwin.compiler.geometry import polygon_problems
from volttwin.domain.schemas import EnclosureComponent

REST = scenario([{"id": "r", "kind": "rest", "duration_s": 10}])


def codes(cm):
    return {i.code for i in cm.issues}


def test_valid_grid_compiles():
    cm = compile_design(grid_design(series=4, parallel=3, enclosure=True, plate="liquid"), REST)
    assert cm.ok, [i.message for i in cm.issues if i.severity == "error"]
    assert cm.summary.n_cells == 12 and cm.summary.n_thermal_nodes > 12
    assert cm.summary.min_cell_gap_m is not None and cm.summary.min_cell_gap_m >= 0


def test_self_intersecting_polygon_rejected():
    assert polygon_problems([[0, 0], [1, 1], [1, 0], [0, 1]])
    assert not polygon_problems([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]])  # L-shape


def test_l_shape_enclosure_containment():
    d = grid_design(series=2, parallel=2, gap=0.004)
    cells = [c for c in d.components if c.type == "cell"]
    xs = [c.position[0] for c in cells]
    ys = [c.position[1] for c in cells]
    x0, x1, y0, y1 = min(xs) - 0.02, max(xs) + 0.02, min(ys) - 0.02, max(ys) + 0.02
    # L-shape whose notch removes the +x,+y corner -> the cell in that corner is outside
    xm, ym = (x0 + x1) / 2, (y0 + y1) / 2
    fp = [[x0, y0], [x1, y0], [x1, ym], [xm, ym], [xm, y1], [x0, y1]]
    d.components.append(EnclosureComponent(id="enc", name="L", shape="l_shape", footprint=fp, base_z=-0.003,
                                           height=0.09, wall_thickness=0.002, material_id="abs"))
    cm = compile_design(d, REST)
    bad = [i for i in cm.issues if i.code == "E_OUTSIDE_ENCLOSURE"]
    assert len(bad) == 1
    corner = max(cells, key=lambda c: c.position[0] + c.position[1])
    assert bad[0].component_ids == [corner.id]


def test_overlap_unassigned_duplicate_polarity_errors():
    d = grid_design(series=2, parallel=2)
    d.components[1].position = list(d.components[0].position)
    assert "E_OVERLAP" in codes(compile_design(d, REST))
    d = grid_design(series=2, parallel=2)
    d.electrical.groups[0].cell_ids.pop()
    assert "E_UNASSIGNED_CELL" in codes(compile_design(d, REST))
    d = grid_design(series=2, parallel=2)
    d.electrical.groups[1].cell_ids.append(d.electrical.groups[0].cell_ids[0])
    assert "E_DUPLICATE_MEMBERSHIP" in codes(compile_design(d, REST))
    d = grid_design(series=2, parallel=2)
    d.components[0].polarity = "down"
    assert "E_REVERSED_POLARITY" in codes(compile_design(d, REST))


def test_mixed_chemistry_group_rejected():
    from volttwin import data
    d = grid_design(series=1, parallel=2)
    lfp = data.cells()["demo-26650-lfp"]
    d.cell_definitions.append(lfp)
    d.components[1].cell_def_id = lfp.id
    d.components[1].position[0] += 0.01
    assert "E_MIXED_CHEMISTRY" in codes(compile_design(d, REST))


def test_prismatic_stack_face_contacts_and_pouch():
    d = grid_design(cell_id="demo-pris-lfp-50", series=4, parallel=1, gap=0.0)
    cm = compile_design(d, REST)
    assert cm.ok
    faces = [i for i in cm.interfaces if i["kind"] == "face"]
    assert len(faces) == 3  # stacked faces touch -> contact-resistance conduction
    g = d.cell_definitions[0].geometry
    assert math.isclose(faces[0]["area_m2"], g.width * g.height, rel_tol=1e-6)
    cm2 = compile_design(grid_design(cell_id="demo-pouch-nmc-20", series=3, parallel=2, gap=0.001), REST)
    assert cm2.ok and any(i["kind"] == "face" for i in cm2.interfaces)


def test_non_axis_aligned_rotation_is_conservative():
    d = grid_design(series=1, parallel=2, gap=0.01)
    d.components[0].rotation = [0.3, 0.0, 0.0]
    cm = compile_design(d, REST)
    assert "W_NON_AXIS_ALIGNED" in codes(cm)
    assert not any(d.components[0].id in (i["a"], i["b"]) for i in cm.interfaces)


def test_spacing_changes_thermal_coupling():
    g = [compile_design(grid_design(series=1, parallel=2, gap=gap, sensors=False), REST) for gap in (0.0005, 0.003)]
    G = [sum(i["G_W_K"] for i in cm.interfaces if i["kind"] == "cyl_cyl") for cm in g]
    assert G[0] > G[1] > 0
    far = compile_design(grid_design(series=1, parallel=2, gap=0.02, sensors=False), REST)
    assert not any(i["kind"] == "cyl_cyl" for i in far.interfaces)  # no conduction across large air gaps


def test_event_target_validation():
    d = grid_design(series=1, parallel=2)
    sc = scenario([{"id": "r", "kind": "rest", "duration_s": 10}],
                  events=[{"id": "e", "t_s": 5, "kind": "fan_failure"}])
    assert "E_EVENT_TARGET" in codes(compile_design(d, sc))


def test_bms_probe_disclosure():
    d = grid_design(series=1, parallel=2, sensors=False)
    assert "W_BMS_NO_PROBES" in codes(compile_design(d, REST))
