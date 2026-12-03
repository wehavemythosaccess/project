import { defineConfig } from 'vite';

// The page imports ../module/src/assemble.ts, which lives outside this directory.
export default defineConfig({
  build: { target: 'es2022' },
  // Read VITE_STDB_URL and VITE_STDB_DB from ../.env (only VITE_ variables reach the browser).
  envDir: '..',
  server: { fs: { allow: ['..'] } },
});
