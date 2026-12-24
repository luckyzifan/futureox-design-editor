import path from 'node:path'
import type { Page } from 'playwright'
import { fileURLToPath } from 'node:url'
import { expect as pwExpect } from '@playwright/test'
import { expect, test } from 'vitest'
import { createServer } from 'vite'
import { launchLayoutTestBrowser } from './browser-test-launch'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const interfacePreferenceKey = 'forma.interface-preferences.v1'
const iconTiers = [12, 14, 16, 20]
const scaleOneViewports = [
  { width: 1440, height: 900 },
  { width: 1120, height: 760 },
  { width: 960, height: 700 },
  { width: 820, height: 640 },
] as const

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number }
const intersects = (a: Box, b: Box) => a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y

async function installDesktopStub(page: Page) {
  await page.addInitScript(() => {
    const ok = async () => ({ status: 'ok' })
    const cancelled = async () => ({ status: 'cancelled' })
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: {
        version: 1,
        renderPolicy: { cpuOnly: true },
        readRecovery: cancelled,
        writeRecovery: ok,
        clearRecovery: ok,
        setDirty: async () => {},
        openDocument: cancelled,
        saveDocument: cancelled,
        acceptDocument: ok,
        onCommand: () => () => {},
        onCloseRequested: () => () => {},
        respondToClose: async () => ({ accepted: true }),
      },
    })
  })
}

async function enterEditor(page: Page) {
  await pwExpect(page.locator('.editor-shell')).toBeVisible({ timeout: 90_000 })
  const resume = page.getByRole('button', { name: /继续编辑|Continue editing/ })
  if (await resume.count()) {
    await pwExpect(resume.first()).toBeEnabled({ timeout: 60_000 })
    await resume.first().click()
  } else {
    const create = page.getByRole('button', { name: '新建设计', exact: true })
    await pwExpect(create).toBeEnabled({ timeout: 60_000 })
    await create.click()
  }
  await pwExpect(page.locator('.floating-toolbar')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(120)
}

function measureChrome(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element): Box => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
    }
    const visible = (element: Element | null): element is Element => {
      if (!element) return false
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
    }
    const scale = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--workspace-ui-scale')) || 1
    const exportButton = [...document.querySelectorAll<HTMLElement>('.workspace-export')].find(visible) ?? null
    const exportIcon = exportButton?.querySelector<SVGElement>('.header-export-icon') ?? null
    const toolbar = document.querySelector<HTMLElement>('.floating-toolbar')
    const toolbarButtons = toolbar ? [...toolbar.querySelectorAll<HTMLElement>('button')].filter(visible) : []
    const toolbarLabels = toolbar ? [...toolbar.querySelectorAll<HTMLElement>('button')].map(button => button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '') : []
    const help = document.querySelector<HTMLElement>('[data-testid="figma-help-trigger"]')
    const rail = document.querySelector<HTMLElement>('.workspace-rail')
    const railButtons = rail && visible(rail)
      ? [...rail.querySelectorAll<HTMLElement>(':scope > button')].filter(visible).map(button => ({
        label: button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '',
        box: box(button),
      }))
      : []
    const chromeRoots = [...document.querySelectorAll<HTMLElement>(
      '.editor-header, .adaptive-layers-shell, .properties-workspace, .floating-toolbar, .canvas-panel-toggles, .figma-help-trigger, .figma-restore-ui-button, .creation-tool-hint',
    )]
    const seen = new Set<Element>()
    const icons: Array<{ width: number; height: number; strokeWidth: string; label: string }> = []
    for (const root of chromeRoots) {
      for (const svg of root.querySelectorAll<SVGElement>('svg')) {
        if (seen.has(svg) || !visible(svg)) continue
        seen.add(svg)
        const rect = svg.getBoundingClientRect()
        const style = getComputedStyle(svg)
        icons.push({
          width: rect.width / scale,
          height: rect.height / scale,
          strokeWidth: style.strokeWidth,
          label: svg.parentElement?.getAttribute('aria-label') ?? svg.getAttribute('class') ?? 'svg',
        })
      }
    }
    const toolbarBox = toolbar ? box(toolbar) : null
    const centers = toolbarButtons.map(button => {
      const rect = button.getBoundingClientRect()
      return (rect.top + rect.bottom) / 2
    })
    return {
      viewport: { width: innerWidth, height: innerHeight },
      interfaceScaleAttribute: document.documentElement.getAttribute('data-interface-scale'),
      scale,
      exportButton: exportButton ? {
        label: exportButton.getAttribute('aria-label'),
        box: box(exportButton),
        inHeader: !!exportButton.closest('.editor-header'),
        fontSize: getComputedStyle(exportButton).fontSize,
      } : null,
      exportIcon: exportIcon ? {
        display: getComputedStyle(exportIcon).display,
        box: box(exportIcon),
        logicalWidth: exportIcon.getBoundingClientRect().width / scale,
        logicalHeight: exportIcon.getBoundingClientRect().height / scale,
      } : null,
      toolbar: toolbarBox ? {
        box: toolbarBox,
        heightLogical: toolbarBox.height / scale,
        flexWrap: toolbar ? getComputedStyle(toolbar).flexWrap : '',
        buttonCount: toolbarButtons.length,
        rowSpreadLogical: centers.length ? (Math.max(...centers) - Math.min(...centers)) / scale : 0,
        labels: toolbarLabels,
      } : null,
      help: help ? box(help) : null,
      rail: rail && visible(rail) ? {
        box: box(rail),
        buttons: railButtons.map(button => ({
          ...button,
          logicalWidth: button.box.width / scale,
          box: { x: button.box.x / scale, y: button.box.y / scale, width: button.box.width / scale, height: button.box.height / scale, right: button.box.right / scale, bottom: button.box.bottom / scale },
        })),
      } : null,
      icons,
    }
  })
}

async function checkCase(page: Page, width: number, height: number, scale: number) {
  const measured = await measureChrome(page)
  expect(measured.viewport, `${width}x${height} @${scale} viewport`).toEqual({ width, height })
  expect(measured.scale, `${width}x${height} @${scale} scale`).toBeCloseTo(scale, 4)
  if (scale === 1) expect(measured.interfaceScaleAttribute).toBeNull()
  else expect(measured.interfaceScaleAttribute).toBe(String(scale))

  // Export remains identifiable at every width, including the <=900px header control.
  expect(measured.exportButton, `${width}x${height} @${scale} export button`).not.toBeNull()
  expect(measured.exportButton!.label).toBe('导出')
  expect(measured.exportButton!.box.width / scale).toBeGreaterThanOrEqual(30)
  expect(measured.exportButton!.box.height / scale).toBeGreaterThanOrEqual(24)
  expect(measured.exportIcon, `${width}x${height} @${scale} export icon`).not.toBeNull()
  expect(measured.exportIcon!.display).not.toBe('none')
  expect(measured.exportIcon!.logicalWidth).toBeGreaterThanOrEqual(12)
  expect(measured.exportIcon!.logicalHeight).toBeGreaterThanOrEqual(12)
  if (width <= 900) {
    expect(measured.exportButton!.inHeader).toBe(true)
    expect(measured.exportButton!.box.width / scale).toBeGreaterThanOrEqual(40)
  }

  // Bottom toolbar stays one compact row and never injects whiteboard/utility
  // top-level controls when the sidebar is collapsed.
  expect(measured.toolbar, `${width}x${height} @${scale} toolbar`).not.toBeNull()
  expect(measured.toolbar!.heightLogical, `${width}x${height} @${scale} toolbar height`).toBeLessThanOrEqual(44)
  expect(measured.toolbar!.rowSpreadLogical, `${width}x${height} @${scale} toolbar single row`).toBeLessThanOrEqual(1.5)
  expect(measured.toolbar!.buttonCount).toBeGreaterThanOrEqual(17)
  for (const forbidden of ['代码块', '橡皮', '实用工具', 'Code block', 'Eraser', 'Utility tools']) {
    expect(measured.toolbar!.labels, `${width}x${height} @${scale} top-level ${forbidden}`).not.toContain(forbidden)
  }
  expect(measured.help, `${width}x${height} @${scale} help trigger`).not.toBeNull()
  expect(intersects(measured.toolbar!.box, measured.help!), `${width}x${height} @${scale} toolbar/help collision`).toBe(false)

  // Creation hint clears the toolbar and help button as well.
  await page.locator('.floating-toolbar button[aria-label="矩形"]').click()
  const hint = await page.evaluate(() => {
    const box = (element: Element | null) => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
    }
    const toolbar = document.querySelector('.floating-toolbar')
    const help = document.querySelector('[data-testid="figma-help-trigger"]')
    const hint = document.querySelector<HTMLElement>('.creation-tool-hint')
    const style = hint ? getComputedStyle(hint) : null
    return {
      hint: hint && style && style.display !== 'none' && style.visibility !== 'hidden' && hint.getBoundingClientRect().width > 0 ? box(hint) : null,
      toolbar: box(toolbar),
      help: box(help),
    }
  })
  expect(hint.hint, `${width}x${height} @${scale} creation hint`).not.toBeNull()
  expect(intersects(hint.hint!, hint.toolbar!), `${width}x${height} @${scale} hint/toolbar collision`).toBe(false)
  expect(intersects(hint.hint!, hint.help!), `${width}x${height} @${scale} hint/help collision`).toBe(false)
  await page.locator('.floating-toolbar button[aria-label="选择"]').click()

  if (width <= 900) {
    await page.locator('.floating-toolbar button[aria-label="排列与编辑"]').click()
    const menu = page.locator('body > .tool-popover-content')
    await pwExpect(menu).toBeVisible()
    await pwExpect(menu.locator('[role="menuitem"][aria-label="代码块"]')).toHaveCount(1)
    await pwExpect(menu.locator('[role="menuitemradio"][aria-label="橡皮"]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await pwExpect(menu).toBeHidden()
  }

  // Workspace icons stay on the 1.5px stroke and 12/14/16/20 optical tiers.
  expect(measured.icons.length, `${width}x${height} @${scale} chrome icons`).toBeGreaterThan(15)
  for (const icon of measured.icons) {
    expect(icon.strokeWidth, `${width}x${height} @${scale} icon stroke ${icon.label}`).toBe('1.5px')
    expect(iconTiers, `${width}x${height} @${scale} icon width ${icon.label}`).toContain(Math.round(icon.width))
    expect(iconTiers, `${width}x${height} @${scale} icon height ${icon.label}`).toContain(Math.round(icon.height))
  }

  // Visible workspace rail groups distribute evenly instead of isolating Files.
  if (width <= 900) {
    expect(measured.rail, `${width}x${height} @${scale} narrow rail`).toBeNull()
  } else {
    expect(measured.rail, `${width}x${height} @${scale} rail`).not.toBeNull()
    const railButtons = measured.rail!.buttons
    expect(railButtons.map(button => button.label)).toEqual(['文件', '工具', '变量', '设计助手'])
    const widths = railButtons.map(button => button.logicalWidth)
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1)
    const gaps = railButtons.slice(1).map((button, index) => button.box.x - railButtons[index].box.right)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1.5)
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1)
  }
}

async function createShape(page: Page, toolLabel: string, offsetX: number, offsetY: number) {
  await page.waitForFunction(() => document.querySelector('[data-presentation-ready="true"]'), null, { timeout: 30_000 })
  const toolButton = page.locator(`.floating-toolbar button[aria-label="${toolLabel}"]`)
  await toolButton.click()
  await pwExpect(toolButton).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 })
  const canvasBox = await page.locator('[data-testid="canvas"]').boundingBox()
  if (!canvasBox) throw new Error('Canvas bounds missing')
  const x = canvasBox.x + offsetX
  const y = canvasBox.y + offsetY
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 220, y + 140, { steps: 8 })
  await page.mouse.up()
  await pwExpect(page.locator('.property-selection-title')).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(120)
}

function readContainerTitle(page: Page) {
  return page.evaluate(() => {
    const select = document.querySelector<HTMLElement>('[data-testid="figma-container-type-select"]')
    const h2 = document.querySelector<HTMLElement>('.property-selection-title h2')
    const read = (element: HTMLElement | null) => element ? {
      text: element.textContent?.trim(),
      fontSize: getComputedStyle(element).fontSize,
      fontWeight: getComputedStyle(element).fontWeight,
      height: element.getBoundingClientRect().height,
    } : null
    return { select: read(select), h2: read(h2) }
  })
}

test('#6069 Figma UI3 chrome stays responsive and consistent across viewports and 120% scale', { timeout: 240_000 }, async () => {
  const server = await createServer({
    root: clientDir,
    server: { host: '127.0.0.1', port: 0, strictPort: true },
    logLevel: 'error',
  })
  let browser: Awaited<ReturnType<typeof launchLayoutTestBrowser>> | undefined
  try {
    await server.listen()
    const base = server.resolvedUrls?.local?.[0]
    if (!base) throw new Error('Vite did not report a local URL')
    browser = await launchLayoutTestBrowser()

    // Scale-1 page: resize the real mounted workspace through every viewport,
    // then create shapes to compare container-select and h2 typography.
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(String(error)))
    await installDesktopStub(page)
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    await pwExpect(page.locator('.editor-shell')).toBeVisible({ timeout: 90_000 })
    await enterEditor(page)

    for (const viewport of scaleOneViewports) {
      await page.setViewportSize(viewport)
      const expectedDensity = viewport.width <= 900 ? 'narrow' : viewport.width <= 1180 ? 'desk' : 'wide'
      await pwExpect(page.locator('.editor-shell')).toHaveAttribute('data-density', expectedDensity, { timeout: 10_000 })
      await page.waitForTimeout(220)
      await checkCase(page, viewport.width, viewport.height, 1)
    }

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(220)
    await createShape(page, '画板', 140, 140)
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1120, height: 760 }, { width: 960, height: 700 }] as const) {
      await page.setViewportSize(viewport)
      await page.waitForTimeout(160)
      const title = await readContainerTitle(page)
      expect(title.select, `${viewport.width}x${viewport.height} container title`).not.toBeNull()
      expect(title.select!.text).toContain('画框')
      expect(title.select!.fontSize).toBe('12px')
      expect(Number(title.select!.fontWeight)).toBeGreaterThanOrEqual(600)
      expect(Number(title.select!.fontWeight)).toBeLessThanOrEqual(650)
      expect(title.select!.height).toBeLessThanOrEqual(26)
    }
    await page.setViewportSize({ width: 820, height: 640 })
    await page.waitForTimeout(160)
    await page.locator('.canvas-panel-toggle.right').click()
    await pwExpect(page.locator('[data-testid="figma-container-type-select"]')).toBeVisible()
    const narrowTitle = await readContainerTitle(page)
    expect(narrowTitle.select!.fontSize).toBe('12px')
    expect(Number(narrowTitle.select!.fontWeight)).toBeGreaterThanOrEqual(600)
    expect(Number(narrowTitle.select!.fontWeight)).toBeLessThanOrEqual(650)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(160)
    await createShape(page, '矩形', 420, 180)
    const rectangleTitle = await readContainerTitle(page)
    expect(rectangleTitle.h2, 'rectangle title').not.toBeNull()
    expect(rectangleTitle.h2!.text).toBe('矩形')
    expect(rectangleTitle.h2!.fontSize).toBe('12px')
    expect(Number(rectangleTitle.h2!.fontWeight)).toBeGreaterThanOrEqual(600)
    expect(Number(rectangleTitle.h2!.fontWeight)).toBeLessThanOrEqual(650)
    expect(errors).toEqual([])
    await page.close({ runBeforeUnload: false })

    // 120% interface scale: real stored preference drives the zoomed shell.
    const origin = new URL(base).origin
    const scaledContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      storageState: {
        cookies: [],
        origins: [{ origin, localStorage: [{ name: interfacePreferenceKey, value: JSON.stringify({ interfaceScale: 1.2 }) }] }],
      },
    })
    const scaledPage = await scaledContext.newPage()
    const scaledErrors: string[] = []
    scaledPage.on('pageerror', error => scaledErrors.push(String(error)))
    await installDesktopStub(scaledPage)
    await scaledPage.goto(base, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    await pwExpect(scaledPage.locator('.editor-shell')).toBeVisible({ timeout: 90_000 })
    await enterEditor(scaledPage)
    await scaledPage.waitForTimeout(220)
    await checkCase(scaledPage, 1440, 900, 1.2)
    await createShape(scaledPage, '画板', 140, 140)
    const selectedIcons = (await measureChrome(scaledPage)).icons
    for (const icon of selectedIcons) {
      expect(icon.strokeWidth, `selected @1.2 icon stroke ${icon.label}`).toBe('1.5px')
      expect(iconTiers, `selected @1.2 icon width ${icon.label}`).toContain(Math.round(icon.width))
      expect(iconTiers, `selected @1.2 icon height ${icon.label}`).toContain(Math.round(icon.height))
    }
    const scaledTitle = await scaledPage.evaluate(() => {
      const select = document.querySelector<HTMLElement>('[data-testid="figma-container-type-select"]')
      return select ? { fontSize: getComputedStyle(select).fontSize, fontWeight: getComputedStyle(select).fontWeight, text: select.textContent?.trim() } : null
    })
    expect(scaledTitle).not.toBeNull()
    expect(scaledTitle!.text).toContain('画框')
    expect(scaledTitle!.fontSize).toBe('12px')
    expect(Number(scaledTitle!.fontWeight)).toBeGreaterThanOrEqual(600)
    expect(Number(scaledTitle!.fontWeight)).toBeLessThanOrEqual(650)
    expect(scaledErrors).toEqual([])
    await scaledContext.close()
  } finally {
    await browser?.close().catch(() => {})
    await server.close()
  }
})
