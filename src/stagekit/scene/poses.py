"""Rigid poses: normalisation, screw interpolation and magnification of small displacements.

Owner: WP2 (Python side). The browser's ``screw`` interpolator (WP4) must give the same results;
``tests/fixtures/frames/screw_cases.json`` holds cases computed here to check it against.

Matrices are 4x4, row-major as in numpy and COMPAS (``P[i][j]`` is row ``i``, column ``j``;
the translation is ``P[:3, 3]``). A pose maps rest coordinates to world coordinates:
``x_world = P @ [x_rest, 1]``.

Screw interpolation (docs/contract.md, section 7). The relative motion ``M = B A^-1`` of two
poses is a rotation by ``theta`` about an axis through a point plus a slide ``d`` along that
axis. The pose at ``u`` is ``M(u) A`` where ``M(u)`` rotates by ``u theta`` about the same axis
and slides by ``u d``. When ``theta < 1e-9`` the result is ``A``'s rotation with the linear
interpolation of the translations. Step by step, as implemented in :func:`screw_interpolate`:

1. ``A^-1`` is the rigid inverse ``[R_A^T, -R_A^T t_A]``; ``M = B A^-1 = [R, t]``.
2. The unit quaternion ``(w, x, y, z)`` of ``R`` by Shepperd's method: the largest of
   ``(trace, R00, R11, R22)`` (first one on ties, in that order) picks the component computed
   from a square root; the sign is then flipped so that ``w >= 0``. With ``s = |(x, y, z)|``:
   ``theta = 2 atan2(s, w)`` in ``[0, pi]``, ``axis = (x, y, z) / s``, ``cot(theta / 2) = w / s``.
3. ``d = axis . t``; ``t_p = t - d axis`` (the translation across the axis).
4. ``R(u)`` is Rodrigues' rotation by ``u theta`` about ``axis``:
   ``I + sin(u theta) K + 2 sin^2(u theta / 2) K^2`` with ``K`` the cross-product matrix of ``axis``.
5. ``t(u) = c1 t_p + c2 (axis x t_p) + u d axis`` with
   ``c1 = (sin(u theta) cot(theta/2) + 2 sin^2(u theta/2)) / 2`` and
   ``c2 = (2 sin^2(u theta/2) cot(theta/2) - sin(u theta)) / 2``. This is
   ``(I - R(u)) q + u d axis`` for the point ``q`` of the axis closest to the origin, written
   so that nothing cancels when ``theta`` is small.
6. The result is ``[R(u), t(u)] @ A``.
"""

from __future__ import annotations

from typing import Any

import numpy as np

__all__ = [
    "ANGLE_TOLERANCE",
    "frame_matrix",
    "poses_array",
    "screw_parameters",
    "screw_interpolate",
    "magnify",
    "scale_poses",
]

ANGLE_TOLERANCE = 1e-9
"""Rotation angle (radians) below which screw interpolation falls back to linear."""

_RIGID_TOLERANCE = 1e-4


# ----------------------------------------------------------------------------------------------
# normalisation
# ----------------------------------------------------------------------------------------------


def _is_frame(value: Any) -> bool:
    return all(hasattr(value, a) for a in ("point", "xaxis", "yaxis")) and not isinstance(value, np.ndarray)


def frame_matrix(frame: Any) -> np.ndarray:
    """The pose of a frame relative to the world: world XY to the frame.

    Parameters
    ----------
    frame : compas.geometry.Frame
        Any object with ``point``, ``xaxis`` and ``yaxis``.

    Returns
    -------
    numpy.ndarray
        float64 ``[4, 4]``: columns ``xaxis``, ``yaxis``, ``zaxis`` and ``point``.

    Examples
    --------
    >>> from types import SimpleNamespace
    >>> f = SimpleNamespace(point=[1, 2, 3], xaxis=[0, 1, 0], yaxis=[-1, 0, 0])
    >>> (frame_matrix(f)[:3] + 0.0).tolist()
    [[0.0, -1.0, 0.0, 1.0], [1.0, 0.0, 0.0, 2.0], [0.0, 0.0, 1.0, 3.0]]
    """
    x = np.asarray(list(frame.xaxis), dtype=float)
    y = np.asarray(list(frame.yaxis), dtype=float)
    x = x / np.linalg.norm(x)
    z = np.cross(x, y)
    z = z / np.linalg.norm(z)
    y = np.cross(z, x)
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2] = x, y, z
    m[:3, 3] = np.asarray(list(frame.point), dtype=float)
    return m


def _pose_tree(value: Any, names: list[str] | None, where: str) -> np.ndarray:
    if isinstance(value, np.ndarray):
        return np.asarray(value, dtype=float)
    if isinstance(value, dict):
        if names is None:
            raise TypeError(f"{where}: poses given as a dict (name -> pose) need the body names")
        unknown = [k for k in value if k not in names]
        if unknown:
            raise ValueError(f"{where}: unknown body names {unknown}; bodies: {', '.join(names)}")
        return np.stack([_pose_tree(value[n], None, f"{where}[{n!r}]") if n in value else np.eye(4) for n in names])
    if _is_frame(value):
        return frame_matrix(value)
    if hasattr(value, "matrix") and not isinstance(value, (list, tuple)):
        return np.asarray(value.matrix, dtype=float)
    if isinstance(value, (list, tuple)):
        if not value:
            raise ValueError(f"{where}: an empty list is not a pose")
        if isinstance(value[0], (list, tuple, int, float, np.ndarray, np.number)):
            try:
                a = np.asarray(value, dtype=float)
                if a.ndim >= 2 and a.shape[-2:] == (4, 4):
                    return a
            except (TypeError, ValueError):
                pass
        parts = [_pose_tree(v, names, f"{where}[{i}]") for i, v in enumerate(value)]
        shapes = sorted({p.shape for p in parts})
        if len(shapes) != 1:
            raise ValueError(f"{where}: poses of different shapes {[list(s) for s in shapes]} cannot be stacked")
        return np.stack(parts)
    raise TypeError(
        f"{where}: cannot read a pose from {type(value).__name__}; accepted: numpy [.., 4, 4] arrays, nested "
        "lists, COMPAS Transformation or Frame, dict body name -> pose, lists of these"
    )


def _check_rigid(poses: np.ndarray, where: str) -> None:
    if poses.ndim < 2 or poses.shape[-2:] != (4, 4):
        raise ValueError(f"{where}: poses must be 4x4 matrices ([.., 4, 4]); got shape {list(poses.shape)}")
    if not np.all(np.isfinite(poses)):
        raise ValueError(f"{where}: poses must hold finite numbers")
    bottom = poses[..., 3, :]
    if poses.size and not np.allclose(bottom, [0.0, 0.0, 0.0, 1.0], atol=1e-6):
        raise ValueError(f"{where}: the last row of every pose must be [0, 0, 0, 1] (row-major matrices)")
    r = poses[..., :3, :3]
    gram = np.einsum("...ki,...kj->...ij", r, r)
    if poses.size and (not np.allclose(gram, np.eye(3), atol=_RIGID_TOLERANCE) or np.any(np.linalg.det(r) <= 0)):
        raise ValueError(f"{where}: poses must be rigid (a rotation and a translation, no scaling or mirroring)")


def poses_array(transformations: Any, names: list[str] | None = None, *, check: bool = True) -> np.ndarray:
    """Stack poses into a float32 array ``[..., 4, 4]`` (row-major).

    Parameters
    ----------
    transformations : array_like, Transformation, Frame, dict or sequence
        One pose or nested sequences of poses: numpy ``[.., 4, 4]`` arrays, nested lists, COMPAS
        ``Transformation`` objects (anything with ``matrix``), COMPAS ``Frame`` objects (the frame
        relative to the world, see :func:`frame_matrix`), a dict body name -> pose (missing bodies
        get the identity), or a list of these over samples (``[S][N]``).
    names : list of str, optional
        Body names, in order; needed when poses are given as dicts.
    check : bool, optional
        Check that every pose is rigid (orthonormal rotation, last row ``0 0 0 1``).

    Returns
    -------
    numpy.ndarray
        float32 ``[..., 4, 4]``.

    Examples
    --------
    >>> poses_array([np.eye(4), np.eye(4)]).shape
    (2, 4, 4)
    >>> poses_array({"b": np.eye(4)}, names=["a", "b"]).shape
    (2, 4, 4)
    """
    a = _pose_tree(transformations, names, "poses")
    if check:
        _check_rigid(a, "poses")
    return np.ascontiguousarray(a, dtype=np.float32)


# ----------------------------------------------------------------------------------------------
# screws
# ----------------------------------------------------------------------------------------------


def _rigid_inverse(a: np.ndarray) -> np.ndarray:
    r = a[..., :3, :3]
    t = a[..., :3, 3]
    out = np.zeros(a.shape, dtype=float)
    rt = np.swapaxes(r, -1, -2)
    out[..., :3, :3] = rt
    out[..., :3, 3] = -np.einsum("...ij,...j->...i", rt, t)
    out[..., 3, 3] = 1.0
    return out


def _quaternion(r: np.ndarray) -> np.ndarray:
    """Unit quaternions ``[..., 4]`` (w, x, y, z) of rotation matrices ``[..., 3, 3]``, with w >= 0."""
    m00, m01, m02 = r[..., 0, 0], r[..., 0, 1], r[..., 0, 2]
    m10, m11, m12 = r[..., 1, 0], r[..., 1, 1], r[..., 1, 2]
    m20, m21, m22 = r[..., 2, 0], r[..., 2, 1], r[..., 2, 2]
    trace = m00 + m11 + m22
    pick = np.argmax(np.stack([trace, m00, m11, m22], axis=-1), axis=-1)
    with np.errstate(divide="ignore", invalid="ignore"):
        r0 = np.sqrt(np.maximum(1.0 + trace, 0.0))  # 2|w|
        q0 = np.stack([r0 / 2, (m21 - m12) / (2 * r0), (m02 - m20) / (2 * r0), (m10 - m01) / (2 * r0)], -1)
        r1 = np.sqrt(np.maximum(1.0 + m00 - m11 - m22, 0.0))  # 2|x|
        q1 = np.stack([(m21 - m12) / (2 * r1), r1 / 2, (m01 + m10) / (2 * r1), (m02 + m20) / (2 * r1)], -1)
        r2 = np.sqrt(np.maximum(1.0 - m00 + m11 - m22, 0.0))  # 2|y|
        q2 = np.stack([(m02 - m20) / (2 * r2), (m01 + m10) / (2 * r2), r2 / 2, (m12 + m21) / (2 * r2)], -1)
        r3 = np.sqrt(np.maximum(1.0 - m00 - m11 + m22, 0.0))  # 2|z|
        q3 = np.stack([(m10 - m01) / (2 * r3), (m02 + m20) / (2 * r3), (m12 + m21) / (2 * r3), r3 / 2], -1)
    q = np.choose(pick[..., None], [q0, q1, q2, q3])
    return np.where(q[..., :1] < 0, -q, q)


def _relative(a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, ...]:
    """Screw of ``M = B A^-1``: (axis, theta, cot(theta/2), slide d, t_p, M)."""
    m = b @ _rigid_inverse(a)
    q = _quaternion(m[..., :3, :3])
    w = q[..., 0]
    xyz = q[..., 1:]
    s = np.linalg.norm(xyz, axis=-1)
    theta = 2.0 * np.arctan2(s, w)
    with np.errstate(divide="ignore", invalid="ignore"):
        axis = np.where(s[..., None] > 0, xyz / s[..., None], 0.0)
        cot = np.where(s > 0, w / s, 0.0)
    t = m[..., :3, 3]
    d = np.sum(axis * t, axis=-1)
    tp = t - d[..., None] * axis
    return axis, theta, cot, d, tp, m


def screw_parameters(a: Any, b: Any) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """The screw motion that takes pose ``a`` to pose ``b``.

    The relative motion ``b @ inv(a)`` is a rotation by ``angle`` about the line through
    ``point`` along ``axis``, plus a slide along ``axis``.

    Parameters
    ----------
    a, b : array_like
        Poses ``[..., 4, 4]`` (broadcast against each other).

    Returns
    -------
    tuple of numpy.ndarray
        ``(axis [..., 3], point [..., 3], angle [...], slide [...])``. ``point`` is the point of
        the axis closest to the origin; ``angle`` is in ``[0, pi]``. Below ``ANGLE_TOLERANCE`` the
        motion is a translation: ``axis`` is its direction (zero for no motion), ``point`` is the
        origin, ``angle`` is 0 and ``slide`` its length.

    Examples
    --------
    >>> b = np.eye(4); b[:3, :3] = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]]; b[:3, 3] = [1, 0, 1]
    >>> axis, point, angle, slide = screw_parameters(np.eye(4), b)  # 90 degrees about y through (1, 0, 0)
    >>> (axis.round(6) + 0.0).tolist(), (point.round(6) + 0.0).tolist(), float(np.degrees(angle).round(6)), float(slide)
    ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0], 90.0, 0.0)
    """
    a = np.asarray(a, dtype=float)
    b = np.asarray(b, dtype=float)
    axis, theta, cot, d, tp, m = _relative(a, b)
    point = 0.5 * (tp + cot[..., None] * np.cross(axis, tp))
    small = theta < ANGLE_TOLERANCE
    if np.any(small):
        t = m[..., :3, 3]
        length = np.linalg.norm(t, axis=-1)
        with np.errstate(divide="ignore", invalid="ignore"):
            direction = np.where(length[..., None] > 0, t / length[..., None], 0.0)
        axis = np.where(small[..., None], direction, axis)
        point = np.where(small[..., None], 0.0, point)
        theta = np.where(small, 0.0, theta)
        d = np.where(small, length, d)
    return axis, point, theta, d


def screw_interpolate(a: Any, b: Any, t: Any) -> np.ndarray:
    """Interpolate between two rigid poses along the screw motion that takes ``a`` to ``b``.

    The relative motion ``b @ inv(a)`` is a rotation about an axis in space plus a translation
    along it; the result rotates by ``t`` times the angle and translates by ``t`` times the
    distance, so a block rocking about an edge keeps that edge still. Falls back to linear
    interpolation of the translation when the rotation vanishes (``angle < 1e-9``). The exact
    steps are in the module docstring.

    Parameters
    ----------
    a, b : array_like
        ``[..., 4, 4]`` poses (for example ``[N, 4, 4]`` for N bodies).
    t : float or array_like
        0 gives ``a``, 1 gives ``b``; other values extrapolate. An array broadcasts against the
        leading axes of ``a`` and ``b``.

    Returns
    -------
    numpy.ndarray
        float64 ``[..., 4, 4]``.

    Examples
    --------
    >>> b = np.eye(4); b[:3, 3] = [2, 0, 0]
    >>> screw_interpolate(np.eye(4), b, 0.25)[:3, 3].tolist()
    [0.5, 0.0, 0.0]
    """
    a = np.asarray(a, dtype=float)
    b = np.asarray(b, dtype=float)
    u = np.asarray(t, dtype=float)
    lead = np.broadcast_shapes(a.shape[:-2], b.shape[:-2], u.shape)
    a = np.broadcast_to(a, lead + (4, 4))
    b = np.broadcast_to(b, lead + (4, 4))
    u = np.broadcast_to(u, lead)
    axis, theta, cot, d, tp, _ = _relative(a, b)
    ut = u * theta
    sin_ut = np.sin(ut)
    vers = 2.0 * np.sin(0.5 * ut) ** 2  # 1 - cos(u theta)
    k = np.zeros(lead + (3, 3))
    k[..., 0, 1], k[..., 0, 2] = -axis[..., 2], axis[..., 1]
    k[..., 1, 0], k[..., 1, 2] = axis[..., 2], -axis[..., 0]
    k[..., 2, 0], k[..., 2, 1] = -axis[..., 1], axis[..., 0]
    ru = np.eye(3) + sin_ut[..., None, None] * k + vers[..., None, None] * (k @ k)
    c1 = 0.5 * (sin_ut * cot + vers)
    c2 = 0.5 * (vers * cot - sin_ut)
    tu = c1[..., None] * tp + c2[..., None] * np.cross(axis, tp) + (u * d)[..., None] * axis
    mu = np.zeros(lead + (4, 4))
    mu[..., :3, :3] = ru
    mu[..., :3, 3] = tu
    mu[..., 3, 3] = 1.0
    out = mu @ a
    small = theta < ANGLE_TOLERANCE
    if np.any(small):
        linear = np.array(a, dtype=float)
        linear[..., :3, 3] = (1.0 - u)[..., None] * a[..., :3, 3] + u[..., None] * b[..., :3, 3]
        out = np.where(small[..., None, None], linear, out)
    return out


def magnify(poses: Any, k: float, rest: Any = None) -> np.ndarray:
    """Magnify rigid displacements by scaling each pose's screw from the rest pose by ``k``.

    This implements ``Viewer(scale=k)``: a block that rotated by a small angle about a hinge is
    shown rotated by ``k`` times that angle about the same hinge (and slid ``k`` times as far
    along it).

    Parameters
    ----------
    poses : array_like
        ``[..., 4, 4]`` poses (for example ``[N, 4, 4]`` or a sample track ``[S, N, 4, 4]``).
    k : float
        Magnification; 1 returns the poses unchanged.
    rest : array_like, optional
        Rest poses broadcast against ``poses`` (default: the identity).

    Returns
    -------
    numpy.ndarray
        float64, same shape as ``poses``.

    Examples
    --------
    >>> p = np.eye(4); p[:3, 3] = [0.01, 0, 0]
    >>> magnify(p, 100)[:3, 3].round(9).tolist()
    [1.0, 0.0, 0.0]
    """
    poses = np.asarray(poses, dtype=float)
    a = np.eye(4) if rest is None else np.asarray(rest, dtype=float)
    return screw_interpolate(a, poses, k)


def scale_poses(poses: Any, scale: float, rest: Any = None) -> np.ndarray:
    """Same as :func:`magnify` (WP1's name).

    Examples
    --------
    >>> scale_poses(np.eye(4), 3.0).tolist() == np.eye(4).tolist()
    True
    """
    return magnify(poses, scale, rest)
