import { isDirectInvocation, parseOptions, redactBridgeToken } from './cli.mjs'
import { startLoopbackFigmaMcp } from './figma-http.mjs'
import { SketchCompatibilityBackend } from './sketch-compat.mjs'
import { SocketDesignBackend } from './socket-backend.mjs'

export const DEFAULT_SKETCH_MCP_PORT = 31126
export const SKETCH_MCP_INSTRUCTIONS = 'Partial local Sketch compatibility for an authorized Futureox document over loopback Streamable HTTP. Read tools and grant-scoped local Sketch writes depend on the desktop grant; run_code is available only for a write-authorized grant and executes bounded Sketch Plugin API code in the existing isolated QuickJS host. No network access or host filesystem/process access is granted.'

/** Loopback Streamable HTTP transport for the existing Sketch compatibility catalog.
 * The same bridge token and desktop grant remain required; this adds no authority. */
export async function startLoopbackSketchMcp({
  endpoint, sessionId, token, backend, host = '127.0.0.1', port,
  allowPortFallback, allowUnauthenticatedLoopback,
  connectTimeoutMs = 10000,
} = {}) {
  let owned
  let source = backend
  if (!source) {
    const socket = new SocketDesignBackend({ endpoint, sessionId, token, connectTimeoutMs })
    const sketch = new SketchCompatibilityBackend({
      connect: () => socket.connect(),
      terminalSignal: socket.terminalSignal,
      close: () => socket.close(),
    })
    owned = async () => { await sketch.close?.() }
    source = sketch
  }
  let server
  try {
    server = await startLoopbackFigmaMcp({
      backend: source,
      token,
      host,
      port,
      allowPortFallback,
      allowUnauthenticatedLoopback,
      defaultPort: DEFAULT_SKETCH_MCP_PORT,
      instructions: SKETCH_MCP_INSTRUCTIONS,
      advertisedHost: host === '127.0.0.1' ? 'localhost' : undefined,
    })
  } catch (error) {
    await owned?.()
    throw error
  }
  return {
    ...server,
    close: async () => {
      await server.close()
      await owned?.()
    },
  }
}

function parsePort(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,5}$/.test(value) || Number(value) > 65535) {
    throw new Error('--port requires an integer between 0 and 65535')
  }
  return Number(value)
}

export function extractHttpFlags(argv, env = process.env) {
  const forward = []
  const envPort = env.FUTUREOX_SKETCH_MCP_PORT?.trim()
  let port
  let allowUnauthenticatedLoopback = env.FUTUREOX_SKETCH_UNAUTHENTICATED_LOOPBACK === '1' || env.FUTUREOX_SKETCH_UNAUTHENTICATED_LOOPBACK === 'true'
    ? true
    : undefined
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--allow-unauthenticated-loopback') {
      allowUnauthenticatedLoopback = true
      continue
    }
    if (flag === '--port' || flag.startsWith('--port=')) {
      port = parsePort(flag === '--port' ? argv[++i] : flag.slice(7))
      continue
    }
    forward.push(flag)
  }
  if (port === undefined && envPort) port = parsePort(envPort)
  return { forward, port, allowUnauthenticatedLoopback }
}

async function main(argv = process.argv.slice(2)) {
  const { forward, port, allowUnauthenticatedLoopback } = extractHttpFlags(argv)
  const options = parseOptions(forward, process.env, { allowSketchCatalog: true })
  if (options.help) {
    process.stderr.write('Futureox Design Sketch-compatible MCP (loopback Streamable HTTP)\nUsage: node src/sketch-http.mjs --socket ABSOLUTE_SOCKET_PATH --session SESSION_ID [--port 31126] [--allow-unauthenticated-loopback]\nToken: FUTUREOX_DESIGN_BRIDGE_TOKEN. The URL is printed to stderr. Clients send Authorization: Bearer <token> unless --allow-unauthenticated-loopback is set.\nThe desktop app starts this listener when local automation is enabled. Use this command when that listener is unavailable.\n')
    return
  }
  const server = await startLoopbackSketchMcp({
    endpoint: options.endpoint, sessionId: options.sessionId, token: options.token,
    port, allowUnauthenticatedLoopback,
  })
  const authNote = server.requiresBearer
    ? 'Send Authorization: Bearer with FUTUREOX_DESIGN_BRIDGE_TOKEN. The token is not printed.'
    : 'Loopback-only unauthenticated mode enabled for local Sketch-compatible clients.'
  process.stderr.write(`Futureox Sketch MCP listening on ${server.url}\n${authNote}\n`)
  await new Promise(resolve => {
    const stop = () => { void server.close().then(resolve) }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}

if (isDirectInvocation(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`[futureox-sketch-mcp] ${redactBridgeToken(error?.message ?? error)}\n`)
    process.exitCode = 1
  })
}
