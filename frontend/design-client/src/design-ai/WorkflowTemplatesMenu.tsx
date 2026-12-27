import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { LayoutTemplate, Play, Trash2, X } from 'lucide-react'
import { AppSuggestionInput } from '../AppSuggestionInput'
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import { useEditorReadOnly } from '../editor-selectors'
import { useFigmaDevMode } from '../figma-dev-mode'
import { useInterfacePreferences } from '../interface-preference'
import { modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from '../modal-keyboard'
import {
  WorkflowTemplateError,
  applyWorkflowTemplate,
  captureWorkflowTemplate,
  deleteWorkflowTemplate,
  listDocumentLibraries,
  listWorkflowTemplates,
  subscribeWorkflowTemplates,
  workflowTemplateApplyBlockCode,
  workflowTemplateErrorMessage,
  type WorkflowTemplate,
} from './workflow-templates'

type SkillOption = { name: string; title?: string }

export function WorkflowTemplatesMenu({
  editor,
  desktop,
  locale,
  prompt,
  activeSkillName,
  onApplied,
}: {
  editor: Editor
  desktop?: DesktopBridge | null
  locale: 'zh-CN' | 'en' | (string & {})
  prompt: string
  activeSkillName?: string
  onApplied: (template: WorkflowTemplate) => void
}) {
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const readOnly = useEditorReadOnly(editor)
  const devMode = useFigmaDevMode()
  const { uiMode } = useInterfacePreferences()
  const editorPage = useSyncExternalStore(editor.subscribe, () => editor.state.page, () => editor.state.page)
  const editorDoc = useSyncExternalStore(editor.subscribe, () => editor.state.doc, () => editor.state.doc)
  const editorBusy = useSyncExternalStore(editor.subscribe, () => editor.state.busy, () => editor.state.busy)
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive, () => editor.interactionActive)
  const [open, setOpen] = useState(false)
  const [templates, setTemplates] = useState<WorkflowTemplate[]>(() => listWorkflowTemplates())
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [promptBlueprint, setPromptBlueprint] = useState('')
  const [skillName, setSkillName] = useState('')
  const [libraryIds, setLibraryIds] = useState<string[]>([])
  const [includeSkeleton, setIncludeSkeleton] = useState(true)
  const [skills, setSkills] = useState<SkillOption[]>([])
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const closeDialog = useCallback(() => {
    setOpen(false)
    setError('')
  }, [])

  useModalOwnership(dialogRef, closeButtonRef, triggerRef.current, open)
  useModalEscape(open, closeDialog)

  const applyBlockedCode = useMemo(() => {
    void readOnly
    void devMode
    void uiMode
    void editorPage
    void editorDoc
    void editorBusy
    void interactionActive
    return workflowTemplateApplyBlockCode(editor)
  }, [editor, readOnly, devMode, uiMode, editorPage, editorDoc, editorBusy, interactionActive])
  const applyBlocked = applyBlockedCode !== null
  const saveBlocked = editorBusy || interactionActive

  useEffect(() => {
    setTemplates(listWorkflowTemplates())
    return subscribeWorkflowTemplates(() => setTemplates(listWorkflowTemplates()))
  }, [])

  useEffect(() => {
    if (!open) return
    setTemplates(listWorkflowTemplates())
    const skillHost = desktop?.designSkills
    if (!skillHost) return
    let live = true
    void skillHost.list().then(result => {
      if (!live) return
      if (result.status === 'ok') {
        setSkills((result.skills ?? []).map(skill => ({ name: skill.name, title: skill.title })))
      }
    }).catch(failure => {
      void failure
    })
    return () => { live = false }
  }, [open, desktop])

  const libraries = useMemo(
    () => listDocumentLibraries(editorDoc),
    [editorDoc, open],
  )

  const openDialog = () => {
    setPromptBlueprint(prompt.trim())
    setSkillName(activeSkillName || '')
    setName('')
    setDescription('')
    setLibraryIds([])
    setIncludeSkeleton(true)
    setStatus('')
    setError('')
    setOpen(true)
  }

  const saveCurrent = () => {
    setStatus('')
    setError('')
    try {
      const saved = captureWorkflowTemplate(editor, {
        name,
        description,
        promptBlueprint,
        skillName,
        libraryIds,
        includeSkeleton,
      })
      setTemplates(listWorkflowTemplates())
      setName('')
      setDescription('')
      setStatus(en
        ? `Saved workflow template “${saved.name}” locally.`
        : `已保存本地工作流模板「${saved.name}」。`)
    } catch (failure) {
      if (failure instanceof WorkflowTemplateError) {
        setError(workflowTemplateErrorMessage(failure.code, locale))
      } else {
        setError(failure instanceof Error ? failure.message : (en ? 'Could not save template.' : '保存模板失败。'))
      }
    }
  }

  const applyTemplate = (template: WorkflowTemplate) => {
    setStatus('')
    setError('')
    const outcome = applyWorkflowTemplate(editor, template)
    if (!outcome.ok) {
      setError(workflowTemplateErrorMessage(outcome.error ?? 'APPLY_FAILED', locale))
      return
    }
    onApplied(template)
    setOpen(false)
  }

  const removeTemplate = (template: WorkflowTemplate) => {
    deleteWorkflowTemplate(template.id)
    setTemplates(listWorkflowTemplates())
    setStatus(en ? `Deleted template “${template.name}”.` : `已删除模板「${template.name}」。`)
  }

  const toggleLibrary = (id: string) => {
    setLibraryIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  }

  const skillOptions = useMemo(() => {
    const map = new Map<string, SkillOption>()
    for (const skill of skills) map.set(skill.name, skill)
    if (activeSkillName && !map.has(activeSkillName)) map.set(activeSkillName, { name: activeSkillName })
    return [...map.values()]
  }, [skills, activeSkillName])

  const skillSuggestions = useMemo(
    () => skillOptions.map(skill => skill.name),
    [skillOptions],
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="nomi-pill-btn"
        data-testid="workflow-templates-btn"
        title={en ? 'Save and reuse local workflow templates' : '保存并一键套用本地工作流模板'}
        aria-label={en ? 'Workflow templates' : '工作流模板'}
        onClick={openDialog}
      >
        <LayoutTemplate size={12} />
        <span>{en ? 'Templates' : '模板'}{templates.length > 0 ? ` (${templates.length})` : ''}</span>
      </button>
      {open && createPortal(
        <div
          className="nomi-template-backdrop"
          role="presentation"
          {...modalBackdropProps(closeDialog)}
        >
          <section
            ref={dialogRef}
            className="nomi-template-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={en ? 'Local workflow template library' : '本地工作流模板库'}
            data-testid="workflow-template-dialog"
            tabIndex={-1}
            onKeyDown={event => modalKeyDown(event, closeDialog)}
          >
            <header className="nomi-template-dialog-head">
              <strong><LayoutTemplate size={14} /> {en ? 'Local workflow template library' : '本地工作流模板库'}</strong>
              <button ref={closeButtonRef} type="button" className="nomi-icon-btn" aria-label={en ? 'Close template library' : '关闭模板库'} onClick={closeDialog}>
                <X size={13} />
              </button>
            </header>
            <div className="nomi-template-dialog-body">
              <div className="settings-card nomi-card">
                <div className="nomi-card-title">
                  <span>{en ? 'Save current workflow as template' : '将当前流程保存为模板'}</span>
                </div>
                <div className="agent-settings-grid">
                  <label>
                    {en ? 'Template name' : '模板名称'}
                    <input
                      aria-label={en ? 'Template name' : '模板名称'}
                      maxLength={120}
                      placeholder={en ? 'e.g. Product launch landing page' : '如：产品发布落地页'}
                      value={name}
                      onChange={event => setName(event.target.value)}
                    />
                  </label>
                  <label>
                    {en ? 'Description (optional)' : '说明（可选）'}
                    <input
                      aria-label={en ? 'Template description' : '模板说明'}
                      maxLength={500}
                      value={description}
                      onChange={event => setDescription(event.target.value)}
                    />
                  </label>
                  <label className="is-wide">
                    {en ? 'Prompt blueprint' : '提示词蓝图'}
                    <textarea
                      aria-label={en ? 'Prompt blueprint' : '提示词蓝图'}
                      maxLength={4000}
                      style={{ minHeight: 76 }}
                      value={promptBlueprint}
                      onChange={event => setPromptBlueprint(event.target.value)}
                    />
                  </label>
                  <label>
                    {en ? 'Bound Make Kit / design skill' : '绑定 Make Kit / 设计技能'}
                    <AppSuggestionInput
                      aria-label={en ? 'Bound Make Kit or design skill' : '绑定 Make Kit 或设计技能'}
                      placeholder={en ? 'Optional skill name' : '可选技能名称'}
                      suggestions={skillSuggestions}
                      value={skillName}
                      onChange={event => setSkillName(event.target.value)}
                    />
                  </label>
                  <label>
                    {en ? 'Starting canvas skeleton' : '起始画布骨架'}
                    <span className="nomi-inline-check">
                      <input
                        type="checkbox"
                        aria-label={en ? 'Include starting canvas skeleton' : '包含起始画布骨架'}
                        checked={includeSkeleton}
                        onChange={event => setIncludeSkeleton(event.target.checked)}
                      />
                      <span>{en ? 'Capture current selection or page' : '捕获当前选区或当前页面'}</span>
                    </span>
                  </label>
                </div>
                {libraries.length > 0 && (
                  <div className="nomi-template-libraries" aria-label={en ? 'Bound design libraries' : '绑定设计库'}>
                    <span className="nomi-muted-small">{en ? 'Bound design libraries:' : '绑定设计库：'}</span>
                    {libraries.map(library => (
                      <label key={library.id} className="nomi-inline-check">
                        <input
                          type="checkbox"
                          aria-label={library.name}
                          checked={libraryIds.includes(library.id)}
                          onChange={() => toggleLibrary(library.id)}
                        />
                        <span>{library.name}</span>
                      </label>
                    ))}
                  </div>
                )}
                <div className="design-ai-actions">
                  <button
                    type="button"
                    className="primary nomi-btn-primary"
                    data-testid="save-workflow-template-btn"
                    disabled={saveBlocked || !name.trim() || !promptBlueprint.trim()}
                    title={saveBlocked ? workflowTemplateErrorMessage('BUSY', locale) : undefined}
                    onClick={saveCurrent}
                  >
                    {en ? 'Save as template' : '保存为工作流模板'}
                  </button>
                </div>
              </div>

              {status && <p role="status" className="settings-help">{status}</p>}
              {error && <p role="alert" className="design-agent-failure">{error}</p>}

              <div className="settings-card nomi-card">
                <div className="nomi-card-title">
                  <span>{en ? `Saved templates (${templates.length})` : `已保存模板 (${templates.length})`}</span>
                </div>
                {templates.length === 0 ? (
                  <p className="nomi-empty-note">
                    {en
                      ? 'No workflow templates yet. Save a prompt blueprint, bound Make Kit/library and starting canvas skeleton to reuse it with one click.'
                      : '尚无工作流模板。保存提示词蓝图、绑定的 Make Kit/设计库与起始画布骨架后，即可一键复用。'}
                  </p>
                ) : (
                  <ul className="nomi-template-list" aria-label={en ? 'Saved workflow templates' : '已保存工作流模板'}>
                    {templates.map(template => (
                      <li key={template.id} data-template-id={template.id}>
                        <div className="nomi-template-item-body">
                          <strong>{template.name}</strong>
                          {template.description && <span className="nomi-muted-small">{template.description}</span>}
                          <span className="nomi-muted-small nomi-template-meta">
                            {(en ? 'Prompt: ' : '提示词：') + template.promptBlueprint.slice(0, 90)}
                          </span>
                          <span className="nomi-template-badges">
                            {template.makeKit.skillName && <span className="nomi-sys-badge">Skill · {template.makeKit.skillName}</span>}
                            {template.makeKit.libraries.map(library => (
                              <span key={library.id} className="nomi-sys-badge">Library · {library.name}</span>
                            ))}
                            {template.skeleton && (
                              <span className="nomi-sys-badge">
                                {en ? `Skeleton · ${template.skeleton.roots.length} root` : `骨架 · ${template.skeleton.roots.length} 顶层`}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="nomi-template-item-actions">
                          <button
                            type="button"
                            className="primary nomi-mini-btn"
                            aria-label={en ? `Apply template ${template.name}` : `套用模板 ${template.name}`}
                            data-apply-template={template.id}
                            disabled={applyBlocked}
                            title={applyBlockedCode ? workflowTemplateErrorMessage(applyBlockedCode, locale) : undefined}
                            onClick={() => applyTemplate(template)}
                          >
                            <Play size={10} /> {en ? 'Apply' : '一键套用'}
                          </button>
                          <button
                            type="button"
                            className="nomi-mini-btn"
                            aria-label={en ? `Delete template ${template.name}` : `删除模板 ${template.name}`}
                            data-delete-template={template.id}
                            onClick={() => removeTemplate(template)}
                          >
                            <Trash2 size={10} />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  )
}
