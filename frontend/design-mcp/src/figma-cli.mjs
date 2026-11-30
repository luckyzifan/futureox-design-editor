#!/usr/bin/env node
import { DesignMcpServer } from './server.mjs'
import { SocketDesignBackend } from './socket-backend.mjs'
import { FIGMA_ASSET_LIMIT, FIGMA_MCP_INSTRUCTIONS, FigmaFacade } from './figma-facade.mjs'
import { TemporaryAssetStore, startTemporaryAssetServer } from './figma-assets.mjs'
import { LocalMediaUploadStore } from './figma-weave-upload.mjs'
import { isDirectInvocation, parseOptions } from './cli.mjs'

export async function main(argv = process.argv.slice(2)) {
  const options = parseOptions(argv)
  if (options.help) {
    process.stderr.write('Futureox Design Figma-shaped MCP (stdio, MCP 2025-11-25)\nUsage: <packaged Electron or Node> <design-mcp>/src/figma-cli.mjs\nToken: FUTUREOX_DESIGN_BRIDGE_TOKEN environment variable.\nTools follow common Figma MCP names and call the existing Design API. The full design_* catalog remains src/cli.mjs.\n')
    return
  }
  const socket = new SocketDesignBackend(options)
  const operation = await socket.connect()
  const assets = new TemporaryAssetStore()
  const uploads = new LocalMediaUploadStore()
  const assetsServer = await startTemporaryAssetServer({ token: options.token, store: assets, uploads })
  const backend = new FigmaFacade({
    execute: (request, context) => operation.execute(request, context),
    methods: [...operation.methods.values()],
    scope: operation.scope,
    target: operation.target,
    terminalSignal: socket.terminalSignal,
    localSessionId: options.sessionId,
    assets,
    uploads,
    assetBaseUrl: assetsServer.url,
    pluginRun: true,
  })
  const server = new DesignMcpServer({ backend, instructions: FIGMA_MCP_INSTRUCTIONS, artifactCount: FIGMA_ASSET_LIMIT }).start()
  const stop = () => { void server.close() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try { await server.done }
  finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); socket.close(); await assetsServer.close() }
}

if (isDirectInvocation(import.meta.url)) {
  main().catch(error => { process.stderr.write(`[futureox-figma-mcp] ${error.message}\n`); process.exitCode = 1 })
}
