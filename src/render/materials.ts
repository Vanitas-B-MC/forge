import { BackSide, Color, Mesh, MeshBasicMaterial, type Material, type Object3D } from 'three';

type ShaderLike = { vertexShader: string; uniforms: Record<string, { value: unknown }> };
type PatchableMaterial = Material & {
  userData: Record<string, unknown>;
  onBeforeCompile: (shader: ShaderLike, renderer: unknown) => void;
  customProgramCacheKey: () => string;
};

/**
 * Tremblement des sommets façon PS1 : les sommets sont « aimantés » sur une grille d'écran basse résolution.
 * À combiner avec `postfx.retro` et des textures `pixelated: true`.
 *
 * @param snap résolution de la grille (plus petit = plus tremblant). 120–240 conseillé.
 */
export function applyPS1Style<T extends Material>(material: T, snap = 160): T {
  const m = material as unknown as PatchableMaterial;
  const state = m.userData.forgePS1 as { snap: number; uniform?: { value: number } } | undefined;
  if (state) {
    // Déjà appliqué : on met juste à jour la grille (sans recompiler si le shader existe).
    state.snap = snap;
    if (state.uniform) state.uniform.value = snap;
    return material;
  }
  const original = { onBeforeCompile: m.onBeforeCompile, customProgramCacheKey: m.customProgramCacheKey };
  const st: { snap: number; uniform?: { value: number }; original: typeof original } = { snap, original };
  m.userData.forgePS1 = st;
  m.onBeforeCompile = (shader: ShaderLike, renderer: unknown) => {
    original.onBeforeCompile?.call(m, shader, renderer);
    st.uniform = { value: st.snap };
    shader.uniforms.uForgeSnap = st.uniform;
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform float uForgeSnap;\nvoid main() {')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        {
          vec4 snapped = gl_Position;
          snapped.xyz /= snapped.w;
          snapped.xy = floor(snapped.xy * uForgeSnap) / uForgeSnap;
          snapped.xyz *= snapped.w;
          gl_Position = snapped;
        }`,
      );
  };
  m.customProgramCacheKey = () => `${original.customProgramCacheKey ? original.customProgramCacheKey.call(m) : ''}|ps1`;
  m.needsUpdate = true;
  return material;
}

/** Retire l'effet PS1 d'un matériau. */
export function removePS1Style<T extends Material>(material: T): T {
  const m = material as unknown as PatchableMaterial;
  const st = m.userData.forgePS1 as { original: { onBeforeCompile: PatchableMaterial['onBeforeCompile']; customProgramCacheKey: PatchableMaterial['customProgramCacheKey'] } } | undefined;
  if (!st) return material;
  m.onBeforeCompile = st.original.onBeforeCompile;
  m.customProgramCacheKey = st.original.customProgramCacheKey;
  delete m.userData.forgePS1;
  m.needsUpdate = true;
  return material;
}

/** Applique `applyPS1Style` à tous les matériaux d'un objet (modèle glTF entier...). */
export function applyPS1StyleDeep(root: Object3D, snap = 160): void {
  root.traverse((o: Object3D) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((mat: Material) => applyPS1Style(mat, snap));
  });
}

const outlineMaterials = new Map<string, MeshBasicMaterial>();

function outlineMaterial(color: Color, thickness: number): MeshBasicMaterial {
  const key = `${color.getHexString()}:${thickness}`;
  let mat = outlineMaterials.get(key);
  if (mat) return mat;
  mat = new MeshBasicMaterial({ color, side: BackSide });
  const m = mat as unknown as PatchableMaterial;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uForgeOutline = { value: thickness };
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform float uForgeOutline;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += normalize(normal) * uForgeOutline;');
  };
  m.customProgramCacheKey = () => `outline:${thickness}`;
  outlineMaterials.set(key, mat);
  return mat;
}

/**
 * Contour « cartoon » très peu coûteux (technique de la coque inversée) : un double du maillage,
 * légèrement gonflé et rendu de dos. Parfait pour un style dessiné (Paradox, low poly...).
 *
 * Les maillages à normales lisses donnent le meilleur résultat ; sur un cube à arêtes vives,
 * les coins peuvent s'ouvrir légèrement. Pour surligner un objet visé, préférez `postfx.setHighlight`.
 *
 * @returns les coques créées (pour pouvoir les retirer)
 */
export function addOutline(root: Object3D, options: { color?: number | string; thickness?: number } = {}): Mesh[] {
  const color = new Color(options.color ?? 0x111111);
  const thickness = options.thickness ?? 0.03;
  const mat = outlineMaterial(color, thickness);
  const hulls: Mesh[] = [];
  const targets: Mesh[] = [];
  root.traverse((o: Object3D) => {
    const mesh = o as Mesh;
    if (mesh.isMesh && !mesh.userData.forgeOutline) targets.push(mesh);
  });
  for (const mesh of targets) {
    const hull = new Mesh(mesh.geometry, mat);
    hull.userData.forgeOutline = true;
    hull.castShadow = false;
    hull.receiveShadow = false;
    hull.raycast = () => {}; // invisible aux raycasts de sélection
    mesh.add(hull);
    hulls.push(hull);
  }
  return hulls;
}

/** Retire les contours ajoutés par `addOutline`. */
export function removeOutline(root: Object3D): void {
  const hulls: Object3D[] = [];
  root.traverse((o: Object3D) => o.userData.forgeOutline && hulls.push(o));
  hulls.forEach((h) => h.removeFromParent());
}
