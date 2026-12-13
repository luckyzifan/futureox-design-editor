// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, stroke, uid, validateDocument, type DesignDocument } from './model'
import { pose, pruneAnimations, type AnimationClip } from './animation'
import { recordPathTrim, setTextAnimation, supportsPathTrim } from './motion-tracks'
import { motionClipExportPlan } from './motion-preview'
import { hasSupportedAudioHeader } from './motion-audio'
import { MotionAudioControls } from './MotionAudioControls'
import { MotionPathControls } from './MotionPathControls'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
})

function makeMotionDoc(): { doc: DesignDocument; vecId: string; textId: string; clip: AnimationClip } {
  const doc = blank('Motion 2680')
  doc.schemaVersion = 40
  const vec = node('vector', 20, 20, 100, 60)
  vec.vectorGeometry = {
    fillRule: 'nonzero',
    fill: [{ move: [0, 0] }, { line: [100, 0] }, { line: [100, 60] }, 'close'],
  }
  vec.strokes = [{ ...stroke('#112233', 4), align: 'center', visible: true }]
  const text = node('text', 20, 100, 200, 40)
  text.text = 'Hello Motion'
  doc.nodes[vec.id] = vec
  doc.nodes[text.id] = text
  doc.pages[0].children = [vec.id, text.id]
  const clip: AnimationClip = {
    id: uid(),
    name: 'Clip 1',
    pageId: doc.pages[0].id,
    durationMs: 1000,
    delayMs: 0,
    repeat: 'once',
    tracks: [],
  }
  doc.animations = [clip]
  return { doc, vecId: vec.id, textId: text.id, clip }
}

function attachAudio(clip: AnimationClip, name = 'bgm.wav') {
  const assetId = uid()
  clip.motion ??= {}
  clip.motion.audioAssets ??= {}
  clip.motion.audioAssets[assetId] = {
    format: 'wav',
    durationMs: 1000,
    data: 'UklGRi4AAABXQVZF',
  }
  clip.motion.audio ??= []
  clip.motion.audio.push({
    id: uid(),
    assetId,
    name,
    startMs: 0,
    offsetMs: 0,
    durationMs: 1000,
    volume: 1,
    muted: false,
  })
}

describe('#2680 motion path trim, text motion, and audio regressions', () => {
  test('validates clip.motion, rejects invalid text effects, and allows keyframed stroke width 0 -> 4', () => {
    const { doc, vecId, textId, clip } = makeMotionDoc()
    setTextAnimation(doc, clip, textId, [
      { property: 'opacity', unit: 'character', amount: 0, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
    ])
    expect(() => validateDocument(doc)).not.toThrow()

    // Invalid opacity out of [0, 1] fails closed in setTextAnimation.
    expect(() => setTextAnimation(doc, clip, textId, [
      { property: 'opacity', unit: 'character', amount: 2, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
    ])).toThrow()

    // Static stroke width 0 without animated track is unsupported; with keyframed 0 -> 4 track it is supported!
    doc.nodes[vecId].strokes[0].width = 0
    expect(supportsPathTrim(doc.nodes[vecId])).toBe(false)
    const pose0 = pose(doc.nodes[vecId])
    const pose1 = structuredClone(pose0)
    pose1.strokes[0].width = 4
    clip.tracks.push({
      nodeId: vecId,
      keyframes: [
        { timeMs: 0, value: pose0, easing: { kind: 'linear' } },
        { timeMs: 1000, value: pose1, easing: { kind: 'linear' } },
      ],
      rotationTurns: 0,
    })
    expect(supportsPathTrim(doc.nodes[vecId], clip.tracks[0])).toBe(true)
    recordPathTrim(doc, clip, vecId, 'end', 0, 0, { kind: 'linear' })
    recordPathTrim(doc, clip, vecId, 'end', 1, 1000, { kind: 'linear' })
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('pruneAnimations keeps motion-only clips and cleans invalid path trims when stroke becomes inside', () => {
    const { doc, vecId, textId, clip } = makeMotionDoc()
    setTextAnimation(doc, clip, textId, [
      { property: 'opacity', unit: 'word', amount: 0, durationMs: 400, staggerMs: 50, reverse: false, exit: false, easing: { kind: 'linear' } },
    ])
    recordPathTrim(doc, clip, vecId, 'end', 0.5, 0, { kind: 'linear' })
    expect(clip.tracks).toHaveLength(0)

    pruneAnimations(doc)
    expect(doc.animations).toHaveLength(1)
    expect(doc.animations![0].motion?.textAnimations).toHaveLength(1)
    expect(doc.animations![0].motion?.pathTrims).toHaveLength(1)

    // Changing stroke alignment to 'inside' through Editor invalidates and prunes pathTrim cleanly.
    const ed = new Editor(doc)
    editor = ed
    ed.change('改为内描边', d => { d.nodes[vecId].strokes[0].align = 'inside' })
    expect(ed.state.doc.animations).toHaveLength(1)
    expect(ed.state.doc.animations![0].motion?.pathTrims).toBeUndefined()
    expect(ed.state.doc.animations![0].motion?.textAnimations).toHaveLength(1)
  })

  test('copy/paste and page duplication preserve & remap clip.motion and bump schemaVersion >= 40', () => {
    const { doc, vecId, textId, clip } = makeMotionDoc()
    recordPathTrim(doc, clip, vecId, 'end', 1, 0, { kind: 'linear' })
    setTextAnimation(doc, clip, textId, [
      { property: 'opacity', unit: 'character', amount: 0, durationMs: 300, staggerMs: 30, reverse: false, exit: false, easing: { kind: 'linear' } },
    ])
    attachAudio(clip)

    const ed = new Editor(doc)
    editor = ed
    ed.select([vecId, textId])
    const serialized = ed.exportClipboard()
    expect(serialized).not.toBeNull()

    // 1. Pasting into a fresh v1 document bumps schemaVersion >= 40 and remaps motion targets!
    const targetDoc = blank('Target v1')
    targetDoc.schemaVersion = 1
    const targetEd = new Editor(targetDoc)
    try {
      targetEd.importClipboard(serialized!)
      targetEd.paste()
      expect(targetEd.state.doc.schemaVersion).toBeGreaterThanOrEqual(40)
      expect(targetEd.state.doc.animations).toHaveLength(1)
      const pastedIds = targetEd.state.selection
      expect(pastedIds).toHaveLength(2)
      const pastedMotion = targetEd.state.doc.animations![0].motion!
      expect(pastedMotion.pathTrims?.[0].nodeId).toBe(pastedIds[0])
      expect(pastedMotion.textAnimations?.[0].nodeId).toBe(pastedIds[1])
      expect(pastedMotion.audio).toHaveLength(1)
      expect(() => validateDocument(targetEd.state.doc)).not.toThrow()
    } finally {
      targetEd.dispose()
    }

    // 2. Page duplication preserves & remaps motion tracks + audio onto the duplicated page!
    ed.duplicatePage(doc.pages[0].id)
    expect(ed.state.doc.pages).toHaveLength(2)
    const page2Id = ed.state.doc.pages[1].id
    const page2Clips = (ed.state.doc.animations ?? []).filter(c => c.pageId === page2Id)
    expect(page2Clips).toHaveLength(1)
    expect(page2Clips[0].motion?.pathTrims).toHaveLength(1)
    expect(page2Clips[0].motion?.pathTrims?.[0].nodeId).not.toBe(vecId)
    expect(page2Clips[0].motion?.textAnimations).toHaveLength(1)
    expect(page2Clips[0].motion?.textAnimations?.[0].nodeId).not.toBe(textId)
    expect(page2Clips[0].motion?.audio).toHaveLength(1)
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })

  test('motionClipExportPlan eliminates A/V drift, honors clip.repeat, and audio accepts ID3-tagged ADTS .aac', () => {
    const { clip } = makeMotionDoc()
    clip.durationMs = 1000
    clip.repeat = 'once'
    const oncePlan = motionClipExportPlan(clip, 12)
    expect(oncePlan.fps).toBe(12)
    expect(oncePlan.durationMs).toBeCloseTo((oncePlan.times.length * 1000) / oncePlan.fps, 6)
    expect(oncePlan.times.length).toBe(12)
    expect(oncePlan.durationMs).toBe(1000)

    clip.repeat = 'alternate'
    const altPlan = motionClipExportPlan(clip, 12)
    expect(altPlan.durationMs).toBe(2000)
    expect(altPlan.times.length).toBe(24)

    // ID3v2-tagged ADTS .aac accepted; non-ADTS after ID3 rejected.
    const validId3Aac = new Uint8Array([
      0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04,
      0x00, 0x00, 0x00, 0x00,
      0xff, 0xf1, 0x50, 0x80,
    ])
    const invalidId3 = new Uint8Array([
      0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x12, 0x34,
    ])
    expect(hasSupportedAudioHeader('aac', validId3Aac)).toBe(true)
    expect(hasSupportedAudioHeader('aac', invalidId3)).toBe(false)
  })

  test('MotionAudioControls coalesces volume slider drags into one undo step and MotionPathControls syncs playhead', () => {
    const { doc, vecId, clip } = makeMotionDoc()
    recordPathTrim(doc, clip, vecId, 'end', 0.2, 0, { kind: 'linear' })
    recordPathTrim(doc, clip, vecId, 'end', 1, 1000, { kind: 'linear' })
    attachAudio(clip, 'fx.wav')
    const ed = new Editor(doc)
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    act(() => {
      root!.render(
        <>
          <MotionAudioControls editor={ed} clip={ed.state.doc.animations![0]} time={500} />
          <MotionPathControls editor={ed} clip={ed.state.doc.animations![0]} nodeId={vecId} time={500} easing={{ kind: 'linear' }} />
        </>,
      )
    })

    // Playhead at t=500ms should display interpolated end ≈ 60% (0.2 -> 1.0 midpoint = 0.6 -> 60%).
    const endInput = host.querySelector<HTMLInputElement>('input[name="motion-trim-end"]')!
    expect(Number(endInput.value)).toBeCloseTo(60, 0)

    // Re-render at t=1000ms -> syncs to 100%.
    act(() => {
      root!.render(
        <>
          <MotionAudioControls editor={ed} clip={ed.state.doc.animations![0]} time={1000} />
          <MotionPathControls editor={ed} clip={ed.state.doc.animations![0]} nodeId={vecId} time={1000} easing={{ kind: 'linear' }} />
        </>,
      )
    })
    expect(Number(endInput.value)).toBeCloseTo(100, 0)

    // Select audio track so volume slider appears, then multi-step drag coalesces into ONE undo step.
    const trackBtn = host.querySelector<HTMLButtonElement>('[data-motion-audio-track]')!
    expect(trackBtn).not.toBeNull()
    act(() => { trackBtn.click() })
    const volSlider = host.querySelector<HTMLInputElement>('input[name="motion-audio-volume"]')!
    expect(volSlider).not.toBeNull()
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const pointerEvt = (type: string) => Object.assign(new MouseEvent(type, { bubbles: true, button: 0 }), { pointerId: 1, isPrimary: true })
    act(() => {
      volSlider.dispatchEvent(pointerEvt('pointerdown'))
      for (const next of ['80', '60', '40']) {
        setVal.call(volSlider, next)
        volSlider.dispatchEvent(new Event('input', { bubbles: true }))
        volSlider.dispatchEvent(new Event('change', { bubbles: true }))
      }
      volSlider.dispatchEvent(pointerEvt('pointerup'))
    })
    expect(ed.state.doc.animations![0].motion!.audio![0].volume).toBeCloseTo(0.4, 5)
    act(() => { ed.undo() })
    expect(ed.state.doc.animations![0].motion!.audio![0].volume).toBe(1)
    expect(ed.canUndo).toBe(false)
  })
})
