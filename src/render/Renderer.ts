import {
  ACESFilmicToneMapping,
  PCFSoftShadowMap,
  SRGBColorSpace,
  WebGLRenderer,
  type Camera,
  type PerspectiveCamera,
  type Scene,
  type ToneMapping,
} from 'three';
import { PostFX } from './PostFX';
import { QualityPresets, type QualityLevel, type QualitySettings } from './Quality';

export interface RendererOptions {
  /** MSAA natif (fixé à la création du contexte). Défaut : true. */
  antialias?: boolean;
  quality?: QualityLevel | QualitySettings;
  toneMapping?: ToneMapping;
  toneMappingExposure?: number;
  /** FPS visés par la résolution dynamique. Défaut : 55. */
  targetFps?: number;
  /** Conserver le tampon (captures d'écran via canvas.toDataURL). */
  preserveDrawingBuffer?: boolean;
}

/**
 * Enveloppe du WebGLRenderer : redimensionnement automatique, plafond de pixel ratio,
 * qualité réglable à chaud, résolution dynamique, post-process.
 */
export class Renderer {
  readonly three: WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  postfx!: PostFX;
  quality: QualitySettings;
  /** Échelle de résolution interne (1 = native). Modifiée par la résolution dynamique. */
  resolutionScale = 1;
  targetFps: number;
  width = 1;
  height = 1;

  private camera: Camera | null = null;
  private resizeObserver: ResizeObserver;
  private frameTimeAvg = 1 / 60;
  private slowFrames = 0;
  private fastFrames = 0;
  private listeners: ((w: number, h: number) => void)[] = [];

  constructor(
    private readonly container: HTMLElement,
    options: RendererOptions = {},
  ) {
    this.three = new WebGLRenderer({
      antialias: options.antialias ?? true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    this.canvas = this.three.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.touchAction = 'none';
    this.canvas.tabIndex = 0;
    container.appendChild(this.canvas);

    this.three.outputColorSpace = SRGBColorSpace;
    this.three.toneMapping = options.toneMapping ?? ACESFilmicToneMapping;
    this.three.toneMappingExposure = options.toneMappingExposure ?? 1;
    this.three.shadowMap.type = PCFSoftShadowMap;

    this.targetFps = options.targetFps ?? 55;
    const q = options.quality ?? 'high';
    this.quality = { ...(typeof q === 'string' ? QualityPresets[q] : q) };
    this.applyQuality();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  /** Appelé par l'Engine après la création de la première scène. */
  initPostFX(scene: Scene, camera: Camera): void {
    this.postfx = new PostFX(this.three, scene, camera);
    this.applyQuality();
    this.resize();
  }

  setQuality(q: QualityLevel | Partial<QualitySettings>): void {
    this.quality = typeof q === 'string' ? { ...QualityPresets[q] } : { ...this.quality, ...q };
    if (!this.quality.dynamicResolution) this.resolutionScale = 1;
    this.applyQuality();
    this.resize();
  }

  private applyQuality(): void {
    const q = this.quality;
    this.three.shadowMap.enabled = q.shadows;
    this.three.shadowMap.needsUpdate = true;
    if (this.postfx) {
      this.postfx.bloom.enabled = q.bloom;
      this.postfx.fxaa.enabled = q.fxaa;
    }
  }

  /** Taille de shadow map conseillée par la qualité courante (utilisée par `Sun`). */
  get shadowMapSize(): number {
    return this.quality.shadowMapSize;
  }

  get pixelRatio(): number {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    return Math.min(dpr, this.quality.maxPixelRatio) * this.resolutionScale;
  }

  /** Abonnement aux changements de taille. */
  onResize(fn: (w: number, h: number) => void): () => void {
    this.listeners.push(fn);
    return () => (this.listeners = this.listeners.filter((f) => f !== fn));
  }

  setCamera(camera: Camera): void {
    this.camera = camera;
    this.updateCameraAspect();
  }

  resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.width = w;
    this.height = h;
    const pr = this.pixelRatio;
    this.three.setPixelRatio(pr);
    this.three.setSize(w, h, false);
    this.postfx?.setSize(w, h, pr);
    this.updateCameraAspect();
    for (const fn of this.listeners) fn(w, h);
  }

  private updateCameraAspect(): void {
    const cam = this.camera as PerspectiveCamera | null;
    if (cam && cam.isPerspectiveCamera) {
      cam.aspect = this.width / this.height;
      cam.updateProjectionMatrix();
    }
  }

  render(scene: Scene, camera: Camera, dt: number): void {
    if (this.postfx?.active) this.postfx.render(dt);
    else this.three.render(scene, camera);
  }

  /**
   * Résolution dynamique : si la frame dure trop longtemps de façon soutenue,
   * on baisse la résolution interne ; on remonte doucement quand il y a de la marge.
   */
  updateDynamicResolution(frameSeconds: number): void {
    if (!this.quality.dynamicResolution || frameSeconds <= 0) return;
    this.frameTimeAvg += (frameSeconds - this.frameTimeAvg) * 0.05;
    const target = 1 / this.targetFps;
    if (this.frameTimeAvg > target * 1.1) {
      this.fastFrames = 0;
      if (++this.slowFrames > 45 && this.resolutionScale > this.quality.minResolutionScale) {
        this.resolutionScale = Math.max(this.quality.minResolutionScale, this.resolutionScale - 0.1);
        this.slowFrames = 0;
        this.resize();
      }
    } else if (this.frameTimeAvg < target * 0.8) {
      this.slowFrames = 0;
      if (++this.fastFrames > 180 && this.resolutionScale < 1) {
        this.resolutionScale = Math.min(1, this.resolutionScale + 0.05);
        this.fastFrames = 0;
        this.resize();
      }
    } else {
      this.slowFrames = 0;
      this.fastFrames = 0;
    }
  }

  /** Statistiques GPU de la dernière frame. */
  get info(): { drawCalls: number; triangles: number; geometries: number; textures: number; programs: number } {
    const i = this.three.info;
    return {
      drawCalls: i.render.calls,
      triangles: i.render.triangles,
      geometries: i.memory.geometries,
      textures: i.memory.textures,
      programs: i.programs?.length ?? 0,
    };
  }

  /** Capture PNG du canvas (nécessite `preserveDrawingBuffer` ou un appel juste après le rendu). */
  screenshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  /** Compile les shaders d'une scène à l'avance pour éviter les saccades à la première apparition. */
  async precompile(scene: Scene, camera: Camera): Promise<void> {
    const r = this.three as WebGLRenderer & { compileAsync?: (s: Scene, c: Camera) => Promise<unknown> };
    if (r.compileAsync) await r.compileAsync(scene, camera);
    else this.three.compile(scene, camera);
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.postfx?.dispose();
    this.three.dispose();
    this.canvas.remove();
  }
}
