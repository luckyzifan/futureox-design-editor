import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { createServer } from 'vite'
import { launchLayoutTestBrowser } from './browser-test-launch'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const issueName = 'Apple iPhone XR (64GB) - Black'
const cases = [
  { locale: 'zh-CN', name: `${issueName} with an extended product description`, affix: '的交互', truncated: true },
  { locale: 'zh-CN', name: issueName, affix: '的交互' },
  { locale: 'zh-CN', name: '按钮', affix: '的交互', truncated: false },
  { locale: 'zh-CN', name: '这是一个用于验证原型交互标题在狭窄检查器中正确省略的非常长中文图层名称', affix: '的交互', truncated: true },
  { locale: 'en', name: `${issueName} with an extended product description`, affix: 'Interactions for', truncated: true },
  { locale: 'en', name: 'Button', affix: 'Interactions for', truncated: false },
] as const

const harnessCode = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import '/src/styles.css'
import '/src/chrome-polish.css'
import '/src/figma-editor-workspace.css'
import '/src/sketch-workspace.css'
import '/src/modal-system.css'
import { DesignTools } from '/src/DesignTools.tsx'
import { Editor } from '/src/engine.ts'
import { blank, node } from '/src/model.ts'
import { interfacePreference } from '/src/interface-preference.ts'

interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
const root = createRoot(document.getElementById('root'))
function Harness({ name }) {
  const [editor] = React.useState(() => {
    const doc = blank('Prototype heading layout')
    const text = node('text', 0, 0, 320, 40)
    text.name = name
    text.text = 'Layer content'
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const instance = new Editor(doc)
    instance.select([text.id])
    return instance
  })
  React.useEffect(() => () => editor.dispose(), [editor])
  return React.createElement('div', { className: 'editor-shell', 'data-ui-mode': 'figma', style: { display: 'block', width: '1920px', height: '1200px' } },
    React.createElement('div', { className: 'properties-workspace', style: { height: '1200px' } },
      React.createElement('div', { className: 'properties-content' },
        React.createElement(DesignTools, { editor, initialTab: 'prototype', embedded: true, onClose() {}, onPresent() {} }),
      ),
    ),
  )
}
window.__setPrototypeHeading = (name, locale) => {
  interfacePreference.set({ locale })
  root.render(React.createElement(Harness, { key: name, name }))
}
window.__setPrototypeHeading('Initial layer', 'zh-CN')
`

test('#3624 prototype headings ellipsize only the layer name in real Chromium layout', { timeout: 60_000 }, async () => {
  const server = await createServer({
    root: clientDir,
    server: { host: '127.0.0.1', port: 0, strictPort: true },
    logLevel: 'error',
    plugins: [{
      name: 'prototype-heading-3624-harness',
      resolveId(id) {
        if (id === 'virtual:prototype-heading-3624.tsx') return '\0virtual:prototype-heading-3624.tsx'
      },
      load(id) {
        if (id === '\0virtual:prototype-heading-3624.tsx') return harnessCode
      },
      configureServer(instance) {
        instance.middlewares.use('/__prototype-heading-3624', async (_req, res) => {
          const html = await instance.transformIndexHtml(
            '/__prototype-heading-3624',
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Prototype heading regression</title></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:prototype-heading-3624.tsx"></script></body></html>',
          )
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(html)
        })
      },
    }],
  })
  let browser: Awaited<ReturnType<typeof launchLayoutTestBrowser>> | undefined
  try {
    await server.listen()
    browser = await launchLayoutTestBrowser()
    const page = await browser.newPage({ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(String(error)))
    await page.goto(`${server.resolvedUrls!.local[0]}__prototype-heading-3624`, { waitUntil: 'networkidle' })
    await page.locator('.embedded-design-tools .prototype-interactions-heading').waitFor({ state: 'visible', timeout: 30_000 }).catch(async error => {
      console.log(`#3624 harness body: ${await page.locator('body').innerText()}`)
      throw error
    })

    for (const sample of cases) {
      const expected = sample.locale === 'en' ? `Interactions for ${sample.name}` : `${sample.name} 的交互`
      await page.evaluate(({ name, locale }) => {
        ;(window as unknown as { __setPrototypeHeading(name: string, locale: string): void }).__setPrototypeHeading(name, locale)
      }, sample)
      await page.waitForFunction(text => document.querySelector('.embedded-design-tools .prototype-interactions-heading')?.textContent === text, expected)
      const metrics = await page.evaluate(({ name, affix }) => {
        const heading = document.querySelector<HTMLElement>('.embedded-design-tools .prototype-interactions-heading')!
        const nameElement = heading.querySelector<HTMLElement>('[data-prototype-layer-name]')
        const affixElement = heading.querySelector<HTMLElement>('[data-prototype-heading-affix]')
        const fullText = heading.textContent!
        const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT)
        const textNodes: Text[] = []
        let currentText: Node | null
        while ((currentText = walker.nextNode())) textNodes.push(currentText as Text)
        const box = (rect: DOMRect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom })
        const elementBox = (element: Element) => box(element.getBoundingClientRect())
        const rangeBoxes = (start: number, end: number) => {
          let offset = 0
          let startPoint: { node: Text; offset: number } | undefined
          let endPoint: { node: Text; offset: number } | undefined
          for (const node of textNodes) {
            const next = offset + node.data.length
            if (!startPoint && start >= offset && start <= next) startPoint = { node, offset: start - offset }
            if (!endPoint && end >= offset && end <= next) endPoint = { node, offset: end - offset }
            offset = next
          }
          if (!startPoint || !endPoint) throw new Error(`Missing text range ${start}:${end} in ${fullText}`)
          const range = document.createRange()
          range.setStart(startPoint.node, startPoint.offset)
          range.setEnd(endPoint.node, endPoint.offset)
          return [...range.getClientRects()].map(box)
        }
        const affixStart = affix === '的交互' ? fullText.length - affix.length : 0
        const nameStart = affix === '的交互' ? 0 : affixStart + affix.length + 1
        const nameRanges = rangeBoxes(nameStart, nameStart + name.length)
        const affixRanges = rangeBoxes(affixStart, affixStart + affix.length)
        const headingBox = elementBox(heading)
        const intersects = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
          a.x < b.right - 0.5 && a.right > b.x + 0.5 && a.y < b.bottom - 0.5 && a.bottom > b.y + 0.5
        const inside = (child: ReturnType<typeof box>) =>
          child.x >= headingBox.x - 0.5 && child.right <= headingBox.right + 0.5 &&
          child.y >= headingBox.y - 0.5 && child.bottom <= headingBox.bottom + 0.5
        const nameBoxes = nameElement ? [elementBox(nameElement)] : nameRanges
        const affixBoxes = affixElement ? [elementBox(affixElement)] : affixRanges
        const allRanges = rangeBoxes(0, fullText.length)
        const lineHeight = Number.parseFloat(getComputedStyle(heading).lineHeight)
        return {
          heading: {
            text: fullText,
            title: heading.title,
            clientWidth: heading.clientWidth,
            scrollWidth: heading.scrollWidth,
            height: headingBox.height,
            lineHeight,
            singleLine: allRanges.every(rect => Math.abs(rect.y - allRanges[0].y) < 1),
          },
          name: nameElement ? {
            clientWidth: nameElement.clientWidth,
            scrollWidth: nameElement.scrollWidth,
            textOverflow: getComputedStyle(nameElement).textOverflow,
            overflowX: getComputedStyle(nameElement).overflowX,
            whiteSpace: getComputedStyle(nameElement).whiteSpace,
          } : null,
          affix: affixElement ? {
            text: affixElement.textContent,
            clientWidth: affixElement.clientWidth,
            scrollWidth: affixElement.scrollWidth,
            flex: getComputedStyle(affixElement).flex,
            whiteSpace: getComputedStyle(affixElement).whiteSpace,
          } : null,
          affixSingleLine: affixRanges.every(rect => Math.abs(rect.y - affixRanges[0].y) < 1),
          affixInside: affixBoxes.every(inside),
          noOverlap: nameBoxes.every(a => affixBoxes.every(b => !intersects(a, b))),
        }
      }, sample)

      expect(metrics.heading.text).toBe(expected)
      expect(metrics.heading.scrollWidth).toBeLessThanOrEqual(metrics.heading.clientWidth + 1)
      expect(metrics.heading.singleLine).toBe(true)
      expect(metrics.heading.height).toBeLessThanOrEqual(metrics.heading.lineHeight + 1)
      expect(metrics.affixSingleLine).toBe(true)
      expect(metrics.affixInside).toBe(true)
      expect(metrics.noOverlap).toBe(true)
      expect(metrics.heading.title).toBe(expected)
      expect(metrics.affix?.text?.trim()).toBe(sample.affix)
      expect(metrics.affix?.flex).toBe('0 0 auto')
      expect(metrics.affix?.whiteSpace).toBe('pre')
      expect(metrics.affix!.scrollWidth).toBeLessThanOrEqual(metrics.affix!.clientWidth + 1)
      expect(metrics.name?.textOverflow).toBe('ellipsis')
      expect(metrics.name?.overflowX).toBe('hidden')
      expect(metrics.name?.whiteSpace).toBe('nowrap')
      if ('truncated' in sample) {
        if (sample.truncated) expect(metrics.name!.scrollWidth).toBeGreaterThan(metrics.name!.clientWidth)
        else expect(metrics.name!.scrollWidth).toBeLessThanOrEqual(metrics.name!.clientWidth + 1)
      }
    }
    expect(errors).toEqual([])
  } finally {
    await browser?.close()
    await server.close()
  }
})
