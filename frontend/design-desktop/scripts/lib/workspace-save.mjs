// The packaged baseline predates the independent working-copy label.
// A dirty, failed or warning state must never count as a successful save.
export const savedWorkspaceText = /^(?:已自动保存到工作副本|已保存到本机)$/

export function waitForWorkspaceSave(page, expect, timeout) {
  return expect(page.locator('.save-status:not(.error)')).toHaveText(savedWorkspaceText, { timeout })
}
