/**
 * FORGE — moteur de jeu 3D pour navigateur, bâti sur Three.js.
 * Point d'entrée unique : `import { Engine, Scene, Shapes, ... } from 'forge-engine';`
 */

// Cœur
export { Engine, type EngineOptions, type EngineEvents } from './core/Engine';
export { Loop, type Time, type LoopOptions } from './core/Loop';
export { EventBus, type EventMap, type Listener } from './core/EventBus';
export { Pool } from './core/Pool';
export { StateMachine, type State } from './core/StateMachine';
export * from './core/math';

// ECS
export * from './ecs/index';

// Scènes
export { Scene, type Updatable } from './scene/Scene';
export { SceneManager, type SceneFactory } from './scene/SceneManager';

// Entrées, ressources, audio
export { Input, type AxisBinding } from './input/Input';
export { Assets, disposeObject, type AssetDescriptor, type Manifest, type AssetsOptions } from './assets/Assets';
export { AudioSystem, type Bus, type PlayOptions, type Play3DOptions } from './audio/Audio';

// Physique
export * from './physics/index';

// Rendu
export { Renderer, type RendererOptions } from './render/Renderer';
export { PostFX } from './render/PostFX';
export { QualityPresets, detectQuality, type QualityLevel, type QualitySettings } from './render/Quality';
export { applyPS1Style, removePS1Style, applyPS1StyleDeep, addOutline, removeOutline } from './render/materials';
export { InstancedGroup, createLOD, type InstanceTransform } from './render/Instancing';
export { Sun, type SunOptions } from './render/Sun';
export { Trail, type TrailOptions } from './render/Trail';
export { trimeshFromObject, boxFromObject, addStaticMesh, PhysicsDebugView } from './render/physicsBridge';

// Outils
export { Debug, DebugFolder } from './tools/Debug';
export { SaveSystem, type SaveOptions, type SlotInfo, type StorageLike } from './tools/Save';
export { Random, Noise, hashString, hash2, type FbmOptions } from './tools/Random';
export { createTerrain, type Terrain, type TerrainOptions } from './tools/Terrain';
export { ParticleSystem, type BurstOptions } from './tools/Particles';
export { NavGrid, type NavGridOptions, type NavPoint } from './tools/NavGrid';
export { ThirdPersonCamera, type ThirdPersonOptions } from './tools/ThirdPersonCamera';

export const VERSION = '0.3.0';
