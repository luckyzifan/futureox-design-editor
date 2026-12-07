// Product identity shared by the packager, the installer, and the running host.
// Windows derives the taskbar identity (grouping, jump lists, notifications,
// pinning) from the Application User Model ID; without an explicit one the OS
// generates a new id per launch and those surfaces stop following the app.

/** Base id, matching `bundleId` in scripts/package.mjs and `AUMID` in windows-installer.mjs. */
export const PRODUCT_ID = 'com.futureox.design'

export function desktopProductName(platform = process.platform) {
  return platform === 'win32' ? 'futureox-design' : 'futureox-desgin'
}

const VARIANT_IDS = Object.freeze({
  'futureox-design': PRODUCT_ID,
  'futureox-design Preview': `${PRODUCT_ID}.preview`,
  'futureox-design Exact': `${PRODUCT_ID}.exact`,
})

/**
 * The Application User Model ID for the running application name. An unknown
 * name keeps the base product id: losing the variant suffix must not stop the
 * editor from starting.
 */
export function appUserModelId(applicationName) {
  if (typeof applicationName !== 'string' || !applicationName) throw new TypeError('Application name is required')
  return VARIANT_IDS[applicationName] || PRODUCT_ID
}