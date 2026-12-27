import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { APP_URL, CSP, isAppResource, isSafeSubresourceDataUrl, normalizeSafeExternalUrl, record, resourcePath, MAX_DOCUMENT_BYTES } from './security.mjs'

const previewUrl = new URL('prototype.html', APP_URL).href
const LIGHT_PREVIEW_BACKGROUND = '#eeeeef'
const DARK_PREVIEW_BACKGROUND = '#191919'
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const revision = value => Number.isSafeInteger(value) && value >= 0
const validOwner = value => typeof value === 'string' && /^[\da-f-]{36}$/.test(value)
const validAppearance = value => value === 'system' || value === 'light' || value === 'dark'
const snapshotLimit = Math.min(MAX_DOCUMENT_BYTES, 64 * 1024 * 1024)

function previewBackgroundColor(appearance, nativeTheme) {
  if (appearance === 'dark') return DARK_PREVIEW_BACKGROUND
  if (appearance === 'light') return LIGHT_PREVIEW_BACKGROUND
  return nativeTheme?.shouldUseDarkColors === true ? DARK_PREVIEW_BACKGROUND : LIGHT_PREVIEW_BACKGROUND
}

function checkSnapshot(input, opening) {
  record(input, ['owner', 'locale', 'frameOrder', 'sketchAppearance', 'reducedMotion', 'revision', 'start', 'page', 'selection', 'snapshot', 'follow', 'floating',
    ...(opening ? ['restart'] : [])])
  if (input.restart !== undefined && typeof input.restart !== 'boolean') throw new Error('Invalid prototype playback request')
  if (input.frameOrder !== undefined && !['ltr','rtl'].includes(input.frameOrder))
    throw new Error('Unsupported Sketch frame order')
  if (input.sketchAppearance !== undefined && !validAppearance(input.sketchAppearance))
    throw new Error('Unsupported Sketch appearance')
  if (input.reducedMotion !== undefined && typeof input.reducedMotion !== 'boolean')
    throw new Error('Invalid reduced motion preference')
  if (!validOwner(input.owner) || !revision(input.revision) || !['zh-CN', 'en'].includes(input.locale) ||
      !identifier(input.start) || !identifier(input.page) || input.selection !== null && !identifier(input.selection))
    throw new Error('Invalid prototype snapshot owner or frame')
  if (opening && (typeof input.follow !== 'boolean' || typeof input.floating !== 'boolean'))
    throw new Error('Invalid prototype window preferences')
  if ((input.follow !== undefined && typeof input.follow !== 'boolean') ||
      (input.floating !== undefined && typeof input.floating !== 'boolean'))
    throw new Error('Invalid prototype window preferences')
  if (opening || input.snapshot !== undefined) {
    if (typeof input.snapshot !== 'string' || Buffer.byteLength(input.snapshot) > snapshotLimit)
      throw new Error('Prototype snapshot exceeds the desktop window transfer limit')
  }
}

/** No workspace paths, special editor resource routes, storage or network are
 * shared with the preview. Serve only the production entry and static assets. */
function bundled(url) {
  if (!isAppResource(url)) return false
  const { pathname } = new URL(url)
  if (pathname.split('/').includes('..')) return false
  return pathname === '/prototype.html' ||
    /^\/fonts\/[A-Za-z0-9_./-]+\.ttf$/.test(pathname) ||
    pathname === '/kernel/design_kernel_bg.wasm' ||
    /^\/assets\/[A-Za-z0-9_.-]+\.(js|css|wasm|woff2?|ttf|png|svg)$/.test(pathname)
}

export function createPrototypeWindow({ session, BrowserWindow, ipcMain, shell, nativeTheme, getWindow, isSketch, root, preload, mime, platform = process.platform, renderPolicyArguments, onRendererGone }) {
  let active, partition
  function launchArguments() {
    const value = typeof renderPolicyArguments === 'function' ? renderPolicyArguments() : renderPolicyArguments
    if (value === undefined) return undefined
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item.length > 4096))
      throw new TypeError('Invalid prototype render policy arguments')
    return [...value]
  }
  function configureSession() {
    if (partition) return partition
    const isolated = session.fromPartition('design-prototype')
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.on('will-download', event => event.preventDefault())
    isolated.webRequest.onBeforeRequest((request, callback) => {
      const url = typeof request?.url === 'string' ? request.url : ''
      const isFrame = request?.resourceType === 'mainFrame' || request?.resourceType === 'subFrame'
      callback({
        cancel: !bundled(url) &&
          !(url.startsWith('blob:design-app://app/') && !isFrame) &&
          !isSafeSubresourceDataUrl(url, request?.resourceType),
      })
    })
    isolated.protocol.handle('design-app', async request => {
      if (request.method !== 'GET' || !bundled(request.url)) return new Response(null, { status: 403 })
      try {
        const file = await resourcePath(root, request.url)
        const data = await readFile(file)
        return new Response(data, { headers: {
          'Content-Type': mime[path.extname(file)], 'Content-Length': String(data.byteLength),
          'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff',
        } })
      } catch { return new Response(null, { status: 404 }) }
    })
    partition = isolated
    return isolated
  }
  function ownerEvent(state, event) {
    const owner = getWindow()
    if (owner && owner === state.parent && !owner.isDestroyed() && owner.webContents.mainFrame.url === APP_URL)
      owner.webContents.send('design-desktop:prototype-event', { owner: state.owner, ...event })
  }
  function close(owner) {
    const state = active
    if (state && (owner === undefined || owner === state.owner)) {
      active = undefined
      state.snapshot = undefined
      if (!state.child.isDestroyed()) state.child.destroy()
      ownerEvent(state, { kind: 'closed' })
    }
    return { status: 'ok' }
  }
  function source(event) {
    const state = active
    if (!state || !isSketch() || state.child.isDestroyed() || state.parent !== getWindow() ||
        event.sender !== state.child.webContents || !event.senderFrame ||
        event.senderFrame !== state.child.webContents.mainFrame || event.senderFrame.url !== previewUrl)
      throw new Error('Not the active prototype window')
    return state
  }
  function invalidate(state) {
    if (state.ready) state.child.webContents.send('design-prototype:changed')
  }
  // A single active reader pulls the latest committed snapshot. Invalidations
  // carry no document data. Selection-only changes reuse the rendered revision.
  ipcMain.handle('design-prototype:read', (event, last) => {
    const state = source(event)
    if (last !== null && !revision(last)) throw new Error('Invalid prototype revision')
    state.ready = true
    const { locale, start, page, selection, follow, floating, revision: current } = state
    return { locale, frameOrder:state.frameOrder ?? 'ltr', sketchAppearance: state.sketchAppearance ?? 'system',
      reducedMotion: state.reducedMotion === true,
      revision: current, start, page, selection, follow, floating,
      playbackRequest: state.playbackRequest, ...(last !== current ? { snapshot: state.snapshot } : {}) }
  })
  ipcMain.handle('design-prototype:action', async (event, value) => {
    const state = source(event)
    record(value, ['kind', 'enabled', 'id', 'revision', 'page', 'url'])
    if (value.kind === 'follow' || value.kind === 'floating') {
      if (typeof value.enabled !== 'boolean') throw new Error('Invalid prototype preference')
      if (value.kind === 'floating') state.child.setAlwaysOnTop(value.enabled)
      state[value.kind] = value.enabled
      ownerEvent(state, { kind: 'settings', follow: state.follow, floating: state.floating })
      invalidate(state)
    } else if (value.kind === 'flag') {
      if (value.revision !== state.revision || !identifier(value.id) || !identifier(value.page) ||
          typeof value.enabled !== 'boolean') return
      ownerEvent(state, { kind: 'flag', id: value.id, revision: state.revision, page: value.page, enabled: value.enabled })
    } else if (value.kind === 'reveal') {
      if (value.revision !== state.revision || !identifier(value.id)) return
      ownerEvent(state, { kind: 'reveal', id: value.id, revision: state.revision })
      state.parent.show()
    } else if (value.kind === 'open-external-link') {
      const safe = normalizeSafeExternalUrl(value.url)
      if (!safe) throw Object.assign(new Error('Unsupported external URL'), { code: 'INVALID_EXTERNAL_URL' })
      if (!shell?.openExternal) throw new Error('External link handler unavailable')
      await shell.openExternal(safe)
    } else if (value.kind === 'close') close(state.owner)
    else throw new Error('Unknown prototype action')
  })

  function update(input, opening = false) {
    const state = active
    if (!state || !isSketch() || input?.owner !== state.owner) return { status: 'cancelled' }
    checkSnapshot(input, opening)
    if (input.revision < state.revision) return { status: 'cancelled' }
    if (input.revision > state.revision && !input.snapshot) throw new Error('Missing new prototype document')
    if (input.revision > state.revision) state.snapshot = input.snapshot
    const nextAppearance = input.sketchAppearance ?? state.sketchAppearance
    Object.assign(state, { locale: input.locale, frameOrder:input.frameOrder ?? state.frameOrder,
      sketchAppearance: nextAppearance,
      ...(input.reducedMotion !== undefined ? { reducedMotion: input.reducedMotion } : {}),
      ...(opening ? { follow: input.follow, floating: input.floating } : {}),
      start: input.start, page: input.page, selection: input.selection, revision: input.revision })
    if (!state.child.isDestroyed()) {
      state.child.setBackgroundColor?.(previewBackgroundColor(nextAppearance, nativeTheme))
      if (opening) state.child.setAlwaysOnTop?.(input.floating)
    }
    // Inspector Play deliberately restarts a pinned preview. Ordinary
    // activation and selection updates never reset playback history.
    if (opening && input.restart) state.playbackRequest++
    invalidate(state)
    return { status: 'ok' }
  }
  async function open(input) {
    if (!isSketch() || !getWindow()) return { status: 'cancelled' }
    if (active && active.owner === input?.owner) {
      const reply = update(input, true)
      if (reply.status !== 'ok') return reply
      if (active.child.isMinimized()) active.child.restore()
      active.child.show()
      return reply
    }
    checkSnapshot(input, true)
    const additionalArguments = launchArguments()
    close()
    const child = new BrowserWindow({
      width: 800, height: 680, minWidth: 340, minHeight: 260, show: false, frame: false, autoHideMenuBar: true,
      // Preview renders its own header bar and close button on every platform;
      // avoid stacking a system native titlebar and OS window buttons.
      title: input.locale === 'en' ? 'Preview' : '预览', alwaysOnTop: input.floating,
      backgroundColor: previewBackgroundColor(input.sketchAppearance, nativeTheme), webPreferences: {
        session: configureSession(), preload, sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        webviewTag: false, navigateOnDragDrop: false, devTools: false,
        v8CacheOptions: 'bypassHeatCheck',
        ...(additionalArguments?.length ? { additionalArguments } : {}),
      },
    })
    child.setMenuBarVisibility?.(false)
    const state = { ...input, parent: getWindow(), child, ready: false, playbackRequest: 0 }
    active = state
    const contents = child.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.setIgnoreMenuShortcuts(true)
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && !input.isComposing && !input.alt && !input.shift &&
          (platform === 'darwin' ? input.meta : input.control) && input.code === 'KeyW') {
        event.preventDefault()
        if (active === state) close(state.owner)
      }
    })
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview'])
      contents.on(name, event => event.preventDefault())
    child.on('closed', () => { if (active === state) close(state.owner) })
    contents.on('render-process-gone', (_event, details) => { onRendererGone?.('prototype-window', details); if (active === state) close(state.owner) })
    try {
      await child.loadURL(previewUrl)
      if (state !== active) return { status: 'cancelled' }
      child.show()
      return { status: 'ok' }
    } catch (error) {
      if (state !== active) return { status: 'cancelled' }
      close(state.owner)
      throw error
    }
  }
  return { open, update: input => update(input), close }
}
