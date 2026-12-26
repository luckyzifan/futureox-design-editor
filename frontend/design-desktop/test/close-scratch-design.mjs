import { closeTestElectron } from '../../../scripts/lib/test-scratch.mjs'

// Only for isolated test profiles. Edits can leave a draft prompt blocking app.close().
export async function closeScratchDesign(scratch, app, priorError) {
  const discard = app?.windows()[0]?.locator('[data-desktop-dialog] [aria-labelledby="desktop-unsaved-title"]')
    .getByRole('button', { name: /^(不保存|Don[’']t save)$/i })
  const closing = closeTestElectron(scratch, app, app?.process(), { priorError })
  async function dismissDrafts() {
    // The tab-menu case can have two unsaved test documents.
    for (let i = 0; discard && i < 2; i++) {
      try { await discard.click({ timeout: 10000 }) }
      catch (error) {
        if (!app.windows()[0]?.isClosed() && app.windows().length && !priorError) throw error
        return
      }
    }
  }
  const [closed, dismissed] = await Promise.allSettled([closing, dismissDrafts()])
  if (closed.status === 'rejected') throw closed.reason
  if (dismissed.status === 'rejected') throw dismissed.reason
}
