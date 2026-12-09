// Materials of the line-drawing look (contract section 7): flat-shaded faces pushed back by a
// polygon offset, fat lines with constant width in logical px and screen-space dashes, round
// points, and screen-space arrows. Sizes are logical px; `setPixelScale(k)` turns them into
// device px (k = device px per logical px of the viewer).

import {
  Color,
  DoubleSide,
  GreaterDepth,
  LessEqualDepth,
  MeshLambertMaterial,
  ShaderMaterial,
  Vector2,
  type Material,
  type WebGLProgramParametersWithUniforms,
} from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { colormapTexture, COLORMAP_TEXELS } from "./color";

/** Dash and gap of dashed lines, logical px. */
export const DASH: [number, number] = [6, 4];

export function setColor(color: Color, hex: string): void {
  color.set(hex.length === 9 ? hex.slice(0, 7) : hex);
}

// ----------------------------------------------------------------------------------------------
// fat lines
// ----------------------------------------------------------------------------------------------

/**
 * LineMaterial measures dashes in world units along the line; patch it to dash in screen pixels
 * (interpolated without perspective correction: distance * w over w), so hidden edges look the
 * same at every zoom.
 */
function patchLineShader(shader: WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace("uniform vec2 resolution;", "uniform vec2 resolution;\nvarying float vSkDist;\nvarying float vSkW;")
    .replace(
      "vec3 ndcEnd = clipEnd.xyz / clipEnd.w;",
      "vec3 ndcEnd = clipEnd.xyz / clipEnd.w;\n\t\t\tvSkDist = ( position.y < 0.5 ) ? 0.0 : length( ( ndcEnd.xy - ndcStart.xy ) * resolution * 0.5 );",
    )
    .replace("gl_Position = clip;", "gl_Position = clip;\n\t\t\tvSkW = clip.w;\n\t\t\tvSkDist *= clip.w;");
  shader.fragmentShader = shader.fragmentShader
    .replace("uniform float linewidth;", "uniform float linewidth;\nvarying float vSkDist;\nvarying float vSkW;")
    .replace("mod( vLineDistance + dashOffset, dashSize + gapSize )", "mod( vSkDist / vSkW + dashOffset, dashSize + gapSize )");
}

export interface LineMaterialOptions {
  color: string;
  /** Logical px. */
  width: number;
  dashed: boolean;
  opacity: number;
  /** The hidden-edge pass: inverted depth test, no depth writes. */
  hidden?: boolean;
}

export function createLineMaterial(options: LineMaterialOptions): LineMaterial {
  const material = new LineMaterial({ linewidth: options.width, dashed: options.dashed });
  setColor(material.color, options.color);
  material.onBeforeCompile = patchLineShader;
  material.customProgramCacheKey = () => "sk-line";
  material.userData.skWidth = options.width;
  material.depthFunc = options.hidden ? GreaterDepth : LessEqualDepth;
  material.depthWrite = !options.hidden;
  setMaterialOpacity(material, options.opacity);
  material.dashOffset = 0;
  return material;
}

/** Line widths and dashes in device px. */
export function scaleLineMaterial(material: LineMaterial, k: number): void {
  material.linewidth = (material.userData.skWidth as number) * k;
  material.dashSize = DASH[0] * k;
  material.gapSize = DASH[1] * k;
}

export function setMaterialOpacity(material: Material, opacity: number): void {
  const transparent = opacity < 1;
  if (material.transparent !== transparent) {
    material.transparent = transparent;
    material.needsUpdate = true;
  }
  material.opacity = opacity;
}

// ----------------------------------------------------------------------------------------------
// faces
// ----------------------------------------------------------------------------------------------

export interface FaceMaterialOptions {
  color: string;
  opacity: number;
  vertexColors: boolean;
  /** A scalar attribute `skScalar` drawn through this colormap. */
  colormap: string | null;
  range: [number, number];
}

/** Flat-shaded faces, double sided, pushed back by a polygon offset so edges win the depth test. */
export function createFaceMaterial(options: FaceMaterialOptions): MeshLambertMaterial {
  const material = new MeshLambertMaterial({
    flatShading: true,
    side: DoubleSide,
    vertexColors: options.vertexColors,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  setColor(material.color, options.colormap || options.vertexColors ? "#ffffff" : options.color);
  setMaterialOpacity(material, options.opacity);
  if (options.colormap) {
    const uniforms = {
      skColormap: { value: colormapTexture(options.colormap) },
      skRange: { value: new Vector2(options.range[0], options.range[1]) },
    };
    material.userData.skUniforms = uniforms;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace("#include <color_pars_vertex>", "#include <color_pars_vertex>\nattribute float skScalar;\nvarying float vSkScalar;")
        .replace("#include <color_vertex>", "#include <color_vertex>\nvSkScalar = skScalar;");
      const lo = (0.5 / COLORMAP_TEXELS).toFixed(8);
      const span = ((COLORMAP_TEXELS - 1) / COLORMAP_TEXELS).toFixed(8);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <color_pars_fragment>",
          "#include <color_pars_fragment>\nuniform sampler2D skColormap;\nuniform vec2 skRange;\nvarying float vSkScalar;",
        )
        .replace(
          "#include <color_fragment>",
          "#include <color_fragment>\n" +
            "float skSpan = skRange.y - skRange.x;\n" +
            "float skT = abs( skSpan ) > 0.0 ? clamp( ( vSkScalar - skRange.x ) / skSpan, 0.0, 1.0 ) : 0.5;\n" +
            `diffuseColor.rgb *= texture2D( skColormap, vec2( ${lo} + skT * ${span}, 0.5 ) ).rgb;`,
        );
    };
    material.customProgramCacheKey = () => "sk-face-scalars";
  }
  return material;
}

/** Push faces back by about half the edge width (device px) so edges are not eaten on steep faces. */
export function setFaceOffset(material: MeshLambertMaterial, edgeWidthDevicePx: number): void {
  material.polygonOffsetFactor = Math.max(1, Math.ceil(edgeWidthDevicePx / 2) + 1);
  material.polygonOffsetUnits = 2;
}

// ----------------------------------------------------------------------------------------------
// points
// ----------------------------------------------------------------------------------------------

const POINTS_VERTEX = /* glsl */ `
uniform float uSize;
#ifdef SK_POINT_COLORS
attribute vec3 skColor;
varying vec3 vSkColor;
#endif
void main() {
  #ifdef SK_POINT_COLORS
  vSkColor = skColor;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  gl_PointSize = uSize;
}
`;

const POINTS_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
#ifdef SK_POINT_COLORS
varying vec3 vSkColor;
#endif
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length( p );
  float aa = max( fwidth( r ), 1e-4 );
  float alpha = 1.0 - smoothstep( 1.0 - aa, 1.0 + aa, r );
  if ( alpha <= 0.0 ) discard;
  vec3 c = uColor;
  #ifdef SK_POINT_COLORS
  c = vSkColor;
  #endif
  gl_FragColor = vec4( c, alpha * uOpacity );
  #include <colorspace_fragment>
}
`;

/** Round points of a constant diameter in logical px. */
export function createPointsMaterial(color: string, size: number, opacity: number, perPoint: boolean): ShaderMaterial {
  const material = new ShaderMaterial({
    uniforms: { uSize: { value: size }, uColor: { value: new Color() }, uOpacity: { value: opacity } },
    vertexShader: POINTS_VERTEX,
    fragmentShader: POINTS_FRAGMENT,
    defines: perPoint ? { SK_POINT_COLORS: "" } : {},
    alphaToCoverage: true,
  });
  setColor(material.uniforms.uColor.value as Color, color);
  material.userData.skSize = size;
  setMaterialOpacity(material, opacity);
  return material;
}

// ----------------------------------------------------------------------------------------------
// arrows
// ----------------------------------------------------------------------------------------------

// Each arrow is one instance of 9 vertices: a shaft quad from the tail to the base of the head and
// the head triangle. position = (at tip?, back by head length?, shaft side), aHead = head side
// (three.js takes the vertex count from `position`). Everything is placed in screen pixels, so
// widths and head size do not change with the zoom.
const ARROWS_VERTEX = /* glsl */ `
uniform vec2 uResolution;
uniform float uWidth;
uniform float uHead;
attribute float aHead;
attribute vec3 iTail;
attribute vec3 iTip;
void main() {
  vec4 c0 = projectionMatrix * modelViewMatrix * vec4( iTail, 1.0 );
  vec4 c1 = projectionMatrix * modelViewMatrix * vec4( iTip, 1.0 );
  vec3 n0 = c0.xyz / c0.w;
  vec3 n1 = c1.xyz / c1.w;
  vec2 half_res = 0.5 * uResolution;
  vec2 s0 = n0.xy * half_res;
  vec2 s1 = n1.xy * half_res;
  vec2 d = s1 - s0;
  float len = length( d );
  vec2 dir = len > 1e-6 ? d / len : vec2( 1.0, 0.0 );
  vec2 perp = vec2( - dir.y, dir.x );
  float head = min( uHead, len );
  vec2 p = mix( s0, s1, position.x ) - dir * ( position.y * head ) + perp * ( position.z * 0.5 * uWidth + aHead * 0.33 * head );
  float z = mix( n0.z, n1.z, position.x );
  gl_Position = vec4( p / half_res, z, 1.0 );
}
`;

const ARROWS_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
void main() {
  gl_FragColor = vec4( uColor, uOpacity );
  #include <colorspace_fragment>
}
`;

/** The 9 vertices of an arrow (two shaft triangles, one head triangle): position and head side. */
export const ARROW_SHAPE = new Float32Array([
  0, 0, -1, 1, 1, -1, 1, 1, 1,
  0, 0, -1, 1, 1, 1, 0, 0, 1,
  1, 0, 0, 1, 1, 0, 1, 1, 0,
]);
export const ARROW_HEAD_SIDE = new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, -1]);

export function createArrowsMaterial(color: string, width: number, head: number, opacity: number): ShaderMaterial {
  const material = new ShaderMaterial({
    uniforms: {
      uResolution: { value: new Vector2(1, 1) },
      uWidth: { value: width },
      uHead: { value: head },
      uColor: { value: new Color() },
      uOpacity: { value: opacity },
    },
    vertexShader: ARROWS_VERTEX,
    fragmentShader: ARROWS_FRAGMENT,
    side: DoubleSide,
  });
  setColor(material.uniforms.uColor.value as Color, color);
  material.userData.skWidth = width;
  material.userData.skHead = head;
  setMaterialOpacity(material, opacity);
  return material;
}
