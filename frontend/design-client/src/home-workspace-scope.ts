import { useEffect, useState } from 'react'
import type { DesktopBridge } from './desktop'
import { isValidHomeStorageScope } from './home-organization'
import { localHomeMetaStore } from './local-home-meta'

/** Resolve the host-owned opaque workspace ID used to scope LocalHome metadata.
 * `undefined` keeps the legacy web key; `null` fails closed until resolved. */
export function useHomeWorkspaceStorageId(desktop: DesktopBridge | undefined): string | null | undefined {
  const [scope, setScope] = useState<string | null | undefined>(() => desktop?.workspaceRoot ? null : undefined)
  useEffect(() => {
    const bridge = desktop?.workspaceRoot
    if (!bridge || typeof bridge.status !== 'function') {
      setScope(undefined)
      localHomeMetaStore.setScope(undefined)
      return
    }
    let active = true
    setScope(null)
    localHomeMetaStore.setScope(null)
    void Promise.resolve().then(() => bridge.status()).then(result => {
      if (!active) return
      const next = result?.status === 'ok' && isValidHomeStorageScope(result.workspaceId) ? result.workspaceId : null
      localHomeMetaStore.setScope(next)
      setScope(next)
    }).catch(() => {
      if (!active) return
      localHomeMetaStore.setScope(null)
      setScope(null)
    })
    return () => { active = false }
  }, [desktop])
  return scope
}
