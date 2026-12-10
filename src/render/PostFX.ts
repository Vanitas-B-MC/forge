import { Color, Vector2, type Camera, type Object3D, type Scene, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { GradeShader, RetroShader } from './shaders';

/**
 * Chaîne de post-process. Désactivée entièrement (rendu direct, le plus rapide) tant qu'aucun effet n'est actif.
 *
 * Ordre : rendu → contour de sélection → bloom → sortie sRGB → rétro PS1 → étalonnage → FXAA.
 *
 * ```ts
 * fx.bloom.enabled = true; fx.bloom.strength = 0.8;
 * fx.retro.enabled = true; fx.retro.pixelSize = 4;        // look PS1
 * fx.grade.enabled = true; fx.grade.vignette = 0.6; fx.grade.grain = 0.08;  // horreur
 * fx.setHighlight([coffre], 0xffcc00);                    // contour de l'objet visé
 * ```
 */
export class PostFX {
  readonly composer: EffectComposer;
  private renderPass: RenderPass;
  private outlinePass: OutlinePass;
  private bloomPass: UnrealBloomPass;
  private outputPass: OutputPass;
  private retroPass: ShaderPass;
  private gradePass: ShaderPass;
  private fxaaPass: ShaderPass;
  private size = new Vector2(1, 1);
  private pixelRatio = 1;

  /** Bloom (halo lumineux). Idéal avec des matériaux emissive (bioluminescence, néons). */
  readonly bloom = {
    enabled: false,
    strength: 0.6,
    radius: 0.4,
    /** Luminance au-delà de laquelle un pixel « brille ». */
    threshold: 0.85,
  };

  /** Look rétro PS1 : pixels, couleurs réduites, tramage. */
  readonly retro = {
    enabled: false,
    pixelSize: 3,
    colorDepth: 32,
    dither: 1,
  };

  /** Étalonnage colorimétrique et effets de caméra. */
  readonly grade = {
    enabled: false,
    brightness: 0,
    contrast: 1,
    saturation: 1,
    tint: new Color(1, 1, 1),
    vignette: 0.25,
    vignetteSoftness: 0.5,
    grain: 0,
    chromaticAberration: 0,
  };

  /** FXAA : anticrénelage peu coûteux. */
  readonly fxaa = { enabled: false };

  constructor(
    private readonly renderer: WebGLRenderer,
    scene: Scene,
    camera: Camera,
  ) {
    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(scene, camera);
    this.outlinePass = new OutlinePass(new Vector2(1, 1), scene, camera);
    this.outlinePass.edgeStrength = 4;
    this.outlinePass.edgeThickness = 1.5;
    this.outlinePass.enabled = false;
    this.bloomPass = new UnrealBloomPass(new Vector2(1, 1), 0.6, 0.4, 0.85);
    this.outputPass = new OutputPass();
    this.retroPass = new ShaderPass(RetroShader);
    this.gradePass = new ShaderPass(GradeShader);
    this.fxaaPass = new ShaderPass(FXAAShader);

    for (const p of [this.renderPass, this.outlinePass, this.bloomPass, this.outputPass, this.retroPass, this.gradePass, this.fxaaPass]) {
      this.composer.addPass(p);
    }
  }

  /** Vrai si au moins un effet est actif (sinon l'Engine rend directement). */
  get active(): boolean {
    return this.bloom.enabled || this.retro.enabled || this.grade.enabled || this.fxaa.enabled || this.outlinePass.enabled;
  }

  setScene(scene: Scene, camera: Camera): void {
    this.renderPass.scene = scene;
    this.renderPass.camera = camera;
    this.outlinePass.renderScene = scene;
    this.outlinePass.renderCamera = camera;
  }

  /** Contour coloré autour d'objets (sélection, interaction). Tableau vide = désactivé. */
  setHighlight(objects: Object3D[], color: number | string = 0xffffff, hiddenColor?: number | string): void {
    this.outlinePass.selectedObjects = objects;
    this.outlinePass.visibleEdgeColor.set(color);
    this.outlinePass.hiddenEdgeColor.set(hiddenColor ?? color);
    this.outlinePass.enabled = objects.length > 0;
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.size.set(width, height);
    this.pixelRatio = pixelRatio;
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  }

  render(dt: number): void {
    const b = this.bloomPass;
    b.enabled = this.bloom.enabled;
    b.strength = this.bloom.strength;
    b.radius = this.bloom.radius;
    b.threshold = this.bloom.threshold;

    const r = this.retroPass;
    r.enabled = this.retro.enabled;
    r.uniforms.resolution.value = [this.size.x * this.pixelRatio, this.size.y * this.pixelRatio];
    r.uniforms.pixelSize.value = this.retro.pixelSize * this.pixelRatio;
    r.uniforms.colorDepth.value = this.retro.colorDepth;
    r.uniforms.dither.value = this.retro.dither;

    const g = this.gradePass;
    const gs = this.grade;
    g.enabled = gs.enabled;
    g.uniforms.time.value += dt;
    g.uniforms.brightness.value = gs.brightness;
    g.uniforms.contrast.value = gs.contrast;
    g.uniforms.saturation.value = gs.saturation;
    g.uniforms.tint.value = [gs.tint.r, gs.tint.g, gs.tint.b];
    g.uniforms.vignette.value = gs.vignette;
    g.uniforms.vignetteSoftness.value = gs.vignetteSoftness;
    g.uniforms.grain.value = gs.grain;
    g.uniforms.chromaticAberration.value = gs.chromaticAberration;

    this.fxaaPass.enabled = this.fxaa.enabled;
    if (this.fxaa.enabled) {
      const res = this.fxaaPass.uniforms.resolution.value as Vector2;
      res.set(1 / (this.size.x * this.pixelRatio), 1 / (this.size.y * this.pixelRatio));
    }

    this.composer.render(dt);
  }

  dispose(): void {
    this.composer.dispose();
    this.bloomPass.dispose();
    this.outlinePass.dispose();
    this.renderer.setRenderTarget(null);
  }
}
