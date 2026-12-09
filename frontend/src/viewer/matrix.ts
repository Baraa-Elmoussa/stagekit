// Row-major wire matrices <-> three.js (column-major Matrix4.elements). Contract section 7:
// element (i, j) of matrix n in sample s is at ((s * N + n) * 4 + i) * 4 + j.

import type { Matrix4 } from "three";
import type { Numeric } from "./screw";

/** Flat index of element (i, j) of matrix `n` of sample `s` in a [S, N, 4, 4] row-major buffer. */
export function poseIndex(s: number, n: number, N: number, i: number, j: number): number {
  return ((s * N + n) * 4 + i) * 4 + j;
}

/** Set a three.js matrix from 16 row-major numbers starting at `offset` (a transpose copy). */
export function setMatrixFromRowMajor(matrix: Matrix4, values: Numeric, offset = 0): Matrix4 {
  const e = matrix.elements;
  e[0] = values[offset]; e[4] = values[offset + 1]; e[8] = values[offset + 2]; e[12] = values[offset + 3];
  e[1] = values[offset + 4]; e[5] = values[offset + 5]; e[9] = values[offset + 6]; e[13] = values[offset + 7];
  e[2] = values[offset + 8]; e[6] = values[offset + 9]; e[10] = values[offset + 10]; e[14] = values[offset + 11];
  e[3] = values[offset + 12]; e[7] = values[offset + 13]; e[11] = values[offset + 14]; e[15] = values[offset + 15];
  return matrix;
}

/** Write a three.js matrix as 16 row-major numbers into `out` from `offset`. */
export function writeRowMajor(matrix: Matrix4, out: Numeric, offset = 0): void {
  const e = matrix.elements;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) out[offset + i * 4 + j] = e[j * 4 + i];
}

/** Apply a row-major pose to a point: x_world = P @ [x, 1]. */
export function transformPoint(values: Numeric, offset: number, x: number, y: number, z: number, out: { x: number; y: number; z: number }): void {
  out.x = values[offset] * x + values[offset + 1] * y + values[offset + 2] * z + values[offset + 3];
  out.y = values[offset + 4] * x + values[offset + 5] * y + values[offset + 6] * z + values[offset + 7];
  out.z = values[offset + 8] * x + values[offset + 9] * y + values[offset + 10] * z + values[offset + 11];
}

/** Fill `count` identity matrices (row-major) into `out`. */
export function fillIdentity(out: Numeric, count: number): void {
  for (let m = 0; m < count; m++) {
    const o = m * 16;
    for (let k = 0; k < 16; k++) out[o + k] = k % 5 === 0 ? 1 : 0;
  }
}
