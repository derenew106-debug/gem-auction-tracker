/**
 * 佳士得（Christie's）2026 年彩色寶石拍賣紀錄專屬爬蟲腳本
 *
 * 零衝突寫入邊界：
 * - scripts/workers/christies-2026.mjs
 * - data/raw/christies/2026.json
 * - data/raw/christies/2026.meta.json
 *
 * 資料來源：佳士得官方公開 API（免登入）
 * 1. 行事曆結果 API：/api/discoverywebsite/auctioncalendar/auctionresults?language=en&month=<1..12>&year=<YEAR>
 * 2. 場次拍品 API：/api/discoverywebsite/auctionpages/lotsearch?language=en&saleid=<event_id>&saletype=<Sale|OnlineSale>&page=<1..N>&sortby=LotNumber&action=paging
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFxRates } from '../../lib/fx.mjs';
import { normalizeLotRecord, validateRecord } from '../../lib/schema.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const HOUSE = 'christies';
const TARGET_YEAR = 2026;
const CONCURRENCY = 3;
const DELAY_MS = 200;
const MAX_RETRIES = 3;

const OUT_DIR = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE);
const OUT_DATA_PATH = path.join(OUT_DIR, `${TARGET_YEAR}.json`);
const OUT_META_PATH = path.join(OUT_DIR, `${TARGET_YEAR}.meta.json`);

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 帶重試與逾時控制的 JSON 請求函式
 */
async function fetchJsonWithRetry(url, { retries = MAX_RETRIES, timeoutMs = 20000 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: DEFAULT_HEADERS,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await sleep(DELAY_MS * attempt * 2);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/**
 * 帶重試的 HTML 文字請求（僅針對列表描述極短或有被截斷跡象之疑似彩寶補查單品頁）
 */
async function fetchTextWithRetry(url, { retries = 2, timeoutMs = 15000 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          ...DEFAULT_HEADERS,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return { url: res.url, text: await res.text() };
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await sleep(DELAY_MS * attempt * 2);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/**
 * 簡易併發池，嚴格控制最大併發數與請求間隔
 */
async function mapWithConcurrency(items, concurrency, delayMs, workerFn) {
  const results = new Array(items.length);
  let cursor = 0;

  async function runner() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await workerFn(items[idx], idx);
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

/**
 * 解碼 HTML Entities 並將 <br> 轉為換行、清除剩餘標籤
 */
function decodeHtmlToPlainText(rawHtml) {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  let text = rawHtml
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|div|li|tr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  const namedEntities = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&apos;': "'",
    '&#39;': "'",
    '&#x27;': "'",
    '&nbsp;': ' ',
    '&uuml;': 'ü',
    '&Uuml;': 'Ü',
    '&eacute;': 'é',
    '&Eacute;': 'É',
    '&egrave;': 'è',
    '&Egrave;': 'È',
    '&ecirc;': 'ê',
    '&agrave;': 'à',
    '&acirc;': 'â',
    '&ccedil;': 'ç',
    '&ocirc;': 'ô',
    '&iuml;': 'ï',
    '&iacute;': 'í',
    '&Iacute;': 'Í',
    '&deg;': '°',
    '&ordm;': 'º',
    '&ndash;': '-',
    '&mdash;': '-',
    '&lsquo;': "'",
    '&rsquo;': "'",
    '&ldquo;': '"',
    '&rdquo;': '"',
    '&frac14;': '¼',
    '&frac12;': '½',
    '&frac34;': '¾',
    '&permil;': '‰',
    '&times;': 'x',
  };

  text = text.replace(/&[a-zA-Z0-9#]+;/g, (entity) => {
    if (namedEntities[entity] !== undefined) return namedEntities[entity];
    const hexMatch = entity.match(/^&#x([0-9a-fA-F]+);$/);
    if (hexMatch) {
      const code = parseInt(hexMatch[1], 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    const decMatch = entity.match(/^&#(\d+);$/);
    if (decMatch) {
      const code = parseInt(decMatch[1], 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    return entity;
  });

  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 判斷某場次是否屬於 2026 年珠寶拍賣掃描範圍
 * - 以 end_date（無則 start_date）歸屬 TARGET_YEAR
 * - 涵蓋：
 *   1) 標題／副標／類別／部門含 Jewel / Joaillerie / Gem / Diamond / Bijou
 *   2) filter_ids 含 category_9（Jewellery, Watches & Handbags）且非純名錶／純手袋／汽車場次
 */
function isTargetJewelrySale(event) {
  const endDate = String(event.end_date || '').slice(0, 10);
  const startDate = String(event.start_date || '').slice(0, 10);
  const effectiveDate = endDate || startDate;
  if (!effectiveDate.startsWith(`${TARGET_YEAR}-`)) return false;

  const title = String(event.title_txt || '').trim();
  const subtitle = String(event.subtitle_txt || '').trim();
  const categoryTxt = String(event.category_txt || '').trim();
  const categoriesStr = Array.isArray(event.categories) ? event.categories.join(' ') : String(event.categories || '');
  const department = String(event.department || '').trim();
  const filterIds = String(event.filter_ids || '');
  const combined = `${title} ${subtitle} ${categoryTxt} ${categoriesStr} ${department}`;

  const hasJewelryKeyword = /\b(?:jewels?|jewellery|jewelry|joaillerie|bijoux?|diamonds?|gemstones?)\b/i.test(combined);
  if (hasJewelryKeyword) return true;

  if (filterIds.includes('category_9')) {
    const pureNonJewelry =
      /(?:^|\b)(?:handbags?|watches|watch\s+evening|rare\s+watches|important\s+watches|retromobile|trunk\s+unboxed|devil\s+wears\s+prada)(?:\b|$)/i.test(
        title
      );
    if (!pureNonJewelry) return true;
  }

  return false;
}

/**
 * 取得 2026 全年（含 2025/12 與 2027/01 跨年結標邊界檢查）所有珠寶相關場次
 */
async function discoverTargetSales() {
  const queries = [];
  for (let month = 1; month <= 12; month += 1) {
    queries.push({ year: TARGET_YEAR, month });
  }
  queries.push({ year: TARGET_YEAR - 1, month: 12 });
  queries.push({ year: TARGET_YEAR + 1, month: 1 });

  const eventMap = new Map();
  const calendarErrors = [];

  for (const q of queries) {
    const url = `https://www.christies.com/api/discoverywebsite/auctioncalendar/auctionresults?language=en&month=${q.month}&year=${q.year}`;
    try {
      const data = await fetchJsonWithRetry(url);
      const events = Array.isArray(data?.events) ? data.events : [];
      for (const ev of events) {
        if (!ev?.event_id) continue;
        const id = String(ev.event_id);
        if (!eventMap.has(id)) {
          eventMap.set(id, ev);
        }
      }
    } catch (err) {
      calendarErrors.push({ query: q, url, error: err.message });
    }
    await sleep(DELAY_MS);
  }

  const matchedSales = [];
  for (const ev of eventMap.values()) {
    if (isTargetJewelrySale(ev)) {
      matchedSales.push(ev);
    }
  }

  matchedSales.sort((a, b) => {
    const da = String(a.end_date || a.start_date || '').slice(0, 10);
    const db = String(b.end_date || b.start_date || '').slice(0, 10);
    if (da !== db) return da.localeCompare(db);
    return String(a.event_id).localeCompare(String(b.event_id));
  });

  return {
    totalCalendarEvents: eventMap.size,
    sales: matchedSales,
    calendarErrors,
  };
}

/**
 * 取得單一場次全部分頁拍品（Sale / OnlineSale / 省略 saletype 自動容錯）
 */
async function fetchAllLotsForSale(saleEvent) {
  const saleId = String(saleEvent.event_id);
  const isOnline =
    !saleEvent.is_live &&
    (String(saleEvent.filter_ids || '').includes('event_115') ||
      String(saleEvent.landing_url || '').includes('onlineonly.christies.com'));

  const saleTypesToTry = isOnline ? ['OnlineSale', 'Sale', null] : ['Sale', 'OnlineSale', null];

  let chosenSaleType = null;
  let firstPageData = null;
  let lastErr = null;

  for (const st of saleTypesToTry) {
    const qs = st
      ? `language=en&saleid=${encodeURIComponent(saleId)}&saletype=${encodeURIComponent(st)}&page=1&sortby=LotNumber&action=paging`
      : `language=en&saleid=${encodeURIComponent(saleId)}&page=1&sortby=LotNumber&action=paging`;
    const url = `https://www.christies.com/api/discoverywebsite/auctionpages/lotsearch?${qs}`;
    try {
      const json = await fetchJsonWithRetry(url);
      const lots = Array.isArray(json?.lots) ? json.lots : [];
      if (lots.length > 0) {
        chosenSaleType = st;
        firstPageData = json;
        break;
      }
      firstPageData = json;
    } catch (err) {
      lastErr = err;
    }
    await sleep(DELAY_MS);
  }

  if (!firstPageData || !Array.isArray(firstPageData.lots) || firstPageData.lots.length === 0) {
    if (lastErr) throw lastErr;
    return { saleType: chosenSaleType, totalHits: 0, lots: [] };
  }

  const allLots = [];
  const seenKeys = new Set();
  const pushLots = (arr) => {
    let added = 0;
    for (const lot of arr) {
      const key = String(lot.object_id || lot.analytics_id || lot.lot_id_txt || '');
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      allLots.push(lot);
      added += 1;
    }
    return added;
  };

  pushLots(firstPageData.lots);
  const totalHits = Number(firstPageData.total_hits_filtered) || firstPageData.lots.length;
  const pageSize = firstPageData.lots.length;
  const maxPages = Math.min(100, Math.max(1, Math.ceil(totalHits / Math.max(1, pageSize)) + 2));

  for (let page = 2; page <= maxPages; page += 1) {
    if (allLots.length >= totalHits && totalHits > 0) break;
    await sleep(DELAY_MS);
    const qs = chosenSaleType
      ? `language=en&saleid=${encodeURIComponent(saleId)}&saletype=${encodeURIComponent(chosenSaleType)}&page=${page}&sortby=LotNumber&action=paging`
      : `language=en&saleid=${encodeURIComponent(saleId)}&page=${page}&sortby=LotNumber&action=paging`;
    const url = `https://www.christies.com/api/discoverywebsite/auctionpages/lotsearch?${qs}`;
    const pageJson = await fetchJsonWithRetry(url);
    const pageLots = Array.isArray(pageJson?.lots) ? pageJson.lots : [];
    if (pageLots.length === 0) break;
    const added = pushLots(pageLots);
    if (added === 0) break;
  }

  return {
    saleType: chosenSaleType || 'default',
    totalHits,
    lots: allLots,
  };
}

/**
 * 解析佳士得原幣幣別
 */
function extractCurrency(lot, saleEvent) {
  const candidates = [lot.price_realised_txt, lot.estimate_txt, saleEvent.sale_total_value_txt];
  for (const txt of candidates) {
    if (!txt || typeof txt !== 'string') continue;
    const m = txt.trim().match(/^(USD|HKD|CHF|GBP|EUR|CNY|RMB|JPY|US\$|HK\$|£|€|\$)\b/i);
    if (m) return m[1].toUpperCase();
    const mAnywhere = txt.match(/\b(USD|HKD|CHF|GBP|EUR|CNY|JPY)\b/i);
    if (mAnywhere) return mAnywhere[1].toUpperCase();
  }
  const loc = String(saleEvent.location_txt || '').toLowerCase();
  if (loc.includes('hong kong')) return 'HKD';
  if (loc.includes('geneva') || loc.includes('zurich')) return 'CHF';
  if (loc.includes('london')) return 'GBP';
  if (loc.includes('paris') || loc.includes('amsterdam') || loc.includes('milan')) return 'EUR';
  if (loc.includes('shanghai')) return 'CNY';
  if (loc.includes('new york') || loc.includes('los angeles')) return 'USD';
  return null;
}

/**
 * 修正佳士得官方原拍品 URL：
 * - Live 場次清除 ?ldp_breadcrumb=back
 * - Online 場次將 www.christies.com/en/sso 轉為有效公開重導網域 onlineonly.christies.com/sso
 */
function normalizeChristiesLotUrl(lot) {
  const rawUrl = String(lot.url || '').trim();
  if (!rawUrl) {
    if (lot.object_id && lot.event_type === 'Sale') {
      return `https://www.christies.com/en/lot/lot-${lot.object_id}`;
    }
    return null;
  }
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete('ldp_breadcrumb');
    if (u.pathname.toLowerCase().includes('/sso')) {
      u.hostname = 'onlineonly.christies.com';
      u.pathname = '/sso';
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * 擷取有效圖片 URL 陣列
 */
function extractImageUrls(lot) {
  const img = lot.image || {};
  const candidates = [img.image_src, img.image_desktop_src, img.image_tablet_src, img.image_mobile_src];
  const valid = [];
  for (const u of candidates) {
    if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) {
      const clean = u.trim();
      if (!valid.includes(clean)) valid.push(clean);
    }
  }
  return valid;
}

/**
 * 2026 年佳士得全 28 場實測確認：lotsearch API 的 description_txt 已完整包含所有 GIA/SSEF/Gübelin/AGL/GRS 證書原文，
 * 僅於列表 description_txt 極短（完全無內容或僅重複標題）且為高價疑似彩寶時才補查單品頁。
 */
const HAS_CERT_LAB_RE = /\b(?:GIA|SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus\s+Gemology|CGL)\b/i;
const LIKELY_TARGET_GEM_TITLE_RE =
  /\b(?:ruby|rubies|rubis|sapphire|sapphires|saphir|saphirs|emerald|emeralds|[ée]meraude|[ée]meraudes|spinel|spinels|spinelle|para[ií]ba|alexandrite|padparadscha|fancy\s+(?:light|intense|vivid|deep|dark)?\s*(?:yellow|pink|blue|green|orange|brown|purple|red)|colou?red\s+diamond|pink\s+diamond|blue\s+diamond|yellow\s+diamond)\b/i;

function needsDetailFallback(lot, title, plainDesc) {
  if (!LIKELY_TARGET_GEM_TITLE_RE.test(title)) return false;
  if (HAS_CERT_LAB_RE.test(plainDesc)) return false;
  const descBodyWithoutTitle = plainDesc.replace(title, '').trim();
  if (descBodyWithoutTitle.length < 30) return true;
  return false;
}

function extractExtraCertTextFromDetailHtml(html) {
  if (!html || typeof html !== 'string') return '';
  const chunks = [];

  const metaDescMatch = html.match(
    /<meta\s+(?:name|property)=["'](?:description|og:description)["']\s+content=["']([^"']+)["']/i
  );
  if (metaDescMatch) {
    const plain = decodeHtmlToPlainText(metaDescMatch[1]);
    if (plain && HAS_CERT_LAB_RE.test(plain)) chunks.push(plain);
  }

  for (const key of ['lot_essay', 'catalogue_note', 'saleroom_notice', 'description', 'lot_description']) {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'gi');
    let m;
    while ((m = re.exec(html)) !== null) {
      try {
        const val = JSON.parse(`"${m[1]}"`);
        const plain = decodeHtmlToPlainText(val);
        if (plain && HAS_CERT_LAB_RE.test(plain)) {
          chunks.push(plain);
        }
      } catch {
        // 忽略無效 JSON 字串轉義
      }
    }
  }

  return [...new Set(chunks)].join('\n');
}

/**
 * 推導拍賣日期 YYYY-MM-DD（優先採用屬於 TARGET_YEAR 之場次結束日／開始日）
 */
function resolveSaleDate(lot, saleEvent) {
  const candidates = [saleEvent.end_date, saleEvent.start_date, lot.end_date, lot.start_date];
  for (const d of candidates) {
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) {
      const iso = d.slice(0, 10);
      if (iso.startsWith(`${TARGET_YEAR}-`)) return iso;
    }
  }
  return `${TARGET_YEAR}-01-01`;
}

async function main() {
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();

  console.log(`[christies-${TARGET_YEAR}] 啟動爬取，匯率來源=${fxRates.source} (${fxRates.updated_at})`);

  // Step 1: 探索 2026 年所有佳士得珠寶相關場次
  const { totalCalendarEvents, sales, calendarErrors } = await discoverTargetSales();
  console.log(
    `[christies-${TARGET_YEAR}] 行事曆共掃描 ${totalCalendarEvents} 場，篩出 ${sales.length} 場珠寶相關場次`
  );

  const saleListMeta = [];
  const errors = [...calendarErrors];
  const allSaleLotBundles = [];

  // Step 2: 逐場抓取全數分頁拍品（併發上限 3、間隔 200ms）
  await mapWithConcurrency(sales, CONCURRENCY, DELAY_MS, async (saleEvent) => {
    const saleId = String(saleEvent.event_id);
    const saleTitle = decodeHtmlToPlainText(String(saleEvent.title_txt || '')).trim();
    const saleLocation = String(saleEvent.location_txt || '').trim() || null;
    const saleDate = resolveSaleDate({}, saleEvent);

    try {
      const res = await fetchAllLotsForSale(saleEvent);
      allSaleLotBundles.push({
        saleEvent,
        saleId,
        saleTitle,
        saleLocation,
        saleDate,
        saleType: res.saleType,
        lots: res.lots,
      });
      saleListMeta.push({
        sale_id: saleId,
        title: saleTitle,
        location: saleLocation,
        start_date: String(saleEvent.start_date || '').slice(0, 10) || null,
        end_date: String(saleEvent.end_date || '').slice(0, 10) || null,
        is_live: Boolean(saleEvent.is_live),
        sale_type_used: res.saleType,
        total_hits_reported: res.totalHits,
        lots_fetched: res.lots.length,
        accepted_count: 0,
      });
      console.log(
        `  [場次] ${saleId} | ${saleDate} | ${saleLocation || '-'} | ${saleTitle} -> ${res.lots.length}/${res.totalHits} 件`
      );
    } catch (err) {
      errors.push({ stage: 'lotsearch', sale_id: saleId, sale_title: saleTitle, error: err.message });
      saleListMeta.push({
        sale_id: saleId,
        title: saleTitle,
        location: saleLocation,
        start_date: String(saleEvent.start_date || '').slice(0, 10) || null,
        end_date: String(saleEvent.end_date || '').slice(0, 10) || null,
        is_live: Boolean(saleEvent.is_live),
        error: err.message,
        lots_fetched: 0,
        accepted_count: 0,
      });
      console.error(`  [錯誤] 場次 ${saleId} (${saleTitle}) 抓取失敗：${err.message}`);
    }
  });

  allSaleLotBundles.sort((a, b) => {
    if (a.saleDate !== b.saleDate) return a.saleDate.localeCompare(b.saleDate);
    return a.saleId.localeCompare(b.saleId);
  });

  // Step 3: 針對描述過短／疑漏證書／高價無證書之疑似彩寶補查單品頁
  const detailFetchQueue = [];
  for (const bundle of allSaleLotBundles) {
    for (const lot of bundle.lots) {
      const priceRealised = Number(lot.price_realised);
      if (lot.lot_withdrawn || !(priceRealised > 0)) continue;
      const title = decodeHtmlToPlainText(lot.title_primary_txt || '');
      const plainDesc = decodeHtmlToPlainText(lot.description_txt || '');
      if (needsDetailFallback(lot, title, plainDesc)) {
        const lotUrl = normalizeChristiesLotUrl(lot);
        if (lotUrl) {
          detailFetchQueue.push({ lot, lotUrl, title });
        }
      }
    }
  }

  console.log(`[christies-${TARGET_YEAR}] 精準補查 ${detailFetchQueue.length} 件單品頁以防列表描述截斷...`);

  const extraCertTextMap = new Map();
  let detailCertFoundCount = 0;
  if (detailFetchQueue.length > 0) {
    await mapWithConcurrency(detailFetchQueue, CONCURRENCY, DELAY_MS, async (item) => {
      try {
        const { text } = await fetchTextWithRetry(item.lotUrl);
        const extra = extractExtraCertTextFromDetailHtml(text);
        if (extra) {
          extraCertTextMap.set(String(item.lot.object_id || item.lot.analytics_id), extra);
          detailCertFoundCount += 1;
        }
      } catch (err) {
        errors.push({
          stage: 'detail_fallback',
          object_id: item.lot.object_id,
          url: item.lotUrl,
          error: err.message,
        });
      }
    });
  }
  console.log(`[christies-${TARGET_YEAR}] 單品頁補查完成，額外檢出含證書拍品 ${detailCertFoundCount} 件`);

  // Step 4: 全量透過共用 normalizeLotRecord() 規格化與嚴格過濾
  const acceptedRecords = [];
  const seenRecordIds = new Set();
  const rejectedReasons = {};
  let lotsScanned = 0;
  let rejectedCount = 0;
  let validationFailures = 0;

  const saleMetaById = new Map(saleListMeta.map((s) => [s.sale_id, s]));

  for (const bundle of allSaleLotBundles) {
    const { saleEvent, saleId, saleTitle, saleLocation, lots } = bundle;
    const saleMeta = saleMetaById.get(saleId);

    for (const lot of lots) {
      lotsScanned += 1;

      const priceRealised = Number(lot.price_realised);
      if (lot.lot_withdrawn) {
        rejectedCount += 1;
        rejectedReasons.withdrawn = (rejectedReasons.withdrawn || 0) + 1;
        continue;
      }
      if (!Number.isFinite(priceRealised) || priceRealised <= 0) {
        rejectedCount += 1;
        rejectedReasons.unsold = (rejectedReasons.unsold || 0) + 1;
        continue;
      }

      const title = decodeHtmlToPlainText(lot.title_primary_txt || '');
      const subtitle = decodeHtmlToPlainText(lot.title_secondary_txt || '') || null;
      let plainDesc = decodeHtmlToPlainText(lot.description_txt || '');

      const extraCert = extraCertTextMap.get(String(lot.object_id || lot.analytics_id));
      if (extraCert && !plainDesc.includes(extraCert)) {
        plainDesc = plainDesc ? `${plainDesc}\n\n${extraCert}` : extraCert;
      }

      const currency = extractCurrency(lot, saleEvent);
      const lotUrl = normalizeChristiesLotUrl(lot);
      const imageUrls = extractImageUrls(lot);
      const saleDate = resolveSaleDate(lot, saleEvent);

      const rawInput = {
        auction_house: HOUSE,
        sale_id: saleId,
        sale_title: saleTitle,
        sale_location: saleLocation,
        sale_date: saleDate,
        lot_number: lot.lot_id_txt ? String(lot.lot_id_txt).trim() : null,
        lot_url: lotUrl,
        image_url: imageUrls[0] || null,
        image_urls: imageUrls,
        title,
        subtitle,
        description: plainDesc,
        currency,
        estimate_low_orig: lot.estimate_low ? Number(lot.estimate_low) : null,
        estimate_high_orig: lot.estimate_high ? Number(lot.estimate_high) : null,
        hammer_price_orig: null,
        realized_price_orig: priceRealised,
        is_sold: true,
      };

      const res = normalizeLotRecord(rawInput, fxRates, { requireUrl: true });
      if (!res.accepted) {
        rejectedCount += 1;
        const reason = res.reason || 'unknown';
        rejectedReasons[reason] = (rejectedReasons[reason] || 0) + 1;
        continue;
      }

      const validation = validateRecord(res.record, { requireUrl: true });
      if (!validation.valid) {
        validationFailures += 1;
        rejectedCount += 1;
        rejectedReasons.validation_failed = (rejectedReasons.validation_failed || 0) + 1;
        errors.push({
          stage: 'validateRecord',
          id: res.record.id,
          lot_url: res.record.lot_url,
          errors: validation.errors,
        });
        continue;
      }

      if (seenRecordIds.has(res.record.id)) {
        rejectedCount += 1;
        rejectedReasons.duplicate_in_year = (rejectedReasons.duplicate_in_year || 0) + 1;
        continue;
      }

      seenRecordIds.add(res.record.id);
      acceptedRecords.push(res.record);
      if (saleMeta) saleMeta.accepted_count += 1;
    }
  }

  // 依日期由新到舊、台幣成交價由高到低排序
  acceptedRecords.sort((a, b) => {
    if (a.sale_date !== b.sale_date) return a.sale_date < b.sale_date ? 1 : -1;
    if (a.realized_price_twd !== b.realized_price_twd) return b.realized_price_twd - a.realized_price_twd;
    return a.id.localeCompare(b.id);
  });

  const gemCounts = {};
  const labCounts = {};
  for (const r of acceptedRecords) {
    gemCounts[r.gem_category] = (gemCounts[r.gem_category] || 0) + 1;
    for (const lab of r.certificate_labs) {
      labCounts[lab] = (labCounts[lab] || 0) + 1;
    }
  }

  const completedAt = new Date().toISOString();
  const metaPayload = {
    house: HOUSE,
    year: TARGET_YEAR,
    status: 'completed',
    started_at: startedAt,
    completed_at: completedAt,
    finished_at: completedAt,
    calendar_events_scanned: totalCalendarEvents,
    sales_scanned: sales.length,
    lots_scanned: lotsScanned,
    raw_lots_fetched: lotsScanned,
    detail_pages_checked: detailFetchQueue.length,
    detail_pages_certs_found: detailCertFoundCount,
    accepted_count: acceptedRecords.length,
    rejected_count: rejectedCount,
    validation_failures: validationFailures,
    gem_distribution: gemCounts,
    lab_distribution: labCounts,
    rejected_reasons: rejectedReasons,
    rejection_reasons: rejectedReasons,
    sale_list: saleListMeta,
    errors,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_DATA_PATH, `${JSON.stringify(acceptedRecords, null, 2)}\n`, 'utf8');
  fs.writeFileSync(OUT_META_PATH, `${JSON.stringify(metaPayload, null, 2)}\n`, 'utf8');

  console.log(`\n[christies-${TARGET_YEAR}] 完成！`);
  console.log(`  場次數：${sales.length} 場`);
  console.log(`  掃描件數：${lotsScanned} 件`);
  console.log(`  收錄件數：${acceptedRecords.length} 件（驗證錯誤：${validationFailures}）`);
  console.log(`  寶石分佈：${JSON.stringify(gemCounts)}`);
  console.log(`  證書分佈：${JSON.stringify(labCounts)}`);
  console.log(`  拒收原因：${JSON.stringify(rejectedReasons)}`);
  console.log(`  輸出資料：${OUT_DATA_PATH}`);
  console.log(`  輸出統計：${OUT_META_PATH}`);
}

main().catch((err) => {
  console.error(`[christies-${TARGET_YEAR}] 執行失敗：`, err);
  process.exitCode = 1;
});
