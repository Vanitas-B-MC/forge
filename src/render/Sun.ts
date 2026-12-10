import { DirectionalLight, Vector3, type ColorRepresentation, type Object3D } from 'three';

export interface SunOptions {
  color?: ColorRepresentation;
  intensity?: number;
  /** Direction d'où vient la lumière (sera normalisée). */
  direction?: { x: number; y: number; z: number };
  /** Demi-taille de la zone couverte par les ombres autour du joueur (m). */
  shadowRadius?: number;
  shadowMapSize?: number;
  castShadow?: boolean;
}

/**
 * Lumière directionnelle dont la zone d'ombre suit une cible (le joueur).
 * Une shadow map de taille fixe couvre ainsi un monde de taille illimitée, avec une bonne netteté.
 * La position est alignée sur les texels pour éviter le scintillement des ombres en mouvement.
 */
export class Sun {
  readonly light: DirectionalLight;
  readonly direction = new Vector3();
  private radius: number;
  private readonly tmp = new Vector3();

  constructor(parent: Object3D, o: SunOptions = {}) {
    this.light = new DirectionalLight(o.color ?? 0xffffff, o.intensity ?? 2.5);
    this.direction.set(o.direction?.x ?? 0.5, o.direction?.y ?? 1, o.direction?.z ?? 0.3).normalize();
    this.radius = o.shadowRadius ?? 40;
    const l = this.light;
    l.castShadow = o.castShadow ?? true;
    l.shadow.mapSize.set(o.shadowMapSize ?? 2048, o.shadowMapSize ?? 2048);
    l.shadow.bias = -0.0005;
    l.shadow.normalBias = 0.03;
    this.setShadowRadius(this.radius);
    parent.add(l);
    parent.add(l.target);
  }

  setShadowRadius(r: number): void {
    this.radius = r;
    const cam = this.light.shadow.camera;
    cam.left = -r;
    cam.right = r;
    cam.top = r;
    cam.bottom = -r;
    cam.near = 0.5;
    cam.far = r * 6;
    cam.updateProjectionMatrix();
  }

  setMapSize(size: number): void {
    const s = this.light.shadow;
    if (s.mapSize.x === size) return;
    s.mapSize.set(size, size);
    s.map?.dispose();
    s.map = null;
  }

  setDirection(x: number, y: number, z: number): void {
    this.direction.set(x, y, z).normalize();
  }

  /** À appeler chaque frame avec la position du joueur / de la caméra. */
  follow(target: { x: number; y: number; z: number }): void {
    // Alignement sur la grille des texels de la shadow map.
    const texel = (this.radius * 2) / this.light.shadow.mapSize.x;
    const t = this.tmp.set(
      Math.round(target.x / texel) * texel,
      Math.round(target.y / texel) * texel,
      Math.round(target.z / texel) * texel,
    );
    this.light.target.position.copy(t);
    this.light.position.copy(t).addScaledVector(this.direction, this.radius * 3);
    this.light.target.updateMatrixWorld();
  }
}
