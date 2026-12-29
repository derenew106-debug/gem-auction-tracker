/**
 * 彩色寶石國際拍賣紀錄統一規格化與驗證模組（lib/schema.mjs）
 * 供 5 大網站 × 5 年（共 25 位爬蟲代理人）與合併管線共同呼叫：
 * - normalizeLotRecord(raw, fxRates, options)：餵入原始爬蟲欄位，輸出 100% 一致的標準拍品物件，或 { accepted: false, reason }
 * - validateRecord(record, options)：嚴格驗證物件是否符合 SCHEMA.md 所有欄位與硬性門檻
 */

import crypto from 'node:crypto';
import {
  HOUSE_DISPLAY_NAMES,
  SUPPORTED_HOUSES,
  normalizeCurrency,
  normalizeDateIso,
  normalizeHouseKey,
  resolvePrices,
} from './commission.mjs';
import { convertToTwd, getRateToTwd, loadFxRates } from './fx.mjs';
import {
  ALLOWED_GEM_CATEGORIES,
  APPROVED_CERTIFICATE_LABS,
  GEM_CATEGORY_ZH,
  TREATMENT_ZH_MAP,
  parseGemLot,
} from './gem-parser.mjs';

export const SCHEMA_VERSION = '1.0.0';
export const VALID_SETTING_STRUCTURES = Object.freeze(['single', 'pair', 'multi']);

/**
 * 將字串或數字格式的金額清理為正數（支援 "HK$ 12,345,000"、"3,500,000" 等）
 * @param {number|string|null|undefined} value
 * @returns {number|null}
 */
function parsePositiveAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.]/g, '');
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : null;
  }
  return null;
}

/**
 * 檢查是否為未成交／流拍／撤拍狀態
 * @param {object} raw
 * @returns {boolean}
 */
function isExplicitlyUnsold(raw) {
  if (raw.is_sold === false || raw.sold === false) return true;
  const statusStr = String(raw.status || raw.sale_status || raw.lot_status || '').trim();
  if (/\b(?:unsold|passed|bought\s*in|withdrawn|not\s+sold|no\s+sale)\b|(?:流拍|撤拍|未成交|收回)/iu.test(statusStr)) {
    return true;
  }
  return false;
}

/**
 * 產生穩定的拍品唯一識別碼（deterministic ID）
 */
function buildRecordId({ auctionHouse, auctionYear, saleId, saleDate, lotNumber, lotUrl, title }) {
  const safeSale = String(saleId || saleDate || auctionYear)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 24);

  if (lotNumber && String(lotNumber).trim()) {
    const safeLot = String(lotNumber)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return `${auctionHouse}_${auctionYear}_${safeSale}_lot-${safeLot}`;
  }

  // 若測試資料未提供 lot_number，以 URL 或標題雜湊產生穩定短碼
  const hash = crypto
    .createHash('sha1')
    .update(`${auctionHouse}|${saleDate}|${lotUrl || ''}|${title || ''}`)
    .digest('hex')
    .slice(0, 10);
  return `${auctionHouse}_${auctionYear}_${safeSale}_${hash}`;
}

/**
 * 檢查是否為有效的 HTTP(S) URL
 */
function isValidHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 統一將爬蟲原始拍品物件正規化為符合 SCHEMA.md 的標準紀錄。
 * 若不符合任一硬性門檻（未成交、非 7 大彩寶、無 8 大國際證書、無效拍賣行／幣別等），
 * 回傳 `{ accepted: false, reason, detail }`。
 *
 * @param {object} raw 爬蟲原始欄位
 * @param {object|null} [fxRates] 匯率資料（建議傳入 `loadFxRates()`，省略時自動載入）
 * @param {{ requireUrl?: boolean }} [options]
 * @returns {{ accepted: true, record: object } | { accepted: false, reason: string, detail?: string, errors?: string[] }}
 */
export function normalizeLotRecord(raw, fxRates = null, options = {}) {
  if (!raw || typeof raw !== 'object') {
    return { accepted: false, reason: 'invalid_input', detail: 'raw 必須為物件' };
  }

  // 1. 拍賣行驗證
  const auctionHouse = normalizeHouseKey(raw.auction_house || raw.house);
  if (!auctionHouse) {
    return {
      accepted: false,
      reason: 'invalid_auction_house',
      detail: `不支援的拍賣行：${String(raw.auction_house || raw.house || '')}`,
    };
  }

  // 2. 拍賣日期與年份
  const rawDate = raw.sale_date || raw.auction_date || raw.date || raw.auction_year;
  let saleDate;
  try {
    saleDate = normalizeDateIso(rawDate);
  } catch (err) {
    return { accepted: false, reason: 'invalid_sale_date', detail: err.message };
  }
  const auctionYear = Number(saleDate.slice(0, 4));

  // 3. 硬性門檻一：必須已成交且成交價 > 0
  if (isExplicitlyUnsold(raw)) {
    return { accepted: false, reason: 'unsold', detail: '拍品標記為流拍、撤拍或未成交' };
  }

  const currency = normalizeCurrency(raw.currency);
  if (!currency) {
    return { accepted: false, reason: 'invalid_currency', detail: `不支援或缺少幣別：${String(raw.currency || '')}` };
  }

  const rawRealized = parsePositiveAmount(raw.realized_price_orig ?? raw.realized_price ?? raw.price_realized);
  const rawHammer = parsePositiveAmount(raw.hammer_price_orig ?? raw.hammer_price);

  if (rawRealized === null && rawHammer === null) {
    return {
      accepted: false,
      reason: 'no_realized_price',
      detail: 'realized_price_orig 與 hammer_price_orig 皆為空或 <= 0（未成交）',
    };
  }

  let priceInfo;
  try {
    priceInfo = resolvePrices({
      house: auctionHouse,
      date: saleDate,
      currency,
      hammerPrice: rawHammer,
      realizedPrice: rawRealized,
    });
  } catch (err) {
    return { accepted: false, reason: 'price_calculation_failed', detail: err.message };
  }

  if (!priceInfo.valid || !(priceInfo.realized_price_orig > 0)) {
    return { accepted: false, reason: 'no_realized_price', detail: '無法計算有效成交價（realized_price_orig 須 > 0）' };
  }

  // 4. 解析寶石分類、8 大國際證書、珠寶結構、重量、顏色、產地、處理、簽名
  const parsed = parseGemLot({
    title: raw.title,
    subtitle: raw.subtitle,
    description: raw.description,
    catalogue_note: raw.catalogue_note,
    provenance: raw.provenance,
    certificates: raw.certificates,
    gem_category: raw.gem_category || null,
    brand_signed: raw.brand_signed || null,
  });

  // 5. 硬性門檻二：必須屬於 7 大目標彩寶（嚴格排除 D–Z 白鑽與非目標寶石）
  if (!parsed.gem_category || !ALLOWED_GEM_CATEGORIES.includes(parsed.gem_category)) {
    return {
      accepted: false,
      reason: parsed.reject_reason || 'unsupported_gem_category',
      detail: `非 7 大目標彩色寶石或屬排除品項（${parsed.reject_reason || 'unknown'}）`,
    };
  }

  // 6. 硬性門檻三：必須至少附有一張 8 大國際鑑定證書
  if (!Array.isArray(parsed.certificates) || parsed.certificates.length === 0) {
    return {
      accepted: false,
      reason: 'no_approved_certificate',
      detail: '未檢出任一張 8 大國際鑑定證書（GIA / SSEF / Gübelin / AGL / GRS / AIGS / Lotus / CGL）',
    };
  }

  // 7. 處理呼叫端顯式覆寫欄位（如有結構化欄位時優先補全，仍維護一致性）
  const settingStructure = VALID_SETTING_STRUCTURES.includes(raw.setting_structure)
    ? raw.setting_structure
    : parsed.setting_structure;

  const excludeFromSingleStats =
    typeof raw.exclude_from_single_stats === 'boolean'
      ? raw.exclude_from_single_stats
      : settingStructure === 'multi';

  const caratWeightRaw = parsePositiveAmount(raw.carat_weight);
  const caratWeight = caratWeightRaw !== null ? Number(caratWeightRaw.toFixed(2)) : parsed.carat_weight;

  let singleStoneCarat = parsePositiveAmount(raw.single_stone_carat);
  if (singleStoneCarat !== null) {
    singleStoneCarat = Number(singleStoneCarat.toFixed(2));
  } else if (settingStructure === 'single') {
    singleStoneCarat = caratWeight;
  } else if (settingStructure === 'pair') {
    singleStoneCarat = parsed.single_stone_carat ?? (caratWeight ? Number((caratWeight / 2).toFixed(2)) : null);
  } else {
    singleStoneCarat = null;
  }

  const stoneWeightsCt = Array.isArray(raw.stone_weights_ct) && raw.stone_weights_ct.length > 0
    ? raw.stone_weights_ct.map((w) => Number(Number(w).toFixed(2))).filter((w) => Number.isFinite(w) && w > 0)
    : parsed.stone_weights_ct;

  const treatment = raw.treatment || parsed.treatment;
  const treatmentZh = raw.treatment_zh || (treatment ? TREATMENT_ZH_MAP[treatment] || null : parsed.treatment_zh);

  // 8. 匯率與雙軌台幣價格、雙軌每克拉台幣單價計算
  const activeFx = fxRates || loadFxRates();
  const fxRateToTwd = getRateToTwd(currency, activeFx);
  if (!fxRateToTwd) {
    return { accepted: false, reason: 'missing_fx_rate', detail: `查無幣別 ${currency} 對 TWD 匯率` };
  }

  const estimateLowOrig = parsePositiveAmount(raw.estimate_low_orig ?? raw.estimate_low);
  const estimateHighOrig = parsePositiveAmount(raw.estimate_high_orig ?? raw.estimate_high);

  const estimateLowTwd = estimateLowOrig ? convertToTwd(estimateLowOrig, currency, activeFx) : null;
  const estimateHighTwd = estimateHighOrig ? convertToTwd(estimateHighOrig, currency, activeFx) : null;
  const hammerPriceTwd = convertToTwd(priceInfo.hammer_price_orig, currency, activeFx);
  const realizedPriceTwd = convertToTwd(priceInfo.realized_price_orig, currency, activeFx);

  const pricePerCaratHammerTwd =
    caratWeight && caratWeight > 0 && hammerPriceTwd ? Math.round(hammerPriceTwd / caratWeight) : null;
  const pricePerCaratRealizedTwd =
    caratWeight && caratWeight > 0 && realizedPriceTwd ? Math.round(realizedPriceTwd / caratWeight) : null;
  const pricePerCaratHammerOrig =
    caratWeight && caratWeight > 0 ? Math.round(priceInfo.hammer_price_orig / caratWeight) : null;
  const pricePerCaratRealizedOrig =
    caratWeight && caratWeight > 0 ? Math.round(priceInfo.realized_price_orig / caratWeight) : null;

  // 9. 圖片與原拍品連結 URL
  const lotUrl = raw.lot_url || raw.url || null;
  const imageUrls = Array.isArray(raw.image_urls)
    ? [...new Set(raw.image_urls.filter((u) => isValidHttpUrl(u)).map((u) => u.trim()))]
    : [];
  const imageUrl = isValidHttpUrl(raw.image_url)
    ? raw.image_url.trim()
    : imageUrls[0] || null;
  if (imageUrl && !imageUrls.includes(imageUrl)) {
    imageUrls.unshift(imageUrl);
  }

  const lotNumber = raw.lot_number !== undefined && raw.lot_number !== null && String(raw.lot_number).trim()
    ? String(raw.lot_number).trim()
    : '';

  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : buildRecordId({
          auctionHouse,
          auctionYear,
          saleId: raw.sale_id || null,
          saleDate,
          lotNumber,
          lotUrl,
          title: raw.title || '',
        });

  const record = {
    id,
    auction_house: auctionHouse,
    auction_house_name: HOUSE_DISPLAY_NAMES[auctionHouse],
    auction_year: auctionYear,
    sale_id: raw.sale_id ? String(raw.sale_id).trim() : null,
    sale_title: raw.sale_title ? String(raw.sale_title).trim() : null,
    sale_location: raw.sale_location ? String(raw.sale_location).trim() : null,
    sale_date: saleDate,
    lot_number: lotNumber || null,
    title: String(raw.title || '').trim(),
    subtitle: raw.subtitle ? String(raw.subtitle).trim() : null,
    description: String(raw.description || '').trim(),

    gem_category: parsed.gem_category,
    gem_category_zh: GEM_CATEGORY_ZH[parsed.gem_category],
    setting_structure: settingStructure,
    exclude_from_single_stats: excludeFromSingleStats,
    jewelry_type: raw.jewelry_type || parsed.jewelry_type,
    carat_weight: caratWeight,
    single_stone_carat: singleStoneCarat,
    stone_weights_ct: stoneWeightsCt,
    cut_shape: raw.cut_shape || parsed.cut_shape,

    color: raw.color || parsed.color,
    trade_color: raw.trade_color || parsed.trade_color,
    diamond_color_grade: raw.diamond_color_grade || parsed.diamond_color_grade,
    diamond_clarity: raw.diamond_clarity || parsed.diamond_clarity,
    diamond_type: raw.diamond_type || parsed.diamond_type,

    origin: raw.origin || parsed.origin,
    origin_detail: raw.origin_detail || parsed.origin_detail,
    treatment,
    treatment_zh: treatmentZh,

    certificates: parsed.certificates,
    certificate_labs: parsed.certificate_labs,
    has_appendix: parsed.has_appendix,

    brand_signed: parsed.brand_signed,
    is_branded: parsed.is_branded,

    currency,
    estimate_low_orig: estimateLowOrig ? Math.round(estimateLowOrig) : null,
    estimate_high_orig: estimateHighOrig ? Math.round(estimateHighOrig) : null,
    hammer_price_orig: priceInfo.hammer_price_orig,
    realized_price_orig: priceInfo.realized_price_orig,
    buyer_premium_orig: priceInfo.buyer_premium_orig,
    hammer_price_source: priceInfo.hammer_price_source,
    commission_schedule: priceInfo.commission_schedule,

    fx_rate_to_twd: fxRateToTwd,
    fx_updated_at: activeFx.updated_at || new Date().toISOString(),
    estimate_low_twd: estimateLowTwd,
    estimate_high_twd: estimateHighTwd,
    hammer_price_twd: hammerPriceTwd,
    realized_price_twd: realizedPriceTwd,
    price_per_carat_hammer_twd: pricePerCaratHammerTwd,
    price_per_carat_realized_twd: pricePerCaratRealizedTwd,
    price_per_carat_hammer_orig: pricePerCaratHammerOrig,
    price_per_carat_realized_orig: pricePerCaratRealizedOrig,

    image_url: imageUrl,
    image_urls: imageUrls,
    lot_url: isValidHttpUrl(lotUrl) ? lotUrl.trim() : null,
    scraped_at: typeof raw.scraped_at === 'string' && raw.scraped_at ? raw.scraped_at : new Date().toISOString(),
  };

  const validation = validateRecord(record, options);
  if (!validation.valid) {
    return {
      accepted: false,
      reason: 'validation_failed',
      detail: validation.errors.join('；'),
      errors: validation.errors,
    };
  }

  return { accepted: true, record };
}

/**
 * 嚴格驗證單筆標準紀錄是否完全符合 SCHEMA.md 規範
 * @param {object} record
 * @param {{ requireUrl?: boolean }} [options]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateRecord(record, { requireUrl = false } = {}) {
  const errors = [];
  if (!record || typeof record !== 'object') {
    return { valid: false, errors: ['record 必須為物件'] };
  }

  if (typeof record.id !== 'string' || !record.id.trim()) {
    errors.push('缺少有效的 id');
  }
  if (!SUPPORTED_HOUSES.includes(record.auction_house)) {
    errors.push(`auction_house 必須為 ${SUPPORTED_HOUSES.join(' | ')} 之一`);
  }
  if (!Number.isInteger(record.auction_year) || record.auction_year < 2000 || record.auction_year > 2100) {
    errors.push('auction_year 必須為合法西元年份整數');
  }
  if (typeof record.sale_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.sale_date)) {
    errors.push('sale_date 必須為 YYYY-MM-DD 格式');
  }
  if (!ALLOWED_GEM_CATEGORIES.includes(record.gem_category)) {
    errors.push(`gem_category 必須為 7 大分類之一，實際為 ${String(record.gem_category)}`);
  }
  if (!VALID_SETTING_STRUCTURES.includes(record.setting_structure)) {
    errors.push(`setting_structure 必須為 single | pair | multi 之一`);
  }
  if (record.setting_structure === 'multi' && record.exclude_from_single_stats !== true) {
    errors.push('setting_structure 為 multi 時，exclude_from_single_stats 必須為 true');
  }
  if (typeof record.is_branded !== 'boolean') {
    errors.push('is_branded 必須為布林值');
  }
  if (record.is_branded !== Boolean(record.brand_signed)) {
    errors.push('is_branded 與 brand_signed 狀態不一致');
  }

  // 硬性門檻：至少一張 8 大國際證書
  if (!Array.isArray(record.certificates) || record.certificates.length === 0) {
    errors.push('certificates 至少須包含一張 8 大國際鑑定證書');
  } else {
    for (const cert of record.certificates) {
      if (!cert || !APPROVED_CERTIFICATE_LABS.includes(cert.lab)) {
        errors.push(`證書機構 ${String(cert?.lab)} 不在 8 大國際認證清單內`);
      }
      if (typeof cert?.has_appendix !== 'boolean') {
        errors.push('每張證書皆須包含布林值 has_appendix');
      }
    }
  }
  if (!Array.isArray(record.certificate_labs) || record.certificate_labs.length === 0) {
    errors.push('certificate_labs 不可為空陣列');
  }
  if (typeof record.has_appendix !== 'boolean') {
    errors.push('has_appendix 必須為布林值');
  }

  // 硬性門檻：必須已成交且價格有效
  if (!Number.isFinite(record.realized_price_orig) || record.realized_price_orig <= 0) {
    errors.push('realized_price_orig 必須大於 0');
  }
  if (!Number.isFinite(record.hammer_price_orig) || record.hammer_price_orig <= 0) {
    errors.push('hammer_price_orig 必須大於 0');
  }
  if (!['reported', 'estimated_from_realized'].includes(record.hammer_price_source)) {
    errors.push('hammer_price_source 必須為 reported 或 estimated_from_realized');
  }
  if (!Number.isFinite(record.realized_price_twd) || record.realized_price_twd <= 0) {
    errors.push('realized_price_twd 必須大於 0');
  }
  if (!Number.isFinite(record.hammer_price_twd) || record.hammer_price_twd <= 0) {
    errors.push('hammer_price_twd 必須大於 0');
  }

  // 克拉與雙軌每克拉單價一致性檢查
  if (record.carat_weight !== null) {
    if (!Number.isFinite(record.carat_weight) || record.carat_weight <= 0) {
      errors.push('carat_weight 若非 null 則必須大於 0');
    } else {
      if (!Number.isFinite(record.price_per_carat_hammer_twd) || record.price_per_carat_hammer_twd <= 0) {
        errors.push('有 carat_weight 時必須計算 price_per_carat_hammer_twd');
      }
      if (!Number.isFinite(record.price_per_carat_realized_twd) || record.price_per_carat_realized_twd <= 0) {
        errors.push('有 carat_weight 時必須計算 price_per_carat_realized_twd');
      }
    }
  }

  if (requireUrl && !isValidHttpUrl(record.lot_url)) {
    errors.push('正式爬蟲資料必須提供有效的 lot_url（http/https）');
  } else if (record.lot_url !== null && !isValidHttpUrl(record.lot_url)) {
    errors.push('lot_url 格式無效');
  }

  if (record.image_url !== null && !isValidHttpUrl(record.image_url)) {
    errors.push('image_url 格式無效');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * 依最新匯率重新計算既有標準紀錄的台幣價格與每克拉台幣單價
 * （合併腳本呼叫用，無需重新解析原文）
 * @param {object} record
 * @param {object} fxRates
 * @returns {object}
 */
export function recalculateTwdPrices(record, fxRates) {
  const activeFx = fxRates || loadFxRates();
  const rate = getRateToTwd(record.currency, activeFx);
  if (!rate) return record;

  const estimate_low_twd = record.estimate_low_orig ? convertToTwd(record.estimate_low_orig, record.currency, activeFx) : null;
  const estimate_high_twd = record.estimate_high_orig ? convertToTwd(record.estimate_high_orig, record.currency, activeFx) : null;
  const hammer_price_twd = convertToTwd(record.hammer_price_orig, record.currency, activeFx);
  const realized_price_twd = convertToTwd(record.realized_price_orig, record.currency, activeFx);

  const carat = record.carat_weight;
  const price_per_carat_hammer_twd = carat && carat > 0 && hammer_price_twd ? Math.round(hammer_price_twd / carat) : null;
  const price_per_carat_realized_twd =
    carat && carat > 0 && realized_price_twd ? Math.round(realized_price_twd / carat) : null;

  return {
    ...record,
    fx_rate_to_twd: rate,
    fx_updated_at: activeFx.updated_at || new Date().toISOString(),
    estimate_low_twd,
    estimate_high_twd,
    hammer_price_twd,
    realized_price_twd,
    price_per_carat_hammer_twd,
    price_per_carat_realized_twd,
  };
}
