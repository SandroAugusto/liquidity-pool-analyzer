/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';

// The Orca core math ships as WebAssembly imported as an ES module
// (@orca-so/whirlpools-core, browser build); vite-plugin-wasm loads it.
export default defineConfig({
  plugins: [wasm(), react()],
  build: { target: 'es2022' },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
