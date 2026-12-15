import { chromium, type Browser, type BrowserContext } from 'playwright-core';

export interface StorageState {
  cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: 'Strict' | 'Lax' | 'None' }>;
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

export interface RenderedPage {
  status: number;
  html: string;
  finalUrl: string;
  screenshot: Buffer;
}

/**
 * One shared Chromium process. Every render gets a fresh context (cookies, storage and cache are
 * not shared), so one customer's session can never leak into another customer's request.
 */
export class BrowserPool {
  private browser: Promise<Browser> | null = null;

  constructor(private readonly executablePath = process.env.CHROMIUM_PATH || undefined) {}

  private launch(): Promise<Browser> {
    if (!this.browser) {
      // Chromium's sandbox cannot run as root or in some CI containers; everywhere else it stays on.
      const noSandbox = (typeof process.getuid === 'function' && process.getuid() === 0) || process.env.CHROMIUM_NO_SANDBOX === '1';
      this.browser = chromium.launch({
        headless: true,
        executablePath: this.executablePath,
        args: noSandbox ? ['--no-sandbox'] : [],
      });
    }
    return this.browser;
  }

  async render(url: string, opts: { storageState?: StorageState | null; timeoutMs?: number } = {}): Promise<RenderedPage> {
    const browser = await this.launch();
    const context: BrowserContext = await browser.newContext({
      storageState: opts.storageState ?? undefined,
      viewport: { width: 1280, height: 800 },
    });
    try {
      const page = await context.newPage();
      const response = await page.goto(url, { waitUntil: 'networkidle', timeout: opts.timeoutMs ?? 20_000 });
      const html = await page.content();
      const screenshot = await page.screenshot({ type: 'png' });
      return { status: response?.status() ?? 0, html, finalUrl: page.url(), screenshot };
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    if (this.browser) {
      const b = await this.browser.catch(() => null);
      this.browser = null;
      await b?.close();
    }
  }
}
