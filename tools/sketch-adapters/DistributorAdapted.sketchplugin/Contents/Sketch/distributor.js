'use strict'
const sketch = require('sketch')
const UI = require('sketch/ui')
const Settings = require('sketch/settings')
const DEFAULT = { direction: 'Horizontal', spacing: 10, mode: 'Edges' }
const keyFor = page => `distribution:${page.id}`
function report(message) { UI.message(message) }
function selected(doc) {
  const layers = doc.selectedLayers.layers
  if (layers.length < 2) { report('Select at least two sibling layers.'); return null }
  const parent = layers[0].parent
  if (!parent || layers.some(l => l.parent?.id !== parent.id)) {
    report('Distribution requires layers with the same parent.'); return null
  }
  for (const l of layers) {
    if (l.locked || Number(l.transform?.rotation || 0) !== 0) {
      report('Locked or rotated layers are not supported by this adaptation.'); return null
    }
    for (let ancestor = l.parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.locked) { report('A parent is locked.'); return null }
    }
    const f = l.frame
    if (![f.x,f.y,f.width,f.height].every(Number.isFinite)) {
      report('Layer geometry is not finite.'); return null
    }
  }
  return layers
}
function valid(settings) {
  return settings && ['Horizontal','Vertical'].includes(settings.direction) &&
    ['Edges','Centers'].includes(settings.mode) && Number.isFinite(settings.spacing) && Math.abs(settings.spacing) <= 1e6
}
function place(layers, settings) {
  const axis = settings.direction === 'Horizontal' ? 'x' : 'y'
  const size = axis === 'x' ? 'width' : 'height'
  const centers = settings.mode === 'Centers'
  const sorted = layers.map((layer,i) => {
    const start = layer.frame[axis], len = layer.frame[size]
    return {layer,i,start,size:len,order:centers ? start + len * .5 : start}
  }).sort((a,b)=>a.order-b.order || a.start-b.start || a.i-b.i)
  let previous = sorted[0].start + sorted[0].size * (centers ? .5 : 1)
  const positions = sorted.slice(1).map(row => {
    const start = previous + settings.spacing - (centers ? row.size * .5 : 0)
    previous = start + row.size * (centers ? .5 : 1)
    return {layer:row.layer,start}
  })
  if (positions.some(p => !Number.isFinite(p.start) || Math.abs(p.start)>1e9)) {
    report('Distribution exceeds the supported coordinate range.'); return false
  }
  for (const p of positions) {
    const delta = p.start - p.layer.frame[axis]
    p.layer.frame.offset(axis === 'x' ? delta : 0, axis === 'y' ? delta : 0)
  }
  return true
}
async function run(direction, reuse) {
  const doc = sketch.getSelectedDocument()
  if (!doc) return
  const layers = selected(doc)
  if (!layers) return
  const page = doc.selectedPage
  const stored = Settings.documentSettingForKey(doc,keyFor(page))
  const last = valid(stored) ? stored : DEFAULT
  let settings = {...last}
  if (!reuse) {
    try {
      settings.direction = direction || await UI.getInputFromUser('Direction', {
        type:UI.INPUT_TYPE.selection,possibleValues:['Horizontal','Vertical'],initialValue:last.direction})
      const spacing = await UI.getInputFromUser('Spacing (px)', {initialValue:String(last.spacing)})
      const clean = String(spacing).trim()
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(clean)) { report('Enter a finite numeric spacing.'); return }
      settings.spacing = Number(clean) || 0
      settings.mode = await UI.getInputFromUser('Space between', {
        type:UI.INPUT_TYPE.selection,possibleValues:['Edges','Centers'],initialValue:last.mode})
    } catch (error) {
      if (String(error?.message || error).includes('user_cancelled')) return
      throw error
    }
  }
  if (!valid(settings)) { report('Invalid distribution settings.'); return }
  // Recheck the selected identities after prompts; do not apply to a stale selection.
  const current = selected(doc)
  if (!current || doc.selectedPage.id !== page.id || current.length !== layers.length ||
      current.some((l,i)=>l.id!==layers[i].id)) return
  if (place(current,settings) && !reuse) Settings.setDocumentSettingForKey(doc,keyFor(page),settings)
}
module.exports = {
  distribute: () => run(null,false),
  horizontal: () => run('Horizontal',false),
  vertical: () => run('Vertical',false),
  repeat: () => run(null,true)
}
