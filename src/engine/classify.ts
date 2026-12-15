import { parse } from 'node-html-parser';

export type Reason =
  | 'blocked'
  | 'captcha'
  | 'login_wall'
  | 'consent_wall'
  | 'empty_shell'
  | 'not_found'
  | 'server_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_feed'
  | 'cooldown'
  | 'budget_exhausted';

export interface PageCheck {
  readable: boolean;
  reason?: Reason;
  detail?: string;
  /** Visible text length after scripts and styles are removed. */
  textLength: number;
  /** A JSON alternate the page declares, resolved to an absolute URL. Cheaper than rendering. */
  jsonUrl?: string;
  /** True when the page is mostly script, so a browser may render real content. */
  looksScripted: boolean;
}

const CAPTCHA = /captcha|verify you are (a )?human|are you a robot|cf-chl|challenge-platform|hcaptcha|recaptcha/i;
const LOGIN_TEXT = /sign in to (continue|view)|log ?in to (continue|view)|members only|please (sign|log) ?in/i;
const CONSENT = /accept (all )?cookies|we value your privacy|cookie (preferences|consent)/i;
const BLOCK_TEXT = /access denied|request blocked|forbidden|unusual traffic/i;

export function visibleText(html: string): string {
  const root = parse(html, { blockTextElements: { script: false, style: false, noscript: false } });
  const body = root.querySelector('body') ?? root;
  return body.textContent.replace(/\s+/g, ' ').trim();
}

/**
 * Decides whether a fetched page really contains content. A 200 response is not enough:
 * an empty app shell, a consent wall, a login wall or a challenge page all count as not read.
 */
export function checkPage(status: number, html: string, baseUrl: string, minChars = 200): PageCheck {
  const root = parse(html);
  const text = visibleText(html);
  const scripts = root.querySelectorAll('script').length;
  const looksScripted = scripts > 0 || !!root.querySelector('#root, #app, #__next');
  const jsonHref = root.querySelector('link[rel="alternate"][type="application/json"]')?.getAttribute('href');
  const jsonUrl = jsonHref ? new URL(jsonHref, baseUrl).toString() : undefined;
  const base = { textLength: text.length, looksScripted, jsonUrl };

  if (status === 404 || status === 410) return { ...base, readable: false, reason: 'not_found', detail: `HTTP ${status}` };
  if (CAPTCHA.test(html)) return { ...base, readable: false, reason: 'captcha', detail: 'Challenge page detected' };
  if (status === 401) return { ...base, readable: false, reason: 'login_wall', detail: 'HTTP 401' };
  if (status === 403 || status === 429) {
    return { ...base, readable: false, reason: 'blocked', detail: `HTTP ${status}${BLOCK_TEXT.test(text) ? ', access denied page' : ''}` };
  }
  if (status >= 500) return { ...base, readable: false, reason: 'server_error', detail: `HTTP ${status}` };
  if (status >= 400) return { ...base, readable: false, reason: 'blocked', detail: `HTTP ${status}` };

  const hasPassword = !!root.querySelector('input[type="password"]');
  if ((hasPassword && text.length < 800) || (LOGIN_TEXT.test(text) && text.length < minChars * 2)) {
    return { ...base, readable: false, reason: 'login_wall', detail: 'Login form instead of content' };
  }
  if (CONSENT.test(text) && text.length < minChars * 2) {
    return { ...base, readable: false, reason: 'consent_wall', detail: 'Cookie consent wall' };
  }
  if (text.length < minChars && BLOCK_TEXT.test(text)) {
    return { ...base, readable: false, reason: 'blocked', detail: 'Access denied page' };
  }
  if (text.length < minChars) {
    return {
      ...base,
      readable: false,
      reason: 'empty_shell',
      detail: looksScripted ? `Only ${text.length} characters of text, content is rendered by script` : `Only ${text.length} characters of text`,
    };
  }
  return { ...base, readable: true };
}
