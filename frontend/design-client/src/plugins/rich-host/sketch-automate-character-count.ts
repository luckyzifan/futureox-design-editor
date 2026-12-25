// The legacy author uses Cocoa's callable NSString.length(). The local
// JS text facade deliberately stays a primitive string for all other scripts.
// Only this exact released command is adapted; a modified source is not rewritten.
const original = "var onRun = function(context) {\n\n    var ga = require(\"../modules/Google_Analytics\");\n    ga(\"Type\");\n\n    var document = context.document;\n    var selection = context.selection;\n    var text = selection.firstObject();\n\n    if (selection.count() != 1 || !text || text.class() != \"MSTextLayer\") {\n        document.showMessage(\"Please select a text layer.\");\n        return;\n    }\n\n    if (text.isEditingText()) {\n        var count = text.editingDelegate().textView().selectedRange().length;\n        document.showMessage(`Selected Character Count: ${count}.`);\n    }\n    else {\n        var count = text.stringValue().length();\n        document.showMessage(`Character Count: ${count}.`);\n    }\n\n};\n"
export function adaptAutomateCharacterCount(id: string, version: string, path: string, source: string): string {
  return id === 'com.ashung.hung.automate_sketch' && version === '96.3.20230530' &&
    path === 'Text/Character_Count.js' && source === original
    ? source.replace('text.stringValue().length()', 'text.stringValue().length')
    : source
}
