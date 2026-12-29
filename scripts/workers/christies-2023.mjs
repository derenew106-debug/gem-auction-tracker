/**
 * 佳士得（Christie's）2023 年彩色寶石拍賣紀錄爬蟲代理人
 * 負責年份：2023
 * 嚴格零衝突寫入檔案：
 *   - scripts/workers/christies-2023.mjs
 *   - data/raw/christies/2023.json
 *   - data/raw/christies/2023.meta.json
 *
 * 使用方式：
 *   node scripts/workers/christies-2023.mjs --dry-sales  # 僅檢視 2023 篩選出的珠寶場次清單
 *   node scripts/workers/christies-2023.mjs              # 執行完整爬取、單品補查、驗證與輸出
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
const TARGET_YEAR = 2023;
const CONCURRENCY = 3;
const MIN_DELAY_MS = 220;
const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 25000;
const MAX_PAGES_PER_SALE = 60;

const OUTPUT_DATA_PATH = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE, `${TARGET_YEAR}.json`);
const OUTPUT_META_PATH = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE, `${TARGET_YEAR}.meta.json`);

const API_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.christies.com/en/results',
};

const HTML_HEADERS = {
  'User-Agent': API_HEADERS['User-Agent'],
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  bull: '•',
  deg: '°',
  times: '×',
  frac12: '1/2',
  frac14: '1/4',
  frac34: '3/4',
  uuml: 'ü',
  Uuml: 'Ü',
  iacute: 'í',
  Iacute: 'Í',
  eacute: 'é',
  Eacute: 'É',
  egrave: 'è',
  Egrave: 'È',
  ecirc: 'ê',
  Ecirc: 'Ê',
  agrave: 'à',
  Agrave: 'À',
  aacute: 'á',
  Aacute: 'Á',
  acirc: 'â',
  auml: 'ä',
  Auml: 'Ä',
  ocirc: 'ô',
  ouml: 'ö',
  Ouml: 'Ö',
  oacute: 'ó',
  ccedil: 'ç',
  Ccedil: 'Ç',
  ntilde: 'ñ',
  Ntilde: 'Ñ',
  szlig: 'ß',
  oelig: 'œ',
  OElig: 'Œ',
  aelig: 'æ',
  euro: '€',
  pound: '£',
  yen: '¥',
};

/**
 * 將 HTML（含 <br> 與具名／數值實體）解碼為乾淨純文字
 */
export function cleanHtmlText(input) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  text = text
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  text = text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-zA-Z0-9]+));/g, (full, hex, dec, named) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (dec) {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (named && Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, named)) {
      return NAMED_ENTITIES[named];
    }
    return full;
  });

  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 帶指數退避重試與逾時控制的 fetch
 */
async function fetchWithRetry(url, { asJson = true, headers = API_HEADERS } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      if (!res.ok) {
        const snippet = (await res.text()).slice(0, 180);
        const err = new Error(`HTTP ${res.status}: ${snippet}`);
        err.noRetry = res.status === 400 || res.status === 404 || res.status === 403;
        throw err;
      }
      return asJson ? await res.json() : await res.text();
    } catch (err) {
      lastErr = err;
      if (err.noRetry || attempt === MAX_RETRIES) {
        break;
      }
      await sleep(500 * attempt * attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/**
 * 受控併發執行器（最多 CONCURRENCY 併發，每筆後間隔 MIN_DELAY_MS）
 */
async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
      await sleep(MIN_DELAY_MS);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * 拆分 Christie's `filter_ids` 字串（格式如 `|category_9|location_104|event_live|`）
 */
function parseFilterIds(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw)
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 從字串萃取 ISO 日期 YYYY-MM-DD（避免本地時區偏移）
 */
function extractIsoDate(val) {
  if (!val) return null;
  const s = String(val).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    const y = d.getUTCFullYear();
    const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
    const da = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${mo}-${da}`;
  }
  return null;
}

function parsePositiveNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(String(val).replace(/[^0-9.]/g, ''));
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * 從 Christie's 價格文字或拍賣地點推斷三碼幣別
 */
function extractCurrency(priceTxt, estimateTxt, location) {
  for (const txt of [priceTxt, estimateTxt]) {
    if (!txt || typeof txt !== 'string') continue;
    const s = txt.toUpperCase();
    if (/\bUSD\b|US\$/.test(s)) return 'USD';
    if (/\bHKD\b|HK\$/.test(s)) return 'HKD';
    if (/\bCHF\b|SFR/.test(s)) return 'CHF';
    if (/\bGBP\b|£/.test(s)) return 'GBP';
    if (/\bEUR\b|€/.test(s)) return 'EUR';
    if (/\bCNY\b|\bRMB\b/.test(s)) return 'CNY';
    if (/\bJPY\b|¥/.test(s)) return 'JPY';
    if (/\$/.test(s)) return 'USD';
  }
  const loc = String(location || '').toLowerCase();
  if (loc.includes('hong kong')) return 'HKD';
  if (loc.includes('geneva') || loc.includes('zurich')) return 'CHF';
  if (loc.includes('london')) return 'GBP';
  if (loc.includes('paris') || loc.includes('milan') || loc.includes('amsterdam')) return 'EUR';
  if (loc.includes('shanghai')) return 'CNY';
  if (loc.includes('new york') || loc.includes('los angeles')) return 'USD';
  return null;
}

/**
 * 清理拍品連結，保留完整有效的 https:// URL 並移除追蹤參數 ldp_breadcrumb
 */
function normalizeLotUrl(rawUrl, objectId) {
  if (rawUrl && typeof rawUrl === 'string' && rawUrl.trim()) {
    let candidate = rawUrl.trim();
    if (candidate.startsWith('/')) {
      candidate = `https://www.christies.com${candidate}`;
    }
    try {
      const parsed = new URL(candidate);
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
      // 轉由 object_id 組裝
    }
  }
  if (objectId && String(objectId).trim()) {
    return `https://www.christies.com/en/lot/lot-${String(objectId).trim()}`;
  }
  return null;
}

/**
 * 正規化圖片連結
 */
function normalizeImageUrl(imageObj) {
  if (!imageObj || typeof imageObj !== 'object') return null;
  const candidates = [
    imageObj.image_src,
    imageObj.image_desktop_src,
    imageObj.image_tablet_src,
    imageObj.image_mobile_src,
  ];
  for (const c of candidates) {
    if (typeof c !== 'string' || !c.trim()) continue;
    const trimmed = c.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('//')) return `https:${trimmed}`;
    if (trimmed.startsWith('/')) return `https://www.christies.com${trimmed}`;
  }
  return null;
}

const JEWEL_TITLE_REGEX =
  /\b(?:jewels?|jewellery|jewelry|joaillerie|gems?|gemstones?|diamonds?|bijoux)\b/i;

const NON_JEWEL_LUXURY_REGEX =
  /\b(?:watches?|timepieces?|handbags?|orange\s+box|f\.?\s*p\.?\s*journe|dufour|triazza|oak\s+collection|ultimate\s+collection|wines?|spirits?|whisky|cellar|sneakers?|burgundy|bordeaux|champagne|memorabilia|books?|manuscripts?|prints?|photographs?|paintings?|ceramics?|furniture|silver|gold\s+boxes)\b/i;

/**
 * 取得 2023 年所有拍賣事件，並結合標題關鍵詞與官方 category_X 篩選出所有珠寶與含珠寶奢華專場
 */
async function discoverTargetSales(year) {
  const byEventId = new Map();

  for (let month = 1; month <= 12; month += 1) {
    const url = `https://www.christies.com/api/discoverywebsite/auctioncalendar/auctionresults?language=en&month=${month}&year=${year}`;
    const json = await fetchWithRetry(url);
    const events = Array.isArray(json?.events) ? json.events : [];
    for (const ev of events) {
      const id = String(ev.event_id || '').trim();
      if (!id) continue;
      if (!byEventId.has(id)) {
        byEventId.set(id, ev);
      }
    }
    await sleep(MIN_DELAY_MS);
  }

  const allEvents = [...byEventId.values()];

  // 1. 先標出標題／連結明確命中珠寶關鍵詞且歸屬於目標年份的場次
  const titleMatchedEvents = [];
  const categoryFreq = new Map();

  for (const ev of allEvents) {
    const endDate = extractIsoDate(ev.end_date) || extractIsoDate(ev.start_date);
    if (!endDate || Number(endDate.slice(0, 4)) !== year) continue;

    const searchText = [ev.title_txt, ev.subtitle_txt, ev.landing_url, ev.category_txt]
      .filter(Boolean)
      .join(' | ');

    if (JEWEL_TITLE_REGEX.test(searchText)) {
      titleMatchedEvents.push(ev);
      for (const fid of parseFilterIds(ev.filter_ids)) {
        if (/^category_\d+$/i.test(fid)) {
          categoryFreq.set(fid, (categoryFreq.get(fid) || 0) + 1);
        }
      }
    }
  }

  // 找出 Christie's 官方珠寶／奢華分類的 category_X
  const sortedCatIds = [...categoryFreq.entries()].sort((a, b) => b[1] - a[1]);
  const primaryJewelCatId = sortedCatIds[0]?.[0] || null;
  const matchedIdSet = new Set(titleMatchedEvents.map((e) => String(e.event_id)));

  // 2. 補充同一官方珠寶分類下、非純手錶/名酒/手袋/藝術品之綜合奢華或私藏專場（例如上海十週年 Luxury Evening Sale）
  const extraMatchedEvents = [];
  if (primaryJewelCatId) {
    for (const ev of allEvents) {
      const id = String(ev.event_id);
      if (matchedIdSet.has(id)) continue;
      const endDate = extractIsoDate(ev.end_date) || extractIsoDate(ev.start_date);
      if (!endDate || Number(endDate.slice(0, 4)) !== year) continue;

      const fids = parseFilterIds(ev.filter_ids);
      if (!fids.includes(primaryJewelCatId)) continue;

      const title = cleanHtmlText(ev.title_txt);
      // 若為純手錶/名酒/手袋/藝術/書畫場，排除；其餘同屬珠寶 category_X 者（如 Luxury Evening Sale 或藏家專場）一併掃描防漏
      if (NON_JEWEL_LUXURY_REGEX.test(title) && !/luxury/i.test(title)) {
        continue;
      }
      extraMatchedEvents.push(ev);
      matchedIdSet.add(id);
    }
  }

  const combined = [...titleMatchedEvents, ...extraMatchedEvents].map((ev) => {
    const startDate = extractIsoDate(ev.start_date);
    const endDate = extractIsoDate(ev.end_date);
    const saleDate = endDate || startDate;
    const isOnline =
      /onlineonly\.christies\.com/i.test(String(ev.landing_url || '')) ||
      /\bonline\b/i.test(String(ev.title_txt || '')) ||
      parseFilterIds(ev.filter_ids).includes('event_online');

    return {
      event_id: String(ev.event_id).trim(),
      sale_number: ev.analytics_id ? String(ev.analytics_id).trim() : null,
      title: cleanHtmlText(ev.title_txt),
      subtitle: cleanHtmlText(ev.subtitle_txt) || null,
      location: cleanHtmlText(ev.location_txt) || null,
      start_date: startDate,
      end_date: endDate,
      sale_date: saleDate,
      is_online: isOnline,
      landing_url: ev.landing_url || null,
      filter_ids: parseFilterIds(ev.filter_ids),
      matched_by: titleMatchedEvents.includes(ev) ? 'keyword' : `filter_id:${primaryJewelCatId}`,
    };
  });

  combined.sort((a, b) => (a.sale_date || '').localeCompare(b.sale_date || '') || a.event_id.localeCompare(b.event_id));

  return {
    sales: combined,
    totalCalendarEvents: allEvents.length,
    categoryFreq: Object.fromEntries(sortedCatIds),
    primaryJewelCatId,
  };
}

/**
 * 單頁抓取 lotsearch API
 */
async function fetchLotSearchPage(saleId, page, saletype) {
  const params = new URLSearchParams({
    language: 'en',
    saleid: String(saleId),
    page: String(page),
    sortby: 'LotNumber',
    action: 'paging',
  });
  if (saletype) {
    params.set('saletype', saletype);
  }
  const url = `https://www.christies.com/api/discoverywebsite/auctionpages/lotsearch?${params.toString()}`;
  return fetchWithRetry(url, { asJson: true, headers: API_HEADERS });
}

/**
 * 抓取單一場次的全部拍品（自動嘗試 Sale -> OnlineSale -> 無 saletype 並翻頁至完）
 */
async function fetchAllLotsForSale(sale) {
  const candidateTypes = sale.is_online ? ['Sale', 'OnlineSale', null] : ['Sale', 'OnlineSale', null];
  let chosenType = 'Sale';
  let firstPageData = null;

  for (const st of candidateTypes) {
    try {
      const data = await fetchLotSearchPage(sale.event_id, 1, st);
      const lots = Array.isArray(data?.lots) ? data.lots : [];
      if (lots.length > 0) {
        chosenType = st;
        firstPageData = data;
        break;
      }
    } catch {
      // 嘗試下一個 saletype
    }
    await sleep(MIN_DELAY_MS);
  }

  if (!firstPageData) {
    return { lots: [], totalHitsFiltered: 0, saletypeUsed: null, pagesFetched: 0 };
  }

  const totalHitsFiltered = Number(firstPageData.total_hits_filtered) || 0;
  const seenKey = new Set();
  const collected = [];

  function addLots(pageLots) {
    let added = 0;
    for (const lot of pageLots) {
      const key = String(lot.object_id || lot.analytics_id || `${sale.event_id}:${lot.lot_id_txt || ''}`);
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      collected.push(lot);
      added += 1;
    }
    return added;
  }

  addLots(firstPageData.lots || []);
  let pagesFetched = 1;

  for (let page = 2; page <= MAX_PAGES_PER_SALE; page += 1) {
    if (totalHitsFiltered > 0 && collected.length >= totalHitsFiltered) {
      break;
    }
    await sleep(MIN_DELAY_MS);
    const data = await fetchLotSearchPage(sale.event_id, page, chosenType);
    const pageLots = Array.isArray(data?.lots) ? data.lots : [];
    pagesFetched += 1;
    if (pageLots.length === 0) break;
    const added = addLots(pageLots);
    if (added === 0) break;
  }

  return {
    lots: collected,
    totalHitsFiltered,
    saletypeUsed: chosenType || '(none)',
    pagesFetched,
  };
}

/**
 * 從 Christie's 單品詳情頁補抓完整圖錄敘述／Lot Essay／Special Notice
 * （僅針對已成交且屬 7 大彩寶、但列表 JSON 缺證書的拍品啟用）
 */
async function fetchLotDetailSupplement(lotUrl, objectId) {
  // 優先嘗試標準 /en/lot/lot-<object_id> 頁面，次之使用原 lotUrl
  const urlsToTry = [];
  if (objectId) {
    urlsToTry.push(`https://www.christies.com/en/lot/lot-${String(objectId).trim()}`);
  }
  if (lotUrl && !urlsToTry.includes(lotUrl)) {
    urlsToTry.push(lotUrl);
  }

  for (const url of urlsToTry) {
    try {
      const html = await fetchWithRetry(url, { asJson: false, headers: HTML_HEADERS });
      if (!html || typeof html !== 'string') continue;

      const snippets = [];

      // 嘗試從內嵌 window.chrComponents.lotheader / lotdetails JSON 抽出 description / lot_essay / special_notice
      const jsonMatches = html.matchAll(
        /"(?:description_txt|lot_description|lot_essay|catalogue_note|special_notice|saleroom_notice|provenance|literature|condition_report|certificate_details)"\s*:\s*"((?:[^"\\]|\\.)*)"/gi
      );
      for (const m of jsonMatches) {
        try {
          const decoded = JSON.parse(`"${m[1]}"`);
          const cleaned = cleanHtmlText(decoded);
          if (cleaned && cleaned.length > 15) {
            snippets.push(cleaned);
          }
        } catch {
          // 忽略單段 JSON decode 失敗
        }
      }

      if (snippets.length > 0) {
        return [...new Set(snippets)].join('\n\n');
      }
    } catch {
      // 單品頁補抓失敗則嘗試下一個網址或略過
    }
  }
  return '';
}

/**
 * 將 Christie's 單筆原始 lot 轉為 normalizeLotRecord() 所需的輸入物件
 */
function buildRawLotPayload(lot, sale, extraDetailText = '') {
  const titlePrimary = cleanHtmlText(lot.title_primary_txt);
  const titleSecondary = cleanHtmlText(lot.title_secondary_txt);
  const titleTertiary = cleanHtmlText(lot.title_tertiary_txt);
  const subtitle = [titleSecondary, titleTertiary].filter(Boolean).join(' | ') || null;

  const description = cleanHtmlText(lot.description_txt);
  const provenance = cleanHtmlText(lot.consigner_information) || undefined;
  const lotNumber = lot.lot_id_txt ? String(lot.lot_id_txt).trim() : null;
  const lotUrl = normalizeLotUrl(lot.url, lot.object_id);
  const imageUrl = normalizeImageUrl(lot.image);

  // 優先使用場次日曆的當地結標日（避免 lot.end_date 的 UTC 偏移讓香港場退前一天）
  const saleDate = sale.sale_date || extractIsoDate(lot.start_date) || extractIsoDate(lot.end_date);
  const currency = extractCurrency(lot.price_realised_txt, lot.estimate_txt, sale.location);

  const realizedPrice = parsePositiveNumber(lot.price_realised) || parsePositiveNumber(lot.price_realised_txt);
  const estimateLow = lot.estimate_on_request ? null : parsePositiveNumber(lot.estimate_low);
  const estimateHigh = lot.estimate_on_request ? null : parsePositiveNumber(lot.estimate_high);

  const isWithdrawn = Boolean(lot.lot_withdrawn);
  const isSold = !isWithdrawn && realizedPrice !== null && realizedPrice > 0;

  return {
    auction_house: HOUSE,
    sale_id: sale.event_id,
    sale_title: sale.title,
    sale_location: sale.location,
    sale_date: saleDate,
    lot_number: lotNumber,
    lot_url: lotUrl,
    image_url: imageUrl,
    image_urls: imageUrl ? [imageUrl] : [],
    title: titlePrimary || description.split('\n')[0] || `Lot ${lotNumber || lot.object_id}`,
    subtitle,
    description,
    catalogue_note: extraDetailText || undefined,
    provenance,
    currency,
    estimate_low_orig: estimateLow,
    estimate_high_orig: estimateHigh,
    hammer_price_orig: null, // Christie's 官方公布價為含佣成交價，交由 commission.mjs 反推落槌價
    realized_price_orig: realizedPrice,
    is_sold: isSold,
    status: isWithdrawn ? 'withdrawn' : isSold ? 'sold' : 'unsold',
  };
}

/**
 * 判斷是否需要補抓單品頁（僅針對描述異常簡短且標題疑似 7 大彩寶的已成交拍品，避免無謂重抓）
 */
const CANDIDATE_GEM_HINT_REGEX =
  /\b(?:rub(?:y|ies|is)|sapphires?|saphirs?|padparadscha|emeralds?(?!\s*[-\s]?cut)|[eé]meraudes?|spinels?|spinelles?|alexandrites?|para[ií]ba|cuprian|fancy\s+(?:light|intense|vivid|deep|dark)?\s*(?:yellow|pink|blue|green|orange|red|purple|violet|brown|gray|grey|colou?red)|(?:pink|blue|yellow|green|orange|red|purple|violet|colou?red)\s+diamond)\b/i;

function shouldFetchDetailSupplement(res, rawPayload) {
  if (res.accepted) return false;
  // Christie's lotsearch API 列表已內含完整 description_txt（實測 702 筆補抓 0 筆新增證書）；
  // 僅在 description_txt 確實過短（< 80 字元）且標題指向目標彩寶時才補抓單品頁確認
  const descLen = (rawPayload.description || '').length;
  if (
    descLen < 80 &&
    (res.reason === 'no_approved_certificate' ||
      res.reason === 'white_diamond_excluded' ||
      res.reason === 'unsupported_gem_category') &&
    CANDIDATE_GEM_HINT_REGEX.test(`${rawPayload.title} ${rawPayload.subtitle || ''}`)
  ) {
    return true;
  }
  return false;
}

/**
 * 主執行流程
 */
async function main() {
  const isDrySales = process.argv.includes('--dry-sales');
  const startedAt = new Date().toISOString();
  console.log(`[christies-${TARGET_YEAR}] 開始探索 ${TARGET_YEAR} 年佳士得珠寶相關專場...`);

  const discovery = await discoverTargetSales(TARGET_YEAR);
  console.log(
    `[christies-${TARGET_YEAR}] 全年日曆事件：${discovery.totalCalendarEvents} | 珠寶主分類：${discovery.primaryJewelCatId} (${JSON.stringify(discovery.categoryFreq)}) | 鎖定場次：${discovery.sales.length}`
  );
  for (const s of discovery.sales) {
    console.log(
      `  - [${s.event_id}] ${s.sale_date} | ${s.location || '-'} | ${s.is_online ? 'Online' : 'Live'} | (${s.matched_by}) ${s.title}`
    );
  }

  if (isDrySales) {
    return;
  }

  const fxRates = loadFxRates();
  const acceptedById = new Map();
  const rejectedReasons = {};
  const errors = [];
  const saleSummaries = [];

  let totalLotsScanned = 0;
  let totalWithdrawn = 0;
  let totalUnsold = 0;
  let detailPagesFetched = 0;
  let detailPagesRescued = 0;

  function incReject(reason) {
    rejectedReasons[reason] = (rejectedReasons[reason] || 0) + 1;
  }

  for (let i = 0; i < discovery.sales.length; i += 1) {
    const sale = discovery.sales[i];
    console.log(
      `\n[${i + 1}/${discovery.sales.length}] 抓取場次 [${sale.event_id}] ${sale.sale_date} (${sale.location}) ${sale.title}`
    );

    let saleFetch;
    try {
      saleFetch = await fetchAllLotsForSale(sale);
    } catch (err) {
      const msg = `場次 ${sale.event_id} (${sale.title}) 抓取失敗：${err.message}`;
      console.error(`  [ERROR] ${msg}`);
      errors.push(msg);
      saleSummaries.push({
        sale_id: sale.event_id,
        sale_title: sale.title,
        sale_date: sale.sale_date,
        sale_location: sale.location,
        is_online: sale.is_online,
        matched_by: sale.matched_by,
        error: err.message,
        lots_scanned: 0,
        accepted_count: 0,
      });
      continue;
    }

    const { lots, totalHitsFiltered, saletypeUsed, pagesFetched } = saleFetch;
    totalLotsScanned += lots.length;

    let saleAccepted = 0;
    let saleSoldCount = 0;
    const pendingDetailCheck = [];

    for (const lot of lots) {
      const isWithdrawn = Boolean(lot.lot_withdrawn);
      const realizedVal = parsePositiveNumber(lot.price_realised) || parsePositiveNumber(lot.price_realised_txt);

      if (isWithdrawn) {
        totalWithdrawn += 1;
        incReject('withdrawn');
        continue;
      }
      if (!realizedVal || realizedVal <= 0) {
        totalUnsold += 1;
        incReject('unsold');
        continue;
      }

      saleSoldCount += 1;
      const rawPayload = buildRawLotPayload(lot, sale);
      const res = normalizeLotRecord(rawPayload, fxRates, { requireUrl: true });

      if (res.accepted) {
        if (res.record.auction_year !== TARGET_YEAR) {
          incReject(`year_mismatch:${res.record.auction_year}`);
          continue;
        }
        if (!acceptedById.has(res.record.id)) {
          acceptedById.set(res.record.id, res.record);
          saleAccepted += 1;
        }
      } else if (shouldFetchDetailSupplement(res, rawPayload)) {
        pendingDetailCheck.push({ lot, rawPayload, initialReason: res.reason });
      } else {
        incReject(res.reason || 'unknown_rejected');
      }
    }

    // 若本場次有「疑似 7 大彩寶但列表缺證書」的已成交拍品，補抓單品頁二次確認
    if (pendingDetailCheck.length > 0) {
      console.log(`  -> 補抓 ${pendingDetailCheck.length} 件缺證書／短描述彩寶候選單品頁...`);
      await mapWithConcurrency(pendingDetailCheck, CONCURRENCY, async (item) => {
        detailPagesFetched += 1;
        const extra = await fetchLotDetailSupplement(item.rawPayload.lot_url, item.lot.object_id);
        if (extra) {
          const retryPayload = buildRawLotPayload(item.lot, sale, extra);
          const retryRes = normalizeLotRecord(retryPayload, fxRates, { requireUrl: true });
          if (retryRes.accepted && retryRes.record.auction_year === TARGET_YEAR) {
            if (!acceptedById.has(retryRes.record.id)) {
              acceptedById.set(retryRes.record.id, retryRes.record);
              saleAccepted += 1;
              detailPagesRescued += 1;
            }
            return;
          }
          incReject(retryRes.reason || item.initialReason);
          return;
        }
        incReject(item.initialReason);
      });
    }

    console.log(
      `  -> 完成：saletype=${saletypeUsed}, pages=${pagesFetched}, lots=${lots.length}/${totalHitsFiltered || lots.length}, sold=${saleSoldCount}, accepted=${saleAccepted}`
    );

    saleSummaries.push({
      sale_id: sale.event_id,
      sale_number: sale.sale_number,
      sale_title: sale.title,
      sale_date: sale.sale_date,
      sale_location: sale.location,
      is_online: sale.is_online,
      matched_by: sale.matched_by,
      saletype_used: saletypeUsed,
      pages_fetched: pagesFetched,
      total_hits_filtered: totalHitsFiltered,
      lots_scanned: lots.length,
      sold_lots: saleSoldCount,
      accepted_count: saleAccepted,
    });

    await sleep(MIN_DELAY_MS);
  }

  // 排序輸出紀錄（依拍賣日期、場次 ID、拍品編號自然排序）
  const records = [...acceptedById.values()].sort((a, b) => {
    const d = (a.sale_date || '').localeCompare(b.sale_date || '');
    if (d !== 0) return d;
    const s = String(a.sale_id || '').localeCompare(String(b.sale_id || ''));
    if (s !== 0) return s;
    return String(a.lot_number || '').localeCompare(String(b.lot_number || ''), undefined, { numeric: true });
  });

  // 逐筆嚴格執行 validateRecord(rec, { requireUrl: true })
  const validationErrors = [];
  const gemDistribution = {};
  const labDistribution = {};
  let missingCaratCount = 0;
  let missingImageCount = 0;

  for (const rec of records) {
    const v = validateRecord(rec, { requireUrl: true });
    if (!v.valid) {
      validationErrors.push({ id: rec.id, errors: v.errors });
    }
    gemDistribution[rec.gem_category] = (gemDistribution[rec.gem_category] || 0) + 1;
    for (const lab of rec.certificate_labs || []) {
      labDistribution[lab] = (labDistribution[lab] || 0) + 1;
    }
    if (rec.carat_weight === null) missingCaratCount += 1;
    if (!rec.image_url) missingImageCount += 1;
  }

  const completedAt = new Date().toISOString();
  const rejectedCount = totalLotsScanned - records.length;

  const meta = {
    house: HOUSE,
    year: TARGET_YEAR,
    started_at: startedAt,
    finished_at: completedAt,
    completed_at: completedAt,
    status: validationErrors.length === 0 ? 'completed' : 'completed_with_validation_errors',
    sales_scanned: discovery.sales.length,
    lots_scanned: totalLotsScanned,
    raw_lots_fetched: totalLotsScanned,
    withdrawn_count: totalWithdrawn,
    unsold_count: totalUnsold,
    accepted_count: records.length,
    rejected_count: rejectedCount,
    rejected_reasons: rejectedReasons,
    rejection_reasons: rejectedReasons,
    gem_distribution: gemDistribution,
    lab_distribution: labDistribution,
    detail_pages_fetched: detailPagesFetched,
    detail_pages_rescued: detailPagesRescued,
    missing_carat_count: missingCaratCount,
    missing_image_count: missingImageCount,
    validation_error_count: validationErrors.length,
    validation_errors: validationErrors,
    sale_list: saleSummaries,
    errors,
  };

  fs.mkdirSync(path.dirname(OUTPUT_DATA_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_DATA_PATH, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
  fs.writeFileSync(OUTPUT_META_PATH, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log('\n==================== 爬取完成總結 ====================');
  console.log(`拍賣行：Christie's (${TARGET_YEAR})`);
  console.log(`掃描場次：${meta.sales_scanned} | 掃描拍品：${meta.lots_scanned} | 收錄彩寶：${meta.accepted_count}`);
  console.log(`單品頁補抓：${detailPagesFetched} 件（成功救回 ${detailPagesRescued} 件）`);
  console.log(`驗證錯誤數：${validationErrors.length} | 缺克拉重：${missingCaratCount} | 缺圖片：${missingImageCount}`);
  console.log('各寶石分佈：', gemDistribution);
  console.log('證書機構分佈：', labDistribution);
  console.log('主要拒收原因：', rejectedReasons);
  console.log(`已寫入：${OUTPUT_DATA_PATH}`);
  console.log(`已寫入：${OUTPUT_META_PATH}`);

  if (records.length > 0) {
    console.log('\n-------------------- 抽查前 5 筆 --------------------');
    for (const rec of records.slice(0, 5)) {
      console.log(
        JSON.stringify(
          {
            id: rec.id,
            sale_date: rec.sale_date,
            sale_title: rec.sale_title,
            sale_location: rec.sale_location,
            lot_number: rec.lot_number,
            title: rec.title,
            gem_category: `${rec.gem_category} (${rec.gem_category_zh})`,
            setting_structure: rec.setting_structure,
            carat_weight: rec.carat_weight,
            single_stone_carat: rec.single_stone_carat,
            origin: rec.origin,
            treatment: rec.treatment,
            trade_color: rec.trade_color,
            diamond_color_grade: rec.diamond_color_grade,
            certificates: rec.certificates,
            currency: rec.currency,
            realized_price_orig: rec.realized_price_orig,
            hammer_price_orig: rec.hammer_price_orig,
            realized_price_twd: rec.realized_price_twd,
            price_per_carat_realized_twd: rec.price_per_carat_realized_twd,
            image_url: rec.image_url,
            lot_url: rec.lot_url,
          },
          null,
          2
        )
      );
    }
  }

  if (validationErrors.length > 0) {
    process.exitCode = 1;
  }
}

await main();
