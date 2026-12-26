import { DraftInput } from './DraftInput'
import { InputFamily } from './input-diagnostics'
import type { Editor } from './engine'

export function DocumentNameField({ editor, label, value, readOnly }: {
  editor: Editor
  label: string
  value: string
  readOnly: boolean
}) {
  return <DraftInput aria-label={label} value={value} readOnly={readOnly}
    editor={editor}
    diagnosticFamily={InputFamily.generic}
    revertOnInvalid
    validate={value => {
      const name = value.trim()
      return name.length > 0 && Array.from(name).length <= 200 && !/[\u0000-\u001f\u007f]/.test(name)
    }}
    normalize={value => value.trim().replace(/[\u0000-\u001f\u007f]/g, '')}
    maxLength={200}
    onCommit={(name) => {
      if (name === editor.state.doc.name) return
      const result = editor.change('重命名文档', (d) => { d.name = name })
      if (result?.status === 'rejected') editor.notify(result.message)
    }}
  />
}
