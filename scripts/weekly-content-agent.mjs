#!/usr/bin/env node
// Weekly content agent — runs from GitHub Actions every Monday.
// 1. Pulls real outlet RSS feeds for LATAM food-tech news (see FEEDS below).
// 2. Verifies each candidate's source URL actually resolves (200 OK).
// 3. Asks Claude to draft a bilingual (EN/ES) article grounded in the fetched excerpt.
// 4. Renders a new article page from scripts/article-template.html.
// 5. Inserts a card into futurofood-blog.html, then refreshes the home page and builds the Spanish pages
//    (es/) and sitemap.xml with scripts/build-i18n.mjs.
// No dependencies — relies on global fetch (Node 18+ / Bun).
//
// Requires env: ANTHROPIC_API_KEY (optional: ANTHROPIC_MODEL)
// CATIE's server sends its certificate without the Sectigo intermediate, so
// runs set NODE_EXTRA_CA_CERTS=certs/sectigo-dv-r36.pem (the official Sectigo
// intermediate; certificate checking stays on for every site).
// Optional env for the review PR: REVIEW_SUMMARY_PATH (writes a Markdown summary
// of the new articles there) and PREVIEW_BASE_URL (Cloudflare branch preview).
// 6. Searches YouTube (Claude web search, youtube.com only) for a video about
//    each story; a verified, embeddable match is stored as video_url and
//    embedded in the article, otherwise the editorial placeholder shows.
//
// Manual video override: node scripts/weekly-content-agent.mjs --set-video <slug> <url|none>
// Backfill: --find-videos searches a video for every published article without one.
// Optional env SKIP_URLS_PATH: file with one source URL per line from earlier
// review PRs (e.g. discarded ones) so those stories are never proposed again.
// A run that writes no article fails (exit code 1) and leaves the reason, in
// Spanish, in GITHUB_OUTPUT: weekly-edition.mjs shows it in the week's notice.

import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { updateOgCards } from "./og-image.mjs";
import { buildSite } from "./build-i18n.mjs";
import { readStories } from "./build-home.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// Same URL rules as the browser (media.js), so the agent only stores videos the site can play.
const { parseVideoUrl } = createRequire(import.meta.url)("../media.js");
const ROOT = join(__dirname, "..");
const REGISTRY_PATH = join(__dirname, "articles-registry.json");
const TEMPLATE_PATH = join(__dirname, "article-template.html");
const BLOG_PATH = join(ROOT, "futurofood-blog.html");

const TARGET_ARTICLES = 3;
// Try a few extra candidates so a failed draft can be replaced by the next story.
const MAX_ATTEMPTS = 8;
// Verified sources to choose from, so the country/category rotation has options.
const MAX_POOL = 30;
// Only cover recent news — some feeds keep returning year-old items.
const MAX_AGE_DAYS = 21;
// Keep the weekly mix varied — at most this many stories per outlet per run.
const MAX_PER_OUTLET = 2;
// Category labels must match the filter buttons and existing cards in futurofood-blog.html.
const CATEGORIES = {
  lab: { en: "Lab-Grown", es: "Cultivado en Lab" },
  regen: { en: "Regenerative", es: "Regenerativo" },
  insects: { en: "Insect Protein", es: "Proteína de Insectos" },
  tech: { en: "Food Tech", es: "Tecnología Alimentaria" },
  water: { en: "Water", es: "Agua" },
  ancestral: { en: "Ancestral", es: "Ancestral" },
};
const VALID_TAGS = Object.keys(CATEGORIES);
// Weekly global funding roundups mention many non-LATAM companies — not one story.
const ROUNDUP_RE = /^the week in agrifoodtech|roundup|newsletter|lo m[aá]s le[ií]do/i;

// NOTE: We deliberately do NOT use Google News RSS. Its <link> is an
// obfuscated redirect into a JS-rendered splash page (no plain HTTP redirect
// to the real article), so a plain fetch can't verify or read the source —
// it would "verify" a Google URL, not the actual outlet. These are real
// outlet RSS feeds with direct, fetchable article links and full content.
const FEEDS = [
  // FoodNavigator-LATAM — its RSS also mixes in sister global titles, so filter to LATAM.
  { url: "https://www.foodnavigator-latam.com/arc/outboundfeeds/rss/", requireLatam: true, requireFoodtech: false },
  // Global food/agtech outlet — filter down to LATAM-relevant stories.
  { url: "https://agfundernews.com/feed", requireLatam: true, requireFoodtech: false },
  // Global alternative-protein / future-food outlet — filter down to LATAM.
  { url: "https://www.greenqueen.com.hk/feed/", requireLatam: true, requireFoodtech: false },
  // Environment journalism in Spanish (also covers other regions) — filter to both.
  { url: "https://es.mongabay.com/feed/", requireLatam: true, requireFoodtech: true },
  // Brazilian agribusiness outlet (Portuguese) — filter to food/agtech stories.
  { url: "https://www.agfeed.com.br/feed/", requireLatam: false, requireFoodtech: true, country: "brasil" },
  // LATAM startup outlets, broad — filter down to food/agtech stories.
  { url: "https://www.contxto.com/en/feed/", requireLatam: false, requireFoodtech: true },
  { url: "https://latamlist.com/feed/", requireLatam: false, requireFoodtech: true },
  { url: "https://startupi.com.br/feed/", requireLatam: false, requireFoodtech: true, country: "brasil" },
  // Climate/food journalism (Spanish edition, also covers China) — filter to both.
  { url: "https://dialogue.earth/es/feed/", requireLatam: true, requireFoodtech: true },
  // Global tech journalism, broad — filter to stories that are both.
  { url: "https://restofworld.org/feed/", requireLatam: true, requireFoodtech: true },

  // ── Added Oct 2026 for the country/category rotation (approved by Ana) ──
  // Research centers (CGIAR) with work worldwide — filter to LATAM.
  { url: "https://www.cimmyt.org/es/feed/", requireLatam: true, requireFoodtech: false }, // México · maíz nativo, semillas
  { url: "https://cipotato.org/feed/", requireLatam: true, requireFoodtech: false }, // Perú · papas nativas
  // Specialized agro outlets and agencies — every story is about farming.
  { url: "https://imagenagropecuaria.com/feed/", requireLatam: false, requireFoodtech: false, country: "mexico" }, // México
  { url: "https://www.redagricola.com/feed/", requireLatam: false, requireFoodtech: false }, // Chile y región
  { url: "https://www.inia.cl/feed/", requireLatam: false, requireFoodtech: false, country: "chile" }, // Chile · INIA
  { url: "https://www.fia.cl/feed/", requireLatam: false, requireFoodtech: false, country: "chile" }, // Chile · FIA
  { url: "https://bichosdecampo.com/feed/", requireLatam: false, requireFoodtech: false, country: "argentina" }, // Argentina
  { url: "https://www.clarin.com/rss/rural/", requireLatam: false, requireFoodtech: false, country: "argentina" }, // Argentina
  { url: "https://www.catie.ac.cr/feed/", requireLatam: false, requireFoodtech: false, country: "centroamerica" },
  // Official source: the draft attributes everything to the ministry.
  { url: "https://mag.go.cr/feed/", requireLatam: false, requireFoodtech: true, country: "centroamerica", perspective: "official" }, // Costa Rica · MAG
  // Research program on Costa Rica's development (household spending, food prices…).
  { url: "https://estadonacion.or.cr/feed/", requireLatam: false, requireFoodtech: true, country: "centroamerica" }, // Costa Rica · Estado de la Nación // Costa Rica · CATIE (needs NODE_EXTRA_CA_CERTS, see header)
  // Broader outlets (environment, health, journalism, universities) — filter to food/agro stories.
  { url: "https://www.inforegion.pe/feed/", requireLatam: false, requireFoodtech: true, country: "peru" }, // Perú
  { url: "https://www.actualidadambiental.pe/feed/", requireLatam: false, requireFoodtech: true, country: "peru" }, // Perú · SPDA
  { url: "https://saludconlupa.com/feed/", requireLatam: false, requireFoodtech: true }, // Perú / regional
  { url: "https://contracorriente.red/feed/", requireLatam: false, requireFoodtech: true, country: "centroamerica" }, // Honduras
  { url: "https://www.zamorano.edu/feed/", requireLatam: false, requireFoodtech: true, country: "centroamerica" }, // Honduras · Zamorano
  { url: "https://www.unacomunica.una.ac.cr/index.php?format=feed", requireLatam: false, requireFoodtech: true, country: "centroamerica" }, // Costa Rica · UNA
  // Outlets with an advocacy perspective: the draft reports only verifiable facts and attributes positions.
  { url: "https://agenciatierraviva.com.ar/feed/", requireLatam: false, requireFoodtech: true, perspective: "advocacy", country: "argentina" }, // Argentina
  // Strict topics (Ana, Oct 2026): seeds, maize, crops, food, and Indigenous or campesino knowledge only.
  // Watched: if it brings no published story in 30 days, the review PR says so.
  { url: "https://prensacomunitaria.org/feed/", requireLatam: false, requireFoodtech: false, perspective: "advocacy", country: "centroamerica",
    topics: /semilla|ma[ií]z|milpa|cultiv|cosech|siembra|sembr|agricult|agr[ií]cola|aliment|comida|frijol|hambre|agroecol|soberan[ií]a alimentaria|saberes|conocimientos? (ancestral|tradicional|ind[ií]gena|campesin)/i,
    watch: { since: "2026-10-15", days: 30 } }, // Guatemala
];

const LATAM_RE = /latin america|latam|am[eé]rica latina|latinoam[eé]rica|amazon[iíi]a|amaz[oô]nia|brazil|brasil|mexico|méxico|colombia|argentina|chile|per[uú]|costa rica|ecuador|uruguay|paraguay|bolivia|venezuela|guatemala|honduras|panam[aá]|dominican|el salvador|nicaragua/i;
const FOODTECH_RE = /\bfood\b|comida|nutri|hogares|consumo|canasta|hambre|foodtech|food-tech|agri|agtech|ag-tech|agriculture|farm|crop|livestock|protein|meat|dairy|seafood|aquaculture|nutrition|beverage|coffee|caf[eé]|cacao|cocoa|regenerative|cultivated meat|alternative protein|vertical farm|fertilizer|fertilizante|aliment|agro|agr[ií]cola|cultivo|ganad|pecu[aá]ri|pesca|acuicultura|aquicultura|semilla|semente|prote[ií]na|carne|leche|leite|l[aá]cteo|insect|fermenta/i;

function log(...args) {
  console.log("[content-agent]", ...args);
}

const KNOWN_OUTLETS = {
  "agfundernews.com": "AgFunderNews",
  "contxto.com": "Contxto",
  "restofworld.org": "Rest of World",
  "foodnavigator-latam.com": "FoodNavigator-LATAM",
  "greenqueen.com.hk": "Green Queen",
  "es.mongabay.com": "Mongabay Latam",
  "agfeed.com.br": "AgFeed",
  "latamlist.com": "LatamList",
  "startupi.com.br": "Startupi",
  "dialogue.earth": "Dialogue Earth",
  "cimmyt.org": "CIMMYT",
  "cipotato.org": "CIP",
  "imagenagropecuaria.com": "Imagen Agropecuaria",
  "redagricola.com": "Redagrícola",
  "inia.cl": "INIA Chile",
  "fia.cl": "FIA",
  "bichosdecampo.com": "Bichos de Campo",
  "clarin.com": "Clarín Rural",
  "catie.ac.cr": "CATIE",
  "inforegion.pe": "Inforegión",
  "actualidadambiental.pe": "Actualidad Ambiental",
  "saludconlupa.com": "Salud con Lupa",
  "contracorriente.red": "Contracorriente",
  "zamorano.edu": "Zamorano",
  "unacomunica.una.ac.cr": "UNA Comunica",
  "agenciatierraviva.com.ar": "Agencia Tierra Viva",
  "prensacomunitaria.org": "Prensa Comunitaria",
  "mag.go.cr": "Ministerio de Agricultura y Ganadería (MAG)",
  "estadonacion.or.cr": "Programa Estado de la Nación",
};
function outletName(hostname) {
  return KNOWN_OUTLETS[hostname] || hostname;
}

// ---------- small utils ----------

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, "&quot;");
}
function escapeJson(s) {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}
export function slugify(s) {
  return String(s)
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
}
function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
async function fetchWithTimeout(url, opts = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- RSS ----------

function extractTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
  if (!m) return null;
  return m[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim();
}

function cleanLink(raw) {
  const link = raw.trim().replace(/&amp;/g, "&");
  try {
    const url = new URL(link);
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith("utm_")) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return link;
  }
}

function parseRssItems(xml) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml))) {
    const block = m[1];
    const contentMatch = block.match(/<content:encoded>([\s\S]*?)<\/content:encoded>/);
    items.push({
      title: stripHtml(extractTag(block, "title") || ""),
      link: cleanLink(extractTag(block, "link") || ""),
      pubDate: extractTag(block, "pubDate") || "",
      description: stripHtml(extractTag(block, "description") || ""),
      contentEncoded: contentMatch ? stripHtml(contentMatch[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "")) : "",
    });
  }
  return items;
}

function isRecent(item) {
  const published = Date.parse(item.pubDate);
  if (Number.isNaN(published)) return false;
  return Date.now() - published <= MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
}

function isRelevant(item, feedConfig) {
  if (ROUNDUP_RE.test(item.title) || !isRecent(item)) return false;
  const haystack = `${item.title} ${item.description}`.toLowerCase();
  if (feedConfig.requireLatam && !LATAM_RE.test(haystack)) return false;
  if (feedConfig.requireFoodtech && !FOODTECH_RE.test(haystack)) return false;
  if (feedConfig.topics && !feedConfig.topics.test(haystack)) return false;
  return true;
}

// Items each feed brought this run (null = the feed failed), for the review PR
const FEED_STATS = new Map();

async function fetchCandidates() {
  const all = [];
  for (const feed of FEEDS) {
    try {
      const res = await fetchWithTimeout(feed.url, { headers: { "user-agent": "Mozilla/5.0 (compatible; FuturoFoodBot/1.0)" } });
      if (!res.ok) { log("feed fetch failed", feed.url, res.status); FEED_STATS.set(feed.url, null); continue; }
      const xml = await res.text();
      const items = parseRssItems(xml).filter((item) => isRelevant(item, feed)).map((item) => ({ ...item, perspective: feed.perspective || null, countryHint: feed.country || null }));
      log(`${feed.url} -> ${items.length} relevant items`);
      FEED_STATS.set(feed.url, items.length);
      all.push(...items);
    } catch (e) {
      log("feed error", feed.url, e.message);
      FEED_STATS.set(feed.url, null);
    }
  }
  const seen = new Set();
  return all
    .filter((item) => {
      const key = item.title.toLowerCase();
      if (!item.link || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Date.parse(b.pubDate) - Date.parse(a.pubDate));
}

// ---------- weekly rotation ----------
// Countries rotate in this order; no country appears two weeks in a row.
// "regional" (Latin America as a whole) is always allowed. Other countries
// (Ecuador, Uruguay…) are kept by name and follow the same no-repeat rule.
export const ROTATION = ["mexico", "colombia", "peru", "chile", "argentina", "centroamerica", "brasil"];
const COUNTRY_LABEL = { mexico: "México", colombia: "Colombia", peru: "Perú", chile: "Chile", argentina: "Argentina", centroamerica: "Centroamérica", brasil: "Brasil", regional: "América Latina (regional)" };
const COUNTRY_RE = {
  mexico: /m[eé]xic|mexican/i,
  colombia: /colombi/i,
  peru: /\bper[uú]\b|peruvian|peruan/i,
  chile: /\bchile(?!s\b)|chilean|chilen/i,
  argentina: /argentin/i,
  centroamerica: /costa ric|guatemal|hondur|el salvador|salvadore|nicaragu|panam[aá]|belice|belize|central americ|centroam[eé]ric/i,
  brasil: /bra[sz]il/i,
};
// Each week at least one story comes from the categories with the fewest
// stories; on a tie this order decides (Ancestral first).
const CATEGORY_PRIORITY = ["ancestral", "water", "lab", "insects", "regen", "tech"];
const LOW_CATEGORIES = 3;

export const countryLabel = (c) => COUNTRY_LABEL[c] || (c ? c[0].toUpperCase() + c.slice(1) : "sin país");

const OTHER_COUNTRY_RE = {
  ecuador: /ecuador/i, uruguay: /urugua/i, paraguay: /paragua/i, bolivia: /bolivi/i,
  venezuela: /venezol|venezuel/i, cuba: /\bcuba/i, "república dominicana": /dominican|dominicana/i,
};

// Fallback when the triage is not available: the country named most often in
// the headline (counted three times) and excerpt, else the outlet's usual
// country (feed "country"), else "regional".
export function detectCountry(title, excerpt = "", hint = null) {
  let best = null, bestHits = 0;
  for (const [c, re] of Object.entries({ ...COUNTRY_RE, ...OTHER_COUNTRY_RE })) {
    const count = (t) => (String(t).match(new RegExp(re.source, "gi")) || []).length;
    const hits = count(title) * 3 + count(excerpt);
    if (hits > bestHits) { best = c; bestHits = hits; }
  }
  return best || hint || "regional";
}

function isoWeekKey(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return `${d.getUTCFullYear()}-W${String(1 + Math.round((d - jan4) / 864e5 / 7 - ((jan4.getUTCDay() + 6) % 7 - 3) / 7)).padStart(2, "0")}`;
}

// One short Claude call that classifies every verified source before drafting:
// country, closest category, and whether it fits the editorial promise.
async function triageCandidates(candidates) {
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5";
  const list = candidates.map((c, i) => `[${i}] ${c.sourceName}${c.countryHint ? ` (outlet usually covers: ${c.countryHint})` : ""} — ${c.title}\n${String(c.excerpt).replace(/\s+/g, " ").slice(0, 700)}`).join("\n\n");
  const prompt = `You classify news candidates for FuturoFood, a bilingual outlet about food, farming and food technology in Latin America. Editorial promise: "Stories of those who grow, research and build to change the food system".

For each candidate below, answer from its headline and excerpt only:
- country: where the story happens — one of ${ROTATION.join(", ")} (centroamerica = Costa Rica, Guatemala, Honduras, El Salvador, Nicaragua, Panama or Belize), "regional" if it covers Latin America broadly with no single country, or the lowercase Spanish name of another country (e.g. "ecuador", "uruguay")
- category: the closest of lab (lab-grown/cultivated), regen (regenerative farming), insects (insect protein), tech (food tech, agtech), water (water, irrigation, climate and water), ancestral (ancestral and indigenous foods, native crops, traditional knowledge)
- fits: true only if the story is substantially about food, agriculture or food technology in Latin America AND has farmers, researchers or entrepreneurs actually changing how food is grown, made or distributed at its center

Respond with ONLY a JSON array, one object per candidate: [{"i":0,"country":"...","category":"...","fits":true}, ...]

${list}`;
  const res = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 16000, messages: [{ role: "user", content: prompt }] }),
  }, 180000);
  if (!res.ok) throw new Error(`anthropic_error ${res.status}`);
  const data = await res.json();
  const text = data.content?.find((b) => b.type === "text")?.text || "";
  const raw = (text.match(/```(?:json)?\s*([\s\S]*?)```/) || [null, text])[1];
  const arr = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
  return candidates.map((c, i) => {
    const t = arr.find((x) => x.i === i) || {};
    return {
      ...c,
      country: typeof t.country === "string" && t.country.trim() ? t.country.trim().toLowerCase() : detectCountry(c.title, c.excerpt, c.countryHint),
      category: VALID_TAGS.includes(t.category) ? t.category : null,
      fits: t.fits !== false,
    };
  });
}

// Orders the candidates for this week:
//   1. drop stories that don't fit, and countries published last week
//   2. first, the best story from a low-count category (Ancestral first)
//   3. then countries not used yet this week, the longest-unseen first
// Returns the drafting order plus what the review PR should say.
export function planWeek(candidates, registry, categoryCounts, todayIso) {
  const thisWeek = isoWeekKey(todayIso);
  const weeks = [...new Set(registry.map((r) => isoWeekKey(r.date_iso)))].filter((w) => w < thisWeek).sort();
  const lastWeek = weeks[weeks.length - 1];
  const blocked = new Set(registry.filter((r) => r.country && isoWeekKey(r.date_iso) === lastWeek && r.country !== "regional").map((r) => r.country));
  // Longest-unseen country first (never published = first), ties by rotation order
  const lastSeen = (c) => registry.filter((r) => r.country === c).map((r) => r.date_iso).sort().pop() || "";
  const countryRank = (c) => (c === "regional" ? [2, "", 0] : ROTATION.includes(c) ? [0, lastSeen(c), ROTATION.indexOf(c)] : [1, lastSeen(c), 0]);
  const cmpCountry = (a, b) => {
    const x = countryRank(a.country), y = countryRank(b.country);
    return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) || x[2] - y[2];
  };
  const low = [...CATEGORY_PRIORITY].sort((a, b) => (categoryCounts[a] || 0) - (categoryCounts[b] || 0) || CATEGORY_PRIORITY.indexOf(a) - CATEGORY_PRIORITY.indexOf(b)).slice(0, LOW_CATEGORIES);

  const skipped = candidates.filter((c) => !c.fits || blocked.has(c.country));
  let pool = candidates.filter((c) => c.fits && !blocked.has(c.country));
  const order = [];
  let lowPick = null;
  for (const cat of low) {
    const match = pool.filter((c) => c.category === cat).sort(cmpCountry)[0];
    if (match) { lowPick = { candidate: match, category: cat }; order.push(match); pool = pool.filter((c) => c !== match); break; }
  }
  while (pool.length) {
    const used = new Set(order.map((c) => c.country));
    const fresh = pool.filter((c) => c.country === "regional" || !used.has(c.country));
    const next = (fresh.length ? fresh : pool).slice().sort(cmpCountry)[0];
    order.push(next);
    pool = pool.filter((c) => c !== next);
  }
  return { order, blocked: [...blocked], low, lowPick, skipped };
}

// ---------- verification ----------
// These feeds give real, direct outlet URLs (unlike Google News' obfuscated
// redirects), so a plain fetch reliably confirms the source is live.

async function verifyAndFetchExcerpt(item) {
  try {
    const res = await fetchWithTimeout(item.link, {
      redirect: "follow",
      headers: { "user-agent": "Mozilla/5.0 (compatible; FuturoFoodBot/1.0)" },
    });
    if (!res.ok) return null;
    const finalUrl = res.url || item.link;
    let hostname = "";
    try { hostname = new URL(finalUrl).hostname.replace(/^www\./, ""); } catch {}
    // Prefer the RSS feed's own full content over re-scraping the live page —
    // it's cleaner (no nav/ads chrome) and avoids a second network dependency.
    let excerpt = item.contentEncoded || item.description || "";
    if (excerpt.length < 200) {
      const html = await res.text();
      excerpt = stripHtml(html).slice(0, 6000);
    }
    return {
      ...item,
      verifiedUrl: finalUrl,
      sourceName: outletName(hostname),
      excerpt: excerpt.slice(0, 6000),
    };
  } catch (e) {
    log("verify failed", item.link, e.message);
    return null;
  }
}

// ---------- Claude ----------

function extractJsonBlock(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("no_json_found");
  return raw.slice(start, end + 1);
}

async function draftArticle(candidate) {
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5";
  const prompt = `You are FuturoFood's editorial agent, writing for a bilingual (English/Spanish) news outlet covering food-tech, agtech, and food innovation across Latin America.

FuturoFood's editorial promise — it decides both which stories we run and how we title them:
"Stories of those who grow, research and build to change the food system" / "Historias de quienes cultivan, investigan y emprenden para cambiar el sistema".

Write a short, original news article based ONLY on the excerpt below. Do not invent quotes, numbers, or facts that aren't in the excerpt or headline. If the excerpt looks thin, paywalled, or unrelated to the headline, keep the article brief and high-level and lean on the headline + outlet context instead of fabricating detail. Attribute claims to the outlet (e.g. "according to ${candidate.sourceName}" / "según ${candidate.sourceName}").

${candidate.perspective === "official" ? `THIS IS AN OFFICIAL GOVERNMENT SOURCE: Costa Rica's Ministry of Agriculture and Livestock. Present it as such and attribute facts and figures to it — in English "according to Costa Rica's Ministry of Agriculture and Livestock (MAG)", in Spanish "según el Ministerio de Agricultura y Ganadería (MAG) de Costa Rica". These are the government's own announcements: report plans, targets and figures as what the ministry says, not as independently verified results.

` : ""}${candidate.perspective === "advocacy" ? `THIS OUTLET WRITES FROM AN ADVOCACY PERSPECTIVE. Report only verifiable facts: who did what, where and when, and figures the excerpt attributes to a named source. Present the outlet's or the sources' positions and claims as theirs ("according to…", "X argues…"), never as FuturoFood's view. Don't adopt the outlet's framing, slogans or loaded words in titles or text. If the excerpt is mostly opinion or a manifesto with few verifiable facts, skip it.

` : ""}SOURCE OUTLET: ${candidate.sourceName}
SOURCE URL: ${candidate.verifiedUrl}
HEADLINE: ${candidate.title}
PUBLISHED: ${candidate.pubDate}
ARTICLE EXCERPT (auto-extracted, may include boilerplate — use your judgment):
"""
${candidate.excerpt}
"""

Respond with ONLY {"skip": true, "reason": "one short sentence"} and nothing else if either is true:
- The story is NOT substantially about food, agriculture, or food technology in Latin America (for example it is about another region, or food is only mentioned in passing).
- It does not fit the editorial promise: there are no farmers, researchers, or entrepreneurs/companies actually changing how food is grown, made, or distributed at its center. Pure finance or market news (commodity prices, debt restructurings, earnings, corporate event agendas) is skipped unless it is centered on such a change.

Otherwise respond with ONLY valid JSON, no markdown fences, no commentary, matching exactly this shape:
{
  "tag_slug": "one of lab (Lab-Grown), regen (Regenerative), insects (Insect Protein), tech (Food Tech), water (Water), ancestral (Ancestral) — pick the closest category",
  "emoji": "one relevant emoji",
  "title_en": "headline, ~10-16 words — see TITLES below", "title_es": "natural Spanish headline (adapted, not a literal translation)",
  "deck_en": "one-sentence dek, ~25-35 words", "deck_es": "...",
  "seo_title_en": "search-result title, max 47 characters, main keyword first (company/topic + change), faithful to the excerpt",
  "meta_description_en": "search-result description, max 155 characters, specific and inviting, no claims beyond the excerpt",
  "seo_title_es": "same as seo_title_en, in natural Spanish (the /es/ page), max 47 characters",
  "meta_description_es": "same as meta_description_en, in natural Spanish, max 155 characters",
  "keywords_en": ["5 to 7 search keywords: company or people, topic, technology, country, 'Latin America'"],
  "takeaways": [{"en":"...","es":"..."}, {"en":"...","es":"..."}, {"en":"...","es":"..."}],
  "body": [{"type":"p","en":"...","es":"..."}, {"type":"h2","en":"...","es":"..."}, "5 to 8 items total, at least 2 of type h2, each p is 2-4 sentences"]
}
TITLES: name who is driving the change and what they are concretely doing — the protagonist (farmers, a research team, a startup or company) and the change in how food is grown, made, or distributed. Lead with the change, not with funding amounts, events, or personalities; no nicknames or sensational labels for people (e.g. not "the 'neurotic' CEO"). Claim only what the excerpt supports, and keep its tense: what is planned or in pilot must not read as already happening at scale (e.g. robots that will replant are not robots that harvest).

All Spanish must read as natural Latin American Spanish, not a literal translation. Sources may be in Portuguese — watch for Portuguese false friends (e.g. an event "trilha" is a "programa" or "eje temático" in Spanish, never "trilla").`;

  const res = await fetchWithTimeout(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: {
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        // Thinking is on by default for this model and counts toward max_tokens.
        max_tokens: 16000,
        messages: [{ role: "user", content: prompt }],
      }),
    },
    180000
  );
  if (!res.ok) throw new Error(`anthropic_error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  if (data.stop_reason !== "end_turn") throw new Error(`stop_reason ${data.stop_reason}`);
  // The first content block can be a thinking block — read the text block instead.
  const text = data.content?.find((b) => b.type === "text")?.text || "";
  const parsed = JSON.parse(extractJsonBlock(text));
  if (parsed.skip) throw new Error(`not_latam_foodtech: ${parsed.reason || ""}`);
  if (!VALID_TAGS.includes(parsed.tag_slug)) parsed.tag_slug = "tech";
  parsed.tag_en = CATEGORIES[parsed.tag_slug].en;
  parsed.tag_es = CATEGORIES[parsed.tag_slug].es;
  return parsed;
}

// ---------- video ----------

// Asks Claude to search youtube.com for a video about this specific story.
// The pick is only kept if its id appeared in the search results (never a
// guessed URL) and YouTube's oEmbed confirms it exists and can be embedded.
async function findVideo(candidate, draft) {
  const prompt = `Find a YouTube video about this specific news story for FuturoFood, a food-tech news site covering Latin America.

STORY: ${draft.title_en}
SUMMARY: ${draft.deck_en}
SOURCE: ${candidate.sourceName} — ${candidate.verifiedUrl}

Rules:
- Only pick a video that covers this specific story, company, product, project or event — for example from the company's own channel, the source outlet, or a news report about it. A general video about the broader topic does NOT qualify.
- Prefer official channels and reputable news outlets, and recent videos.
- Only use a youtube.com/watch URL that appeared in your search results. Never construct or guess one.
- Finding nothing suitable is a normal outcome — answer null rather than settling for a loosely related video.

Respond with ONLY JSON: {"video_url": "https://www.youtube.com/watch?v=..." or null, "reason": "one short sentence"}`;

  const messages = [{ role: "user", content: prompt }];
  const seenIds = new Set();
  let data;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetchWithTimeout(
      "https://api.anthropic.com/v1/messages",
      {
        method: "POST",
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5",
          max_tokens: 16000,
          // Picking one video is a simple task: low effort and the basic search tool keep it fast
          output_config: { effort: "low" },
          tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3, allowed_domains: ["youtube.com"] }],
          messages,
        }),
      },
      300000
    );
    if (!res.ok) throw new Error(`anthropic_error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    data = await res.json();
    for (const block of data.content || []) {
      if (block.type !== "web_search_tool_result") continue;
      // Search errors come back as HTTP 200 with an error object instead of a result list
      if (!Array.isArray(block.content)) {
        log("web search error:", block.content?.error_code || JSON.stringify(block.content).slice(0, 200));
        continue;
      }
      for (const result of block.content) {
        const parsed = parseVideoUrl(result.url);
        if (parsed?.type === "youtube") seenIds.add(parsed.id);
      }
    }
    // A long server-side search can pause; resend the turn so it resumes.
    if (data.stop_reason !== "pause_turn") break;
    messages.splice(1, messages.length - 1, { role: "assistant", content: data.content });
  }
  if (data.stop_reason !== "end_turn") throw new Error(`stop_reason ${data.stop_reason}`);

  const text = data.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const pick = JSON.parse(extractJsonBlock(text));
  if (!pick.video_url) {
    log(`video: none (${seenIds.size} YouTube results checked) —`, pick.reason || "");
    return null;
  }
  const parsed = parseVideoUrl(pick.video_url);
  if (parsed?.type !== "youtube") throw new Error(`not a YouTube URL: ${pick.video_url}`);
  if (!seenIds.has(parsed.id)) throw new Error(`video ${parsed.id} was not in the ${seenIds.size} search results`);
  return verifyYouTube(parsed.id);
}

async function verifyYouTube(id) {
  const url = `https://www.youtube.com/watch?v=${id}`;
  const res = await fetchWithTimeout(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
  // 401 = embedding disabled by the owner, 404/400 = missing or private
  if (!res.ok) throw new Error(`oEmbed ${res.status} for ${url}`);
  const meta = await res.json();
  return { url, title: meta.title || null, channel: meta.author_name || null };
}

// --set-video <slug|filename> <url|none>: add, replace or remove a story's video by hand.
async function setVideo(target, rawUrl) {
  const registry = readRegistry();
  const entry = registry.find((r) => r.slug === target || r.filename === target || r.filename === `futurofood-article-${target}.html`);
  if (!entry) throw new Error(`no article "${target}" in the registry`);
  let video = { url: null, title: null, channel: null };
  if (rawUrl && rawUrl !== "none") {
    const parsed = parseVideoUrl(rawUrl);
    if (!parsed) throw new Error(`unsupported video URL: ${rawUrl} (YouTube, Vimeo or a .mp4/.webm/.ogg file)`);
    video = parsed.type === "youtube" ? await verifyYouTube(parsed.id) : { url: rawUrl, title: null, channel: null };
  }
  Object.assign(entry, { video_url: video.url, video_title: video.title, video_channel: video.channel });

  const pagePath = join(ROOT, entry.filename);
  const page = readFileSync(pagePath, "utf8");
  const re = /(<div class="feature-image media-frame" data-video-url=")[^"]*(")/;
  if (!re.test(page)) throw new Error(`no media frame in ${entry.filename}`);
  // A video is a change to the published story: dateModified moves to today
  const today = new Date().toISOString().slice(0, 10);
  writeFileSync(pagePath, page
    .replace(re, (_, a, b) => `${a}${escapeAttr(video.url || "")}${b}`)
    .replace(/"dateModified": "[^"]*"/, `"dateModified": "${today}"`));
  writeRegistry(registry);
  rebuildCards();
  buildSite({ root: ROOT, log });
  log(video.url ? `video set on ${entry.filename}: ${video.url}` : `video removed from ${entry.filename}`);
}

// --find-videos: search a video for each registry article that has none yet.
async function findMissingVideos() {
  const registry = readRegistry();
  const found = [];
  for (const entry of registry.filter((r) => !r.video_url)) {
    let video = null;
    try {
      video = await findVideo(
        { sourceName: entry.source_name, verifiedUrl: entry.source_url },
        { title_en: entry.title_en, deck_en: entry.deck_en }
      );
    } catch (e) {
      log("video search failed", entry.slug, e.message);
    }
    log(video ? `video for ${entry.slug}: ${video.url} (${video.channel})` : `no video for ${entry.slug}`);
    if (video) {
      await setVideo(entry.slug, video.url);
      found.push({ ...entry, video_url: video.url, video_title: video.title, video_channel: video.channel });
    }
  }
  if (process.env.REVIEW_SUMMARY_PATH && found.length) {
    writeFileSync(process.env.REVIEW_SUMMARY_PATH, [
      `El agente encontró video para ${found.length} artículo(s) ya publicados. **Nada cambia en el sitio hasta que hagas Merge.**`,
      "",
      ...found.flatMap((e) => [`- **${e.title_es}** → [${e.video_title || e.video_url}](${e.video_url})${e.video_channel ? ` — ${e.video_channel}` : ""}`]),
      "",
      "- [ ] Cada video trata de esa noticia (no de un tema general)",
      "",
      "**Para aceptar:** *Merge pull request*. **Para rechazar todo:** *Close pull request*. **Para quitar un solo video:** pídeselo a Claude con el número de este PR.",
      "",
    ].join("\n"));
  }
}

// ---------- rendering ----------

// Ends the run in red, with a reason Ana can read
function failRun(reason) {
  const line = reason.replace(/\s+/g, " ").trim().slice(0, 800);
  console.log(`::error::${line}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `reason=${line}\n`);
  process.exitCode = 1;
}

// Why no draft worked, from the errors of draftArticle()
export function draftFailureReason(errors) {
  if (!errors.length) return "Se encontraron noticias, pero ninguna trata de innovación alimentaria en América Latina o su país ya salió la semana pasada.";
  const api = errors.find((e) => e.startsWith("anthropic_error"));
  if (api) {
    const cause = /credit balance/i.test(api) ? "La cuenta de Anthropic no tiene saldo."
      : /^anthropic_error 40[13]/.test(api) ? "Anthropic rechazó la clave ANTHROPIC_API_KEY."
      : /^anthropic_error (429|5)/.test(api) ? "El servicio de Anthropic está saturado o con problemas; suele resolverse reintentando más tarde."
      : "Anthropic devolvió un error.";
    return `${cause} Detalle: ${api}`;
  }
  if (errors.every((e) => e.startsWith("not_latam_foodtech"))) return `Se revisaron ${errors.length} noticias y ninguna encaja con la línea editorial de FuturoFood.`;
  return `Fallaron los ${errors.length} intentos de redactar un artículo. Último error: ${errors.at(-1)}`;
}

function readSkipUrls() {
  const path = process.env.SKIP_URLS_PATH;
  if (!path || !existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
}

function readRegistry() {
  if (!existsSync(REGISTRY_PATH)) return [];
  try { return JSON.parse(readFileSync(REGISTRY_PATH, "utf8")); } catch { return []; }
}
function writeRegistry(list) {
  writeFileSync(REGISTRY_PATH, JSON.stringify(list, null, 2) + "\n");
}

export function readMarkerBlock(content, marker) {
  const re = new RegExp(`<!--\\s*AGENT:ARTICLES:START[^>]*-->([\\s\\S]*?)<!--\\s*AGENT:ARTICLES:END\\s*-->`);
  const m = content.match(re);
  if (!m) throw new Error(`markers not found in ${marker}`);
  return m[1];
}
export function replaceMarkerBlock(content, newInner) {
  const re = /(<!--\s*AGENT:ARTICLES:START[^>]*-->)([\s\S]*?)(<!--\s*AGENT:ARTICLES:END\s*-->)/;
  // Use a replacer function: a string replacement would treat "$1" in a title
  // like "raises $1.3M" as a backreference and inject the marker comment.
  return content.replace(re, (_, start, _inner, end) => `${start}\n${newInner}\n    ${end}`);
}

export function formatCardDate(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  const opts = { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" };
  return { en: d.toLocaleDateString("en-US", opts), es: d.toLocaleDateString("es", opts) };
}

// Heart icon (Feather "heart", MIT) for the blog's save button
const SAVE_BUTTON = `<button type="button" class="save-btn" aria-pressed="false" aria-label="Save article" data-es-aria-label="Guardar artículo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg></button>`;

// Share icon (Feather "share-2", MIT) next to the heart; share.js handles it
const CARD_SHARE_BUTTON = `<button type="button" class="card-share-btn" aria-label="Share this story" data-es-aria-label="Compartir esta historia" title="Share" data-es-title="Compartir"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg></button>`;

// Blog card: the title link stretches over the whole card (CSS), so the save
// button can sit on top as a real button instead of being nested in a link.
export function renderCard(entry) {
  const date = formatCardDate(entry.date_iso);
  return `    <article class="article-card" data-tag="${entry.tag_slug}" data-id="${entry.filename}">
      <div>
        <div class="card-top">
          <span class="tag tag-${entry.tag_slug}" data-es="${escapeAttr(entry.tag_es)}">${escapeHtml(entry.tag_en)}</span>
          <span class="card-readtime" data-es="${entry.read_minutes} min de lectura">${entry.read_minutes} min read</span>
          ${SAVE_BUTTON}
          ${CARD_SHARE_BUTTON}
        </div>
        <h3 class="card-title"><a class="card-link" href="${entry.filename}" data-es="${escapeAttr(entry.title_es)}">${escapeHtml(entry.title_en)}</a></h3>
        <p class="card-excerpt" data-es="${escapeAttr(entry.deck_es)}">${escapeHtml(entry.deck_en)}</p>
        <div class="card-bottom">
          <span class="card-date"><time datetime="${entry.date_iso}" data-es="${date.es}">${date.en}</time> · <span data-es="Fuente: ${escapeAttr(entry.source_name)}">Source: ${escapeHtml(entry.source_name)}</span></span>
          <span class="tag tag-${entry.tag_slug}" data-es="${escapeAttr(entry.tag_es)}">${escapeHtml(entry.tag_en)}</span>
        </div>
      </div>
      <div class="card-img media-frame is-thumb" data-video-url="${escapeAttr(entry.video_url || "")}"><span class="media-emoji" aria-hidden="true">${entry.emoji}</span></div>
    </article>`;
}

export function renderRelated(related) {
  if (related.length === 0) {
    return `      <div class="related-card">
        <div class="related-img">🧬</div>
        <div>
          <span class="related-tag" data-es="🧬 Cultivado en Lab">🧬 Lab-Grown</span>
          <div class="related-title-text" data-es="La agencia estatal de investigación de Brasil cultiva carne de pollo a partir de células">Brazil's state research agency is growing chicken meat from cells</div>
          <span class="related-date" data-es="Fuente: Embrapa · 6 min">Source: Embrapa · 6 min</span>
        </div>
      </div>`;
  }
  return related
    .slice(0, 3)
    .map(
      (r) => `      <div class="related-card">
        <div class="related-img">${r.emoji}</div>
        <div>
          <span class="related-tag" data-es="${escapeAttr(r.emoji + " " + r.tag_es)}">${escapeHtml(r.emoji + " " + r.tag_en)}</span>
          <div class="related-title-text" data-es="${escapeAttr(r.title_es)}">${escapeHtml(r.title_en)}</div>
          <span class="related-date" data-es="Fuente: ${escapeAttr(r.source_name)} · ${r.read_minutes} min">Source: ${escapeHtml(r.source_name)} · ${r.read_minutes} min</span>
        </div>
      </div>`
    )
    .join("\n");
}

// Shortens text at a word boundary (search-result limits)
function fitLength(text, max) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1).replace(/\s+\S*$/, "").replace(/[,;:—-]\s*$/, "") + "…";
}

export function renderArticlePage(draft, meta, related) {
  const template = readFileSync(TEMPLATE_PATH, "utf8");

  const takeawaysHtml = draft.takeaways
    .map((t) => `        <li><span class="takeaway-arrow">→</span> <span data-es="${escapeAttr(t.es)}">${escapeHtml(t.en)}</span></li>`)
    .join("\n");

  const bodyBlocks = draft.body.map((block, i) => {
    if (block.type === "h2") {
      const id = `s${i}-${slugify(block.en).slice(0, 30)}`;
      return { html: `    <h2 id="${id}" data-es="${escapeAttr(block.es)}">${escapeHtml(block.en)}</h2>`, toc: { id, en: block.en, es: block.es } };
    }
    return { html: `    <p data-es="${escapeAttr(block.es)}">${escapeHtml(block.en)}</p>`, toc: null };
  });
  const bodyHtml = bodyBlocks.map((b) => b.html).join("\n\n");
  const tocHtml = bodyBlocks
    .filter((b) => b.toc)
    .map((b) => `        <li class="toc-item"><a href="#${b.toc.id}" data-es="${escapeAttr(b.toc.es)}">${escapeHtml(b.toc.en)}</a></li>`)
    .join("\n");

  const tagsHtml = [
    `      <span class="article-tag-item" data-es="${escapeAttr(draft.tag_es)}">${escapeHtml(draft.tag_en)}</span>`,
    `      <span class="article-tag-item">LATAM</span>`,
    `      <span class="article-tag-item" data-es="Tecnología Alimentaria">Food Tech</span>`,
  ].join("\n");

  // Reading time at 200 words per minute (deck, takeaways and body, English)
  const words = (t) => String(t).split(/\s+/).filter(Boolean).length;
  const wordCount = words(draft.deck_en) + draft.takeaways.reduce((n, t) => n + words(t.en), 0) + draft.body.reduce((n, b) => n + words(b.en), 0);
  const readMinutes = Math.max(1, Math.ceil(wordCount / 200));

  const keywords = (Array.isArray(draft.keywords_en) && draft.keywords_en.length
    ? draft.keywords_en
    : [draft.tag_en, "food tech", "Latin America"]).map((k) => String(k).trim()).filter(Boolean)
    .filter((k, i, all) => all.findIndex((x) => x.toLowerCase() === k.toLowerCase()) === i).slice(0, 8);
  const longDate = { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" };
  const dateHuman = new Date(`${meta.date_iso}T12:00:00Z`).toLocaleDateString("en-US", longDate);
  const dateHumanEs = new Date(`${meta.date_iso}T12:00:00Z`).toLocaleDateString("es", longDate);

  const replacements = {
    "{{TITLE_EN}}": escapeHtml(draft.title_en),
    // SEO: title ≤ 60 characters with the suffix, description ≤ 155
    "{{SEO_TITLE}}": escapeHtml(`${fitLength(draft.seo_title_en || draft.title_en, 47)} | FuturoFood`),
    "{{META_DESC_ATTR}}": escapeAttr(fitLength(draft.meta_description_en || draft.deck_en, 155)),
    "{{SEO_TITLE_ES_ATTR}}": escapeAttr(`${fitLength(draft.seo_title_es || draft.title_es, 47)} | FuturoFood`),
    "{{META_DESC_ES_ATTR}}": escapeAttr(fitLength(draft.meta_description_es || draft.deck_es, 155)),
    "{{META_DESC_JSON}}": escapeJson(fitLength(draft.meta_description_en || draft.deck_en, 155)),
    "{{KEYWORDS_ATTR}}": escapeAttr(keywords.join(", ")),
    "{{KEYWORDS_JSON}}": JSON.stringify(keywords),
    "{{TAG_EN_JSON}}": escapeJson(draft.tag_en),
    "{{SOURCE_URL_JSON}}": escapeJson(meta.source_url),
    "{{TITLE_EN_ATTR}}": escapeAttr(draft.title_en),
    "{{TITLE_ES_ATTR}}": escapeAttr(draft.title_es),
    "{{TITLE_EN_JSON}}": escapeJson(draft.title_en),
    "{{DECK_EN}}": escapeHtml(draft.deck_en),
    "{{DECK_EN_ATTR}}": escapeAttr(draft.deck_en),
    "{{DECK_ES_ATTR}}": escapeAttr(draft.deck_es),
    "{{DECK_EN_JSON}}": escapeJson(draft.deck_en),
    "{{TAG_EN}}": escapeHtml(draft.tag_en),
    "{{TAG_ES}}": escapeHtml(draft.tag_es),
    "{{EMOJI}}": draft.emoji,
    "{{SOURCE_NAME}}": escapeHtml(meta.source_name),
    "{{SOURCE_URL}}": meta.source_url,
    "{{READ_MINUTES}}": String(readMinutes),
    "{{DATE_ISO}}": meta.date_iso,
    "{{DATE_HUMAN}}": dateHuman,
    "{{DATE_HUMAN_ES}}": dateHumanEs,
    "{{VIDEO_URL_ATTR}}": escapeAttr(meta.video_url || ""),
    "{{PAGE_PATH}}": meta.page_path,
    "{{TAKEAWAYS_HTML}}": takeawaysHtml,
    "{{BODY_HTML}}": bodyHtml,
    "{{TAGS_HTML}}": tagsHtml,
    "{{TOC_HTML}}": tocHtml,
    "{{RELATED_HTML}}": renderRelated(related),
  };

  let html = template;
  for (const [token, value] of Object.entries(replacements)) {
    html = html.split(token).join(value);
  }
  return { html, readMinutes };
}

// ---------- main ----------

// Re-renders the generated cards in futurofood-blog.html from the registry —
// use after changing renderCard() so existing cards pick up the new markup.
function rebuildCards() {
  const registry = readRegistry();
  const blogHtml = readFileSync(BLOG_PATH, "utf8");
  readMarkerBlock(blogHtml, "futurofood-blog.html");
  writeFileSync(BLOG_PATH, replaceMarkerBlock(blogHtml, registry.map(renderCard).join("\n\n")));
  log(`Rebuilt ${registry.length} card(s) from the registry.`);
}

async function main() {
  if (process.argv.includes("--rebuild-cards")) { rebuildCards(); buildSite({ root: ROOT, log }); return; }
  if (process.argv.includes("--find-videos")) return findMissingVideos();
  const setVideoAt = process.argv.indexOf("--set-video");
  if (setVideoAt !== -1) return setVideo(process.argv[setVideoAt + 1], process.argv[setVideoAt + 2]);
  const dryRun = process.argv.includes("--dry-run");
  if (!dryRun && !process.env.ANTHROPIC_API_KEY) {
    // (use --dry-run to test the feed/verify pipeline without it)
    failRun("Falta la clave ANTHROPIC_API_KEY en los secretos del repositorio.");
    return;
  }

  const registry = readRegistry();
  const usedUrls = new Set(registry.map((r) => r.source_url));
  const skipUrls = readSkipUrls();
  for (const url of skipUrls) usedUrls.add(url);
  log(`${skipUrls.length} source(s) from earlier review PRs will be skipped`);

  log("fetching RSS candidates...");
  const candidates = await fetchCandidates();
  log(`found ${candidates.length} raw candidates`);

  const verified = [];
  for (const c of candidates) {
    if (verified.length >= MAX_POOL) break;
    const v = await verifyAndFetchExcerpt(c);
    if (!v) continue;
    if (usedUrls.has(v.verifiedUrl)) continue;
    if (verified.filter((x) => x.sourceName === v.sourceName).length >= MAX_PER_OUTLET) continue;
    verified.push(v);
    usedUrls.add(v.verifiedUrl);
  }
  log(`${verified.length} verified, unpublished sources`);

  if (verified.length < TARGET_ARTICLES) {
    log(`Only ${verified.length} verified sources found (need ${TARGET_ARTICLES}). Publishing what we have.`);
  }
  if (verified.length === 0) {
    const down = [...FEED_STATS.values()].filter((n) => n === null).length;
    failRun(`No se encontró ninguna noticia nueva y verificable. Fuentes consultadas: ${FEED_STATS.size}; no respondieron: ${down}; noticias candidatas: ${candidates.length}.`);
    return;
  }

  // Country + category of every source, then this week's order
  let triaged;
  if (dryRun) {
    triaged = verified.map((v) => ({ ...v, country: detectCountry(v.title, v.excerpt, v.countryHint), category: null, fits: true }));
  } else {
    try {
      triaged = await triageCandidates(verified);
    } catch (e) {
      log("triage failed — countries from keywords, no category rotation", e.message);
      triaged = verified.map((v) => ({ ...v, country: detectCountry(v.title, v.excerpt, v.countryHint), category: null, fits: true }));
    }
  }
  const categoryCounts = {};
  for (const s of readStories(readFileSync(BLOG_PATH, "utf8"))) categoryCounts[s.tag] = (categoryCounts[s.tag] || 0) + 1;
  const todayIso = new Date().toISOString().slice(0, 10);
  const plan = planWeek(triaged, registry, categoryCounts, todayIso);
  log(`rotation: blocked (last week) ${plan.blocked.map(countryLabel).join(", ") || "none"} · low categories ${plan.low.join(", ")} · low pick ${plan.lowPick ? `${plan.lowPick.category}: ${plan.lowPick.candidate.title}` : "none available"}`);
  for (const c of plan.order) log(` - [${countryLabel(c.country)} · ${c.category || "?"}] ${c.title}`);

  if (dryRun) {
    log("--dry-run: skipping Claude drafting and file writes.");
    return;
  }

  let blogHtml = readFileSync(BLOG_PATH, "utf8");
  readMarkerBlock(blogHtml, "futurofood-blog.html"); // throws if markers missing

  const newRegistryEntries = [];

  const draftErrors = [];
  let attempts = 0;
  for (const candidate of plan.order) {
    if (newRegistryEntries.length >= TARGET_ARTICLES || attempts++ >= MAX_ATTEMPTS) break;
    let draft;
    try {
      draft = await draftArticle(candidate);
    } catch (e) {
      log("draft failed, skipping", candidate.title, e.message);
      draftErrors.push(e.message);
      continue;
    }

    const baseSlug = slugify(draft.title_en) || slugify(candidate.title) || "story";
    let slug = baseSlug;
    let n = 2;
    while (registry.some((r) => r.slug === slug) || existsSync(join(ROOT, `futurofood-article-${slug}.html`))) {
      slug = `${baseSlug}-${n++}`;
    }
    const filename = `futurofood-article-${slug}.html`;

    let video = null;
    try {
      video = await findVideo(candidate, draft);
      log(video ? `video: ${video.url} (${video.channel})` : "no matching video — placeholder");
    } catch (e) {
      log("video search failed — placeholder", e.message);
    }

    const meta = { source_name: candidate.sourceName, source_url: candidate.verifiedUrl, date_iso: todayIso, video_url: video?.url, page_path: filename.replace(/\.html$/, "") };
    const related = registry.slice(0, 3);
    const { html, readMinutes } = renderArticlePage(draft, meta, related);

    writeFileSync(join(ROOT, filename), html);
    log("wrote", filename);
    // Link-preview card (og/<page>.jpg); falls back to og-default.jpg on failure
    try {
      await updateOgCards([filename], log);
    } catch (e) {
      log("og card failed — default preview image", e.message);
    }

    const entry = {
      slug,
      filename,
      title_en: draft.title_en,
      title_es: draft.title_es,
      deck_en: draft.deck_en,
      deck_es: draft.deck_es,
      tag_slug: draft.tag_slug,
      country: candidate.country,
      ...(candidate.perspective === "advocacy" ? { advocacy_source: true } : {}),
      ...(candidate.perspective === "official" ? { official_source: true } : {}),
      tag_en: draft.tag_en,
      tag_es: draft.tag_es,
      emoji: draft.emoji,
      read_minutes: readMinutes,
      source_name: candidate.sourceName,
      source_url: candidate.verifiedUrl,
      date_iso: todayIso,
      video_url: video?.url ?? null,
      video_title: video?.title ?? null,
      video_channel: video?.channel ?? null,
    };
    registry.unshift(entry);
    newRegistryEntries.push(entry);
  }

  if (newRegistryEntries.length === 0) {
    failRun(`No se pudo escribir ningún artículo. ${draftFailureReason(draftErrors)}`);
    return;
  }

  // Cards are always rendered from the registry (newest first), the same way
  // --rebuild-cards does, so the markup stays consistent across runs.
  blogHtml = replaceMarkerBlock(blogHtml, registry.map(renderCard).join("\n\n"));
  writeFileSync(BLOG_PATH, blogHtml);

  writeRegistry(registry);
  // Spanish pages (es/), hreflang and sitemap.xml with both languages
  buildSite({ root: ROOT, log });

  log(`Done. Published ${newRegistryEntries.length} article(s):`);
  for (const e of newRegistryEntries) log(` - ${e.filename} (${e.source_name})`);

  if (process.env.REVIEW_SUMMARY_PATH) {
    writeFileSync(process.env.REVIEW_SUMMARY_PATH, renderReviewSummary(newRegistryEntries, process.env.PREVIEW_BASE_URL, rotationNotes(plan, newRegistryEntries, watchNotes(registry, newRegistryEntries, todayIso))));
  }
}

// What the review PR says about this week's rotation
// Watched feeds (FEEDS[].watch): a warning when one has brought no published
// story for `days` days — counted from the later of `since` and its last story.
export function watchNotes(registry, entries, todayIso, stats = FEED_STATS) {
  const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const day = (iso) => Date.parse(`${iso}T12:00:00Z`);
  return FEEDS.filter((f) => f.watch).flatMap((f) => {
    const h = host(f.url);
    const name = KNOWN_OUTLETS[h] || h;
    const dates = [...registry, ...entries].filter((e) => host(e.source_url) === h).map((e) => e.date_iso).sort();
    const last = dates[dates.length - 1];
    const from = last && last > f.watch.since ? last : f.watch.since;
    const days = Math.floor((day(todayIso) - day(from)) / 864e5);
    if (days < f.watch.days) return [];
    const n = stats.get(f.url);
    const week = n == null ? "esta semana su feed no respondió" : `esta semana pasaron su filtro ${n} nota${n === 1 ? "" : "s"}`;
    return [`- ⚠️ **${name}:** ninguna historia publicada en ${days} días (${last ? `la última fue del ${last}` : `está en el agente desde el ${f.watch.since}`}); ${week}. Evalúa si conviene quitarla.`];
  });
}

export function rotationNotes(plan, entries, watch = []) {
  const notes = [];
  notes.push(`- **Países:** ${entries.map((e) => countryLabel(e.country)).join(", ")}${plan.blocked.length ? ` · se evitó ${plan.blocked.map(countryLabel).join(", ")} porque salió la semana pasada` : ""}`);
  const lowNames = plan.low.map((c) => CATEGORIES[c].es).join(", ");
  const lowDone = entries.find((e) => plan.low.includes(e.tag_slug));
  notes.push(lowDone
    ? `- **Categoría con pocas publicaciones:** ${CATEGORIES[lowDone.tag_slug].es} («${lowDone.title_es}»)`
    : `- **Categoría con pocas publicaciones:** ⚠️ esta semana no hubo fuentes verificables de ${lowNames}. No se inventó ninguna historia para cumplir la regla.`);
  const missing = ROTATION.filter((c) => !plan.order.some((o) => o.country === c) && !plan.blocked.includes(c));
  if (missing.length) notes.push(`- **Sin fuentes verificables esta semana de:** ${missing.map(countryLabel).join(", ")}`);
  return [...notes, ...watch];
}

export function renderReviewSummary(entries, previewBaseUrl, rotation = []) {
  const articles = entries.map((e, i) => {
    const preview = previewBaseUrl ? `${previewBaseUrl.replace(/\/$/, "")}/${e.filename.replace(/\.html$/, "")}` : null;
    return [
      `### ${i + 1}. ${e.title_es}`,
      `*${e.title_en}*`,
      "",
      `- **Categoría:** ${e.tag_es}`,
      // The workflow parses this exact "**Fuente:** [name](url)" line to remember
      // sources from earlier review PRs — keep the format if you edit it.
      `- **Fuente:** [${e.source_name}](${e.source_url})`,
      e.video_url
        ? `- **Video:** [${e.video_title || e.video_url}](${e.video_url})${e.video_channel ? ` — ${e.video_channel}` : ""}`
        : "- **Video:** ninguno — se muestra el placeholder",
      e.country ? `- **País:** ${countryLabel(e.country)}` : null,
      e.advocacy_source ? "- ⚠️ **Fuente con mirada activista:** revisa que el texto cuente solo hechos verificables y atribuya las posturas a quien las dice" : null,
      e.official_source ? "- 🏛️ **Fuente oficial:** revisa que las cifras y anuncios aparezcan atribuidos al Ministerio («según el Ministerio de Agricultura y Ganadería…»)" : null,
      preview
        ? `- **Vista previa:** [en español](${preview.replace(/\/(futurofood-article[^/]*)$/, "/es/$1")}) · [en inglés](${preview})`
        : `- **Archivo:** \`${e.filename}\` (y \`es/${e.filename}\`)`,
    ].filter((line) => line !== null).join("\n");
  });
  return [
    `El agente semanal preparó ${entries.length} artículo(s). **Nada se publica hasta que hagas Merge.**`,
    "",
    ...articles.flatMap((a) => [a, ""]),
    ...(rotation.length ? ["### Rotación de esta semana", ...rotation, ""] : []),
    "### Antes de aprobar",
    "- [ ] Encaja con la promesa: *historias de quienes cultivan, investigan y emprenden para cambiar el sistema*, y el título nombra a quién y qué cambia",
    "- [ ] Las cifras y nombres coinciden con la fuente",
    "- [ ] La noticia es de verdad sobre Latinoamérica",
    "- [ ] La categoría es la correcta",
    "- [ ] El español suena natural (ojo con calcos del portugués o del inglés)",
    "- [ ] Si hay video, trata de esta noticia (no de un tema general)",
    "",
    "**Para publicar:** botón *Merge pull request*. Cloudflare lo sube a futurofood.com en unos 2 minutos.",
    "**Para descartar todo:** *Close pull request*.",
    "**Para quitar un solo artículo, cambiar o quitar un video, o corregir texto:** pídeselo a Claude indicando el número de este PR.",
    "",
  ].join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch((e) => {
    console.error("[content-agent] fatal:", e);
    failRun(`El agente se detuvo por un error inesperado: ${e.message}`);
  });
}
