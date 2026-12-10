import type { Object3D } from 'three';
import type { Body } from '../physics/Body';
import { defineComponent } from './World';

/** Objet Three.js affiché pour l'entité. Ajouté automatiquement à la scène, retiré à la destruction. */
export const Renderable = defineComponent('Renderable', () => ({ object: null as unknown as Object3D }));

/**
 * Corps physique de l'entité. Ajouté au monde physique, retiré à la destruction.
 * Avec `Renderable`, la position de l'objet suit le corps (interpolée, donc fluide).
 */
export const RigidBody = defineComponent('RigidBody', () => ({ body: null as unknown as Body }));

/** Durée de vie (s) : l'entité est détruite automatiquement à 0 (projectiles, effets...). */
export const Lifetime = defineComponent('Lifetime', () => ({ remaining: 1 }));
