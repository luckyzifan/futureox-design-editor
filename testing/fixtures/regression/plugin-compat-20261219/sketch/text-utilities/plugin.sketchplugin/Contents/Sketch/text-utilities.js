var that = this;
function __skpm_run (key, context) {
  that.context = context;

var exports =
/******/ (function(modules) { // webpackBootstrap
/******/ 	// The module cache
/******/ 	var installedModules = {};
/******/
/******/ 	// The require function
/******/ 	function __webpack_require__(moduleId) {
/******/
/******/ 		// Check if module is in cache
/******/ 		if(installedModules[moduleId]) {
/******/ 			return installedModules[moduleId].exports;
/******/ 		}
/******/ 		// Create a new module (and put it into the cache)
/******/ 		var module = installedModules[moduleId] = {
/******/ 			i: moduleId,
/******/ 			l: false,
/******/ 			exports: {}
/******/ 		};
/******/
/******/ 		// Execute the module function
/******/ 		modules[moduleId].call(module.exports, module, module.exports, __webpack_require__);
/******/
/******/ 		// Flag the module as loaded
/******/ 		module.l = true;
/******/
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/
/******/
/******/ 	// expose the modules object (__webpack_modules__)
/******/ 	__webpack_require__.m = modules;
/******/
/******/ 	// expose the module cache
/******/ 	__webpack_require__.c = installedModules;
/******/
/******/ 	// define getter function for harmony exports
/******/ 	__webpack_require__.d = function(exports, name, getter) {
/******/ 		if(!__webpack_require__.o(exports, name)) {
/******/ 			Object.defineProperty(exports, name, {
/******/ 				configurable: false,
/******/ 				enumerable: true,
/******/ 				get: getter
/******/ 			});
/******/ 		}
/******/ 	};
/******/
/******/ 	// getDefaultExport function for compatibility with non-harmony modules
/******/ 	__webpack_require__.n = function(module) {
/******/ 		var getter = module && module.__esModule ?
/******/ 			function getDefault() { return module['default']; } :
/******/ 			function getModuleExports() { return module; };
/******/ 		__webpack_require__.d(getter, 'a', getter);
/******/ 		return getter;
/******/ 	};
/******/
/******/ 	// Object.prototype.hasOwnProperty.call
/******/ 	__webpack_require__.o = function(object, property) { return Object.prototype.hasOwnProperty.call(object, property); };
/******/
/******/ 	// __webpack_public_path__
/******/ 	__webpack_require__.p = "";
/******/
/******/ 	// Load entry module and return exports
/******/ 	return __webpack_require__(__webpack_require__.s = 0);
/******/ })
/************************************************************************/
/******/ ([
/* 0 */
/***/ (function(module, exports, __webpack_require__) {

"use strict";


Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.onAddLineFragments = onAddLineFragments;
exports.onAddBaselines = onAddBaselines;
exports.onAddBoth = onAddBoth;
exports.onUseLegacyBaselines = onUseLegacyBaselines;
exports.onUseConstantBaselines = onUseConstantBaselines;
/* eslint-disable no-new */
// Text Utilities, by Johnnie Walker — Source code available at [GitHub](https://github.com/sketch-hq/SketchAPI/tree/develop/examples/text-utilities)
//
// This plugin provides some debugging tools which annotate text layers to show where their baselines and bounding boxes are.

// The plugin illustrates a few techniques:
// - iterating over the selected layers
// - iterating over the position of each line in a text layer
// - creating new layers
// - defining multiple commands in a single plugin

// let's get a hold on the Sketch API
var sketch = __webpack_require__(1);

// ### Some Utilities
// First up, we want to define a few utility functions to help us in implementing the plugin commands.

// #### Processing Fragments
// The first of these takes a container, a list of line fragments, and an action function which it applies to each fragment.

function processFragments(container, fragments, action) {
  // We first move the container to the back of the document.
  container.moveToBack();

  // Then iterate through each fragment, executing the action.
  fragments.forEach(function (fragment, i) {
    return action(container, fragment, i);
  });

  // Finally, we adjust the container to enclose any new layers we've placed in it.
  container.adjustToFit();
}

// #### Adding Baselines
// Given a text layer and a list of its baselines, we want to be able to add a
// group at the same location and make new rectangles in the group to represent
// the baseline of each line of text.

function addBaselines(layer, fragments) {
  // First we make a new group to contain our baseline layers
  var container = new sketch.Group({
    parent: layer.parent,
    name: 'Baselines'
  });

  // The we process each fragment in turn
  processFragments(container, fragments, function (group, fragment) {
    // We make a rectangle that's just 0.5 pixels high, positioned to match
    // the location of the baseline
    var rect = layer.localRectToParentRect(fragment.rect);
    rect.y += rect.height - fragment.baselineOffset;
    rect.height = 0.5;

    // We make a new shape layer with this rectangle.
    new sketch.Shape({
      parent: group,
      frame: rect,
      style: {
        fills: ['#ff000090'],
        borders: []
      }
    });
  });
}

// #### Adding Line Fragments
// Given a text layer and a list of its baselines, we want to be able to add a
// group at the same location and make new rectangles in the group to represent
// the lines of text.

function addLineFragments(layer, fragments) {
  // First we make a new group to contain our line fragments
  var container = new sketch.Group({
    parent: layer.parent,
    name: 'Line Fragments'
  });

  // The we process each fragment in turn
  processFragments(container, fragments, function (group, fragment, index) {
    // We alternate the color of the lines, so that we can tell them apart
    var color = index % 1 ? '#00ff00ff' : '#00ff0044';

    // We make a new shape layer with the rectangle of each line in turn
    var localRect = layer.localRectToParentRect(fragment.rect);
    new sketch.Shape({
      parent: group,
      frame: localRect,
      style: {
        fills: [color],
        borders: []
      }
    });
  });
}

// ### Defining The Run Handlers

// In the manifest, we listed the javascript function to call for each of our five commands.
// So now we need to implement these functions.

function onAddLineFragments(context) {
  var document = sketch.fromNative(context.document);

  // Iterate over each text layer in the selection, calling our addLineFragments function
  document.selectedLayers.forEach(function (layer) {
    if (layer.type === String(sketch.Types.Text)) {
      addLineFragments(layer, layer.fragments);
    }
  });
}

function onAddBaselines(context) {
  var document = sketch.fromNative(context.document);

  // Iterate over each text layer in the selection, calling our addBaselines function
  document.selectedLayers.forEach(function (layer) {
    if (layer.type === String(sketch.Types.Text)) {
      addBaselines(layer, layer.fragments);
    }
  });
}

function onAddBoth(context) {
  var document = sketch.fromNative(context.document);

  // Iterate over each text layer in the selection, calling our addBaselines and addLineFragments functions
  document.selectedLayers.forEach(function (layer) {
    if (layer.type === String(sketch.Types.Text)) {
      var fragments = layer.fragments;

      addLineFragments(layer, fragments);
      addBaselines(layer, fragments);
    }
  });
}

function onUseLegacyBaselines(context) {
  var document = sketch.fromNative(context.document);

  // Iterate over each text layer in the selection, turning off constant baselines.
  document.selectedLayers.forEach(function (layer) {
    if (layer.type === String(sketch.Types.Text)) {
      // eslint-disable-next-line no-param-reassign
      layer.lineSpacing = sketch.Text.LineSpacing.variable;
    }
  });
}

function onUseConstantBaselines(context) {
  var document = sketch.fromNative(context.document);

  // Iterate over each text layer in the selection, turning on constant baselines.
  document.selectedLayers.forEach(function (layer) {
    if (layer.type === String(sketch.Types.Text)) {
      // eslint-disable-next-line no-param-reassign
      layer.lineSpacing = sketch.Text.LineSpacing.constantBaseline;
    }
  });
}

// ## Job Done
// And that's it.
//
// Obviously this is only the tip of the iceberg. Check out some of the other examples to see what else can be done.
//
// If you have questions, comments or any feedback, ping us at <developer@sketch.com>!

/***/ }),
/* 1 */
/***/ (function(module, exports) {

module.exports = require("sketch");

/***/ })
/******/ ]);
  if (key === 'default' && typeof exports === 'function') {
    exports(context);
  } else {
    exports[key](context);
  }
}
that['onAddBoth'] = __skpm_run.bind(this, 'onAddBoth');
that['onRun'] = __skpm_run.bind(this, 'default');
that['onAddBaselines'] = __skpm_run.bind(this, 'onAddBaselines');
that['onAddLineFragments'] = __skpm_run.bind(this, 'onAddLineFragments');
that['onUseLegacyBaselines'] = __skpm_run.bind(this, 'onUseLegacyBaselines');
that['onUseConstantBaselines'] = __skpm_run.bind(this, 'onUseConstantBaselines')
