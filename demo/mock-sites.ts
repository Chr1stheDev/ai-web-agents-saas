import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Six small local websites, each on its own port so each one is its own domain. Together they
 * cover the cases the agents meet on the real web. Every company and request here is invented.
 */

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

const DIRECTORY = [
  { name: 'Hillside Clinic needs commercial roofing repair', description: 'Flat roof leaking over two wings, 18,000 sq ft. Quotes wanted this month.', city: 'Austin', posted: 1 },
  { name: 'Warehouse re-roof, 40,000 sq ft', description: 'Commercial roofing replacement for a logistics warehouse. TPO preferred.', city: 'Round Rock', posted: 3 },
  { name: 'Office fit-out, interior painting', description: 'Painting and drywall for a three floor office.', city: 'Austin', posted: 2 },
  { name: 'School gutter cleaning', description: 'Seasonal gutter cleaning for an elementary school.', city: 'Dallas', posted: 5 },
  { name: 'Retail strip commercial roofing inspection', description: 'Annual roof inspection and minor repairs for six retail units.', city: 'Austin', posted: 40 },
];

const BOARD = [
  { title: 'Commercial roofing bid: medical office park', summary: 'Three buildings, metal roof restoration, Austin area.', city: 'Austin', posted_at: daysAgo(0), url: '/requests/101' },
  { title: 'Residential roof shingle repair', summary: 'Single family home, a few missing shingles. Residential roofing.', city: 'Austin', posted_at: daysAgo(2), url: '/requests/102' },
  { title: 'Hotel roof coating, 22,000 sq ft', summary: 'Commercial roofing coating job before summer.', city: 'San Marcos', posted_at: daysAgo(4), url: '/requests/103' },
  { title: 'Parking lot striping', summary: 'Line painting for a 200 space lot.', city: 'Austin', posted_at: daysAgo(1), url: '/requests/104' },
];

const SCRIPTED = [
  { title: 'Data center commercial roofing upgrade', text: 'Roof replacement with insulation upgrade, strict schedule.', city: 'Austin', days: 2 },
  { title: 'Church roof leak after storm', text: 'Urgent repair, commercial roofing contractor needed.', city: 'Pflugerville', days: 0 },
  { title: 'Fence installation', text: 'Wooden fence, 300 ft.', city: 'Austin', days: 1 },
];

const MEMBERS = [
  { title: 'Private tender: university campus commercial roofing', text: 'Invited contractors only. Four buildings, 2027 budget approved.', city: 'Austin', days: 1 },
  { title: 'Private tender: municipal pool house roof', text: 'Small commercial roofing job, city procurement.', city: 'Austin', days: 6 },
];

function page(title: string, body: string, head = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}
<style>body{font-family:system-ui,sans-serif;margin:32px;background:#f7f7fa;color:#1d1d29}
article,.card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:14px 18px;margin:12px 0}
h1{margin-top:0}.location{color:#5b5bd6;font-weight:600}</style></head><body>${body}</body></html>`;
}

const handlers = {
  // Server-rendered listing with schema.org JSON-LD. The plain HTTP rung reads it.
  directory: (_req, res) => {
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      itemListElement: DIRECTORY.map((d, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: { '@type': 'Demand', name: d.name, description: d.description, areaServed: d.city, address: { addressLocality: d.city }, datePosted: daysAgo(d.posted), url: `/r/${i + 1}` },
      })),
    };
    const cards = DIRECTORY.map((d, i) => `<article><h2><a href="/r/${i + 1}">${d.name}</a></h2><p>${d.description}</p><p class="location">${d.city}</p><time datetime="${daysAgo(d.posted)}">${daysAgo(d.posted)}</time></article>`).join('');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page('Contractor requests directory', `<h1>Open requests for contractors</h1>${cards}`, `<script type="application/ld+json">${JSON.stringify(ld)}</script>`));
  },

  // App shell: no content in the HTML, but it declares the JSON it loads. The feed rung reads that.
  board: (req, res) => {
    if (req.url?.startsWith('/api/requests.json')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: BOARD }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page('Bid board', '<div id="root"></div><script>fetch("/api/requests.json").then(r=>r.json()).then(d=>{document.getElementById("root").innerHTML=d.items.map(i=>`<div class="card"><h2>${i.title}</h2><p>${i.summary}</p><p class="location">${i.city}</p></div>`).join("")})</script>', '<link rel="alternate" type="application/json" href="/api/requests.json">'));
  },

  // Content exists only after JavaScript runs, and there is no JSON alternate. Needs the browser rung.
  scripted: (_req, res) => {
    const data = JSON.stringify(SCRIPTED.map((s) => ({ ...s, date: daysAgo(s.days) })));
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page('Project leads', `<div id="app"></div><script>const d=${data};document.getElementById("app").innerHTML="<h1>New project leads</h1>"+d.map(i=>'<article data-item><h2>'+i.title+'</h2><p>'+i.text+'</p><p class="location">'+i.city+'</p><time datetime="'+i.date+'">'+i.date+'</time></article>').join("")</script>`));
  },

  // Bot protection that refuses every client, browsers included. Must be reported, never guessed.
  blocked: (_req, res) => {
    res.writeHead(403, { 'content-type': 'text/html' });
    res.end(page('Access denied', '<h1>Access denied</h1><p>Your request was blocked.</p>'));
  },

  // Content behind a login. Readable only with the customer's own connected session.
  members: (req, res) => {
    const loggedIn = /(?:^|;\s*)member_session=demo-member-token(?:;|$)/.test(req.headers.cookie ?? '');
    res.writeHead(200, { 'content-type': 'text/html' });
    if (!loggedIn) {
      res.end(page('Sign in', '<h1>Members only</h1><p>Sign in to view tenders.</p><form><input name="email"><input type="password" name="password"><button>Sign in</button></form>'));
      return;
    }
    const cards = MEMBERS.map((m) => `<article><h2>${m.title}</h2><p>${m.text}</p><p class="location">${m.city}</p><time datetime="${daysAgo(m.days)}">${daysAgo(m.days)}</time></article>`).join('');
    res.end(page('Members tenders', `<h1>Tenders for members</h1>${cards}`));
  },

  // A cookie wall in front of the content.
  consent: (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page('Welcome', '<div class="modal"><h2>We value your privacy</h2><p>Accept all cookies to continue.</p><button>Accept all cookies</button></div>'));
  },
} satisfies Record<string, http.RequestListener>;

export type SiteName = keyof typeof handlers;

export interface MockSites {
  urls: Record<SiteName, string>;
  /** Host (with port) of each site, used for connected sessions. */
  hosts: Record<SiteName, string>;
  close(): Promise<void>;
}

export async function startMockSites(): Promise<MockSites> {
  const servers: http.Server[] = [];
  const urls = {} as Record<SiteName, string>;
  const hosts = {} as Record<SiteName, string>;
  for (const [name, handler] of Object.entries(handlers) as Array<[SiteName, http.RequestListener]>) {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(server);
    hosts[name] = `127.0.0.1:${port}`;
    urls[name] = `http://127.0.0.1:${port}/`;
  }
  return {
    urls,
    hosts,
    close: () =>
      Promise.all(servers.map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }))).then(() => undefined),
  };
}
