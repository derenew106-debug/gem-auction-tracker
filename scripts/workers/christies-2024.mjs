/**
 * 佳士得（Christie's）2024 年彩色寶石拍賣紀錄專屬爬蟲代理人腳本
 * 僅寫入：
 * - data/raw/christies/2024.json
 * - data/raw/christies/2024.meta.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeCurrency } from '../../lib/commission.mjs';
import { loadFxRates } from '../../lib/fx.mjs';
import { normalizeLotRecord, validateRecord } from '../../lib/schema.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const HOUSE = 'christies';
const TARGET_YEAR = 2024;
const CONCURRENCY = 3;
const MIN_REQUEST_INTERVAL_MS = 220;
const MAX_RETRIES = 3;
const MAX_PAGES_PER_SALE = 50;

const CALENDAR_API = 'https://www.christies.com/api/discoverywebsite/auctioncalendar/auctionresults';
const LOTSEARCH_API = 'https://www.christies.com/api/discoverywebsite/auctionpages/lotsearch';

const REQUEST_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.christies.com/en/results',
};

const LOCATION_DEFAULT_CURRENCY = {
  'hong kong': 'HKD',
  geneva: 'CHF',
  'new york': 'USD',
  london: 'GBP',
  paris: 'EUR',
  milan: 'EUR',
  amsterdam: 'EUR',
  zurich: 'CHF',
  dubai: 'USD',
  'united arab emirates': 'USD',
  shanghai: 'CNY',
};

const NAMED_HTML_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  middot: '·',
  bull: '•',
  deg: '°',
  frac14: '¼',
  frac12: '½',
  frac34: '¾',
  uuml: 'ü',
  Uuml: 'Ü',
  eacute: 'é',
  Eacute: 'É',
  egrave: 'è',
  Egrave: 'È',
  ecirc: 'ê',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  auml: 'ä',
  iacute: 'í',
  Iacute: 'Í',
  icirc: 'î',
  iuml: 'ï',
  oacute: 'ó',
  ograve: 'ò',
  ocirc: 'ô',
  ouml: 'ö',
  uacute: 'ú',
  ugrave: 'ù',
  ucirc: 'û',
  ccedil: 'ç',
  Ccedil: 'Ç',
  ntilde: 'ñ',
  oelig: 'œ',
  aelig: 'æ',
  pound: '£',
  euro: '€',
  copy: '©',
  reg: '®',
  trade: '™',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 全域節流排程器：確保每筆外部請求間隔至少 MIN_REQUEST_INTERVAL_MS
 */
let lastRequestTimestamp = 0;
let rateLock = Promise.resolve();

async function waitRateLimitSlot() {
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  const prev = rateLock;
  rateLock = next;
  await prev;
  try {
    const now = Date.now();
    const waitMs = Math.max(0, lastRequestTimestamp + MIN_REQUEST_INTERVAL_MS - now);
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    lastRequestTimestamp = Date.now();
  } finally {
    release();
  }
}

/**
 * 帶節流與指數退避重試的 fetch 封裝
 */
async function fetchWithRetry(url, { expectJson = true, timeoutMs = 20000 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    await waitRateLimitSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: expectJson
          ? REQUEST_HEADERS
          : {
              ...REQUEST_HEADERS,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            },
        signal: controller.signal,
      });

      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      if (!res.ok) {
        return { ok: false, status: res.status, data: null };
      }
      const data = expectJson ? await res.json() : await res.text();
      return { ok: true, status: res.status, data };
    } catch (err) {
      lastError = err;
      if (attempt < MAX_RETRIES) {
        const backoff = 500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
        await sleep(backoff);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`請求失敗（重試 ${MAX_RETRIES} 次）：${url} -> ${lastError?.message || 'unknown error'}`);
}

/**
 * 解碼 HTML entities（支援命名實體、十進位與十六進位數值實體）
 */
function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, entity)
      ? NAMED_HTML_ENTITIES[entity]
      : full;
  });
}

/**
 * 清理 Christie's HTML 內文：<br> 轉換行、移除標籤、解碼實體、收整空白
 */
function cleanHtmlText(html) {
  if (!html) return '';
  const withBreaks = String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const decoded = decodeHtmlEntities(withBreaks);
  return decoded
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00A0]+/g, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1 && arr[idx - 1].length > 0))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanInlineText(str) {
  if (!str) return '';
  return cleanHtmlText(str).replace(/\s*\n+\s*/g, ' ').trim();
}

/**
 * 判定事件是否屬於珠寶或可能包含高價珠寶之相關拍賣場次
 */
function isRelevantJewelryEvent(ev) {
  const title = cleanInlineText(ev.title_txt || '');
  const url = String(ev.landing_url || '');
  const filterIds = String(ev.filter_ids || '');
  const categoryText = [
    ev.category_txt,
    ev.department,
    Array.isArray(ev.categories) ? ev.categories.join(' ') : ev.categories,
  ]
    .filter(Boolean)
    .join(' ');

  const textForKeyword = `${title} ${categoryText} ${url}`;
  const hasJewelKeyword = /\b(?:jewels?|jewellery|jewelry|joaillerie|gems?|gemstones?|diamonds?)\b/i.test(
    textForKeyword
  );
  if (hasJewelKeyword) return true;

  // category_9 為佳士得「Jewellery, Watches & Handbags」分類
  // 若屬該分類且標題非純腕錶／包包／行李箱場（如單一藏家混合場或 The Exceptional Sale），納入掃描避免漏網
  const isLuxuryCat9 = filterIds.includes('category_9');
  if (!isLuxuryCat9) return false;

  const isPureNonJewelLuxury =
    /\b(?:watches?|only\s+watch|handbags?|trunks?|wine|spirits|sneakers?)\b/i.test(title) &&
    !/\b(?:jewel|joaillerie|gem|diamond)\b/i.test(title);
  return !isPureNonJewelLuxury;
}

/**
 * 判斷場次實際歸屬日期（優先 end_date，避免跨年或 UTC 時差偏移）
 */
function getEventSaleDateIso(ev) {
  const raw = ev.end_date || ev.start_date || '';
  const m = String(raw).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/**
 * 清理官方拍品連結 URL（保留有效網址，移除多餘麵包屑參數；
 * 修正 Christie's API 對 OnlineSale 回傳 www.christies.com/en/sso 會 404，
 * 實際有效公開跳轉為 https://onlineonly.christies.com/sso?ObjectID=...）
 */
function buildCleanLotUrl(lot, event) {
  const rawUrl = typeof lot.url === 'string' ? lot.url.trim() : '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl, 'https://www.christies.com');
      parsed.searchParams.delete('ldp_breadcrumb');
      if (parsed.hostname.endsWith('christies.com') && /\/(?:en\/)?sso$/i.test(parsed.pathname)) {
        const onlineUrl = new URL('https://onlineonly.christies.com/sso');
        for (const [k, v] of parsed.searchParams.entries()) {
          onlineUrl.searchParams.set(k, v);
        }
        return onlineUrl.toString();
      }
      return parsed.toString();
    } catch {
      // ignore
    }
  }
  if (lot.object_id && event?.is_live) {
    return `https://www.christies.com/en/lot/lot-${lot.object_id}`;
  }
  if (event?.landing_url) {
    return event.landing_url;
  }
  return null;
}

/**
 * 解析幣別（優先從 price_realised_txt，其次 estimate_txt、sale_total_value_txt、場次地點）
 */
function extractCurrencyFromLot(lot, event) {
  const candidates = [lot.price_realised_txt, lot.estimate_txt, event.sale_total_value_txt];
  for (const text of candidates) {
    if (!text) continue;
    const str = String(text).trim();
    const mIso = str.match(/\b(USD|HKD|CHF|GBP|EUR|JPY|CNY|TWD)\b/i);
    if (mIso) {
      const cur = normalizeCurrency(mIso[1]);
      if (cur) return cur;
    }
    const mSym = str.match(/^(US\$|HK\$|NT\$|SFr\.?|£|€|\$|¥)/i);
    if (mSym) {
      const cur = normalizeCurrency(mSym[1]);
      if (cur) return cur;
    }
  }
  const locKey = cleanInlineText(event.location_txt || '').toLowerCase();
  if (LOCATION_DEFAULT_CURRENCY[locKey]) {
    return LOCATION_DEFAULT_CURRENCY[locKey];
  }
  return null;
}

/**
 * 解析純數字價格（空字串或 <= 0 回傳 null）
 */
function parseNumericField(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(String(val).replace(/[^0-9.]/g, ''));
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * 提取 Christie's lot 主圖與圖組
 */
function extractImageUrls(lot) {
  const img = lot.image || {};
  const candidates = [
    img.image_src,
    img.image_desktop_src,
    img.image_tablet_src,
    img.image_mobile_src,
  ].filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim()));

  const unique = [...new Set(candidates.map((u) => u.trim()))];
  return {
    imageUrl: unique[0] || null,
    imageUrls: unique,
  };
}

/**
 * 組合佳士得拍品標題與副標
 */
function extractLotTitles(lot) {
  const primary = cleanInlineText(lot.title_primary_txt || '');
  const secondary = cleanInlineText(lot.title_secondary_txt || '');
  const tertiary = cleanInlineText(lot.title_tertiary_txt || '');
  const consigner = cleanInlineText(lot.consigner_information || '');

  let title = primary;
  let subtitle = null;

  if (primary && secondary) {
    if (secondary.toLowerCase().includes(primary.toLowerCase())) {
      title = secondary;
    } else if (primary.toLowerCase().includes(secondary.toLowerCase())) {
      title = primary;
    } else {
      title = `${primary} — ${secondary}`;
    }
    subtitle = tertiary || consigner || null;
  } else {
    title = primary || secondary || tertiary || '';
    subtitle = consigner || null;
  }

  return { title, subtitle };
}

/**
 * 若列表頁 description_txt 偏短且無證書字樣、但屬於已成交 7 大彩寶候選時，
 * 嘗試補抓 Live Sale 單品頁 HTML 中的完整拍品說明（window.__INITIAL_STATE__ / essay）
 */
async function tryFetchDetailDescription(lotUrl) {
  if (!lotUrl || !lotUrl.includes('/lot/lot-')) return null;
  try {
    const res = await fetchWithRetry(lotUrl, { expectJson: false, timeoutMs: 20000 });
    if (!res.ok || !res.data) return null;
    const html = res.data;

    // Christie's 單品頁常內嵌 window.__INITIAL_STATE__ 或 JSON-LD / lot_description
    const extractedParts = [];

    const mDescJson = html.match(/"lot_description"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
    if (mDescJson) {
      try {
        extractedParts.push(cleanHtmlText(JSON.parse(`"${mDescJson[1]}"`)));
      } catch {
        // ignore
      }
    }

    const mEssayJson = html.match(/"lot_essay"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
    if (mEssayJson) {
      try {
        extractedParts.push(cleanHtmlText(JSON.parse(`"${mEssayJson[1]}"`)));
      } catch {
        // ignore
      }
    }

    const mSpecialNotice = html.match(/"special_notice"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
    if (mSpecialNotice) {
      try {
        extractedParts.push(cleanHtmlText(JSON.parse(`"${mSpecialNotice[1]}"`)));
      } catch {
        // ignore
      }
    }

    const joined = extractedParts.filter(Boolean).join('\n\n').trim();
    return joined || null;
  } catch {
    return null;
  }
}

/**
 * 抓取單一場次的全部拍品（自動處理 Sale / OnlineSale 與翻頁去重）
 */
async function fetchAllLotsForSale(ev) {
  const saleId = String(ev.event_id);
  const isOnline = !ev.is_live || String(ev.filter_ids || '').includes('event_115');
  const saleTypeCandidates = isOnline ? ['OnlineSale', 'Sale', null] : ['Sale', 'OnlineSale', null];

  let chosenSaleType = null;
  let firstPageData = null;

  for (const st of saleTypeCandidates) {
    const params = new URLSearchParams({
      language: 'en',
      saleid: saleId,
      page: '1',
      sortby: 'LotNumber',
      action: 'paging',
    });
    if (st) params.set('saletype', st);

    const url = `${LOTSEARCH_API}?${params.toString()}`;
    const res = await fetchWithRetry(url, { expectJson: true });
    if (res.ok && res.data && Array.isArray(res.data.lots) && res.data.lots.length > 0) {
      chosenSaleType = st;
      firstPageData = res.data;
      break;
    }
  }

  if (!firstPageData) {
    return { lots: [], totalHits: 0, saleTypeUsed: null, pagesFetched: 0 };
  }

  const totalHits = Number(firstPageData.total_hits_filtered) || firstPageData.lots.length;
  const seenObjectIds = new Set();
  const allLots = [];

  const appendUniqueLots = (lotArr) => {
    let added = 0;
    for (const lot of lotArr) {
      const key = String(lot.object_id || `${lot.lot_id_txt || ''}_${lot.analytics_id || ''}`);
      if (!seenObjectIds.has(key)) {
        seenObjectIds.add(key);
        allLots.push(lot);
        added += 1;
      }
    }
    return added;
  };

  appendUniqueLots(firstPageData.lots);
  let pagesFetched = 1;

  for (let page = 2; page <= MAX_PAGES_PER_SALE; page += 1) {
    if (allLots.length >= totalHits) break;

    const params = new URLSearchParams({
      language: 'en',
      saleid: saleId,
      page: String(page),
      sortby: 'LotNumber',
      action: 'paging',
    });
    if (chosenSaleType) params.set('saletype', chosenSaleType);

    const url = `${LOTSEARCH_API}?${params.toString()}`;
    const res = await fetchWithRetry(url, { expectJson: true });
    pagesFetched += 1;

    if (!res.ok || !res.data || !Array.isArray(res.data.lots) || res.data.lots.length === 0) {
      break;
    }

    const added = appendUniqueLots(res.data.lots);
    if (added === 0) break;
  }

  return {
    lots: allLots,
    totalHits,
    saleTypeUsed: chosenSaleType || 'none',
    pagesFetched,
  };
}

/**
 * 簡易併發執行工具（上限 CONCURRENCY）
 */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function runner() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

/**
 * 取得目標年份所有珠寶相關場次（含前後跨月防護並依 end_date 嚴格歸屬 TARGET_YEAR）
 */
async function fetchTargetYearJewelrySales() {
  const queries = [
    [TARGET_YEAR - 1, 12],
    ...Array.from({ length: 12 }, (_, i) => [TARGET_YEAR, i + 1]),
    [TARGET_YEAR + 1, 1],
  ];

  const eventMap = new Map();
  const calendarErrors = [];

  await mapWithConcurrency(queries, CONCURRENCY, async ([y, m]) => {
    const url = `${CALENDAR_API}?language=en&month=${m}&year=${y}`;
    try {
      const res = await fetchWithRetry(url, { expectJson: true });
      if (!res.ok || !res.data) {
        calendarErrors.push(`Calendar ${y}-${String(m).padStart(2, '0')} HTTP ${res.status}`);
        return;
      }
      for (const ev of res.data.events || []) {
        if (!ev?.event_id) continue;
        const id = String(ev.event_id);
        if (!eventMap.has(id)) {
          eventMap.set(id, ev);
        }
      }
    } catch (err) {
      calendarErrors.push(`Calendar ${y}-${String(m).padStart(2, '0')}: ${err.message}`);
    }
  });

  const targetSales = [];
  for (const ev of eventMap.values()) {
    const saleDate = getEventSaleDateIso(ev);
    if (!saleDate || !saleDate.startsWith(`${TARGET_YEAR}-`)) continue;
    if (!isRelevantJewelryEvent(ev)) continue;
    targetSales.push({
      ...ev,
      _sale_date: saleDate,
    });
  }

  // 依拍賣日期與 event_id 穩定排序
  targetSales.sort((a, b) => {
    if (a._sale_date !== b._sale_date) return a._sale_date.localeCompare(b._sale_date);
    return String(a.event_id).localeCompare(String(b.event_id));
  });

  return { targetSales, totalEventsSeen: eventMap.size, calendarErrors };
}

/**
 * 主執行流程
 */
async function main() {
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();
  console.log(`[christies-${TARGET_YEAR}] 啟動爬取，匯率來源=${fxRates.source} (${fxRates.updated_at})`);

  const { targetSales, totalEventsSeen, calendarErrors } = await fetchTargetYearJewelrySales();
  if (totalEventsSeen === 0 && calendarErrors.length > 0) {
    throw new Error(
      `月曆 API 全部失敗（0 場活動，${calendarErrors.length} 筆錯誤），請確認外網連線：${calendarErrors[0]}`
    );
  }
  console.log(
    `[christies-${TARGET_YEAR}] 月曆共掃描 ${totalEventsSeen} 場不重複活動，篩出 ${targetSales.length} 場 ${TARGET_YEAR} 年珠寶相關場次`
  );

  const errors = [...calendarErrors];
  const acceptedRecords = [];
  const seenRecordIds = new Set();
  const rejectedReasons = {};
  const saleList = [];
  let lotsScanned = 0;
  let rejectedCount = 0;
  let detailFallbackChecked = 0;
  let detailFallbackRecovered = 0;

  const bumpReject = (reason) => {
    rejectedCount += 1;
    rejectedReasons[reason] = (rejectedReasons[reason] || 0) + 1;
  };

  // 依序抓取每場拍品（併發上限 3）
  const saleFetchResults = await mapWithConcurrency(targetSales, CONCURRENCY, async (ev) => {
    const saleTitle = cleanInlineText(ev.title_txt || '');
    const saleLocation = cleanInlineText(ev.location_txt || '') || null;
    const saleId = String(ev.event_id);
    const saleDate = ev._sale_date;

    try {
      const fetched = await fetchAllLotsForSale(ev);
      console.log(
        `  - [${saleDate}] ${saleId} (${ev.is_live ? 'Live' : 'Online'}) ${saleLocation || ''} | ${saleTitle} -> ${fetched.lots.length}/${fetched.totalHits} lots (${fetched.pagesFetched}p, type=${fetched.saleTypeUsed})`
      );
      return { ev, saleTitle, saleLocation, saleId, saleDate, fetched, error: null };
    } catch (err) {
      const msg = `Sale ${saleId} (${saleTitle}) 抓取失敗: ${err.message}`;
      console.error(`  ! ${msg}`);
      return { ev, saleTitle, saleLocation, saleId, saleDate, fetched: null, error: msg };
    }
  });

  // 逐場整理與規格化拍品
  for (const item of saleFetchResults) {
    const { ev, saleTitle, saleLocation, saleId, saleDate, fetched, error } = item;
    if (error || !fetched) {
      errors.push(error || `Sale ${saleId} 無回傳資料`);
      saleList.push({
        event_id: saleId,
        title: saleTitle,
        location: saleLocation,
        sale_date: saleDate,
        is_live: Boolean(ev.is_live),
        landing_url: ev.landing_url || null,
        lots_fetched: 0,
        accepted_count: 0,
        error: error || 'fetch_failed',
      });
      continue;
    }

    let saleAccepted = 0;
    const saleLots = fetched.lots;

    for (const lot of saleLots) {
      lotsScanned += 1;

      const lotNumber = cleanInlineText(lot.lot_id_txt || '') || String(lot.object_id || '');
      const { title, subtitle } = extractLotTitles(lot);
      const description = cleanHtmlText(lot.description_txt || '');
      const currency = extractCurrencyFromLot(lot, ev);
      const realizedPrice = parseNumericField(lot.price_realised);
      const estimateLow = parseNumericField(lot.estimate_low);
      const estimateHigh = parseNumericField(lot.estimate_high);
      const isWithdrawn = Boolean(lot.lot_withdrawn);
      const isSold = !isWithdrawn && realizedPrice !== null && realizedPrice > 0;
      const lotUrl = buildCleanLotUrl(lot, ev);
      const { imageUrl, imageUrls } = extractImageUrls(lot);

      // 優先使用 Christie's analytics_id 的場次編號作為 sale_id（如 23180），備援 event_id
      const analyticsSaleNo =
        typeof ev.analytics_id === 'string' && /^Sale-(\d+)/i.test(ev.analytics_id)
          ? ev.analytics_id.replace(/^Sale-/i, '')
          : saleId;

      const buildRawPayload = (descText, catNote = null) => ({
        auction_house: HOUSE,
        sale_id: analyticsSaleNo,
        sale_title: saleTitle,
        sale_location: saleLocation,
        sale_date: saleDate,
        lot_number: lotNumber,
        lot_url: lotUrl,
        image_url: imageUrl,
        image_urls: imageUrls,
        title,
        subtitle,
        description: descText,
        catalogue_note: catNote,
        currency,
        estimate_low_orig: estimateLow,
        estimate_high_orig: estimateHigh,
        hammer_price_orig: null,
        realized_price_orig: realizedPrice,
        is_sold: isSold,
        status: isWithdrawn ? 'withdrawn' : isSold ? 'sold' : 'unsold',
      });

      let res = normalizeLotRecord(buildRawPayload(description), fxRates, { requireUrl: true });

      // 若已成交且屬 7 大彩寶，僅因列表 description_txt 缺少證書而拒收，
      // 且 description_txt 看起來過短或缺少詳細證書段，則補抓 Live Sale 單品頁確認
      if (
        !res.accepted &&
        res.reason === 'no_approved_certificate' &&
        isSold &&
        lotUrl &&
        lotUrl.includes('/lot/lot-') &&
        description.length < 220
      ) {
        detailFallbackChecked += 1;
        const extraDesc = await tryFetchDetailDescription(lotUrl);
        if (extraDesc && extraDesc.length > description.length) {
          const mergedDesc = description ? `${description}\n\n${extraDesc}` : extraDesc;
          const retryRes = normalizeLotRecord(buildRawPayload(mergedDesc, extraDesc), fxRates, {
            requireUrl: true,
          });
          if (retryRes.accepted) {
            res = retryRes;
            detailFallbackRecovered += 1;
          }
        }
      }

      if (res.accepted) {
        const rec = res.record;
        if (!seenRecordIds.has(rec.id)) {
          seenRecordIds.add(rec.id);
          acceptedRecords.push(rec);
          saleAccepted += 1;
        } else {
          bumpReject('duplicate_record_id');
        }
      } else {
        bumpReject(res.reason || 'unknown');
      }
    }

    saleList.push({
      event_id: saleId,
      sale_number:
        typeof ev.analytics_id === 'string' && /^Sale-(\d+)/i.test(ev.analytics_id)
          ? ev.analytics_id.replace(/^Sale-/i, '')
          : null,
      title: saleTitle,
      location: saleLocation,
      sale_date: saleDate,
      is_live: Boolean(ev.is_live),
      sale_type_used: fetched.saleTypeUsed,
      landing_url: ev.landing_url || null,
      lots_fetched: saleLots.length,
      total_hits_reported: fetched.totalHits,
      accepted_count: saleAccepted,
    });
  }

  // 嚴格驗證所有收錄紀錄 0 錯誤
  const validationFailures = [];
  const gemCategoryCounts = {};
  for (const rec of acceptedRecords) {
    const check = validateRecord(rec, { requireUrl: true });
    if (!check.valid) {
      validationFailures.push({ id: rec.id, errors: check.errors });
    }
    gemCategoryCounts[rec.gem_category] = (gemCategoryCounts[rec.gem_category] || 0) + 1;
  }

  if (validationFailures.length > 0) {
    throw new Error(
      `validateRecord 發現 ${validationFailures.length} 筆驗證錯誤：${JSON.stringify(validationFailures.slice(0, 3))}`
    );
  }

  // 依拍賣日期與 lot_number 穩定排序輸出
  acceptedRecords.sort((a, b) => {
    if (a.sale_date !== b.sale_date) return a.sale_date.localeCompare(b.sale_date);
    if ((a.sale_id || '') !== (b.sale_id || '')) return String(a.sale_id || '').localeCompare(String(b.sale_id || ''));
    return String(a.lot_number || '').localeCompare(String(b.lot_number || ''), undefined, { numeric: true });
  });

  const completedAt = new Date().toISOString();
  const outDir = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE);
  fs.mkdirSync(outDir, { recursive: true });

  const dataPath = path.join(outDir, `${TARGET_YEAR}.json`);
  const metaPath = path.join(outDir, `${TARGET_YEAR}.meta.json`);

  const meta = {
    house: HOUSE,
    year: TARGET_YEAR,
    status: 'completed',
    started_at: startedAt,
    completed_at: completedAt,
    finished_at: completedAt,
    sales_scanned: saleList.length,
    lots_scanned: lotsScanned,
    raw_lots_fetched: lotsScanned,
    accepted_count: acceptedRecords.length,
    rejected_count: rejectedCount,
    rejected_reasons: rejectedReasons,
    rejection_reasons: rejectedReasons,
    gem_category_counts: gemCategoryCounts,
    detail_fallback_checked: detailFallbackChecked,
    detail_fallback_recovered: detailFallbackRecovered,
    validation_errors: 0,
    sale_list: saleList,
    errors,
  };

  fs.writeFileSync(dataPath, `${JSON.stringify(acceptedRecords, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log(`\n[christies-${TARGET_YEAR}] 完成！`);
  console.log(`  場次數：${saleList.length} 場`);
  console.log(`  掃描拍品：${lotsScanned} 件`);
  console.log(`  收錄國際證書彩寶：${acceptedRecords.length} 件（0 驗證錯誤）`);
  console.log(`  單品頁補抓：檢查 ${detailFallbackChecked} 件，補回 ${detailFallbackRecovered} 件`);
  console.log(`  寶石分佈：${JSON.stringify(gemCategoryCounts)}`);
  console.log(`  拒收分佈：${JSON.stringify(rejectedReasons)}`);
  console.log(`  輸出檔：${dataPath}`);
  console.log(`  統計檔：${metaPath}`);
}

main().catch((err) => {
  console.error(`[christies-${TARGET_YEAR}] 執行失敗：`, err);
  process.exit(1);
});
