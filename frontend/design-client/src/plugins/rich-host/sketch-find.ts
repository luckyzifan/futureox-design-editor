/** Guest-side Sketch DOM selector parser/matcher for sketch.find(). */
export const SKETCH_FIND_SOURCE = String.raw`
  function sketchFindParseSelector(query) {
    const text = String(query == null ? '' : query).trim()
    if (!text || text === '*') return { wildcard: true, groups: [] }
    const rawGroups = []
    let current = ''
    let quote = null
    let bracket = 0
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (quote) {
        current += ch
        if (ch === quote && text[i - 1] !== '\\') quote = null
        continue
      }
      if (ch === '"' || ch === "'") { quote = ch; current += ch; continue }
      if (ch === '[') { bracket += 1; current += ch; continue }
      if (ch === ']') {
        if (bracket === 0) return null
        bracket -= 1
        current += ch
        continue
      }
      if (ch === ',' && bracket === 0) { rawGroups.push(current); current = ''; continue }
      current += ch
    }
    if (quote || bracket !== 0) return null
    rawGroups.push(current)
    const groups = []
    for (let g = 0; g < rawGroups.length; g++) {
      const raw = rawGroups[g].trim()
      if (!raw) return null
      const conditions = []
      let i = 0
      while (i < raw.length) {
        const ch = raw[i]
        if (/\s/.test(ch)) { i += 1; continue }
        if (ch === '[') {
          let j = i + 1
          let innerQuote = null
          for (; j < raw.length; j++) {
            const c = raw[j]
            if (innerQuote) {
              if (c === innerQuote && raw[j - 1] !== '\\') innerQuote = null
              continue
            }
            if (c === '"' || c === "'") { innerQuote = c; continue }
            if (c === ']') break
          }
          if (j >= raw.length) return null
          const inner = raw.slice(i + 1, j).trim()
          const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*(!=|=|~=|\^=|\$=|\*=)\s*(.*)$/.exec(inner)
          if (!match) return null
          let value = match[3].trim()
          if (!value) return null
          if (value[0] === '"' || value[0] === "'") {
            if (value.length < 2 || value[value.length - 1] !== value[0]) return null
            value = value.slice(1, -1).replace(/\\(["'\\])/g, '$1')
          } else if (/[\s\[\]'"=]/.test(value)) return null
          conditions.push({ kind: 'attr', name: match[1].toLowerCase(), op: match[2], value: value })
          i = j + 1
          continue
        }
        if (ch === '#') {
          let j = i + 1
          while (j < raw.length && /[A-Za-z0-9_.-]/.test(raw[j])) j += 1
          const value = raw.slice(i + 1, j)
          if (!value || raw[j] === '#') return null
          conditions.push({ kind: 'id', value: value })
          i = j
          continue
        }
        if (/[A-Za-z_$]/.test(ch)) {
          let j = i + 1
          while (j < raw.length && /[A-Za-z0-9_$]/.test(raw[j])) j += 1
          conditions.push({ kind: 'type', value: raw.slice(i, j) })
          i = j
          continue
        }
        return null
      }
      if (!conditions.length) return null
      groups.push(conditions)
    }
    return { wildcard: false, groups: groups }
  }

  function sketchFindIsSelected(node) {
    const selection = figma.currentPage.selection || []
    for (let i = 0; i < selection.length; i++) {
      if (selection[i] && selection[i].id === node.id) return true
    }
    return false
  }

  function sketchFindAttributeValue(node, name) {
    if (name === 'id' || name === 'objectid') return node.id
    if (name === 'name') return node.name
    if (name === 'type' || name === 'class') return sketchTypeOf(node)
    if (name === 'selected') return sketchFindIsSelected(node)
    if (name === 'hidden') return node.visible === false
    if (name === 'visible') return node.visible !== false
    if (name === 'locked') return !!node.locked
    return undefined
  }

  function sketchFindAttributeMatches(node, condition) {
    const actual = sketchFindAttributeValue(node, condition.name)
    if (actual === undefined) return false
    let expected = condition.value
    if (typeof actual === 'boolean') {
      if (expected === 'true') expected = true
      else if (expected === 'false') expected = false
    }
    const actualText = typeof actual === 'boolean' ? (actual ? 'true' : 'false') : String(actual)
    const expectedText = typeof expected === 'boolean' ? (expected ? 'true' : 'false') : String(expected)
    if (condition.op === '=') return actualText === expectedText
    if (condition.op === '!=') return actualText !== expectedText
    if (condition.op === '^=') return actualText.indexOf(expectedText) === 0
    if (condition.op === '$=') return expectedText.length <= actualText.length && actualText.lastIndexOf(expectedText) === actualText.length - expectedText.length
    if (condition.op === '*=') return expectedText.length > 0 && actualText.indexOf(expectedText) >= 0
    if (condition.op === '~=') return expectedText.length > 0 && (' ' + actualText + ' ').indexOf(' ' + expectedText + ' ') >= 0
    return false
  }

  function sketchFindTypeMatches(node, wanted) {
    const actual = sketchTypeOf(node)
    if (wanted === actual) return true
    if (wanted === 'Layer' || wanted === 'AnyLayer') return true
    if (wanted === 'Shape' && actual === 'ShapePath') return true
    if (wanted === 'ShapePath' && actual === 'ShapePath') return true
    if (wanted === 'Rectangle' && node.type === 'RECTANGLE') return true
    if (wanted === 'Ellipse' && node.type === 'ELLIPSE') return true
    if (wanted === 'Text' && node.type === 'TEXT') return true
    if (wanted === 'Group' && actual === 'Group') return true
    if (wanted === 'Artboard' && actual === 'Artboard') return true
    return false
  }

  function sketchFindNodeMatches(node, parsed) {
    if (!node || parsed.wildcard) return true
    for (let g = 0; g < parsed.groups.length; g++) {
      const conditions = parsed.groups[g]
      let matched = true
      for (let c = 0; c < conditions.length; c++) {
        const condition = conditions[c]
        if (condition.kind === 'type') {
          if (!sketchFindTypeMatches(node, condition.value)) { matched = false; break }
        } else if (condition.kind === 'id') {
          if (node.id !== condition.value) { matched = false; break }
        } else if (!sketchFindAttributeMatches(node, condition)) {
          matched = false
          break
        }
      }
      if (matched) return true
    }
    return false
  }
`
