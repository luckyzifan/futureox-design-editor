// Owned local smoke mode runner; no remote debugger, renderer IPC hooks, or sandbox override.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function runDesktopSmoke({ app, window, backend, smokeProtocolFailures, onFinish }) {
  const report = await window.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 30000;
    const ready = () => !!document.querySelector('.app-shell[data-desktop-ready="true"]');
    const home = () => !!document.querySelector('.local-home');
    const homeAlerts = () => [...document.querySelectorAll('.local-home [role="alert"], .local-home-error')]
      .map(el => el.textContent?.trim() || '').filter(Boolean);
    const surface = () => document.querySelector('.kernel-presentation[data-presentation-ready="true"][data-presentation-backend="cpu"] canvas.kernel-surface[data-renderer="cpu"]');
    let requestedNewDesign = false;
    while ((!ready() || home() || !surface()) && Date.now() < deadline) {
      if (homeAlerts().length) break;
      if (ready() && home() && !requestedNewDesign) {
        const button = document.querySelector('button[data-testid="home-new-design"]:enabled');
        if (button) {
          requestedNewDesign = true;
          button.click();
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const frame = surface();
    return { url: location.href, bridge: window.coreDesktop?.version,
      crossOriginIsolated: globalThis.crossOriginIsolated,
      sharedCancellation: typeof SharedArrayBuffer === 'function' && typeof Atomics.waitAsync === 'function',
      node: typeof window.require, process: typeof window.process,
      ready: ready(), home: home(), homeAlerts: homeAlerts(), requestedNewDesign, presentationReady: !!frame,
      text: document.body.innerText.slice(0, 1000), canvas: document.querySelectorAll('canvas').length,
      renderBackend: frame?.dataset.renderer, renderMs: Number(frame?.dataset.renderMs) };
  })()`)
  const preferences = window.webContents.getLastWebPreferences()
  const health = await backend.request('health')
  report.protocolFailures = smokeProtocolFailures
  report.preferences = {
    sandbox: preferences.sandbox,
    contextIsolation: preferences.contextIsolation,
    nodeIntegration: preferences.nodeIntegration,
    webSecurity: preferences.webSecurity,
  }
  report.backendProtocol = health.protocolVersion
  if (
    report.bridge !== 1 ||
    !report.crossOriginIsolated ||
    !report.sharedCancellation ||
    report.node !== 'undefined' ||
    report.process !== 'undefined' ||
    smokeProtocolFailures !== 0 ||
    report.homeAlerts.length !== 0 ||
    !report.ready ||
    report.home ||
    !report.requestedNewDesign ||
    !report.presentationReady ||
    report.canvas < 1 ||
    report.renderBackend !== 'cpu' ||
    !Number.isFinite(report.renderMs) ||
    !preferences.sandbox ||
    !preferences.contextIsolation ||
    preferences.nodeIntegration ||
    !preferences.webSecurity ||
    health.protocolVersion !== 1
  ) {
    console.error(`DESKTOP_SMOKE_FAILED ${JSON.stringify(report)}`)
    throw new Error('Desktop smoke editor readiness or isolation failed')
  }
  const screenshot = path.join(app.getPath('userData'), 'desktop-smoke.png')
  await writeFile(screenshot, (await window.webContents.capturePage()).toPNG())
  report.screenshot = screenshot
  console.log(`DESKTOP_SMOKE ${JSON.stringify(report)}`)
  onFinish()
}
