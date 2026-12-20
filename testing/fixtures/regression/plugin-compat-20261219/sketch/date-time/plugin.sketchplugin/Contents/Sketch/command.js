var globalThis = this;
var global = this;
function __skpm_run (key, context) {
  globalThis.context = context;
  try {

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
/******/ 			Object.defineProperty(exports, name, { enumerable: true, get: getter });
/******/ 		}
/******/ 	};
/******/
/******/ 	// define __esModule on exports
/******/ 	__webpack_require__.r = function(exports) {
/******/ 		if(typeof Symbol !== 'undefined' && Symbol.toStringTag) {
/******/ 			Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
/******/ 		}
/******/ 		Object.defineProperty(exports, '__esModule', { value: true });
/******/ 	};
/******/
/******/ 	// create a fake namespace object
/******/ 	// mode & 1: value is a module id, require it
/******/ 	// mode & 2: merge all properties of value into the ns
/******/ 	// mode & 4: return value when already ns object
/******/ 	// mode & 8|1: behave like require
/******/ 	__webpack_require__.t = function(value, mode) {
/******/ 		if(mode & 1) value = __webpack_require__(value);
/******/ 		if(mode & 8) return value;
/******/ 		if((mode & 4) && typeof value === 'object' && value && value.__esModule) return value;
/******/ 		var ns = Object.create(null);
/******/ 		__webpack_require__.r(ns);
/******/ 		Object.defineProperty(ns, 'default', { enumerable: true, value: value });
/******/ 		if(mode & 2 && typeof value != 'string') for(var key in value) __webpack_require__.d(ns, key, function(key) { return value[key]; }.bind(null, key));
/******/ 		return ns;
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
/******/
/******/ 	// Load entry module and return exports
/******/ 	return __webpack_require__(__webpack_require__.s = "./src/command.js");
/******/ })
/************************************************************************/
/******/ ({

/***/ "./src/command.js":
/*!************************!*\
  !*** ./src/command.js ***!
  \************************/
/*! exports provided: onStartup, onShutdown, onSupplyDateDayMonthYear, onSupplyDateDayMonthYearPadded, onSupplyDateDayShortMonthYear, onSupplyDateDayMonth, onSupplyDateDayMonthPadded, onSupplyDateDayShortMonth, onSupplyDateDayLongMonth, onSupplyDateDayLongMonthYear, onSupplyTime12Hour, onSupplyTime24Hour, onSupplyTime24HourSeconds */
/***/ (function(module, __webpack_exports__, __webpack_require__) {

"use strict";
__webpack_require__.r(__webpack_exports__);
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onStartup", function() { return onStartup; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onShutdown", function() { return onShutdown; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayMonthYear", function() { return onSupplyDateDayMonthYear; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayMonthYearPadded", function() { return onSupplyDateDayMonthYearPadded; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayShortMonthYear", function() { return onSupplyDateDayShortMonthYear; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayMonth", function() { return onSupplyDateDayMonth; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayMonthPadded", function() { return onSupplyDateDayMonthPadded; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayShortMonth", function() { return onSupplyDateDayShortMonth; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayLongMonth", function() { return onSupplyDateDayLongMonth; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyDateDayLongMonthYear", function() { return onSupplyDateDayLongMonthYear; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyTime12Hour", function() { return onSupplyTime12Hour; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyTime24Hour", function() { return onSupplyTime24Hour; });
/* harmony export (binding) */ __webpack_require__.d(__webpack_exports__, "onSupplyTime24HourSeconds", function() { return onSupplyTime24HourSeconds; });
var sketch = __webpack_require__(/*! sketch */ "sketch");

var DataSupplier = sketch.DataSupplier;
var locale = currentLocale();
var dateFormats = {
  dayMonthYear: {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric'
  },
  dayMonthYearPadded: {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  },
  dayShortMonthYear: {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  },
  dayMonth: {
    day: 'numeric',
    month: 'numeric'
  },
  dayMonthPadded: {
    day: '2-digit',
    month: '2-digit'
  },
  dayShortMonth: {
    day: 'numeric',
    month: 'short'
  },
  dayLongMonth: {
    day: 'numeric',
    month: 'long'
  },
  dayLongMonthYear: {
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }
};
var timeFormats = {
  hour12: {
    hour12: true,
    hour: 'numeric',
    minute: '2-digit'
  },
  hour24: {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit'
  },
  hour24Seconds: {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }
};
function onStartup() {
  var names = new Set();
  registerDataSupplier(true, dateFormats.dayMonthYear, 'SupplyDateDayMonthYear', names);
  registerDataSupplier(true, dateFormats.dayMonthYearPadded, 'SupplyDateDayMonthYearPadded', names);
  registerDataSupplier(true, dateFormats.dayShortMonthYear, 'SupplyDateDayShortMonthYear', names);
  registerDataSupplier(true, dateFormats.dayMonth, 'SupplyDateDayMonth', names);
  registerDataSupplier(true, dateFormats.dayMonthPadded, 'SupplyDateDayMonthPadded', names);
  registerDataSupplier(true, dateFormats.dayShortMonth, 'SupplyDateDayShortMonth', names);
  registerDataSupplier(true, dateFormats.dayLongMonth, 'SupplyDateDayLongMonth', names);
  registerDataSupplier(true, dateFormats.dayLongMonthYear, 'SupplyDateDayLongMonthYear', names);
  registerDataSupplier(false, timeFormats.hour12, 'SupplyTime12Hour', names);
  registerDataSupplier(false, timeFormats.hour24, 'SupplyTime24Hour', names);
  registerDataSupplier(false, timeFormats.hour24Seconds, 'SupplyTime24HourSeconds', names);
}

function registerDataSupplier(isDate, format, action, names) {
  // Sketch was officially released on 7 Sep 2010 19:13:21
  // https://web.archive.org/web/20110711124304/http://www.bohemiancoding.com/about/blog/feed/
  var date = new Date(2010, 8, 7, 19, 13, 21);
  var name = isDate ? "Date: ".concat(date.toLocaleDateString(locale, format)) : "Time: ".concat(date.toLocaleTimeString(locale, format)); // Some locales numbers always use padded format, avoid duplicates

  if (names.has(name)) return;
  DataSupplier.registerDataSupplier('public.text', name, action);
  names.add(name);
}

function onShutdown() {
  DataSupplier.deregisterDataSuppliers();
}
function onSupplyDateDayMonthYear(context) {
  supplyDate(dateFormats.dayMonthYear, context);
}
function onSupplyDateDayMonthYearPadded(context) {
  supplyDate(dateFormats.dayMonthYearPadded, context);
}
function onSupplyDateDayShortMonthYear(context) {
  supplyDate(dateFormats.dayShortMonthYear, context);
}
function onSupplyDateDayMonth(context) {
  supplyDate(dateFormats.dayMonth, context);
}
function onSupplyDateDayMonthPadded(context) {
  supplyDate(dateFormats.dayMonthPadded, context);
}
function onSupplyDateDayShortMonth(context) {
  supplyDate(dateFormats.dayShortMonth, context);
}
function onSupplyDateDayLongMonth(context) {
  supplyDate(dateFormats.dayLongMonth, context);
}
function onSupplyDateDayLongMonthYear(context) {
  supplyDate(dateFormats.dayLongMonthYear, context);
}
function onSupplyTime12Hour(context) {
  supplyTime(timeFormats.hour12, context);
}
function onSupplyTime24Hour(context) {
  supplyTime(timeFormats.hour24, context);
}
function onSupplyTime24HourSeconds(context) {
  supplyTime(timeFormats.hour24Seconds, context);
}

function supplyDate(format, context) {
  var dataKey = context.data.key;
  var dataCount = context.data.requestedCount;

  for (var i = 0; i < dataCount; i++) {
    var dateString = randomDate().toLocaleDateString(locale, format);
    DataSupplier.supplyDataAtIndex(dataKey, dateString, i);
  }
}

function supplyTime(format, context) {
  var dataKey = context.data.key;
  var dataCount = context.data.requestedCount;

  for (var i = 0; i < dataCount; i++) {
    var timeString = randomTime().toLocaleTimeString(locale, format);
    DataSupplier.supplyDataAtIndex(dataKey, timeString, i);
  }
}

function randomDate() {
  var monthIndex = randomInteger(0, 11);
  var year = currentYear();
  var day = randomInteger(1, daysInMonth(monthIndex, year));
  return new Date(year, monthIndex, day);
}

function randomTime() {
  var hours = randomInteger(0, 23);
  var minutes = randomInteger(0, 59);
  var seconds = randomInteger(0, 59);
  var today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes, seconds);
}

function randomInteger(min, max) {
  min = Math.ceil(min);
  max = Math.floor(max);
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function daysInMonth(monthIndex, year) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function currentYear() {
  return new Date().getFullYear();
}

function currentLocale() {
  // NSLocale.currentLocale() only returns the language that is supported by the host application
  var countryCode = NSLocale.currentLocale().localeIdentifier().split('_')[1];
  var languageCode = NSLocale.preferredLanguages()[0].split('-')[0];
  return "".concat(languageCode, "-").concat(countryCode);
}

/***/ }),

/***/ "sketch":
/*!*************************!*\
  !*** external "sketch" ***!
  \*************************/
/*! no static exports found */
/***/ (function(module, exports) {

module.exports = require("sketch");

/***/ })

/******/ });
    if (key === 'default' && typeof exports === 'function') {
      exports(context);
    } else if (typeof exports[key] !== 'function') {
      throw new Error('Missing export named "' + key + '". Your command should contain something like `export function " + key +"() {}`.');
    } else {
      exports[key](context);
    }
  } catch (err) {
    if (typeof process !== 'undefined' && process.listenerCount && process.listenerCount('uncaughtException')) {
      process.emit("uncaughtException", err, "uncaughtException");
    } else {
      throw err
    }
  }
}
globalThis['onStartup'] = __skpm_run.bind(this, 'onStartup');
globalThis['onShutdown'] = __skpm_run.bind(this, 'onShutdown');
globalThis['onSupplyDateDayMonthYear'] = __skpm_run.bind(this, 'onSupplyDateDayMonthYear');
globalThis['onSupplyDateDayMonthYearPadded'] = __skpm_run.bind(this, 'onSupplyDateDayMonthYearPadded');
globalThis['onSupplyDateDayShortMonthYear'] = __skpm_run.bind(this, 'onSupplyDateDayShortMonthYear');
globalThis['onSupplyDateDayShortMonth'] = __skpm_run.bind(this, 'onSupplyDateDayShortMonth');
globalThis['onSupplyDateDayMonth'] = __skpm_run.bind(this, 'onSupplyDateDayMonth');
globalThis['onSupplyDateDayMonthPadded'] = __skpm_run.bind(this, 'onSupplyDateDayMonthPadded');
globalThis['onSupplyDateDayLongMonth'] = __skpm_run.bind(this, 'onSupplyDateDayLongMonth');
globalThis['onSupplyDateDayLongMonthYear'] = __skpm_run.bind(this, 'onSupplyDateDayLongMonthYear');
globalThis['onSupplyTime12Hour'] = __skpm_run.bind(this, 'onSupplyTime12Hour');
globalThis['onSupplyTime24Hour'] = __skpm_run.bind(this, 'onSupplyTime24Hour');
globalThis['onSupplyTime24HourSeconds'] = __skpm_run.bind(this, 'onSupplyTime24HourSeconds');
globalThis['onRun'] = __skpm_run.bind(this, 'default')

//# sourceMappingURL=command.js.map