import { desktopBridge } from './desktop'
import type { AssistantWindowHost } from './assistant-window-contract'

/** Desktop-only capability. Web and MCP hosts keep the in-file panel. */
export function assistantWindowHost(): AssistantWindowHost | undefined {
  return desktopBridge()?.assistantWindow
}
