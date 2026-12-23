import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { openPlugin, type PluginPromptRequest, type PluginPromptResult } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'
import { detectCocoaScriptObjCSyntax, translateCocoaScriptObjCSyntax } from './sketch-syntax'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

// Verbatim upstream Smartboards package (elihorne/smartboards commit
// 41860a73312cbc78b0f75ed0151fbe527e471e05, archive SHA-256
// 2ff281cea0c84ab9ae7723a398f712475abaf3393dbf32d6279f91dd974f031b).
const SMARTBOARDS_MANIFEST = String.raw`{
  "author" : "Eli Horne",
  "description" : "Plugin to make managing and exporting artboards easier in Sketch",
  "appcast" : "https://raw.githubusercontent.com/elihorne/smartboards/master/appcast.xml",
  "version" : "1.1",
  "commands" : [
    {
      "script" : "align.js",
      "handler" : "onRun",
      "shortcut" : "shift cmd alt G",
      "name" : "Align",
      "identifier" : "align"
    },
    {
      "script" : "align-and-rename.js",
      "handler" : "onRun",
      "shortcut" : "cmd alt G",
      "name" : "Align and Number",
      "identifier" : "align-and-rename"
    },
    {
      "script" : "batch-custom-rename.js",
      "handler" : "onRun",
      "shortcut" : "cmd alt R",
      "name" : "Rename Page Artboards",
      "identifier" : "customRename"
    }
  ],
  "identifier" : "com.elihorne.smartboards",
  "version" : "1.3",
  "homepage" : "https://github.com/elihorne/smartboards",
  "description" : "Align and rename artboards for easy organization.",
  "authorEmail" : "elihorne@gmail.com",
  "name" : "Smartboards"
}
`

const SMARTBOARDS_COMMON = String.raw`var artboardPrefixRegex = /^[A-Z]{1,2}\d{2,3}\_/;
var artboardPrefixOnly = /^[A-Z]{1,2}\d{2,3}$/;

var renameArtboard = function(artboardObject, finalName) {

  [artboardObject setName:finalName];
}

var align = function(context, shouldRename) {

// Organize artboards by row and column and rename for alphabetical sort.

var doc = context.document;

// options
var PADDING = 100;

// Get all the artboards on the current page.
var artboards = [[doc currentPage] artboards];
var page = [doc currentPage];

// Variables to figure out the names (letter for row, number for column).
var currentRow = -1;
var currentColumn = -1;
var lastTop = -10000000000000000000;
var rowHeight = 0;
var lastWidth = 0;
var lastX = 0;
var lastY = 0;

// Set up the artboards object.
var artboardsMeta = [];

// Add artboard data to the object.
for (var i = 0; i < artboards.count(); i++) {
  var artboard = artboards[i];
  var frame = artboard.frame();
  var artboardName = artboard.name();
  // run the name through the regex.  If it matches, split and replace name with split result

  if(artboardPrefixRegex.test(artboardName)){
    artboardName = artboardName.split(artboardPrefixRegex)[1]
  };

  artboardsMeta.push({
    artboard: artboard,
    name: artboardName,
    width: frame.width(),
    height: frame.height(),
    left: frame.x(),
    top: frame.y()
  });
}

// Sort artboards by x and y position (grouping).
artboardsMeta.sort(function(a, b) {
  if (a.top != b.top) {
    return a.top - b.top;
  }
  return a.left - b.left;
});

// artboard object with
var artboardRows = [];

// Align artboards to grid, assign names.
for (var i = 0; i < artboardsMeta.length; ++i) {
  var obj = artboardsMeta[i];
  var artboard = obj.artboard;
  var height = obj.height;
  var width = obj.width;
  var name = obj.name;
  var newRow = 0;
  var oLeft = obj.left;
  var oTop = obj.top;
  
  var artboard = artboardsMeta[i];
  if (artboard.top > lastTop) {
    ++currentRow;
    currentColumn = 0;
    lastTop = artboard.top;
	newRow = 1;
  }

  if(shouldRename) {
    // Get the letter for the row
    if(currentRow <= 25) {
      var charCode = String.fromCharCode(65 + currentRow);
    }

    if(currentRow > 25) {
      var charCode = 'A' + String.fromCharCode(65 + parseInt(currentRow - 26));
    }

    // Get the zero based number for the column
    var formattedRow = currentColumn < 10 ? '0' + currentColumn : currentColumn;


    // Assemble the new artboard name -- test if name matches a generated prefix
	if(artboardPrefixOnly.test(name)){
		//if it does, just overwrite
		var finalName = charCode + formattedRow;
	} else {
		//otherwise add prefix to current name
		var finalName = charCode + formattedRow + '_' + name;
	};

//	finalName = lastY + "_" + rowHeight;
    
    artboardObject = artboard.artboard;
    renameArtboard(artboardObject, finalName);
  }

  //
  // LAYER POSITIONING
  //

  var artboardInternal = artboard.artboard;
  var frame = [artboardInternal frame];
  [frame setX: (currentColumn ? lastX + lastWidth + PADDING : 0)];
  [frame setY: (currentRow ? (newRow ? lastY + rowHeight + PADDING : lastY):0)];

  if ((height>rowHeight) || (newRow)) {
	  rowHeight = height;
  }

  lastWidth = width;
  lastX = artboardInternal.frame().x();
  lastY = artboardInternal.frame().y();

  ++currentColumn;
}

//
// LAYER ORDERING
//

// Sort artboards in the Layers List.
var layersList = [];
for (var i = 0; i < artboards.count(); i++) {
  var artboard = artboards[i];
  var name = artboard.name();
  layersList.push({
    artboard: artboard,
    name: name
  });
}

// Sort layers list by name.
layersList.sort(function(a, b){
  if(a.name < b.name) {
    return 1
  }
  if(a.name > b.name) {
    return -1
  }
  return 0
});

// Helper function to add artboards.
function addArtboard(page, artboard) {
  var frame = artboard.frame();
  frame.constrainProportions = false;
  page.addLayers([artboard]);
  return artboard;
};

// Helper function to remove artboards.
function removeArtboardFromPage(page, name) {
  var theArtboard = null;
  var abs = page.artboards().objectEnumerator();

  while (a = abs.nextObject()) {
    if (a.name() == name) {
      page.removeLayer(a)
      break;
    }
  }
}

// Loop through the alphabetized items, remove the old ones and add the new ones.
for (var i = 0; i < layersList.length; i++) {
  var artboard = layersList[i];
  removeArtboardFromPage(page, artboard.name)
  addArtboard(page, artboard.artboard);
}

};
`

const SMARTBOARDS_ALIGN = String.raw`// import common code
@import "common.js"

var onRun = function(context) {
  var shouldRename = false;
  align(context, shouldRename);
  var doc = context.document;
  [doc showMessage: 'Smartboards: Artboards aligned.'];
};
`

const SMARTBOARDS_ALIGN_AND_RENAME = String.raw`// import common code
@import "common.js"

var onRun = function(context) {
  var shouldRename = true;
  align(context, shouldRename);
  var doc = context.document;
  [doc showMessage: 'Smartboards: Artboards aligned and renamed.'];
};
`

const SMARTBOARDS_CUSTOM_RENAME = String.raw`// import common code
@import "common.js"

var onRun = function(context) {

	function createDialog() {

		var alert = COSAlertWindow.new();

		function createTextFieldWithLabel(label,defaultValue) {
			alert.addTextLabelWithValue(label);
			alert.addTextFieldWithValue(defaultValue);
		}

		alert.setMessageText("Rename Page Artboards");
		alert.setInformativeText("This will replace the existing names for all artboards on this page. Leave the field empty to remove custom names.");

		// Name
		createTextFieldWithLabel("Name:","");

		// Actions buttons.
		alert.addButtonWithTitle('OK');
		alert.addButtonWithTitle('Cancel');

		return alert;
	}

	var alert = createDialog();
  var result = alert.runModal();
  if (result == 1000) {

		var doc = context.document;
		var artboards = [[doc currentPage] artboards];

		for (var i = 0; i < artboards.count(); i++) {
			var artboardObject = artboards[i];

			var artboardName = artboardObject.name();
			var customRename = alert.viewAtIndex(1).stringValue();


			if(artboardPrefixRegex.test(artboardName)){
				var prefix = artboardName.split('_')[0];
				if(customRename.length() === 0) {
					log('empty string');
					artboardName = prefix;
				} else {
					artboardName = prefix + '_' + customRename;
				}
			} else {
				artboardName = alert.viewAtIndex(1).stringValue();
			}
			renameArtboard(artboardObject, artboardName);
		}
  } else {
    return;
  }

};
`

const smartboardsEntries: Record<string, Uint8Array> = {
  'smartboards.sketchplugin/Contents/Sketch/manifest.json': new TextEncoder().encode(SMARTBOARDS_MANIFEST),
  'smartboards.sketchplugin/Contents/Sketch/common.js': new TextEncoder().encode(SMARTBOARDS_COMMON),
  'smartboards.sketchplugin/Contents/Sketch/align.js': new TextEncoder().encode(SMARTBOARDS_ALIGN),
  'smartboards.sketchplugin/Contents/Sketch/align-and-rename.js': new TextEncoder().encode(SMARTBOARDS_ALIGN_AND_RENAME),
  'smartboards.sketchplugin/Contents/Sketch/batch-custom-rename.js': new TextEncoder().encode(SMARTBOARDS_CUSTOM_RENAME),
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([rel, bytes]) => ({
    name: rel.split('/').pop() ?? rel,
    webkitRelativePath: `smartboards/${rel}`,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  }))
}

function sha(value: string | Uint8Array) {
  return createHash('sha256').update(value).digest('hex')
}

type SceneKey = 'single' | 'home' | 'detail' | 'settings' | 'wild' | 'hero' | 'footer'
type ScenarioName = 'empty' | 'single' | 'mixed' | 'two-selected'
type CommandName = 'align' | 'align-and-rename' | 'customRename'

type ArtboardSpec = {
  id: string
  childId: string
  name: string
  x: number
  y: number
  width: number
  height: number
  color: string
}

function makeScene(scenario: ScenarioName) {
  const doc = blank(`Smartboards ${scenario}`)
  doc.rasterProfile = 'analytic'
  const specs: Record<string, { name: string; x: number; y: number; width: number; height: number; color: string }> = {}
  const order: SceneKey[] = []
  let selection: string[] = []
  if (scenario === 'single') {
    order.push('single')
    specs.single = { name: 'Screen', x: 120, y: 80, width: 200, height: 120, color: '#ff0000' }
  } else if (scenario === 'mixed') {
    order.push('home', 'detail', 'settings', 'wild')
    specs.home = { name: 'A00_Home', x: 500, y: 100, width: 200, height: 100, color: '#00ff00' }
    specs.detail = { name: 'A01_Detail', x: 100, y: 100, width: 150, height: 160, color: '#ff0000' }
    specs.settings = { name: 'B00_Settings', x: 900, y: 350, width: 300, height: 120, color: '#ffff00' }
    specs.wild = { name: 'Wild', x: 700, y: 350, width: 120, height: 80, color: '#0000ff' }
  } else if (scenario === 'two-selected') {
    order.push('hero', 'footer')
    specs.hero = { name: 'Hero', x: 400, y: 80, width: 200, height: 100, color: '#00ff00' }
    specs.footer = { name: 'Footer', x: 100, y: 80, width: 150, height: 140, color: '#0000ff' }
  }
  const artboards: Partial<Record<SceneKey, ArtboardSpec>> = {}
  for (const key of order) {
    const spec = specs[key]
    const artboard = node('frame', spec.x, spec.y, spec.width, spec.height)
    artboard.name = spec.name
    artboard.fills = []
    const child = node('rectangle', 10, 10, 40, 40)
    child.name = `${spec.name} content`
    child.fills = [paint(spec.color)]
    artboard.children = [child.id]
    doc.nodes[artboard.id] = artboard
    doc.nodes[child.id] = child
    doc.pages[0].children.push(artboard.id)
    artboards[key] = {
      id: artboard.id,
      childId: child.id,
      name: spec.name,
      x: spec.x,
      y: spec.y,
      width: spec.width,
      height: spec.height,
      color: spec.color,
    }
  }
  if (scenario === 'two-selected') selection = [artboards.hero!.id, artboards.footer!.id]
  return { doc, artboards, order, selection }
}

function makeAllBundles() {
  const zipBundle = pluginBundleFromZip(zipSync(smartboardsEntries))
  const folderBundlePromise = pluginBundleFromFiles(folderFiles(smartboardsEntries))
  return { zipBundle, folderBundlePromise }
}

function expectedOutcome(
  command: CommandName,
  scenario: ScenarioName,
  artboards: Partial<Record<SceneKey, ArtboardSpec>>,
  customName = 'Flow',
) {
  const names: Partial<Record<SceneKey, string>> = {}
  const positions: Partial<Record<SceneKey, [number, number]>> = {}
  const order: SceneKey[] = []
  const notifications: string[] = []
  for (const [key, artboard] of Object.entries(artboards) as Array<[SceneKey, ArtboardSpec]>) {
    names[key] = artboard.name
    positions[key] = [artboard.x, artboard.y]
  }
  if (command === 'align') {
    notifications.push('Smartboards: Artboards aligned.')
    if (scenario === 'single') {
      positions.single = [0, 0]
      order.push('single')
    } else if (scenario === 'mixed') {
      positions.detail = [0, 0]
      positions.home = [250, 0]
      positions.wild = [0, 260]
      positions.settings = [220, 260]
      order.push('wild', 'settings', 'detail', 'home')
    } else if (scenario === 'two-selected') {
      positions.footer = [0, 0]
      positions.hero = [250, 0]
      order.push('hero', 'footer')
    }
  } else if (command === 'align-and-rename') {
    notifications.push('Smartboards: Artboards aligned and renamed.')
    if (scenario === 'single') {
      names.single = 'A00_Screen'
      positions.single = [0, 0]
      order.push('single')
    } else if (scenario === 'mixed') {
      names.detail = 'A00_Detail'
      names.home = 'A01_Home'
      names.wild = 'B00_Wild'
      names.settings = 'B01_Settings'
      positions.detail = [0, 0]
      positions.home = [250, 0]
      positions.wild = [0, 260]
      positions.settings = [220, 260]
      order.push('settings', 'wild', 'home', 'detail')
    } else if (scenario === 'two-selected') {
      names.footer = 'A00_Footer'
      names.hero = 'A01_Hero'
      positions.footer = [0, 0]
      positions.hero = [250, 0]
      order.push('hero', 'footer')
    }
  } else {
    if (scenario === 'single') {
      names.single = customName
      order.push('single')
    } else if (scenario === 'mixed') {
      if (customName.length === 0) {
        names.home = 'A00'
        names.detail = 'A01'
        names.settings = 'B00'
        names.wild = ''
      } else {
        names.home = `A00_${customName}`
        names.detail = `A01_${customName}`
        names.settings = `B00_${customName}`
        names.wild = customName
      }
      order.push('home', 'detail', 'settings', 'wild')
    } else if (scenario === 'two-selected') {
      names.hero = customName
      names.footer = customName
      order.push('hero', 'footer')
    }
  }
  return { names, positions, order, notifications }
}

function renderPixels(doc: DesignDocument, width: number, height: number) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return new Uint8Array(engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'analytic',
    })))
  } finally {
    engine.free()
  }
}

function pixel(pixels: Uint8Array, width: number, x: number, y: number) {
  const i = (y * width + x) * 4
  return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
}

describe('#5626 Sketch Smartboards CocoaScript selector compatibility', () => {
  it('translates only the bounded Smartboards selector subset and rejects unsupported selectors fail-closed', () => {
    const translated = translateCocoaScriptObjCSyntax(SMARTBOARDS_COMMON)
    expect(translated.ok).toBe(true)
    if (!translated.ok) return
    expect(translated.code).toContain('__sketchCocoaSend(')
    expect(translated.code).toContain('"setName:"')
    expect(translated.code).toContain('"currentPage"')
    expect(translated.code).toContain('"artboards"')
    expect(translated.code).toContain('"frame"')
    expect(translated.code).toContain('"setX:"')
    expect(translated.code).toContain('"setY:"')
    expect(detectCocoaScriptObjCSyntax(translated.code)).toBeNull()

    const unsupported = translateCocoaScriptObjCSyntax('function onRun(){ var x = [layer setHidden:true]; }')
    expect(unsupported).toMatchObject({ ok: false, unsupported: { selector: 'setHidden', line: 1 } })

    const native = translateCocoaScriptObjCSyntax('function onRun(){ [NSOpenPanel openPanel]; }')
    expect(native).toMatchObject({ ok: false, unsupported: { selector: 'openPanel', receiver: 'NSOpenPanel' } })

    const multiPart = translateCocoaScriptObjCSyntax('function onRun(){ [doc setValue:1 forKey:"x"]; }')
    expect(multiPart.ok).toBe(false)
  })

  it('loads ZIP and folder routes with the same executable bundle SHA and all three original manifest commands', async () => {
    const { zipBundle, folderBundlePromise } = makeAllBundles()
    const folderBundle = await folderBundlePromise
    expect(sha(zipBundle.main)).toBe(sha(folderBundle.main))
    expect(zipBundle.manifest.commands.map(command => command.command)).toEqual(['align', 'align-and-rename', 'customRename'])
    expect(folderBundle.manifest.commands.map(command => command.command)).toEqual(['align', 'align-and-rename', 'customRename'])
  })

  it('runs 3 commands x 4 scenarios x 2 packaging routes x 2 rounds with grid/name/child/FD/selection and atomic undo/redo parity', async () => {
    const { zipBundle, folderBundlePromise } = makeAllBundles()
    const folderBundle = await folderBundlePromise
    const bundles = [['zip', zipBundle], ['folder', folderBundle]] as const
    const scenarios: ScenarioName[] = ['empty', 'single', 'mixed', 'two-selected']
    const commands: CommandName[] = ['align', 'align-and-rename', 'customRename']
    let runs = 0
    for (const [packaging, bundle] of bundles) {
      for (const command of commands) {
        for (const scenario of scenarios) {
          for (const round of [1, 2]) {
            const scene = makeScene(scenario)
            const editor = makeEditor(scene.doc)
            editor.select(scene.selection)
            const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
            const beforeChildren = [...editor.authoredDocument.pages[0].children]
            const expected = expectedOutcome(command, scenario, scene.artboards)
            const prompts: PluginPromptRequest[] = []
            const options = command === 'customRename'
              ? {
                onPromptInput: async (request: PluginPromptRequest): Promise<PluginPromptResult> => {
                  prompts.push(request)
                  return { cancelled: false, value: '', values: { field_0: 'Flow' } }
                },
              }
              : {}
            const run = await openPlugin(editor, bundle, { command, ...options })
            try {
              expect(run.closed, `${packaging}/${command}/${scenario}/${round}`).toBe(true)
              expect(run.notifications).toEqual(expected.notifications)
              if (command === 'customRename') {
                expect(prompts).toHaveLength(1)
                expect(prompts[0]).toMatchObject({
                  type: 'form',
                  title: 'Rename Page Artboards',
                  confirmLabel: 'OK',
                  cancelLabel: 'Cancel',
                })
                expect(prompts[0].fields).toEqual([{ id: 'field_0', kind: 'text', label: 'Name:', value: '' }])
              } else {
                expect(prompts).toHaveLength(0)
              }

              const after = editor.authoredDocument
              const orderKeys = after.pages[0].children.map(id => {
                const entry = Object.entries(scene.artboards).find(([, artboard]) => artboard.id === id)
                return entry?.[0] as SceneKey
              })
              expect(orderKeys, `${packaging}/${command}/${scenario}/${round} order`).toEqual(expected.order)
              for (const [key, artboard] of Object.entries(scene.artboards) as Array<[SceneKey, ArtboardSpec]>) {
                const updated = after.nodes[artboard.id]
                expect(updated.name, `${key} name`).toBe(expected.names[key])
                expect(updated.transform.slice(4), `${key} position`).toEqual(expected.positions[key])
                expect(updated.children).toEqual([artboard.childId])
                const child = after.nodes[artboard.childId]
                expect(child.fills[0]).toMatchObject({ kind: 'solid', color: artboard.color })
              }
              expect(editor.state.selection).toEqual(scene.selection)

              const afterBytes = encodeDocumentBinary(after)
              const reopened = validateDocument(decodeDocumentBinary(afterBytes))
              expect(reopened.pages[0].children.map(id => reopened.nodes[id].name))
                .toEqual(expected.order.map(key => expected.names[key]))
              for (const artboard of Object.values(scene.artboards)) {
                expect(reopened.nodes[artboard!.id].transform.slice(4)).toEqual(expected.positions[
                  Object.entries(scene.artboards).find(([, value]) => value.id === artboard!.id)![0] as SceneKey
                ])
              }

              if (afterBytes.length === beforeBytes.length && Buffer.compare(Buffer.from(afterBytes), Buffer.from(beforeBytes)) === 0) {
                expect(editor.canUndo).toBe(false)
              } else {
                expect(editor.canUndo).toBe(true)
                editor.undo()
                expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
                expect(editor.authoredDocument.pages[0].children).toEqual(beforeChildren)
                editor.redo()
                expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBytes)
                editor.undo()
              }
              runs += 1
            } finally {
              run.close()
            }
          }
        }
      }
    }
    expect(runs).toBe(48)
  })

  it('places mixed rows on the exact 100px grid, preserves child visuals, and renders them at the aligned positions', async () => {
    const { zipBundle } = makeAllBundles()
    const scene = makeScene('mixed')
    const editor = makeEditor(scene.doc)
    const run = await openPlugin(editor, zipBundle, { command: 'align' })
    try {
      expect(run.closed).toBe(true)
      const doc = editor.authoredDocument
      const detail = doc.nodes[scene.artboards.detail!.id]
      const home = doc.nodes[scene.artboards.home!.id]
      const wild = doc.nodes[scene.artboards.wild!.id]
      const settings = doc.nodes[scene.artboards.settings!.id]
      // Row 0: detail x=0..150, home x=250..450 => 100px gutter.
      expect(detail.transform.slice(4)).toEqual([0, 0])
      expect(home.transform.slice(4)).toEqual([250, 0])
      expect(home.transform[4] - (detail.transform[4] + detail.width)).toBe(100)
      // Row 1 starts after the tallest row-0 artboard (160) + 100px; columns again have a 100px gutter.
      expect(wild.transform.slice(4)).toEqual([0, 260])
      expect(settings.transform.slice(4)).toEqual([220, 260])
      expect(wild.transform[5] - Math.max(detail.height, home.height)).toBe(100)
      expect(settings.transform[4] - (wild.transform[4] + wild.width)).toBe(100)

      // Cold FD reopen preserves all content and the aligned geometry.
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
      for (const artboard of Object.values(scene.artboards)) {
        expect(reopened.nodes[artboard!.id].children).toEqual([artboard!.childId])
        expect(reopened.nodes[artboard!.childId].fills[0]).toMatchObject({ kind: 'solid', color: artboard!.color })
      }

      // Real renderer pixels at each artboard's child center reflect the aligned positions.
      const width = 520
      const height = 380
      const pixels = renderPixels(doc, width, height)
      const samples = [
        { x: 30, y: 30, high: [0], low: [1, 2] },       // detail red @ (0,0)
        { x: 280, y: 30, high: [1], low: [0, 2] },      // home green @ (250,0)
        { x: 30, y: 290, high: [2], low: [0, 1] },      // wild blue @ (0,260)
        { x: 250, y: 290, high: [0, 1], low: [2] },     // settings yellow @ (220,260)
      ]
      for (const sample of samples) {
        const rgba = pixel(pixels, width, sample.x, sample.y)
        expect(rgba[3]).toBeGreaterThan(200)
        for (const channel of sample.high) expect(rgba[channel]).toBeGreaterThan(180)
        for (const channel of sample.low) expect(rgba[channel]).toBeLessThan(80)
      }
    } finally {
      run.close()
    }
  })

  it('handles custom rename empty input, cancel without mutation, and fails closed headless without a prompt handler', async () => {
    const { zipBundle } = makeAllBundles()

    // Empty custom name: prefixed names keep their prefix, non-prefixed names become empty.
    const emptyScene = makeScene('mixed')
    const emptyEditor = makeEditor(emptyScene.doc)
    const beforeEmptyBytes = encodeDocumentBinary(emptyEditor.authoredDocument)
    const emptyRun = await openPlugin(emptyEditor, zipBundle, {
      command: 'customRename',
      onPromptInput: async () => ({ cancelled: false, value: '', values: { field_0: '' } }),
    })
    try {
      expect(emptyRun.closed).toBe(true)
      expect(emptyRun.logs).toContain('empty string')
      const after = emptyEditor.authoredDocument
      expect(after.nodes[emptyScene.artboards.home!.id].name).toBe('A00')
      expect(after.nodes[emptyScene.artboards.detail!.id].name).toBe('A01')
      expect(after.nodes[emptyScene.artboards.settings!.id].name).toBe('B00')
      expect(after.nodes[emptyScene.artboards.wild!.id].name).toBe('')
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(after)))
      expect(reopened.nodes[emptyScene.artboards.home!.id].name).toBe('A00')
      expect(reopened.nodes[emptyScene.artboards.wild!.id].name).toBe('')
      emptyEditor.undo()
      expect(encodeDocumentBinary(emptyEditor.authoredDocument)).toEqual(beforeEmptyBytes)
    } finally {
      emptyRun.close()
    }

    // Cancel leaves FD bytes and undo history untouched.
    const cancelScene = makeScene('mixed')
    const cancelEditor = makeEditor(cancelScene.doc)
    const beforeCancelBytes = encodeDocumentBinary(cancelEditor.authoredDocument)
    let cancelPrompt: PluginPromptRequest | undefined
    const cancelRun = await openPlugin(cancelEditor, zipBundle, {
      command: 'customRename',
      onPromptInput: async request => {
        cancelPrompt = request
        return { cancelled: true }
      },
    })
    try {
      expect(cancelRun.closed).toBe(true)
      expect(cancelPrompt?.type).toBe('form')
      expect(cancelPrompt?.fields).toEqual([{ id: 'field_0', kind: 'text', label: 'Name:', value: '' }])
      expect(encodeDocumentBinary(cancelEditor.authoredDocument)).toEqual(beforeCancelBytes)
      expect(cancelEditor.canUndo).toBe(false)
    } finally {
      cancelRun.close()
    }

    // Headless host without onPromptInput must fail closed with ui_input_unavailable.
    const headlessScene = makeScene('single')
    const headlessEditor = makeEditor(headlessScene.doc)
    const beforeHeadlessBytes = encodeDocumentBinary(headlessEditor.authoredDocument)
    await expect(openPlugin(headlessEditor, zipBundle, { command: 'customRename' }))
      .rejects.toMatchObject({ code: 'ui_input_unavailable' })
    expect(encodeDocumentBinary(headlessEditor.authoredDocument)).toEqual(beforeHeadlessBytes)
    expect(headlessEditor.canUndo).toBe(false)
  })

  it('fails closed with an explicit diagnostic and zero FD mutation for unsupported CocoaScript selectors', async () => {
    const scene = makeScene('mixed')
    const editor = makeEditor(scene.doc)
    editor.select([scene.artboards.home!.id])
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const beforeSelection = [...editor.state.selection]
    const bundle = buildSketchPluginBundle(
      {
        name: 'Smartboards Unsupported Selector Control',
        identifier: 'test.smartboards.unsupported',
        commands: [{ name: 'Unsupported', identifier: 'run', script: 'run.js', handler: 'onRun' }],
      },
      new Map([['run.js', `
        function onRun(context) {
          var doc = context.document;
          var artboards = [[doc currentPage] artboards];
          var artboardObject = artboards[0];
          [artboardObject setHidden:true];
        }
      `]]),
    )
    await expect(openPlugin(editor, bundle, { command: 'run' })).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringMatching(/CocoaScript Objective-C selector syntax.*\[artboardObject setHidden:/),
    })
    expect(editor.state.selection).toEqual(beforeSelection)
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Translated selectors still validate receiver/method boundaries at runtime.
    const wrongReceiverBundle = buildSketchPluginBundle(
      {
        name: 'Smartboards Runtime Boundary Control',
        identifier: 'test.smartboards.runtime-boundary',
        commands: [{ name: 'Run', identifier: 'run', script: 'run.js', handler: 'onRun' }],
      },
      new Map([['run.js', `
        function onRun(context) {
          var doc = context.document;
          var frame = [doc frame];
        }
      `]]),
    )
    await expect(openPlugin(editor, wrongReceiverBundle, { command: 'run' })).rejects.toMatchObject({
      code: 'invalid_value',
      message: expect.stringContaining('requires a Sketch layer receiver'),
    })
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })
})
