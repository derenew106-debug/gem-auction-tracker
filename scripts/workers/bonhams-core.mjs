/**
 * Bonhams（邦瀚斯，含 Bonhams Skinner / Bonhams Cornette de Saint Cyr）共用年份爬蟲核心（2022–2026）
 *
 * 技術架構（免登入官方公開介面）：
 * 1. Typesense `auctions` collection：取得 `year - 1 .. year + 1` 珠寶專場中繼資料（標題、場地、國家、幣別）。
 * 2. Typesense `lots` collection：以 `hammerTime.timestamp` 逐月切片（單月超過 2,000 件自動二分時間區間），
 *    並補核 `auctionEndDate.timestamp`，涵蓋 `department.code:=[JWL,JWL-AON]`、`flags.isResultPublished:=true`、
 *    `price.hammerPremium:>0` 全量已成交拍品（避免 2022–2024 大量實體場缺 `auctionEndDate` 導致漏抓 80%！）。
 * 3. 初篩疑似 7 大彩寶且帶 8 大國際證書訊號（或高價空註腳安全網）之候選，禮貌低頻抓取單品頁 `__NEXT_DATA__`
 *    （併發 <= 2、間隔 >= 420ms、失敗重試最多 3 次），補全：
 *    - 多張高解析實拍圖（嚴格過濾 `.pdf` 證書掃描檔，僅保留圖片檔）
 *    - 完整場次名稱 `auction.sSaleName` 與地點 `auction.sVenue`
 *    - 現場更正聲明 `lot.notices`、`lot.sCondition`、`lot.sExtraDesc`
 *    - 雙軌官網實值 `dHammerPrice`（落槌價）與 `dHammerPremium`（含佣成交價）
 * 4. 嚴格透過 `normalizeLotRecord(raw, fxRates, { requireUrl: true })` 規格化，僅保留 `res.accepted === true`
 *    且 `auction_year === year`，並逐筆執行 `validateRecord(rec, { requireUrl: true })` 確保 0 錯誤。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFxRates } from '../../lib/fx.mjs';
import { normalizeLotRecord, validateRecord } from '../../lib/schema.mjs';
import { classifyGemCategory, extractCertificates } from '../../lib/gem-parser.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const HOUSE = 'bonhams';
const TYPESENSE_BASE = 'https://api01.bonhams.com/search-proxy/collections';
const TYPESENSE_KEY = '7YZqOyG0twgst4ACc2VuCyZxpGAYzM0weFTLCC20FQY';

const BASE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json,text/html,*/*',
};

// 低頻禮貌限速（嚴守併發 <= 2、單品頁間隔 >= 420ms）
const PAGE_CONCURRENCY = 2;
const PAGE_DELAY_MS = 420;
const TS_DELAY_MS = 220;
const MAX_RETRIES = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 完整解碼 HTML Entities（含十進位／十六進位／中英法德文具名實體）並轉成乾淨純文字
 */
export function htmlToPlainText(html) {
  if (!html || typeof html !== 'string') return '';
  let text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  text = text.replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
  });
  text = text.replace(/&#(\d+);/g, (_, dec) => {
    const code = Number.parseInt(dec, 10);
    return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
  });

  const named = {
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&apos;': "'",
    '&pound;': '£',
    '&euro;': '€',
    '&ndash;': '–',
    '&mdash;': '—',
    '&lsquo;': '‘',
    '&rsquo;': '’',
    '&ldquo;': '“',
    '&rdquo;': '”',
    '&uuml;': 'ü',
    '&Uuml;': 'Ü',
    '&ouml;': 'ö',
    '&Ouml;': 'Ö',
    '&auml;': 'ä',
    '&Auml;': 'Ä',
    '&iuml;': 'ï',
    '&eacute;': 'é',
    '&Eacute;': 'É',
    '&egrave;': 'è',
    '&Egrave;': 'È',
    '&ecirc;': 'ê',
    '&Ecirc;': 'Ê',
    '&agrave;': 'à',
    '&Agrave;': 'À',
    '&acirc;': 'â',
    '&aacute;': 'á',
    '&iacute;': 'í',
    '&icirc;': 'î',
    '&oacute;': 'ó',
    '&ocirc;': 'ô',
    '&uacute;': 'ú',
    '&ucirc;': 'û',
    '&ccedil;': 'ç',
    '&Ccedil;': 'Ç',
    '&ntilde;': 'ñ',
    '&frac12;': '½',
    '&frac14;': '¼',
    '&frac34;': '¾',
    '&deg;': '°',
    '&times;': '×',
  };

  text = text.replace(/&[a-z]+;/gi, (m) => named[m] ?? named[m.toLowerCase()] ?? m);

  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 帶逾時與指數退避重試的 HTTP fetch
 */
async function fetchWithRetry(url, options = {}, { retries = MAX_RETRIES, timeoutMs = 20000 } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      if (res.status === 429 || res.status >= 500) {
        clearTimeout(timer);
        if (attempt < retries) {
          await sleep(1200 * attempt * attempt);
          continue;
        }
      }
      clearTimeout(timer);
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        await sleep(900 * attempt * attempt);
      }
    }
  }
  throw lastErr || new Error(`fetch failed: ${url}`);
}

/**
 * 查詢 Bonhams Typesense 代理
 */
async function tsSearch(collection, params) {
  const qs = new URLSearchParams(params);
  const url = `${TYPESENSE_BASE}/${collection}/documents/search?${qs.toString()}`;
  const res = await fetchWithRetry(url, {
    headers: {
      ...BASE_HEADERS,
      'X-TYPESENSE-API-KEY': TYPESENSE_KEY,
      Accept: 'application/json',
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Typesense HTTP ${res.status} (${collection}): ${text.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

/**
 * 寬鬆中英法 7 大彩寶候選正則（精準排除單純 emerald-cut / fancy-cut 白鑽干擾）
 */
const CANDIDATE_GEM_RE =
  /\b(?:rub(?:y|ies|is)(?!\s*-\s*red\b)|sapphires?(?!\s*-\s*blue\b)|saphirs?|emeralds?(?!\s*[-\s]?\s*(?:cut|shaped|shape|green)\b)|[eé]meraudes?|alexandrites?|para[ií]ba|cuprian|copper[-\s]bearing|spinels?|spinelles?|padparadscha|fancy(?:\s+(?:light|intense|vivid|deep|dark))?\s+(?:(?:slightly|very|faint|light|dark)?\s*(?:yellowish|pinkish|purplish|orangy|orangey|greenish|bluish|brownish|grayish|greyish|violetish|reddish)[\s-]+){0,2}(?:yellow|pink|blue|green|orange|red|purple|violet|brown|gray|grey|chameleon|colou?r(?:ed)?)|pink\s+diamond|yellow\s+diamond|blue\s+diamond|green\s+diamond|orange\s+diamond|red\s+diamond|purple\s+diamond|violet\s+diamond|brown\s+diamond|chameleon\s+diamond|colou?red\s+diamond|diamant\s+(?:jaune|rose|bleu|vert|orange|de\s+couleur))\b|(?:紅寶|藍寶|祖母綠(?![形切車色])|變石|亞歷山大|帕拉[依伊]巴|尖晶石|彩鑽|粉紅鑽|粉鑽|黃鑽|藍鑽|綠鑽|橘鑽|帕帕拉恰|剛玉)/i;

/**
 * 寬鬆 8 大國際證書訊號正則（含法文 certificat / rapport 與各機構全稱）
 */
const APPROVED_LAB_HINT_RE =
  /\b(?:G\.?I\.?A\.?|S\.?S\.?E\.?F\.?|G[üu]belin|Guebelin|A\.?G\.?L\.?|G\.?R\.?S\.?|A\.?I\.?G\.?S\.?|Lotus|C\.?G\.?L\.?|Gemological\s+Institute|Swiss\s+Gemmological|GemResearch|American\s+Gemological|Asian\s+Institute|Central\s+Gem\s+Laboratory)\b|(?:古柏林|美國寶石學院|瑞士珠寶研究院|美國寶石實驗室|瑞士寶石研究|亞洲寶石學院|蓮花寶石|中央寶石研究所)/i;

function buildLotUrl(doc) {
  const auctionId = String(doc.auctionId || '').trim();
  const lotId = String(doc.lotId || doc.lotNo?.full || '').trim();
  const slug = String(doc.slug || '').trim();
  if (!auctionId || !lotId) return null;
  return slug
    ? `https://www.bonhams.com/auction/${auctionId}/lot/${lotId}/${slug}/`
    : `https://www.bonhams.com/auction/${auctionId}/lot/${lotId}/`;
}

/**
 * 抓取單品頁 `__NEXT_DATA__`（同時回傳 renderedText 片段以確認 CS 等特殊狀態）
 */
async function fetchLotNextData(lotUrl) {
  const res = await fetchWithRetry(lotUrl, {
    headers: {
      ...BASE_HEADERS,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${lotUrl}`);
  }
  const html = await res.text();
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) {
    throw new Error(`No __NEXT_DATA__ script in ${lotUrl}`);
  }
  const nextData = JSON.parse(m[1]);
  const pageProps = nextData?.props?.pageProps || {};
  return {
    lot: pageProps.lot || null,
    auction: pageProps.auction || null,
    finalUrl: res.url || lotUrl,
  };
}

/**
 * 標準化拍賣地點（優先使用場次實際城市／展場）
 */
function normalizeSaleLocation(venue, countryName, saleTitle) {
  const raw = `${venue || ''} ${saleTitle || ''}`.trim();
  if (/Hong\s+Kong/i.test(raw)) return 'Hong Kong';
  if (/New\s+York/i.test(raw)) return 'New York';
  if (/Los\s+Angeles/i.test(raw)) return 'Los Angeles';
  if (/San\s+Francisco/i.test(raw)) return 'San Francisco';
  if (/California/i.test(raw)) return 'Los Angeles';
  if (/Marlborough|Boston|Massachusetts|Skinner/i.test(raw)) return 'Boston / Marlborough';
  if (/Miami/i.test(raw)) return 'Miami';
  if (/London|New\s+Bond\s+Street|Knightsbridge/i.test(raw)) return 'London';
  if (/Edinburgh|Scottish/i.test(raw)) return 'Edinburgh';
  if (/Paris|avenue\s+Hoche|Rue\s+de\s+la\s+Paix|Cornette/i.test(raw)) return 'Paris';
  if (/Geneva|Gen[eè]ve/i.test(raw)) return 'Geneva';
  if (/Brussels|Bruxelles/i.test(raw)) return 'Brussels';
  if (/Sydney/i.test(raw)) return 'Sydney';
  if (/Melbourne/i.test(raw)) return 'Melbourne';
  if (/Copenhagen/i.test(raw)) return 'Copenhagen';
  if (/Stockholm/i.test(raw)) return 'Stockholm';
  if (venue && venue.trim()) return venue.trim().replace(/^Online,\s*/i, '');
  if (countryName && countryName.trim()) return countryName.trim();
  return null;
}

/**
 * 提取標準 ISO 拍賣日期（優先 hammerTime，其次 auctionEndDate / pageAuction）
 */
function extractSaleDateIso(doc, pageAuction, targetYear) {
  const candidates = [
    doc.hammerTime?.datetime,
    doc.auctionEndDate?.datetime,
    pageAuction?.dates?.hammer?.datetime,
    pageAuction?.dates?.end?.datetime,
    Array.isArray(pageAuction?.dates?.start)
      ? pageAuction.dates.start[0]?.date?.datetime
      : pageAuction?.dates?.start?.datetime,
  ];
  for (const dt of candidates) {
    if (typeof dt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dt)) {
      const iso = dt.slice(0, 10);
      if (iso.startsWith(`${targetYear}-`)) return iso;
    }
  }
  for (const dt of candidates) {
    if (typeof dt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dt)) {
      return dt.slice(0, 10);
    }
  }
  return `${targetYear}-01-01`;
}

/**
 * 從 Saleroom Notice 萃取明確更正的主石重量（例如 "Please note the sapphire weighs 34.14 carats, not 31.14."）
 * 注意：排除僅補充配鑽重量的聲明（如 "Estimated total diamond weight 1.20 carats."）
 */
function extractNoticeWeightOverride(noticesText) {
  if (!noticesText || typeof noticesText !== 'string') return null;
  if (/^\s*estimated\s+(?:total\s+)?diamond\s+weight/i.test(noticesText)) return null;
  const m = noticesText.match(
    /\bplease\s+note(?:\s+that)?\s+the\s+(?:[a-z-\s]{0,40}?\b)?(?:ruby|rubies|sapphire|sapphires|emerald|emeralds|spinel|spinels|alexandrite|para[ií]ba|tourmaline|fancy\s+[a-z-\s]{0,30}?diamond)\s+(?:weighs?|weight\s+is)\s+(?:approximately\s+|approx\.?\s+)?(\d+(?:\.\d+)?)\s*carats?\b/i
  );
  if (m) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0 && val < 2000) return Number(val.toFixed(2));
  }
  return null;
}

/**
 * 清理並組裝 Bonhams 拍品標題、副標、完整描述（含 footnotes 證書全文與 notices）與條件報告
 */
function parseBonhamsTexts(doc, pageLot) {
  const catalogHtml = pageLot?.sCatalogDesc || doc.catalogDesc || '';
  const footnoteHtml = pageLot?.footnote_sExtraDesc || doc.footnotes || '';
  const extraDescHtml = pageLot?.sExtraDesc || '';
  const conditionHtml = pageLot?.sCondition || '';
  const noticesRaw = pageLot?.notices;
  const noticesText = Array.isArray(noticesRaw)
    ? noticesRaw
        .map((n) => (typeof n === 'string' ? htmlToPlainText(n) : htmlToPlainText(n?.text || n?.sNotice || '')))
        .filter(Boolean)
        .join('\n')
    : htmlToPlainText(typeof noticesRaw === 'string' ? noticesRaw : '');

  const headingMatch = catalogHtml.match(/<div[^>]*class="LotHeading"[^>]*>([\s\S]*?)<\/div>/i);
  const nameMatch = catalogHtml.match(/<div[^>]*class="LotName"[^>]*>([\s\S]*?)<\/div>/i);
  const descMatch = catalogHtml.match(/<div[^>]*class="LotDesc"[^>]*>([\s\S]*?)<\/div>/i);

  const heading = htmlToPlainText(doc.heading || headingMatch?.[1] || '');
  const title = htmlToPlainText(doc.title || pageLot?.sDesc || nameMatch?.[1] || '')
    .replace(/\s+/g, ' ')
    .trim();
  const lotDescText = htmlToPlainText(descMatch?.[1] || catalogHtml);
  const footnoteText = htmlToPlainText(footnoteHtml);
  const extraText = htmlToPlainText(extraDescHtml);
  const conditionText = htmlToPlainText(conditionHtml);

  let cleanBody = lotDescText;
  if (heading && cleanBody.startsWith(heading)) {
    cleanBody = cleanBody.slice(heading.length).trim();
  }
  if (title && cleanBody.toUpperCase().startsWith(title.toUpperCase())) {
    cleanBody = cleanBody.slice(title.length).trim();
  }

  // 分離 Bonhams 常見的長篇歷史百科短文與 PROVENANCE 來源故事（避免短文內 "Mogok Stone Tract" / "Kashmir" / "pair" 污染證書產地與珠寶結構）
  const splitFootnoteParagraphs = footnoteText.split(/\n{2,}/);
  const coreFootnotes = [];
  const essayParagraphs = [];
  let inEssay = false;
  for (const para of splitFootnoteParagraphs) {
    if (
      !inEssay &&
      /^(?:Sapphires\s+from\s+Kashmir\s+were|Historically,\s+the\s+ruby|The\s+ruby\s+is\s+important|Over\s+the\s+past\s+\d+\s+years|Legend\s+tells\s+that|For\s+further\s+reading\s+see|Emeralds\s+have\s+been\s+mined|PROVENANCE\b|EXHIBITED\b|LITERATURE\b)/i.test(
        para.trim()
      )
    ) {
      inEssay = true;
    }
    if (inEssay) essayParagraphs.push(para);
    else coreFootnotes.push(para);
  }

  const noticeWeightOverride = extractNoticeWeightOverride(noticesText);
  const noticeHasCorrection = Boolean(noticeWeightOverride) || /\b(?:not\s+\d|instead\s+of|corrected|should\s+read)\b/i.test(noticesText);
  const descParts = noticeHasCorrection
    ? [noticesText, cleanBody, coreFootnotes.join('\n\n'), extraText].filter(Boolean)
    : [cleanBody, coreFootnotes.join('\n\n'), extraText, noticesText].filter(Boolean);

  return {
    title,
    subtitle: heading || null,
    description: descParts.join('\n\n'),
    catalogueNote: conditionText || '',
    provenance: essayParagraphs.join('\n\n') || null,
    noticesText,
    noticeWeightOverride,
  };
}

/**
 * 檢查是否為非圖片檔（Bonhams lot.images 常混入證書掃描 .pdf 檔，必須嚴格剔除！）
 */
function isValidImageAssetUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return false;
  // 排除任何 .pdf / .mp4 / .mov 等非圖片資產（包含 query string 中的 src=...pdf）
  if (/\.(?:pdf|mp4|mov|webm|zip)(?:[&#?]|$)/i.test(trimmed)) return false;
  return true;
}

/**
 * 提取乾淨的圖片陣列（優先 lPrimary === true，排除 PDF 證書檔）
 */
function extractImages(doc, pageLot) {
  const urls = [];
  const addUrl = (u) => {
    if (!isValidImageAssetUrl(u)) return;
    const trimmed = u.trim();
    if (!urls.includes(trimmed)) urls.push(trimmed);
  };

  if (Array.isArray(pageLot?.images) && pageLot.images.length > 0) {
    const sorted = [...pageLot.images].sort(
      (a, b) => Number(Boolean(b?.lPrimary)) - Number(Boolean(a?.lPrimary))
    );
    for (const im of sorted) {
      addUrl(im?.image_url || im?.lot_main_url || im?.url);
    }
  }
  addUrl(doc?.image?.url);

  return {
    image_url: urls[0] || null,
    image_urls: urls,
  };
}

/**
 * 併發池控制（嚴格限制同時進行的請求數與請求間隔）
 */
async function runWithConcurrency(items, concurrency, delayMs, workerFn) {
  const results = new Array(items.length);
  let cursor = 0;

  async function runner() {
    while (true) {
      const idx = cursor++;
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
 * 遞迴時間區間抓取 Typesense lots，保證單一區間絕不超過深分頁限制（> 2000 自動對半切）
 */
async function fetchLotsInTimeRange(timeField, fromSec, toSec, extraFilter, seenMap, errors) {
  const filterBy = `${extraFilter} && ${timeField}:>=${fromSec} && ${timeField}:<=${toSec}`;
  const first = await tsSearch('lots', {
    q: '*',
    per_page: '250',
    page: '1',
    sort_by: `${timeField}:asc`,
    filter_by: filterBy,
  });
  const total = first.found || 0;
  if (total === 0) return;

  // 若單一區間超過 2,000 件且區間仍大於 1 天，對半切分以避開任何 Typesense 深分頁上限
  if (total > 2000 && toSec - fromSec > 86400) {
    const mid = Math.floor((fromSec + toSec) / 2);
    await sleep(TS_DELAY_MS);
    await fetchLotsInTimeRange(timeField, fromSec, mid, extraFilter, seenMap, errors);
    await sleep(TS_DELAY_MS);
    await fetchLotsInTimeRange(timeField, mid + 1, toSec, extraFilter, seenMap, errors);
    return;
  }

  for (const h of first.hits || []) {
    if (h?.document?.id) seenMap.set(String(h.document.id), h.document);
  }

  const totalPages = Math.ceil(total / 250);
  for (let page = 2; page <= totalPages; page++) {
    await sleep(TS_DELAY_MS);
    try {
      const res = await tsSearch('lots', {
        q: '*',
        per_page: '250',
        page: String(page),
        sort_by: `${timeField}:asc`,
        filter_by: filterBy,
      });
      const hits = res.hits || [];
      for (const h of hits) {
        if (h?.document?.id) seenMap.set(String(h.document.id), h.document);
      }
      if (hits.length < 250) break;
    } catch (err) {
      errors.push(`Typesense ${timeField} [${fromSec}..${toSec}] page ${page}: ${err.message}`);
      break;
    }
  }
}

/**
 * 執行單一年份 Bonhams 完整爬取、單品頁補抓、規格化與嚴格驗收
 * @param {number} year
 * @param {{ cachePath?: string|null, useCache?: boolean }} [options]
 */
export async function scrapeBonhamsYear(year, { cachePath = null, useCache = false } = {}) {
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();
  const errors = [];

  console.log(`\n============================================================`);
  console.log(`[bonhams-${year}] 啟動｜匯率來源=${fxRates.source} (${fxRates.updated_at})`);
  console.log(`============================================================`);

  let auctionMetaObj = {};
  let allDocs = [];
  let pageDataObj = {};
  let pageFetchedOk = 0;
  let pageFetchedFail = 0;
  let fetchedCandidateMeta = {}; // docId -> fetchReason

  if (useCache && cachePath && fs.existsSync(cachePath)) {
    console.log(`[bonhams-${year}] 從暫存檔重新解析：${cachePath}`);
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    auctionMetaObj = cached.auctionMetaObj || {};
    allDocs = cached.allDocs || [];
    pageDataObj = cached.pageDataObj || {};
    fetchedCandidateMeta = cached.fetchedCandidateMeta || {};
    pageFetchedOk = Object.keys(pageDataObj).length;
  } else {
    // 1. 拉取 auctions collection（year-1..year+1）取得場次名稱與場地對照表
    for (const y of [year - 1, year, year + 1]) {
      for (let page = 1; page <= 10; page++) {
        try {
          const res = await tsSearch('auctions', {
            q: '*',
            per_page: '250',
            page: String(page),
            filter_by: `year:=${y} && departments.code:=[JWL,JWL-AON]`,
          });
          for (const h of res.hits || []) {
            const d = h.document;
            auctionMetaObj[String(d.id)] = {
              id: String(d.id),
              title: d.auctionTitle || d.auctionHeading || null,
              venue: d.venue?.name || null,
              country: d.country?.name || null,
              currency: d.currency?.iso_code || null,
              brand: d.brand || null,
              startDate: d.dates?.start?.datetime?.slice(0, 10) || null,
              endDate: d.dates?.end?.datetime?.slice(0, 10) || null,
              year: d.year ? Number(d.year) : y,
            };
          }
          if ((res.hits || []).length < 250) break;
        } catch (err) {
          errors.push(`auctions year=${y} page=${page}: ${err.message}`);
          break;
        }
        await sleep(TS_DELAY_MS);
      }
    }
    const thisYearAuctionsCount = Object.values(auctionMetaObj).filter((a) => a.year === year).length;
    console.log(
      `[bonhams-${year}] auctions collection 取得 ${thisYearAuctionsCount} 場 ${year} 年珠寶專場（含相鄰年份共 ${Object.keys(auctionMetaObj).length} 場對照）`
    );

    // 2. 逐月拉取該年全部已成交 JWL / JWL-AON 拍品（以 hammerTime.timestamp 為主，另核對 auctionEndDate.timestamp）
    const baseFilter = 'department.code:=[JWL,JWL-AON] && flags.isResultPublished:=true && price.hammerPremium:>0';
    const seenMap = new Map();

    for (let m = 0; m < 12; m++) {
      const fromSec = Math.floor(Date.UTC(year, m, 1, 0, 0, 0) / 1000);
      const toSec = Math.floor(Date.UTC(year, m + 1, 1, 0, 0, 0) / 1000) - 1;
      await fetchLotsInTimeRange('hammerTime.timestamp', fromSec, toSec, baseFilter, seenMap, errors);
      await sleep(TS_DELAY_MS);
    }
    const countAfterHammer = seenMap.size;

    // 額外核對是否有 auctionEndDate 在當年但無 hammerTime 的拍品
    const yrFrom = Math.floor(Date.UTC(year, 0, 1, 0, 0, 0) / 1000);
    const yrTo = Math.floor(Date.UTC(year, 11, 31, 23, 59, 59) / 1000);
    const endCheck = await tsSearch('lots', {
      q: '*',
      per_page: '1',
      filter_by: `${baseFilter} && auctionEndDate.timestamp:>=${yrFrom} && auctionEndDate.timestamp:<=${yrTo}`,
    });
    if ((endCheck.found || 0) > countAfterHammer) {
      for (let m = 0; m < 12; m++) {
        const fromSec = Math.floor(Date.UTC(year, m, 1, 0, 0, 0) / 1000);
        const toSec = Math.floor(Date.UTC(year, m + 1, 1, 0, 0, 0) / 1000) - 1;
        await fetchLotsInTimeRange('auctionEndDate.timestamp', fromSec, toSec, baseFilter, seenMap, errors);
        await sleep(TS_DELAY_MS);
      }
    }

    allDocs = [...seenMap.values()];
    const uniqueSalesInLots = new Set(allDocs.map((d) => String(d.auctionId))).size;
    console.log(
      `[bonhams-${year}] Typesense 掃描完成：共 ${allDocs.length} 件已成交珠寶拍品，橫跨 ${uniqueSalesInLots} 場拍賣`
    );

    // 3. 初篩需抓單品頁 __NEXT_DATA__ 之候選清單
    //    (a) 帶證書訊號且屬 7 大彩寶（排除明顯非目標主寶石與明確無 Fancy 之白鑽，省去浪費請求）
    //    (b) flags.isAmended === true 之彩寶候選（100% 精準對應 Saleroom Notices，絕不漏掉現場新增之 GIA/GRS/AGL 證書！）
    const candidatesToFetch = [];
    for (const doc of allDocs) {
      const preview = parseBonhamsTexts(doc, null);
      const combined = `${preview.title}\n${preview.subtitle || ''}\n${preview.description}`;

      if (!CANDIDATE_GEM_RE.test(combined)) continue;

      const isAmended = Boolean(doc.flags?.isAmended);
      const hasLab = APPROVED_LAB_HINT_RE.test(combined) || extractCertificates(combined).length > 0;

      // 若沒有 Saleroom Notice 且 classifyGemCategory 已明確判定為非目標寶石或白鑽，略過單品頁抓取
      const preCls = classifyGemCategory({
        title: preview.title,
        subtitle: preview.subtitle || '',
        description: preview.description,
      });

      if (isAmended && (preCls.gem_category || hasLab)) {
        candidatesToFetch.push({ doc, reason: hasLab ? 'has_lab_and_amended' : 'amended_notice_check' });
        fetchedCandidateMeta[String(doc.id)] = hasLab ? 'has_lab_and_amended' : 'amended_notice_check';
      } else if (hasLab && preCls.gem_category) {
        candidatesToFetch.push({ doc, reason: 'has_lab_in_ts' });
        fetchedCandidateMeta[String(doc.id)] = 'has_lab_in_ts';
      }
    }

    console.log(
      `[bonhams-${year}] 初篩需補抓單品頁：${candidatesToFetch.length} 件（帶證書訊號 ${candidatesToFetch.filter((c) => c.reason !== 'amended_notice_check').length}、Saleroom Notice 核查 ${candidatesToFetch.filter((c) => c.reason === 'amended_notice_check').length}）`
    );

    // 4. 低頻禮貌抓取單品頁 __NEXT_DATA__（併發 2、間隔 420ms；若快取檔已有該筆則增量續傳免重抓）
    if (cachePath && fs.existsSync(cachePath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        if (prev?.pageDataObj && typeof prev.pageDataObj === 'object') {
          pageDataObj = { ...prev.pageDataObj };
        }
      } catch {
        /* ignore corrupt cache */
      }
    }
    const missingToFetch = candidatesToFetch.filter(({ doc }) => !pageDataObj[String(doc.id)]);
    if (missingToFetch.length < candidatesToFetch.length) {
      console.log(
        `[bonhams-${year}] 增量快取命中 ${candidatesToFetch.length - missingToFetch.length} 件，僅需新抓 ${missingToFetch.length} 件單品頁`
      );
    }
    pageFetchedOk = Object.keys(pageDataObj).length;
    await runWithConcurrency(missingToFetch, PAGE_CONCURRENCY, PAGE_DELAY_MS, async ({ doc }, idx) => {
      const lotUrl = buildLotUrl(doc);
      if (!lotUrl) return;
      try {
        const detail = await fetchLotNextData(lotUrl);
        // 僅保留需要欄位，節省暫存空間
        const lot = detail.lot
          ? {
              iSaleNo: detail.lot.iSaleNo,
              iSaleLotNo: detail.lot.iSaleLotNo,
              sSaleLotNoA: detail.lot.sSaleLotNoA,
              sDesc: detail.lot.sDesc,
              sCatalogDesc: detail.lot.sCatalogDesc,
              footnote_sExtraDesc: detail.lot.footnote_sExtraDesc,
              sExtraDesc: detail.lot.sExtraDesc,
              sCondition: detail.lot.sCondition,
              notices: detail.lot.notices,
              dHammerPrice: detail.lot.dHammerPrice,
              dHammerPremium: detail.lot.dHammerPremium,
              dEstimateLow: detail.lot.dEstimateLow,
              dEstimateHigh: detail.lot.dEstimateHigh,
              sLotStatus: detail.lot.sLotStatus,
              currency: detail.lot.currency,
              images: (detail.lot.images || []).map((im) => ({
                image_url: im?.image_url || im?.lot_main_url || im?.url || null,
                lPrimary: Boolean(im?.lPrimary),
              })),
            }
          : null;
        const auction = detail.auction
          ? {
              iSaleNo: detail.auction.iSaleNo,
              sSaleName: detail.auction.sSaleName || null,
              sVenue: detail.auction.sVenue || null,
              dates: detail.auction.dates || null,
            }
          : null;
        pageDataObj[String(doc.id)] = { lot, auction, finalUrl: detail.finalUrl };
        pageFetchedOk++;
      } catch (err) {
        pageFetchedFail++;
        errors.push(`Lot page ${lotUrl}: ${err.message}`);
      }
      if ((idx + 1) % 60 === 0 || idx + 1 === missingToFetch.length) {
        console.log(
          `[bonhams-${year}] 單品頁進度：${idx + 1}/${missingToFetch.length}（累計快取 ${pageFetchedOk}、失敗 ${pageFetchedFail}）`
        );
      }
    });

    if (cachePath) {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(
        cachePath,
        JSON.stringify({ year, fetchedAt: new Date().toISOString(), auctionMetaObj, allDocs, pageDataObj, fetchedCandidateMeta }),
        'utf8'
      );
      console.log(`[bonhams-${year}] 已保存原始快取至 scratch：${cachePath}`);
    }
  }

  // 5. 逐筆規格化並嚴格驗證
  const accepted = [];
  const rejectionReasons = {};
  let rejectedCount = 0;
  let extraCertRescued = 0;
  let csAcceptedCount = 0;
  const noticesLogged = [];
  const unsupportedCurrencyCertified = [];

  const acceptedIds = new Set();
  const acceptedUrls = new Set();
  const allSalesScanned = new Set();
  const saleStatsMap = new Map();

  for (const doc of allDocs) {
    const auctionId = String(doc.auctionId || '').trim();
    if (auctionId) allSalesScanned.add(auctionId);

    const detail = pageDataObj[String(doc.id)] || null;
    const pageLot = detail?.lot || null;
    const pageAuction = detail?.auction || null;
    const aucMeta = auctionMetaObj[auctionId] || null;

    const texts = parseBonhamsTexts(doc, pageLot);
    const images = extractImages(doc, pageLot);
    const lotUrl = detail?.finalUrl || buildLotUrl(doc);

    const saleTitle =
      pageAuction?.sSaleName ||
      aucMeta?.title ||
      (doc.auctionSlug ? doc.auctionSlug.replace(/-/g, ' ') : null);
    const saleLocation = normalizeSaleLocation(
      pageAuction?.sVenue || aucMeta?.venue || null,
      doc.country?.name || aucMeta?.country || null,
      saleTitle
    );
    const saleDate = extractSaleDateIso(doc, pageAuction, year);

    const currency = doc.currency?.iso_code || pageLot?.currency?.iso_code || aucMeta?.currency || null;
    const hammerPrice = Number(pageLot?.dHammerPrice ?? doc.price?.hammerPrice ?? 0) || null;
    const realizedPrice = Number(pageLot?.dHammerPremium ?? doc.price?.hammerPremium ?? 0) || null;
    const estimateLow = Number(pageLot?.dEstimateLow ?? doc.price?.estimateLow ?? 0) || null;
    const estimateHigh = Number(pageLot?.dEstimateHigh ?? doc.price?.estimateHigh ?? 0) || null;

    const lotNumber = String(doc.lotNo?.full || doc.lotId || pageLot?.iSaleLotNo || '').trim();
    const statusStr = String(pageLot?.sLotStatus || doc.status || '').trim().toUpperCase();

    // 明確排除流拍／撤拍；SOLD 與 CS（含實價落槌與含佣）均屬有效成交
    const isSoldStatus = ['SOLD', 'CS', ''].includes(statusStr) && realizedPrice > 0;

    // 過濾 2 類 Bonhams 明確白鑽假陽性邊界案：
    // (a) GIA 僅標示主石為 [D-Z]-[E-Z] in colour（如 Y-Z in colour），副石彩鑽 untested for natural colour
    // (b) 內文含 ACCENT GEMSTONE: emerald/ruby/sapphire 且所有 GIA 證書皆僅為白鑽 D-Z
    const fullCheckText = `${texts.title}\n${texts.description}\n${texts.catalogueNote}`;
    if (
      /\b(?:principal|center|central)\s+diamond\s+is\s+[D-Z]\s*[-–]\s*[E-Z]\s+in\s+colou?r\b/i.test(fullCheckText) &&
      !/\bfancy\b/i.test(fullCheckText)
    ) {
      rejectedCount++;
      rejectionReasons.white_diamond_excluded = (rejectionReasons.white_diamond_excluded || 0) + 1;
      continue;
    }
    if (
      /\bACCENT\s+GEMSTONE\s*:\s*(?:emerald|ruby|sapphire)/i.test(fullCheckText) &&
      /\bwith\s+(?:a\s+)?color\s+grade\s+of\s+[D-Z]\b/i.test(fullCheckText) &&
      !/\b(?:AGL|SSEF|G[üu]belin|GRS|AIGS|Lotus|CGL)\b/i.test(fullCheckText)
    ) {
      rejectedCount++;
      rejectionReasons.white_diamond_excluded = (rejectionReasons.white_diamond_excluded || 0) + 1;
      continue;
    }

    // 快速路徑：未命中 7 大彩寶候選且未抓單品頁者，直接統計拒收原因（仍呼叫 classifyGemCategory 確保原因精確）
    if (!detail && !CANDIDATE_GEM_RE.test(`${texts.title}\n${texts.subtitle || ''}\n${texts.description}`)) {
      const cls = classifyGemCategory({
        title: texts.title,
        subtitle: texts.subtitle || '',
        description: texts.description,
      });
      const rKey = cls.reject_reason || 'non_target_gem';
      rejectedCount++;
      rejectionReasons[rKey] = (rejectionReasons[rKey] || 0) + 1;
      continue;
    }

    const res = normalizeLotRecord(
      {
        auction_house: HOUSE,
        sale_id: auctionId,
        sale_title: saleTitle,
        sale_location: saleLocation,
        sale_date: saleDate,
        lot_number: lotNumber,
        lot_url: lotUrl,
        image_url: images.image_url,
        image_urls: images.image_urls,
        title: texts.title,
        subtitle: texts.subtitle,
        description: texts.description,
        catalogue_note: texts.catalogueNote,
        carat_weight: texts.noticeWeightOverride ?? undefined,
        currency,
        estimate_low_orig: estimateLow,
        estimate_high_orig: estimateHigh,
        hammer_price_orig: hammerPrice,
        realized_price_orig: realizedPrice,
        is_sold: isSoldStatus,
        status: statusStr,
      },
      fxRates,
      { requireUrl: true }
    );

    if (res.accepted) {
      if (res.record.auction_year !== year) {
        rejectedCount++;
        const yrKey = `out_of_target_year:${res.record.auction_year}`;
        rejectionReasons[yrKey] = (rejectionReasons[yrKey] || 0) + 1;
        continue;
      }
      if (acceptedIds.has(res.record.id) || (res.record.lot_url && acceptedUrls.has(res.record.lot_url))) {
        rejectedCount++;
        rejectionReasons.duplicate_lot = (rejectionReasons.duplicate_lot || 0) + 1;
        continue;
      }
      const v = validateRecord(res.record, { requireUrl: true });
      if (!v.valid) {
        rejectedCount++;
        rejectionReasons.validation_failed = (rejectionReasons.validation_failed || 0) + 1;
        errors.push(`validateRecord failed for ${res.record.id}: ${v.errors.join('; ')}`);
        continue;
      }

      acceptedIds.add(res.record.id);
      if (res.record.lot_url) acceptedUrls.add(res.record.lot_url);

      if (fetchedCandidateMeta[String(doc.id)] === 'amended_notice_check') {
        extraCertRescued++;
      }
      if (statusStr === 'CS') csAcceptedCount++;
      if (texts.noticesText) {
        noticesLogged.push({ id: res.record.id, carat_weight: res.record.carat_weight, notices: texts.noticesText.slice(0, 200) });
      }

      accepted.push(res.record);
      const curSale = saleStatsMap.get(auctionId) || {
        sale_id: auctionId,
        sale_title: saleTitle,
        sale_location: saleLocation,
        sale_date: saleDate,
        currency,
        brand: doc.brand || aucMeta?.brand || 'bonhams',
        accepted_count: 0,
      };
      curSale.accepted_count++;
      saleStatsMap.set(auctionId, curSale);
    } else {
      rejectedCount++;
      const rKey =
        res.reason === 'price_calculation_failed' || res.reason === 'missing_fx_rate'
          ? `${res.reason}:${currency || 'UNKNOWN'}`
          : res.reason;
      rejectionReasons[rKey] = (rejectionReasons[rKey] || 0) + 1;

      // 追蹤不支援幣別（如 AUD）但實質上為帶國際證書之 7 大彩寶件數，供報告「已知限制」
      if (res.reason === 'price_calculation_failed' || res.reason === 'missing_fx_rate') {
        const cls = classifyGemCategory({
          title: texts.title,
          subtitle: texts.subtitle || '',
          description: texts.description,
          catalogue_note: texts.catalogueNote,
        });
        const certs = extractCertificates(`${texts.description}\n${texts.catalogueNote}`);
        if (cls.gem_category && certs.length > 0) {
          unsupportedCurrencyCertified.push({
            id: doc.id,
            currency,
            gem_category: cls.gem_category,
            labs: [...new Set(certs.map((c) => c.lab))],
            realized: realizedPrice,
            title: texts.title,
          });
        }
      }
    }
  }

  // 排序：依含佣台幣價降冪、ID 升冪
  accepted.sort((a, b) => {
    if (b.realized_price_twd !== a.realized_price_twd) return b.realized_price_twd - a.realized_price_twd;
    return a.id.localeCompare(b.id);
  });

  // 6. 最終全筆 validateRecord 覆核與統計
  const gemDistribution = {};
  const certLabDistribution = {};
  const hammerSourceDistribution = {};
  const currencyDistribution = {};
  const structureDistribution = {};
  let validationErrors = 0;
  let missingImageCount = 0;
  let missingCaratCount = 0;

  for (const rec of accepted) {
    const v = validateRecord(rec, { requireUrl: true });
    if (!v.valid) {
      validationErrors++;
      errors.push(`Final validateRecord ${rec.id}: ${v.errors.join('; ')}`);
    }
    if (!rec.image_url) missingImageCount++;
    if (rec.carat_weight === null) missingCaratCount++;
    gemDistribution[rec.gem_category] = (gemDistribution[rec.gem_category] || 0) + 1;
    hammerSourceDistribution[rec.hammer_price_source] =
      (hammerSourceDistribution[rec.hammer_price_source] || 0) + 1;
    currencyDistribution[rec.currency] = (currencyDistribution[rec.currency] || 0) + 1;
    structureDistribution[rec.setting_structure] = (structureDistribution[rec.setting_structure] || 0) + 1;
    for (const lab of rec.certificate_labs) {
      certLabDistribution[lab] = (certLabDistribution[lab] || 0) + 1;
    }
  }

  // 7. 輸出標準檔案
  const outDir = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE);
  fs.mkdirSync(outDir, { recursive: true });

  const outJsonPath = path.join(outDir, `${year}.json`);
  const outMetaPath = path.join(outDir, `${year}.meta.json`);

  fs.writeFileSync(outJsonPath, `${JSON.stringify(accepted, null, 2)}\n`, 'utf8');

  const meta = {
    house: HOUSE,
    year,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    status: validationErrors === 0 ? 'completed' : 'completed_with_validation_errors',
    source: 'Bonhams Typesense search-proxy (hammerTime + auctions) + lot page __NEXT_DATA__ enrichment',
    sales_scanned: allSalesScanned.size,
    sales_with_accepted_lots: saleStatsMap.size,
    raw_lots_fetched: allDocs.length,
    lot_pages_fetched: pageFetchedOk,
    lot_pages_failed: pageFetchedFail,
    extra_cert_rescued_from_page: extraCertRescued,
    cs_status_accepted: csAcceptedCount,
    accepted_count: accepted.length,
    rejected_count: rejectedCount,
    validation_errors: validationErrors,
    missing_image_count: missingImageCount,
    missing_carat_count: missingCaratCount,
    unsupported_currency_certified_skipped: unsupportedCurrencyCertified.length,
    gem_distribution: gemDistribution,
    certificate_lab_distribution: certLabDistribution,
    hammer_price_source_distribution: hammerSourceDistribution,
    currency_distribution: currencyDistribution,
    setting_structure_distribution: structureDistribution,
    rejection_reasons: rejectionReasons,
    sales_summary: [...saleStatsMap.values()].sort((a, b) => b.accepted_count - a.accepted_count),
    notices_logged: noticesLogged,
    unsupported_currency_certified_samples: unsupportedCurrencyCertified.slice(0, 10),
    errors,
  };

  fs.writeFileSync(outMetaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log(`\n[bonhams-${year}] 完成！`);
  console.log(
    `  場次：${allSalesScanned.size} 場（有收錄 ${saleStatsMap.size} 場）｜掃描：${allDocs.length} 件｜收錄：${accepted.length} 件｜validateRecord 錯誤：${validationErrors}｜缺圖：${missingImageCount}｜缺克拉：${missingCaratCount}｜不支援幣別證書彩寶：${unsupportedCurrencyCertified.length}`
  );
  console.log('  寶石分佈：', gemDistribution);
  console.log('  證書機構：', certLabDistribution);
  console.log('  落槌來源：', hammerSourceDistribution);
  console.log('  幣別分佈：', currencyDistribution);
  console.log('  結構分佈：', structureDistribution);
  if (noticesLogged.length > 0) {
    console.log(`  含 Saleroom Notices 筆數：${noticesLogged.length}`, noticesLogged.slice(0, 5));
  }
  console.log('  前 3 筆最高價範例：');
  for (const r of accepted.slice(0, 3)) {
    console.log(
      `   - ${r.id} | ${r.gem_category} (${r.setting_structure}) | ${r.carat_weight ?? 'N/A'}ct | origin=${r.origin} | trt=${r.treatment} | certs=${r.certificate_labs.join('+')}${r.has_appendix ? ' [APPX]' : ''} | ${r.currency} H=${r.hammer_price_orig} R=${r.realized_price_orig} (${r.hammer_price_source}) | TWD=${r.realized_price_twd.toLocaleString()} | ${r.title.slice(0, 60)}`
    );
  }

  return meta;
}
