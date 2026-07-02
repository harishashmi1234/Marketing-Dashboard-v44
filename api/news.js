// api/news.js
// Vercel Serverless Function — FREE live news feed for the Intelligence layer.
//
// Uses Google News RSS (no API key, no billing, region-aware). This replaces the need for
// Gemini's paid "Google Search grounding" so Market Intel works on the free Groq path.
//
//   GET /api/news                          → default edtech/marketing topics (India)
//   GET /api/news?q=robotics education     → a custom topic
//   GET /api/news?topics=a|b|c&limit=12    → several topics merged
//
// Response: { ok, fetchedAt, region, items:[{ title, source, url, publishedAt, topic }] }
//
// Configure defaults with env vars (optional):
//   NEWS_QUERIES="edtech India|STEM education India|coding for kids India"   (pipe-separated)
//   NEWS_REGION_HL="en-IN"   NEWS_REGION_GL="IN"   NEWS_REGION_CEID="IN:en"

const DEFAULT_QUERIES = [
  'edtech India',
  'STEM education India',
  'robotics education India',
  'coding bootcamp India',
  'AI in education India',
  'skill development students India'
];

/* ---------- tiny RSS parser (no dependencies) ---------- */
function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, '')          // strip any leftover HTML tags
    .trim();
}

function tag(block, name) {
  const m = block.match(new RegExp('<' + name + '[^>]*>([\\s\\S]*?)<\\/' + name + '>', 'i'));
  return m ? decodeEntities(m[1]) : '';
}

// Google News titles look like "Headline - The Times of India"; split the source off the end.
function splitTitleSource(title, fallbackSource) {
  const idx = title.lastIndexOf(' - ');
  if (idx > 0 && idx > title.length - 60) {
    return { title: title.slice(0, idx).trim(), source: title.slice(idx + 3).trim() };
  }
  return { title: title.trim(), source: fallbackSource || '' };
}

function parseRssItems(xml, topic, cap) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(xml)) && items.length < cap) {
    const block = m[1];
    const rawTitle = tag(block, 'title');
    if (!rawTitle) continue;
    const rawSource = tag(block, 'source');
    const { title, source } = splitTitleSource(rawTitle, rawSource);
    items.push({
      title,
      source: source || rawSource || 'Google News',
      url: tag(block, 'link'),
      publishedAt: tag(block, 'pubDate'),
      topic
    });
  }
  return items;
}

/* ---------- fetch + merge ---------- */
function region() {
  return {
    hl: process.env.NEWS_REGION_HL || 'en-IN',
    gl: process.env.NEWS_REGION_GL || 'IN',
    ceid: process.env.NEWS_REGION_CEID || 'IN:en'
  };
}

function rssUrl(query, r) {
  return 'https://news.google.com/rss/search?q=' + encodeURIComponent(query) +
    '&hl=' + encodeURIComponent(r.hl) + '&gl=' + encodeURIComponent(r.gl) + '&ceid=' + encodeURIComponent(r.ceid);
}

function pubTime(s) { const t = Date.parse(s); return isFinite(t) ? t : 0; }

// Exported so api/chat.js (Market Intel mode) can inject news without a second HTTP hop.
async function fetchNews(queries, opts) {
  const r = region();
  const perTopic = (opts && opts.perTopic) || 6;
  const limit = (opts && opts.limit) || 18;
  const list = (Array.isArray(queries) && queries.length) ? queries : DEFAULT_QUERIES;

  const results = await Promise.all(list.map(async (q) => {
    try {
      const resp = await fetch(rssUrl(q, r), { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GSL-Mirror/1.0)' } });
      if (!resp.ok) return [];
      const xml = await resp.text();
      return parseRssItems(xml, q, perTopic);
    } catch (e) { return []; }
  }));

  // Merge, dedupe by title, newest first, cap.
  const seen = new Set();
  const merged = [];
  for (const arr of results) {
    for (const it of arr) {
      const key = it.title.toLowerCase().slice(0, 90);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(it);
    }
  }
  merged.sort((a, b) => pubTime(b.publishedAt) - pubTime(a.publishedAt));
  return merged.slice(0, limit);
}

/* ---------- handler ---------- */
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=900, stale-while-revalidate=1800'); // cache 15 min at the edge

  const q = (req.query) || {};
  let queries;
  if (q.q) queries = [String(q.q)];
  else if (q.topics) queries = String(q.topics).split('|').map(s => s.trim()).filter(Boolean);
  else if (process.env.NEWS_QUERIES) queries = process.env.NEWS_QUERIES.split('|').map(s => s.trim()).filter(Boolean);

  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 18, 1), 40);

  try {
    const items = await fetchNews(queries, { limit });
    res.status(200).json({ ok: true, fetchedAt: new Date().toISOString(), region: region().gl, count: items.length, items });
  } catch (e) {
    res.status(200).json({ ok: false, error: String(e && e.message ? e.message : e), items: [] });
  }
};

// Exported for reuse + unit testing
module.exports.fetchNews = fetchNews;
module.exports._test = { decodeEntities, splitTitleSource, parseRssItems, rssUrl, DEFAULT_QUERIES };
