import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { parseRenderDiagnosticBuildIdentity, renderDiagnosticBuildIdentity } from '../design-desktop/scripts/render-diagnostic-build.mjs'
import { devKernelWasmFallback, productionPublicAssets } from './scripts/production-public.mjs'

/**
 * Prevent Vite from emitting a duplicate content-hashed copy of
 * `design_kernel_bg.wasm` into `dist/renderer/assets/`. Runtime callers load
 * the single canonical `/kernel/design_kernel_bg.wasm` copied by
 * `productionPublicAssets`, saving an entire WASM binary inside `app.asar`.
 */
function dedupeKernelWasmAsset() {
  return {
    name: 'futureox-dedupe-kernel-wasm-asset',
    apply: 'build' as const,
    transform(code: string, id: string) {
      if (!id.replace(/\\/g, '/').endsWith('/src/generated/design-kernel/design_kernel.js')) return null
      const replaced = code.replace(
        /new URL\(['"]design_kernel_bg\.wasm['"],\s*import\.meta\.url\)/g,
        "'/kernel/design_kernel_bg.wasm'",
      )
      return replaced === code ? null : { code: replaced, map: null }
    },
  }
}

export default defineConfig(async ({ command }) => {
  const identity = parseRenderDiagnosticBuildIdentity(process.env.FUTUREOX_RENDER_DIAGNOSTIC_BUILD_IDENTITY) ??
    await renderDiagnosticBuildIdentity(fileURLToPath(new URL('../../', import.meta.url)), command)
  return {
    cacheDir: fileURLToPath(new URL('./.cache/vite', import.meta.url)),
    define: { __CORE_RENDER_DIAGNOSTIC_BUILD__: JSON.stringify(identity) },
    plugins: [
      react(),
      dedupeKernelWasmAsset(),
      devKernelWasmFallback(),
      productionPublicAssets({
        expectedWasmSha256: identity.producerWasmInputSha256,
        requireWasm: command === 'build',
      }),
    ],
    worker: {
      plugins: () => [dedupeKernelWasmAsset()],
    },
    server: { port: 1430 },
    build: {
      sourcemap: process.env.VITE_SOURCEMAP !== '0',
      // Pure-local Electron desktop builds package uncompressed assets into
      // app.asar; skip per-chunk gzip size reporting that only burns build CPU.
      reportCompressedSize: false,
      rolldownOptions: {
        input: ['index.html', 'prototype.html', 'assistant.html'].map(entry => fileURLToPath(new URL(entry, import.meta.url))),
        output: {
          // Release packages ship source maps for module attribution; they
          // never open embedded source text. Omitting sourcesContent avoids
          // serializing/copying the entire renderer source tree into every map.
          sourcemapExcludeSources: true,
          codeSplitting: {
            groups: [
              { name: 'vite-preload', test: /vite\/preload-helper/ },
              { name: 'vendor-react', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
              { name: 'vendor-icons', test: /node_modules[\\/]lucide-react[\\/]/ },
              { name: 'vendor-quickjs', test: /node_modules[\\/](?:quickjs-emscripten-core|@jitl[\\/]quickjs-wasmfile-release-sync|@jitl[\\/]quickjs-ffi-types)[\\/]/ },
              { name: 'vendor-fig-codec', test: /node_modules[\\/](?:kiwi-schema|fzstd)[\\/]/ },
              { name: 'vendor-xml', test: /node_modules[\\/]@xmldom[\\/]/ },
            ],
          },
        },
      },
    },
  }
})
