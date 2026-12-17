import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createLinuxDialogFacade } from '../src/linux-file-dialog.mjs'

function makeElectron() {
  const ipcHandlers = new Map()
  const createdWindows = []
  let protocolHandler = null
  const isolated = {
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle(_scheme, handler) { protocolHandler = handler } },
  }
  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        setIgnoreMenuShortcuts() {},
      })
      createdWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    setMenuBarVisibility() {}
    show() {}
    destroy() { this.destroyed = true }
    async loadURL(url) { this.webContents.mainFrame.url = url }
  }
  return {
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: () => isolated },
    ipcMain: { handle(channel, handler) { ipcHandlers.set(channel, handler) } },
    ipcHandlers,
    createdWindows,
    protocol: request => protocolHandler(request),
  }
}

function cssRules(css) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
    selector: match[1].trim(),
    body: match[2].trim(),
  }))
}

test('#3987 Linux app file dialog hides native scrollbar stepper arrows on all scrollable surfaces', async () => {
  const electron = makeElectron()
  const facade = createLinuxDialogFacade({
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
    },
    BrowserWindow: electron.BrowserWindow,
    session: electron.session,
    ipcMain: electron.ipcMain,
    nativeTheme: { shouldUseDarkColors: false },
    getLocale: () => 'zh-CN',
    getHomeDir: () => '/',
    platform: 'linux',
    forceAppDialog: true,
  })
  const pending = facade.showOpenDialog({ isDestroyed: () => false }, {
    title: '打开文件',
    defaultPath: '/',
    properties: ['openFile'],
    filters: [
      { name: '插件压缩包', extensions: ['zip'] },
      { name: 'Futureox Design 设计文件', extensions: ['fd'] },
    ],
  })
  await new Promise(resolve => setImmediate(resolve))
  const dialogWindow = electron.createdWindows[0]
  assert.ok(dialogWindow, 'Linux app dialog window should be created')
  try {
    const htmlUrl = dialogWindow.webContents.mainFrame.url
    const htmlResponse = await electron.protocol({ method: 'GET', url: htmlUrl })
    const cssResponse = await electron.protocol({
      method: 'GET',
      url: new URL('linux-file-dialog.css', htmlUrl).href,
    })
    assert.equal(htmlResponse.status, 200)
    assert.equal(cssResponse.status, 200)
    const html = await htmlResponse.text()
    const css = await cssResponse.text()

    // File list, sidebar and filter dropdown are the dialog's scrollable surfaces.
    assert.match(html, /class="listing"/)
    assert.match(html, /class="sidebar"/)
    assert.match(html, /id="filter-menu"[^>]*role="listbox"/)

    const rules = cssRules(css)
    const buttonRules = rules.filter(rule => rule.selector.includes('::-webkit-scrollbar-button'))
    assert.ok(buttonRules.length > 0, 'Dialog CSS must hide scrollbar buttons')
    const buttonSelectors = buttonRules.flatMap(rule => rule.selector.split(',').map(part => part.trim()))
    assert.ok(buttonSelectors.includes('.shell::-webkit-scrollbar-button'))
    assert.ok(buttonSelectors.includes('.shell *::-webkit-scrollbar-button'))
    for (const selector of buttonSelectors) {
      assert.ok(
        selector.startsWith('.shell::-webkit-scrollbar-button') || selector.startsWith('.shell *::-webkit-scrollbar-button'),
        `Scrollbar button rule must stay scoped to the dialog: ${selector}`,
      )
    }
    for (const rule of buttonRules) {
      assert.match(rule.body, /(?:^|;)display:none(?:;|$)/)
      assert.match(rule.body, /(?:^|;)width:0(?:;|$)/)
      assert.match(rule.body, /(?:^|;)height:0(?:;|$)/)
      assert.equal(/content:|background-image:/.test(rule.body), false, 'No custom arrow glyphs on scrollbar buttons')
    }

    // Rounded thin thumb/track styling stays present, including the dropdown override.
    const scrollbarRules = rules.filter(rule => rule.selector.includes('::-webkit-scrollbar'))
    assert.ok(scrollbarRules.some(rule => rule.selector.includes('.shell *::-webkit-scrollbar') &&
      /\bwidth:10px\b/.test(rule.body) && /\bheight:10px\b/.test(rule.body)))
    assert.ok(scrollbarRules.some(rule => rule.selector.includes('.shell *::-webkit-scrollbar-track') &&
      rule.body.includes('background:transparent')))
    assert.ok(scrollbarRules.some(rule => rule.selector.includes('.shell *::-webkit-scrollbar-thumb') &&
      rule.body.includes('border-radius:99px') && rule.body.includes('background-clip:padding-box')))
    assert.match(css, /\.dropdown-menu::-webkit-scrollbar\{width:8px\}/)
    assert.match(css, /\.dropdown-menu::-webkit-scrollbar-thumb\{background:var\(--border\);border-radius:4px\}/)
  } finally {
    dialogWindow.emit('closed')
    await pending.catch(() => {})
  }
})
