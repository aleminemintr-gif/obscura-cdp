import { CDPClient, waitForEvent } from './cdp.js';

/**
 * Render one page: navigate, wait, then return the DOM, the title and a PNG.
 * Every step is a CDP command, so this works against any Chrome-compatible
 * browser, including Obscura.
 */
export async function renderPage(manager, options = {}) {
  const {
    url,
    waitMs = 0,
    waitForSelector = null,
    screenshot = false,
    fullPage = false,
    viewport = { width: 1280, height: 800 },
    timeoutMs = 20000,
  } = options;
  if (!url) throw new Error('render needs a url');
  const started = Date.now();
  const timings = {};
  const page = await manager.newPage('about:blank');
  timings.open_ms = Date.now() - started;
  let client = null;
  try {
    client = await CDPClient.connect(page.webSocketDebuggerUrl, { connectTimeoutMs: 10000 });
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const loaded = waitForEvent(client, 'Page.loadEventFired', timeoutMs).catch(() => null);
    const navStart = Date.now();
    const navigation = await client.send('Page.navigate', { url }, { timeoutMs });
    if (navigation.errorText) throw new Error(`navigation failed: ${navigation.errorText}`);
    await loaded;
    timings.load_ms = Date.now() - navStart;

    if (waitForSelector) {
      const selectorStart = Date.now();
      await waitForSelectorOnPage(client, waitForSelector, timeoutMs);
      timings.selector_ms = Date.now() - selectorStart;
    }
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(waitMs, timeoutMs)));
      timings.wait_ms = waitMs;
    }

    const evaluated = await client.send('Runtime.evaluate', {
      expression:
        'JSON.stringify({title: document.title, html: document.documentElement.outerHTML, ' +
        'url: location.href, status: (window.performance.getEntriesByType("navigation")[0]||{}).responseStatus || 0})',
      returnByValue: true,
    });
    const pageData = JSON.parse(evaluated.result.value);
    timings.evaluate_ms = Date.now() - navStart - (timings.load_ms || 0);

    let image = null;
    if (screenshot) {
      const shotStart = Date.now();
      const params = { format: 'png' };
      if (fullPage) {
        const metrics = await client.send('Page.getLayoutMetrics');
        const size = metrics.cssContentSize || metrics.contentSize;
        params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 };
        params.captureBeyondViewport = true;
      }
      const shot = await client.send('Page.captureScreenshot', params, { timeoutMs });
      image = shot.data;
      timings.screenshot_ms = Date.now() - shotStart;
    }

    return {
      url: pageData.url,
      status: pageData.status,
      title: pageData.title,
      html: pageData.html,
      screenshot_png_base64: image,
      timings: { ...timings, total_ms: Date.now() - started },
      browser: manager.describe ? manager.describe() : null,
    };
  } finally {
    if (client) client.close();
    await manager.closePage(page.id);
  }
}

async function waitForSelectorOnPage(client, selector, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const expression = `!!document.querySelector(${JSON.stringify(selector)})`;
  while (Date.now() < deadline) {
    const result = await client.send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.result && result.result.value === true) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`selector ${selector} did not appear within ${timeoutMs} ms`);
}
