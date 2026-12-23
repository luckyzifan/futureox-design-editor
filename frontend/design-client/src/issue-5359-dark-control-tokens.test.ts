// Static CSS contracts for #5359: shared controls must carry both dark tokens.
import { readFileSync } from 'node:fs'
import postcss, { type Declaration, type Rule } from 'postcss'
import { expect, test } from 'vitest'

const readCss = (name: string) => postcss.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'))
const normSelector = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declarations = (rule: Rule) => Object.fromEntries(rule.nodes
  .filter((node): node is Declaration => node.type === 'decl')
  .map(node => [node.prop, node.value]))
function rules(css: ReturnType<typeof readCss>, predicate: (selector: string) => boolean) {
  const found: Rule[] = []
  css.walkRules(rule => { if (predicate(normSelector(rule))) found.push(rule) })
  return found
}
const bothDark = (selector: string) =>
  selector.includes(':root[data-sketch-appearance="dark"]') &&
  selector.includes(':root[data-figma-appearance="dark"]')

test('#5359 dark switch tracks and scrollbar hover cover Figma and Sketch dark', () => {
  const styles = readCss('styles.css')
  const switchTracks = rules(styles, selector =>
    bothDark(selector) && selector.includes('input[type="checkbox"][role="switch"]:not(:checked):not(:indeterminate)'))
  expect(switchTracks).toHaveLength(1)
  expect(declarations(switchTracks[0]).background).toBe('#525258')

  const scrollbarHover = rules(styles, selector =>
    bothDark(selector) && selector.includes('.editor-shell *::-webkit-scrollbar-thumb:hover'))
  expect(scrollbarHover).toHaveLength(1)
  expect(declarations(scrollbarHover[0])['background-color']).toBe('#6a6a72')
})

test('#5359 dark range tracks/thumbs and prototype frame picker cover both appearances', () => {
  const figma = readCss('figma-editor-workspace.css')
  const tracks = rules(figma, selector =>
    bothDark(selector) &&
    selector.includes('.property-color-popover input[type="range"]:not(.property-color-hue):not(.property-color-opacity)') &&
    selector.includes('.image-adjust-sliders input[type="range"]') &&
    !selector.includes('::-webkit-slider-thumb'))
  expect(tracks).toHaveLength(1)
  expect(declarations(tracks[0]).background).toBe('#46464a')

  const thumbs = rules(figma, selector =>
    bothDark(selector) &&
    selector.includes('.property-color-popover input[type="range"]::-webkit-slider-thumb') &&
    selector.includes('.image-adjust-sliders input[type="range"]::-webkit-slider-thumb'))
  expect(thumbs).toHaveLength(1)
  expect(declarations(thumbs[0]).background).toBe('#ffffff')

  const prototyping = readCss('sketch-prototyping.css')
  const menu = rules(prototyping, selector => bothDark(selector) && selector.includes('.prototype-frame-picker-menu'))
  expect(menu).toHaveLength(1)
  expect(declarations(menu[0]).background).toBe('#242424')
  const summary = rules(prototyping, selector => bothDark(selector) && selector.includes('.prototype-frame-picker > summary'))
  expect(summary).toHaveLength(1)
  expect(declarations(summary[0]).background).toBe('#2a2a2c')
})
