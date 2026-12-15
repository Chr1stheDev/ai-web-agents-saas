import type { Item } from './extract';

export interface Criteria {
  keywords: string[];
  exclude?: string[];
  locations?: string[];
  maxAgeDays?: number;
  minScore?: number;
}

export interface Judgement {
  score: number;
  keep: boolean;
  reasons: string[];
  /** Close to the threshold: worth a second opinion from a model when one is configured. */
  borderline: boolean;
}

const has = (haystack: string, needle: string) => haystack.toLowerCase().includes(needle.toLowerCase());

/**
 * Scores one item against the customer's criteria. Deterministic and explainable: every point
 * of the score comes with a reason the customer can read.
 */
export function judge(item: Item, criteria: Criteria, now = new Date()): Judgement {
  const reasons: string[] = [];
  const minScore = criteria.minScore ?? 0.35;
  const body = `${item.title} ${item.text}`;

  const excluded = (criteria.exclude ?? []).find((x) => has(body, x));
  if (excluded) return { score: 0, keep: false, reasons: [`excluded word "${excluded}"`], borderline: false };

  let score = 0;
  let hits = 0;
  for (const k of criteria.keywords) {
    if (has(item.title, k)) {
      score += 0.3;
      hits++;
      reasons.push(`"${k}" in title`);
    } else if (has(item.text, k)) {
      score += 0.15;
      hits++;
      reasons.push(`"${k}" in text`);
    }
  }
  score = Math.min(score, 0.6);

  if (criteria.locations?.length) {
    const where = `${item.location ?? ''} ${body}`;
    const loc = criteria.locations.find((l) => has(where, l));
    if (loc) {
      score += 0.25;
      reasons.push(`location ${loc}`);
    }
  }

  if (item.date) {
    const t = Date.parse(item.date);
    if (!Number.isNaN(t)) {
      const days = Math.floor((now.getTime() - t) / 86_400_000);
      if (criteria.maxAgeDays !== undefined && days > criteria.maxAgeDays) {
        return { score: 0, keep: false, reasons: [`too old (${days} days)`], borderline: false };
      }
      // Fresher is hotter: today 0.15, then a little less each day for a week.
      if (days <= 7) {
        score += Math.max(0.15 - Math.max(days, 0) * 0.015, 0.05);
        reasons.push(days <= 0 ? 'posted today' : `posted ${days} day${days === 1 ? '' : 's'} ago`);
      }
    }
  }

  score = Math.round(Math.min(score, 1) * 1000) / 1000;
  const keep = hits > 0 && score >= minScore;
  return { score, keep, reasons, borderline: hits > 0 && Math.abs(score - minScore) <= 0.1 };
}
