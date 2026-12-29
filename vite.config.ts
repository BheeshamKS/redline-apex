import { defineConfig } from 'vite';

// Relative asset URLs in the build let the same dist/ work at the domain root
// (Vercel) and under a sub-path (GitHub Pages project site).
export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : '/',
  build: { target: 'es2022', chunkSizeWarningLimit: 700 },
}));
