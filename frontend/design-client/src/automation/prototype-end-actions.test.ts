import { describe, expect, it } from 'vitest'
import { blank, node } from '../model'
import { emptySystem } from '../design-system'
import { applyDesignSystemOperation } from './design-system'
import { exportDesignCode } from './export'

function fixture() {
  const document = blank('End actions')
  document.schemaVersion = 38
  const shape = node('rectangle', 0, 0, 80, 40)
  document.nodes[shape.id] = shape
  document.pages[0].children = [shape.id]
  document.designSystem = emptySystem()
  document.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  document.designSystem.activeModes.theme = 'Light'
  document.designSystem.variables.flag = {
    name: 'Flag', kind: 'boolean', collection: 'theme', values: { Light: true },
  }
  return { document, shape }
}

describe('prototype endActions automation coverage', () => {
  it('blocks deleting a variable referenced only by nested endActions actions', () => {
    const { document, shape } = fixture()
    document.prototype = {
      interactions: {
        [shape.id]: [{
          trigger: 'while-hovering',
          actions: [{ kind: 'back' }],
          endActions: [{
            kind: 'if',
            expression: { kind: 'literal', value: true },
            thenActions: [{ kind: 'set-variable', target: 'flag', value: false }],
            elseActions: [],
          }],
        }],
      },
    }
    expect(() => applyDesignSystemOperation(document, 'variable.delete', { variableId: 'flag' }))
      .toThrow(/prototype action or condition/)
    document.prototype.interactions[shape.id][0].endActions = [{ kind: 'back' }]
    expect(applyDesignSystemOperation(document, 'variable.delete', { variableId: 'flag' }).result).toEqual({ id: 'flag' })
  })

  it('warns about static HTML export when typed logic lives only in endActions', () => {
    const { document, shape } = fixture()
    document.prototype = {
      interactions: {
        [shape.id]: [{
          trigger: 'while-hovering',
          actions: [{ kind: 'back' }],
          endActions: [{
            kind: 'if',
            expression: { kind: 'literal', value: true },
            thenActions: [],
            elseActions: [],
          }],
        }],
      },
    }
    expect(exportDesignCode(document).warnings.some(warning => warning.code === 'PROTOTYPE_LOGIC_NOT_EXPORTED')).toBe(true)
    document.prototype.interactions[shape.id][0].endActions = [{ kind: 'back' }]
    expect(exportDesignCode(document).warnings.some(warning => warning.code === 'PROTOTYPE_LOGIC_NOT_EXPORTED')).toBe(false)
  })
})
