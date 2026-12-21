import { desktopBridge } from './desktop'

/** Write plain text through the desktop clipboard bridge, falling back to the
 * browser clipboard. Shared by HTML handoff and Tailwind handoff so neither
 * needs to load the full code-export pipeline for a clipboard write. */
export async function writeClipboardPlainText(text: string): Promise<void> {
  const bridge = desktopBridge()?.clipboard
  if (bridge) {
    const result = await bridge.write({ text })
    if (result.status !== 'ok') {
      throw new Error(result.status === 'cancelled' ? '复制已取消' : result.message)
    }
    return
  }
  if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
  await navigator.clipboard.writeText(text)
}
