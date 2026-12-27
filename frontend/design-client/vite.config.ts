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

/**
 * Keep the Home first screen's synchronous preload list focused on the large
 * entry chunks. Tiny shared helper chunks are still statically imported by the
 * entry and resolve from the local `design-app://` protocol, but flooding the
 * HTML head with dozens of sub-96 KiB preload links delays HTML parsing and
 * bloats the cold-start shell.
 */
function pruneSmallModulePreloads(maxSmallBytes = 96 * 1024, maxLinks = 8) {
  return {
    name: 'futureox-prune-small-modulepreloads',
    apply: 'build' as const,
    enforce: 'post' as const,
    generateBundle: {
      // Run after Vite's post-order bundle hooks finish rewriting dynamic
      // preload lists into chunks so measured byte lengths match the final
      // emitted files when enforcing the 4 MiB Home linked-JS budget.
      order: 'post' as const,
      handler(_options: unknown, bundle: Record<string, { type: string; fileName?: string; code?: string; source?: unknown }>) {
        const sizes = new Map<string, number>()
        for (const item of Object.values(bundle)) {
          if (item?.type === 'chunk' && typeof item.code === 'string' && typeof item.fileName === 'string')
            sizes.set(item.fileName, Buffer.byteLength(item.code))
        }
        for (const item of Object.values(bundle)) {
          if (item?.type !== 'asset' || typeof item.fileName !== 'string' || !item.fileName.endsWith('.html') || typeof item.source !== 'string') continue
          // Keep Home's largest shared chunks within the startup link budget.
          const size = (file: string) => sizes.get(file) ?? sizes.get(`assets/${file}`) ?? 0
          // Cycles in the shared editor graph can put the entry back into its
          // own preload list. Its module script already starts that request.
          const entries = new Set([...item.source.matchAll(/<script\b[^>]*\bsrc="\.?\/?(?:assets\/)?([^"]+\.js)"/g)]
            .map(match => match[1]))
          const tags = /[ \t]*<link rel="modulepreload"[^>]*href="\.?\/?(?:assets\/)?([^"]+\.js)"[^>]*>\r?\n?/g
          const links = [...item.source.matchAll(tags)].map(match => match[1])
            .filter(file => !entries.has(file) && size(file) >= maxSmallBytes)
            .sort((a, b) => size(b) - size(a))
          let bytes = [...entries].reduce((total, entry) => total + size(entry), 0)
          const keep = new Set<string>()
          for (const file of links) {
            if (keep.size >= maxLinks) break
            if (keep.has(file) || bytes + size(file) >= 4 * 1024 * 1024) continue
            keep.add(file)
            bytes += size(file)
          }
          item.source = item.source.replace(tags, (tag: string, file: string) => keep.has(file) ? tag : '')
        }
      },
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
      // Only the Home entry imports the inspector pencil before opening a
      // document. Keep the editor's own toolbar imports synchronous.
      process.platform === 'win32' && {
        name: 'futureox-windows-defer-inspector-pencil',
        apply: 'build' as const,
        enforce: 'pre' as const,
        resolveId(source: string, importer?: string) {
          if (source === './CanvasFreehandToolbar' && importer?.endsWith('/src/App.tsx'))
            return fileURLToPath(new URL('./src/app-pencil-toolbar.tsx', import.meta.url))
        },
      },
      react(),
      dedupeKernelWasmAsset(),
      devKernelWasmFallback(),
      productionPublicAssets({
        expectedWasmSha256: identity.producerWasmInputSha256,
        requireWasm: command === 'build',
      }),
      pruneSmallModulePreloads(),
    ],
    worker: {
      plugins: () => [dedupeKernelWasmAsset()],
    },
    server: { port: 1430 },
    build: {
      sourcemap: process.env.VITE_SOURCEMAP !== '0',
      // The packaged renderer runs only in the pinned Electron 44.7.0 runtime
      // (Chromium 152). Targeting that engine avoids lowering syntax/CSS for
      // older browsers, and native modulepreload is available without the
      // Vite modulepreload polyfill.
      target: 'chrome152',
      modulePreload: { polyfill: false },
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
              // Keep the Editor class separate from the Home entry. Leave its
              // shared dependencies available to smaller windows without the editor.
              { name: 'editor-engine', test: /src[\\/]engine\.ts$/, includeDependenciesRecursively: false },
              // Keep PrototypePlayer-only media/transition runtime helpers out of the core
              // PrototypePlayer shell chunk without creating a cycle with shared prototype.ts.
              {
                name: 'prototype-runtime',
                test: /src[\\/](?:prototype-audio-bridge|prototype-overlay-transitions|PrototypeVideoLayer)\.(?:ts|tsx)$/,
                includeDependenciesRecursively: false,
              },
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
