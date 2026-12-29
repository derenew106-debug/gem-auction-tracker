/**
 * 佳士得（Christie's）2025 年彩色寶石國際拍賣紀錄爬蟲腳本
 * 嚴格遵守零衝突寫入規則，僅寫入以下檔案：
 * - scripts/workers/christies-2025.mjs（本檔）
 * - data/raw/christies/2025.json
 * - data/raw/christies/2025.meta.json
 *
 * 使用方式：
 *   node scripts/workers/christies-2025.mjs           # 執行 2025 全年度珠寶專場爬取、驗證與寫出
 *   node scripts/workers/christies-2025.mjs --audit   # 額外輸出詳細解析診斷報告（不影響輸出檔）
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
const TARGET_YEAR = 2025;
const CONCURRENCY = 3;
const DELAY_MS = 220;
const MAX_RETRIES = 3;

const BASE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.christies.com/en/results',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastRequestTime = 0;
async function politeFetch(url, { accept = 'application/json, text/plain, */*', timeoutMs = 25000 } = {}) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    const now = Date.now();
    const wait = Math.max(0, DELAY_MS - (now - lastRequestTime));
    if (wait > 0) await sleep(wait);
    lastRequestTime = Date.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { ...BASE_HEADERS, Accept: accept },
      });
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
          await sleep(1000 * attempt);
          continue;
        }
        throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
      }
      return res;
    } catch (err) {
      if (attempt < MAX_RETRIES) {
        await sleep(800 * attempt);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`Failed after ${MAX_RETRIES} retries: ${url}`);
}

async function fetchJson(url) {
  const res = await politeFetch(url);
  return res.json();
}

async function runPool(items, concurrency, workerFn) {
  if (!items.length) return [];
  const results = new Array(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= items.length) break;
      results[idx] = await workerFn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 解碼 HTML 實體並將 <br> / 區塊標籤轉為換行，輸出乾淨純文字
 */
function cleanHtmlText(input) {
  if (!input) return '';
  let text = String(input);
  text = text.replace(/<\s*br\s*\/?>/gi, '\n');
  text = text.replace(/<\/\s*(?:p|div|li|tr|h[1-6])\s*>/gi, '\n');
  text = text.replace(/<[^>]+>/g, ' ');

  const namedEntities = {
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&uuml;': 'ü',
    '&Uuml;': 'Ü',
    '&eacute;': 'é',
    '&Eacute;': 'É',
    '&egrave;': 'è',
    '&Egrave;': 'È',
    '&ecirc;': 'ê',
    '&aacute;': 'á',
    '&Aacute;': 'Á',
    '&iacute;': 'í',
    '&Iacute;': 'Í',
    '&oacute;': 'ó',
    '&Oacute;': 'Ó',
    '&uacute;': 'ú',
    '&ouml;': 'ö',
    '&Ouml;': 'Ö',
    '&auml;': 'ä',
    '&Auml;': 'Ä',
    '&ccedil;': 'ç',
    '&Ccedil;': 'Ç',
    '&ntilde;': 'ñ',
    '&ndash;': '-',
    '&mdash;': '-',
    '&lsquo;': "'",
    '&rsquo;': "'",
    '&ldquo;': '"',
    '&rdquo;': '"',
    '&hellip;': '...',
  };
  text = text.replace(/&[a-zA-Z]+;/g, (m) => namedEntities[m] ?? m);
  text = text.replace(/&#(\d+);/g, (_, dec) => {
    const code = Number(dec);
    return Number.isFinite(code) ? String.fromCodePoint(code) : _;
  });
  text = text.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : _;
  });

  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * 清理拍品連結，移除追蹤參數 ldp_breadcrumb=back
 */
function cleanLotUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const u = new URL(rawUrl.trim());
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
    return rawUrl.trim();
  }
}

/**
 * 解析 filter_ids 字串為陣列
 */
function parseFilterIds(ev) {
  if (Array.isArray(ev?.filter_ids)) return ev.filter_ids.map(String);
  return String(ev?.filter_ids || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 判斷場次是否屬於珠寶相關拍賣會（涵蓋珠寶專場與可能含珠寶之綜合奢華場次，排除純腕錶／純名牌包場）
 */
function isJewelryEvent(ev) {
  const textParts = [
    ev.title_txt,
    ev.subtitle_txt,
    ev.category_txt,
    ev.department,
    ev.department_txt,
    ev.landing_url,
    Array.isArray(ev.categories) ? ev.categories.map((c) => (typeof c === 'string' ? c : JSON.stringify(c))).join(' ') : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (/\b(?:jewels?|jewellery|jewelry|joaillerie|gems?|gemstones?|diamonds?)\b/i.test(textParts)) {
    return true;
  }

  // 若屬於 category_9（Luxury）且非明確純腕錶／純包袋／純行李箱專場，一併納入掃描以免遺漏私人綜合收藏場
  const filters = parseFilterIds(ev);
  if (filters.includes('category_9')) {
    const isNonJewelryLuxuryOnly = /\b(?:watches?|handbags?|patek\s+philippe|trunks?)\b/i.test(
      `${ev.title_txt || ''} ${ev.subtitle_txt || ''}`
    );
    if (!isNonJewelryLuxuryOnly) {
      return true;
    }
  }
  return false;
}

/**
 * 判斷場次所屬日期（YYYY-MM-DD）：優先 end_date，次之 start_date
 */
function extractEventDate(ev) {
  const candidates = [ev.end_date, ev.start_date, ev.sale_date];
  for (const raw of candidates) {
    if (!raw) continue;
    const str = String(raw).trim();
    const iso = str.match(/^(\d{4}-\d{2}-\d{2})/);
    if (iso) return iso[1];
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
      const y = parsed.getUTCFullYear();
      const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
      const d = String(parsed.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }
  return null;
}

/**
 * 解析幣別（優先從 price_realised_txt / estimate_txt 擷取 ISO 代碼，次之依地點推導）
 */
function extractCurrency(lot, fallbackLocation = '') {
  const texts = [lot.price_realised_txt, lot.estimate_txt, lot.currency, lot.currency_txt].filter(Boolean).join(' ');
  const mIso = texts.match(/\b(USD|HKD|CHF|GBP|EUR|JPY|CNY)\b/i);
  if (mIso) return mIso[1].toUpperCase();
  if (/HK\$/i.test(texts)) return 'HKD';
  if (/US\$/i.test(texts)) return 'USD';
  if (/SFr|CHF/i.test(texts)) return 'CHF';
  if (/£/.test(texts)) return 'GBP';
  if (/€/.test(texts)) return 'EUR';
  if (/\$/.test(texts)) return 'USD';

  const loc = String(fallbackLocation || '').toLowerCase();
  if (loc.includes('hong kong')) return 'HKD';
  if (loc.includes('geneva') || loc.includes('zurich')) return 'CHF';
  if (loc.includes('london')) return 'GBP';
  if (loc.includes('paris') || loc.includes('milan') || loc.includes('amsterdam')) return 'EUR';
  if (loc.includes('new york') || loc.includes('los angeles')) return 'USD';
  return null;
}

/**
 * 正規化拍賣地點名稱
 */
function normalizeLocation(loc) {
  if (!loc) return null;
  const s = String(loc).trim();
  if (/geneva/i.test(s)) return 'Geneva';
  if (/hong\s*kong/i.test(s)) return 'Hong Kong';
  if (/new\s*york/i.test(s)) return 'New York';
  if (/london/i.test(s)) return 'London';
  if (/paris/i.test(s)) return 'Paris';
  if (/dubai|united\s+arab\s+emirates/i.test(s)) return 'Dubai';
  return s;
}

/**
 * 抓取目標年份 1..12 月行事曆（含檢查前一年 12 月與隔年 1 月是否有歸屬目標年份的跨月場次）
 */
async function fetchTargetYearJewelrySales(year) {
  const queries = [];
  for (let m = 1; m <= 12; m += 1) queries.push({ year, month: m });
  queries.push({ year: year - 1, month: 12 });
  queries.push({ year: year + 1, month: 1 });

  const responses = await runPool(queries, CONCURRENCY, async ({ year: qy, month: qm }) => {
    const url = `https://www.christies.com/api/discoverywebsite/auctioncalendar/auctionresults?language=en&month=${qm}&year=${qy}`;
    const data = await fetchJson(url);
    return Array.isArray(data?.events) ? data.events : [];
  });

  const byId = new Map();
  for (const events of responses) {
    for (const ev of events) {
      const eventId = String(ev.event_id ?? '').trim();
      if (!eventId) continue;
      if (!isJewelryEvent(ev)) continue;

      const saleDate = extractEventDate(ev);
      if (!saleDate) continue;
      const saleYear = Number(saleDate.slice(0, 4));
      if (saleYear !== year) continue;

      if (!byId.has(eventId)) {
        byId.set(eventId, {
          event_id: eventId,
          sale_title: cleanHtmlText(ev.title_txt || ''),
          sale_subtitle: cleanHtmlText(ev.subtitle_txt || '') || null,
          sale_location: normalizeLocation(ev.location_txt),
          sale_date: saleDate,
          start_date: ev.start_date || null,
          end_date: ev.end_date || null,
          landing_url: ev.landing_url || null,
          is_online: parseFilterIds(ev).includes('event_115') || /onlineonly\.christies\.com/i.test(ev.landing_url || ''),
        });
      }
    }
  }

  return [...byId.values()].sort((a, b) => a.sale_date.localeCompare(b.sale_date) || a.event_id.localeCompare(b.event_id));
}

/**
 * 針對單一場次翻頁抓齊所有拍品（支援 Sale / OnlineSale / 無 saletype 自動切換，並依 object_id 去重）
 */
async function fetchAllLotsForSale(sale) {
  const preferredOrder = sale.is_online ? ['OnlineSale', 'Sale', null] : ['Sale', 'OnlineSale', null];

  for (const saletype of preferredOrder) {
    const buildUrl = (page) => {
      const base = `https://www.christies.com/api/discoverywebsite/auctionpages/lotsearch?language=en&saleid=${encodeURIComponent(
        sale.event_id
      )}`;
      const typePart = saletype ? `&saletype=${saletype}` : '';
      return `${base}${typePart}&page=${page}&sortby=LotNumber&action=paging`;
    };

    let first;
    try {
      first = await fetchJson(buildUrl(1));
    } catch {
      continue;
    }

    const firstLots = Array.isArray(first?.lots) ? first.lots : [];
    if (firstLots.length === 0) continue;

    const totalHits = Number(first?.total_hits_filtered || firstLots.length);
    const pageSize = firstLots.length;
    const expectedPages = Math.max(1, Math.ceil(totalHits / pageSize));

    const seenObjIds = new Set();
    const allLots = [];
    const pushUnique = (batch) => {
      let added = 0;
      for (const lot of batch) {
        const key = String(lot.object_id || lot.analytics_id || lot.lot_id_txt || Math.random());
        if (!seenObjIds.has(key)) {
          seenObjIds.add(key);
          allLots.push(lot);
          added += 1;
        }
      }
      return added;
    };

    pushUnique(firstLots);

    if (expectedPages > 1) {
      const pages = [];
      for (let p = 2; p <= expectedPages; p += 1) pages.push(p);

      const pageBatches = await runPool(pages, CONCURRENCY, async (page) => {
        const res = await fetchJson(buildUrl(page));
        return Array.isArray(res?.lots) ? res.lots : [];
      });

      for (const batch of pageBatches) {
        pushUnique(batch);
      }

      // 防禦性補抓：若實際收集筆數仍小於 total_hits_filtered，往後翻頁直到空頁或無新增
      let extraPage = expectedPages + 1;
      while (allLots.length < totalHits && extraPage <= expectedPages + 5) {
        const res = await fetchJson(buildUrl(extraPage));
        const batch = Array.isArray(res?.lots) ? res.lots : [];
        if (batch.length === 0) break;
        const added = pushUnique(batch);
        if (added === 0) break;
        extraPage += 1;
      }
    }

    return {
      saletype: saletype || 'none',
      total_hits_filtered: totalHits,
      lots: allLots,
    };
  }

  return { saletype: null, total_hits_filtered: 0, lots: [] };
}

async function main() {
  const isAudit = process.argv.includes('--audit');
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();

  console.log(`[christies-${TARGET_YEAR}] 開始抓取 ${TARGET_YEAR} 年佳士得珠寶專場...`);
  console.log(
    `[christies-${TARGET_YEAR}] 匯率來源：${fxRates.source}（更新於 ${fxRates.updated_at}）`
  );

  const sales = await fetchTargetYearJewelrySales(TARGET_YEAR);
  console.log(`[christies-${TARGET_YEAR}] 共篩選出 ${sales.length} 場 ${TARGET_YEAR} 年珠寶／奢華專場`);

  const acceptedRecords = [];
  const rejectedReasons = {};
  const errors = [];
  const saleList = [];
  const seenRecordIds = new Set();

  let lotsScanned = 0;
  let rejectedCount = 0;

  const bumpReject = (reason) => {
    rejectedCount += 1;
    rejectedReasons[reason] = (rejectedReasons[reason] || 0) + 1;
  };

  for (const sale of sales) {
    let fetched;
    try {
      fetched = await fetchAllLotsForSale(sale);
    } catch (err) {
      const msg = `Sale ${sale.event_id} (${sale.sale_title}) 抓取失敗：${err.message}`;
      console.error(`[christies-${TARGET_YEAR}] ERROR: ${msg}`);
      errors.push(msg);
      continue;
    }

    const lots = fetched.lots;
    lotsScanned += lots.length;
    let saleAccepted = 0;
    let saleSoldCount = 0;

    for (const lot of lots) {
      if (lot.lot_withdrawn) {
        bumpReject('withdrawn');
        continue;
      }
      const realizedNum = Number(lot.price_realised);
      if (!Number.isFinite(realizedNum) || realizedNum <= 0) {
        bumpReject('unsold');
        continue;
      }
      saleSoldCount += 1;

      const title = cleanHtmlText(lot.title_primary_txt || '');
      const subtitle = cleanHtmlText(lot.title_secondary_txt || '') || null;
      const description = cleanHtmlText(lot.description_txt || '');
      const currency = extractCurrency(lot, sale.sale_location);
      const lotUrl = cleanLotUrl(lot.url);
      const imageUrl = lot.image?.image_src || lot.image?.image_desktop_src || null;

      // 建立標準輸入物件
      const rawInput = {
        auction_house: HOUSE,
        sale_id: sale.event_id,
        sale_title: sale.sale_title,
        sale_location: sale.sale_location,
        sale_date: sale.sale_date,
        lot_number: lot.lot_id_txt ? String(lot.lot_id_txt).trim() : null,
        lot_url: lotUrl,
        image_url: imageUrl,
        image_urls: imageUrl ? [imageUrl] : [],
        title,
        subtitle,
        description,
        currency,
        estimate_low_orig: lot.estimate_low || null,
        estimate_high_orig: lot.estimate_high || null,
        hammer_price_orig: null,
        realized_price_orig: realizedNum,
        is_sold: true,
      };

      const res = normalizeLotRecord(rawInput, fxRates, { requireUrl: true });
      if (res.accepted) {
        let rec = res.record;
        // 避免同場次萬一有重複 lot_number 造成 ID 碰撞
        if (seenRecordIds.has(rec.id)) {
          rec = { ...rec, id: `${rec.id}_${lot.object_id}` };
        }
        seenRecordIds.add(rec.id);
        acceptedRecords.push(rec);
        saleAccepted += 1;
      } else {
        bumpReject(res.reason);
      }
    }

    saleList.push({
      sale_id: sale.event_id,
      sale_title: sale.sale_title,
      sale_location: sale.sale_location,
      sale_date: sale.sale_date,
      is_online: sale.is_online,
      saletype_used: fetched.saletype,
      total_hits_filtered: fetched.total_hits_filtered,
      lots_scanned: lots.length,
      lots_sold: saleSoldCount,
      accepted_count: saleAccepted,
    });

    console.log(
      `  [${sale.sale_date}] (${sale.sale_location || '-'}) ${sale.sale_title} [${sale.event_id}] -> 掃描 ${lots.length} 件 / 成交 ${saleSoldCount} 件 / 收錄 ${saleAccepted} 件`
    );
  }

  // 逐筆嚴格執行 validateRecord(rec, { requireUrl: true })
  const validationErrors = [];
  for (const rec of acceptedRecords) {
    const v = validateRecord(rec, { requireUrl: true });
    if (!v.valid) {
      validationErrors.push({ id: rec.id, errors: v.errors });
    }
  }
  if (validationErrors.length > 0) {
    throw new Error(`validateRecord 檢出 ${validationErrors.length} 筆錯誤：${JSON.stringify(validationErrors.slice(0, 5))}`);
  }

  // 統計 7 大寶石分佈
  const gemCategoryCounts = {};
  for (const rec of acceptedRecords) {
    gemCategoryCounts[rec.gem_category] = (gemCategoryCounts[rec.gem_category] || 0) + 1;
  }

  const finishedAt = new Date().toISOString();
  const meta = {
    house: HOUSE,
    year: TARGET_YEAR,
    started_at: startedAt,
    finished_at: finishedAt,
    completed_at: finishedAt,
    status: 'completed',
    sales_scanned: saleList.length,
    lots_scanned: lotsScanned,
    raw_lots_fetched: lotsScanned,
    accepted_count: acceptedRecords.length,
    rejected_count: rejectedCount,
    rejected_reasons: rejectedReasons,
    rejection_reasons: rejectedReasons,
    gem_category_counts: gemCategoryCounts,
    validation_error_count: 0,
    sale_list: saleList,
    errors,
  };

  // 寫入專屬輸出檔案
  const outDir = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE);
  fs.mkdirSync(outDir, { recursive: true });
  const dataPath = path.join(outDir, `${TARGET_YEAR}.json`);
  const metaPath = path.join(outDir, `${TARGET_YEAR}.meta.json`);

  fs.writeFileSync(dataPath, `${JSON.stringify(acceptedRecords, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log(`\n[christies-${TARGET_YEAR}] 完成！`);
  console.log(`  場次數：${saleList.length} 場`);
  console.log(`  掃描總拍品：${lotsScanned} 件`);
  console.log(`  收錄國際證書彩寶：${acceptedRecords.length} 件（validateRecord 錯誤 0 筆）`);
  console.log(`  寶石分佈：${JSON.stringify(gemCategoryCounts)}`);
  console.log(`  拒收原因：${JSON.stringify(rejectedReasons)}`);
  console.log(`  輸出檔：${dataPath}`);

  if (isAudit) {
    console.log('\n=== 詳細解析品質診斷 ===');
    const missingCarat = acceptedRecords.filter((r) => r.carat_weight === null);
    const missingOrigin = acceptedRecords.filter((r) => !r.origin && r.gem_category !== 'colored_diamond');
    const missingTreat = acceptedRecords.filter((r) => !r.treatment);
    const missingReportYear = acceptedRecords.filter((r) => r.certificates.every((c) => !c.report_year));
    const suspiciousColor = acceptedRecords.filter(
      (r) =>
        (r.gem_category === 'emerald' && /blue|red/i.test(r.color || '')) ||
        (r.gem_category === 'ruby' && /blue|green/i.test(r.color || '')) ||
        (r.gem_category === 'sapphire' && /green|red/i.test(r.color || ''))
    );
    const suspiciousBrand = acceptedRecords.filter((r) => r.brand_signed === 'Boucheron');
    const missingImg = acceptedRecords.filter((r) => !r.image_url);

    console.log(`  缺克拉重：${missingCarat.length} / ${acceptedRecords.length} (其中 multi=${missingCarat.filter((r) => r.setting_structure === 'multi').length}, single/pair=${missingCarat.filter((r) => r.setting_structure !== 'multi').length})`);
    console.log(`  非彩鑽缺產地：${missingOrigin.length}`);
    console.log(`  缺處理狀態：${missingTreat.length}`);
    console.log(`  全部證書缺 report_year：${missingReportYear.length} / ${acceptedRecords.length}`);
    console.log(`  疑似顏色誤判（如祖母綠/紅寶變 Blue）：${suspiciousColor.length}`);
    console.log(`  Boucheron 簽名筆數：${suspiciousBrand.length}`);
    console.log(`  缺主圖：${missingImg.length}`);

    console.log('\n  [疑似顏色誤判範例（前 5 筆）]:');
    for (const r of suspiciousColor.slice(0, 5)) {
      console.log(`    - ${r.id} (${r.gem_category}) color=${r.color} | title=${r.title} | desc=${r.description.replace(/\n/g, ' | ').slice(0, 220)}`);
    }

    console.log('\n  [single/pair 缺克拉重範例（前 5 筆）]:');
    for (const r of missingCarat.filter((x) => x.setting_structure !== 'multi').slice(0, 5)) {
      console.log(`    - ${r.id} (${r.gem_category}, ${r.setting_structure}) | title=${r.title} | desc=${r.description.replace(/\n/g, ' | ').slice(0, 220)}`);
    }

    console.log('\n  [30902 前 5 筆 Boucheron 檢核]:');
    for (const r of suspiciousBrand.filter((x) => x.sale_id === '30902').slice(0, 5)) {
      console.log(`    - ${r.id} | title=${r.title} | subtitle=${r.subtitle} | desc=${r.description.replace(/\n/g, ' | ').slice(0, 220)}`);
    }

    console.log('\n  [前 5 筆正式收錄抽查]:');
    for (const r of acceptedRecords.slice(0, 5)) {
      console.log(
        JSON.stringify(
          {
            id: r.id,
            sale_title: r.sale_title,
            sale_date: r.sale_date,
            lot_number: r.lot_number,
            title: r.title,
            gem_category: r.gem_category,
            setting_structure: r.setting_structure,
            carat_weight: r.carat_weight,
            single_stone_carat: r.single_stone_carat,
            color: r.color,
            trade_color: r.trade_color,
            origin: r.origin,
            treatment: r.treatment,
            certificates: r.certificates,
            brand_signed: r.brand_signed,
            currency: r.currency,
            realized_price_orig: r.realized_price_orig,
            hammer_price_orig: r.hammer_price_orig,
            realized_price_twd: r.realized_price_twd,
            price_per_carat_realized_twd: r.price_per_carat_realized_twd,
            image_url: r.image_url,
            lot_url: r.lot_url,
          },
          null,
          2
        )
      );
    }
  }
}

await main();
