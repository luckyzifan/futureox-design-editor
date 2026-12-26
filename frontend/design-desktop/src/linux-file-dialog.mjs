// Host-owned file dialog. Linux embeds a WebContentsView when a parent is available.
// The standalone dialog stays in an isolated BrowserWindow. The editor receives no browsing IPCs.
import { existsSync, lstatSync } from 'node:fs'
import { lstat, mkdir, readdir, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_URL } from './security.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const DIALOG_HTML_URL = new URL('linux-file-dialog.html', APP_URL).href
const DIALOG_CSS_URL = new URL('linux-file-dialog.css', APP_URL).href
const DIALOG_JS_URL = new URL('linux-file-dialog.js', APP_URL).href
const DIALOG_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'none'; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

const DIALOG_TEXT = {
  'zh-CN': {
    openTitle: '打开文件',
    openDirTitle: '选择文件夹',
    saveTitle: '保存文件',
    places: '位置',
    home: '主目录',
    desktop: '桌面',
    documents: '文档',
    downloads: '下载',
    workspace: '工作区',
    root: '文件系统',
    up: '上一级',
    pathPlaceholder: '输入绝对路径后按回车',
    searchPlaceholder: '筛选当前目录…',
    showHidden: '显示隐藏项',
    newFolder: '新建文件夹',
    newFolderPrompt: '文件夹名称',
    create: '创建',
    colName: '名称',
    colType: '类型',
    colSize: '大小',
    colModified: '修改时间',
    folderType: '文件夹',
    fileType: '文件',
    fileNameLabel: '文件名',
    fileTypeLabel: '文件类型',
    allFiles: '所有文件',
    cancel: '取消',
    open: '打开',
    selectFolder: '选择此文件夹',
    save: '保存',
    emptyDir: '此文件夹为空',
    noMatches: '没有匹配的文件',
    unreadableDir: '无法读取此目录',
    invalidName: '请输入有效名称',
    invalidPath: '路径不存在或不是文件夹',
    overwriteTitle: '文件已存在，是否覆盖？',
    overwriteAction: '覆盖保存',
    back: '返回',
    folderExists: '文件夹已存在或无法创建',
    closeLabel: '关闭',
    brand: 'Futureox Design',
  },
  en: {
    openTitle: 'Open File',
    openDirTitle: 'Select Folder',
    saveTitle: 'Save File',
    places: 'Places',
    home: 'Home',
    desktop: 'Desktop',
    documents: 'Documents',
    downloads: 'Downloads',
    workspace: 'Workspace',
    root: 'File System',
    up: 'Up',
    pathPlaceholder: 'Enter an absolute path and press Enter',
    searchPlaceholder: 'Filter current folder…',
    showHidden: 'Show hidden',
    newFolder: 'New Folder',
    newFolderPrompt: 'Folder name',
    create: 'Create',
    colName: 'Name',
    colType: 'Type',
    colSize: 'Size',
    colModified: 'Modified',
    folderType: 'Folder',
    fileType: 'File',
    fileNameLabel: 'File name',
    fileTypeLabel: 'Format',
    allFiles: 'All Files',
    cancel: 'Cancel',
    open: 'Open',
    selectFolder: 'Select Folder',
    save: 'Save',
    emptyDir: 'This folder is empty',
    noMatches: 'No matching files',
    unreadableDir: 'Unable to read this directory',
    invalidName: 'Enter a valid name',
    invalidPath: 'Path does not exist or is not a folder',
    overwriteTitle: 'File already exists. Replace it?',
    overwriteAction: 'Replace',
    back: 'Back',
    folderExists: 'Folder already exists or could not be created',
    closeLabel: 'Close',
    brand: 'Futureox Design',
  },
}

const DIALOG_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>File Dialog</title>
  <link rel="stylesheet" href="linux-file-dialog.css" />
</head>
<body>
  <div class="shell" id="shell" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
    <header class="titlebar">
      <div class="titlebar-drag">
        <span class="titlebar-brand" id="dialog-brand"><span class="titlebar-dot" aria-hidden="true"></span><span id="dialog-brand-text">Futureox Design</span></span>
        <h1 class="title" id="dialog-title"></h1>
      </div>
      <button type="button" class="icon-btn close-btn" id="close-btn" aria-label="Close">×</button>
    </header>
    <div class="toolbar">
      <button type="button" class="tool-btn" id="up-btn">↑</button>
      <div class="path-wrap" id="path-wrap">
        <div class="breadcrumbs" id="breadcrumbs"></div>
        <input type="text" class="path-input hidden" id="path-input" spellcheck="false" autocomplete="off" />
      </div>
      <input type="search" class="search-input" id="search-input" spellcheck="false" autocomplete="off" />
      <label class="hidden-toggle"><input type="checkbox" id="show-hidden" /><span id="show-hidden-label"></span></label>
      <button type="button" class="tool-btn hidden" id="new-folder-btn"></button>
    </div>
    <div class="new-folder-bar hidden" id="new-folder-bar">
      <input type="text" class="text-input" id="new-folder-input" spellcheck="false" autocomplete="off" />
      <button type="button" class="btn primary" id="new-folder-create"></button>
      <button type="button" class="btn secondary" id="new-folder-cancel"></button>
    </div>
    <div class="main">
      <aside class="sidebar" id="sidebar">
        <div class="sidebar-heading" id="places-heading"></div>
        <nav class="places" id="places"></nav>
      </aside>
      <section class="listing-wrap">
        <div class="listing-head">
          <span class="col-name" id="col-name"></span>
          <span class="col-type" id="col-type"></span>
          <span class="col-size" id="col-size"></span>
          <span class="col-modified" id="col-modified"></span>
        </div>
        <div class="listing" id="listing" role="listbox" tabindex="0"></div>
        <div class="status-banner hidden" id="status-banner" role="alert"></div>
      </section>
    </div>
    <footer class="footer">
      <div class="footer-fields">
        <label class="field hidden" id="filename-field">
          <span id="filename-label"></span>
          <input type="text" class="text-input" id="filename-input" spellcheck="false" autocomplete="off" />
        </label>
        <div class="field hidden" id="filter-field">
          <span id="filter-label"></span>
          <div class="dropdown" id="filter-dropdown">
            <button type="button" class="dropdown-trigger" id="filter-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="filter-menu" aria-labelledby="filter-label filter-value">
              <span class="dropdown-value" id="filter-value"></span>
              <span class="dropdown-caret" aria-hidden="true">▾</span>
            </button>
            <div class="dropdown-menu hidden" id="filter-menu" role="listbox" aria-labelledby="filter-label"></div>
          </div>
        </div>
      </div>
      <div class="overwrite-bar hidden" id="overwrite-bar" role="alertdialog">
        <span id="overwrite-text"></span>
        <div class="actions">
          <button type="button" class="btn secondary" id="overwrite-back"></button>
          <button type="button" class="btn danger" id="overwrite-confirm"></button>
        </div>
      </div>
      <div class="actions" id="footer-actions">
        <button type="button" class="btn secondary" id="cancel-btn"></button>
        <button type="button" class="btn primary" id="confirm-btn"></button>
      </div>
    </footer>
  </div>
  <script src="linux-file-dialog.js"></script>
</body>
</html>`

const DIALOG_CSS = `:root{color-scheme:light;--bg:#f7f7f8;--surface:#ffffff;--subtle:#f0f1f4;--border:#dcdfe6;--text:#181a1f;--muted:#606773;--accent:#0d6efd;--accent-hover:#0b5ed7;--accent-soft:rgba(13,110,253,.12);--danger:#d93025;--danger-hover:#b8251c}
[data-theme="dark"]{color-scheme:dark;--bg:#1c1d21;--surface:#24262b;--subtle:#2d3036;--border:#383c44;--text:#f1f3f5;--muted:#9aa1ad;--accent:#3b82f6;--accent-hover:#2563eb;--accent-soft:rgba(59,130,246,.2);--danger:#ef4444;--danger-hover:#dc2626}
*{box-sizing:border-box}
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;font-family:system-ui,-apple-system,"Noto Sans SC","PingFang SC",sans-serif;font-size:13px;background:var(--bg);color:var(--text);user-select:none}
.hidden{display:none!important}
.shell{display:flex;flex-direction:column;width:100%;height:100%;border:1px solid var(--border);background:var(--bg)}
[data-embedded="true"] .shell{border-radius:12px;overflow:hidden;border-color:rgba(15,23,42,.18)}
[data-theme="dark"][data-embedded="true"] .shell{border-color:rgba(255,255,255,.14)}
.titlebar{display:flex;align-items:center;justify-content:space-between;height:44px;padding:0 12px 0 14px;background:var(--surface);border-bottom:1px solid var(--border);flex-shrink:0}
.titlebar-drag{display:flex;align-items:center;gap:10px;flex:1;height:100%;-webkit-app-region:drag;min-width:0}
[data-embedded="true"] .titlebar-drag{-webkit-app-region:no-drag}
.titlebar-brand{display:inline-flex;align-items:center;gap:6px;padding:3px 8px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:11px;font-weight:600;letter-spacing:.01em;flex-shrink:0}
.titlebar-dot{width:7px;height:7px;border-radius:50%;background:var(--accent);flex-shrink:0}
.title{margin:0;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.icon-btn{width:28px;height:28px;border:none;border-radius:6px;background:transparent;color:var(--muted);font-size:18px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;-webkit-app-region:no-drag}
.icon-btn:hover{background:var(--subtle);color:var(--text)}
.toolbar{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--surface);border-bottom:1px solid var(--border);flex-shrink:0}
.tool-btn{height:28px;padding:0 10px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:12px;cursor:pointer;white-space:nowrap}
.tool-btn:hover{background:var(--subtle)}
.path-wrap{flex:1;min-width:160px;height:28px;display:flex;align-items:center;border:1px solid var(--border);border-radius:6px;background:var(--bg);padding:0 6px;overflow:hidden}
.shell,.shell *{scrollbar-width:auto;scrollbar-color:auto}
.shell::-webkit-scrollbar,.shell *::-webkit-scrollbar{width:10px;height:10px}
.shell::-webkit-scrollbar-track,.shell *::-webkit-scrollbar-track,.shell *::-webkit-scrollbar-corner{background:transparent}
.shell::-webkit-scrollbar-thumb,.shell *::-webkit-scrollbar-thumb{background:#5d667366;border:2px solid transparent;background-clip:padding-box;border-radius:99px}
.shell::-webkit-scrollbar-thumb:hover,.shell *::-webkit-scrollbar-thumb:hover{background:#3c4658b8}
/* Chromium on Linux paints native stepper arrows at both ends of a custom
   scrollbar unless its button pseudo-element is removed explicitly (#3987).
   Covers the file list, sidebar and filter dropdown while keeping the thin
   rounded thumb/track above. */
.shell::-webkit-scrollbar-button,.shell *::-webkit-scrollbar-button{display:none;width:0;height:0}
.breadcrumbs{display:flex;align-items:center;gap:2px;overflow-x:auto;scrollbar-width:none;width:100%}
.breadcrumbs::-webkit-scrollbar{display:none}
.crumb{border:none;background:transparent;color:var(--text);font-size:12px;padding:2px 6px;border-radius:4px;cursor:pointer;white-space:nowrap}
.crumb:hover{background:var(--subtle)}
.crumb-sep{color:var(--muted);font-size:11px}
.path-input,.search-input,.text-input,.dropdown-trigger{height:28px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:12px;padding:0 8px;outline:none}
.path-input{width:100%;border:none;background:transparent;padding:0 2px}
.search-input{width:150px;appearance:none;-webkit-appearance:none}
.search-input::-webkit-search-decoration,.search-input::-webkit-search-cancel-button,.search-input::-webkit-search-results-button,.search-input::-webkit-search-results-decoration{-webkit-appearance:none;appearance:none;display:none}
.text-input:focus,.dropdown-trigger:focus,.dropdown.open .dropdown-trigger,.search-input:focus{border-color:var(--accent)}
.dropdown{position:relative;display:flex;align-items:center}
.dropdown-trigger{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:180px;max-width:420px;cursor:pointer;text-align:left;white-space:nowrap}
.dropdown-value{overflow:hidden;text-overflow:ellipsis}
.dropdown-caret{color:var(--muted);font-size:10px;flex-shrink:0}
.dropdown-menu{position:absolute;left:0;bottom:calc(100% + 4px);z-index:20;min-width:100%;width:max-content;max-width:min(520px,calc(100vw - 24px));max-height:220px;overflow-y:auto;padding:4px;border:1px solid var(--border);border-radius:10px;background:var(--surface);box-shadow:0 8px 24px rgba(0,0,0,.18)}
.dropdown-menu.align-right{left:auto;right:0}
.dropdown-menu::-webkit-scrollbar{width:8px}
.dropdown-menu::-webkit-scrollbar-thumb{background:var(--border);border-radius:4px}
.dropdown-option{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;font-size:12px;color:var(--text);cursor:pointer;white-space:nowrap}
.dropdown-option:hover,.dropdown-option.active{background:var(--subtle)}
.dropdown-option.selected{background:var(--accent-soft);color:var(--text)}
.dropdown-check{display:inline-flex;align-items:center;justify-content:center;width:14px;flex-shrink:0;font-size:11px;color:var(--accent);visibility:hidden}
.dropdown-option.selected .dropdown-check{visibility:visible}
.dropdown-option-label{overflow:hidden;text-overflow:ellipsis}
.hidden-toggle{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);white-space:nowrap;cursor:pointer}
#show-hidden{appearance:none;-webkit-appearance:none;width:15px;height:15px;margin:0;border:1.5px solid var(--border);border-radius:4px;background:var(--surface);display:inline-grid;place-content:center;cursor:pointer;flex-shrink:0;transition:background-color .12s,border-color .12s}
#show-hidden:hover{border-color:var(--accent)}
#show-hidden:focus-visible{outline:2px solid var(--accent-soft);outline-offset:1px;border-color:var(--accent)}
#show-hidden:checked{background:var(--accent);border-color:var(--accent)}
#show-hidden:checked::after{content:"";width:4px;height:8px;border:solid #fff;border-width:0 1.8px 1.8px 0;transform:rotate(45deg) translate(-0.5px,-0.5px)}
.new-folder-bar{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--subtle);border-bottom:1px solid var(--border);flex-shrink:0}
.new-folder-bar .text-input{flex:1}
.main{display:flex;flex:1;min-height:0}
.sidebar{width:168px;flex-shrink:0;background:var(--surface);border-right:1px solid var(--border);padding:10px 8px;overflow-y:auto}
.sidebar-heading{font-size:11px;font-weight:600;color:var(--muted);padding:0 8px 6px;text-transform:uppercase;letter-spacing:.04em}
.places{display:flex;flex-direction:column;gap:2px}
.place-btn{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:6px 8px;border:none;border-radius:6px;background:transparent;color:var(--text);font-size:12px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.place-btn:hover{background:var(--subtle)}
.place-btn.active{background:var(--accent-soft);color:var(--accent);font-weight:600}
.listing-wrap{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;background:var(--bg)}
.listing-head{display:grid;grid-template-columns:1fr 90px 80px 136px;gap:8px;padding:6px 14px;font-size:11px;font-weight:600;color:var(--muted);border-bottom:1px solid var(--border);background:var(--surface);flex-shrink:0}
.listing{flex:1;overflow-y:auto;padding:4px 6px;outline:none}
.row{display:grid;grid-template-columns:1fr 90px 80px 136px;gap:8px;align-items:center;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:12px}
.row:hover{background:var(--subtle)}
.row.selected{background:var(--accent-soft);color:var(--text)}
.row.disabled{opacity:.45;cursor:default}
.row-name{display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row-icon{display:inline-flex;align-items:center;justify-content:center;width:18px;font-size:12px;flex-shrink:0}
.row-meta{color:var(--muted);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.empty{padding:36px 16px;text-align:center;color:var(--muted);font-size:12px}
.status-banner{padding:8px 12px;background:rgba(217,48,37,.12);color:var(--danger);font-size:12px;border-top:1px solid var(--border);flex-shrink:0}
.footer{display:flex;flex-direction:column;gap:8px;padding:10px 12px;background:var(--surface);border-top:1px solid var(--border);flex-shrink:0}
.footer-fields{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.field{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted)}
#filename-field{flex:1;min-width:220px}
#filename-field .text-input{flex:1}
.overwrite-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 10px;border-radius:6px;background:rgba(217,48,37,.1);border:1px solid rgba(217,48,37,.35);font-size:12px}
.actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.btn{height:30px;padding:0 14px;border-radius:6px;font-size:12px;font-weight:500;cursor:pointer;border:1px solid transparent}
.btn.secondary{background:var(--surface);border-color:var(--border);color:var(--text)}
.btn.secondary:hover{background:var(--subtle)}
.btn.primary{background:var(--accent);color:#fff}
.btn.primary:hover{background:var(--accent-hover)}
.btn.primary:disabled{opacity:.5;cursor:not-allowed}
.btn.danger{background:var(--danger);color:#fff}
.btn.danger:hover{background:var(--danger-hover)}`

const DIALOG_JS = `(() => {
  const api = window.linuxFileDialog
  if (!api) return
  const el = id => document.getElementById(id)
  let config = null
  let currentDir = '/'
  let parentDir = '/'
  let entries = []
  let selectedPaths = new Set()
  let activeIndex = -1
  let pendingOverwrite = null
  let filterIndex = 0
  let filterOpen = false
  let filterActiveIndex = 0
  let filterOptionEls = []

  function formatSize(bytes) {
    if (bytes == null || bytes < 0) return '—'
    if (bytes < 1024) return bytes + ' B'
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  }
  function formatDate(ms) {
    if (!ms) return '—'
    try {
      const d = new Date(ms)
      const p = n => String(n).padStart(2, '0')
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    } catch { return '—' }
  }
  function filterOptionText(filter) {
    const exts = filter.extensions.includes('*') ? '*' : filter.extensions.map(e => '.' + e).join(', ')
    return filter.name + ' (' + exts + ')'
  }
  function activeFilter() {
    if (!config || !config.filters.length) return null
    return config.filters[filterIndex] || config.filters[0]
  }
  function renderFilterOptions() {
    const trigger = el('filter-trigger')
    const filters = config?.filters || []
    const current = filters[filterIndex] || filters[0]
    el('filter-value').textContent = current ? filterOptionText(current) : ''
    filterOptionEls.forEach((option, index) => {
      const selected = index === filterIndex
      option.classList.toggle('selected', selected)
      option.classList.toggle('active', filterOpen && index === filterActiveIndex)
      option.setAttribute('aria-selected', selected ? 'true' : 'false')
    })
    trigger.setAttribute('aria-expanded', filterOpen ? 'true' : 'false')
    if (filterOpen && filterOptionEls[filterActiveIndex]) {
      trigger.setAttribute('aria-activedescendant', filterOptionEls[filterActiveIndex].id)
    } else if (typeof trigger.removeAttribute === 'function') {
      trigger.removeAttribute('aria-activedescendant')
    }
  }
  function alignFilterMenu() {
    const menu = el('filter-menu')
    const trigger = el('filter-trigger')
    menu.classList.remove('align-right')
    if (typeof trigger.getBoundingClientRect !== 'function' || typeof menu.getBoundingClientRect !== 'function') return
    const triggerRect = trigger.getBoundingClientRect()
    const menuRect = menu.getBoundingClientRect()
    const viewportWidth = typeof window.innerWidth === 'number' && window.innerWidth > 0
      ? window.innerWidth
      : document.documentElement.clientWidth
    if (viewportWidth && triggerRect.left + menuRect.width > viewportWidth - 12 &&
        menuRect.width <= triggerRect.right - 12) {
      menu.classList.add('align-right')
    }
  }
  function openFilterMenu(startIndex = filterIndex) {
    if (!config?.filters?.length) return
    filterOpen = true
    filterActiveIndex = Math.max(0, Math.min(config.filters.length - 1, startIndex))
    el('filter-menu').classList.remove('hidden')
    el('filter-dropdown').classList.add('open')
    renderFilterOptions()
    alignFilterMenu()
    const active = filterOptionEls[filterActiveIndex]
    if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' })
  }
  function closeFilterMenu(restoreFocus = false) {
    if (filterOpen) {
      filterOpen = false
      el('filter-menu').classList.add('hidden')
      el('filter-dropdown').classList.remove('open')
      renderFilterOptions()
    }
    if (restoreFocus) el('filter-trigger').focus()
  }
  function selectFilter(index) {
    const filters = config?.filters || []
    if (index < 0 || index >= filters.length) return
    const changed = index !== filterIndex
    filterIndex = index
    closeFilterMenu()
    renderFilterOptions()
    if (changed) {
      hideOverwrite()
      renderListing()
    }
  }
  function moveFilterActive(delta) {
    const count = config?.filters?.length || 0
    if (!count) return
    filterActiveIndex = (filterActiveIndex + delta + count) % count
    renderFilterOptions()
    const active = filterOptionEls[filterActiveIndex]
    if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' })
  }
  function matchesFilter(entry) {
    if (entry.isDirectory) return true
    if (config.directoryOnly) return false
    const filter = activeFilter()
    if (!filter || !filter.extensions || filter.extensions.includes('*')) return true
    const lower = entry.name.toLowerCase()
    return filter.extensions.some(ext => lower.endsWith('.' + ext.toLowerCase()))
  }
  function visibleEntries() {
    const showHidden = el('show-hidden').checked
    const q = el('search-input').value.trim().toLowerCase()
    return entries.filter(item => {
      if (!showHidden && item.name.startsWith('.')) return false
      if (q && !item.name.toLowerCase().includes(q)) return false
      return true
    })
  }
  function setStatus(message) {
    const banner = el('status-banner')
    if (!message) { banner.textContent = ''; banner.classList.add('hidden'); return }
    banner.textContent = message
    banner.classList.remove('hidden')
  }
  function hideOverwrite() {
    pendingOverwrite = null
    el('overwrite-bar').classList.add('hidden')
    el('footer-actions').classList.remove('hidden')
  }
  const BACKSLASH = String.fromCharCode(92)
  const NUL = String.fromCharCode(0)
  function isWindowsPaths() {
    return config?.platform === 'win32'
  }
  function pathSeparator() {
    return isWindowsPaths() ? BACKSLASH : '/'
  }
  function isSafeEntryName(name) {
    if (typeof name !== 'string' || !name || name === '.' || name === '..') return false
    return !name.includes('/') && !name.includes(BACKSLASH) && !name.includes(':') && !name.includes(NUL)
  }
  function rootForPath(dir) {
    const raw = typeof dir === 'string' ? dir : ''
    if (isWindowsPaths()) {
      const first = raw.charCodeAt(0)
      const isDrive = raw.length >= 2 && raw[1] === ':' &&
        ((first >= 65 && first <= 90) || (first >= 97 && first <= 122)) &&
        (raw.length === 2 || raw[2] === '/' || raw[2] === BACKSLASH)
      if (isDrive) return raw.slice(0, 2) + BACKSLASH
      if (raw.startsWith(BACKSLASH + BACKSLASH)) {
        const shares = raw.slice(2).split('/').join(BACKSLASH).split(BACKSLASH).filter(Boolean)
        return shares.length >= 2
          ? BACKSLASH + BACKSLASH + shares[0] + BACKSLASH + shares[1] + BACKSLASH
          : BACKSLASH + BACKSLASH
      }
      return 'C:' + BACKSLASH
    }
    return '/'
  }
  function renderBreadcrumbs() {
    const box = el('breadcrumbs')
    box.textContent = ''
    const root = rootForPath(currentDir)
    const sepText = pathSeparator()
    const rootBtn = document.createElement('button')
    rootBtn.type = 'button'
    rootBtn.className = 'crumb'
    rootBtn.textContent = root
    rootBtn.addEventListener('click', () => loadDir(root))
    box.append(rootBtn)
    const prefix = root.endsWith(sepText) ? root.slice(0, -sepText.length) : root
    const parts = currentDir.slice(root.length)
      .split(sepText === BACKSLASH ? BACKSLASH : '/').join('/').split('/').filter(Boolean)
    let acc = prefix
    for (const part of parts) {
      acc += sepText + part
      const sep = document.createElement('span')
      sep.className = 'crumb-sep'
      sep.textContent = sepText
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'crumb'
      btn.textContent = part
      const target = acc
      btn.addEventListener('click', () => loadDir(target))
      box.append(sep, btn)
    }
    box.scrollLeft = box.scrollWidth
    for (const btn of el('places').querySelectorAll('.place-btn')) {
      btn.classList.toggle('active', btn.dataset.path === currentDir)
    }
  }
  function updateConfirmEnabled() {
    const btn = el('confirm-btn')
    if (config.mode === 'save') {
      btn.disabled = !el('filename-input').value.trim()
      return
    }
    if (config.directoryOnly) {
      btn.disabled = false
      return
    }
    const chosen = visibleEntries().filter(e => selectedPaths.has(e.path) && !e.isDirectory && matchesFilter(e))
    btn.disabled = chosen.length === 0
  }
  function renderListing() {
    const list = el('listing')
    list.textContent = ''
    const rows = visibleEntries()
    if (!rows.length) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = entries.length ? config.text.noMatches : config.text.emptyDir
      list.append(empty)
      updateConfirmEnabled()
      return
    }
    rows.forEach((item, index) => {
      const allowed = matchesFilter(item)
      const row = document.createElement('div')
      row.className = 'row' + (selectedPaths.has(item.path) ? ' selected' : '') + (allowed ? '' : ' disabled')
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', selectedPaths.has(item.path) ? 'true' : 'false')
      const nameCell = document.createElement('span')
      nameCell.className = 'row-name'
      const icon = document.createElement('span')
      icon.className = 'row-icon'
      icon.textContent = item.isDirectory ? '📁' : '📄'
      const label = document.createElement('span')
      label.textContent = item.name
      nameCell.append(icon, label)
      const typeCell = document.createElement('span')
      typeCell.className = 'row-meta'
      typeCell.textContent = item.isDirectory ? config.text.folderType : (item.ext ? item.ext.toUpperCase() : config.text.fileType)
      const sizeCell = document.createElement('span')
      sizeCell.className = 'row-meta'
      sizeCell.textContent = item.isDirectory ? '—' : formatSize(item.size)
      const modCell = document.createElement('span')
      modCell.className = 'row-meta'
      modCell.textContent = formatDate(item.mtimeMs)
      row.append(nameCell, typeCell, sizeCell, modCell)
      row.addEventListener('click', event => {
        if (!allowed) return
        hideOverwrite()
        setStatus('')
        activeIndex = index
        if (config.multi && (event.ctrlKey || event.metaKey) && !item.isDirectory) {
          if (selectedPaths.has(item.path)) selectedPaths.delete(item.path)
          else selectedPaths.add(item.path)
        } else {
          selectedPaths = new Set([item.path])
        }
        if (config.mode === 'save' && !item.isDirectory) {
          el('filename-input').value = item.name
        }
        renderListing()
      })
      row.addEventListener('dblclick', () => {
        if (!allowed) return
        if (item.isDirectory) { void loadDir(item.path); return }
        if (config.mode === 'save') {
          el('filename-input').value = item.name
          void submit()
        } else if (!config.directoryOnly) {
          selectedPaths = new Set([item.path])
          void submit()
        }
      })
      list.append(row)
    })
    updateConfirmEnabled()
  }
  async function loadDir(targetPath) {
    hideOverwrite()
    setStatus('')
    const res = await api.list(targetPath)
    if (!res || !res.ok) {
      setStatus(res?.error || config.text.unreadableDir)
      return
    }
    currentDir = res.dir
    parentDir = res.parentDir
    entries = res.entries
    // The filter is scoped to one directory; carrying a parent query into the
    // next folder hides every entry whose name does not repeat that query (#3726).
    el('search-input').value = ''
    selectedPaths = new Set()
    activeIndex = -1
    renderBreadcrumbs()
    renderListing()
  }
  function openPathEditor() {
    el('breadcrumbs').classList.add('hidden')
    const input = el('path-input')
    input.value = currentDir
    input.classList.remove('hidden')
    input.focus()
    input.select()
  }
  function closePathEditor() {
    el('path-input').classList.add('hidden')
    el('breadcrumbs').classList.remove('hidden')
  }
  async function submit(forceOverwrite = false) {
    setStatus('')
    if (config.mode === 'save') {
      const name = el('filename-input').value.trim()
      if (!isSafeEntryName(name)) {
        setStatus(config.text.invalidName)
        return
      }
      const filter = activeFilter()
      const res = await api.confirm({
        mode: 'save',
        dir: currentDir,
        filename: name,
        extensions: filter?.extensions || [],
        forceOverwrite,
      })
      if (res?.needsOverwrite) {
        pendingOverwrite = res.targetPath
        el('overwrite-text').textContent = config.text.overwriteTitle + ' (' + res.displayName + ')'
        el('footer-actions').classList.add('hidden')
        el('overwrite-bar').classList.remove('hidden')
        return
      }
      if (res && !res.ok) setStatus(res.error || config.text.invalidName)
      return
    }
    if (config.directoryOnly) {
      const chosen = visibleEntries().find(e => selectedPaths.has(e.path) && e.isDirectory)
      const res = await api.confirm({ mode: 'open', paths: [chosen ? chosen.path : currentDir] })
      if (res && !res.ok) setStatus(res.error || config.text.invalidPath)
      return
    }
    const rows = visibleEntries()
    const chosenDirs = rows.filter(e => selectedPaths.has(e.path) && e.isDirectory)
    const chosenFiles = rows.filter(e => selectedPaths.has(e.path) && !e.isDirectory && matchesFilter(e))
    if (!chosenFiles.length && chosenDirs.length === 1) {
      await loadDir(chosenDirs[0].path)
      return
    }
    if (!chosenFiles.length) return
    const res = await api.confirm({ mode: 'open', paths: chosenFiles.map(item => item.path) })
    if (res && !res.ok) setStatus(res.error || config.text.invalidPath)
  }

  async function boot() {
    config = await api.init()
    if (!config) return
    currentDir = config.initialDir || (isWindowsPaths() ? 'C:' + BACKSLASH : '/')
    parentDir = currentDir
    document.documentElement.lang = config.locale === 'en' ? 'en' : 'zh-CN'
    if (config.dark) document.documentElement.dataset.theme = 'dark'
    if (config.embedded) document.documentElement.dataset.embedded = 'true'
    const brandText = el('dialog-brand-text')
    if (brandText && config.text?.brand) brandText.textContent = config.text.brand
    el('dialog-title').textContent = config.title
    document.title = config.title
    el('close-btn').setAttribute('aria-label', config.text.closeLabel)
    el('up-btn').title = config.text.up
    el('path-input').placeholder = config.text.pathPlaceholder
    el('search-input').placeholder = config.text.searchPlaceholder
    el('show-hidden-label').textContent = config.text.showHidden
    el('new-folder-btn').textContent = config.text.newFolder
    el('new-folder-input').placeholder = config.text.newFolderPrompt
    el('new-folder-create').textContent = config.text.create
    el('new-folder-cancel').textContent = config.text.cancel
    el('places-heading').textContent = config.text.places
    el('col-name').textContent = config.text.colName
    el('col-type').textContent = config.text.colType
    el('col-size').textContent = config.text.colSize
    el('col-modified').textContent = config.text.colModified
    el('filename-label').textContent = config.text.fileNameLabel
    el('filter-label').textContent = config.text.fileTypeLabel
    el('overwrite-back').textContent = config.text.back
    el('overwrite-confirm').textContent = config.text.overwriteAction
    el('cancel-btn').textContent = config.text.cancel
    el('confirm-btn').textContent = config.buttonLabel

    if (config.allowCreateDirectory) el('new-folder-btn').classList.remove('hidden')
    if (config.mode === 'save') {
      el('filename-field').classList.remove('hidden')
      el('filename-input').value = config.defaultFilename || ''
    }
    if (config.filters.length) {
      el('filter-field').classList.remove('hidden')
      filterIndex = 0
      filterOpen = false
      filterActiveIndex = 0
      const menu = el('filter-menu')
      menu.textContent = ''
      menu.classList.add('hidden')
      filterOptionEls = []
      config.filters.forEach((filter, index) => {
        const option = document.createElement('div')
        option.className = 'dropdown-option'
        option.id = 'filter-option-' + index
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', index === 0 ? 'true' : 'false')
        const check = document.createElement('span')
        check.className = 'dropdown-check'
        check.setAttribute('aria-hidden', 'true')
        check.textContent = '✓'
        const label = document.createElement('span')
        label.className = 'dropdown-option-label'
        label.textContent = filterOptionText(filter)
        option.append(check, label)
        option.addEventListener('click', event => {
          event.stopPropagation()
          selectFilter(index)
          el('filter-trigger').focus()
        })
        filterOptionEls.push(option)
        menu.append(option)
      })
      const trigger = el('filter-trigger')
      trigger.addEventListener('click', () => {
        if (filterOpen) closeFilterMenu()
        else {
          openFilterMenu()
          trigger.focus()
        }
      })
      trigger.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          if (!filterOpen) openFilterMenu()
          else moveFilterActive(event.key === 'ArrowDown' ? 1 : -1)
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          if (!filterOpen) openFilterMenu()
          else {
            selectFilter(filterActiveIndex)
            trigger.focus()
          }
        } else if (event.key === 'Escape') {
          if (filterOpen) {
            event.preventDefault()
            event.stopPropagation()
            closeFilterMenu(true)
          }
        } else if (event.key === 'Home' || event.key === 'End') {
          if (filterOpen) {
            event.preventDefault()
            event.stopPropagation()
            filterActiveIndex = event.key === 'Home' ? 0 : config.filters.length - 1
            renderFilterOptions()
          }
        } else if (event.key === 'Tab' && filterOpen) {
          closeFilterMenu()
        }
      })
      renderFilterOptions()
      document.addEventListener('click', event => {
        if (!filterOpen) return
        const dropdown = el('filter-dropdown')
        const target = event.target
        if (target === dropdown || (typeof dropdown.contains === 'function' && dropdown.contains(target))) return
        closeFilterMenu()
      })
    }
    const placesBox = el('places')
    for (const place of config.places) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'place-btn'
      btn.dataset.path = place.path
      btn.textContent = place.label
      btn.addEventListener('click', () => loadDir(place.path))
      placesBox.append(btn)
    }

    el('close-btn').addEventListener('click', () => api.cancel())
    el('cancel-btn').addEventListener('click', () => api.cancel())
    el('confirm-btn').addEventListener('click', () => void submit(false))
    el('overwrite-back').addEventListener('click', () => hideOverwrite())
    el('overwrite-confirm').addEventListener('click', () => void submit(true))
    el('up-btn').addEventListener('click', () => {
      void loadDir(parentDir)
    })
    el('path-wrap').addEventListener('dblclick', () => openPathEditor())
    el('path-input').addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        const target = el('path-input').value.trim()
        closePathEditor()
        if (target) void loadDir(target)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closePathEditor()
      }
    })
    el('path-input').addEventListener('blur', () => closePathEditor())
    el('search-input').addEventListener('input', () => renderListing())
    el('show-hidden').addEventListener('change', () => renderListing())
    el('filename-input').addEventListener('input', () => { hideOverwrite(); updateConfirmEnabled() })
    el('filename-input').addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter') { event.preventDefault(); void submit(false) }
    })
    el('new-folder-btn').addEventListener('click', () => {
      el('new-folder-bar').classList.remove('hidden')
      el('new-folder-input').value = ''
      el('new-folder-input').focus()
    })
    el('new-folder-cancel').addEventListener('click', () => el('new-folder-bar').classList.add('hidden'))
    el('new-folder-create').addEventListener('click', async () => {
      const name = el('new-folder-input').value.trim()
      if (!isSafeEntryName(name)) { setStatus(config.text.invalidName); return }
      const res = await api.mkdir(currentDir, name)
      if (!res?.ok) { setStatus(res?.error || config.text.folderExists); return }
      el('new-folder-bar').classList.add('hidden')
      await loadDir(res.path)
    })
    el('new-folder-input').addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter') { event.preventDefault(); el('new-folder-create').click() }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); el('new-folder-bar').classList.add('hidden') }
    })

    document.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (filterOpen) {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeFilterMenu(true)
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        if (pendingOverwrite) hideOverwrite()
        else void api.cancel()
        return
      }
      if (pendingOverwrite) {
        // Arrow keys must not silently change the file behind the prompt.
        if (['ArrowDown', 'ArrowUp', 'Backspace'].includes(event.key)) event.preventDefault()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault()
        openPathEditor()
        return
      }
      if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return
      const rows = visibleEntries()
      if (event.key === 'ArrowDown' && rows.length) {
        event.preventDefault()
        activeIndex = Math.min(rows.length - 1, activeIndex + 1)
        const item = rows[activeIndex]
        if (matchesFilter(item)) {
          selectedPaths = new Set([item.path])
          if (config.mode === 'save' && !item.isDirectory) el('filename-input').value = item.name
          renderListing()
        }
      } else if (event.key === 'ArrowUp' && rows.length) {
        event.preventDefault()
        activeIndex = Math.max(0, activeIndex - 1)
        const item = rows[activeIndex]
        if (matchesFilter(item)) {
          selectedPaths = new Set([item.path])
          if (config.mode === 'save' && !item.isDirectory) el('filename-input').value = item.name
          renderListing()
        }
      } else if (event.key === 'Enter') {
        event.preventDefault()
        void submit(false)
      } else if (event.key === 'Backspace') {
        event.preventDefault()
        el('up-btn').click()
      }
    })

    await loadDir(config.initialDir)
    if (config.mode === 'save') {
      el('filename-input').focus()
      const val = el('filename-input').value
      const dot = val.lastIndexOf('.')
      el('filename-input').setSelectionRange(0, dot > 0 ? dot : val.length)
    } else {
      el('listing').focus()
    }
  }
  void boot()
})()`

function textFor(locale) {
  return DIALOG_TEXT[locale === 'en' ? 'en' : 'zh-CN']
}

function normalizeDialogArgs(winOrOptions, maybeOptions) {
  if (maybeOptions !== undefined) return { parent: winOrOptions, options: maybeOptions || {} }
  if (winOrOptions && typeof winOrOptions === 'object' && typeof winOrOptions.webContents !== 'object') {
    return { parent: undefined, options: winOrOptions }
  }
  return { parent: winOrOptions, options: {} }
}

function normalizeFilters(rawFilters, locale) {
  if (!Array.isArray(rawFilters) || !rawFilters.length) return []
  const cleaned = []
  for (const item of rawFilters) {
    if (!item || typeof item !== 'object') continue
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : textFor(locale).allFiles
    const extensions = Array.isArray(item.extensions)
      ? item.extensions.filter(ext => typeof ext === 'string' && ext.trim()).map(ext => ext.trim().replace(/^\./, ''))
      : []
    if (extensions.length) cleaned.push({ name, extensions })
  }
  return cleaned
}

export function isSafeDialogEntryName(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..') return false
  return !/[\/\\:\x00-\x1f\x7f]/.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(name)
}

function pathForPlatform(platform) {
  return platform === 'win32' ? path.win32 : path.posix
}

function inferDialogPlatform(platform, ...samples) {
  if (platform) return platform
  for (const sample of samples) {
    if (typeof sample === 'string' && /^[A-Za-z]:[\\/]/.test(sample)) return 'win32'
  }
  return process.platform
}

export function resolveInitialDialogLocation({
  mode,
  defaultPath,
  homeDir = os.homedir(),
  exists = existsSync,
  isDirectory = location => lstatSync(location).isDirectory(),
  platform,
}) {
  const resolvedPlatform = inferDialogPlatform(platform, defaultPath, homeDir)
  const paths = pathForPlatform(resolvedPlatform)
  const fallbackRoot = resolvedPlatform === 'win32' ? 'C:\\' : '/'
  const safeHome = typeof homeDir === 'string' && homeDir && exists(homeDir) ? homeDir : fallbackRoot
  if (typeof defaultPath === 'string' && defaultPath.trim()) {
    const trimmed = defaultPath.trim()
    if (paths.isAbsolute(trimmed)) {
      if (mode === 'save') {
        const dir = paths.dirname(trimmed)
        return {
          initialDir: exists(dir) ? dir : safeHome,
          defaultFilename: paths.basename(trimmed),
        }
      }
      const parent = paths.dirname(trimmed)
      let directory = exists(trimmed)
      if (directory) {
        try { directory = isDirectory(trimmed) } catch { directory = false }
      }
      return { initialDir: directory ? trimmed : (exists(parent) ? parent : safeHome), defaultFilename: '' }
    }
    if (mode === 'save') {
      return { initialDir: safeHome, defaultFilename: paths.basename(trimmed) }
    }
  }
  return { initialDir: safeHome, defaultFilename: '' }
}

export function buildSidebarPlaces({
  homeDir = os.homedir(),
  locale = 'zh-CN',
  exists = existsSync,
  platform,
}) {
  const resolvedPlatform = inferDialogPlatform(platform, homeDir)
  const t = textFor(locale)
  const paths = pathForPlatform(resolvedPlatform)
  const seen = new Set()
  const places = []
  const push = (label, target) => {
    if (!target || seen.has(target) || !exists(target)) return
    seen.add(target)
    places.push({ label, path: target })
  }
  push(t.home, homeDir)
  if (homeDir) {
    push(t.desktop, paths.join(homeDir, 'Desktop'))
    push(t.documents, paths.join(homeDir, 'Documents'))
    push(t.downloads, paths.join(homeDir, 'Downloads'))
  }
  if (resolvedPlatform === 'win32') {
    for (let code = 65; code <= 90; code += 1) {
      const drive = `${String.fromCharCode(code)}:\\`
      push(drive, drive)
    }
  } else {
    push(t.workspace, '/workspace')
    push(t.root, '/')
  }
  return places
}

export async function listDialogDirectory(targetPath) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\0')) {
    return { ok: false, error: 'INVALID_PATH' }
  }
  let dir
  try {
    dir = await realpath(targetPath)
    const dirStat = await stat(dir)
    if (!dirStat.isDirectory()) return { ok: false, error: 'NOT_A_DIRECTORY' }
  } catch {
    return { ok: false, error: 'UNREADABLE' }
  }
  let names
  try {
    names = await readdir(dir)
  } catch {
    return { ok: false, error: 'UNREADABLE' }
  }
  // Bounded concurrent stats instead of one serial round trip per entry. Each
  // result keeps its readdir index so the sorted listing stays identical.
  const STAT_CONCURRENCY = 8
  const found = new Array(names.length)
  let nextName = 0
  const statWorker = async () => {
    while (nextName < names.length) {
      const index = nextName++
      const name = names[index]
      const full = path.join(dir, name)
      try {
        const info = await lstat(full)
        const isDirectory = info.isDirectory()
        if (!isDirectory && !info.isFile()) continue
        found[index] = {
          name,
          path: full,
          isDirectory,
          size: isDirectory ? -1 : info.size,
          mtimeMs: info.mtimeMs,
          ext: isDirectory ? '' : path.extname(name).replace(/^\./, ''),
        }
      } catch {
        // Skip broken symlinks or unreadable entries without failing the whole folder.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, names.length) }, statWorker))
  const entries = found.filter(Boolean)
  entries.sort((left, right) => {
    if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
  })
  return { ok: true, dir, parentDir: path.dirname(dir), entries }
}

export function resolveSaveTargetFilename(filename, extensions = []) {
  if (typeof filename !== 'string' || /[\x00-\x1f\x7f]/.test(filename)) return null
  const cleaned = filename.trim()
  if (!isSafeDialogEntryName(cleaned)) return null
  if (!Array.isArray(extensions)) return null
  if (extensions.length === 1 && extensions[0] === '*') return cleaned
  const usable = []
  for (const ext of extensions) {
    if (typeof ext !== 'string' || !/^\.?[a-z0-9][a-z0-9+_-]*(?:\.[a-z0-9][a-z0-9+_-]*)*$/i.test(ext)) return null
    usable.push(ext.replace(/^\./, '').toLowerCase())
  }
  if (!usable.length) return cleaned
  const lower = cleaned.toLowerCase()
  const matched = usable.find(ext => lower.endsWith(`.${ext}`))
  if (matched) {
    const suffix = `.${matched}`
    let next = cleaned
    while (next.toLowerCase().endsWith(`${suffix}${suffix}`)) next = next.slice(0, -suffix.length)
    return next
  }
  const svgExt = usable.find(ext => ext === 'svg' || ext === 'svgz')
  if (svgExt && /\.svgz?$/i.test(cleaned)) {
    let stem = cleaned
    while (/\.svgz?$/i.test(stem)) stem = stem.replace(/\.svgz?$/i, '')
    return stem ? `${stem}.${svgExt}` : cleaned
  }
  return `${cleaned}.${usable[0]}`
}

export function computeEmbeddedDialogBounds(parentWindow) {
  const raw = parentWindow?.getContentSize?.()
  const parentW = Array.isArray(raw) && Number.isFinite(raw[0]) && raw[0] > 0 ? raw[0] : 1024
  const parentH = Array.isArray(raw) && Number.isFinite(raw[1]) && raw[1] > 0 ? raw[1] : 720
  const margin = parentW < 640 || parentH < 480 ? 12 : 32
  const maxW = Math.max(280, parentW - margin * 2)
  const maxH = Math.max(240, parentH - margin * 2)
  const width = Math.min(780, maxW)
  const height = Math.min(540, maxH)
  return {
    x: Math.max(0, Math.round((parentW - width) / 2)),
    y: Math.max(0, Math.round((parentH - height) / 2)),
    width: Math.round(width),
    height: Math.round(height),
  }
}

export function createLinuxDialogFacade({
  dialog,
  BrowserWindow,
  WebContentsView,
  session,
  ipcMain,
  nativeTheme,
  getLocale = () => 'zh-CN',
  getHomeDir = () => os.homedir(),
  platform = process.platform,
  preload = path.join(here, 'linux-file-dialog-preload.cjs'),
  forceAppDialog = false,
  onRendererGone,
}) {
  const nativeShowOpenDialog = dialog?.showOpenDialog
  const nativeShowSaveDialog = dialog?.showSaveDialog
  // Electron's native dialog methods can be re-wrapped on property access
  // (a fresh [native code] function each read), so identity alone would send
  // every Linux save/open to the OS file picker. Electron 44 also exposes the
  // dialog module as plain JS wrappers around its linked binding
  // (`function showSaveDialog(window, options) { ... return saveDialog(...) }`
  // or a delegating `<binding>.showSaveDialog(...)` call); a host getter can
  // recreate those wrappers on every read. Recognize built-in wrapper sources
  // for the requested dialog kind as well. An explicit plain JS replacement
  // (tests or a host override) keeps its own source and still receives the
  // request instead of the app dialog.
  function isNativeDialogMethod(value, nativeValue, kind) {
    if (value === nativeValue) return true
    if (typeof value !== 'function') return false
    const source = Function.prototype.toString.call(value)
    if (/\[native code\]/.test(source)) return true
    return kind === 'save'
      ? /\bsaveDialog\s*\(|\.\s*showSaveDialog\s*\(/.test(source)
      : /\bopenDialog\s*\(|\.\s*showOpenDialog\s*\(/.test(source)
  }
  let partition
  let active = null
  let queue = Promise.resolve()
  let ipcRegistered = false

  function configureSession() {
    if (partition) return partition
    const isolated = session.fromPartition('design-linux-dialog')
    isolated.setPermissionCheckHandler?.(() => false)
    isolated.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false))
    isolated.on?.('will-download', event => event.preventDefault())
    isolated.webRequest?.onBeforeRequest?.((request, callback) => {
      const allowed = request.url === DIALOG_HTML_URL || request.url === DIALOG_CSS_URL || request.url === DIALOG_JS_URL
      callback({ cancel: !allowed })
    })
    isolated.protocol?.handle?.('design-app', async request => {
      if (request.method !== 'GET') return new Response(null, { status: 403 })
      let body
      let contentType
      if (request.url === DIALOG_HTML_URL) { body = DIALOG_HTML; contentType = 'text/html; charset=utf-8' }
      else if (request.url === DIALOG_CSS_URL) { body = DIALOG_CSS; contentType = 'text/css; charset=utf-8' }
      else if (request.url === DIALOG_JS_URL) { body = DIALOG_JS; contentType = 'text/javascript; charset=utf-8' }
      else return new Response(null, { status: 403 })
      const bytes = Buffer.from(body, 'utf8')
      return new Response(bytes, {
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(bytes.byteLength),
          'Content-Security-Policy': DIALOG_CSP,
          'X-Content-Type-Options': 'nosniff',
        },
      })
    })
    partition = isolated
    return isolated
  }

  function assertDialogSender(event) {
    const state = active
    if (!state || state.isDisposed() || event.sender !== state.webContents ||
        !event.senderFrame || event.senderFrame !== state.webContents.mainFrame ||
        event.senderFrame.url !== DIALOG_HTML_URL) {
      throw new Error('Unauthorized dialog sender')
    }
    return state
  }

  function finishActive(result) {
    const state = active
    if (!state) return
    active = null
    state.cleanup?.()
    state.dispose()
    state.resolve(result)
  }

  function ensureIpcRegistered() {
    if (ipcRegistered) return
    ipcRegistered = true
    ipcMain.handle('design-linux-dialog:init', event => {
      const state = assertDialogSender(event)
      return state.initPayload
    })
    ipcMain.handle('design-linux-dialog:list', async (event, targetPath) => {
      const state = assertDialogSender(event)
      const res = await listDialogDirectory(targetPath)
      if (active === state && !state.isDisposed()) state.raise?.()
      if (!res.ok) return { ok: false, error: state.text.unreadableDir }
      return res
    })
    ipcMain.handle('design-linux-dialog:mkdir', async (event, payload) => {
      const state = assertDialogSender(event)
      if (!state.initPayload.allowCreateDirectory) return { ok: false, error: state.text.folderExists }
      const parentPath = payload?.parentPath
      const name = typeof payload?.name === 'string' ? payload.name.trim() : ''
      if (typeof parentPath !== 'string' || !path.isAbsolute(parentPath) || !isSafeDialogEntryName(name)) {
        return { ok: false, error: state.text.invalidName }
      }
      try {
        const resolvedParent = await realpath(parentPath)
        const target = path.join(resolvedParent, name)
        if (path.dirname(target) !== resolvedParent) return { ok: false, error: state.text.invalidName }
        await mkdir(target, { recursive: false })
        return { ok: true, path: target }
      } catch {
        return { ok: false, error: state.text.folderExists }
      }
    })
    ipcMain.handle('design-linux-dialog:confirm', async (event, payload) => {
      const state = assertDialogSender(event)
      if (state.mode === 'save') {
        const previous = state.overwrite
        state.overwrite = undefined
        const attempt = ++state.attempt
        const dir = payload?.dir
        if (typeof dir !== 'string' || !path.isAbsolute(dir) || dir.includes('\0')) {
          return { ok: false, error: state.text.invalidPath }
        }
        // The renderer may select an offered filter, never supply its own suffix.
        const { filters } = state.initPayload
        const requested = payload?.extensions ?? filters[0]?.extensions ?? []
        const offered = filters.length ? filters : [{ extensions: [] }]
        const selected = Array.isArray(requested) && offered.find(({ extensions }) =>
          extensions.length === requested.length && extensions.every((ext, i) => ext === requested[i]))
        if (!selected) return { ok: false, error: state.text.invalidName }
        const finalName = resolveSaveTargetFilename(payload?.filename, selected.extensions)
        if (!finalName) return { ok: false, error: state.text.invalidName }
        let resolvedDir
        try {
          resolvedDir = await realpath(dir)
          if (!(await stat(resolvedDir)).isDirectory()) return { ok: false, error: state.text.invalidPath }
        } catch {
          return { ok: false, error: state.text.invalidPath }
        }
        const targetPath = path.join(resolvedDir, finalName)
        if (path.dirname(targetPath) !== resolvedDir) return { ok: false, error: state.text.invalidPath }
        let existing
        try {
          existing = await lstat(targetPath, { bigint: true })
          if (!existing.isFile() || existing.isSymbolicLink()) return { ok: false, error: state.text.invalidPath }
        } catch (error) {
          if (error?.code !== 'ENOENT') return { ok: false, error: state.text.invalidPath }
        }
        // The user can close the dialog while realpath/stat are pending.
        // A reply from the retired window must never resolve a later picker.
        if (active !== state || state.attempt !== attempt) return { ok: false, error: state.text.invalidPath }
        if (existing) {
          const confirmed = payload.forceOverwrite === true && previous?.path === targetPath &&
            previous.dev === existing.dev && previous.ino === existing.ino && previous.ctimeNs === existing.ctimeNs
          if (!confirmed) {
            state.overwrite = { path: targetPath, dev: existing.dev, ino: existing.ino, ctimeNs: existing.ctimeNs }
            return { ok: false, needsOverwrite: true, targetPath, displayName: finalName }
          }
        } else if (payload.forceOverwrite) {
          return { ok: false, error: state.text.invalidPath }
        }
        finishActive({ canceled: false, filePath: targetPath })
        return { ok: true }
      }
      const rawPaths = Array.isArray(payload?.paths) ? payload.paths : []
      const paths = rawPaths.filter(item => typeof item === 'string' && path.isAbsolute(item) && !item.includes('\0'))
      if (!paths.length || paths.length !== rawPaths.length) return { ok: false, error: state.text.invalidPath }
      const { multi, directoryOnly, filters } = state.initPayload
      const invalid = { ok: false, error: state.text.invalidPath }
      if (!multi && paths.length !== 1) return invalid
      const attempt = ++state.attempt
      try {
        for (const target of paths) {
          const info = await lstat(target)
          if (active !== state || state.attempt !== attempt) return invalid
          if (directoryOnly ? !info.isDirectory() : !info.isFile()) return invalid
          if (!directoryOnly && filters.length && !filters.some(({ extensions }) =>
            extensions.some(ext => ext === '*' || target.toLowerCase().endsWith('.' + ext.toLowerCase())))) return invalid
        }
      } catch {
        return invalid
      }
      finishActive({ canceled: false, filePaths: paths })
      return { ok: true }
    })
    ipcMain.handle('design-linux-dialog:cancel', event => {
      const state = assertDialogSender(event)
      finishActive(state.mode === 'save' ? { canceled: true } : { canceled: true, filePaths: [] })
      return { ok: true }
    })
  }

  function runAppDialog(mode, parent, options) {
    const task = () => new Promise(resolve => {
      ensureIpcRegistered()
      const locale = getLocale() === 'en' ? 'en' : 'zh-CN'
      const text = textFor(locale)
      const properties = Array.isArray(options?.properties) ? options.properties : []
      const directoryOnly = mode === 'open' && properties.includes('openDirectory') && !properties.includes('openFile')
      const multi = mode === 'open' && properties.includes('multiSelections')
      const allowCreateDirectory = mode === 'save' || properties.includes('createDirectory')
      const homeDir = getHomeDir()
      const { initialDir, defaultFilename } = resolveInitialDialogLocation({
        mode,
        defaultPath: options?.defaultPath,
        homeDir,
        platform,
      })
      const filters = normalizeFilters(options?.filters, locale)
      const title = typeof options?.title === 'string' && options.title.trim()
        ? options.title.trim()
        : mode === 'save'
          ? text.saveTitle
          : directoryOnly ? text.openDirTitle : text.openTitle
      const buttonLabel = typeof options?.buttonLabel === 'string' && options.buttonLabel.trim()
        ? options.buttonLabel.trim()
        : mode === 'save'
          ? text.save
          : directoryOnly ? text.selectFolder : text.open
      const dark = nativeTheme?.shouldUseDarkColors === true
      const hasParent = !!parent && !parent.isDestroyed?.()
      const canEmbed = hasParent &&
        platform === 'linux' && typeof WebContentsView === 'function' &&
        typeof parent.contentView?.addChildView === 'function' &&
        typeof parent.contentView?.removeChildView === 'function' &&
        typeof parent.getContentSize === 'function'
      const dialogWebPreferences = {
        session: configureSession(),
        preload,
        sandbox: true,
        contextIsolation: true,
        webSecurity: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        navigateOnDragDrop: false,
        devTools: false,
        v8CacheOptions: 'bypassHeatCheck',
      }
      const cancelResult = mode === 'save' ? { canceled: true } : { canceled: true, filePaths: [] }
      const notifyParentModal = activeState => {
        if (!hasParent || parent.isDestroyed?.()) return
        try {
          parent.webContents?.send?.('design-desktop:file-dialog-state', { active: activeState })
        } catch {}
      }
      const initPayload = {
        mode,
        locale,
        platform,
        pathSeparator: platform === 'win32' ? '\\' : '/',
        dark,
        embedded: canEmbed,
        title,
        buttonLabel,
        directoryOnly,
        multi,
        allowCreateDirectory,
        initialDir,
        defaultFilename,
        filters,
        places: buildSidebarPlaces({ homeDir, locale, platform }),
        text,
      }
      let state
      let contents
      if (canEmbed) {
        const view = new WebContentsView({ webPreferences: dialogWebPreferences })
        view.setBackgroundColor?.(dark ? '#1c1d21' : '#f7f7f8')
        view.setBorderRadius?.(12)
        view.setVisible?.(false)
        contents = view.webContents
        const syncBounds = () => {
          if (active !== state || parent.isDestroyed?.() || contents.isDestroyed?.()) return
          view.setBounds?.(computeEmbeddedDialogBounds(parent))
        }
        const focusEmbedded = () => {
          if (active === state && !contents.isDestroyed?.()) contents.focus?.()
        }
        const onParentClosed = () => {
          if (active === state) finishActive(cancelResult)
        }
        const onParentInput = (event, input) => {
          if (active !== state || contents.isDestroyed?.()) return
          if (input?.type === 'keyDown') {
            event.preventDefault?.()
            if (input.key === 'Escape') {
              finishActive(cancelResult)
              return
            }
            contents.focus?.()
          } else if (input?.type === 'mouseDown') {
            contents.focus?.()
          }
        }
        const resizeEvents = ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']
        for (const ev of resizeEvents) parent.on?.(ev, syncBounds)
        parent.on?.('focus', focusEmbedded)
        parent.on?.('closed', onParentClosed)
        parent.webContents?.on?.('before-input-event', onParentInput)
        state = {
          attempt: 0,
          mode,
          embedded: true,
          view,
          webContents: contents,
          text,
          resolve,
          initPayload,
          isDisposed: () => contents.isDestroyed?.() === true || parent.isDestroyed?.() === true,
          raise: () => focusEmbedded(),
          cleanup: () => {
            for (const ev of resizeEvents) {
              parent.removeListener?.(ev, syncBounds)
              parent.off?.(ev, syncBounds)
            }
            parent.removeListener?.('focus', focusEmbedded)
            parent.off?.('focus', focusEmbedded)
            parent.removeListener?.('closed', onParentClosed)
            parent.off?.('closed', onParentClosed)
            parent.webContents?.removeListener?.('before-input-event', onParentInput)
            parent.webContents?.off?.('before-input-event', onParentInput)
            notifyParentModal(false)
          },
          dispose: () => {
            try {
              if (!parent.isDestroyed?.()) parent.contentView.removeChildView(view)
            } catch {}
            try {
              if (!contents.isDestroyed?.()) contents.close?.()
            } catch {}
            try {
              if (!parent.isDestroyed?.()) parent.webContents?.focus?.()
            } catch {}
          },
        }
        active = state
        notifyParentModal(true)
        parent.contentView.addChildView(view)
        view.setBounds?.(computeEmbeddedDialogBounds(parent))
        contents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
        contents.setIgnoreMenuShortcuts?.(true)
        for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
          contents.on?.(name, event => event.preventDefault())
        }
        contents.on?.('render-process-gone', (_event, details) => { onRendererGone?.('file-dialog', details); if (active === state) finishActive(cancelResult) })
        contents.on?.('destroyed', () => { if (active === state) finishActive(cancelResult) })
        Promise.resolve(contents.loadURL(DIALOG_HTML_URL)).then(() => {
          if (active === state && !state.isDisposed()) {
            syncBounds()
            view.setVisible?.(true)
            contents.focus?.()
          }
        }).catch(() => {
          if (active === state) finishActive(cancelResult)
        })
        return
      }
      const child = new BrowserWindow({
        width: 780,
        height: 540,
        minWidth: 560,
        minHeight: 400,
        show: false,
        frame: false,
        autoHideMenuBar: true,
        modal: hasParent,
        ...(hasParent ? { parent } : {}),
        title,
        backgroundColor: dark ? '#1c1d21' : '#f7f7f8',
        webPreferences: dialogWebPreferences,
      })
      child.setMenuBarVisibility?.(false)
      contents = child.webContents
      const raiseChild = () => {
        if (active === state && !child.isDestroyed?.()) {
          child.moveTop?.()
          child.focus?.()
        }
      }
      state = {
        attempt: 0,
        mode,
        embedded: false,
        child,
        webContents: contents,
        text,
        resolve,
        initPayload,
        isDisposed: () => child.isDestroyed?.() === true,
        raise: () => { if (!child.isDestroyed?.()) child.moveTop?.() },
        cleanup: () => {
          if (hasParent && typeof parent.on === 'function') {
            parent.removeListener?.('focus', raiseChild)
            parent.off?.('focus', raiseChild)
          }
          notifyParentModal(false)
        },
        dispose: () => {
          if (!child.isDestroyed?.()) child.destroy()
        },
      }
      if (hasParent && typeof parent.on === 'function') parent.on('focus', raiseChild)
      active = state
      notifyParentModal(true)
      contents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
      contents.setIgnoreMenuShortcuts?.(true)
      for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
        contents.on?.(name, event => event.preventDefault())
      }
      child.on?.('closed', () => { if (active === state) finishActive(cancelResult) })
      contents.on?.('render-process-gone', (_event, details) => { onRendererGone?.('file-dialog', details); if (active === state) finishActive(cancelResult) })
      Promise.resolve(child.loadURL(DIALOG_HTML_URL)).then(() => {
        if (active === state && !child.isDestroyed?.()) {
          child.show?.()
          child.moveTop?.()
          child.focus?.()
        }
      }).catch(() => {
        if (active === state) finishActive(cancelResult)
      })
    })
    const next = queue.then(task, task)
    queue = next.then(() => undefined, () => undefined)
    return next
  }

  function shouldUseAppDialog(kind) {
    if (platform !== 'linux' && platform !== 'darwin' && platform !== 'win32') return false
    if ((typeof BrowserWindow !== 'function' && typeof WebContentsView !== 'function') || !session?.fromPartition || !ipcMain?.handle) return false
    if (forceAppDialog) return true
    if (!process.versions?.electron) return false
    if (kind === 'open') return isNativeDialogMethod(dialog?.showOpenDialog, nativeShowOpenDialog, 'open')
    return isNativeDialogMethod(dialog?.showSaveDialog, nativeShowSaveDialog, 'save')
  }

  return new Proxy(dialog, {
    get(target, prop, receiver) {
      if (prop === 'isAppDialogActive') {
        return (kind = 'save') => shouldUseAppDialog(kind)
      }
      if (prop === 'showOpenDialog') {
        return (winOrOptions, maybeOptions) => {
          if (!shouldUseAppDialog('open')) {
            return maybeOptions === undefined ? target.showOpenDialog(winOrOptions) : target.showOpenDialog(winOrOptions, maybeOptions)
          }
          const { parent, options } = normalizeDialogArgs(winOrOptions, maybeOptions)
          return runAppDialog('open', parent, options)
        }
      }
      if (prop === 'showSaveDialog') {
        return (winOrOptions, maybeOptions) => {
          if (!shouldUseAppDialog('save')) {
            return maybeOptions === undefined ? target.showSaveDialog(winOrOptions) : target.showSaveDialog(winOrOptions, maybeOptions)
          }
          const { parent, options } = normalizeDialogArgs(winOrOptions, maybeOptions)
          return runAppDialog('save', parent, options)
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
