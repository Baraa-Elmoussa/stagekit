"""Rigid poses: normalisation, screw interpolation, magnification (stagekit.scene.poses)."""

import json

import numpy as np
import pytest

import make_fixtures
from conftest import FIXTURES
from stagekit import Time
from stagekit import Track
from stagekit.scene import frame_matrix
from stagekit.scene import magnify
from stagekit.scene import poses_array
from stagekit.scene import scale_poses
from stagekit.scene import screw_interpolate
from stagekit.scene import screw_parameters
from stagekit.scene.poses import ANGLE_TOLERANCE

rotation_about_axis = make_fixtures.rotation_about_axis
RNG = np.random.default_rng(3)


def random_pose(rng=RNG):
    m = rotation_about_axis(rng.normal(size=3), rng.normal(size=3), rng.uniform(0, np.pi))
    m[:3, 3] += rng.normal(size=3)
    return m


def test_rocking_block_keeps_its_hinge_still():
    # a unit block tipping over its edge from (1, 0, 0) to (1, 1, 0): 90 degrees about +y
    b = rotation_about_axis((1, 0, 0), (0, 1, 0), np.pi / 2)
    hinge = np.array([[1, 0, 0, 1], [1, 1, 0, 1]], dtype=float)
    corner = np.array([0, 0, 1, 1.0])
    radius = np.linalg.norm(corner[:3] - hinge[0, :3])
    for u in np.linspace(0, 1, 21):
        m = screw_interpolate(np.eye(4), b, u)
        assert np.allclose(hinge @ m.T, hinge, atol=1e-12), u
        moved = m @ corner
        assert np.isclose(np.linalg.norm(moved[:3] - hinge[0, :3]), radius)  # on a circle about the hinge
    assert np.allclose(screw_interpolate(np.eye(4), b, 0.5) @ corner, [1, 0, np.sqrt(2), 1])  # over the top


def test_end_points_and_vectorisation():
    a = np.stack([random_pose() for _ in range(50)])
    b = np.stack([random_pose() for _ in range(50)])
    assert np.allclose(screw_interpolate(a, b, 0.0), a, atol=1e-12)
    assert np.allclose(screw_interpolate(a, b, 1.0), b, atol=1e-9)
    batch = screw_interpolate(a, b, 0.3)
    single = np.stack([screw_interpolate(a[i], b[i], 0.3) for i in range(50)])
    assert np.allclose(batch, single, atol=1e-14)
    # u broadcasts over the leading axes
    path = screw_interpolate(a[0], b[0], np.linspace(0, 1, 5))
    assert path.shape == (5, 4, 4) and np.allclose(path[2], screw_interpolate(a[0], b[0], 0.5))
    # every interpolated pose is rigid
    r = batch[:, :3, :3]
    assert np.allclose(np.einsum("nki,nkj->nij", r, r), np.eye(3), atol=1e-12)


def test_constant_screw_speed():
    """Equal steps of u are equal steps along the screw: interpolating halfway twice is the same."""
    a, b = random_pose(), random_pose()
    half = screw_interpolate(a, b, 0.5)
    assert np.allclose(screw_interpolate(half, b, 0.5), screw_interpolate(a, b, 0.75), atol=1e-9)
    assert np.allclose(screw_interpolate(a, half, 2.0), b, atol=1e-9)


def test_translation_falls_back_to_linear():
    a = random_pose()
    b = a.copy()
    b[:3, 3] += [1.0, -2.0, 0.5]
    m = screw_interpolate(a, b, 0.25)
    assert np.allclose(m[:3, :3], a[:3, :3]) and np.allclose(m[:3, 3], a[:3, 3] + 0.25 * np.array([1, -2, 0.5]))
    tiny = rotation_about_axis((0, 0, 0), (0, 0, 1), ANGLE_TOLERANCE / 10) @ b
    assert np.allclose(screw_interpolate(a, tiny, 0.5), screw_interpolate(a, b, 0.5), atol=1e-9)
    # just above the tolerance the screw formula is used and agrees with the linear limit
    small = rotation_about_axis((3, 0, 0), (0, 0, 1), 1e-8) @ b
    assert np.allclose(screw_interpolate(a, small, 0.5), screw_interpolate(a, b, 0.5), atol=1e-6)


@pytest.mark.parametrize("angle", [np.pi, np.pi - 1e-12, np.pi - 1e-6, np.radians(179.9)])
def test_rotation_near_pi(angle):
    b = rotation_about_axis((0.3, 1, 0), (0.2, 0.5, 1), angle)
    path = screw_interpolate(np.eye(4), b, np.linspace(0, 1, 11))
    assert np.all(np.isfinite(path))
    assert np.allclose(path[-1], b, atol=1e-9)
    axis, point, theta, slide = screw_parameters(np.eye(4), b)
    assert np.all(np.isfinite(axis)) and np.isclose(theta, angle)
    exact = np.diag([1.0, -1.0, -1.0, 1.0])
    half = screw_interpolate(np.eye(4), exact, 0.5)
    assert np.allclose(half[:3, :3], rotation_about_axis((0, 0, 0), (1, 0, 0), np.pi / 2)[:3, :3])


def test_screw_parameters():
    b = rotation_about_axis((1, 2, 3), (1, 1, 1), np.pi / 3)
    b[:3, 3] += 0.5 * np.ones(3) / np.sqrt(3)
    axis, point, angle, slide = screw_parameters(np.eye(4), b)
    assert np.allclose(axis, np.ones(3) / np.sqrt(3)) and np.isclose(angle, np.pi / 3) and np.isclose(slide, 0.5)
    assert np.isclose(np.dot(point, axis), 0)  # the point of the axis closest to the origin
    assert np.allclose(np.cross(point - [1, 2, 3], axis), 0)  # on the axis through (1, 2, 3)
    t = np.eye(4)
    t[:3, 3] = [0, 3, 4]
    axis, point, angle, slide = screw_parameters(np.eye(4), t)
    assert np.allclose(axis, [0, 0.6, 0.8]) and angle == 0 and np.isclose(slide, 5) and np.allclose(point, 0)
    axis, _, angle, slide = screw_parameters(np.eye(4), np.eye(4))
    assert np.allclose(axis, 0) and angle == 0 and slide == 0


def test_magnify():
    hinge = rotation_about_axis((1, 0, 0), (0, 1, 0), 0.01)
    big = magnify(hinge, 20)
    assert np.allclose(big, rotation_about_axis((1, 0, 0), (0, 1, 0), 0.2), atol=1e-12)
    assert np.allclose(magnify(hinge, 1.0), hinge, atol=1e-14)
    shift = np.eye(4)
    shift[:3, 3] = [0.001, 0.002, 0]
    assert np.allclose(magnify(shift, 100)[:3, 3], [0.1, 0.2, 0])
    track = np.stack([np.stack([hinge, shift])] * 3)  # [S, N, 4, 4]
    assert magnify(track, 5).shape == (3, 2, 4, 4)
    rest = random_pose()
    moved = hinge @ rest
    assert np.allclose(magnify(moved, 20, rest=rest), magnify(hinge, 20) @ rest, atol=1e-9)
    assert np.allclose(scale_poses(moved, 20, rest), magnify(moved, 20, rest))


def test_poses_array_inputs():
    from compas.geometry import Frame
    from compas.geometry import Transformation

    frame = Frame([1, 2, 3], [0, 1, 0], [-1, 0, 0])
    t = Transformation.from_frame(frame)
    a = poses_array([t, frame, np.eye(4), np.eye(4).tolist()])
    assert a.dtype == np.float32 and a.shape == (4, 4, 4)
    assert np.allclose(a[0], a[1]) and np.allclose(a[1], frame_matrix(frame))
    samples = poses_array([[t, t], [np.eye(4), frame]])  # a list over samples
    assert samples.shape == (2, 2, 4, 4)
    named = poses_array([{"b": t}, {"a": t, "b": np.eye(4)}], names=["a", "b"])
    assert named.shape == (2, 2, 4, 4) and np.allclose(named[0, 0], np.eye(4)) and np.allclose(named[0, 1], t.matrix)


def test_poses_array_errors():
    with pytest.raises(ValueError, match="rigid"):
        poses_array(np.diag([2.0, 1, 1, 1]))
    with pytest.raises(ValueError, match="last row"):
        poses_array(np.ones((4, 4)))
    with pytest.raises(ValueError, match=r"4x4"):
        poses_array(np.eye(3))
    with pytest.raises(TypeError, match="body names"):
        poses_array({"a": np.eye(4)})
    with pytest.raises(ValueError, match="unknown body names"):
        poses_array({"z": np.eye(4)}, names=["a"])
    with pytest.raises(TypeError, match="cannot read a pose"):
        poses_array("identity")


def test_track_sample_uses_screw():
    t = Time("t", frames=2)
    b = rotation_about_axis((1, 0, 0), (0, 1, 0), 0.5)
    track = Track(t, np.stack([np.eye(4), b]), interp="screw")
    assert np.allclose(track.sample(0.5), rotation_about_axis((1, 0, 0), (0, 1, 0), 0.25))


def test_screw_cases_fixture():
    path = FIXTURES / "frames" / "screw_cases.json"
    on_disk = json.loads(path.read_text())
    assert on_disk == make_fixtures.build_screw_cases(), "run .venv/bin/python tests/make_fixtures.py"
    assert len(on_disk["cases"]) >= 20
    for case in on_disk["cases"]:
        a, b = np.reshape(case["A"], (4, 4)), np.reshape(case["B"], (4, 4))
        assert np.allclose(screw_interpolate(a, b, case["u"]).reshape(-1), case["expected"], atol=1e-12)
        assert np.all(np.isfinite(case["expected"]))


def test_track_of_nested_compas_transformations():
    compas_geometry = pytest.importorskip("compas.geometry")
    t = Time("t", frames=3)
    poses = [
        [compas_geometry.Translation.from_vector([i, 0, 0]), compas_geometry.Translation.from_vector([0, i, 0])]
        for i in range(3)
    ]
    track = Track(t, poses, interp="screw")
    assert track.values.shape == (3, 2, 4, 4) and track.values.dtype == np.float32
    assert track.values[2, 1, 1, 3] == 2.0
    single = Track(t, [compas_geometry.Translation.from_vector([i, 0, 0]) for i in range(3)], interp="screw")
    assert single.values.shape == (3, 4, 4)
