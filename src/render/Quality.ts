/** Préréglages de qualité graphique. Modifiables à chaud via `engine.renderer.setQuality()`. */
export interface QualitySettings {
  /** Plafond du devicePixelRatio (écrans Retina / 4K). */
  maxPixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  /** Anticrénelage FXAA en post-process (le MSAA natif n'est choisi qu'à la création). */
  fxaa: boolean;
  bloom: boolean;
  /** Baisse automatiquement la résolution interne si les FPS chutent. */
  dynamicResolution: boolean;
  /** Résolution interne minimale (0.5 = moitié) en résolution dynamique. */
  minResolutionScale: number;
  /** Distance de rendu suggérée (le jeu peut l'appliquer à camera.far / au brouillard). */
  drawDistance: number;
}

export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

export const QualityPresets: Record<QualityLevel, QualitySettings> = {
  low: {
    maxPixelRatio: 1,
    shadows: false,
    shadowMapSize: 512,
    fxaa: false,
    bloom: false,
    dynamicResolution: true,
    minResolutionScale: 0.5,
    drawDistance: 150,
  },
  medium: {
    maxPixelRatio: 1.25,
    shadows: true,
    shadowMapSize: 1024,
    fxaa: true,
    bloom: false,
    dynamicResolution: true,
    minResolutionScale: 0.6,
    drawDistance: 250,
  },
  high: {
    maxPixelRatio: 1.5,
    shadows: true,
    shadowMapSize: 2048,
    fxaa: true,
    bloom: true,
    dynamicResolution: true,
    minResolutionScale: 0.7,
    drawDistance: 400,
  },
  ultra: {
    maxPixelRatio: 2,
    shadows: true,
    shadowMapSize: 4096,
    fxaa: true,
    bloom: true,
    dynamicResolution: false,
    minResolutionScale: 1,
    drawDistance: 800,
  },
};

/** Devine un niveau de départ raisonnable à partir du matériel. */
export function detectQuality(): QualityLevel {
  if (typeof navigator === 'undefined') return 'high';
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency ?? 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  if (mobile || cores <= 2 || memory <= 2) return 'low';
  if (cores <= 4 || memory <= 4) return 'medium';
  return 'high';
}
