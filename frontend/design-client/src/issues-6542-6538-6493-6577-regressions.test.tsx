// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { connectNativePreparation, sanitizePreparationTransportError } from './kernel/native-preparation'
import { canvasStatusLabel, presentKernelStatus } from './canvas-status-label'
import { PrototypePlayer } from './PrototypePlayer'
import { resolveDeviceFrame } from './prototype-device'
import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { isPrototypeShortcutBlockedTarget } from './prototype-player-helpers'
import { AnimationPanel } from './AnimationPanel'
import { createClip, easeInOut, recordKeyframe } from './animation'
import { exportAnimationSvgSmil } from './animation-export'
import App from './App'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument; width: number; height: number }) =>
    React.createElement('div', {
      'data-testid': 'mock-kernel-surface',
      'data-width': String(props.width),
      'data-height': String(props.height),
    }),
}))

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) =>
    React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

let root: Root | undefined
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  resetFigmaDevMode()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', sketchAppearance: 'light', sketchFrameOrder: 'ltr' })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: function (this: HTMLElement, options?: ScrollToOptions) {
      this.scrollLeft = options?.left ?? 0
      this.scrollTop = options?.top ?? 0
    },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  resetFigmaDevMode()
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('#6542 native preparation error sanitization, serialize failure, and status localization', () => {
  test('sanitizePreparationTransportError strips leading Error: and Electron remote-method wrappers', () => {
    const bare = "Error invoking remote method 'native-preparation:open': Error: Native preparation session limit exceeded"
    const wrapped = `Error: ${bare}`
    expect(sanitizePreparationTransportError(bare).message).toBe('Native preparation session limit exceeded')
    expect(sanitizePreparationTransportError(wrapped).message).toBe('Native preparation session limit exceeded')
    expect(sanitizePreparationTransportError(new Error(wrapped)).message).toBe('Native preparation session limit exceeded')
    expect(sanitizePreparationTransportError('Error: Native preparation closed').message).toBe('Native preparation closed')
  })

  test('connectNativePreparation.serialize sanitizes open() IPC rejection and notifies onFailure', async () => {
    const pair = new MessageChannel()
    const failure = vi.fn()
    const bridge = {
      open: vi.fn(async () => {
        throw Error("Error invoking remote method 'native-preparation:open': Error: Native preparation session limit exceeded")
      }),
      close: vi.fn(async () => {}),
      request: vi.fn(async () => ({ id: 1 })),
    }
    const connection = connectNativePreparation(bridge, pair.port1, failure)
    try {
      await expect(connection.serialize({ hello: 'world' })).rejects.toThrow('Native preparation session limit exceeded')
      expect(failure).toHaveBeenCalled()
      expect(failure.mock.calls[0][0].message).toBe('Native preparation session limit exceeded')
      expect(failure.mock.calls[0][0].message).not.toContain('Error invoking remote method')
    } finally {
      connection.close()
      pair.port1.close()
      pair.port2.close()
    }
  })

  test('canvasStatusLabel and presentKernelStatus localize native session limit errors', () => {
    expect(canvasStatusLabel('Native preparation session limit exceeded')).toBe('原生渲染会话已达上限，请关闭多余预览或重试')
    expect(presentKernelStatus('Native preparation session limit exceeded', 'zh-CN')).toBe('原生渲染会话已达上限，请关闭多余预览或重试')
    expect(presentKernelStatus('Native preparation session limit exceeded', 'en')).toBe('Native preparation session limit exceeded.')
  })
})

describe('#6538 inline drag off-focus Escape & Present bound Escape (preserving #6188)', () => {
  test('Escape during inline drag cancels the drag even when focus sits on an outside control', async () => {
    const doc = blank('Inline Drag Off Focus')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 360, 500)
    home.name = 'Home'
    doc.nodes[home.id] = home
    doc.pages[0].children = [home.id]
    doc.prototype = { startNode: home.id, interactions: {} }

    const outsideButton = document.createElement('button')
    outsideButton.type = 'button'
    outsideButton.textContent = 'Canvas Tool'
    document.body.append(outsideButton)
    outsideButton.focus()

    let closed = 0
    try {
      await act(async () => {
        root?.render(
          <PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={home.id} inline onClose={() => { closed += 1 }} />,
        )
      })
      const inlineHost = host.querySelector<HTMLElement>('.prototype-inline')
      const header = host.querySelector<HTMLElement>('.prototype-inline-header')
      expect(inlineHost).not.toBeNull()
      expect(header).not.toBeNull()
      const startLeft = inlineHost?.style.left
      const startTop = inlineHost?.style.top

      await act(async () => {
        header?.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 200, clientY: 120, bubbles: true, cancelable: true }))
      })
      await act(async () => {
        header?.dispatchEvent(new MouseEvent('pointermove', { button: 0, clientX: 120, clientY: 190, bubbles: true }))
      })
      expect(inlineHost?.style.left).not.toBe(startLeft)

      // Focus remained outside the inline preview; Escape must still cancel the drag and NOT close preview.
      outsideButton.focus()
      await act(async () => {
        outsideButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(closed).toBe(0)
      expect(inlineHost?.style.left).toBe(startLeft)
      expect(inlineHost?.style.top).toBe(startTop)
    } finally {
      outsideButton.remove()
    }
  })

  test('Present mode fires authored Escape key binding on overlay even when focus is on document.body', async () => {
    const doc = blank('Present Bound Esc')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 390, 600)
    home.name = 'Home'
    const openBtn = node('rectangle', 20, 20, 120, 40)
    openBtn.name = 'OpenModal'
    home.children = [openBtn.id]
    const modal = node('frame', 440, 0, 280, 220)
    modal.name = 'Modal'
    doc.nodes = { [home.id]: home, [openBtn.id]: openBtn, [modal.id]: modal }
    doc.pages[0].children = [home.id, modal.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [openBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: modal.id }] }],
        [modal.id]: [{ trigger: 'key', key: 'Escape', actions: [{ kind: 'close-overlay' }] }],
      },
    }

    let closed = 0
    await act(async () => {
      root?.render(
        <PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={home.id} presentation onClose={() => { closed += 1 }} />,
      )
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${openBtn.id}"]`)?.click()
    })
    expect(host.querySelector(`[data-prototype-overlay="${modal.id}"]`)).not.toBeNull()

    // Simulate Hide UI / body focus and press bound Escape.
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector(`[data-prototype-overlay="${modal.id}"]`)).toBeNull()
    expect(closed).toBe(0)
  })
})

describe('#6493 overlay scroll-to, auto-fit orientation, logic builder variable mode, and shortcut guards', () => {
  test('scroll-to inside a scrollable overlay scrolls the overlay without scrolling the same-page background screen', async () => {
    const doc = blank('Overlay Scroll-To')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 360, 400)
    home.name = 'Home'
    home.prototypeOverflow = 'vertical'
    const openBtn = node('rectangle', 20, 20, 100, 40)
    openBtn.name = 'OpenOverlay'
    const deepMain = node('rectangle', 20, 900, 100, 40)
    deepMain.name = 'DeepMain'
    home.children = [openBtn.id, deepMain.id]

    const modal = node('frame', 500, 0, 300, 260)
    modal.name = 'Modal'
    modal.prototypeOverflow = 'vertical'
    modal.fills = [paint('#ffffff')]
    const scrollBtn = node('rectangle', 20, 20, 120, 40)
    scrollBtn.name = 'JumpToBottom'
    const targetItem = node('rectangle', 20, 420, 120, 40)
    targetItem.name = 'BottomSection'
    modal.children = [scrollBtn.id, targetItem.id]

    doc.nodes = {
      [home.id]: home,
      [openBtn.id]: openBtn,
      [deepMain.id]: deepMain,
      [modal.id]: modal,
      [scrollBtn.id]: scrollBtn,
      [targetItem.id]: targetItem,
    }
    doc.pages[0].children = [home.id, modal.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [openBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: modal.id, durationMs: 0 }] }],
        [scrollBtn.id]: [{ trigger: 'click', actions: [{ kind: 'scroll-to', target: targetItem.id, durationMs: 0 }] }],
        [targetItem.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      },
    }

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={home.id} onClose={() => {}} />)
    })

    const mainScroll = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    expect(mainScroll).not.toBeNull()
    expect(mainScroll?.scrollTop).toBe(0)

    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${openBtn.id}"]`)?.click()
    })

    const overlay = host.querySelector<HTMLElement>(`[data-prototype-overlay="${modal.id}"]`)
    expect(overlay).not.toBeNull()
    const beforeTargetBtn = overlay?.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${targetItem.id}"]`)
    const beforeTop = parseFloat(beforeTargetBtn?.style.top ?? '0')
    expect(beforeTop).toBeGreaterThan(260)

    await act(async () => {
      overlay?.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${scrollBtn.id}"]`)?.click()
    })

    // Overlay scrolled to bring targetItem into view, while the background main screen stayed at top=0.
    const afterTargetBtn = overlay?.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${targetItem.id}"]`)
    const afterTop = parseFloat(afterTargetBtn?.style.top ?? '0')
    expect(afterTop).toBeLessThan(beforeTop)
    expect(mainScroll?.scrollTop).toBe(0)
  })

  test('resolveDeviceFrame("auto", ..., orientation) honors explicit orientation and rotates Auto-fit shell in PrototypePlayer', async () => {
    expect(resolveDeviceFrame('auto', 393, 852)).toMatchObject({ id: 'iphone-16', width: 393, height: 852 })
    expect(resolveDeviceFrame('auto', 393, 852, 'landscape')).toMatchObject({ id: 'iphone-16', width: 852, height: 393 })
    expect(resolveDeviceFrame('auto', 852, 393, 'portrait')).toMatchObject({ id: 'iphone-16', width: 393, height: 852 })

    const doc = blank('Auto Device Orientation')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 393, 852)
    home.name = 'MobileScreen'
    home.fills = [paint('#ffffff')]
    doc.nodes[home.id] = home
    doc.pages[0].children = [home.id]
    doc.prototype = { startNode: home.id, interactions: {} }

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={home.id} onClose={() => {}} />)
    })

    const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')
    expect(options).not.toBeNull()
    if (options) options.open = true

    // Switch device preset to Auto-fit.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select"]')?.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select-menu"] [data-value="auto"]')?.click()
    })

    const shellBefore = host.querySelector<HTMLElement>('[data-testid="prototype-device-shell"]')
    const scrollEl = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    expect(shellBefore?.dataset.deviceFrame).toBe('iphone-16')
    expect(shellBefore?.dataset.deviceOrientation).toBe('portrait')
    expect(parseFloat(scrollEl?.style.width ?? '0')).toBeLessThan(parseFloat(scrollEl?.style.height ?? '0'))

    // Toggle to landscape: BOTH device shell dimensions AND notch must rotate to landscape.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-orientation"]')?.click()
    })
    expect(shellBefore?.dataset.deviceOrientation).toBe('landscape')
    const widthAfter = parseFloat(scrollEl?.style.width ?? '0')
    const heightAfter = parseFloat(scrollEl?.style.height ?? '0')
    expect(widthAfter / heightAfter).toBeCloseTo(852 / 393, 2)
    const island = host.querySelector<HTMLElement>('.prototype-device-island')
    expect(island?.style.transform).toContain('rotate(90deg)')
  })

  test('PrototypeLogicBuilder clears incompatible targetVariableModeId when switching to a cross-collection variable', async () => {
    const doc = blank('Cross Collection Mode')
    const frame = node('frame', 0, 0, 320, 400)
    const btn = node('rectangle', 20, 20, 100, 40)
    frame.children = [btn.id]
    doc.nodes = { [frame.id]: frame, [btn.id]: btn }
    doc.pages[0].children = [frame.id]

    const sys = emptySystem()
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.collections.density = { name: 'Density', modes: ['Compact', 'Comfortable'], defaultMode: 'Compact' }
    sys.variables.vTheme = { name: 'ThemeLabel', collection: 'theme', kind: 'string', values: { Light: 'day', Dark: 'night' } }
    sys.variables.vDensity = { name: 'Gap', collection: 'density', kind: 'number', values: { Compact: 4, Comfortable: 12 } }
    doc.designSystem = sys

    const event = {
      trigger: 'click' as const,
      actions: [{
        kind: 'set-variable' as const,
        target: 'vTheme',
        targetVariableModeId: 'Dark',
        expression: { kind: 'literal' as const, value: 'night' },
      }],
    }
    doc.prototype = { startNode: frame.id, interactions: { [btn.id]: [event] } }

    const applied: unknown[] = []
    await act(async () => {
      root?.render(
        <PrototypeLogicBuilder doc={doc} event={event} pageId={doc.pages[0].id} ownerId={btn.id} onChange={a => applied.push(a)} />,
      )
    })

    const varTrigger = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="赋值变量"]')
    expect(varTrigger).not.toBeNull()
    await act(async () => {
      varTrigger?.click()
    })
    const densityOption = document.querySelector<HTMLButtonElement>('[role="option"][data-value="vDensity"]')
    expect(densityOption).not.toBeNull()
    await act(async () => {
      densityOption?.click()
    })

    const applyBtn = [...host.querySelectorAll('button')].find(b => b.textContent === '应用逻辑')
    expect(applyBtn).toBeTruthy()
    await act(async () => {
      applyBtn?.click()
    })

    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(applied).toHaveLength(1)
    const nextActions = applied[0] as Array<{ target?: string; targetVariableModeId?: string }>
    expect(nextActions[0].target).toBe('vDensity')
    expect(nextActions[0].targetVariableModeId).toBeUndefined()
  })

  test('PrototypePlayer blocks global shortcuts on AppSelect/checkboxes and keeps sketch window keydown active', async () => {
    const combo = document.createElement('button')
    combo.setAttribute('role', 'combobox')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const plain = document.createElement('div')
    expect(isPrototypeShortcutBlockedTarget(combo)).toBe(true)
    expect(isPrototypeShortcutBlockedTarget(checkbox)).toBe(true)
    expect(isPrototypeShortcutBlockedTarget(plain)).toBe(false)

    const doc = blank('Shortcut Isolation')
    doc.schemaVersion = 39
    const first = node('frame', 0, 0, 320, 480)
    first.name = 'Screen 1'
    const second = node('frame', 400, 0, 320, 480)
    second.name = 'Screen 2'
    doc.nodes = { [first.id]: first, [second.id]: second }
    doc.pages[0].children = [first.id, second.id]
    doc.prototype = {
      startNode: first.id,
      interactions: {
        [first.id]: [{ trigger: 'key', key: 'Space', actions: [{ kind: 'navigate', target: second.id }] }],
      },
    }

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={first.id} inline onClose={() => {}} />)
    })

    const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')
    if (options) options.open = true
    const deviceSelect = host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select"]')
    const responsiveCheck = host.querySelector<HTMLInputElement>('[data-testid="prototype-responsive-toggle"]')
    const player = host.querySelector<HTMLElement>('.prototype-player')
    expect(deviceSelect).not.toBeNull()
    expect(responsiveCheck).not.toBeNull()
    const initialScale = player?.dataset.scaleMode

    for (const target of [deviceSelect, responsiveCheck]) {
      for (const init of [
        { key: 'z', code: 'KeyZ' },
        { key: 'r', code: 'KeyR' },
        { key: 'ArrowRight', code: 'ArrowRight' },
        { key: ' ', code: 'Space' },
      ]) {
        await act(async () => {
          target?.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }))
        })
      }
    }
    expect(player?.dataset.scaleMode).toBe(initialScale)
    expect(host.querySelector('.prototype-inline-header strong')?.textContent).toBe('Screen 1')

    // Re-render switching `sketch` from false to true (inline=false, native=false, presentMode=false):
    // window keydown listener must bind because `sketch` is in the effect dependency list.
    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={first.id} sketch onClose={() => {}} />)
    })
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector<HTMLElement>('.prototype-player')?.dataset.scaleMode).toBe('actual')
  })
})

describe('#6577 Dev Mode animation gate, draft numeric inputs, and SVG SMIL export fidelity', () => {
  test('Dev Mode disables animation menu entries and closes any open AnimationPanel', async () => {
    await act(async () => {
      root?.render(<App />)
    })

    // Enter Figma Dev Mode and verify More Actions "动画" button is disabled and cannot mount AnimationPanel.
    await act(async () => {
      setFigmaDevMode(true)
    })
    const actionsDetails = host.querySelector<HTMLDetailsElement>('.workspace-actions')
    expect(actionsDetails).not.toBeNull()
    if (actionsDetails) actionsDetails.open = true
    const animButton = [...host.querySelectorAll<HTMLButtonElement>('.workspace-actions-menu button')].find(
      btn => btn.textContent?.includes('动画') || btn.textContent?.includes('Animation'),
    )
    expect(animButton).toBeTruthy()
    expect(animButton?.disabled).toBe(true)

    await act(async () => {
      animButton?.click()
    })
    expect(host.querySelector('.animation-panel')).toBeNull()
    expect(host.querySelector('[data-dev-mode="on"]')).not.toBeNull()
  })

  test('Motion blur and EasingControls commit once per Enter/blur, allow negative overshoot, and clamp out-of-range values cleanly', async () => {
    const doc = blank('Animation Inputs')
    doc.schemaVersion = 39
    const rect = node('rectangle', 10, 10, 80, 60)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    rect.transform = [1, 0, 0, 1, 150, 10]
    recordKeyframe(doc, clip, [rect.id], 1000, easeInOut, false)
    clip.tracks[0].keyframes[0].easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
    doc.animations = [clip]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    await act(async () => {
      root?.render(<AnimationPanel editor={editor} onClose={() => {}} />)
    })

    // 1. Motion blur shutter angle: multi-keystroke typing commits ONCE on Enter so 1 undo restores 180.
    const blurToggle = host.querySelector<HTMLInputElement>('input[aria-label="启用运动模糊"]')
    expect(blurToggle).not.toBeNull()
    await act(async () => {
      blurToggle?.click()
    })
    const shutter = host.querySelector<HTMLInputElement>('input[aria-label="快门角度"]')
    expect(shutter).not.toBeNull()
    expect(shutter?.type).toBe('text')
    expect(shutter?.value).toBe('180')

    await act(async () => {
      shutter?.focus()
      if (shutter) {
        setInputValue(shutter, '9')
        setInputValue(shutter, '90')
      }
    })
    // Before Enter/blur, document is still untouched (no per-keystroke undo flood).
    expect(editor.state.doc.animations?.[0].motionBlur?.shutterAngle).toBe(180)
    await act(async () => {
      shutter?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.animations?.[0].motionBlur?.shutterAngle).toBe(90)
    await act(async () => {
      editor.undo()
    })
    expect(editor.state.doc.animations?.[0].motionBlur?.shutterAngle).toBe(180)

    // Out-of-range shutter angle clamps to 360 and syncs UI.
    await act(async () => {
      shutter?.focus()
      if (shutter) setInputValue(shutter, '999')
      shutter?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.animations?.[0].motionBlur?.shutterAngle).toBe(360)
    expect(shutter?.value).toBe('360')

    // Motion blur samples clamps and commits once.
    const samples = host.querySelector<HTMLInputElement>('input[aria-label="运动模糊采样数"]')
    expect(samples?.type).toBe('text')
    await act(async () => {
      samples?.focus()
      if (samples) setInputValue(samples, '6')
      samples?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.animations?.[0].motionBlur?.samples).toBe(6)

    // 2. Cubic bezier y1: supports clearing to empty draft and entering negative overshoot (-0.5).
    const y1 = host.querySelector<HTMLInputElement>('input[aria-label="控制点 Y1"]')
    const x1 = host.querySelector<HTMLInputElement>('input[aria-label="控制点 X1"]')
    expect(y1).not.toBeNull()
    expect(x1).not.toBeNull()
    expect(y1?.type).toBe('text')
    expect(x1?.type).toBe('text')

    await act(async () => {
      y1?.focus()
      if (y1) setInputValue(y1, '')
    })
    expect(y1?.value).toBe('')
    await act(async () => {
      if (y1) setInputValue(y1, '-')
    })
    expect(y1?.value).toBe('-')
    await act(async () => {
      if (y1) setInputValue(y1, '-0.5')
      y1?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const activeKf = () => editor.state.doc.animations?.[0].tracks[0].keyframes.find(k => k.timeMs === 1000)
    expect(activeKf()?.easing).toMatchObject({ kind: 'cubic', y1: -0.5 })
    expect(y1?.value).toBe('-0.5')

    // 3. Cubic bezier x1 out-of-range "2" clamps to 1 without Invalid animation easing error and keeps UI synced.
    await act(async () => {
      x1?.focus()
      if (x1) setInputValue(x1, '2')
      x1?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(activeKf()?.easing).toMatchObject({ kind: 'cubic', x1: 1 })
    expect(x1?.value).toBe('1')
    expect(editor.state.message ?? '').not.toContain('Invalid animation easing')

    // Invalid non-numeric draft reverts to committed model value on blur.
    await act(async () => {
      x1?.focus()
      if (x1) setInputValue(x1, 'abc')
      x1?.blur()
    })
    expect(x1?.value).toBe('1')
  })

  test('exportAnimationSvgSmil exports parametric star/polygon/line, preserves pre-delay transforms, and uses world coordinates for nested children', () => {
    const doc = blank('SMIL Fidelity 6577')
    const star: DesignNode = node('star', 360, 120, 90, 90)
    star.name = 'StarShape'
    star.points = 5
    star.fills = [paint('#3b82f6')]

    const poly: DesignNode = node('polygon', 100, 50, 80, 80)
    poly.name = 'HexShape'
    poly.points = 6
    poly.fills = [paint('#10b981')]

    const line: DesignNode = node('line', 50, 200, 120, 30)
    line.name = 'AccentLine'
    line.fills = []
    line.strokes = [stroke('#ef4444', 3)]

    const hostFrame = node('frame', 340, 260, 200, 160)
    hostFrame.name = 'HostFrame'
    const nestedChild = node('rectangle', 30, 25, 60, 40)
    nestedChild.name = 'NestedAnimChild'
    nestedChild.fills = [paint('#3b82f6')]
    hostFrame.children = [nestedChild.id]

    doc.nodes = {
      [star.id]: star,
      [poly.id]: poly,
      [line.id]: line,
      [hostFrame.id]: hostFrame,
      [nestedChild.id]: nestedChild,
    }
    doc.pages[0].children = [star.id, poly.id, line.id, hostFrame.id]

    const clip = createClip(doc, doc.pages[0].id, [star.id, poly.id, line.id, nestedChild.id], false)
    clip.delayMs = 500
    const result = exportAnimationSvgSmil(doc, clip)
    const { svg } = result

    // 1. Parametric star, polygon, and line preserve true geometry (not flattened to <rect>).
    const starGroup = svg.match(/<g id="starshape"[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(starGroup).toContain('<polygon points="')
    expect(starGroup).not.toContain('<rect ')
    const starPoints = (starGroup.match(/<polygon points="([^"]+)"/)?.[1] ?? '').trim().split(/\s+/)
    expect(starPoints).toHaveLength(10)

    const polyGroup = svg.match(/<g id="hexshape"[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(polyGroup).toContain('<polygon points="')
    expect(polyGroup).not.toContain('<rect ')
    const polyPoints = (polyGroup.match(/<polygon points="([^"]+)"/)?.[1] ?? '').trim().split(/\s+/)
    expect(polyPoints).toHaveLength(6)

    const lineGroup = svg.match(/<g id="accentline"[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(lineGroup).toContain('<line x1="0" y1="0" x2="120" y2="30" />')
    expect(lineGroup).not.toContain('<rect ')

    // 2. Delay > 0 includes initial base transform on <g> and uses additive="replace" on translate to prevent jump or doubling.
    expect(starGroup).toContain('transform="translate(360 120)"')
    expect(starGroup).toContain('type="translate" additive="replace"')
    expect(starGroup).toContain('begin="0.5s"')

    // 3. Nested child uses world coordinates (340+30=370, 260+25=285) for both base transform, values, and viewBox.
    const nestedGroup = svg.match(/<g id="nestedanimchild"[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(nestedGroup).toContain('transform="translate(370 285)"')
    expect(nestedGroup).toContain('values="370 285;370 285"')
    expect(nestedGroup).not.toContain('values="30 25;30 25"')
    const viewBox = (svg.match(/viewBox="([^"]+)"/)?.[1] ?? '').split(' ').map(Number)
    expect(viewBox[2]).toBeGreaterThanOrEqual(450)
    expect(viewBox[3]).toBeGreaterThanOrEqual(325)

    // 4. Single-keyframe static track keeps base transform; delayed motionPath anchors start without doubling.
    const starTrack = clip.tracks.find(t => t.nodeId === star.id)
    const nestedTrack = clip.tracks.find(t => t.nodeId === nestedChild.id)
    expect(starTrack).toBeDefined()
    expect(nestedTrack).toBeDefined()
    if (starTrack) {
      starTrack.keyframes = [starTrack.keyframes[0]]
      delete starTrack.authoredKeyframes
    }
    if (nestedTrack) {
      nestedTrack.motionPath = {
        points: [{ x: 30, y: 25 }, { x: 130, y: 75 }],
        orientToPath: false,
      }
    }
    const delayed = exportAnimationSvgSmil(doc, clip).svg
    const staticStar = delayed.match(/<g id="starshape"[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(staticStar).toContain('transform="translate(360 120)"')
    expect(staticStar).not.toContain('<animateTransform')
    const pathNested = delayed.match(/<g id="nestedanimchild"[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(pathNested).toContain('transform="translate(370 285)"')
    expect(pathNested).toContain('path="M 0 0 C 0 0, 100 50, 100 50"')
  })
})
