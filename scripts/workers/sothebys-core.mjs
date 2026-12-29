/**
 * 蘇富比（Sotheby's）2022–2026 彩色寶石國際拍賣爬蟲共用引擎
 *
 * 功能架構：
 * 1. 場次清單：掃描 https://www.sothebys.com/en/results?f2=00000164-609b-d1db-a5e6-e9ff0ccd0000&p=<N>
 *    取得目標年份所有珠寶拍賣場次（以實際場次結拍當地日期年份為準，涵蓋跨年 URL）。
 * 2. 完整拍品列表：透過場次頁 __NEXT_DATA__ 取得 auctionId 與場次資訊，並以官方公開 GraphQL
 *    (https://clientapi.prod.sothelabs.com/graphql) 分頁拉齊 lotCardsConnection 全部拍品。
 * 3. 批次詳情查詢：以 GraphQL alias 每批 12 件抓取 lotV2 完整敘述、圖錄註解、臨場公告、來源與高解析圖，
 *    並合併場次級 saleroomNotices 中對應拍品編號的補充證書資訊。
 * 4. 雙軌分流處理：
 *    - ResultVisible（如 Timed 線上場次與登入後 Live 場次）：直接取得實值落槌價（currentBidV2）與含佣成交價
 *      （sold.premiums.finalPriceV2），送入 normalizeLotRecord() 並逐筆 validateRecord() 寫入 <year>.json。
 *    - ResultHidden（未登入隱藏實價之已成交場次）：先透過 parseGemLot() 嚴格篩選出「7 大彩寶 + 8 大國際證書」
 *      完整候選，寫入 <year>.pending.json，待登入後即可秒級補價。
 * 5. 登入補價模式（--hydrate-prices）：
 *    讀取 <year>.pending.json，搭配 SOTHEBYS_COOKIE / SOTHEBYS_COOKIE_FILE / SOTHEBYS_AUTH_TOKEN
 *    批次查詢 bidState，補齊實價並合併寫回 <year>.json 與 <year>.meta.json。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFxRates } from '../../lib/fx.mjs';
import { parseGemLot } from '../../lib/gem-parser.mjs';
import { normalizeLotRecord, validateRecord } from '../../lib/schema.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const RESULTS_BASE_URL = 'https://www.sothebys.com/en/results';
const F2_JEWELRY = '00000164-609b-d1db-a5e6-e9ff0ccd0000';
const GQL_URL = 'https://clientapi.prod.sothelabs.com/graphql';

const DEFAULT_HEADERS = Object.freeze({
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
});

const REQUEST_DELAY_MS = 280;
const LOT_BATCH_SIZE = 12;
const HYDRATE_BATCH_SIZE = 15;

const HTML_ENTITY_MAP = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  hellip: '...',
  deg: '°',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  uuml: 'ü',
  Uuml: 'Ü',
  eacute: 'é',
  Eacute: 'É',
  egrave: 'è',
  Egrave: 'È',
  ecirc: 'ê',
  Ecirc: 'Ê',
  iacute: 'í',
  Iacute: 'Í',
  aacute: 'á',
  Aacute: 'Á',
  agrave: 'à',
  Agrave: 'À',
  acirc: 'â',
  Acirc: 'Â',
  auml: 'ä',
  Auml: 'Ä',
  ocirc: 'ô',
  Ocirc: 'Ô',
  ouml: 'ö',
  Ouml: 'Ö',
  oacute: 'ó',
  Oacute: 'Ó',
  ccedil: 'ç',
  Ccedil: 'Ç',
  ntilde: 'ñ',
  Ntilde: 'Ñ',
  oelig: 'œ',
  OElig: 'Œ',
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 完整解碼 HTML 實體（含拉丁重音字母如 &uuml; -> ü、&iacute; -> í、&eacute; -> é）
 */
export function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&([a-zA-Z0-9]+);/g, (full, name) => (name in HTML_ENTITY_MAP ? HTML_ENTITY_MAP[name] : full));
}

/**
 * 將蘇富比 HTML 欄位轉為結構保留換行的純文字
 */
export function htmlToText(html) {
  if (!html) return '';
  const withBreaks = String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(withBreaks)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 帶禮貌退避重試的 HTTP fetch（嚴禁繞過任何驗證或封鎖，遇 403/CAPTCHA 立即回報）
 */
async function fetchWithRetry(url, options = {}, { retries = 3, label = url } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (res.status === 429 || res.status >= 500) {
        const waitMs = 1500 * attempt;
        console.warn(`[sothebys] HTTP ${res.status} on ${label} (attempt ${attempt}/${retries}), backing off ${waitMs}ms`);
        await sleep(waitMs);
        lastErr = new Error(`HTTP ${res.status} on ${label}`);
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        await sleep(1200 * attempt);
      }
    }
  }
  throw lastErr || new Error(`Fetch failed for ${label}`);
}

/**
 * 建立認證標頭（供登入補價模式使用，無設定時回傳空物件）
 */
export function buildAuthHeaders({ cookieFile = null, cookie = null, authToken = null } = {}) {
  const headers = {};
  const token = authToken || process.env.SOTHEBYS_AUTH_TOKEN || '';
  if (token.trim()) {
    headers.Authorization = token.trim().startsWith('Bearer ') ? token.trim() : `Bearer ${token.trim()}`;
  }

  let cookieHeader = cookie || process.env.SOTHEBYS_COOKIE || '';
  const cFile = cookieFile || process.env.SOTHEBYS_COOKIE_FILE || '';
  if (!cookieHeader && cFile && fs.existsSync(cFile)) {
    const raw = fs.readFileSync(cFile, 'utf8').trim();
    if (raw.startsWith('{') || raw.startsWith('[')) {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.cookies) ? parsed.cookies : [];
      cookieHeader = list
        .filter((c) => c && c.name && c.value !== undefined)
        .filter((c) => !c.domain || /sothebys\.com|sothelabs\.com/i.test(c.domain))
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');
    } else if (/^#\s*Netscape/i.test(raw) || raw.includes('\t')) {
      const pairs = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line || line.startsWith('#')) continue;
        const cols = line.split('\t');
        if (cols.length >= 7 && /sothebys\.com|sothelabs\.com/i.test(cols[0])) {
          pairs.push(`${cols[5]}=${cols[6]}`);
        }
      }
      cookieHeader = pairs.join('; ');
    } else {
      cookieHeader = raw.replace(/^Cookie:\s*/i, '').trim();
    }
  }

  if (cookieHeader.trim()) {
    headers.Cookie = cookieHeader.trim();
  }
  return headers;
}

/**
 * 呼叫蘇富比官方公開 GraphQL API
 */
async function gqlQuery(query, variables = {}, authHeaders = {}) {
  const res = await fetchWithRetry(
    GQL_URL,
    {
      method: 'POST',
      headers: {
        ...DEFAULT_HEADERS,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://www.sothebys.com',
        Referer: 'https://www.sothebys.com/',
        ...authHeaders,
      },
      body: JSON.stringify({ query, variables }),
    },
    { label: 'GraphQL' }
  );

  if (!res.ok) {
    throw new Error(`GraphQL HTTP ${res.status}`);
  }
  const json = await res.json();
  return json;
}

/**
 * 解析 /en/results 單頁上的拍賣場次卡片
 */
function parseResultCards(html) {
  const cards = [];
  const items = html.split(/<li[^>]*class="[^"]*SearchModule-results-item[^"]*"[^>]*>/i).slice(1);
  for (const item of items) {
    const hrefMatch =
      item.match(/<a[^>]*class="Card-info-container"[^>]*href="([^"]+)"/i) ||
      item.match(/href="(https:\/\/www\.sothebys\.com\/en\/[^"]+)"/i);
    const titleMatch = item.match(/class="Card-title"[^>]*>([\s\S]*?)<\/div>/i);
    const detailsMatch = item.match(/class="Card-details"[^>]*>([\s\S]*?)<\/div>/i);
    const url = hrefMatch ? hrefMatch[1].trim() : null;
    const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()) : null;
    const details = detailsMatch
      ? decodeHtmlEntities(detailsMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
      : null;
    if (url) {
      cards.push({ url, title, details });
    }
  }
  return cards;
}

/**
 * 取得指定年份的所有蘇富比珠寶拍賣場次清單（含跨年邊界保護）
 * 支援傳入預掃 catalog 檔路徑以減少對 /en/results 的重複請求。
 */
export async function discoverAuctionsForYear(targetYear, { catalogFile = null } = {}) {
  const allAuctions = [];
  const seenUrls = new Set();

  if (catalogFile && fs.existsSync(catalogFile)) {
    const cached = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
    for (const item of cached) {
      if (!item?.url || seenUrls.has(item.url)) continue;
      if (item.closingYear === targetYear || item.urlYear === targetYear) {
        seenUrls.add(item.url);
        allAuctions.push(item);
      }
    }
    return allAuctions;
  }

  for (let page = 1; page <= 25; page += 1) {
    const pageUrl = `${RESULTS_BASE_URL}?f2=${F2_JEWELRY}&p=${page}`;
    const res = await fetchWithRetry(pageUrl, { headers: DEFAULT_HEADERS }, { label: `results?p=${page}` });
    if (!res.ok) {
      throw new Error(`無法讀取場次清單頁 p=${page}: HTTP ${res.status}`);
    }
    const html = await res.text();
    const cards = parseResultCards(html);
    if (cards.length === 0) break;

    let maxYearOnPage = 0;
    let minYearOnPage = 9999;

    for (const c of cards) {
      const urlYearMatch = c.url.match(/\/en\/buy\/auction\/(\d{4})\//i);
      const detailYears = [...(c.details || '').matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1]));
      const closingYear =
        detailYears.length > 0 ? detailYears[detailYears.length - 1] : urlYearMatch ? Number(urlYearMatch[1]) : null;

      if (closingYear) {
        if (closingYear > maxYearOnPage) maxYearOnPage = closingYear;
        if (closingYear < minYearOnPage) minYearOnPage = closingYear;
      }

      if (!urlYearMatch) continue; // 排除展覽與數位圖錄，僅保留正式拍賣場
      const urlYear = Number(urlYearMatch[1]);
      if (closingYear === targetYear || urlYear === targetYear) {
        if (!seenUrls.has(c.url)) {
          seenUrls.add(c.url);
          allAuctions.push({ ...c, urlYear, closingYear, page });
        }
      }
    }

    // 頁面按日期由新到舊排序：當整頁最大年份已小於目標年份 - 1（留 1 年跨年緩衝）即可停止翻頁
    if (maxYearOnPage > 0 && maxYearOnPage < targetYear - 1) {
      break;
    }
    await sleep(REQUEST_DELAY_MS);
  }

  return allAuctions;
}

/**
 * 將 ISO 時間戳依拍賣地點時區轉換為當地 YYYY-MM-DD 日期
 */
function toLocalIsoDate(isoTimestamp, timeZone) {
  if (!isoTimestamp) return null;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return null;
  try {
    if (timeZone) {
      const formatted = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d);
      if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted;
    }
  } catch {
    // 未知時區時退回 UTC 日曆切分
  }
  return isoTimestamp.slice(0, 10);
}

/**
 * 判斷拍賣場次是否為明顯與彩寶無關的純手錶／純手袋／純文獻場次
 * 注意：複合場（如 Jewels & Watches、Treasures、Hôtel Lambert、Une demeure princière）皆保留掃描！
 */
function isClearlyNonJewelryAuction(title, departmentNames = []) {
  const t = String(title || '').trim();
  if (/^(?:Fine|Important)\s+Watches\b/i.test(t) && !/jewel/i.test(t)) return true;
  if (/^Handbags\s*(?:&|and)\s*Accessories\b/i.test(t) && !/jewel/i.test(t)) return true;
  if (/\|\s*Documentation\s*$/i.test(t)) return true;
  if (departmentNames.length > 0 && !departmentNames.some((d) => /jewel/i.test(d))) {
    // 仍以標題含 jewel/gem/diamond/bijoux/écrin 為保護條件
    if (!/jewel|gem|diamond|bijoux|[eé]crin/i.test(t)) return true;
  }
  return false;
}

/**
 * 標題初篩：快速跳過 100% 確定非 7 大彩寶的物件（手錶、手袋、純金銀無石、明確非目標寶石），
 * 對所有含 7 大彩寶詞、彩色詞、專名鑽石、高估價鑽石、多寶石珠寶一律放行進 lotV2 詳情精查（寧寬勿漏）。
 */
function shouldFetchLotDetail(card, currency, fxRates) {
  const title = `${card.title || ''} ${card.subtitle || ''}`.trim();
  if (!title) return true;

  // 1. 明確含 7 大目標彩寶關鍵詞（英／法／中）或廣義碧璽／金綠寶石／多寶石詞 → 一律必查
  const positiveGemRe =
    /\b(?:rub(?:y|ies|is)|sapphires?|saphirs?|padparadscha|emeralds?|[eé]meraudes?|spinels?|spinelles?|para[ií]ba|cuprian|tourmalines?|alexandrites?|chrysoberyl|gem[-\s]?set|multi[-\s]?gem|colou?red\s+(?:stone|diamond)|precious\s+stone)\b|(?:紅寶|红宝|藍寶|蓝宝|剛玉|刚玉|帕帕拉恰|祖母[綠绿]|尖晶|帕拉[依伊]巴|碧璽|碧玺|亞歷山大|亚历山大|變石|变石|彩鑽|彩钻)/iu;
  if (positiveGemRe.test(title)) return true;

  // 2. 明確含彩色鑽石色詞／著名彩鑽詞彙（含 Golden / Canary / Cognac / Champagne / Argyle / Rose / Bleu / Blu / Star / Enigma）
  const colorDiamondCueRe =
    /\b(?:fancy|pink|blue|yellow|green|orange|red|purple|violet|brown|gray|grey|black|chameleon|canary|golden|cognac|champagne|argyle|bleu|blu|rose|jaune|vert|brun|gris|noir)\b|(?:粉紅|粉鑽|藍鑽|黃鑽|綠鑽|橘鑽|橙鑽|紅鑽|紫鑽|棕鑽|金黃)/iu;
  if (colorDiamondCueRe.test(title) && /\b(?:diamonds?|diamants?|ring|earrings?|necklace|bracelet|brooch|pendant|bague|collier|boucles|pendentif|broche|star|enigma)\b|(?:鑽|钻|戒|耳環|項鍊|手鍊|胸針|吊墜)/iu.test(title)) {
    return true;
  }

  // 3. 明確非目標品項（手錶、手袋、文獻、純銀器、家具、繪畫等，且未命中上方彩寶詞）→ 直接略過
  const excludeNonJewelryRe =
    /\b(?:wristwatch|pocket\s+watch|table\s+clock|desk\s+clock|chronograph|horology|handbag|birkin|kelly|constance|pochette|clutch|luggage|trunk|briefcase|book|catalogue|photograph|lithograph|etching|painting|drawing|chair|table|armchair|cabinet|console|candlestick|candelabra|teapot|tureen|cutlery|flatware|snuff\s*box|cigarette\s+case|vanity\s+case|compact|lighter|fountain\s+pen|scarf|tie|belt|shoe|boot)\b|(?:腕錶|手錶|懷錶|座鐘|手袋|愛馬仕|凱莉包|柏金包)/iu;
  if (excludeNonJewelryRe.test(title)) return false;

  // 4. 明確非目標主寶石開頭（珍珠、翡翠、珊瑚、綠松石、蛋白石、海藍寶、拓帕石、紫水晶、石榴石、瑪瑙、縞瑪瑙、孔雀石、青金石、貝母、琺瑯、象牙、水晶等）且不含鑽石/彩寶 → 直接略過
  const nonTargetStoneRe =
    /\b(?:pearls?|perles?|jadeite|jade|coral|corail|turquoise|opals?|aquamarine|aigue[-\s]?marine|amethyst|am[eé]thyste|citrine|peridot|p[eé]ridot|tanzanite|topaz|topaze|garnet|grenat|tsavorite|spessartite|morganite|kunzite|moonstone|onyx|malachite|lapis|mother[-\s]?of[-\s]?pearl|nacre|enamel|[eé]mail|agate|carnelian|chalcedony|quartz|rock\s+crystal|cristal\s+de\s+roche|amber|ambre|jet|wood|bois|ivory|ivoire|porcelain|porcelaine|glass|verre|hardstone|cameo|cam[eé]e|intaglio|coin|monnaie|medallion|scarab|shell|coquillage|horn|corne|tortoiseshell|lacquer|laque)\b|(?:珍珠|翡翠|珊瑚|綠松石|蛋白石|歐泊|海藍寶|紫水晶|黃水晶|橄欖石|坦桑石|托帕石|石榴石|縞瑪瑙|孔雀石|青金石|母貝|琺瑯)/iu;
  if (nonTargetStoneRe.test(title)) return false;

  // 5. 純貴金屬無寶石首飾（如 "Gold bracelet", "Platinum chain", "Two gold rings"）→ 略過
  const plainMetalOnlyRe =
    /^(?:a\s+|an\s+|pair\s+of\s+|set\s+of\s+|two\s+|three\s+|four\s+|group\s+of\s+)?(?:(?:18k|14k|22k|yellow|white|rose|pink|two[-\s]?colou?r|tri[-\s]?colou?r|textured|woven|hammered|vintage|antique|retro|modern|sculptural|art\s+deco)\s+)*(?:gold|platinum|silver|steel|titanium|brass|bronze|or\s+jaune|or\s+gris|or\s+rose|platine|argent)(?:\s+(?:and|et)\s+(?:gold|platinum|silver|steel|or|platine|argent))*\s+(?:ring|band|bracelet|bangle|cuff|necklace|chain|collar|choker|earrings?|earclips?|ear\s+clips?|brooch|clip|pendant|charm|cufflinks?|dress\s+set|studs?|suite|demi[-\s]?parure|parure|bague|bracelet|collier|cha[iî]ne|boucles|broche|pendentif|boutons)\b/i;
  if (plainMetalOnlyRe.test(title) && !/\b(?:diamond|diamant)\b/i.test(title)) {
    return false;
  }

  // 6. 一般低估價純 "Diamond Ring / Earrings / Bracelet / Necklace"（無彩色詞、無專名詞）：
  //    為防遺漏無顏色詞但實際是著名彩鑽的頂級拍品（如 Golden Canary），
  //    高估價（約等值 USD 80,000 以上）或含特殊專名詞（Important / Magnificent / Rare / Superb / The ...）仍抓詳情檢查！
  const plainDiamondTitleRe =
    /^(?:pair\s+of\s+|set\s+of\s+|two\s+|three\s+)?(?:(?:gold|white\s+gold|yellow\s+gold|rose\s+gold|platinum|silver|antique|vintage|art\s+deco|belle\s+[eé]poque|retro|edwardian|victorian|modern|pave|pav[eé]|eternity|solitaire|band|rivi[eè]re|line|tennis|cluster|hoop|stud|pendent|pendant|drop|chandelier|bangle|cuff|link|chain)\s*,?\s*)*(?:diamonds?|diamants?)(?:\s+(?:and|et)\s+(?:gold|platinum|white\s+gold|yellow\s+gold|rose\s+gold|or|platine))*\s+(?:ring|band|earrings?|earclips?|ear\s+clips?|studs?|necklace|pendant|pendant\s+necklace|bracelet|bangle|cuff|brooch|clip|clips|double\s+clip|tiara|cufflinks?|choker|collar|demi[-\s]?parure|parure|suite|bague|boucles\s+d['’]oreilles|collier|bracelet|broche|pendentif)(?:\s*\|.*)?$/i;

  if (plainDiamondTitleRe.test(title)) {
    const highEst = Number(card.estimateV2?.highEstimate?.amount || 0);
    const rateToTwd = fxRates?.rates_to_twd?.[currency] || 32.5;
    const highEstTwd = highEst * rateToTwd;
    // 約新台幣 250 萬（約 USD 75,000）以上才進一步確認是否內文為未標於標題的彩鑽
    return highEstTwd >= 2_500_000;
  }

  // 7. 其餘無法確定之標題（如藝術家簽名專名拍品）一律保守放行抓詳情
  return true;
}

/**
 * 抓取單場拍賣頁面 __NEXT_DATA__ 中的 Auction 資訊，再以 GraphQL 分頁抓齊全部 LotCard
 */
async function fetchAuctionAndLotCards(auctionUrl) {
  const res = await fetchWithRetry(auctionUrl, { headers: DEFAULT_HEADERS }, { label: auctionUrl });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${auctionUrl}`);
  }
  const html = await res.text();
  const nextMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!nextMatch) {
    throw new Error(`找不到 __NEXT_DATA__: ${auctionUrl}`);
  }
  const nextData = JSON.parse(nextMatch[1]);
  const pageProps = nextData?.props?.pageProps || {};
  const cache = pageProps.apolloCache || {};
  const auctionKey = Object.keys(cache).find((k) => k.startsWith('Auction:'));
  const auctionObj = auctionKey ? cache[auctionKey] : null;
  const auctionId = pageProps.auctionId || auctionObj?.auctionId;

  if (!auctionId || !auctionObj) {
    throw new Error(`找不到 Auction 資料: ${auctionUrl}`);
  }

  const totalLotCount = Number(pageProps.totalLotCount || 0);
  const tz = auctionObj.locationV2?.timezone || auctionObj.locationV2?.displayLocation?.timezone || null;
  const rawDateIso =
    auctionObj.dates?.closed ||
    auctionObj.dates?.goesLive ||
    auctionObj.dates?.startsToClose ||
    auctionObj.dates?.acceptsBids ||
    null;
  const saleDate = toLocalIsoDate(rawDateIso, tz);

  const auctionMeta = {
    auctionId,
    url: auctionUrl,
    slugYear: auctionObj.slug?.year || auctionUrl.match(/\/auction\/(\d{4})\//)?.[1] || '',
    slugName: auctionObj.slug?.name || auctionUrl.split('/').filter(Boolean).pop() || '',
    title: auctionObj.title || '',
    sapSaleNumber: auctionObj.sapSaleNumber || null,
    currency: auctionObj.currencyV2 || null,
    location: auctionObj.locationV2?.name || auctionObj.locationV2?.displayLocation?.name || null,
    timezone: tz,
    type: auctionObj.type || null,
    state: auctionObj.state || null,
    departmentNames: Array.isArray(auctionObj.departmentNames) ? auctionObj.departmentNames : [],
    saleDate,
    totalLotCount,
    saleroomNotices: Array.isArray(auctionObj.saleroomNotices)
      ? auctionObj.saleroomNotices.map((n) => (typeof n === 'string' ? n : n?.notice || '')).filter(Boolean)
      : [],
  };

  if (isClearlyNonJewelryAuction(auctionMeta.title, auctionMeta.departmentNames)) {
    return { auctionMeta, lots: [], skippedNonJewelry: true };
  }

  // 透過 GraphQL 抓齊全部 LotCards（每次 limit=100）
  const qCards = `
    query AuctionLots($id: String!, $limit: Int!, $offset: Int!) {
      auction(id: $id, language: ENGLISH) {
        lotCardsConnection(filter: ALL, limit: $limit, offset: $offset) {
          lots {
            lotId
            title
            subtitle
            lotNumber {
              ... on VisibleLotNumber {
                lotDisplayNumber
              }
            }
            slug {
              lotSlug
            }
            withdrawnState {
              state
            }
            estimateV2 {
              ... on LowHighEstimateV2 {
                lowEstimate { amount }
                highEstimate { amount }
              }
            }
            bidState {
              isClosed
              reserveMet
              currentBidV2 { amount currency }
              sold {
                __typename
                ... on ResultVisible {
                  isSold
                  premiums {
                    finalPriceV2 { amount currency }
                  }
                }
              }
            }
            media(imageSizes: [Large, Medium]) {
              images {
                renditions { imageSize url }
              }
            }
          }
        }
      }
    }
  `;

  const lots = [];
  const seenLotIds = new Set();
  const pageLimit = 100;
  const maxPages = Math.max(1, Math.ceil((totalLotCount || 500) / pageLimit) + 1);

  for (let i = 0; i < maxPages; i += 1) {
    const offset = i * pageLimit;
    const resGql = await gqlQuery(qCards, { id: auctionId, limit: pageLimit, offset });
    const batch = resGql?.data?.auction?.lotCardsConnection?.lots || [];
    for (const lot of batch) {
      if (lot?.lotId && !seenLotIds.has(lot.lotId)) {
        seenLotIds.add(lot.lotId);
        lots.push(lot);
      }
    }
    if (batch.length < pageLimit || (totalLotCount > 0 && lots.length >= totalLotCount)) {
      break;
    }
    await sleep(REQUEST_DELAY_MS);
  }

  return { auctionMeta, lots, skippedNonJewelry: false };
}

/**
 * 批次透過 GraphQL alias 取得多件 lotV2 詳情
 */
async function fetchLotDetailsBatch(lotIds, authHeaders = {}) {
  const fields = `
    ... on LotV2 {
      lotId
      title
      subtitle
      slug
      description
      catalogueNote
      saleroomNotice
      provenance
      literature
      exhibition
      lotNumber { ... on VisibleLotNumber { lotDisplayNumber } }
      estimateV2 {
        ... on LowHighEstimateV2 {
          lowEstimate { amount }
          highEstimate { amount }
        }
      }
      bidState {
        isClosed
        reserveMet
        currentBidV2 { amount currency }
        sold {
          __typename
          ... on ResultVisible {
            isSold
            premiums {
              finalPriceV2 { amount currency }
            }
          }
        }
      }
      media(imageSizes: [Large, ExtraLarge, Medium]) {
        images {
          renditions { imageSize url }
        }
      }
    }
  `;

  const aliasParts = lotIds.map((id, idx) => `l${idx}: lotV2(lotId: ${JSON.stringify(id)}, language: ENGLISH) { ${fields} }`);
  const query = `query BatchLotDetails { ${aliasParts.join('\n')} }`;
  const json = await gqlQuery(query, {}, authHeaders);

  const resultMap = new Map();
  if (json?.data) {
    for (const val of Object.values(json.data)) {
      if (val && val.lotId) {
        resultMap.set(val.lotId, val);
      }
    }
  }
  return resultMap;
}

/**
 * 僅批次查詢 bidState（供登入補價模式使用，極輕量高速）
 */
async function fetchBidStatesBatch(lotIds, authHeaders = {}) {
  const aliasParts = lotIds.map(
    (id, idx) => `
      l${idx}: lotV2(lotId: ${JSON.stringify(id)}, language: ENGLISH) {
        ... on LotV2 {
          lotId
          withdrawnState { state }
          bidState {
            isClosed
            reserveMet
            currentBidV2 { amount currency }
            sold {
              __typename
              ... on ResultVisible {
                isSold
                premiums {
                  finalPriceV2 { amount currency }
                }
              }
            }
          }
        }
      }
    `
  );
  const query = `query BatchBidStates { ${aliasParts.join('\n')} }`;
  const json = await gqlQuery(query, {}, authHeaders);
  const resultMap = new Map();
  if (json?.data) {
    for (const val of Object.values(json.data)) {
      if (val && val.lotId) {
        resultMap.set(val.lotId, val);
      }
    }
  }
  return resultMap;
}

/**
 * 從蘇富比 media.images 擷取最佳公開圖片 URL 清單
 */
function extractImageUrls(media) {
  const urls = [];
  const images = media?.images || [];
  const preferredOrder = ['Large', 'ExtraLarge', 'Medium', 'Small'];
  for (const img of images) {
    const renditions = img?.renditions || [];
    let chosen = null;
    for (const size of preferredOrder) {
      const hit = renditions.find((r) => r?.imageSize === size && typeof r.url === 'string' && r.url.startsWith('http'));
      if (hit) {
        chosen = hit.url.trim();
        break;
      }
    }
    if (!chosen) {
      const anyHit = renditions.find((r) => typeof r?.url === 'string' && r.url.startsWith('http'));
      if (anyHit) chosen = anyHit.url.trim();
    }
    if (chosen && !urls.includes(chosen)) {
      urls.push(chosen);
    }
  }
  return urls;
}

/**
 * 找出場次級臨場公告（saleroomNotices）中提及特定拍品編號的文字
 */
function findMatchingAuctionNotices(auctionNotices, lotNumber) {
  if (!Array.isArray(auctionNotices) || auctionNotices.length === 0 || !lotNumber) return [];
  const escaped = String(lotNumber).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\blots?\\s+(?:no\\.?\\s*)?${escaped}\\b`, 'i');
  return auctionNotices.filter((n) => re.test(n));
}

/**
 * 將 BidState 解讀為統一成交狀態
 */
function interpretBidState(cardOrLot, fallbackCurrency) {
  const withdrawn = cardOrLot?.withdrawnState?.state;
  if (withdrawn === 'Withdrawn') {
    return { kind: 'withdrawn' };
  }

  const bs = cardOrLot?.bidState;
  if (!bs) {
    return { kind: 'unknown' };
  }

  const sold = bs.sold;
  const soldType = sold?.__typename || null;

  if (soldType === 'ResultVisible') {
    const finalAmt = Number(sold?.premiums?.finalPriceV2?.amount || 0);
    const hammerAmt = Number(bs.currentBidV2?.amount || 0);
    const cur = sold?.premiums?.finalPriceV2?.currency || bs.currentBidV2?.currency || fallbackCurrency || null;
    if (sold.isSold === false || (finalAmt <= 0 && hammerAmt <= 0)) {
      return { kind: 'unsold' };
    }
    return {
      kind: 'visible_sold',
      currency: cur,
      hammerPrice: hammerAmt > 0 ? hammerAmt : null,
      realizedPrice: finalAmt > 0 ? finalAmt : null,
    };
  }

  if (soldType === 'ResultHidden') {
    if (bs.reserveMet === false) {
      return { kind: 'unsold' };
    }
    if (bs.isClosed === false) {
      return { kind: 'open' };
    }
    return {
      kind: 'hidden_sold',
      currency: bs.currentBidV2?.currency || fallbackCurrency || null,
      reserveMet: bs.reserveMet,
    };
  }

  // 其他未售出型別（如 ResultUnsold / null）
  if (bs.reserveMet === false || (bs.isClosed === true && !sold)) {
    return { kind: 'unsold' };
  }
  return { kind: 'unknown', soldType };
}

/**
 * 計算寶石分類分佈統計
 */
function countByCategory(items, getter) {
  const counts = {};
  for (const item of items) {
    const cat = getter(item);
    if (!cat) continue;
    counts[cat] = (counts[cat] || 0) + 1;
  }
  return counts;
}

/**
 * 執行指定年份完整抓取（支援 2022–2026，自動處理 ResultVisible 實價與 ResultHidden 預掃）
 */
export async function runSothebysYear(targetYear, options = {}) {
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();
  const authHeaders = buildAuthHeaders(options);

  const outDir = path.join(PROJECT_ROOT, 'data', 'raw', 'sothebys');
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, `${targetYear}.json`);
  const pendingPath = path.join(outDir, `${targetYear}.pending.json`);
  const metaPath = path.join(outDir, `${targetYear}.meta.json`);

  if (options.renormalize) {
    return renormalizeYearData(targetYear, { fxRates, jsonPath, pendingPath, metaPath });
  }
  if (options.applyPricesFile) {
    return applyExternalPrices(targetYear, options.applyPricesFile, { fxRates, jsonPath, pendingPath, metaPath });
  }
  if (options.hydratePrices) {
    return hydratePendingPrices(targetYear, { fxRates, authHeaders, jsonPath, pendingPath, metaPath });
  }

  console.log(`\n[sothebys-${targetYear}] 開始探索 ${targetYear} 年蘇富比珠寶拍賣場次...`);
  const discovered = await discoverAuctionsForYear(targetYear, { catalogFile: options.catalogFile || null });
  console.log(`[sothebys-${targetYear}] 初探共發現 ${discovered.length} 場候選場次`);

  const accepted = [];
  const pending = [];
  const seenAcceptedKeys = new Set();
  const seenPendingKeys = new Set();
  const rejectionReasons = {};
  const errors = [];
  const salesSummary = [];

  let salesScanned = 0;
  let salesVisibleCount = 0;
  let salesHiddenCount = 0;
  let rawLotsFetched = 0;
  let detailsFetched = 0;
  let rejectedCount = 0;

  const bumpReject = (reason) => {
    rejectedCount += 1;
    rejectionReasons[reason] = (rejectionReasons[reason] || 0) + 1;
  };

  for (let idx = 0; idx < discovered.length; idx += 1) {
    const entry = discovered[idx];
    let auctionMeta;
    let lots;
    let skippedNonJewelry;

    try {
      const res = await fetchAuctionAndLotCards(entry.url);
      auctionMeta = res.auctionMeta;
      lots = res.lots;
      skippedNonJewelry = res.skippedNonJewelry;
    } catch (err) {
      console.error(`[sothebys-${targetYear}] 場次抓取失敗 (${entry.url}): ${err.message}`);
      errors.push({ stage: 'auction', url: entry.url, message: err.message });
      await sleep(REQUEST_DELAY_MS);
      continue;
    }

    // 依實際場次當地結拍年份嚴格歸戶，避免跨年場重複或錯置
    const actualYear = auctionMeta.saleDate ? Number(auctionMeta.saleDate.slice(0, 4)) : entry.closingYear;
    if (actualYear !== targetYear) {
      console.log(
        `[sothebys-${targetYear}] 跳過跨年場次（實際結拍日 ${auctionMeta.saleDate} ≠ ${targetYear}）: ${auctionMeta.title}`
      );
      await sleep(REQUEST_DELAY_MS);
      continue;
    }

    if (skippedNonJewelry) {
      console.log(`[sothebys-${targetYear}] 跳過非珠寶場次: ${auctionMeta.title}`);
      await sleep(REQUEST_DELAY_MS);
      continue;
    }

    salesScanned += 1;
    rawLotsFetched += lots.length;

    const currency = auctionMeta.currency || 'USD';
    let saleVisibleLots = 0;
    let saleHiddenLots = 0;
    let saleAccepted = 0;
    let salePending = 0;

    // 第一階段：篩選可處理的已售出／隱藏結果候選
    const toFetchDetails = [];
    for (const card of lots) {
      const bidInfo = interpretBidState(card, currency);
      if (bidInfo.kind === 'withdrawn') {
        bumpReject('withdrawn');
        continue;
      }
      if (bidInfo.kind === 'unsold') {
        bumpReject('unsold');
        continue;
      }
      if (bidInfo.kind === 'open' || bidInfo.kind === 'unknown') {
        bumpReject(`bid_state_${bidInfo.kind}`);
        continue;
      }

      if (bidInfo.kind === 'visible_sold') saleVisibleLots += 1;
      if (bidInfo.kind === 'hidden_sold') saleHiddenLots += 1;

      if (!shouldFetchLotDetail(card, currency, fxRates)) {
        bumpReject('prefilter_non_target');
        continue;
      }
      toFetchDetails.push({ card, bidInfo });
    }

    if (saleVisibleLots > 0) salesVisibleCount += 1;
    if (saleHiddenLots > 0) salesHiddenCount += 1;

    console.log(
      `[sothebys-${targetYear}] (${idx + 1}/${discovered.length}) ${auctionMeta.sapSaleNumber || auctionMeta.slugName} | ${auctionMeta.saleDate} | ${auctionMeta.location || '?'} | ${auctionMeta.type} | lots=${lots.length} (vis=${saleVisibleLots}, hid=${saleHiddenLots}) | 需查詳情=${toFetchDetails.length}`
    );

    // 第二階段：批次 GraphQL 取得 lotV2 詳情
    for (let i = 0; i < toFetchDetails.length; i += LOT_BATCH_SIZE) {
      const slice = toFetchDetails.slice(i, i + LOT_BATCH_SIZE);
      const batchIds = slice.map((s) => s.card.lotId);
      let detailMap;
      try {
        detailMap = await fetchLotDetailsBatch(batchIds, authHeaders);
        detailsFetched += slice.length;
      } catch (err) {
        console.error(`[sothebys-${targetYear}] 批次詳情失敗 (${auctionMeta.slugName} offset ${i}): ${err.message}`);
        errors.push({ stage: 'lot_batch', auction: auctionMeta.slugName, offset: i, message: err.message });
        await sleep(800);
        continue;
      }

      for (const { card, bidInfo } of slice) {
        const detail = detailMap.get(card.lotId);
        if (!detail) {
          errors.push({ stage: 'lot_missing', auction: auctionMeta.slugName, lotId: card.lotId });
          continue;
        }

        const lotNumber =
          detail.lotNumber?.lotDisplayNumber || card.lotNumber?.lotDisplayNumber || null;
        const lotSlug =
          (typeof detail.slug === 'string' && detail.slug) ||
          card.slug?.lotSlug ||
          null;
        const lotUrl = lotSlug
          ? `https://www.sothebys.com/en/buy/auction/${auctionMeta.slugYear}/${auctionMeta.slugName}/${lotSlug}`
          : auctionMeta.url;

        const lotSaleroomNotice = htmlToText(detail.saleroomNotice);
        const matchedAuctionNotices = findMatchingAuctionNotices(auctionMeta.saleroomNotices, lotNumber);
        const mergedDescription = [
          htmlToText(detail.description),
          lotSaleroomNotice,
          ...matchedAuctionNotices.map((n) => htmlToText(n)),
        ]
          .filter(Boolean)
          .join('\n\n');

        const catalogueNote = htmlToText(detail.catalogueNote);
        const provenance = [htmlToText(detail.provenance), htmlToText(detail.literature), htmlToText(detail.exhibition)]
          .filter(Boolean)
          .join('\n');

        const detailImages = extractImageUrls(detail.media);
        const cardImages = detailImages.length > 0 ? detailImages : extractImageUrls(card.media);

        const effectiveBid = interpretBidState(detail, bidInfo.currency || currency);
        const finalBid = effectiveBid.kind === 'visible_sold' ? effectiveBid : bidInfo;

        const rawLot = {
          auction_house: 'sothebys',
          sale_id: auctionMeta.sapSaleNumber || auctionMeta.slugName,
          sale_title: auctionMeta.title,
          sale_location: auctionMeta.location,
          sale_date: auctionMeta.saleDate,
          lot_number: lotNumber,
          lot_url: lotUrl,
          image_url: cardImages[0] || null,
          image_urls: cardImages,
          title: decodeHtmlEntities(detail.title || card.title || '').trim(),
          subtitle: detail.subtitle ? decodeHtmlEntities(detail.subtitle).trim() : null,
          description: mergedDescription,
          catalogue_note: catalogueNote,
          provenance,
          currency: finalBid.currency || currency,
          estimate_low_orig:
            Number(detail.estimateV2?.lowEstimate?.amount || card.estimateV2?.lowEstimate?.amount || 0) || null,
          estimate_high_orig:
            Number(detail.estimateV2?.highEstimate?.amount || card.estimateV2?.highEstimate?.amount || 0) || null,
        };

        if (finalBid.kind === 'visible_sold') {
          const norm = normalizeLotRecord(
            {
              ...rawLot,
              hammer_price_orig: finalBid.hammerPrice,
              realized_price_orig: finalBid.realizedPrice,
              is_sold: true,
            },
            fxRates,
            { requireUrl: true }
          );

          if (norm.accepted) {
            const check = validateRecord(norm.record, { requireUrl: true });
            if (!check.valid) {
              errors.push({ stage: 'validate', id: norm.record.id, errors: check.errors });
              bumpReject('validation_failed');
            } else {
              const dedupKey = norm.record.lot_url || norm.record.id;
              if (!seenAcceptedKeys.has(dedupKey)) {
                seenAcceptedKeys.add(dedupKey);
                accepted.push(norm.record);
                saleAccepted += 1;
              }
            }
          } else {
            bumpReject(norm.reason || 'rejected');
          }
        } else if (finalBid.kind === 'hidden_sold') {
          // 預掃 ResultHidden 拍品：僅保留確實屬於 7 大彩寶 + 8 大國際鑑定證書的候選
          const parsed = parseGemLot({
            title: rawLot.title,
            subtitle: rawLot.subtitle,
            description: rawLot.description,
            catalogue_note: rawLot.catalogue_note,
            provenance: rawLot.provenance,
          });

          if (!parsed.gem_category) {
            bumpReject(parsed.reject_reason || 'unsupported_gem_category');
          } else if (!Array.isArray(parsed.certificates) || parsed.certificates.length === 0) {
            bumpReject('no_approved_certificate');
          } else {
            const dedupKey = card.lotId || rawLot.lot_url;
            if (!seenPendingKeys.has(dedupKey)) {
              seenPendingKeys.add(dedupKey);
              pending.push({
                ...rawLot,
                lot_id: card.lotId,
                auction_id: auctionMeta.auctionId,
                auction_url: auctionMeta.url,
                auction_type: auctionMeta.type,
                bid_state_status: 'ResultHidden',
                reserve_met: finalBid.reserveMet ?? null,
                scraped_at: new Date().toISOString(),
                parsed_preview: {
                  gem_category: parsed.gem_category,
                  gem_category_zh: parsed.gem_category_zh,
                  setting_structure: parsed.setting_structure,
                  carat_weight: parsed.carat_weight,
                  single_stone_carat: parsed.single_stone_carat,
                  origin: parsed.origin,
                  treatment: parsed.treatment,
                  certificate_labs: parsed.certificate_labs,
                  has_appendix: parsed.has_appendix,
                  brand_signed: parsed.brand_signed,
                  diamond_color_grade: parsed.diamond_color_grade,
                },
              });
              salePending += 1;
            }
          }
        }
      }

      await sleep(REQUEST_DELAY_MS);
    }

    salesSummary.push({
      sale_id: auctionMeta.sapSaleNumber || auctionMeta.slugName,
      title: auctionMeta.title,
      sale_date: auctionMeta.saleDate,
      location: auctionMeta.location,
      type: auctionMeta.type,
      currency,
      total_lots: lots.length,
      visible_sold_lots: saleVisibleLots,
      hidden_sold_lots: saleHiddenLots,
      accepted_count: saleAccepted,
      pending_count: salePending,
      url: auctionMeta.url,
    });

    await sleep(REQUEST_DELAY_MS);
  }

  // 穩定排序並做最終逐筆 validateRecord 檢核
  accepted.sort((a, b) => {
    const d = (a.sale_date || '').localeCompare(b.sale_date || '');
    if (d !== 0) return d;
    const s = (a.sale_id || '').localeCompare(b.sale_id || '');
    if (s !== 0) return s;
    return String(a.lot_number || '').localeCompare(String(b.lot_number || ''), undefined, { numeric: true });
  });

  pending.sort((a, b) => {
    const d = (a.sale_date || '').localeCompare(b.sale_date || '');
    if (d !== 0) return d;
    const s = (a.sale_id || '').localeCompare(b.sale_id || '');
    if (s !== 0) return s;
    return String(a.lot_number || '').localeCompare(String(b.lot_number || ''), undefined, { numeric: true });
  });

  let validationErrors = 0;
  for (const rec of accepted) {
    const v = validateRecord(rec, { requireUrl: true });
    if (!v.valid) {
      validationErrors += 1;
      errors.push({ stage: 'final_validate', id: rec.id, errors: v.errors });
    }
  }

  const meta = {
    house: 'sothebys',
    year: targetYear,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    status: pending.length > 0 ? 'phase1_pending_login' : 'completed',
    sales_scanned: salesScanned,
    sales_visible_count: salesVisibleCount,
    sales_hidden_count: salesHiddenCount,
    raw_lots_fetched: rawLotsFetched,
    details_fetched: detailsFetched,
    accepted_count: accepted.length,
    pending_login_count: pending.length,
    rejected_count: rejectedCount,
    validation_errors: validationErrors,
    gem_category_counts_accepted: countByCategory(accepted, (r) => r.gem_category),
    gem_category_counts_pending: countByCategory(pending, (r) => r.parsed_preview?.gem_category),
    rejection_reasons: rejectionReasons,
    sales_summary: salesSummary,
    errors,
  };

  fs.writeFileSync(jsonPath, `${JSON.stringify(accepted, null, 2)}\n`, 'utf8');
  fs.writeFileSync(pendingPath, `${JSON.stringify(pending, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log(
    `\n[sothebys-${targetYear}] 完成！場次=${salesScanned} (Visible場=${salesVisibleCount}, Hidden場=${salesHiddenCount}) | 實價收錄=${accepted.length} | 待登入補價=${pending.length} | 驗證錯誤=${validationErrors}`
  );
  console.log(`  實價寶石分佈:`, meta.gem_category_counts_accepted);
  console.log(`  待補價寶石分佈:`, meta.gem_category_counts_pending);
  return meta;
}

/**
 * 登入後補價模式：讀取 <year>.pending.json，透過已登入憑證批次補齊 bidState 實價，
 * 合併寫回 <year>.json、<year>.pending.json 與 <year>.meta.json。
 */
export async function hydratePendingPrices(targetYear, { fxRates, authHeaders, jsonPath, pendingPath, metaPath }) {
  if (!authHeaders.Cookie && !authHeaders.Authorization) {
    throw new Error(
      '補價模式需提供蘇富比登入憑證：請設定 SOTHEBYS_COOKIE、SOTHEBYS_COOKIE_FILE 或 SOTHEBYS_AUTH_TOKEN，或傳入 --cookie-file <path>'
    );
  }
  if (!fs.existsSync(pendingPath)) {
    console.log(`[sothebys-${targetYear}] 找不到待補價檔 ${pendingPath}，無需補價。`);
    return null;
  }

  const existingAccepted = fs.existsSync(jsonPath) ? JSON.parse(fs.readFileSync(jsonPath, 'utf8')) : [];
  const pendingList = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
  const prevMeta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};

  console.log(`[sothebys-${targetYear}] 開始補價模式：既有實價=${existingAccepted.length}，待補價=${pendingList.length}`);

  const acceptedMap = new Map();
  for (const rec of existingAccepted) {
    acceptedMap.set(rec.lot_url || rec.id, rec);
  }

  const stillPending = [];
  let hydratedAccepted = 0;
  let hydratedUnsold = 0;
  const hydrateErrors = [];

  for (let i = 0; i < pendingList.length; i += HYDRATE_BATCH_SIZE) {
    const slice = pendingList.slice(i, i + HYDRATE_BATCH_SIZE);
    const ids = slice.map((item) => item.lot_id).filter(Boolean);
    let bsMap;
    try {
      bsMap = await fetchBidStatesBatch(ids, authHeaders);
    } catch (err) {
      console.error(`[sothebys-${targetYear}] 補價批次失敗 (offset ${i}): ${err.message}`);
      hydrateErrors.push({ stage: 'hydrate_batch', offset: i, message: err.message });
      stillPending.push(...slice);
      await sleep(800);
      continue;
    }

    for (const item of slice) {
      const liveLot = bsMap.get(item.lot_id);
      if (!liveLot) {
        stillPending.push(item);
        continue;
      }
      const bidInfo = interpretBidState(liveLot, item.currency);
      if (bidInfo.kind === 'visible_sold') {
        const norm = normalizeLotRecord(
          {
            ...item,
            currency: bidInfo.currency || item.currency,
            hammer_price_orig: bidInfo.hammerPrice,
            realized_price_orig: bidInfo.realizedPrice,
            is_sold: true,
          },
          fxRates,
          { requireUrl: true }
        );
        if (norm.accepted) {
          const v = validateRecord(norm.record, { requireUrl: true });
          if (v.valid) {
            acceptedMap.set(norm.record.lot_url || norm.record.id, norm.record);
            hydratedAccepted += 1;
          } else {
            hydrateErrors.push({ stage: 'hydrate_validate', id: norm.record.id, errors: v.errors });
          }
        }
      } else if (bidInfo.kind === 'unsold' || bidInfo.kind === 'withdrawn') {
        hydratedUnsold += 1;
      } else {
        stillPending.push(item);
      }
    }

    await sleep(REQUEST_DELAY_MS);
  }

  const mergedAccepted = [...acceptedMap.values()].sort((a, b) => {
    const d = (a.sale_date || '').localeCompare(b.sale_date || '');
    if (d !== 0) return d;
    const s = (a.sale_id || '').localeCompare(b.sale_id || '');
    if (s !== 0) return s;
    return String(a.lot_number || '').localeCompare(String(b.lot_number || ''), undefined, { numeric: true });
  });

  let validationErrors = 0;
  for (const rec of mergedAccepted) {
    const v = validateRecord(rec, { requireUrl: true });
    if (!v.valid) {
      validationErrors += 1;
      hydrateErrors.push({ stage: 'final_validate', id: rec.id, errors: v.errors });
    }
  }

  const nextMeta = {
    ...prevMeta,
    house: 'sothebys',
    year: targetYear,
    hydrated_at: new Date().toISOString(),
    status: stillPending.length === 0 ? 'completed' : 'phase1_pending_login',
    accepted_count: mergedAccepted.length,
    pending_login_count: stillPending.length,
    hydrated_newly_accepted: hydratedAccepted,
    hydrated_unsold_removed: hydratedUnsold,
    validation_errors: validationErrors,
    gem_category_counts_accepted: countByCategory(mergedAccepted, (r) => r.gem_category),
    gem_category_counts_pending: countByCategory(stillPending, (r) => r.parsed_preview?.gem_category),
    errors: [...(prevMeta.errors || []), ...hydrateErrors],
  };

  fs.writeFileSync(jsonPath, `${JSON.stringify(mergedAccepted, null, 2)}\n`, 'utf8');
  fs.writeFileSync(pendingPath, `${JSON.stringify(stillPending, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(nextMeta, null, 2)}\n`, 'utf8');

  console.log(
    `[sothebys-${targetYear}] 補價完成！新增實價=${hydratedAccepted}、移除流拍=${hydratedUnsold}、總實價=${mergedAccepted.length}、剩餘待補=${stillPending.length}、驗證錯誤=${validationErrors}`
  );
  return nextMeta;
}

/**
 * 套用外部（例如已登入瀏覽器讀取頁面顯示之 Lot Sold 成交價）回填價格檔至 <year>.pending.json，
 * 合併正規化寫入 <year>.json、<year>.pending.json 與 <year>.meta.json。
 * 支援價格檔格式：陣列或物件（含 items/results/lots），每筆可由 lot_id、lot_url 或 (auction_url + lot_number) 匹配，
 * 接受 realized_price_orig / sold_price / price_realized、hammer_price_orig / hammer_price、currency、is_sold / status。
 */
export async function applyExternalPrices(targetYear, pricesFilePath, { fxRates, jsonPath, pendingPath, metaPath }) {
  if (!fs.existsSync(pricesFilePath)) {
    throw new Error(`找不到價格回填檔：${pricesFilePath}`);
  }
  if (!fs.existsSync(pendingPath)) {
    console.log(`[sothebys-${targetYear}] 無待補價檔 ${pendingPath}，略過。`);
    return null;
  }

  const rawPrices = JSON.parse(fs.readFileSync(pricesFilePath, 'utf8'));
  const entries = Array.isArray(rawPrices)
    ? rawPrices
    : Array.isArray(rawPrices.items)
      ? rawPrices.items
      : Array.isArray(rawPrices.lots)
        ? rawPrices.lots
        : Array.isArray(rawPrices.results)
          ? rawPrices.results
          : Object.values(rawPrices);

  const byLotId = new Map();
  const byLotUrl = new Map();
  const byAuctionLotNum = new Map();

  const normUrl = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
  const normLotNum = (n) => String(n || '').trim().toLowerCase();

  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    if (e.lot_id || e.lotId) byLotId.set(String(e.lot_id || e.lotId).trim(), e);
    if (e.lot_url || e.lotUrl || e.url) byLotUrl.set(normUrl(e.lot_url || e.lotUrl || e.url), e);
    if ((e.auction_url || e.auctionUrl) && (e.lot_number || e.lotNumber)) {
      const k = `${normUrl(e.auction_url || e.auctionUrl)}#${normLotNum(e.lot_number || e.lotNumber)}`;
      byAuctionLotNum.set(k, e);
    }
  }

  const existingAccepted = fs.existsSync(jsonPath) ? JSON.parse(fs.readFileSync(jsonPath, 'utf8')) : [];
  const pendingList = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
  const prevMeta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};

  const acceptedMap = new Map();
  for (const rec of existingAccepted) {
    acceptedMap.set(rec.lot_url || rec.id, rec);
  }

  const stillPending = [];
  let appliedAccepted = 0;
  let appliedUnsold = 0;
  const applyErrors = [];

  for (const item of pendingList) {
    const match =
      (item.lot_id && byLotId.get(String(item.lot_id).trim())) ||
      (item.lot_url && byLotUrl.get(normUrl(item.lot_url))) ||
      (item.auction_url && item.lot_number && byAuctionLotNum.get(`${normUrl(item.auction_url)}#${normLotNum(item.lot_number)}`)) ||
      null;

    if (!match) {
      stillPending.push(item);
      continue;
    }

    const explicitlyUnsold =
      match.is_sold === false ||
      match.sold === false ||
      /\b(?:unsold|passed|bought\s*in|withdrawn|not\s+sold)\b/i.test(String(match.status || ''));

    const realized = match.realized_price_orig ?? match.realized_price ?? match.sold_price ?? match.price_realized ?? null;
    const hammer = match.hammer_price_orig ?? match.hammer_price ?? null;

    if (explicitlyUnsold) {
      appliedUnsold += 1;
      continue;
    }
    if (!realized && !hammer) {
      stillPending.push(item);
      continue;
    }

    const norm = normalizeLotRecord(
      {
        ...item,
        currency: match.currency || item.currency,
        hammer_price_orig: hammer,
        realized_price_orig: realized,
        is_sold: true,
      },
      fxRates,
      { requireUrl: true }
    );

    if (norm.accepted) {
      const v = validateRecord(norm.record, { requireUrl: true });
      if (v.valid) {
        acceptedMap.set(norm.record.lot_url || norm.record.id, norm.record);
        appliedAccepted += 1;
      } else {
        applyErrors.push({ stage: 'apply_validate', id: norm.record.id, errors: v.errors });
      }
    } else {
      applyErrors.push({ stage: 'apply_normalize', lot_url: item.lot_url, reason: norm.reason, detail: norm.detail });
    }
  }

  const mergedAccepted = [...acceptedMap.values()].sort((a, b) => {
    const d = (a.sale_date || '').localeCompare(b.sale_date || '');
    if (d !== 0) return d;
    const s = (a.sale_id || '').localeCompare(b.sale_id || '');
    if (s !== 0) return s;
    return String(a.lot_number || '').localeCompare(String(b.lot_number || ''), undefined, { numeric: true });
  });

  let validationErrors = 0;
  for (const rec of mergedAccepted) {
    const v = validateRecord(rec, { requireUrl: true });
    if (!v.valid) {
      validationErrors += 1;
      applyErrors.push({ stage: 'final_validate', id: rec.id, errors: v.errors });
    }
  }

  const nextMeta = {
    ...prevMeta,
    house: 'sothebys',
    year: targetYear,
    hydrated_at: new Date().toISOString(),
    status: stillPending.length === 0 ? 'completed' : 'phase1_pending_login',
    accepted_count: mergedAccepted.length,
    pending_login_count: stillPending.length,
    hydrated_newly_accepted: appliedAccepted,
    hydrated_unsold_removed: appliedUnsold,
    validation_errors: validationErrors,
    gem_category_counts_accepted: countByCategory(mergedAccepted, (r) => r.gem_category),
    gem_category_counts_pending: countByCategory(stillPending, (r) => r.parsed_preview?.gem_category),
    errors: [...(prevMeta.errors || []), ...applyErrors],
  };

  fs.writeFileSync(jsonPath, `${JSON.stringify(mergedAccepted, null, 2)}\n`, 'utf8');
  fs.writeFileSync(pendingPath, `${JSON.stringify(stillPending, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(nextMeta, null, 2)}\n`, 'utf8');

  console.log(
    `[sothebys-${targetYear}] 外部價格回填完成！新增實價=${appliedAccepted}、移除流拍=${appliedUnsold}、總實價=${mergedAccepted.length}、剩餘待補=${stillPending.length}、驗證錯誤=${validationErrors}`
  );
  return nextMeta;
}

/**
 * 本地快速重正規化模式：使用最新 lib/gem-parser.mjs 與 lib/schema.mjs 重算既有 <year>.json 與 <year>.pending.json，
 * 無需重新抓取網頁，自動移除新攔截之假陽性並更新證書日期、結構與克拉重。
 */
export async function renormalizeYearData(targetYear, { fxRates, jsonPath, pendingPath, metaPath }) {
  const existingAccepted = fs.existsSync(jsonPath) ? JSON.parse(fs.readFileSync(jsonPath, 'utf8')) : [];
  const existingPending = fs.existsSync(pendingPath) ? JSON.parse(fs.readFileSync(pendingPath, 'utf8')) : [];
  const prevMeta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};

  const saleUrlById = new Map();
  for (const s of prevMeta.sales_summary || []) {
    if (s.sale_id && s.url) saleUrlById.set(s.sale_id, s.url);
  }

  const nextAccepted = [];
  const droppedAccepted = [];
  for (const rec of existingAccepted) {
    const norm = normalizeLotRecord(
      {
        auction_house: rec.auction_house,
        sale_id: rec.sale_id,
        sale_title: rec.sale_title,
        sale_location: rec.sale_location,
        sale_date: rec.sale_date,
        lot_number: rec.lot_number,
        lot_url: rec.lot_url,
        image_url: rec.image_url,
        image_urls: rec.image_urls,
        title: rec.title,
        subtitle: rec.subtitle,
        description: rec.description,
        currency: rec.currency,
        estimate_low_orig: rec.estimate_low_orig,
        estimate_high_orig: rec.estimate_high_orig,
        hammer_price_orig: rec.hammer_price_source === 'reported' ? rec.hammer_price_orig : null,
        realized_price_orig: rec.realized_price_orig,
        is_sold: true,
        scraped_at: rec.scraped_at,
      },
      fxRates,
      { requireUrl: true }
    );
    if (norm.accepted) {
      const v = validateRecord(norm.record, { requireUrl: true });
      if (v.valid) {
        nextAccepted.push(norm.record);
      } else {
        droppedAccepted.push({ id: rec.id, reason: 'validation_failed', errors: v.errors });
      }
    } else {
      droppedAccepted.push({ id: rec.id, reason: norm.reason, title: rec.title });
    }
  }

  const nextPending = [];
  const droppedPending = [];
  for (const item of existingPending) {
    const parsed = parseGemLot({
      title: item.title,
      subtitle: item.subtitle,
      description: item.description,
      catalogue_note: item.catalogue_note,
      provenance: item.provenance,
    });
    if (!parsed.gem_category || !Array.isArray(parsed.certificates) || parsed.certificates.length === 0) {
      droppedPending.push({ lot_url: item.lot_url, reason: parsed.reject_reason || 'no_approved_certificate', title: item.title });
      continue;
    }
    const auctionUrl =
      item.auction_url ||
      saleUrlById.get(item.sale_id) ||
      (item.lot_url ? item.lot_url.split('/').slice(0, -1).join('/') : null);

    nextPending.push({
      ...item,
      auction_url: auctionUrl,
      parsed_preview: {
        gem_category: parsed.gem_category,
        gem_category_zh: parsed.gem_category_zh,
        setting_structure: parsed.setting_structure,
        carat_weight: parsed.carat_weight,
        single_stone_carat: parsed.single_stone_carat,
        origin: parsed.origin,
        treatment: parsed.treatment,
        certificate_labs: parsed.certificate_labs,
        has_appendix: parsed.has_appendix,
        brand_signed: parsed.brand_signed,
        diamond_color_grade: parsed.diamond_color_grade,
      },
    });
  }

  const nextMeta = {
    ...prevMeta,
    house: 'sothebys',
    year: targetYear,
    renormalized_at: new Date().toISOString(),
    status: nextPending.length > 0 ? 'phase1_pending_login' : 'completed',
    accepted_count: nextAccepted.length,
    pending_login_count: nextPending.length,
    validation_errors: 0,
    gem_category_counts_accepted: countByCategory(nextAccepted, (r) => r.gem_category),
    gem_category_counts_pending: countByCategory(nextPending, (r) => r.parsed_preview?.gem_category),
  };

  fs.writeFileSync(jsonPath, `${JSON.stringify(nextAccepted, null, 2)}\n`, 'utf8');
  fs.writeFileSync(pendingPath, `${JSON.stringify(nextPending, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(nextMeta, null, 2)}\n`, 'utf8');

  console.log(
    `[sothebys-${targetYear}] 重正規化完成：實價 ${existingAccepted.length}→${nextAccepted.length} (剔除 ${droppedAccepted.length}) | 待補價 ${existingPending.length}→${nextPending.length} (剔除 ${droppedPending.length})`
  );
  if (droppedAccepted.length > 0) console.log('  剔除實價假陽性:', droppedAccepted);
  if (droppedPending.length > 0) console.log('  剔除待補價假陽性:', droppedPending.slice(0, 10));
  return nextMeta;
}

/**
 * 解析通用 CLI 參數
 */
export function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    year: null,
    hydratePrices: false,
    renormalize: false,
    applyPricesFile: null,
    cookieFile: null,
    catalogFile: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--year' && argv[i + 1]) {
      opts.year = Number(argv[++i]);
    } else if (a === '--hydrate-prices' || a === '--hydrate') {
      opts.hydratePrices = true;
    } else if (a === '--renormalize' || a === '--reparse') {
      opts.renormalize = true;
    } else if ((a === '--apply-prices' || a === '--prices-file') && argv[i + 1]) {
      opts.applyPricesFile = argv[++i];
    } else if (a === '--cookie-file' && argv[i + 1]) {
      opts.cookieFile = argv[++i];
    } else if (a === '--catalog-file' && argv[i + 1]) {
      opts.catalogFile = argv[++i];
    }
  }
  return opts;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirect) {
  const opts = parseCliArgs();
  if (!opts.year) {
    console.error('用法: node scripts/workers/sothebys-core.mjs --year <2022..2026> [--hydrate-prices] [--cookie-file <path>] [--catalog-file <path>]');
    process.exit(1);
  }
  await runSothebysYear(opts.year, opts);
}
