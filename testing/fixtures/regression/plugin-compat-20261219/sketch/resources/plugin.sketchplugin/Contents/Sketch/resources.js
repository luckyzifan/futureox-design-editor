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

exports['default'] = function (context) {
  // We are going to make a new image layer using the PDF file we included in
  // our Resources folder. To do this, we'll need to fetch the full location
  // of the resource.
  // `context.plugin` contains information related to the current plugin such as its name
  // or identifier. It also contains a method to access its resources.
  var imageURL = context.plugin.urlForResourceNamed('World.pdf');

  // ### Making Some New Layers

  // We are passed a context variable when we're run.
  // We use this to get hold of the native Sketch document and wrap it.
  var document = sketch.fromNative(context.document);

  // Next we want to extract the selected page of the selected (front-most) document
  var page = document.selectedPage;

  // Then we want to make a new group on the page, then put a new image layer into it, and set
  // that layer to use the resource image we located earlier
  //
  // We can make layers in any container using `new Group`, `new Image`, `new Text` and so on.
  // These functions all take a single parameter which is a dictionary of properties to set
  // on the new layer. Typically you will want to set the parent of the new layer, its frame, and perhaps
  // some other properties such as its name, style, and so on.
  // eslint-disable-next-line no-new
  new sketch.Group({
    parent: page,
    frame: {
      x: 0,
      y: 0,
      width: 200,
      height: 200
    },
    layers: [
    // you can also define nested layers directly
    {
      type: sketch.Types.Image,
      frame: {
        x: 50,
        y: 50,
        width: 100,
        height: 100
      },
      image: imageURL
    }]
  });
};

// Resources, by Sam Deane — Source code available at [GitHub](https://github.com/sketch-hq/SketchAPI/tree/develop/examples/resources)
//
// This is a simple example, which illustrates how to bundle resource files
// along with your Plugin, and access them from your code.

// let's get a hold on the Sketch API


// ## Job Done
// And that's it.
//
// Obviously this is only the tip of the iceberg. Check out some of the other examples to see what else can be done.
//
// If you have questions, comments or any feedback, ping us at <developer@sketch.com>!
var sketch = __webpack_require__(1);

// eslint-disable-next-line no-restricted-syntax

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
that['onRun'] = __skpm_run.bind(this, 'default')
