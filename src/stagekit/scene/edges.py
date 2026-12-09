"""Polygon meshes for the viewer: welding, edge classification and triangulation (once per mesh).

Owner: WP2. Faces stay n-gons until the last moment so triangulation diagonals are never drawn:

- vertices are welded by position (within a tolerance) before edges are classified, so duplicated
  vertices (polygon soups, STL) do not create false boundaries; the output still indexes the
  original vertices, so per-vertex data and position tracks keep their meaning;
- boundary edges belong to one face; non-manifold edges to more than two; crease edges join two
  faces whose normals differ by more than ``feature_angle`` (orientation-independent); smooth
  edges are not drawn, so coplanar fans produce no lines;
- convex faces are triangulated as a fan from their first corner, concave planar faces by ear
  clipping in their plane; degenerate faces (fewer than three distinct corners, zero area) are
  skipped.

Everything runs vectorised with numpy except ear clipping of concave faces (a Python loop per
concave face).
"""

from __future__ import annotations

from collections.abc import Sequence
from itertools import chain
from typing import Any

import numpy as np

__all__ = ["weld_vertices", "polygon_edges", "classify_edges", "triangulate", "mesh_arrays"]

WELD_TOLERANCE = 1e-6
"""Default weld tolerance, relative to the diagonal of the bounding box of the vertices."""


# ----------------------------------------------------------------------------------------------
# input
# ----------------------------------------------------------------------------------------------


def _vertices(vertices: Any) -> np.ndarray:
    try:
        v = np.asarray(vertices, dtype=float)
    except (TypeError, ValueError):
        v = np.asarray([list(p) for p in vertices], dtype=float)
    if v.size == 0:
        return v.reshape(0, 3)
    if v.ndim != 2 or v.shape[1] != 3:
        raise ValueError(f"vertices must have shape [V, 3]; got {list(v.shape)}")
    if not np.all(np.isfinite(v)):
        raise ValueError("vertices must hold finite numbers")
    return v


def _faces(faces: Any, count: int | None) -> tuple[np.ndarray, np.ndarray]:
    """Flat corner array and corners per face (int64)."""
    if isinstance(faces, np.ndarray) and faces.ndim == 2:
        flat = faces.astype(np.int64).reshape(-1)
        counts = np.full(len(faces), faces.shape[1], dtype=np.int64)
    else:
        faces = [list(f) for f in faces]
        counts = np.fromiter((len(f) for f in faces), dtype=np.int64, count=len(faces))
        flat = np.fromiter(chain.from_iterable(faces), dtype=np.int64, count=int(counts.sum()))
    if count is not None and flat.size and (flat.min() < 0 or flat.max() >= count):
        bad = int(np.flatnonzero((flat < 0) | (flat >= count))[0])
        face = int(np.searchsorted(np.cumsum(counts), bad, side="right"))
        raise ValueError(f"face {face} refers to vertex {int(flat[bad])}, but there are {count} vertices")
    return flat, counts


def _scale(v: np.ndarray) -> float:
    """Diagonal of the bounding box (1 for an empty or single-point set)."""
    if len(v) == 0:
        return 1.0
    diagonal = float(np.linalg.norm(v.max(axis=0) - v.min(axis=0)))
    return diagonal if diagonal > 0 else 1.0


# ----------------------------------------------------------------------------------------------
# welding
# ----------------------------------------------------------------------------------------------


def _groups(keys: np.ndarray) -> np.ndarray:
    """Group index of each row of an int64 ``[n, 3]`` key array."""
    span = keys.max(axis=0) + 1 if len(keys) else np.ones(3, dtype=np.int64)
    if float(span[0]) * float(span[1]) * float(span[2]) < 2.0**62:
        flat = (keys[:, 0] * span[1] + keys[:, 1]) * span[2] + keys[:, 2]
        _, inverse = np.unique(flat, return_inverse=True)
    else:  # pragma: no cover - only for absurd tolerances
        _, inverse = np.unique(keys, axis=0, return_inverse=True)
    return inverse.reshape(-1)


def _first_of_groups(inverse: np.ndarray, members: np.ndarray) -> np.ndarray:
    """Smallest member of each group."""
    out = np.full(int(inverse.max()) + 1 if len(inverse) else 0, np.iinfo(np.int64).max, dtype=np.int64)
    np.minimum.at(out, inverse, members)
    return out


def weld_vertices(vertices: Any, tol: float | None = None) -> np.ndarray:
    """Representative of each vertex after welding vertices that share a position.

    Parameters
    ----------
    vertices : array_like
        ``[V, 3]`` positions.
    tol : float, optional
        Distance below which two vertices are one. Default: ``1e-6`` times the diagonal of the
        bounding box.

    Returns
    -------
    numpy.ndarray
        int64 ``[V]``: for each vertex, the smallest index of a vertex at the same position.

    Examples
    --------
    >>> weld_vertices([[0, 0, 0], [1, 0, 0], [0, 0, 0]]).tolist()
    [0, 1, 0]
    """
    v = _vertices(vertices)
    if len(v) == 0:
        return np.zeros(0, dtype=np.int64)
    tol = WELD_TOLERANCE * _scale(v) if tol is None else float(tol)
    if tol <= 0:
        raise ValueError(f"weld tolerance must be > 0; got {tol}")
    shifted = (v - v.min(axis=0)) / tol
    # pass 1: cells of size tol
    inverse1 = _groups(np.floor(shifted).astype(np.int64))
    first1 = _first_of_groups(inverse1, np.arange(len(v)))
    # pass 2: cells shifted by half a cell join points that straddled a cell boundary of pass 1
    inverse2 = _groups(np.floor(shifted[first1] + 0.5).astype(np.int64))
    first2 = _first_of_groups(inverse2, first1)
    return first2[inverse2[inverse1]]


# ----------------------------------------------------------------------------------------------
# the mesh pipeline
# ----------------------------------------------------------------------------------------------


def _cyclic_next(counts: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Face of each corner, index of the next and of the previous corner in the same face."""
    total = int(counts.sum())
    face = np.repeat(np.arange(len(counts)), counts)
    starts = np.cumsum(counts) - counts
    position = np.arange(total) - starts[face]
    count = counts[face]
    return face, starts[face] + (position + 1) % count, starts[face] + (position - 1) % count


def _ear_clip(xy: np.ndarray) -> list[tuple[int, int, int]]:
    """Triangles (local indices) of a simple counter-clockwise polygon; never fails."""
    n = len(xy)
    idx = list(range(n))
    size = float(np.ptp(xy, axis=0).max()) if n else 1.0
    eps = 1e-12 * max(size, 1e-300) ** 2
    near = 1e-9 * max(size, 1e-300)
    triangles: list[tuple[int, int, int]] = []

    def cross(o: np.ndarray, a: np.ndarray, b: np.ndarray) -> Any:
        return (a[..., 0] - o[..., 0]) * (b[..., 1] - o[..., 1]) - (a[..., 1] - o[..., 1]) * (b[..., 0] - o[..., 0])

    while len(idx) > 3:
        m = len(idx)
        pts = xy[idx]
        found = False
        for k in range(m):
            i0, i1, i2 = k - 1, k, (k + 1) % m
            a, b, c = pts[i0], pts[i1], pts[i2]
            if cross(a, b, c) <= eps:
                continue  # reflex or flat corner
            others = np.delete(pts, [i0 % m, i1, i2], axis=0)
            if len(others):
                inside = (cross(a, b, others) >= -eps) & (cross(b, c, others) >= -eps) & (cross(c, a, others) >= -eps)
                coincident = np.zeros(len(others), dtype=bool)
                for corner in (a, b, c):
                    coincident |= np.linalg.norm(others - corner, axis=1) <= near
                if np.any(inside & ~coincident):
                    continue
            triangles.append((idx[i0], idx[i1], idx[i2]))
            idx.pop(i1)
            found = True
            break
        if not found:  # self-intersecting or numerically hopeless: fan the rest
            triangles.extend((idx[0], idx[j], idx[j + 1]) for j in range(1, len(idx) - 1))
            return triangles
    if len(idx) == 3:
        triangles.append((idx[0], idx[1], idx[2]))
    return triangles


def mesh_arrays(
    vertices: Any,
    faces: Any,
    feature_angle: float = 30.0,
    *,
    tol: float | None = None,
) -> dict[str, np.ndarray]:
    """Everything a viewer mesh needs from a polygon mesh, in one pass.

    Parameters
    ----------
    vertices : array_like
        ``[V, 3]`` positions.
    faces : sequence of sequence of int or array_like
        Polygons as vertex index loops (n-gons, any mix of sizes), or an int array ``[F, k]``.
    feature_angle : float, optional
        Angle in degrees between the normals of two faces above which their shared edge is a
        crease (drawn).
    tol : float, optional
        Weld tolerance (see :func:`weld_vertices`).

    Returns
    -------
    dict
        ``positions`` float32 ``[V, 3]`` (the vertices as given), ``triangles`` uint32
        ``[T, 3]``, ``triangle_faces`` uint32 ``[T]`` (index of the face of each triangle, into
        ``faces``), ``edges`` uint32 ``[E, 2]`` (boundary, non-manifold and crease edges) and
        ``mesh_edges`` uint32 ``[M, 2]`` (every polygon edge). Edge rows are ``(a, b)`` with
        ``a < b``, sorted, indexing the first vertex at each welded position.

    Examples
    --------
    >>> square = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]
    >>> m = mesh_arrays(square, [[0, 1, 2, 3]])
    >>> m["triangles"].tolist(), m["edges"].tolist()
    ([[0, 1, 2], [0, 2, 3]], [[0, 1], [0, 3], [1, 2], [2, 3]])
    """
    v = _vertices(vertices)
    count = len(v)
    flat, counts = _faces(faces, count)
    nfaces = len(counts)
    weld = weld_vertices(v, tol) if count else np.zeros(0, dtype=np.int64)
    scale = _scale(v)

    # drop corners that repeat the (welded) vertex of the next corner; faces left with < 3 are skipped
    if flat.size:
        face, nxt, _ = _cyclic_next(counts)
        keep = weld[flat] != weld[flat[nxt]]
        flat = flat[keep]
        counts = np.bincount(face[keep], minlength=nfaces).astype(np.int64)
    valid = counts >= 3
    face, nxt, prv = _cyclic_next(counts)

    # Newell normals (twice the vector area) of every face
    p = v[flat]
    q = p[nxt] if flat.size else p
    newell = np.stack(
        [
            (p[:, 1] - q[:, 1]) * (p[:, 2] + q[:, 2]),
            (p[:, 2] - q[:, 2]) * (p[:, 0] + q[:, 0]),
            (p[:, 0] - q[:, 0]) * (p[:, 1] + q[:, 1]),
        ],
        axis=1,
    )
    normals = np.stack([np.bincount(face, weights=newell[:, k], minlength=nfaces) for k in range(3)], axis=1)
    area2 = np.linalg.norm(normals, axis=1)
    valid &= area2 > 1e-14 * scale * scale
    with np.errstate(divide="ignore", invalid="ignore"):
        unit = np.where(valid[:, None], normals / area2[:, None], 0.0)
    corner = valid[face]

    # edges in welded index space
    a = weld[flat[corner]]
    b = weld[flat[nxt[corner]]]
    corner_face = face[corner]
    lo, hi = np.minimum(a, b), np.maximum(a, b)
    key = lo * max(count, 1) + hi
    unique, inverse, incident = np.unique(key, return_inverse=True, return_counts=True)
    all_edges = np.stack([unique // max(count, 1), unique % max(count, 1)], axis=1)
    visible = incident != 2  # boundary (1) or non-manifold (> 2)
    if len(unique):
        order = np.argsort(inverse, kind="stable")
        first = np.cumsum(incident) - incident
        pair = incident == 2
        c1 = order[first[pair]]
        c2 = order[first[pair] + 1]
        f1, f2 = corner_face[c1], corner_face[c2]
        sign = np.where(a[c1] == a[c2], -1.0, 1.0)  # same direction in both faces: inconsistent orientation
        cosine = np.sum(unit[f1] * unit[f2], axis=1) * sign
        threshold = np.cos(np.radians(float(feature_angle))) - 1e-9
        visible[np.flatnonzero(pair)] = (cosine < threshold) | (f1 == f2)
    edges = all_edges[visible]

    # triangulation: fans for convex faces, ear clipping for concave ones
    pv = v[flat[prv]] if flat.size else p
    turn = np.cross(p - pv, q - p) if flat.size else np.zeros((0, 3))
    lengths = np.linalg.norm(p - pv, axis=1) * np.linalg.norm(q - p, axis=1) if flat.size else np.zeros(0)
    reflex = np.sum(turn * unit[face], axis=1) < -1e-9 * lengths if flat.size else np.zeros(0, dtype=bool)
    concave = np.bincount(face[reflex], minlength=nfaces) > 0
    fan = valid & ~concave
    starts = np.cumsum(counts) - counts
    per_face = np.where(fan, counts - 2, 0)
    tri_face = np.repeat(np.arange(nfaces), per_face)
    j = np.arange(len(tri_face)) - np.repeat(np.cumsum(per_face) - per_face, per_face) + 1
    s = starts[tri_face]
    triangles = np.stack([flat[s], flat[s + j], flat[s + j + 1]], axis=1) if len(tri_face) else np.zeros((0, 3))
    extra_tris, extra_faces = [], []
    for f in np.flatnonzero(valid & concave):
        loop = flat[starts[f] : starts[f] + counts[f]]
        n = unit[f]
        helper = np.eye(3)[int(np.argmin(np.abs(n)))]
        ux = np.cross(n, helper)
        ux /= np.linalg.norm(ux)
        uy = np.cross(n, ux)
        points = v[loop]
        xy = np.stack([points @ ux, points @ uy], axis=1)
        for t in _ear_clip(xy):
            extra_tris.append(loop[list(t)])
            extra_faces.append(f)
    if extra_tris:
        triangles = np.concatenate([triangles.reshape(-1, 3), np.asarray(extra_tris).reshape(-1, 3)])
        tri_face = np.concatenate([tri_face, np.asarray(extra_faces, dtype=np.int64)])
        order = np.argsort(tri_face, kind="stable")
        triangles, tri_face = triangles[order], tri_face[order]
    return {
        "positions": np.ascontiguousarray(v, dtype=np.float32),
        "triangles": np.ascontiguousarray(triangles, dtype=np.uint32).reshape(-1, 3),
        "triangle_faces": np.ascontiguousarray(tri_face, dtype=np.uint32),
        "edges": np.ascontiguousarray(edges, dtype=np.uint32).reshape(-1, 2),
        "mesh_edges": np.ascontiguousarray(all_edges, dtype=np.uint32).reshape(-1, 2),
    }


# ----------------------------------------------------------------------------------------------
# convenience
# ----------------------------------------------------------------------------------------------


def polygon_edges(faces: Sequence[Sequence[int]]) -> np.ndarray:
    """All polygon edges of a face list as sorted, unique vertex index pairs (no welding).

    Parameters
    ----------
    faces : sequence of sequence of int
        Polygons as vertex index loops.

    Returns
    -------
    numpy.ndarray
        uint32 ``[E, 2]`` with ``a < b`` in every row.

    Examples
    --------
    >>> polygon_edges([[0, 1, 2], [0, 2, 3]]).tolist()
    [[0, 1], [0, 2], [0, 3], [1, 2], [2, 3]]
    """
    flat, counts = _faces(faces, None)
    if not flat.size:
        return np.zeros((0, 2), dtype=np.uint32)
    _, nxt, _ = _cyclic_next(counts)
    a, b = flat, flat[nxt]
    pairs = np.stack([np.minimum(a, b), np.maximum(a, b)], axis=1)
    pairs = pairs[pairs[:, 0] != pairs[:, 1]]
    return np.unique(pairs, axis=0).astype(np.uint32).reshape(-1, 2)


def classify_edges(
    vertices: Any, faces: Sequence[Sequence[int]], feature_angle: float = 30.0
) -> tuple[np.ndarray, np.ndarray]:
    """Visible feature edges and all polygon edges of a mesh.

    Parameters
    ----------
    vertices : array_like
        ``[V, 3]`` positions.
    faces : sequence of sequence of int
        Polygons (n-gons, not triangulated).
    feature_angle : float, optional
        Dihedral angle in degrees above which an interior edge is a crease.

    Returns
    -------
    tuple of numpy.ndarray
        ``(edges, mesh_edges)``: uint32 ``[E, 2]`` boundary + crease edges, and uint32 ``[M, 2]``
        all polygon edges.

    Examples
    --------
    >>> fold = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 2, 1], [1, 2, 1]]
    >>> edges, mesh_edges = classify_edges(fold, [[0, 1, 2, 3], [3, 2, 5, 4]])
    >>> len(edges), len(mesh_edges)  # the 45 degree fold is a crease
    (7, 7)
    >>> len(classify_edges(fold, [[0, 1, 2, 3], [3, 2, 5, 4]], feature_angle=60)[0])
    6
    """
    m = mesh_arrays(vertices, faces, feature_angle)
    return m["edges"], m["mesh_edges"]


def triangulate(vertices: Any, faces: Sequence[Sequence[int]]) -> tuple[np.ndarray, np.ndarray]:
    """Triangles of a polygon mesh and the face of each triangle.

    Parameters
    ----------
    vertices : array_like
        ``[V, 3]`` positions.
    faces : sequence of sequence of int
        Polygons; convex ones become fans from their first corner, concave planar ones are ear
        clipped, degenerate ones are skipped.

    Returns
    -------
    tuple of numpy.ndarray
        uint32 ``[T, 3]`` triangles and uint32 ``[T]`` face indices.

    Examples
    --------
    >>> ell = [[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0]]
    >>> triangles, faces = triangulate(ell, [[0, 1, 2, 3, 4, 5]])
    >>> len(triangles), faces.tolist()
    (4, [0, 0, 0, 0])
    """
    m = mesh_arrays(vertices, faces)
    return m["triangles"], m["triangle_faces"]
