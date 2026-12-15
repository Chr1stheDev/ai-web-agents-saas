import { parse, type HTMLElement } from 'node-html-parser';

export interface Item {
  title: string;
  url?: string;
  text: string;
  location?: string;
  date?: string;
}

const clean = (s: unknown): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

function absolute(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href, base).toString();
  } catch {
    return undefined;
  }
}

function locationOf(v: any): string | undefined {
  if (!v) return undefined;
  if (typeof v === 'string') return clean(v);
  if (Array.isArray(v)) return locationOf(v[0]);
  return clean(v.addressLocality ?? v.address?.addressLocality ?? v.name ?? v.address) || undefined;
}

/** Flattens JSON-LD (@graph, ItemList) into the objects that carry a name. */
function jsonLdObjects(node: any, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    node.forEach((n) => jsonLdObjects(n, out));
    return out;
  }
  if (node['@graph']) jsonLdObjects(node['@graph'], out);
  if (node.itemListElement) jsonLdObjects(node.itemListElement.map((e: any) => e.item ?? e), out);
  if (node.name || node.title) out.push(node);
  return out;
}

function fromJsonObject(o: any, base: string): Item | null {
  const title = clean(o.name ?? o.title ?? o.headline);
  if (!title) return null;
  return {
    title,
    url: absolute(o.url ?? o.link ?? o.href, base),
    text: clean(o.description ?? o.summary ?? o.text ?? ''),
    location: locationOf(o.location ?? o.jobLocation ?? o.address ?? o.city),
    date: clean(o.datePosted ?? o.startDate ?? o.date ?? o.posted_at ?? o.publishedAt) || undefined,
  };
}

function fromCard(el: HTMLElement, base: string): Item | null {
  const heading = el.querySelector('h1, h2, h3, h4') ?? el.querySelector('a');
  const title = clean(heading?.textContent);
  if (!title) return null;
  const link = el.querySelector('a[href]')?.getAttribute('href');
  const paragraphs = el.querySelectorAll('p').map((p) => clean(p.textContent)).filter(Boolean);
  return {
    title,
    url: absolute(link, base),
    // Paragraphs joined with spaces; structuredText keeps block boundaries when there are none.
    text: paragraphs.length ? paragraphs.join(' ') : clean(el.structuredText.replace(title, '')),
    location: clean(el.querySelector('[data-location], .location')?.textContent) || undefined,
    date: el.querySelector('time[datetime]')?.getAttribute('datetime') ?? undefined,
  };
}

function dedupe(items: Item[]): Item[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const key = `${i.title.toLowerCase()}|${i.url ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Structured data first (JSON-LD), then repeated content cards. */
export function extractFromHtml(html: string, baseUrl: string): Item[] {
  const root = parse(html);
  const items: Item[] = [];
  for (const script of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      for (const o of jsonLdObjects(JSON.parse(script.textContent))) {
        const item = fromJsonObject(o, baseUrl);
        if (item) items.push(item);
      }
    } catch {
      // Malformed JSON-LD is common; ignore it and fall back to the visible cards.
    }
  }
  if (items.length === 0) {
    for (const el of root.querySelectorAll('[data-item], article, .card, .listing, li.result')) {
      const item = fromCard(el, baseUrl);
      if (item) items.push(item);
    }
  }
  return dedupe(items);
}

export function extractFromJson(data: unknown, baseUrl: string): Item[] {
  const list = Array.isArray(data) ? data : (data as { items?: unknown[] } | null)?.items;
  if (!Array.isArray(list)) return [];
  return dedupe(list.map((o) => fromJsonObject(o, baseUrl)).filter((i): i is Item => i !== null));
}
