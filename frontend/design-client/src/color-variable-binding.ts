import { useContext } from 'react'
import { PendingEditContext } from './pending-edit-context'
import { useInterfacePreferences } from './interface-preference'
import { executeDesignSystemOperation } from './automation/design-system'
import { effectiveVariableModesForNode } from './design-system'
import { createSketchSwatch, syncSketchSwatchTables } from './sketch-swatch'
import { rememberColorVariableForNode, rememberLastColorVariable } from './last-color-variable'
import { withPickerOpacity } from './color-field'
import { recentColorsStore } from './recent-colors'
import type { Editor } from './engine'

export type ColorVariableBindingTarget = {
  editor?: Editor | null
  nodeId?: string
  path?: string
}

export type VariableActionResult = { ok: true } | { ok: false; error: string }

function libraryVariableReadOnly(variableId: string | undefined) {
  return !!variableId && variableId.includes('/')
}

/** Shared variable binding/unbinding/updating logic for non-solid-fill color
 * wells (gradient stops, drop/inner shadows, noise colors, Sketch tints & glass). */
export function useColorVariableBinding({ editor: editorProp, nodeId, path }: ColorVariableBindingTarget) {
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const { uiMode } = useInterfacePreferences()
  const doc = editor?.state.doc
  const node = doc && nodeId ? doc.nodes[nodeId] : undefined
  const bindingPath = path && nodeId ? path : undefined
  const boundVariableId = bindingPath ? node?.bindings?.[bindingPath] : undefined
  const boundVariable = boundVariableId ? doc?.designSystem?.variables[boundVariableId] : undefined
  const variableReadOnly = libraryVariableReadOnly(boundVariableId)
  const documentSpace = doc?.colorManagement?.documentSpace

  const bindVariable = (variableId: string): VariableActionResult => {
    if (!editor || !nodeId || !bindingPath) return { ok: false, error: '无法绑定颜色变量' }
    if (uiMode === 'sketch') rememberColorVariableForNode(editor.state.doc, nodeId, variableId)
    try {
      const result = editor.change('绑定颜色变量', document => {
        if (!document.nodes[nodeId]) throw new Error('图层已变化，请重新选择颜色变量')
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: bindingPath, variableId }, {
          pageId: editor.state.page,
          selection: editor.state.selection,
        })
      })
      if (result.status === 'rejected') return { ok: false, error: result.message }
      return { ok: true }
    } catch (reason) {
      return { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
    }
  }

  const detachVariable = (): VariableActionResult => {
    if (!editor || !nodeId || !bindingPath) return { ok: false, error: '无法解绑颜色变量' }
    try {
      const result = editor.change('解绑颜色变量', document => {
        executeDesignSystemOperation(document, 'variable.unbind', { nodeId, path: bindingPath }, {
          pageId: editor.state.page,
          selection: editor.state.selection,
        })
      })
      if (result.status === 'rejected') return { ok: false, error: result.message }
      return { ok: true }
    } catch (reason) {
      return { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
    }
  }

  const updateVariable = (draftColor: string): VariableActionResult => {
    if (!editor || !boundVariableId || variableReadOnly) return { ok: false, error: '无法更新颜色变量' }
    const currentDoc = editor.state.doc
    const variable = currentDoc.designSystem?.variables[boundVariableId]
    const collection = variable ? currentDoc.designSystem?.collections[variable.collection] : undefined
    const activeMode = variable ? effectiveVariableModesForNode(currentDoc, nodeId ?? '')[variable.collection] : undefined
    const mode = activeMode ?? collection?.defaultMode ?? (variable ? Object.keys(variable.values)[0] : undefined)
    if (!mode) return { ok: false, error: '无法确定变量模式' }
    const nextColor = withPickerOpacity(draftColor, '100', documentSpace)
    recentColorsStore.record(nextColor)
    const result = editor.change('更新颜色变量值', document => {
      if (boundVariableId.includes('/')) return
      const target = document.designSystem?.variables[boundVariableId]
      if (target) target.values[mode] = nextColor
    })
    if (result.status === 'rejected') return { ok: false, error: result.message }
    return { ok: true }
  }

  const renameVariable = (nextName: string): VariableActionResult => {
    const trimmed = nextName.trim()
    if (!editor || !boundVariableId || !trimmed || variableReadOnly) return { ok: false, error: '无效变量名称' }
    const result = editor.change('重命名颜色变量', document => {
      if (boundVariableId.includes('/')) return
      const target = document.designSystem?.variables[boundVariableId]
      if (target) {
        target.name = trimmed
        syncSketchSwatchTables(document)
      }
    })
    if (result.status === 'rejected') return { ok: false, error: result.message }
    return { ok: true }
  }

  const createSketchVariable = (name: string, draftColor: string): VariableActionResult => {
    if (!editor || !nodeId || !bindingPath) return { ok: false, error: '无法新建颜色变量' }
    const nextColor = withPickerOpacity(draftColor, '100', documentSpace)
    const result = editor.change('新建颜色变量', document => {
      const id = createSketchSwatch(document, name, nextColor)
      rememberLastColorVariable(id, nextColor)
      if (!document.nodes[nodeId]) return
      try {
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: bindingPath, variableId: id }, {
          pageId: editor.state.page,
          selection: editor.state.selection,
        })
      } catch {
        document.nodes[nodeId].bindings = { ...(document.nodes[nodeId].bindings ?? {}), [bindingPath]: id }
      }
    })
    if (result.status === 'rejected') return { ok: false, error: result.message }
    return { ok: true }
  }

  return {
    editor,
    uiMode,
    node,
    bindingPath,
    boundVariableId,
    boundVariable,
    variableReadOnly,
    canBind: !!(editor && nodeId && bindingPath),
    bindVariable,
    detachVariable,
    updateVariable,
    renameVariable,
    createSketchVariable,
  }
}
