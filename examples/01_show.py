"""The smallest use: one call shows a COMPAS mesh in the browser.

``show()`` writes a self-contained page with an orbitable 3D viewer and opens it: drag to orbit,
shift-drag (or right-drag) to pan, scroll to zoom, double-click to go back to the first view. The
mesh's faces stay polygons, so only its real edges are drawn (no triangulation diagonals).
"""

from compas.datastructures import Mesh

import stagekit as sk

mesh = Mesh.from_polyhedron(12)  # a dodecahedron

sk.show(mesh)
