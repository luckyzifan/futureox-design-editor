/** Toolbar placement and live clicks against the real Electron host (--electron) or shared Chromium renderer.
 *  --rulers-only keeps the Sketch ruler hit/context-menu checks without the unrelated toolbar-layout assertions. */
import { _electron as electron, chromium, expect, type Browser, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type ViteDevServer } from 'vite'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from '../../design-desktop/scripts/build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const desktopRoot = resolve(root, '../design-desktop')
const useElectron = process.argv.includes('--electron')
const rulersOnly = process.argv.includes('--rulers-only')
const temp = await createTestScratch('futureox-toolbar-')
const output = resolve(process.env.DESIGN_TEST_OUTPUT || temp.root)
await mkdir(output, { recursive: true })

const sizes = [
  { width: 1440, height: 960 },
  { width: 1440, height: 940 },
  { width: 1180, height: 800 },
  { width: 1000, height: 640 },
] as const
const locales = [
  {
    id: 'zh-CN' as const,
    language: '界面语言',
    arrange: '排列与编辑',
    region: '区域工具',
    text: '文字',
    utility: '实用工具',
    undo: '撤销',
    insert: '置入',
    shapes: '形状',
    sketchText: '字符',
    sketchTools: '工具',
  },
  {
    id: 'en' as const,
    language: 'Interface language',
    arrange: 'Arrange and edit',
    region: 'Region tools',
    text: 'Text',
    utility: 'Utility tools',
    undo: 'Undo',
    insert: 'Insert',
    shapes: 'Shapes',
    sketchText: 'Text',
    sketchTools: 'Tools',
  },
]

type Probe = {
  label: string | null
  disabled: boolean
  box: { x: number; y: number; w: number; h: number }
  x: number
  y: number
  hit: string | null
  ok: boolean
}

let server: ViteDevServer | undefined
let browser: Browser | undefined
let app: ElectronApplication | undefined
let electronChild: ReturnType<ElectronApplication['process']> | undefined
const scratch = useElectron ? await createTestScratch('toolbar-electron-') : undefined
let page: Page | undefined
const report: Record<string, unknown> = {
  platform: process.platform,
  host: useElectron ? 'electron' : 'chromium',
  output,
  bridge: useElectron ? 'real @futureox/design-desktop preload + Rust sidecar' : 'version 1 test fixture',
  cases: [] as unknown[],
}
const failures: string[] = []
try {
  const errors: string[] = []
  report.pageErrors = errors
  if (useElectron) {
    const manifest = await assertCurrentDesktopBuild(desktopRoot)
    report.buildProfile = manifest.profile
    const requireDesktop = createRequire(new URL('../../design-desktop/package.json', import.meta.url))
    const executablePath: string = requireDesktop('electron')
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key),
      ),
    )
    app = await electron.launch({
      executablePath,
      args: [desktopRoot, '--desktop-isolated-profile', '--force-device-scale-factor=1'],
      cwd: desktopRoot,
      chromiumSandbox: !(process.platform === 'linux' && process.getuid?.() === 0),
      env: scratch!.environment({ ...env, ELECTRON_ENABLE_SECURITY_WARNINGS: 'true' }),
      timeout: 45_000,
    })
    electronChild = app.process()
    page = await app.firstWindow({ timeout: 30_000 })
    page.on('pageerror', error => errors.push(String(error)))
    report.versions = await app.evaluate(({ app, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
      if (!win) throw new Error('Missing real design-app:// BrowserWindow')
      win.setContentSize(1440, 960)
      win.showInactive()
      win.webContents.setBackgroundThrottling(false)
      return { electron: app.getVersion(), chrome: process.versions.chrome, url: win.webContents.getURL() }
    })
    await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45_000 })
  } else {
    server = await createServer({
      root,
      cacheDir: join(output, 'vite'),
      server: { host: '127.0.0.1', port: 0, strictPort: true },
      logLevel: 'error',
    })
    await server.listen()
    const base = server.resolvedUrls?.local?.[0]
    if (!base) throw new Error('Vite did not report a local URL')
    report.base = base
    const headed = process.env.SKETCH_TOOLBAR_HEADED === '1'
    const launchArgs = ['--disable-dev-shm-usage', '--force-device-scale-factor=1', ...(headed ? ['--no-sandbox'] : [])]
    try {
      browser = await chromium.launch({ headless: !headed, chromiumSandbox: !headed, channel: headed ? 'chrome' : undefined, args: launchArgs })
      report.browser = headed ? 'headed-chrome' : 'playwright-chromium'
    } catch (error) {
      report.bundledChromiumError = String(error).split('\n')[0]
      browser = await chromium.launch({ headless: !headed, channel: 'chrome', args: [...launchArgs, '--no-sandbox'] })
      report.browser = headed ? 'headed-chrome-channel' : 'chrome-channel'
    }
    page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 })
    await page.addInitScript(() => {
      Object.defineProperty(window, 'coreDesktop', { value: Object.freeze({
        version: 1,
        readRecovery: async () => ({ status: 'cancelled' }),
        writeRecovery: async () => ({ status: 'ok' }),
        clearRecovery: async () => ({ status: 'ok' }),
        setDirty: async () => {},
        onCommand: () => () => {},
        onCloseRequested: () => () => {},
        respondToClose: async () => ({ accepted: true }),
      }) })
    })
    page.on('pageerror', error => errors.push(String(error)))
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 90_000 })
  }
  const create = page.getByRole('button', { name: '新建设计', exact: true })
  await expect(create).toBeEnabled({ timeout: 90_000 })
  await create.click()
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator('.floating-toolbar')).toBeVisible()

  const probe = () => page!.evaluate(() => {
    const describe = (element: Element | null) => element ? `${element.tagName.toLowerCase()}[${element.getAttribute('aria-label') || element.getAttribute('role') || element.className}]` : null
    const boxOf = (element: Element) => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
    }
    const shown = (element: HTMLElement) => {
      const details = element.closest('details')
      if (details && !details.open && !element.closest('summary')) return false
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
      const box = boxOf(element)
      return box.w >= 2 && box.h >= 2
    }
    const sample = (element: HTMLElement): Probe => {
      const box = boxOf(element)
      const x = box.x + box.w / 2, y = box.y + box.h / 2
      const hit = document.elementFromPoint(x, y)
      return {
        label: element.getAttribute('aria-label') || element.textContent?.trim() || null,
        disabled: element instanceof HTMLButtonElement ? element.disabled : false,
        box, x, y, hit: describe(hit),
        ok: !!hit && (hit === element || element.contains(hit)),
      }
    }
    const toolbar = [...document.querySelectorAll<HTMLElement>('.floating-toolbar button')].filter(shown)
    const header = [...document.querySelectorAll<HTMLElement>('.header-right button, .header-right select, .header-right summary, .sketch-workspace-switch button, .sketch-window-zoom summary')].filter(shown)
    const intersects = (a: Probe['box'], b: Probe['box']) => a.x + 0.5 < b.x + b.w - 0.5 && a.x + a.w - 0.5 > b.x + 0.5 && a.y + 0.5 < b.y + b.h - 0.5 && a.y + a.h - 0.5 > b.y + 0.5
    const toolbarHits = toolbar.map(sample)
    const headerHits = header.map(sample)
    const overlaps = toolbarHits.flatMap(button => headerHits.filter(control => intersects(button.box, control.box)).map(control => ({
      button: button.label, control: control.label,
    })))
    const areaHit = (element: HTMLElement, also?: HTMLElement | null) => {
      const box = boxOf(element)
      let hits = 0, total = 0
      const misses: string[] = []
      const describePoint = (hit: Element | null) => hit ? `${hit.tagName.toLowerCase()}[${hit.getAttribute('data-testid') || hit.getAttribute('aria-label') || hit.className}]` : 'null'
      for (let y = Math.ceil(box.y); y < Math.floor(box.y + box.h); y++) {
        for (let x = Math.ceil(box.x); x < Math.floor(box.x + box.w); x++) {
          if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue
          total++
          const hit = document.elementFromPoint(x, y)
          if (hit && (hit === element || element.contains(hit) || !!also && (hit === also || also.contains(hit)))) hits++
          else if (misses.length < 8) misses.push(`${x},${y}:${describePoint(hit)}`)
        }
      }
      return { ...box, hits, total, misses }
    }
    const horizontalRuler = document.querySelector<HTMLElement>('[data-testid="horizontal-ruler"]')
    const rulerOrigin = document.querySelector<HTMLElement>('[data-testid="ruler-origin"]')
    const centerHit = (element: HTMLElement) => {
      const box = boxOf(element)
      const hit = document.elementFromPoint(Math.floor(box.x + box.w / 2), Math.floor(box.y + box.h / 2))
      return !!hit && (hit === element || element.contains(hit))
    }
    const ruler = horizontalRuler ? {
      horizontal: { ...areaHit(horizontalRuler, rulerOrigin), center: centerHit(horizontalRuler) },
      origin: rulerOrigin ? { ...areaHit(rulerOrigin), center: centerHit(rulerOrigin) } : null,
    } : null
    const shell = document.querySelector<HTMLElement>('.editor-shell')
    const bar = document.querySelector<HTMLElement>('.floating-toolbar')
    const style = bar ? getComputedStyle(bar) : null
    const workspace = document.querySelector<HTMLElement>('.canvas-workspace')
    const windowBar = document.querySelector<HTMLElement>('.editor-header')
    const rectOf = (element: Element | null) => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      return { x: +rect.x.toFixed(2), y: +rect.y.toFixed(2), w: +rect.width.toFixed(2), h: +rect.height.toFixed(2) }
    }
    const zoom = document.querySelector<HTMLElement>('[data-testid="zoom-readout"]')
    const exportButton = document.querySelector<HTMLElement>('.header-right > .primary')
    const layers = document.querySelector<HTMLElement>('.adaptive-layers-shell')
    const inspector = document.querySelector<HTMLElement>('.properties-workspace')
    const search = document.querySelector<HTMLElement>('.sketch-layer-search .layer-search')
    const searchField = search?.querySelector('input')
    return {
      mode: shell?.getAttribute('data-ui-mode'),
      windowControls: shell?.getAttribute('data-window-controls'),
      density: shell?.getAttribute('data-density'),
      dpr: window.devicePixelRatio,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      inlineLeft: bar?.style.left || '',
      position: style?.position,
      transform: style?.transform,
      canvasRow: workspace ? getComputedStyle(workspace).gridRow : '',
      toolbarInHeader: !!bar && !!windowBar && windowBar.contains(bar),
      zoomInHeader: !!zoom && !!windowBar && windowBar.contains(zoom),
      exportInHeader: !!exportButton && !!windowBar && windowBar.contains(exportButton),
      geometry: {
        toolbar: rectOf(bar),
        header: rectOf(windowBar),
        canvas: rectOf(workspace),
        zoom: rectOf(zoom),
        export: rectOf(exportButton),
        layers: rectOf(layers),
        search: rectOf(search),
        searchFont: searchField ? getComputedStyle(searchField).fontSize : undefined,
        related: rectOf(document.querySelector('.sketch-layer-search > button')),
        inspector: rectOf(inspector),
      },
      panels: {
        left: layers?.getBoundingClientRect().width || 0,
        right: inspector?.getBoundingClientRect().width || 0,
      },
      toolbarHits, headerHits, overlaps,
      toolbarPillCenters: toolbar.filter(button => !button.closest('[data-testid="figma-view-tools"]'))
        .map(button => {
          const box = boxOf(button)
          return box.y + box.h / 2
        }),
      ruler,
    }
  })

  for (const size of sizes) {
    if (app) {
      await app.evaluate(({ BrowserWindow }, size) => {
        const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:')) ?? BrowserWindow.getAllWindows()[0]
        win.setContentSize(size.width, size.height)
      }, size)
      await expect.poll(() => page!.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))).toEqual({ w: size.width, h: size.height })
    } else {
      await page.setViewportSize({ width: size.width, height: size.height })
    }
    const density = size.width <= 900 ? 'narrow' : size.width <= 1180 ? 'desk' : 'wide'
    await expect.poll(async () => page!.locator('.editor-shell').getAttribute('data-density')).toBe(density)
    const toggles = page.locator('.canvas-panel-toggle')
    for (let index = 0; index < await toggles.count(); index += 1) {
      const toggle = toggles.nth(index)
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    }
    for (const mode of ['sketch', 'figma'] as const) {
      if (mode === 'figma' && (process.argv.includes('--sketch-only') || rulersOnly)) continue
      await page.getByRole('button', { name: mode === 'sketch' ? 'Sketch' : 'Figma', exact: true }).click()
      await expect.poll(async () => page!.locator('.editor-shell').getAttribute('data-ui-mode')).toBe(mode)
      // Switching layouts restores the saved window width. Reapply the
      // requested viewport after the switch, then verify the actual sample.
      if (app) {
        await app.evaluate(({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
          if (!win) throw new Error('Missing desktop window')
          win.setContentSize(size.width, size.height)
        }, size)
        await expect.poll(() => page!.evaluate(() => [innerWidth, innerHeight])).toEqual([size.width, size.height])
      }
      if (mode === 'sketch') {
        const canvas = page.locator('[data-testid="canvas"]')
        await canvas.click({ position: { x: 400, y: 320 } }).catch(() => undefined)
        if (!(await page.locator('[data-testid="horizontal-ruler"]').count())) {
          await page.keyboard.press('Control+R')
          await expect(page.locator('[data-testid="horizontal-ruler"]')).toBeVisible({ timeout: 10_000 })
        }
      }
      for (const locale of locales) {
        await page.locator('.locale-switch select').selectOption(locale.id)
        await expect(page.locator('.locale-switch select')).toHaveValue(locale.id)
        const required = mode === 'sketch' ? [locale.insert, locale.shapes, locale.sketchText, locale.sketchTools]
          : [locale.arrange, locale.region, locale.text, locale.utility]
        await expect(page.getByRole('button', { name: required[0], exact: true })).toBeVisible()
        await page.mouse.move(2, 2)
        // Wait for the sidebar entrance before measuring its final grid position.
        await page.locator('.adaptive-layers-shell').evaluate(layers =>
          Promise.allSettled(layers.getAnimations().map(animation => animation.finished)))
        // Let both the layout switch and ResizeObserver placement reach paint.
        await page.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        const hit = await probe()
        expect(hit.viewport).toEqual({ w: size.width, h: size.height })
        if (app && process.platform === 'darwin' && size.height === 940)
          expect(hit.windowControls).toBe('inset')
        const missing = required.filter(label => !hit.toolbarHits.some(button => button.label === label))
        const covered = hit.toolbarHits.filter(button => !button.ok)
        const headerMisses = hit.headerHits.filter(control => !control.ok)
        const language = hit.headerHits.find(control => control.label === locale.language)
        const shot = join(output, `${mode}-${locale.id}-${size.width}x${size.height}.png`)
        await page.screenshot({ path: shot })
        const entry: Record<string, unknown> = {
          size, mode, locale: locale.id, hit, missing, covered, headerMisses, overlaps: hit.overlaps, screenshot: shot,
        }
        const canvasRow = hit.canvasRow.replace(/\s/g, '')
        const near = (value: number, target: number) => Math.abs(value - target) <= 0.75
        const insideBar = (box: { x: number; y: number; w: number; h: number } | null, bar: { x: number; y: number; w: number; h: number } | null) =>
          !!box && !!bar && box.y >= bar.y - 0.75 && box.y + box.h <= bar.y + bar.h + 0.75 && box.x >= bar.x - 0.75 && box.x + box.w <= bar.x + bar.w + 0.75
        const { layers, canvas } = hit.geometry
        if (!layers || !canvas || !near(layers.x, 0) || !near(canvas.x, layers.w))
          failures.push(`${size.width} ${mode} layer panel offset ${JSON.stringify({ layers, canvas })}`)
        if (mode === 'sketch') {
          if (!rulersOnly) {
            const { search, searchFont, related } = hit.geometry
            if (!search || !near(search.h, 29) || searchFont !== '11px' || !related ||
                !near(search.y + search.h / 2, related.y + related.h / 2) || search.x + search.w > related.x)
              failures.push(`${size.width} Sketch search geometry ${JSON.stringify({ search, searchFont, related })}`)
            const bar = hit.geometry.header
            const tools = hit.geometry.toolbar
            if (!hit.toolbarInHeader || hit.position !== 'relative' || hit.inlineLeft !== '')
              failures.push(`${size.width} sketch tools left the window toolbar position=${hit.position} inlineLeft=${hit.inlineLeft} inHeader=${hit.toolbarInHeader}`)
            if (!bar || !near(bar.h, 52) || !near(bar.y, 0) || !near(bar.x, 0))
              failures.push(`${size.width} sketch window toolbar ${JSON.stringify(bar)}`)
            if (!tools || tools.y < -0.75 || tools.y + tools.h > 52.75)
              failures.push(`${size.width} sketch tool cluster is a second bar ${JSON.stringify(tools)}`)
            if (!hit.geometry.canvas || !near(hit.geometry.canvas.y, 0) || canvasRow !== '1/4')
              failures.push(`${size.width} sketch content ${JSON.stringify(hit.geometry.canvas)} row=${hit.canvasRow}`)
            if (hit.geometry.layers && !near(hit.geometry.layers.y, 52))
              failures.push(`${size.width} sketch layers ${JSON.stringify(hit.geometry.layers)}`)
            if (hit.geometry.inspector && !near(hit.geometry.inspector.y, 52))
              failures.push(`${size.width} sketch inspector ${JSON.stringify(hit.geometry.inspector)}`)
            if (!hit.zoomInHeader || !insideBar(hit.geometry.zoom, bar))
              failures.push(`${size.width} sketch zoom ${JSON.stringify(hit.geometry.zoom)}`)
            if (!hit.exportInHeader || !insideBar(hit.geometry.export, bar))
              failures.push(`${size.width} sketch export ${JSON.stringify(hit.geometry.export)}`)
          }
          if (!hit.ruler?.horizontal) { if (rulersOnly) failures.push(`${size.width} sketch rulers are not visible`) }
          else {
            if (hit.ruler.horizontal.y < 52)
              failures.push(`${size.width} sketch horizontal ruler is under the toolbar ${JSON.stringify(hit.ruler.horizontal)}`)
            // The panel resize handle and the vertical scrollbar stay above
            // the outermost few pixels; an unobstructed interior is required.
            if (hit.ruler.horizontal.hits / Math.max(1, hit.ruler.horizontal.total) < 0.95 || !hit.ruler.horizontal.center)
              failures.push(`${size.width} sketch horizontal ruler hit ${hit.ruler.horizontal.hits}/${hit.ruler.horizontal.total} center=${hit.ruler.horizontal.center}`)
            if (!hit.ruler.origin)
              failures.push(`${size.width} sketch ruler origin is missing`)
            else if (hit.ruler.origin.hits / Math.max(1, hit.ruler.origin.total) < 0.75 || !hit.ruler.origin.center)
              failures.push(`${size.width} sketch ruler origin hit ${hit.ruler.origin.hits}/${hit.ruler.origin.total} center=${hit.ruler.origin.center}`)
          }
        }
        if (mode === 'figma') {
          const tools = hit.geometry.toolbar
          const centers = hit.toolbarPillCenters
          if (!centers.length || Math.max(...centers) - Math.min(...centers) > 8)
            failures.push(`${size.width} Figma toolbar spans multiple rows`)
          if (hit.toolbarInHeader || !tools || tools.y + tools.h < size.height - 40)
            failures.push(`${size.width} figma bottom pill moved ${JSON.stringify(tools)} inHeader=${hit.toolbarInHeader}`)
        }
        if (!rulersOnly) {
          if (hit.panels.left < 180 || hit.panels.right < 180)
            failures.push(`${size.width} ${mode} panels closed left=${hit.panels.left} right=${hit.panels.right}`)
          if (missing.length) failures.push(`${size.width} ${mode} ${locale.id} missing ${missing.join(',')}`)
          if (covered.length) failures.push(`${size.width} ${mode} ${locale.id} covered ${covered.map(button => `${button.label}->${button.hit}`).join('; ')}`)
          if (!language?.ok) failures.push(`${size.width} ${mode} ${locale.id} language select ${language?.hit || 'missing'}`)
          if (headerMisses.length) failures.push(`${size.width} ${mode} ${locale.id} header ${headerMisses.map(control => `${control.label}->${control.hit}`).join('; ')}`)
          if (hit.overlaps.length) failures.push(`${size.width} ${mode} ${locale.id} overlap ${JSON.stringify(hit.overlaps)}`)
        }
        if (!rulersOnly && !covered.length && !missing.length) {
          const clicks: Record<string, string> = {}
          for (const label of mode === 'sketch' ? [locale.insert, locale.shapes, locale.sketchTools, locale.sketchText] : [locale.arrange]) {
            try {
              await page.getByRole('button', { name: label, exact: true }).click({ timeout: 5_000 })
              if (mode === 'sketch' && label === locale.sketchText) {
                await expect(page.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true')
                clicks[label] = 'pressed'
              } else {
                await expect(page.getByRole('menu', { name: label, exact: true })).toBeVisible()
                clicks[label] = 'menu'
                await page.keyboard.press('Escape')
                await expect(page.getByRole('menu', { name: label, exact: true })).toHaveCount(0)
              }
            } catch (error) {
              clicks[label] = String(error).split('\n')[0]
              failures.push(`${size.width} ${mode} ${locale.id} click ${label}: ${clicks[label]}`)
              await page.keyboard.press('Escape').catch(() => undefined)
            }
          }
          if (mode === 'figma') {
            const zoom = page.getByTestId('figma-view-tools').getByTestId('zoom-readout')
            await zoom.click({ timeout: 15_000 })
            await expect(page.getByTestId('figma-view-tools').locator('details[open] input[role="spinbutton"]')).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(page.getByTestId('figma-view-tools').locator('details[open]')).toHaveCount(0)
            clicks.zoom = 'menu'
          }
          entry.clicks = clicks
        }
        if (mode === 'sketch' && locale.id === 'zh-CN' && hit.ruler) {
          try {
            const { x, y, w, h } = hit.ruler.horizontal
            const firstTick = () => page!.locator('[data-testid="horizontal-ruler"] span').first().textContent()
            const initialTick = await firstTick()
            if (rulersOnly) {
              // Drag from the middle of the horizontal ruler to create a guide.
              const guides = page!.locator('[data-testid="ruler-guide"]')
              const before = await guides.count()
              await page!.mouse.move(x + w / 2, y + h / 2)
              await page!.mouse.down()
              await page!.mouse.move(x + w / 2, y + 160, { steps: 6 })
              await page!.mouse.up()
              await expect.poll(() => guides.count()).toBe(before + 1)
              entry.rulerDrag = 'created'
              // Selecting a guide opens its properties strip over the ruler;
              // dismiss it before checking the ruler context menu.
              await page!.keyboard.press('Escape')
              // Drag the origin, then reset it from the ruler context menu.
              const origin = hit.ruler.origin!
              await page!.mouse.move(origin.x + origin.w / 2, origin.y + origin.h / 2)
              await page!.mouse.down()
              await page!.mouse.move(origin.x + origin.w / 2 + 40, origin.y + origin.h / 2 + 30, { steps: 5 })
              await page!.mouse.up()
              await expect.poll(firstTick).not.toBe(initialTick)
              entry.rulerOrigin = 'moved'
            }
            await page!.mouse.click(x + w / 2, y + h / 2, { button: 'right' })
            await expect(page!.locator('.guide-ruler-menu')).toBeVisible({ timeout: 5_000 })
            const reset = page!.getByRole('menuitem', { name: /重置标尺原点/ })
            await expect(reset).toBeVisible()
            if (rulersOnly) {
              await expect(reset).toBeEnabled()
              await reset.click()
              await expect.poll(firstTick).toBe(initialTick)
              entry.rulerOrigin = 'reset'
            } else {
              await page!.keyboard.press('Escape')
            }
            await expect(page!.locator('.guide-ruler-menu')).toHaveCount(0)
            entry.rulerMenu = 'opened'
          } catch (error) {
            entry.rulerMenu = String(error).split('\n')[0]
            failures.push(`${size.width} sketch horizontal ruler context menu: ${entry.rulerMenu}`)
            await page!.keyboard.press('Escape').catch(() => undefined)
          }
        }
        ;(report.cases as unknown[]).push(entry)
        console.log(JSON.stringify({ size, mode, locale: locale.id, covered: covered.map(button => button.hit), overlaps: hit.overlaps.length, missing }))
      }
    }
  }
  if (errors.length || failures.length) throw new Error([...errors, ...failures].join('\n'))
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = String(error)
  throw error
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2))
  if (process.env.DESIGN_TEST_OUTPUT) console.log(join(output, 'report.json'))
  if (scratch) await closeTestElectron(scratch, app, electronChild).catch(() => undefined)
  else await app?.close().catch(() => undefined)
  await browser?.close().catch(() => undefined)
  await server?.close().catch(() => undefined)
  await temp.remove()
}
