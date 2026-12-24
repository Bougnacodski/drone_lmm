import { defineConfig } from 'electron-vite'

// The defaults match this repository: src/main/index.ts, src/preload/index.ts
// and src/renderer/index.html are found without extra settings.
export default defineConfig({
  main: {},
  preload: {
    build: {
      // A sandboxed preload script has to be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {},
})
