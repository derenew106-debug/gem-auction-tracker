/**
 * 佳士得（Christie's）2022 年彩色寶石國際拍賣爬蟲
 *
 * 零衝突專屬寫入檔案：
 * 1. scripts/workers/christies-2022.mjs
 * 2. data/raw/christies/2022.json
 * 3. data/raw/christies/2022.meta.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFxRates } from '../../lib/fx.mjs';
import { normalizeLotRecord, validateRecord } from '../../lib/schema.mjs';
import { classifyGemCategory } from '../../lib/gem-parser.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const HOUSE = 'christies';
const TARGET_YEAR = 2022;
const MAX_CONCURRENCY = 3;
const REQUEST_DELAY_MS = 220;
const MAX_RETRIES = 3;
const MAX_PAGES_PER_SALE = 100;

const OUTPUT_DIR = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE);
const OUTPUT_DATA_PATH = path.join(OUTPUT_DIR, `${TARGET_YEAR}.json`);
const OUTPUT_META_PATH = path.join(OUTPUT_DIR, `${TARGET_YEAR}.meta.json`);

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.christies.com/results',
};

const HTML_HEADERS = {
  'User-Agent': DEFAULT_HEADERS['User-Agent'],
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.christies.com/results',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// 全域禮貌限速與併發控制（併發 <= 3，出發間隔 >= 220ms，失敗重試 <= 3）
// ---------------------------------------------------------------------------
let activeRequests = 0;
let nextAllowedStartTime = 0;
const waitQueue = [];

function acquireSlot() {
  return new Promise((resolve) => {
    const tryStart = () => {
      if (activeRequests >= MAX_CONCURRENCY) {
        waitQueue.push(tryStart);
        return;
      }
      const now = Date.now();
      const delay = Math.max(0, nextAllowedStartTime - now);
      nextAllowedStartTime = Math.max(now, nextAllowedStartTime) + REQUEST_DELAY_MS;
      activeRequests += 1;
      if (delay > 0) {
        setTimeout(resolve, delay);
      } else {
        resolve();
      }
    };
    tryStart();
  });
}

function releaseSlot() {
  activeRequests = Math.max(0, activeRequests - 1);
  if (waitQueue.length > 0 && activeRequests < MAX_CONCURRENCY) {
    const next = waitQueue.shift();
    next();
  }
}

async function politeFetch(url, { headers = DEFAULT_HEADERS, expectJson = true, timeoutMs = 25000 } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    await acquireSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: controller.signal, redirect: 'follow' });
      clearTimeout(timer);
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`HTTP ${res.status}: ${body.slice(0, 160)}`);
        err.status = res.status;
        throw err;
      }
      return expectJson ? await res.json() : await res.text();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      // 404 不重試
      if (err?.status === 404) break;
      if (attempt < MAX_RETRIES) {
        await sleep(600 * attempt);
      }
    } finally {
      releaseSlot();
    }
  }
  throw lastErr || new Error(`Request failed: ${url}`);
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// HTML 解碼與清理工具
// ---------------------------------------------------------------------------
const NAMED_HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '—',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  hellip: '...',
  deg: '°',
  times: 'x',
  frac12: '1/2',
  frac14: '1/4',
  frac34: '3/4',
  uuml: 'ü',
  Uuml: 'Ü',
  eacute: 'é',
  Eacute: 'É',
  egrave: 'è',
  Egrave: 'È',
  ecirc: 'ê',
  agrave: 'à',
  aacute: 'á',
  acirc: 'â',
  auml: 'ä',
  ccedil: 'ç',
  iacute: 'í',
  icirc: 'î',
  iuml: 'ï',
  ntilde: 'ñ',
  oacute: 'ó',
  ocirc: 'ô',
  ouml: 'ö',
  uacute: 'ú',
  ucirc: 'û',
  pound: '£',
  euro: '€',
  yen: '¥',
};

function decodeHtmlEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      if (cp === 0x2044) return '/'; // fraction slash
      if (cp === 0x00a0) return ' ';
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      if (cp === 0x2044) return '/';
      if (cp === 0x00a0) return ' ';
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (full, name) =>
      Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, name) ? NAMED_HTML_ENTITIES[name] : full
    );
}

function htmlToCleanText(html) {
  if (!html || typeof html !== 'string') return '';
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  const decoded = decodeHtmlEntities(withBreaks);
  return decoded
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// 欄位解析輔助函式
// ---------------------------------------------------------------------------
function parseFilterIds(raw) {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') return raw.split(/[\s,|]+/).filter(Boolean);
  if (raw && typeof raw === 'object') return Object.values(raw).flat().map(String);
  return [];
}

function extractIsoDateFromField(value) {
  if (!value || typeof value !== 'string') return null;
  const m = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function getSaleDate(ev) {
  // 以實際結拍日 end_date 為主，若無則用 start_date
  return extractIsoDateFromField(ev.end_date) || extractIsoDateFromField(ev.start_date) || null;
}

function extractSaleNumber(subtitle) {
  if (!subtitle || typeof subtitle !== 'string') return null;
  const m = subtitle.match(/Auction\s+(\d+)/i);
  return m ? m[1] : null;
}

function extractCurrencyFromText(text) {
  if (!text || typeof text !== 'string') return null;
  const upper = text.trim().toUpperCase();
  const codeMatch = upper.match(/\b(USD|HKD|CHF|GBP|EUR|CNY|RMB|JPY|TWD)\b/);
  if (codeMatch) {
    return codeMatch[1] === 'RMB' ? 'CNY' : codeMatch[1];
  }
  if (/US\$/.test(upper)) return 'USD';
  if (/HK\$/.test(upper)) return 'HKD';
  if (/S\.?FR\.?/.test(upper)) return 'CHF';
  if (/£/.test(upper)) return 'GBP';
  if (/€/.test(upper)) return 'EUR';
  if (/¥|CN¥/.test(upper)) return 'CNY';
  if (/\$/.test(upper)) return 'USD';
  return null;
}

function inferCurrencyFromLocation(location) {
  const loc = String(location || '').toLowerCase();
  if (loc.includes('hong kong')) return 'HKD';
  if (loc.includes('geneva') || loc.includes('zurich')) return 'CHF';
  if (loc.includes('london')) return 'GBP';
  if (loc.includes('paris') || loc.includes('milan') || loc.includes('amsterdam')) return 'EUR';
  if (loc.includes('shanghai') || loc.includes('beijing')) return 'CNY';
  if (loc.includes('new york') || loc.includes('los angeles') || loc.includes('dubai')) return 'USD';
  return 'USD';
}

function parseNumericPrice(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : null;
  const cleaned = String(val).replace(/[^0-9.]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function cleanLotUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let full = rawUrl.trim();
  if (!full) return null;
  if (full.startsWith('/')) {
    full = `https://www.christies.com${full}`;
  }
  try {
    const u = new URL(full);
    u.searchParams.delete('ldp_breadcrumb');
    if (u.hostname.endsWith('christies.com') && /\/(?:en\/)?sso$/i.test(u.pathname)) {
      const onlineUrl = new URL('https://onlineonly.christies.com/sso');
      for (const [k, v] of u.searchParams.entries()) {
        onlineUrl.searchParams.set(k, v);
      }
      return onlineUrl.toString();
    }
    return u.toString();
  } catch {
    return full;
  }
}

function cleanImageUrl(imageObj) {
  const candidates = [
    imageObj?.image_src,
    imageObj?.image_desktop_src,
    imageObj?.image_tablet_src,
    imageObj?.image_mobile_src,
  ].filter((u) => typeof u === 'string' && u.trim());

  const urls = [];
  for (const raw of candidates) {
    let u = raw.trim();
    if (u.startsWith('/')) u = `https://www.christies.com${u}`;
    if (/^https?:\/\//i.test(u) && !urls.includes(u)) {
      urls.push(u);
    }
  }
  return {
    image_url: urls[0] || null,
    image_urls: urls,
  };
}

/**
 * 處理 Christie's 標題結構：
 * 通常 title_primary_txt 是主品名，但少數拍品會把品牌放 title_primary_txt、品名放 title_secondary_txt。
 */
function resolveLotTitles(lot) {
  const p = decodeHtmlEntities(String(lot.title_primary_txt || '')).trim();
  const s = decodeHtmlEntities(String(lot.title_secondary_txt || '')).trim();
  const t = decodeHtmlEntities(String(lot.title_tertiary_txt || '')).trim();

  const gemOrJewelryRe =
    /\b(?:ruby|rubies|sapphire|sapphires|emerald|emeralds|diamond|diamonds|spinel|para[ií]ba|alexandrite|padparadscha|ring|earrings?|necklace|bracelet|brooch|pendant|tiara|suite|parure|cufflinks?|bangle|choker|jewel)\b/i;

  if (p && s && !gemOrJewelryRe.test(p) && gemOrJewelryRe.test(s)) {
    return {
      title: s,
      subtitle: [p, t].filter(Boolean).join(' | ') || null,
    };
  }
  return {
    title: p || s || t || '',
    subtitle: [p ? s : '', t].filter(Boolean).join(' | ') || null,
  };
}

// ---------------------------------------------------------------------------
// 單品詳情頁補抓（僅在已成交、屬 7 大彩寶候選但列表 description 缺 8 大證書時觸發）
// ---------------------------------------------------------------------------
const LAB_HINT_RE =
  /\b(?:G\.?I\.?A\.?|S\.?S\.?E\.?F\.?|G[üu]belin|Guebelin|A\.?G\.?L\.?|G\.?R\.?S\.?|A\.?I\.?G\.?S\.?|Lotus\s+Gemology|C\.?G\.?L\.?|Gemological\s+Institute|Swiss\s+Gemmological|American\s+Gemological|GemResearch\s+Swisslab|Asian\s+Institute\s+of\s+Gemological|Central\s+Gem\s+Laboratory)\b/i;

function extractDetailPageExtraText(html) {
  if (!html || typeof html !== 'string') return '';
  const chunks = [];

  // 1. 擷取頁面中可能內嵌的 JSON 區塊（例如 window.__INITIAL_STATE__ / lot_essay / description / pre_lot_text）
  const jsonFieldPatterns = [
    /"(?:lot_essay|catalogue_note|catalog_note|special_notice|pre_lot_text|provenance|description_txt|lot_description|gem_report|certificate_text)"\s*:\s*"((?:[^"\\]|\\.)+)"/gi,
  ];
  for (const re of jsonFieldPatterns) {
    let m;
    while ((m = re.exec(html)) !== null) {
      try {
        const unescaped = JSON.parse(`"${m[1]}"`);
        const cleaned = htmlToCleanText(unescaped);
        if (cleaned.length >= 15) chunks.push(cleaned);
      } catch {
        // 略過解析失敗的片段
      }
    }
  }

  // 2. 若未從 JSON 抓到任何證書詞，從去除了 script/style 的正文文字中擷取含證書詞的上下文片段
  const joinedJson = chunks.join('\n');
  if (!LAB_HINT_RE.test(joinedJson)) {
    const bodyText = htmlToCleanText(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    );
    const lines = bodyText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    for (let i = 0; i < lines.length; i += 1) {
      if (LAB_HINT_RE.test(lines[i])) {
        const windowText = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 4)).join('\n');
        chunks.push(windowText);
      }
    }
  }

  // 去重合併
  const unique = [];
  for (const c of chunks) {
    if (c && !unique.includes(c)) unique.push(c);
  }
  return unique.join('\n\n').trim();
}

// ---------------------------------------------------------------------------
// Step 1: 取得 2022 全年珠寶相關場次清單
// ---------------------------------------------------------------------------
async function fetchTargetSales(errors) {
  const allEvents = new Map();
  const categoryMap = new Map();

  // 掃描 2022 年 1..12 月，以及跨年邊界 2021-12 與 2023-01 以免漏掉跨年結拍場次
  const monthQueries = [
    { year: TARGET_YEAR - 1, month: 12 },
    ...Array.from({ length: 12 }, (_, i) => ({ year: TARGET_YEAR, month: i + 1 })),
    { year: TARGET_YEAR + 1, month: 1 },
  ];

  for (const q of monthQueries) {
    const url = `https://www.christies.com/api/discoverywebsite/auctioncalendar/auctionresults?language=en&month=${q.month}&year=${q.year}`;
    try {
      const json = await politeFetch(url);
      for (const grp of json?.filters?.groups || []) {
        if (grp.type === 'category' || grp.title_txt === 'Category') {
          for (const f of grp.filters || []) {
            categoryMap.set(String(f.id), String(f.label_txt || ''));
          }
        }
      }
      for (const ev of json?.events || []) {
        const eid = String(ev.event_id || '').trim();
        if (!eid) continue;
        if (!allEvents.has(eid)) {
          allEvents.set(eid, ev);
        }
      }
    } catch (err) {
      const msg = `Calendar fetch failed (${q.year}-${String(q.month).padStart(2, '0')}): ${err.message}`;
      console.error(`  [warn] ${msg}`);
      errors.push(msg);
    }
  }

  // 識別 Jewellery 類別 filter ID（Christie's 為 category_9: "Jewellery, Watches & Handbags"）
  const jewelCategoryIds = new Set();
  const antiquitiesCategoryIds = new Set();
  for (const [id, label] of categoryMap.entries()) {
    if (/jewel|joailler|gem/i.test(label)) jewelCategoryIds.add(id);
    if (/antiquit/i.test(label)) antiquitiesCategoryIds.add(id);
  }

  const jewelKeywordRe =
    /\b(?:jewels?|jewell?ery|joaillerie|gemstones?|diamonds?|rub(?:y|ies)|sapphires?|emeralds?|spinels?|para[ií]ba|alexandrites?|bijoux)\b/i;
  const pureNonJewelLuxuryRe =
    /\b(?:watches?|watchmaking|horolog\w*|panerai|timepieces?|complications?|handbags?|bags?|orange\s+box)\b/i;

  const targetSales = [];
  for (const ev of allEvents.values()) {
    const saleDate = getSaleDate(ev);
    if (!saleDate || !saleDate.startsWith(`${TARGET_YEAR}-`)) continue;

    const title = decodeHtmlEntities(String(ev.title_txt || '')).trim();
    const subtitle = decodeHtmlEntities(String(ev.subtitle_txt || '')).trim();
    const fids = parseFilterIds(ev.filter_ids);

    const hasJewelCategory = fids.some((id) => jewelCategoryIds.has(id));
    const isAntiquitiesOnly = fids.some((id) => antiquitiesCategoryIds.has(id)) && !hasJewelCategory;
    if (isAntiquitiesOnly) continue;

    const hasJewelTitle = jewelKeywordRe.test(`${title} ${subtitle}`);
    const isPureWatchOrBag = pureNonJewelLuxuryRe.test(title) && !hasJewelTitle;

    if (hasJewelTitle || (hasJewelCategory && !isPureWatchOrBag)) {
      targetSales.push({
        event_id: String(ev.event_id),
        sale_number: extractSaleNumber(subtitle),
        title,
        subtitle,
        location: decodeHtmlEntities(String(ev.location_txt || '')).trim() || null,
        sale_date: saleDate,
        start_date: extractIsoDateFromField(ev.start_date),
        end_date: extractIsoDateFromField(ev.end_date),
        is_live: Boolean(ev.is_live),
        landing_url: ev.landing_url || null,
        filter_ids: ev.filter_ids || null,
      });
    }
  }

  targetSales.sort((a, b) => a.sale_date.localeCompare(b.sale_date) || a.event_id.localeCompare(b.event_id));
  return targetSales;
}

// ---------------------------------------------------------------------------
// Step 2: 翻頁抓取單一場次所有拍品
// ---------------------------------------------------------------------------
async function fetchSaleLots(sale, errors) {
  // 依場次性質決定嘗試的 saletype 順序（OnlineSale 失敗時退回 Sale，反之亦然）
  const candidateSaleTypes = sale.is_live ? ['Sale', 'OnlineSale', ''] : ['Sale', 'OnlineSale', ''];

  let chosenSaleType = null;
  let firstPageData = null;

  for (const st of candidateSaleTypes) {
    const stParam = st ? `&saletype=${encodeURIComponent(st)}` : '';
    const url = `https://www.christies.com/api/discoverywebsite/auctionpages/lotsearch?language=en&saleid=${encodeURIComponent(
      sale.event_id
    )}${stParam}&page=1&sortby=LotNumber&action=paging`;
    try {
      const json = await politeFetch(url);
      const lots = Array.isArray(json?.lots) ? json.lots : [];
      if (lots.length > 0) {
        chosenSaleType = st || '(none)';
        firstPageData = { json, stParam };
        break;
      }
    } catch (err) {
      errors.push(`Sale ${sale.event_id} saletype=${st || 'none'} page=1 failed: ${err.message}`);
    }
  }

  if (!firstPageData) {
    return { lots: [], saletypeUsed: null };
  }

  const allLots = [];
  const seenObjectIds = new Set();

  const appendLots = (lots) => {
    let added = 0;
    for (const lot of lots) {
      const key = String(lot.object_id || lot.lot_id_txt || Math.random());
      if (seenObjectIds.has(key)) continue;
      seenObjectIds.add(key);
      allLots.push(lot);
      added += 1;
    }
    return added;
  };

  appendLots(firstPageData.json.lots || []);
  const totalExpected = Number(firstPageData.json.total_hits_filtered || 0);

  for (let page = 2; page <= MAX_PAGES_PER_SALE; page += 1) {
    if (totalExpected > 0 && allLots.length >= totalExpected) break;
    const url = `https://www.christies.com/api/discoverywebsite/auctionpages/lotsearch?language=en&saleid=${encodeURIComponent(
      sale.event_id
    )}${firstPageData.stParam}&page=${page}&sortby=LotNumber&action=paging`;
    try {
      const json = await politeFetch(url);
      const lots = Array.isArray(json?.lots) ? json.lots : [];
      if (lots.length === 0) break;
      const added = appendLots(lots);
      if (added === 0) break;
    } catch (err) {
      const msg = `Sale ${sale.event_id} page=${page} failed: ${err.message}`;
      console.error(`  [warn] ${msg}`);
      errors.push(msg);
      break;
    }
  }

  return { lots: allLots, saletypeUsed: chosenSaleType };
}

// ---------------------------------------------------------------------------
// Step 3: 轉換單一 lot -> normalizeLotRecord()（必要時補抓單品詳情頁）
// ---------------------------------------------------------------------------
function buildRawLotInput(lot, sale, extraCatalogueNote = '') {
  const { title, subtitle } = resolveLotTitles(lot);
  const description = htmlToCleanText(lot.description_txt || '');
  const realizedOrig = parseNumericPrice(lot.price_realised);
  const estimateLowOrig = parseNumericPrice(lot.estimate_low);
  const estimateHighOrig = parseNumericPrice(lot.estimate_high);

  const currency =
    extractCurrencyFromText(lot.price_realised_txt) ||
    extractCurrencyFromText(lot.estimate_txt) ||
    inferCurrencyFromLocation(sale.location);

  const lotUrl = cleanLotUrl(lot.url);
  const { image_url, image_urls } = cleanImageUrl(lot.image);

  // 優先使用場次結拍日（當地日期），確保歸屬 2022；若缺則回退至拍品日期
  const saleDate =
    sale.sale_date ||
    extractIsoDateFromField(lot.end_date) ||
    extractIsoDateFromField(lot.start_date) ||
    `${TARGET_YEAR}-01-01`;

  return {
    auction_house: HOUSE,
    sale_id: sale.event_id,
    sale_title: sale.title,
    sale_location: sale.location,
    sale_date: saleDate,
    lot_number: lot.lot_id_txt !== undefined && lot.lot_id_txt !== null ? String(lot.lot_id_txt).trim() : null,
    lot_url: lotUrl,
    image_url,
    image_urls,
    title,
    subtitle,
    description,
    catalogue_note: extraCatalogueNote || null,
    currency,
    estimate_low_orig: estimateLowOrig,
    estimate_high_orig: estimateHighOrig,
    hammer_price_orig: null, // 佳士得公開結果為含佣成交價（Price Realised），交由 lib/commission.mjs 精準反推
    realized_price_orig: realizedOrig,
    is_sold: !lot.lot_withdrawn && realizedOrig !== null && realizedOrig > 0,
    lot_status: lot.lot_withdrawn ? 'withdrawn' : realizedOrig > 0 ? 'sold' : 'unsold',
  };
}

// ---------------------------------------------------------------------------
// 主執行流程
// ---------------------------------------------------------------------------
async function main() {
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();
  const errors = [];

  console.log(`[christies-${TARGET_YEAR}] 開始抓取佳士得 ${TARGET_YEAR} 年珠寶拍賣紀錄...`);
  console.log(`[christies-${TARGET_YEAR}] 匯率來源: ${fxRates.source} (${fxRates.updated_at})`);

  const targetSales = await fetchTargetSales(errors);
  console.log(`[christies-${TARGET_YEAR}] 找到 ${targetSales.length} 場 ${TARGET_YEAR} 年珠寶相關場次：`);
  for (const s of targetSales) {
    console.log(`  - [${s.event_id}] ${s.sale_date} | ${s.location || '-'} | ${s.is_live ? 'Live' : 'Online'} | ${s.title}`);
  }

  const acceptedMap = new Map();
  const rejectionReasons = {};
  const saleList = [];
  let totalLotsScanned = 0;
  let totalRejected = 0;
  let detailPagesFetched = 0;
  let detailPagesRescued = 0;

  const incReject = (reason) => {
    totalRejected += 1;
    rejectionReasons[reason] = (rejectionReasons[reason] || 0) + 1;
  };

  for (const sale of targetSales) {
    const { lots, saletypeUsed } = await fetchSaleLots(sale, errors);
    totalLotsScanned += lots.length;

    let soldLotsCount = 0;
    let saleAcceptedCount = 0;
    const needDetailCandidates = [];

    for (const lot of lots) {
      if (lot.lot_withdrawn) {
        incReject('withdrawn');
        continue;
      }
      const realized = parseNumericPrice(lot.price_realised);
      if (!realized || realized <= 0) {
        incReject('unsold');
        continue;
      }
      soldLotsCount += 1;

      const rawInput = buildRawLotInput(lot, sale);
      const res = normalizeLotRecord(rawInput, fxRates, { requireUrl: true });

      if (res.accepted) {
        if (!acceptedMap.has(res.record.id)) {
          acceptedMap.set(res.record.id, res.record);
          saleAcceptedCount += 1;
        }
        continue;
      }

      // 若已成交且列表描述異常簡短（< 60 字元）且網址為實體拍品詳情頁（/lot/lot-），才補抓單品頁確認
      // （佳士得線上拍賣 /sso? 連結舊場次皆回傳 404，且 lotsearch API 已內嵌完整 description_txt）
      const isLiveDetailUrl = Boolean(rawInput.lot_url && /\/lot\/lot-\d+/i.test(rawInput.lot_url));
      if (
        isLiveDetailUrl &&
        rawInput.description.length < 60 &&
        (res.reason === 'no_approved_certificate' ||
          classifyGemCategory({ title: rawInput.title, subtitle: rawInput.subtitle }).gem_category !== null)
      ) {
        needDetailCandidates.push({ lot, rawInput, initialReason: res.reason });
      } else {
        incReject(res.reason);
      }
    }

    // 針對缺證書之已成交 7 大彩寶，禮貌補抓單品詳情頁確認是否內含 8 大證書
    if (needDetailCandidates.length > 0) {
      await mapWithConcurrency(needDetailCandidates, MAX_CONCURRENCY, async (item) => {
        detailPagesFetched += 1;
        try {
          const html = await politeFetch(item.rawInput.lot_url, {
            headers: HTML_HEADERS,
            expectJson: false,
            timeoutMs: 20000,
          });
          const extraText = extractDetailPageExtraText(html);
          if (extraText) {
            const retryRaw = buildRawLotInput(item.lot, sale, extraText);
            const retryRes = normalizeLotRecord(retryRaw, fxRates, { requireUrl: true });
            if (retryRes.accepted) {
              if (!acceptedMap.has(retryRes.record.id)) {
                acceptedMap.set(retryRes.record.id, retryRes.record);
                saleAcceptedCount += 1;
                detailPagesRescued += 1;
              }
              return;
            }
            incReject(retryRes.reason);
            return;
          }
          incReject(item.initialReason);
        } catch (err) {
          errors.push(`Detail fetch failed (${sale.event_id} lot ${item.rawInput.lot_number}): ${err.message}`);
          incReject(item.initialReason);
        }
      });
    }

    saleList.push({
      event_id: sale.event_id,
      sale_number: sale.sale_number,
      title: sale.title,
      location: sale.location,
      sale_date: sale.sale_date,
      is_live: sale.is_live,
      saletype_used: saletypeUsed,
      total_lots: lots.length,
      sold_lots: soldLotsCount,
      accepted_lots: saleAcceptedCount,
      detail_checked: needDetailCandidates.length,
    });

    console.log(
      `  [sale ${sale.event_id}] ${sale.sale_date} ${sale.location || ''} | lots=${lots.length}, sold=${soldLotsCount}, detail_checked=${needDetailCandidates.length}, accepted=${saleAcceptedCount} | ${sale.title}`
    );
  }

  // 排序與最終嚴格驗證
  const acceptedRecords = [...acceptedMap.values()].sort(
    (a, b) =>
      a.sale_date.localeCompare(b.sale_date) ||
      String(a.sale_id || '').localeCompare(String(b.sale_id || '')) ||
      String(a.lot_number || '').localeCompare(String(b.lot_number || ''), undefined, { numeric: true })
  );

  let validationErrors = 0;
  const gemCategoryCounts = {};
  for (const rec of acceptedRecords) {
    const check = validateRecord(rec, { requireUrl: true });
    if (!check.valid) {
      validationErrors += 1;
      errors.push(`Validation failed for ${rec.id}: ${check.errors.join('; ')}`);
    }
    gemCategoryCounts[rec.gem_category] = (gemCategoryCounts[rec.gem_category] || 0) + 1;
  }

  const finishedAt = new Date().toISOString();
  const meta = {
    house: HOUSE,
    year: TARGET_YEAR,
    status: validationErrors === 0 ? 'completed' : 'completed_with_validation_errors',
    started_at: startedAt,
    finished_at: finishedAt,
    completed_at: finishedAt,
    sales_scanned: targetSales.length,
    lots_scanned: totalLotsScanned,
    raw_lots_fetched: totalLotsScanned,
    accepted_count: acceptedRecords.length,
    rejected_count: totalRejected,
    rejected_reasons: rejectionReasons,
    rejection_reasons: rejectionReasons,
    detail_pages_fetched: detailPagesFetched,
    detail_pages_rescued: detailPagesRescued,
    validation_error_count: validationErrors,
    gem_category_counts: gemCategoryCounts,
    sale_list: saleList,
    errors,
  };

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_DATA_PATH, `${JSON.stringify(acceptedRecords, null, 2)}\n`, 'utf8');
  fs.writeFileSync(OUTPUT_META_PATH, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log('\n================ 爬取完成摘要 ================');
  console.log(`場次數: ${meta.sales_scanned}`);
  console.log(`掃描總拍品數: ${meta.lots_scanned}`);
  console.log(`收錄國際證書彩寶數: ${meta.accepted_count}`);
  console.log(`補抓詳情頁次數: ${detailPagesFetched} (成功補收: ${detailPagesRescued})`);
  console.log(`驗證錯誤數: ${validationErrors}`);
  console.log(`各寶石分佈:`, JSON.stringify(gemCategoryCounts));
  console.log(`拒絕原因分佈:`, JSON.stringify(rejectionReasons));
  console.log(`已寫入:\n  - ${OUTPUT_DATA_PATH}\n  - ${OUTPUT_META_PATH}`);

  console.log('\n================ 前 5 筆抽查 ================');
  for (const rec of acceptedRecords.slice(0, 5)) {
    console.log(
      JSON.stringify(
        {
          id: rec.id,
          sale_date: rec.sale_date,
          sale_location: rec.sale_location,
          sale_title: rec.sale_title,
          lot_number: rec.lot_number,
          title: rec.title,
          gem_category: `${rec.gem_category} (${rec.gem_category_zh})`,
          setting_structure: rec.setting_structure,
          carat_weight: rec.carat_weight,
          single_stone_carat: rec.single_stone_carat,
          origin: rec.origin,
          treatment: rec.treatment ? `${rec.treatment} (${rec.treatment_zh})` : null,
          trade_color: rec.trade_color,
          diamond_color_grade: rec.diamond_color_grade,
          certificates: rec.certificates,
          has_appendix: rec.has_appendix,
          brand_signed: rec.brand_signed,
          price_orig: `${rec.currency} ${rec.realized_price_orig} (hammer est: ${rec.hammer_price_orig})`,
          price_twd: `realized NT$${rec.realized_price_twd} / hammer NT$${rec.hammer_price_twd}`,
          ppc_twd: `realized NT$${rec.price_per_carat_realized_twd}/ct | hammer NT$${rec.price_per_carat_hammer_twd}/ct`,
          image_url: rec.image_url,
          lot_url: rec.lot_url,
        },
        null,
        2
      )
    );
  }
}

await main();
