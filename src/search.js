// Typo-tolerant search over a small corpus (hundreds of rows), in memory.
// Each query token is matched against each field's tokens: exact > prefix > substring > edit distance > trigram.
// Glossary terms in the query add their meaning as alternatives ("DMV" also finds "Department of Motor Vehicles").

const WEIGHT = { title: 1, id: 0.9, summary: 0.8, tags: 0.7, log: 0.6, notes: 0.55 };
const STOP = new Set(['what', 'did', 'do', 'does', 'is', 'are', 'was', 'when', 'with', 'about', 'from', 'by', 'at', 'it', 'me', 'we', 'have', 'has', 'any', 'von', 'vom', 'zum', 'zur', 'den', 'dem', 'ein', 'eine', 'mit', 'fur', 'ist', 'ich', 'wann', 'was', 'the', 'a', 'an', 'of', 'for', 'and', 'to', 'in', 'on', 'my', 'der', 'die', 'das', 'und']);

export function norm(s) {
  return String(s ?? '').toLowerCase().replaceAll('ß', 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
const tokens = s => norm(s).split(' ').filter(t => t && !STOP.has(t));

function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return Infinity;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j), prev2 = null;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1); // transposition
      cur.push(v); rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return Infinity;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}

function trigrams(s) { const p = `  ${s} `; const g = new Set(); for (let i = 0; i < p.length - 2; i++) g.add(p.slice(i, i + 3)); return g; }
function trigramSim(a, b) { const A = trigrams(a), B = trigrams(b); let n = 0; for (const g of A) if (B.has(g)) n++; return n / (A.size + B.size - n); }

// How well query token q matches doc token t (0..1).
function tokScore(q, t) {
  if (q === t) return 1;
  if (q.length >= 2 && t.startsWith(q)) return 0.9;
  if (q.length >= 3 && t.includes(q)) return 0.75;
  if (q.length >= 4) {
    const d = lev(q, t, q.length >= 7 ? 2 : 1);
    if (d === 1) return 0.7;
    if (d === 2) return 0.6;
    if (t.length > q.length && lev(q, t.slice(0, q.length), 1) <= 1) return 0.65; // typo in a prefix
  }
  if (q.length >= 4 && t.length >= 4) { const s = trigramSim(q, t); if (s >= 0.45) return 0.5 * s + 0.2; }
  return 0;
}

export function search(query, docs, glossary = [], limit = 15) {
  const qt = tokens(query).length ? tokens(query) : norm(query).split(' ').filter(Boolean);   // nothing but small words: take them as they are
  if (!qt.length) return { hits: [], expanded: [], suggestions: [] };
  // glossary expansion: each query token gets alternative token groups
  const alts = qt.map(q => [[q]]);
  const expanded = [];
  for (const g of glossary) {
    const gt = norm(g.term);
    qt.forEach((q, k) => {
      if (q === gt || (q.length >= 4 && lev(q, gt, 1) <= 1)) { alts[k].push(tokens(g.meaning)); expanded.push(`${g.term} = ${g.meaning}`); }
    });
  }
  const prepared = docs.map(d => ({ d, f: Object.entries(d.fields).filter(([, v]) => v).map(([k, v]) => [k, tokens(v)]) }));
  const scored = [], some = [];
  for (const { d, f } of prepared) {
    let total = 0, top = 0; const matched = [];
    for (const group of alts) {
      let best = 0, bestM = null;
      for (const alt of group) {
        // an alternative (multi-word meaning) scores as its best single token, slightly discounted
        for (const q of alt) for (const [field, ts] of f) for (const t of ts) {
          const s = tokScore(q, t) * (WEIGHT[field] ?? 0.5) * (alt.length > 1 || group[0] !== alt ? 0.95 : 1);
          if (s > best) { best = s; bestM = `${field}: ${t}`; }
        }
      }
      total += best; top = Math.max(top, best); if (bestM) matched.push(bestM);
    }
    let score = total / alts.length;
    const whole = norm(query);
    if (whole.length >= 4 && f.some(([k, ts]) => (k === 'title' || k === 'summary') && ts.join(' ').includes(whole))) score = Math.min(1, score + 0.15);
    if (score >= 0.42) scored.push({ type: d.type, id: d.id, score, matched: [...new Set(matched)], extra: d.extra });
    else if (top >= 0.5) some.push({ type: d.type, id: d.id, score, matched: [...new Set(matched)], extra: d.extra });   // one of several words, but that one well
  }
  const partial = !scored.length && some.length > 0;
  if (partial) { scored.push(...some); limit = Math.min(limit, 8); }
  scored.sort((a, b) => b.score - a.score);
  let suggestions = [];
  if (!scored.length) {
    const vocab = new Map();
    for (const { d, f } of prepared) for (const [, ts] of f) for (const t of ts) if (t.length >= 3) vocab.set(t, d);
    suggestions = [...vocab.keys()].map(t => ({ t, s: Math.max(...qt.map(q => trigramSim(q, t))) }))
      .filter(x => x.s > 0.15).sort((a, b) => b.s - a.s).slice(0, 5).map(x => x.t);
  }
  return { hits: scored.slice(0, limit), expanded, suggestions, partial };
}
