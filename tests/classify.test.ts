import { describe, expect, it } from 'vitest';
import { checkPage } from '../src/engine/classify';

const base = 'https://site.test/page';
const long = 'Real listing text about a roofing job. '.repeat(12);

describe('content check', () => {
  it('accepts a page with real text', () => {
    expect(checkPage(200, `<html><body><h1>Jobs</h1><p>${long}</p></body></html>`, base).readable).toBe(true);
  });

  it('treats an app shell as empty and picks up its JSON alternate', () => {
    const r = checkPage(200, '<html><head><link rel="alternate" type="application/json" href="/api/items.json"></head><body><div id="root"></div><script>x()</script></body></html>', base);
    expect(r).toMatchObject({ readable: false, reason: 'empty_shell', looksScripted: true, jsonUrl: 'https://site.test/api/items.json' });
  });

  it('recognises blocking, challenges, logins, cookie walls and missing pages', () => {
    expect(checkPage(403, '<h1>Access denied</h1>', base).reason).toBe('blocked');
    expect(checkPage(429, 'slow down', base).reason).toBe('blocked');
    expect(checkPage(200, '<div class="cf-chl-widget">Verify you are human</div>', base).reason).toBe('captcha');
    expect(checkPage(200, '<form><input name="email"><input type="password"></form>', base).reason).toBe('login_wall');
    expect(checkPage(200, '<div>We value your privacy. Accept all cookies</div>', base).reason).toBe('consent_wall');
    expect(checkPage(404, '<h1>Not found</h1>', base).reason).toBe('not_found');
    expect(checkPage(503, 'down', base).reason).toBe('server_error');
  });

  it('does not count script or style text as content', () => {
    const r = checkPage(200, `<html><body><script>var x = "${long}";</script><style>.a{}</style><p>hi</p></body></html>`, base);
    expect(r).toMatchObject({ readable: false, reason: 'empty_shell' });
  });

  it('does not mistake a long page that mentions signing in for a login wall', () => {
    expect(checkPage(200, `<p>${long}</p><p>Sign in to continue reading more.</p><p>${long}</p>`, base).readable).toBe(true);
  });
});
