import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Deux modes :
//  - `vite` / `vite build --mode demo` : sert et construit la démo (dossier demo/)
//  - `vite build --mode lib`           : construit la bibliothèque dist/forge.js
export default defineConfig(({ mode }) => {
  if (mode === 'lib') {
    return {
      build: {
        outDir: 'dist',
        emptyOutDir: true,
        sourcemap: true,
        lib: {
          entry: resolve(__dirname, 'src/index.ts'),
          formats: ['es'],
          fileName: () => 'forge.js',
        },
        rollupOptions: {
          // Three.js reste une dépendance du jeu, jamais embarquée dans le moteur.
          external: [/^three($|\/)/],
        },
      },
    };
  }
  return {
    root: 'demo',
    // Chemin relatif : la démo fonctionne telle quelle sur GitHub Pages.
    base: './',
    resolve: { alias: { forge: resolve(__dirname, 'src/index.ts') } },
    build: { outDir: resolve(__dirname, 'dist-demo'), emptyOutDir: true, target: 'es2022' },
  };
});
