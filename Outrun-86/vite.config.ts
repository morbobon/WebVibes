import { defineConfig } from 'vite';

// base './' → the build works from any subpath (GitHub Pages project sites).
export default defineConfig({
  base: './',
  build: { target: 'es2022' },
});
