/** Guest-side bounded bridge for Sketch Palettes local workflows.
 * File access only delegates to host-owned grant callbacks; no paths or native
 * Cocoa file APIs are exposed, and document edits use host palette ops. */
export const SKETCH_PALETTE_SHIM = String.raw`
function __createSketchPaletteApi(host, touchApi) {
  return Object.freeze({
    openFile: function () {
      touchApi()
      return host('sketchPaletteFileOpen', {})
    },
    saveFile: function (contents) {
      touchApi()
      return host('sketchPaletteFileSave', { contents: String(contents == null ? '' : contents) })
    },
    readDocumentColors: function () {
      touchApi()
      return host('sketchPaletteRead', {})
    },
    addDocumentColors: function (colors) {
      touchApi()
      return host('sketchPaletteLoad', { colors: colors })
    },
    clearDocumentColors: function () {
      touchApi()
      return host('sketchPaletteClear', {})
    },
  })
}
`
