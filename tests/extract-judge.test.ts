import { describe, expect, it } from 'vitest';
import { extractFromHtml, extractFromJson } from '../src/engine/extract';
import { judge } from '../src/engine/judge';

const now = new Date('2026-12-15T12:00:00Z');

describe('extraction', () => {
  it('reads schema.org JSON-LD item lists', () => {
    const ld = { '@type': 'ItemList', itemListElement: [{ item: { name: 'Roof job', description: 'Flat roof', address: { addressLocality: 'Austin' }, datePosted: '2026-12-14', url: '/r/1' } }] };
    const items = extractFromHtml(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`, 'https://s.test/list');
    expect(items).toEqual([{ title: 'Roof job', text: 'Flat roof', location: 'Austin', date: '2026-12-14', url: 'https://s.test/r/1' }]);
  });

  it('falls back to repeated cards and keeps spaces between their parts', () => {
    const html = '<article><h2><a href="/a">Data center roofing</a></h2><p>Roof replacement.</p><p class="location">Austin</p><time datetime="2026-12-13">x</time></article>';
    const [item] = extractFromHtml(html, 'https://s.test/');
    expect(item).toMatchObject({ title: 'Data center roofing', url: 'https://s.test/a', text: 'Roof replacement. Austin', location: 'Austin', date: '2026-12-13' });
  });

  it('reads JSON feeds and drops duplicates', () => {
    const items = extractFromJson({ items: [{ title: 'A', summary: 's', city: 'Austin', url: '/1' }, { title: 'A', url: '/1' }, { nope: true }] }, 'https://s.test/');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: 'A', location: 'Austin', url: 'https://s.test/1' });
  });
});

describe('judging', () => {
  const criteria = { keywords: ['commercial roofing'], locations: ['Austin'], maxAgeDays: 30, exclude: ['residential'] };

  it('explains every point of the score and ranks fresher leads higher', () => {
    const today = judge({ title: 'Commercial roofing bid', text: '', location: 'Austin', date: '2026-12-15' }, criteria, now);
    const older = judge({ title: 'Commercial roofing bid', text: '', location: 'Austin', date: '2026-12-10' }, criteria, now);
    expect(today.keep).toBe(true);
    expect(today.reasons).toEqual(['"commercial roofing" in title', 'location Austin', 'posted today']);
    expect(today.score).toBeGreaterThan(older.score);
  });

  it('drops excluded words, stale items and items without any keyword', () => {
    expect(judge({ title: 'Residential commercial roofing', text: '' }, criteria, now).keep).toBe(false);
    expect(judge({ title: 'Commercial roofing', text: '', date: '2026-10-01' }, criteria, now)).toMatchObject({ keep: false, reasons: ['too old (75 days)'] });
    expect(judge({ title: 'Parking lot striping', text: '', location: 'Austin', date: '2026-12-15' }, criteria, now).keep).toBe(false);
  });

  it('flags scores near the threshold as borderline', () => {
    const j = judge({ title: 'Warehouse re-roof', text: 'commercial roofing replacement', location: 'Dallas', date: '2026-12-12' }, criteria, now);
    expect(j.borderline).toBe(true);
  });
});
