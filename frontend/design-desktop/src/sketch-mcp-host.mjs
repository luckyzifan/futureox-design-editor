import { pathToFileURL } from 'node:url'
import { desktopMcpPaths, safeMcpFailureReason } from './figma-mcp-host.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'

const reportSketchMcpHostError = createHostErrorReporter()

/** Starts the loopback Sketch-compatible MCP server for one enabled automation session.
 * The bearer token stays the bridge token. Status and errors must not repeat it. */
export function attachSketchMcp(bridge, start) {
  const hosts = new Map()
  let published = null
  let generation = 0
  let closingHosts = Promise.resolve()
  const rawClose = bridge.close.bind(bridge)
  const rawStatus = bridge.status.bind(bridge)
  const rawConnection = bridge.connection.bind(bridge)
  bridge.close = () => {
    generation++
    const activeHosts = [...hosts.values()]
    hosts.clear()
    published = null
    const closing = rawClose()
    if (activeHosts.length) {
      closingHosts = closingHosts
        .then(() => Promise.allSettled(activeHosts.map(host => host?.close?.())))
        .then(() => undefined, () => undefined)
    }
    return Promise.all([closingHosts, Promise.resolve(closing).catch(() => undefined)]).then(() => closing)
  }
  bridge.status = () => {
    const status = rawStatus()
    if (!published || status.sessionId !== published.sessionId) return status
    return { ...status, sketchMcp: published.info }
  }
  bridge.connection = () => {
    const value = rawConnection()
    if (!value || !published || published.sessionId !== value.sessionId || !published.info.url) return value
    return { ...value, sketchMcp: { url: published.info.url, transport: 'http', protocol: '2025-11-25' } }
  }
  const changed = () => { if (typeof bridge.onChange === 'function') bridge.onChange() }
  return {
    async afterEnable(config) {
      const stale = () => ({ ...config, sketchMcp: { available: false, reason: 'session-changed' } })
      if (bridge.active?.sessionId !== config.sessionId) return stale()
      const request = ++generation
      const current = () => request === generation && bridge.active?.sessionId === config.sessionId
      let host
      try {
        const previousHosts = [...hosts.values()]
        if (previousHosts.length) {
          hosts.clear()
          published = null
          const closing = closingHosts
            .then(() => Promise.allSettled(previousHosts.map(async previous => {
              try { await previous?.close?.() } catch { reportSketchMcpHostError('sketch-mcp-close') }
            })))
            .then(() => undefined, () => undefined)
          closingHosts = closing
          await closing
        } else {
          await closingHosts
        }
        if (!current()) return stale()
        host = await start(config)
        if (!current()) {
          const discarded = host
          host = undefined
          await discarded?.close?.()
          return stale()
        }
        if (host?.url) hosts.set(config.sessionId, host)
        const info = host?.url ? { url: host.url, transport: 'http' } : { available: false, reason: host?.reason || 'unavailable' }
        published = { sessionId: config.sessionId, info }
        changed()
        return { ...config, sketchMcp: host?.url ? { ...info, protocol: '2025-11-25' } : info }
      } catch (error) {
        if (host && hosts.get(config.sessionId) === host) hosts.delete(config.sessionId)
        try { await host?.close?.() } catch { reportSketchMcpHostError('sketch-mcp-close') }
        if (!current()) return stale()
        reportSketchMcpHostError('sketch-mcp-start')
        const reason = safeMcpFailureReason(error, config.token)
        const info = { available: false, reason }
        if (bridge.active?.sessionId === config.sessionId) { published = { sessionId: config.sessionId, info }; changed() }
        return { ...config, sketchMcp: info }
      }
    },
  }
}

export async function startDesktopSketchMcp(config, resourcesPath) {
  const { startLoopbackSketchMcp } = await import(pathToFileURL(desktopMcpPaths(resourcesPath).sketchHttp).href)
  return startLoopbackSketchMcp({
    endpoint: config.endpoint,
    sessionId: config.sessionId,
    token: config.token,
    connectTimeoutMs: 2000,
  })
}
