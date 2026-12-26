import { useContext } from 'react'
import { PendingEditContext } from './pending-edit-context'
import { useInterfacePreferences } from './interface-preference'
import { executeDesignSystemOperation } from './automation/design-system'
import { activeVariableCollection, effectiveVariableModesForNode, setCollectionOverride } from './design-system'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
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

function targetNodeBlockedError(doc: DesignDocument, nodeId: string): string | null {
  if (!doc.nodes[nodeId]) return '图层已变化，请重新选择颜色变量'
  const parents = allParents(doc)
  if (protectedNodeReason(doc, nodeId, createProtectedNodeScope(doc, parents)) !== null) {
    return '受保护页面或外部组件库中的图层不可编辑'
  }
  if (isEffectivelyLocked(doc, nodeId, parents)) {
    return '锁定图层不可编辑'
  }
  return null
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
  const targetBlocked = !!(doc && nodeId && targetNodeBlockedError(doc, nodeId) !== null)
  const canEditTarget = () => !editor || (!editor.readOnly &&
    (!nodeId || targetNodeBlockedError(editor.state.doc, nodeId) === null))

  const bindVariable = (variableId: string): VariableActionResult => {
    if (!editor || !nodeId || !bindingPath) return { ok: false, error: '无法绑定颜色变量' }
    if (editor.readOnly) return { ok: false, error: '文档当前为只读模式' }
    const blocked = targetNodeBlockedError(editor.state.doc, nodeId)
    if (blocked) return { ok: false, error: blocked }
    try {
      const result = editor.change('绑定颜色变量', document => {
        const draftBlocked = targetNodeBlockedError(document, nodeId)
        if (draftBlocked) throw new Error(draftBlocked)
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: bindingPath, variableId }, {
          pageId: editor.state.page,
          selection: editor.state.selection,
        })
      })
      if (result.status === 'rejected') return { ok: false, error: result.message }
      if (uiMode === 'sketch') rememberColorVariableForNode(editor.state.doc, nodeId, variableId)
      return { ok: true }
    } catch (reason) {
      return { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
    }
  }

  const detachVariable = (): VariableActionResult => {
    if (!editor || !nodeId || !bindingPath) return { ok: false, error: '无法解绑颜色变量' }
    if (editor.readOnly) return { ok: false, error: '文档当前为只读模式' }
    const blocked = targetNodeBlockedError(editor.state.doc, nodeId)
    if (blocked) return { ok: false, error: blocked }
    try {
      const result = editor.change('解绑颜色变量', document => {
        const draftBlocked = targetNodeBlockedError(document, nodeId)
        if (draftBlocked) throw new Error(draftBlocked)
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
    if (editor.readOnly) return { ok: false, error: '文档当前为只读模式' }
    const currentDoc = editor.state.doc
    if (nodeId) {
      const blocked = targetNodeBlockedError(currentDoc, nodeId)
      if (blocked) return { ok: false, error: blocked }
    }
    const system = currentDoc.designSystem
    const variable = system?.variables[boundVariableId]
    if (!system || !variable) return { ok: false, error: '无法更新颜色变量' }
    const modes = nodeId ? effectiveVariableModesForNode(currentDoc, nodeId) : system.activeModes
    let targetCollectionId: string
    try {
      targetCollectionId = activeVariableCollection(system, boundVariableId, modes)
    } catch (reason) {
      return { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
    }
    if (libraryVariableReadOnly(targetCollectionId)) return { ok: false, error: '外部组件库变量集合不可编辑' }
    const targetCollection = system.collections[targetCollectionId]
    const activeMode = Object.hasOwn(modes, targetCollectionId) ? modes[targetCollectionId] : undefined
    const mode = activeMode && targetCollection?.modes.includes(activeMode)
      ? activeMode
      : targetCollection?.defaultMode ?? (targetCollectionId === variable.collection ? Object.keys(variable.values)[0] : undefined)
    if (!targetCollection || !mode) return { ok: false, error: '无法确定变量模式' }
    const nextColor = withPickerOpacity(draftColor, '100', documentSpace)
    try {
      const result = editor.change('更新颜色变量值', document => {
        if (boundVariableId.includes('/')) return
        if (nodeId) {
          const draftBlocked = targetNodeBlockedError(document, nodeId)
          if (draftBlocked) throw new Error(draftBlocked)
        }
        const target = document.designSystem?.variables[boundVariableId]
        if (!target) return
        if (targetCollectionId !== target.collection) {
          setCollectionOverride(document, targetCollectionId, boundVariableId, mode, nextColor)
        } else {
          target.values[mode] = nextColor
        }
        syncSketchSwatchTables(document)
      })
      if (result.status === 'rejected') return { ok: false, error: result.message }
      recentColorsStore.record(nextColor)
      return { ok: true }
    } catch (reason) {
      return { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
    }
  }

  const renameVariable = (nextName: string): VariableActionResult => {
    const trimmed = nextName.trim()
    if (!editor || !boundVariableId || !trimmed || variableReadOnly) return { ok: false, error: '无效变量名称' }
    if (editor.readOnly) return { ok: false, error: '文档当前为只读模式' }
    if (nodeId) {
      const blocked = targetNodeBlockedError(editor.state.doc, nodeId)
      if (blocked) return { ok: false, error: blocked }
    }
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
    if (editor.readOnly) return { ok: false, error: '文档当前为只读模式' }
    const blocked = targetNodeBlockedError(editor.state.doc, nodeId)
    if (blocked) return { ok: false, error: blocked }
    const nextColor = withPickerOpacity(draftColor, '100', documentSpace)
    let createdId: string | undefined
    try {
      const result = editor.change('新建颜色变量', document => {
        const draftBlocked = targetNodeBlockedError(document, nodeId)
        if (draftBlocked) throw new Error(draftBlocked)
        const id = createSketchSwatch(document, name, nextColor)
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: bindingPath, variableId: id }, {
          pageId: editor.state.page,
          selection: editor.state.selection,
        })
        createdId = id
      })
      if (result.status === 'rejected') return { ok: false, error: result.message }
      if (createdId) rememberLastColorVariable(createdId, nextColor)
      return { ok: true }
    } catch (reason) {
      return { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
    }
  }

  return {
    editor,
    uiMode,
    node,
    bindingPath,
    boundVariableId,
    boundVariable,
    variableReadOnly,
    canEditTarget,
    canBind: !!(editor && !editor.readOnly && nodeId && bindingPath && !targetBlocked),
    bindVariable,
    detachVariable,
    updateVariable,
    renameVariable,
    createSketchVariable,
  }
}
