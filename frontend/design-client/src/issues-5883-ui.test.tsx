// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { LocalHome } from './LocalHome'
import { NewFromTemplateDialog } from './NewFromTemplateDialog'
import { SketchTemplateReplacementDialog } from './SketchTemplateReplacementDialog'
import { blank, node, paint } from './model'
import { installLibrary, publishLibrary } from './design-system'
import { markSketchDocumentLibraryEnabled } from './sketch-library-operations'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host.remove()
  document.body.replaceChildren()
  interfacePreference.reset()
})

test('#5883 New from Template dialog chooses finished designs and starter templates', async () => {
  const onChoose = vi.fn(async () => true)
  const onClose = vi.fn()
  await act(async () => {
    root!.render(<NewFromTemplateDialog onClose={onClose} onChoose={onChoose} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="New from Template"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.querySelector('[data-new-template-group="design"]')?.textContent).toContain('Mobile Banking App')
  expect(dialog.querySelector('[data-new-template-group="starter"]')?.textContent).toContain('iOS')
  await act(async () => {
    dialog.querySelector<HTMLButtonElement>('[data-new-from-template="design-mobile-banking"]')!.click()
    await Promise.resolve()
  })
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('design-mobile-banking')
  expect(onClose).toHaveBeenCalledOnce()
})

test('#5883 Home exposes ready-made design templates and bundled platform libraries offline', async () => {
  const onCreateTemplate = vi.fn(async () => true)
  await act(async () => {
    root!.render(<LocalHome
      source={{ kind: 'web-local', list: async () => [], open: async () => true }}
      ready
      currentName="Untitled"
      onResume={() => {}}
      onNew={async () => false}
      onCreateTemplate={onCreateTemplate}
      onOpenFile={async () => false}
      onSettings={() => {}}
    />)
    await Promise.resolve()
  })
  await act(async () => document.querySelector<HTMLButtonElement>('[data-home-section="templates"]')!.click())
  const design = document.querySelector<HTMLButtonElement>('[data-home-template="design-mobile-banking"]')!
  expect(design).not.toBeNull()
  expect(design.dataset.templateCategory).toBe('design')
  expect(design.textContent).toContain('Mobile Banking App')
  expect(design.querySelector('svg text')?.textContent).toBeTruthy()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-home-section="libraries"]')!.click())
  const libraries = document.querySelector<HTMLElement>('.local-home-libraries')!
  expect(libraries.querySelectorAll('[data-builtin-library="true"]')).toHaveLength(3)
  expect(libraries.textContent).toContain('iOS UI Kit')
  expect(libraries.textContent).toContain('macOS UI Kit')
  expect(libraries.textContent).toContain('Material UI Kit')
  expect(libraries.textContent).toContain('Built-in')
})

test('#5883 Replace Graphic Template dialog lists matching templates and replaces the selected graphic', async () => {
  const doc = blank('Replace graphic')
  doc.schemaVersion = 38
  const target = node('frame', 40, 80, 96, 96)
  target.name = 'Selected Graphic'
  target.graphic = true
  target.fills = [paint('#ff0000')]
  const template = node('frame', 0, 0, 64, 64)
  template.name = 'App Icon Template'
  template.graphic = true
  template.sketchTemplate = true
  const glyph = node('rectangle', 8, 8, 24, 24)
  template.children = [glyph.id]
  doc.nodes[target.id] = target
  doc.nodes[template.id] = template
  doc.nodes[glyph.id] = glyph
  doc.pages[0].children = [target.id, template.id]
  editor = new Editor(doc)
  editor.select([target.id])
  const onClose = vi.fn()
  await act(async () => {
    root!.render(<SketchTemplateReplacementDialog editor={editor!} targetId={target.id} onClose={onClose} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Choose Template"]')!
  expect(dialog).not.toBeNull()
  const option = dialog.querySelector<HTMLButtonElement>(`[data-template-source="${template.id}"]`)!
  expect(option.textContent).toContain('App Icon Template')
  await act(async () => option.click())
  expect(onClose).toHaveBeenCalledOnce()
  expect(editor.authoredDocument.nodes[target.id]).toBeUndefined()
  const placed = editor.authoredDocument.nodes[editor.state.selection[0]]
  expect(placed).toMatchObject({ graphic: true, width: 96, height: 96, name: 'App Icon Template' })
  expect(placed.transform.slice(4)).toEqual([40, 80])
})

test('#7669 template replacement hides document-disabled library templates and disables read-only actions', async () => {
  const library = blank('External kit')
  library.schemaVersion = 38
  const remote = node('frame', 0, 0, 64, 64)
  remote.name = 'External template'
  remote.sketchTemplate = true
  library.nodes[remote.id] = remote
  library.pages[0].children = [remote.id]
  const pkg = await publishLibrary(library, 1, true)

  const doc = blank('Template replacement')
  doc.schemaVersion = 38
  const target = node('frame', 0, 0, 96, 96)
  const local = node('frame', 120, 0, 64, 64)
  local.sketchTemplate = true
  doc.nodes = { [target.id]: target, [local.id]: local }
  doc.pages[0].children = [target.id, local.id]
  installLibrary(doc, pkg)
  const remoteId = doc.designSystem!.libraries[pkg.id].nodeMap[remote.id]
  expect(remoteId).toBeTruthy()
  markSketchDocumentLibraryEnabled(doc, pkg.id, false)

  editor = new Editor(doc)
  editor.select([target.id])
  editor.setMutationRestriction('Read only')
  const onClose = vi.fn()
  await act(async () => root!.render(<SketchTemplateReplacementDialog editor={editor!} targetId={target.id} onClose={onClose} />))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Choose Template"]')!
  expect(dialog.querySelector(`[data-template-source="${remoteId}"]`)).toBeNull()
  expect(dialog.querySelector<HTMLButtonElement>(`[data-template-source="${local.id}"]`)!.disabled).toBe(true)
  expect(dialog.querySelector<HTMLButtonElement>('[data-replace-preset-list] button')!.disabled).toBe(true)
  expect(onClose).not.toHaveBeenCalled()
})

test('#7720 pending Sketch template choice owns dismissal and cannot run twice',async()=>{
  interfacePreference.set({uiMode:'sketch',locale:'en'})
  let finish!:(value:boolean)=>void
  const onChoose=vi.fn(()=>new Promise<boolean>(resolve=>{finish=resolve}))
  const onClose=vi.fn()
  await act(async()=>root!.render(<NewFromTemplateDialog onClose={onClose} onChoose={onChoose}/>))
  expect(document.querySelector('[data-new-template-group=library]')).toBeNull()
  const dialog=document.querySelector<HTMLElement>('.new-from-template-panel')!
  const card=dialog.querySelector<HTMLButtonElement>('[data-new-from-template]')!
  await act(async()=>{card.click();card.click()})
  expect(onChoose).toHaveBeenCalledOnce()
  await act(async()=>{
    dialog.querySelector<HTMLButtonElement>('.dialog-close-btn')!.click()
    dialog.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
    dialog.parentElement!.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}))
  })
  expect(onClose).not.toHaveBeenCalled()
  await act(async()=>finish(true))
  expect(onClose).toHaveBeenCalledOnce()
})
