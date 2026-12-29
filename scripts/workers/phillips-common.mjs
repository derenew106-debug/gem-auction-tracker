/**
 * 富藝斯（Phillips）2022–2026 珠寶專場共用爬蟲核心（scripts/workers/phillips-common.mjs）
 * - 使用 Windows 內建 curl.exe 抓取公開頁面（純 Node fetch 對 www.phillips.com 會收 CDN 403）
 * - 專場清單：PastAuctions hydrate JSON
 * - 專場拍品與詳情：React Router `.data` turbo-stream 輕量端點
 * - 支援選用本機快取目錄（環境變數 PHILLIPS_CACHE_DIR），支援斷點續跑與零請求重算
 * - 嚴格單執行緒、禮貌限速（預設 >= 520ms），遇 403 / 429 / CAPTCHA 立即停手回報，絕不繞過
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadFxRates } from '../../lib/fx.mjs';
import { normalizeLotRecord, validateRecord } from '../../lib/schema.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const HOUSE = 'phillips';
const PAST_URL = 'https://www.phillips.com/auctions/past/filter/Departments%3DJewelry/sort/newest';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DELAY_MS = Math.max(500, Number(process.env.PHILLIPS_DELAY_MS || 520));
const CACHE_DIR = process.env.PHILLIPS_CACHE_DIR ? path.resolve(process.env.PHILLIPS_CACHE_DIR) : null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastNetworkRequestAt = 0;

/**
 * 透過 Windows 內建 curl.exe 抓取公開網頁／.data 端點（含快取與 CAPTCHA/封鎖保護）
 */
export async function fetchWithCache(url, cacheRelPath = null, { retries = 2 } = {}) {
  const cachePath = CACHE_DIR && cacheRelPath ? path.join(CACHE_DIR, cacheRelPath) : null;
  if (cachePath && fs.existsSync(cachePath) && fs.statSync(cachePath).size > 50) {
    return { text: fs.readFileSync(cachePath, 'utf8'), fromCache: true };
  }

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const wait = DELAY_MS - (Date.now() - lastNetworkRequestAt);
    if (wait > 0) await sleep(wait);
    lastNetworkRequestAt = Date.now();

    try {
      const { stdout } = await execFileAsync(
        'curl.exe',
        [
          '-sS',
          '-L',
          '--compressed',
          '--max-time',
          '60',
          '-A',
          UA,
          '-H',
          'Accept-Language: en-US,en;q=0.9',
          '-w',
          '\n__HTTP__%{http_code}',
          url,
        ],
        { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' }
      );

      const markerIdx = stdout.lastIndexOf('\n__HTTP__');
      const status = markerIdx >= 0 ? Number(stdout.slice(markerIdx + 9).trim()) : 0;
      const body = markerIdx >= 0 ? stdout.slice(0, markerIdx) : stdout;

      // 偵測 CAPTCHA 或反機器人阻擋頁
      const headSample = body.slice(0, 4000);
      if (
        /captcha|verify you are human|are you a human|cf-challenge|challenge-platform/i.test(headSample) &&
        (status !== 200 || body.length < 20000)
      ) {
        throw Object.assign(new Error(`CAPTCHA_DETECTED (HTTP ${status}): ${url}`), { fatal: true });
      }
      if (status === 403 || status === 429) {
        throw Object.assign(new Error(`BLOCKED HTTP ${status}: ${url}`), { fatal: true });
      }
      if (status === 200 && body.length > 50) {
        if (cachePath) {
          fs.mkdirSync(path.dirname(cachePath), { recursive: true });
          fs.writeFileSync(cachePath, body, 'utf8');
        }
        return { text: body, fromCache: false };
      }
      throw new Error(`HTTP ${status} (len=${body.length}): ${url}`);
    } catch (err) {
      if (err.fatal || attempt === retries) throw err;
      await sleep(2000 * (attempt + 1));
    }
  }
  throw new Error(`Unexpected fetch failure: ${url}`);
}

/**
 * 解碼 React Router single-fetch / turbo-stream 壓縮陣列
 */
export function decodeTurboArray(flat) {
  const cache = new Map();
  function resolve(idx) {
    if (typeof idx !== 'number') return idx;
    if (idx === -5) return undefined;
    if (idx === -7) return null;
    if (idx < 0) return null;
    if (cache.has(idx)) return cache.get(idx);
    const val = flat[idx];
    if (val === null || typeof val !== 'object') return val;
    if (Array.isArray(val)) {
      if (val.length === 2 && val[0] === 'D' && typeof val[1] === 'number') {
        return new Date(val[1]).toISOString();
      }
      if (val[0] === 'Set') {
        const out = [];
        cache.set(idx, out);
        for (let i = 1; i < val.length; i += 1) out.push(resolve(val[i]));
        return out;
      }
      if (val[0] === 'Map') {
        const obj = {};
        cache.set(idx, obj);
        for (let i = 1; i < val.length; i += 2) {
          obj[String(resolve(val[i]))] = resolve(val[i + 1]);
        }
        return obj;
      }
      const out = [];
      cache.set(idx, out);
      for (const item of val) {
        out.push(typeof item === 'number' ? resolve(item) : item);
      }
      return out;
    }
    const obj = {};
    cache.set(idx, obj);
    for (const [k, v] of Object.entries(val)) {
      const key = k.startsWith('_') ? String(flat[Number(k.slice(1))]) : k;
      obj[key] = typeof v === 'number' ? resolve(v) : v;
    }
    return obj;
  }
  return resolve(0);
}

/**
 * 解析 `.data` 端點回傳，取得非 root 路由之 data 物件
 */
export function parseRemixDataResponse(text) {
  const firstLine = text.trim().split('\n')[0];
  const decoded = decodeTurboArray(JSON.parse(firstLine));
  if (!decoded || typeof decoded !== 'object') return null;
  const routeKey = Object.keys(decoded).find((k) => k !== 'root');
  if (routeKey && decoded[routeKey]?.data) {
    return decoded[routeKey].data;
  }
  // 備援：遞迴搜尋含 auction 或 lot 的物件
  for (const val of Object.values(decoded)) {
    if (val && typeof val === 'object' && (val.auction || val.lot)) return val;
    if (val?.data && typeof val.data === 'object' && (val.data.auction || val.data.lot)) return val.data;
  }
  return null;
}

/**
 * 清理 HTML 標籤並完整解碼常見命名／數字 HTML 實體（保留 Gübelin、Paraíba 等重音字母）
 */
const NAMED_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  deg: '°',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  uuml: 'ü',
  Uuml: 'Ü',
  ouml: 'ö',
  Ouml: 'Ö',
  auml: 'ä',
  Auml: 'Ä',
  eacute: 'é',
  Eacute: 'É',
  egrave: 'è',
  ecirc: 'ê',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  iacute: 'í',
  Iacute: 'Í',
  icirc: 'î',
  oacute: 'ó',
  ocirc: 'ô',
  uacute: 'ú',
  ucirc: 'û',
  ccedil: 'ç',
  ntilde: 'ñ',
};

export function stripHtml(input) {
  if (!input) return '';
  return String(input)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z0-9]+);/g, (full, name) => (name in NAMED_ENTITIES ? NAMED_ENTITIES[name] : ' '))
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 正規化拍賣地點顯示名稱
 */
function normalizeLocation(loc) {
  if (!loc) return null;
  const upper = String(loc).trim().toUpperCase();
  if (upper.includes('NEW YORK')) return 'New York';
  if (upper.includes('HONG KONG')) return 'Hong Kong';
  if (upper.includes('GENEVA')) return 'Geneva';
  if (upper.includes('LONDON')) return 'London';
  if (upper.includes('PARIS')) return 'Paris';
  if (upper.includes('TOKYO')) return 'Tokyo';
  return String(loc)
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * 從 PastAuctions 頁面抽取指定年份的全部珠寶專場
 */
export async function fetchSalesForYear(year) {
  const { text: html } = await fetchWithCache(PAST_URL, 'past-auctions.html');
  const marker = 'ReactDOM.hydrate(React.createElement(PhillipsReact.PastAuctions, ';
  const startIdx = html.indexOf(marker);
  if (startIdx < 0) throw new Error('找不到 PastAuctions hydrate 資料');
  const from = startIdx + marker.length;
  const endIdx = html.indexOf('}), document.getElementById(', from);
  if (endIdx < 0) throw new Error('PastAuctions JSON 結尾定位失敗');
  const props = JSON.parse(html.slice(from, endIdx + 1));

  return (props.data || [])
    .filter((a) => {
      const hasJewelDept = (a.departments || []).some(
        (d) => d.departmentID === 4 || /jewel/i.test(d.departmentName || '') || /jewel/i.test(d.departmentDisplayName || '')
      );
      const titleHit = /jewel/i.test(a.auctionTitle || '');
      if (!hasJewelDept && !titleHit) return false;
      const startYr = String(a.startDateTimeOffset || '').slice(0, 4);
      const endYr = String(a.endDateTimeOffset || '').slice(0, 4);
      return startYr === String(year) || endYr === String(year);
    })
    .map((a) => {
      const startDate = String(a.startDateTimeOffset || '').slice(0, 10);
      const endDate = String(a.endDateTimeOffset || '').slice(0, 10);
      // 線上拍賣以結標日為實際成交日（若同屬目標年份）；現場拍賣以開拍日為準
      let saleDate = startDate;
      if (endDate && endDate.startsWith(`${year}-`) && endDate >= startDate) {
        saleDate = endDate;
      } else if (!startDate.startsWith(`${year}-`) && endDate.startsWith(`${year}-`)) {
        saleDate = endDate;
      }
      return {
        code: a.saleNumber,
        title: a.auctionTitle,
        location: normalizeLocation(a.locationName),
        startDate,
        endDate,
        saleDate,
        isMixed: Boolean(a.isMixedAuction),
        url: a.detailLink || `https://www.phillips.com/auction/${a.saleNumber}`,
      };
    })
    .sort((a, b) => a.saleDate.localeCompare(b.saleDate) || a.code.localeCompare(b.code));
}

/**
 * 7 大彩寶候選預篩（僅在專場列表階段排除明顯非目標拍品以節省請求數；最終門檻全交由 normalizeLotRecord 判定）
 */
const WATCH_OR_NON_JEWEL_RE = /\b(?:wristwatch|pocket\s+watch|table\s+clock|chronograph)\b/i;

// 明確含 7 大目標寶石或彩鑽關鍵字
const DIRECT_TARGET_RE =
  /\b(?:rub(?:y|ies)|sapphires?|padparadscha|emeralds?(?!\s*[-\s]?\s*(?:cut|shaped|shape)\b)|spinels?|alexandrites?|chrysoberyl|para[ií]ba|cuprian|copper[-\s]bearing|colou?red\s+diamonds?|multi[-\s]?colou?red\s+diamonds?|fancy\s+(?:light|intense|vivid|deep|dark|colou?r(?:ed)?)|(?:pink|blue|yellow|green|orange|orangy|purple|purplish|violet|red|reddish|brown|brownish|gr[ae]y|gr[ae]yish|olive|chameleon|canary|cognac|champagne)\s+(?:and\s+)?diamonds?|diamonds?\s+and\s+colou?red\s+diamonds?)\b/i;

// 較寬鬆候選（如 Tourmaline 可能是 Paraíba、Gem-set / Multi-gem 可能含紅藍寶或祖母綠主石、含 "Very Light Blue" / "Pinkish" 等彩鑽描述）
const BROAD_GEM_RE =
  /\b(?:tourmalines?|gem[-\s]?set|multi[-\s]?gem|gemstones?|precious\s+stones?|colou?red\s+stones?|fancy|pink|blue|yellow|green|orange|purple|violet|red|chameleon)\b/i;

const CLEAR_NON_TARGET_PRIMARY_RE =
  /\b(?:jadeite|nephrite|cultured\s+pearl|natural\s+pearl|conch\s+pearl|melo\s+pearl|mother[-\s]of[-\s]pearl|coral|opal|turquoise|amethyst|aquamarine|citrine|topaz|garnet|tsavorite|demantoid|spessartite|onyx|lapis|malachite|moonstone|peridot|tanzanite|morganite|kunzite|zircon|agate|carnelian|chalcedony|heliodor|quartz|amber|wood|titanium|alumin(?:i)?um|ceramic|enamel\s+and\s+gold|hardstone)\b/i;

const JEWELRY_ITEM_RE =
  /\b(?:ring|rings|earring|earrings|ear\s+clips?|ear\s+pendants?|ear\s+studs?|necklace|pendant|bracelet|bangle|cuff|brooch|clip|pin|tiara|diadem|parure|suite|cufflinks?|unmounted|loose|stone|jewel|jewels|jewellery|jewelry|diamond|ruby|sapphire|emerald|spinel|alexandrite|para[ií]ba|tourmaline)\b/i;

export function isCandidateLot(lot, isMixedSale = false) {
  if (lot.lotType === 'WatchAuctionLot') return false;
  const title = stripHtml(lot.description || '');
  if (!title) return false;
  if (WATCH_OR_NON_JEWEL_RE.test(title)) return false;

  // 混合拍賣（如 INTERSECT、KYŌBAI）需確保為珠寶拍品而非當代畫作（如標題含 Blue/Red 的油畫）
  if (isMixedSale && !/Jewel/i.test(lot.lotType || '') && !JEWELRY_ITEM_RE.test(title)) {
    return false;
  }

  // 直接命中 7 大彩寶／彩鑽關鍵詞 -> 一律抓詳情頁
  if (DIRECT_TARGET_RE.test(title)) return true;

  // 寬鬆候選（例如 Tourmaline、Gem-Set Brooch、含彩寶別稱等），但排除明顯屬於非目標主石（如 Blue Topaz、Green Jadeite、Pink Opal）
  if (BROAD_GEM_RE.test(title) && !CLEAR_NON_TARGET_PRIMARY_RE.test(title)) {
    return true;
  }

  return false;
}

/**
 * 清理 Phillips 的 conditionReport：
 * 1. 抽出證書相關行（如 "-Please refer to GRS report no. GRS2022-018333, dated ..."），合併到 description 確保可追溯性與解析率。
 * 2. 過濾或標記副鑽／配鑽列點（例如 "-Approx. 177 brilliant-cut diamond stated to weigh approx. 1.77 cts in total, H-I color..."），
 *    防止 lib/gem-parser.mjs 的 `cts in total` 或 `H-I color` 誤覆蓋主石克拉重與彩鑽色級！
 */
const CERT_LINE_RE =
  /\b(?:G\.?I\.?A\.?|S\.?S\.?E\.?F\.?|G[üu]belin|Guebelin|A\.?G\.?L\.?|G\.?R\.?S\.?|A\.?I\.?G\.?S\.?|Lotus\s+Gemology|Lotus\s+(?:Gold|Silver)?\s*report|C\.?G\.?L\.?|Central\s+Gem\s+Laboratory|gemm?ological\s+report|appendix|folio|jewelfolio|special\s+letter|prestige\s+report|platinum\s+award|information\s+sheet)\b/i;

const ACCENT_DIAMOND_BULLET_RE =
  /^[-•*]?\s*(?:approx(?:imately)?\.?\s*)?(?:(?:\d+|numerous|several|remaining|accent|surrounding|flanking|shoulder|side|small(?:er)?|pav[eé])\s+)?(?:[^.\n]{0,45}?)?\b(?:brilliant|single|baguette|tapered|marquise|pear|trapeze|trapezoid|princess|rose|old|step|round|square|shield|bullet|half[-\s]?moon|trillion|triangular|calibr[eé]|pav[eé]|mixed)[-\s]?(?:cut|shaped)?\s+diamonds?\b/i;

const COLORED_DIAMOND_TITLE_RE =
  /\b(?:colou?red\s+diamonds?|fancy|(?:pink|blue|yellow|green|orange|orangy|purple|purplish|violet|red|reddish|brown|brownish|gr[ae]y|gr[ae]yish|chameleon)\s+diamonds?)\b/i;

const WHITE_MELEE_COLOR_RE =
  /\b(?:[D-M]\s*[-–/]\s*[E-N]\s*colou?r|colou?rless|near[-\s]?colou?rless|[D-M]\s+to\s+[E-N]\s+colou?r)\b/i;

const NOISE_COND_LINE_RE =
  /^[-•*]?\s*(?:gross\s+weight|ring\s+size|length\s+approx|dimensions|overall\s+condition|graded\s+as\s+mounting|this\s+lot\s+is\s+offered|mounted\s+in|stamped|hallmark|maker'?s\s+mark|clasp|please\s+note\s+that\s+(?:conditions|the\s+estimates|all\s+.*\s+reports?\s+(?:is|are)|both\s+.*\s+reports?\s+(?:is|are)|the\s+.*\s+reports?\s+(?:is|are)|.*reports?\s+(?:is|are)\s+(?:more\s+than\s+)?\d+\s+(?:years|yrs)\s+old)|normal\s+signs\s+of\s+wear|minor\s+scratches|scratches\s+to\s+metal|priority\s+bidding\s+is\s+here)/i;

const REPORT_AGE_WARNING_LINE_RE =
  /^\(?please\s+note\s+that\s+(?:the\s+|both\s+|all\s+)?(?:[\w\s,]+?)?reports?(?:\s+copy)?\s+(?:is|are)\s+(?:more\s+than\s+)?\d+\s+(?:years|yrs)\s+old\b/i;

const PRIORITY_BIDDING_LINE_RE = /^priority\s+bidding\s+is\s+here!/i;

/**
 * 清理 Phillips medium / report 內文：
 * 1. 移除站方行銷橫幅「Priority Bidding is here! Secure a lower Buyer's Premium. Learn more >」與報告超過 5/10/20 年提示句（避免空泛的 "GIA report" 往後誤抓珠寶商序號）。
 * 2. 將 2022 香港場點列式語句中「- One/Two/Each ... <gem>, X.XX carats」正規化為「weighing X.XX carats」，並移除獨立行配鑽重量列點（如 "- Enhanced by brilliant-cut diamonds, 1.51 carats total"、"- Brilliant-cut diamond surround, 1.90 carats total"），確保主石克拉與結構不被配鑽行劫持。
 */
function cleanMediumText(rawText, isColoredDiamondTitle) {
  if (!rawText) return '';
  const cleanedLines = [];
  for (const rawLine of rawText.split('\n')) {
    const line = rawLine.trim();
    if (!line) {
      cleanedLines.push('');
      continue;
    }
    if (PRIORITY_BIDDING_LINE_RE.test(line)) continue;
    if (REPORT_AGE_WARNING_LINE_RE.test(line)) continue;

    // 偵測 2022 香港場點列配鑽行（以 "-" 開頭且屬於 surround / shoulders / Enhanced by / Surrounded by / Decorated by / Within a ... diamond ...）
    if (/^[-•*]\s*/.test(line)) {
      const strippedBullet = line.replace(/^[-•*]\s*/, '').trim();
      const isAccentBullet =
        /^(?:enhanced\s+by|decorated\s+by|surrounded\s+by|suspended\s+(?:by|from)\s+[^.\n]*diamonds|within\s+a\s+[^.\n]*diamond\s+surround|accented\s+by|flanked\s+by|set\s+with\s+surrounding)\b/i.test(
          strippedBullet
        ) ||
        /^(?:[a-z,\s-]+\s+)?diamonds?\s+(?:surround|shoulders?|shoulderl|on\s+the\s+sides|surmount|halo|border|accent|frame|detail|gallery)\b/i.test(
          strippedBullet
        ) ||
        /^(?:marquise|pear|brilliant|baguette|tapered|trapezoid|half[-\s]?moon|heart|oval|cushion|square|rose|single|circular|variously)[-\s]?(?:cut|shaped)?\s+(?:and\s+[a-z-]+\s+)?diamonds?\s+(?:surround|shoulders?|on\s+the\s+sides|surmount|and\s+brilliant-cut\s+diamonds)\b/i.test(
          strippedBullet
        );

      if (isAccentBullet) {
        const hasFancy = /\bfancy\b/i.test(strippedBullet);
        // 若是副鑽行（非彩鑽主石行），保留無重量的純描述（移掉 ", X.XX carats total"），避免 "X.XX carats total" 蓋掉主石重
        if (!hasFancy) {
          const withoutWeight = strippedBullet
            .replace(/,\s*(?:approximately\s+|approx\.?\s*)?\d+(?:\.\d+)?\s*(?:carats?|cts?\.?)(?:\s+(?:in\s+)?total)?(?:\s+and\s+\d+(?:\.\d+)?\s*(?:carats?|cts?\.?)\s+total(?:\s+respectively)?)?/gi, '')
            .trim();
          cleanedLines.push(`- ${withoutWeight}`);
          continue;
        }
      }

      // 將點列式主石行 "- One oval-shaped sapphire, 8.14 carats" 或 "- Two oval-shaped rubies, 1.16 and 1.20 carats respectively"
      // 或 "- Each set with a cushion-shaped emerald, 9.36 carats and 10.29 carats respectively"
      // 加上 "weighing" 讓共用 parser 精準識別為主石重（不影響原始語意）
      const normalizedGemBullet = strippedBullet.replace(
        /^((?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|each\s+set\s+with\s+an?|set\s+with\s+an?)[^,\n]{2,95}),\s*((?:approximately\s+|approx\.?\s*)?\d+(?:\.\d+)?(?:\s*(?:carats?|cts?\.?))?(?:\s+and\s+\d+(?:\.\d+)?)?\s*(?:carats?|cts?\.?)(?:\s+respectively|\s+total)?)$/i,
        '$1 weighing $2'
      );
      cleanedLines.push(`- ${normalizedGemBullet}`);
      continue;
    }

    // 非彩鑽拍品的獨立配鑽行（2022 紐約場如 "Old mine-cut diamonds, total approximately 4.30 cts." / "Baguette-cut diamonds, total approximately 0.50 ct."）
    if (
      !isColoredDiamondTitle &&
      /^(?:old\s+mine|old\s+european|round|circular|brilliant|baguette|tapered\s+baguette|marquise|pear|single|rose|square|step|trapeze|trapezoid|shield|french|calibr[eé]|variously)[-\s]?(?:cut|shaped)?\s+diamonds?,\s*total\s+/i.test(
        line
      )
    ) {
      cleanedLines.push(line.replace(/,\s*total\s+[^.\n]*\.?$/i, '.'));
      continue;
    }

    // 若是彩鑽拍品，剝離純白鑽副石獨立行（如 "Baguette-cut diamonds, total approximately 0.50 ct."，不含 fancy / 顏色詞）
    if (
      isColoredDiamondTitle &&
      !/\b(?:fancy|pink|blue|yellow|green|orange|purple|violet|red|brown|colou?red)\b/i.test(line) &&
      /^(?:baguette|tapered\s+baguette|single|rose|trapeze|trapezoid|shield|half[-\s]?moon|calibr[eé])[-\s]?(?:cut|shaped)?\s+diamonds?,\s*total\s+/i.test(
        line
      )
    ) {
      cleanedLines.push(line.replace(/,\s*total\s+[^.\n]*\.?$/i, '.'));
      continue;
    }

    // 彩鑽主石在句子裡夾帶「between two <shape> diamonds each weighing X carat」側石白鑽時，將側石句中的重量改寫避免蓋過主鑽
    if (isColoredDiamondTitle && /\bfancy\b/i.test(line)) {
      const cleanedFancyLine = line.replace(
        /,\s*between\s+two\s+(?!(?:[^,.;\n]*\bfancy\b))[^,.;\n]{2,45}\bdiamonds?\s+each\s+weighing\s+\d+(?:\.\d+)?\s*(?:carats?|cts?\.?)/gi,
        ', between two accent diamonds'
      );
      if (cleanedFancyLine !== line) {
        cleanedLines.push(cleanedFancyLine);
        continue;
      }
    }

    cleanedLines.push(line);
  }
  return cleanedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function buildCleanDescriptions(detail, title) {
  const isColoredDiamondTitle = COLORED_DIAMOND_TITLE_RE.test(title || '');
  const medium = cleanMediumText(stripHtml(detail.medium || ''), isColoredDiamondTitle);
  const report = cleanMediumText(stripHtml(detail.report || ''), isColoredDiamondTitle);
  const preface = stripHtml(detail.preface || '');
  const catalogueNote = stripHtml(detail.catalogueNote || '');
  const conditionRaw = stripHtml(detail.conditionReport || '');
  const provenance = stripHtml(detail.provenance || '');

  const certLinesFromCond = [];
  const usefulCondLines = [];

  if (conditionRaw) {
    for (const rawLine of conditionRaw.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      if (NOISE_COND_LINE_RE.test(line)) continue;
      if (REPORT_AGE_WARNING_LINE_RE.test(line)) continue;
      if (PRIORITY_BIDDING_LINE_RE.test(line)) continue;

      // 證書列點一律保留（若尚未完整出現在 medium 中，也併入 description 供前端檢視與精準萃取日期／編號／產地／處理）
      if (CERT_LINE_RE.test(line)) {
        const cleanCertLine = line.replace(/^[-•*]\s*/, '').trim();
        // 過濾純白鑽副石 GIA Dossier 列點：
        // (a) 非彩鑽且主石已另有彩寶證書時，避免副石 0.70ct 白鑽 GIA 污染主石克拉重
        // (b) 彩鑽主石已附 GIA Fancy 證書時，避免側石白鑽 GIA dossier（如 "0.30 carat ... F Colour, VVS2"）污染彩鑽重量與淨度
        const isSideWhiteDiamondDossier =
          /\b(?:GIA\s+dossiers?|GIA\s+reports?)\b/i.test(cleanCertLine) &&
          /\b(?:E|F|G|H|I|J|D)\s+(?:and\s+[D-J]\s+|to\s+[E-J]\s+)?colou?r\b/i.test(cleanCertLine) &&
          !/\bfancy\b/i.test(cleanCertLine);
        if (
          isSideWhiteDiamondDossier &&
          ((!isColoredDiamondTitle &&
            /\b(?:ruby|rubies|sapphire|emerald|spinel|para[ií]ba|alexandrite)\b/i.test(title || '') &&
            /\b(?:SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus|origin|heating|thermal|oil|clarity\s+enhancement|clarity\s+modification)\b/i.test(
              `${medium}\n${conditionRaw}`
            )) ||
            (isColoredDiamondTitle && /\bfancy\b/i.test(`${medium}\n${conditionRaw}`)))
        ) {
          continue;
        }
        certLinesFromCond.push(cleanCertLine);
        continue;
      }

      // 偵測副鑽／配鑽列點（如 "-Approx. 177 brilliant-cut diamond stated to weigh approx. 1.77 cts in total, H-I color..."）
      const looksLikeDiamondBullet =
        ACCENT_DIAMOND_BULLET_RE.test(line) ||
        /^[-•*]?\s*(?:approx(?:imately)?\.?\s*)?\d+\s+diamonds?\b/i.test(line) ||
        /^[-•*]?\s*(?:small|accent|surrounding|remaining|pav[eé]|melee)\s+diamonds?\b/i.test(line);

      if (looksLikeDiamondBullet) {
        if (!isColoredDiamondTitle) {
          continue;
        }
        const hasFancyOrColorCue =
          /\b(?:fancy|pink|blue|yellow|green|orange|orangy|purple|purplish|violet|red|reddish|brown|brownish|chameleon|colou?red)\b/i.test(
            line
          );
        if (!hasFancyOrColorCue && (WHITE_MELEE_COLOR_RE.test(line) || /\bin\s+total\b|\btotal\b|\bapprox\.?\s*\d{2,}\b/i.test(line))) {
          continue;
        }
      }

      if (isColoredDiamondTitle && WHITE_MELEE_COLOR_RE.test(line) && !/\bfancy\b/i.test(line)) {
        continue;
      }

      usefulCondLines.push(line.replace(/^[-•*]\s*/, '').trim());
    }
  }

  // 組合主敘述 description（含 medium + 不重複的 report + 補齊自 conditionReport 的證書資訊）
  const descParts = [];
  if (medium) descParts.push(medium);
  if (report && !medium.toLowerCase().includes(report.toLowerCase().slice(0, Math.min(40, report.length)))) {
    descParts.push(report);
  }
  if (certLinesFromCond.length > 0) {
    const existingLower = descParts.join('\n').toLowerCase();
    const newCertLines = certLinesFromCond.filter((l) => !existingLower.includes(l.toLowerCase()));
    if (newCertLines.length > 0) {
      descParts.push(`Condition Report Notes:\n${newCertLines.join('\n')}`);
    }
  }
  if (preface) descParts.push(preface);

  const noteParts = [];
  if (usefulCondLines.length > 0) noteParts.push(usefulCondLines.join('\n'));
  if (catalogueNote) noteParts.push(catalogueNote);

  return {
    description: descParts.join('\n\n').trim(),
    catalogue_note: noteParts.join('\n\n').trim(),
    provenance,
  };
}

/**
 * 執行指定年份的 Phillips 珠寶專場爬取、規格化、驗證與寫檔
 */
export async function runPhillipsYear(year) {
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();

  const meta = {
    house: HOUSE,
    year,
    started_at: startedAt,
    finished_at: null,
    status: 'running',
    sales_scanned: 0,
    sales: [],
    raw_lots_fetched: 0,
    sold_lots: 0,
    detail_pages_fetched: 0,
    detail_pages_from_cache: 0,
    accepted_count: 0,
    rejected_count: 0,
    rejection_reasons: {},
    gem_distribution: {},
    validate_invalid_count: 0,
    errors: [],
  };

  const bumpReject = (reason) => {
    meta.rejected_count += 1;
    meta.rejection_reasons[reason] = (meta.rejection_reasons[reason] || 0) + 1;
  };

  const sales = await fetchSalesForYear(year);
  console.log(`[phillips-${year}] 共找到 ${sales.length} 場珠寶專場：${sales.map((s) => s.code).join(', ')}`);

  const accepted = [];
  const seenIds = new Set();

  for (const sale of sales) {
    const saleSummary = {
      sale_id: sale.code,
      title: sale.title,
      location: sale.location,
      sale_date: sale.saleDate,
      currency: null,
      lots_total: 0,
      sold: 0,
      candidates: 0,
      accepted: 0,
    };

    try {
      const { text: auctionTxt } = await fetchWithCache(
        `https://www.phillips.com/auction/${sale.code}.data`,
        `auctions/${sale.code}.data`
      );
      const auctionData = parseRemixDataResponse(auctionTxt);
      const auction = auctionData?.auction;
      if (!auction || !Array.isArray(auction.lots)) {
        throw new Error(`無法從 ${sale.code}.data 解析 auction.lots`);
      }

      const lots = auction.lots;
      saleSummary.lots_total = lots.length;
      saleSummary.currency = auction.auctionCurrency?.currencyCode || null;
      const saleTitle = stripHtml(auction.auctionName || sale.title);
      const saleLocation = normalizeLocation(auction.auctionLocation || sale.location);
      saleSummary.title = saleTitle;
      saleSummary.location = saleLocation;

      meta.raw_lots_fetched += lots.length;

      for (const lot of lots) {
        const sp = Number(lot.soldPrice || 0);
        if (lot.lotStatus !== 'Sold' || !(sp > 0)) {
          bumpReject('unsold');
          continue;
        }
        saleSummary.sold += 1;
        meta.sold_lots += 1;

        if (!isCandidateLot(lot, sale.isMixed)) {
          bumpReject('prefilter_non_target_title');
          continue;
        }
        saleSummary.candidates += 1;

        let detail = null;
        try {
          const { text: detailTxt, fromCache } = await fetchWithCache(
            `https://www.phillips.com/detail/${lot.objectNumber}.data`,
            `details/${lot.objectNumber}.data`
          );
          meta.detail_pages_fetched += 1;
          if (fromCache) meta.detail_pages_from_cache += 1;
          const detailData = parseRemixDataResponse(detailTxt);
          detail = detailData?.lot || null;
        } catch (err) {
          if (err.fatal) throw err;
          meta.errors.push(`detail ${sale.code}/${lot.objectNumber}: ${err.message}`);
          bumpReject('detail_fetch_failed');
          continue;
        }

        if (!detail) {
          meta.errors.push(`detail ${sale.code}/${lot.objectNumber}: empty lot object`);
          bumpReject('detail_empty');
          continue;
        }

        const title = stripHtml(detail.description || lot.description || '');
        const makerName = stripHtml(detail.makerName || lot.makerName || '') || null;
        // 若 makerName 為 Gübelin（瑞士珠寶商號），以 "By Gübelin" 區隔 Gübelin Gem Lab 證書
        const subtitle = makerName && /^g[üu]belin$/i.test(makerName) ? 'By Gübelin' : makerName;

        const { description, catalogue_note, provenance } = buildCleanDescriptions(detail, title);

        // 二次防呆：白鑽主石配彩寶圍石、僅白鑽具 GIA/CGL D–Z 證書且彩寶完全無證書（如 Graff Rosette Pair of Diamond and Sapphire Ear Pendants / Diamond and Ruby Ring）
        const certSectionStart = description.search(/\b(?:accompanied\s+by|GIA|CGL|Central\s+Gem\s+Laboratory)\b/i);
        const certSection = certSectionStart >= 0 ? description.slice(certSectionStart) : description;
        const hasOnlyWhiteDiamondCert =
          !/\b(?:fancy|colou?red\s+diamond|(?:pink|blue|yellow|green|orange|purple|violet|red|brown)\s+diamond)\b/i.test(title) &&
          !/\b(?:SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus)\b/i.test(description) &&
          /\b(?:GIA|CGL|Central\s+Gem\s+Laboratory)\b/i.test(description) &&
          /\bstating\s+that\s+(?:the\s+|both\s+|each\s+)?(?:two\s+)?(?:oval\s+|pear[-\s]?shaped\s+|brilliant[-\s]?cut\s+|cushion[-\s]?shaped\s+)?diamonds?[^\n]{0,90}\b[D-Z]\s+colou?r\b/i.test(
            certSection
          ) &&
          !/\b(?:origin|heating|heat|thermal|clarity\s+(?:enhancement|modification)|oil|unheated|untreated|pigeon'?s\s+blood|royal\s+blue|cornflower|padparadscha|beryllium|gemm?ological\s+report)\b/i.test(
            certSection
          );
        if (hasOnlyWhiteDiamondCert) {
          bumpReject('white_diamond_excluded');
          continue;
        }

        const est = detail.estimate?.mainEstimate || lot.estimate?.mainEstimate || {};
        const currency = detail.auctionCurrency?.currencyCode || est.currencyCode || saleSummary.currency;
        const realizedPrice = Number(detail.soldPrice || lot.soldPrice || 0);

        const imageUrls = [
          detail.mainImagePath || lot.mainImagePath || lot.imagePath,
          ...(Array.isArray(detail.additionalImagePaths) ? detail.additionalImagePaths : []),
        ].filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));

        const lotUrl =
          typeof detail.detailLink === 'string' && /^https?:\/\//i.test(detail.detailLink)
            ? detail.detailLink
            : typeof lot.detailLink === 'string' && /^https?:\/\//i.test(lot.detailLink)
              ? lot.detailLink
              : `https://www.phillips.com/detail/${lot.objectNumber}`;

        const res = normalizeLotRecord(
          {
            auction_house: HOUSE,
            sale_id: sale.code,
            sale_title: saleTitle,
            sale_location: saleLocation,
            sale_date: sale.saleDate,
            lot_number: detail.lotNumberFull || lot.lotNumberFull || String(detail.lotNumber || lot.lotNumber || ''),
            lot_url: lotUrl,
            image_url: imageUrls[0] || null,
            image_urls: imageUrls,
            title,
            subtitle,
            description,
            catalogue_note,
            provenance,
            currency,
            estimate_low_orig: est.lowEstimate ?? null,
            estimate_high_orig: est.highEstimate ?? null,
            realized_price_orig: realizedPrice,
            is_sold: true,
          },
          fxRates,
          { requireUrl: true }
        );

        if (res.accepted) {
          const v = validateRecord(res.record, { requireUrl: true });
          if (!v.valid) {
            meta.validate_invalid_count += 1;
            meta.errors.push(`validate ${res.record.id}: ${v.errors.join('；')}`);
            bumpReject('validation_failed');
            continue;
          }
          if (seenIds.has(res.record.id)) {
            bumpReject('duplicate_id');
            continue;
          }
          seenIds.add(res.record.id);
          accepted.push(res.record);
          saleSummary.accepted += 1;
          meta.gem_distribution[res.record.gem_category] = (meta.gem_distribution[res.record.gem_category] || 0) + 1;
        } else {
          bumpReject(res.reason);
        }
      }
    } catch (err) {
      meta.errors.push(`sale ${sale.code}: ${err.message}`);
      if (err.fatal) {
        meta.status = 'blocked';
        meta.sales.push(saleSummary);
        meta.sales_scanned += 1;
        break;
      }
    }

    meta.sales.push(saleSummary);
    meta.sales_scanned += 1;
    console.log(
      `[phillips-${year}] ${sale.code} (${saleSummary.sale_date} ${saleSummary.location}) | lots=${saleSummary.lots_total} sold=${saleSummary.sold} cand=${saleSummary.candidates} accepted=${saleSummary.accepted}`
    );
  }

  meta.accepted_count = accepted.length;
  meta.finished_at = new Date().toISOString();
  if (meta.status === 'running') {
    meta.status = meta.errors.length > 0 ? 'completed_with_errors' : 'completed';
  }

  const outDir = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${year}.json`), `${JSON.stringify(accepted, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, `${year}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log(
    `[phillips-${year}] 完成：status=${meta.status} | ${meta.sales_scanned} 場 | 掃描 ${meta.raw_lots_fetched} 件 | 成交 ${meta.sold_lots} 件 | 詳情 ${meta.detail_pages_fetched}（快取 ${meta.detail_pages_from_cache}）| 收錄 ${accepted.length} 件 | 錯誤 ${meta.errors.length}`
  );
  console.log(`[phillips-${year}] 寶石分佈：`, JSON.stringify(meta.gem_distribution));

  if (meta.status === 'blocked') {
    process.exitCode = 2;
  }
  return { accepted, meta };
}
