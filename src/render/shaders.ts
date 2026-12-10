/** Shaders plein écran du post-process. */

const vertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/**
 * Look PS1 : basse résolution (gros pixels), profondeur de couleur réduite (15 bits ≈ 32 niveaux)
 * et tramage ordonné (Bayer 4×4).
 */
export const RetroShader = {
  name: 'ForgeRetroShader',
  uniforms: {
    tDiffuse: { value: null },
    resolution: { value: [1, 1] as [number, number] },
    pixelSize: { value: 3.0 },
    colorDepth: { value: 32.0 },
    dither: { value: 1.0 },
  },
  vertexShader: vertex,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 resolution;
uniform float pixelSize;
uniform float colorDepth;
uniform float dither;
varying vec2 vUv;

// Matrice de Bayer 4×4 calculée (pas de tableau : compatible avec toutes les versions de GLSL).
float bayer2(vec2 a) {
  a = floor(a);
  return fract(dot(a, vec2(0.5, a.y * 0.75)));
}
float bayer4(vec2 a) {
  return bayer2(0.5 * a) * 0.25 + bayer2(a);
}

void main() {
  vec2 cells = max(resolution / pixelSize, vec2(1.0));
  vec2 cell = floor(vUv * cells);
  vec2 uv = (cell + 0.5) / cells;
  vec4 c = texture2D(tDiffuse, uv);
  float d = (bayer4(cell) - 0.5) * dither / colorDepth;
  c.rgb = floor((c.rgb + d) * colorDepth + 0.5) / colorDepth;
  gl_FragColor = vec4(clamp(c.rgb, 0.0, 1.0), c.a);
}`,
};

/** Étalonnage : luminosité, contraste, saturation, teinte, vignette, grain, aberration chromatique. */
export const GradeShader = {
  name: 'ForgeGradeShader',
  uniforms: {
    tDiffuse: { value: null },
    time: { value: 0 },
    brightness: { value: 0 },
    contrast: { value: 1 },
    saturation: { value: 1 },
    tint: { value: [1, 1, 1] as [number, number, number] },
    vignette: { value: 0.25 },
    vignetteSoftness: { value: 0.5 },
    grain: { value: 0 },
    chromaticAberration: { value: 0 },
  },
  vertexShader: vertex,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
uniform float time;
uniform float brightness;
uniform float contrast;
uniform float saturation;
uniform vec3 tint;
uniform float vignette;
uniform float vignetteSoftness;
uniform float grain;
uniform float chromaticAberration;
varying vec2 vUv;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 dir = vUv - 0.5;
  vec4 base = texture2D(tDiffuse, vUv);
  vec3 c = base.rgb;
  if (chromaticAberration > 0.0) {
    vec2 off = dir * chromaticAberration * 0.01;
    c.r = texture2D(tDiffuse, vUv + off).r;
    c.b = texture2D(tDiffuse, vUv - off).b;
  }
  c += brightness;
  c = (c - 0.5) * contrast + 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, saturation) * tint;
  float dist = length(dir) * 1.41421;
  c *= 1.0 - vignette * smoothstep(1.0 - vignetteSoftness, 1.0, dist);
  if (grain > 0.0) c += (hash(vUv * 1000.0 + fract(time) * 100.0) - 0.5) * grain;
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), base.a);
}`,
};
