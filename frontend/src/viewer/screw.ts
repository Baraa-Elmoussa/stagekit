// Screw interpolation of rigid poses on row-major 4x4 arrays (docs/contract.md section 7).
//
// A port of the exact steps of Python's `stagekit.scene.poses.screw_interpolate` (WP2):
// 1. M = B A^-1 with the rigid inverse [R_A^T, -R_A^T t_A]; M = [R, t].
// 2. The unit quaternion (w, x, y, z) of R by Shepperd's method: the largest of (trace, R00, R11,
//    R22), first on ties, picks the component taken from a square root; flipped so that w >= 0.
//    theta = 2 atan2(s, w) with s = |(x, y, z)|, axis = (x, y, z) / s, cot(theta / 2) = w / s.
// 3. d = axis . t, t_p = t - d axis.
// 4. R(u) = I + sin(u theta) K + 2 sin^2(u theta / 2) K^2 (Rodrigues, K = [axis]x).
// 5. t(u) = c1 t_p + c2 (axis x t_p) + u d axis with c1 = (sin(u theta) cot + vers) / 2,
//    c2 = (vers cot - sin(u theta)) / 2, vers = 2 sin^2(u theta / 2): nothing cancels at small angles.
// 6. The result is [R(u), t(u)] A. Below theta = 1e-9: A's rotation, translations linear.
// Everything runs on plain numbers: no allocation per call.

/** Below this rotation angle (radians) the motion is treated as a pure translation. */
export const SCREW_MIN_ANGLE = 1e-9;

/** Indexable numeric storage: typed arrays and plain arrays. */
export type Numeric = { [index: number]: number; readonly length: number };

/**
 * Write the screw interpolation of the row-major poses `a[ao..ao+16]` and `b[bo..bo+16]` at `u`
 * into `out[oo..oo+16]` (row-major). `out` may alias neither input. u outside [0, 1] extrapolates.
 */
export function screwInterpolate(a: Numeric, ao: number, b: Numeric, bo: number, u: number, out: Numeric, oo: number): void {
  // A
  const a00 = a[ao], a01 = a[ao + 1], a02 = a[ao + 2], ax = a[ao + 3];
  const a10 = a[ao + 4], a11 = a[ao + 5], a12 = a[ao + 6], ay = a[ao + 7];
  const a20 = a[ao + 8], a21 = a[ao + 9], a22 = a[ao + 10], az = a[ao + 11];
  // B
  const b00 = b[bo], b01 = b[bo + 1], b02 = b[bo + 2], bx = b[bo + 3];
  const b10 = b[bo + 4], b11 = b[bo + 5], b12 = b[bo + 6], by = b[bo + 7];
  const b20 = b[bo + 8], b21 = b[bo + 9], b22 = b[bo + 10], bz = b[bo + 11];

  // 1. M = B A^-1: R = Rb Ra^T, t = tb - R ta.
  const r00 = b00 * a00 + b01 * a01 + b02 * a02;
  const r01 = b00 * a10 + b01 * a11 + b02 * a12;
  const r02 = b00 * a20 + b01 * a21 + b02 * a22;
  const r10 = b10 * a00 + b11 * a01 + b12 * a02;
  const r11 = b10 * a10 + b11 * a11 + b12 * a12;
  const r12 = b10 * a20 + b11 * a21 + b12 * a22;
  const r20 = b20 * a00 + b21 * a01 + b22 * a02;
  const r21 = b20 * a10 + b21 * a11 + b22 * a12;
  const r22 = b20 * a20 + b21 * a21 + b22 * a22;
  // -R_A^T t_A first, then B applied to it (as B @ inv(A)).
  const ix = -(a00 * ax + a10 * ay + a20 * az);
  const iy = -(a01 * ax + a11 * ay + a21 * az);
  const iz = -(a02 * ax + a12 * ay + a22 * az);
  const tx = b00 * ix + b01 * iy + b02 * iz + bx;
  const ty = b10 * ix + b11 * iy + b12 * iz + by;
  const tz = b20 * ix + b21 * iy + b22 * iz + bz;

  // 2. Shepperd's quaternion of R, w >= 0.
  const trace = r00 + r11 + r22;
  let w: number, x: number, y: number, z: number;
  if (trace >= r00 && trace >= r11 && trace >= r22) {
    const r = Math.sqrt(Math.max(1 + trace, 0));
    w = r / 2; x = (r21 - r12) / (2 * r); y = (r02 - r20) / (2 * r); z = (r10 - r01) / (2 * r);
  } else if (r00 >= r11 && r00 >= r22) {
    const r = Math.sqrt(Math.max(1 + r00 - r11 - r22, 0));
    w = (r21 - r12) / (2 * r); x = r / 2; y = (r01 + r10) / (2 * r); z = (r02 + r20) / (2 * r);
  } else if (r11 >= r22) {
    const r = Math.sqrt(Math.max(1 - r00 + r11 - r22, 0));
    w = (r02 - r20) / (2 * r); x = (r01 + r10) / (2 * r); y = r / 2; z = (r12 + r21) / (2 * r);
  } else {
    const r = Math.sqrt(Math.max(1 - r00 - r11 + r22, 0));
    w = (r10 - r01) / (2 * r); x = (r02 + r20) / (2 * r); y = (r12 + r21) / (2 * r); z = r / 2;
  }
  if (w < 0) {
    w = -w; x = -x; y = -y; z = -z;
  }
  const s = Math.sqrt(x * x + y * y + z * z);
  const theta = 2 * Math.atan2(s, w);

  if (!(theta >= SCREW_MIN_ANGLE)) {
    // Pure translation (or NaN input): A's rotation, translation interpolated linearly.
    out[oo] = a00; out[oo + 1] = a01; out[oo + 2] = a02; out[oo + 3] = (1 - u) * ax + u * bx;
    out[oo + 4] = a10; out[oo + 5] = a11; out[oo + 6] = a12; out[oo + 7] = (1 - u) * ay + u * by;
    out[oo + 8] = a20; out[oo + 9] = a21; out[oo + 10] = a22; out[oo + 11] = (1 - u) * az + u * bz;
    out[oo + 12] = 0; out[oo + 13] = 0; out[oo + 14] = 0; out[oo + 15] = 1;
    return;
  }
  const kx = x / s, ky = y / s, kz = z / s;
  const cot = w / s;

  // 3. Slide along the axis and the translation across it.
  const d = kx * tx + ky * ty + kz * tz;
  const px = tx - d * kx, py = ty - d * ky, pz = tz - d * kz;

  // 4. R(u) = I + sin K + vers K^2 (K^2 written out as numpy's K @ K).
  const ut = u * theta;
  const sn = Math.sin(ut);
  const h = Math.sin(0.5 * ut);
  const vers = 2 * h * h;
  const q00 = 1 + vers * -(kz * kz + ky * ky), q01 = -sn * kz + vers * (ky * kx), q02 = sn * ky + vers * (kz * kx);
  const q10 = sn * kz + vers * (kx * ky), q11 = 1 + vers * -(kz * kz + kx * kx), q12 = -sn * kx + vers * (kz * ky);
  const q20 = -sn * ky + vers * (kx * kz), q21 = sn * kx + vers * (ky * kz), q22 = 1 + vers * -(ky * ky + kx * kx);

  // 5. t(u) = c1 t_p + c2 (axis x t_p) + u d axis.
  const c1 = 0.5 * (sn * cot + vers);
  const c2 = 0.5 * (vers * cot - sn);
  const ux = c1 * px + c2 * (ky * pz - kz * py) + u * d * kx;
  const uy = c1 * py + c2 * (kz * px - kx * pz) + u * d * ky;
  const uz = c1 * pz + c2 * (kx * py - ky * px) + u * d * kz;

  // 6. [R(u), t(u)] A.
  out[oo] = q00 * a00 + q01 * a10 + q02 * a20;
  out[oo + 1] = q00 * a01 + q01 * a11 + q02 * a21;
  out[oo + 2] = q00 * a02 + q01 * a12 + q02 * a22;
  out[oo + 3] = q00 * ax + q01 * ay + q02 * az + ux;
  out[oo + 4] = q10 * a00 + q11 * a10 + q12 * a20;
  out[oo + 5] = q10 * a01 + q11 * a11 + q12 * a21;
  out[oo + 6] = q10 * a02 + q11 * a12 + q12 * a22;
  out[oo + 7] = q10 * ax + q11 * ay + q12 * az + uy;
  out[oo + 8] = q20 * a00 + q21 * a10 + q22 * a20;
  out[oo + 9] = q20 * a01 + q21 * a11 + q22 * a21;
  out[oo + 10] = q20 * a02 + q21 * a12 + q22 * a22;
  out[oo + 11] = q20 * ax + q21 * ay + q22 * az + uz;
  out[oo + 12] = 0; out[oo + 13] = 0; out[oo + 14] = 0; out[oo + 15] = 1;
}

/**
 * Screw-interpolate every matrix of a pose block: `a` and `b` hold `count` row-major 4x4 matrices
 * starting at `ao` and `bo`; the results go to `out` from `oo`.
 */
export function screwInterpolateMany(a: Numeric, ao: number, b: Numeric, bo: number, count: number, u: number, out: Numeric, oo: number): void {
  for (let m = 0; m < count; m++) screwInterpolate(a, ao + m * 16, b, bo + m * 16, u, out, oo + m * 16);
}

/**
 * The interpolator registered as "screw" (core/resolve.ts `ArrayInterpolator`): samples `i` and
 * `i + 1` of a `[S, 4, 4]` or `[S, N, 4, 4]` buffer, each `sampleSize` numbers long.
 */
export function screwArrayInterpolator(values: Numeric, sampleSize: number, i: number, u: number, out: Numeric): void {
  const a = i * sampleSize;
  if (sampleSize % 16 !== 0) {
    for (let k = 0; k < sampleSize; k++) out[k] = values[a + k] * (1 - u) + values[a + sampleSize + k] * u;
    return;
  }
  screwInterpolateMany(values, a, values, a + sampleSize, sampleSize / 16, u, out, 0);
}
