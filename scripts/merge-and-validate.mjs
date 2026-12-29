/**
 * 25 位爬蟲代理人資料合併、去重、匯率重算與統計摘要腳本（scripts/merge-and-validate.mjs）
 * 掃描路徑：`data/raw/<house>/<year>.json`（house ∈ christies|sothebys|phillips|bonhams|polyhk，year ∈ 2022..2026）
 * 輸出檔案：
 * - `data/all-auctions.json`：全站去重、重算最新台幣單價後的標準拍品總表
 * - `data/summary.json`：按拍賣行、年份、7 大彩寶分類（排除 multi 不混入單主石每克拉均價）、證書機構與品牌統計摘要
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_HOUSES } from '../lib/commission.mjs';
import { loadFxRates } from '../lib/fx.mjs';
import { ALLOWED_GEM_CATEGORIES, APPROVED_CERTIFICATE_LABS, GEM_CATEGORY_ZH } from '../lib/gem-parser.mjs';
import { SCHEMA_VERSION, normalizeLotRecord, recalculateTwdPrices, validateRecord } from '../lib/schema.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_RAW_DIR = path.join(PROJECT_ROOT, 'data', 'raw');
export const DEFAULT_OUTPUT_DIR = path.join(PROJECT_ROOT, 'data');
export const TARGET_YEARS = Object.freeze([2022, 2023, 2024, 2025, 2026]);

/**
 * 計算數值陣列的中位數（四捨五入至整數）
 */
function calcMedian(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const raw = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(raw);
}

/**
 * 計算數值陣列的算術平均數（四捨五入至整數）
 */
function calcAverage(values) {
  if (!values.length) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round(sum / values.length);
}

/**
 * 產生去重鍵（優先使用正規化後的原拍品連結 lot_url，否則使用標準 id）
 */
function getDedupKey(record) {
  if (record.lot_url) {
    try {
      const u = new URL(record.lot_url);
      // 移除常見追蹤參數，保留核心路徑與必要查詢參數
      ['utm_source', 'utm_medium', 'utm_campaign', 'fbclid', 'gclid'].forEach((k) => u.searchParams.delete(k));
      const cleanPath = u.pathname.replace(/\/+$/, '');
      const qs = u.searchParams.toString();
      return `url:${u.origin.toLowerCase()}${cleanPath.toLowerCase()}${qs ? `?${qs}` : ''}`;
    } catch {
      // 忽略異常 URL，退回 id
    }
  }
  return `id:${record.id.toLowerCase()}`;
}

/**
 * 重複拍品衝突解決：評分較高者勝出（優先保留實值落槌價、證書較完整、有圖片與較新抓取時間）
 */
function scoreRecordCompleteness(record) {
  let score = 0;
  if (record.hammer_price_source === 'reported') score += 50;
  if (Array.isArray(record.certificates)) score += record.certificates.length * 10;
  if (record.has_appendix) score += 8;
  if (record.image_url) score += 5;
  if (record.carat_weight) score += 5;
  if (record.origin) score += 3;
  if (record.treatment) score += 3;
  if (record.description) score += Math.min(5, Math.floor(record.description.length / 100));
  return score;
}

/**
 * 讀取並合併 `data/raw/<house>/<year>.json`，套用最新匯率重算台幣與每克拉單價
 * @param {{
 *   rawDir?: string,
 *   outputDir?: string,
 *   fxRates?: object|null,
 *   requireUrl?: boolean
 * }} [options]
 */
export function mergeAndValidate({
  rawDir = DEFAULT_RAW_DIR,
  outputDir = DEFAULT_OUTPUT_DIR,
  fxRates = null,
  requireUrl = false,
} = {}) {
  const activeFx = fxRates || loadFxRates();
  const dedupMap = new Map();
  const rejectionReasons = {};
  let totalRawScanned = 0;
  let totalRejected = 0;
  let duplicatesRemoved = 0;
  const scannedFiles = [];

  // 追蹤 5 × 5 = 25 位年份爬蟲的檔案狀態矩陣
  const byHouseYear = {};
  for (const house of SUPPORTED_HOUSES) {
    byHouseYear[house] = {};
    for (const year of TARGET_YEARS) {
      byHouseYear[house][String(year)] = {
        file_exists: false,
        raw_count: 0,
        accepted_count: 0,
        rejected_count: 0,
        meta_exists: false,
        meta: null,
      };
    }
  }

  for (const house of SUPPORTED_HOUSES) {
    const houseDir = path.join(rawDir, house);
    if (!fs.existsSync(houseDir)) continue;

    const entries = fs.readdirSync(houseDir);
    for (const fileName of entries) {
      if (!fileName.endsWith('.json') || fileName.endsWith('.meta.json')) continue;

      const yearMatch = fileName.match(/^(\d{4})\.json$/);
      const yearKey = yearMatch ? yearMatch[1] : fileName.replace(/\.json$/, '');
      const filePath = path.join(houseDir, fileName);
      const metaPath = path.join(houseDir, `${yearKey}.meta.json`);

      if (!byHouseYear[house][yearKey]) {
        byHouseYear[house][yearKey] = {
          file_exists: false,
          raw_count: 0,
          accepted_count: 0,
          rejected_count: 0,
          meta_exists: false,
          meta: null,
        };
      }
      const slot = byHouseYear[house][yearKey];
      slot.file_exists = true;
      scannedFiles.push(path.relative(rawDir, filePath).replace(/\\/g, '/'));

      if (fs.existsSync(metaPath)) {
        try {
          slot.meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          slot.meta_exists = true;
        } catch {
          slot.meta = { parse_error: true };
        }
      }

      let parsedJson;
      try {
        parsedJson = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch (err) {
        rejectionReasons.json_parse_error = (rejectionReasons.json_parse_error || 0) + 1;
        slot.parse_error = err.message;
        continue;
      }

      const items = Array.isArray(parsedJson)
        ? parsedJson
        : Array.isArray(parsedJson?.records)
          ? parsedJson.records
          : Array.isArray(parsedJson?.lots)
            ? parsedJson.lots
            : [];

      slot.raw_count = items.length;
      totalRawScanned += items.length;

      for (const item of items) {
        // 若檔案內已是標準化紀錄且驗證通過，直接以最新匯率重算台幣單價；否則完整跑 normalizeLotRecord
        let finalRecord = null;
        const alreadyValid = validateRecord(item, { requireUrl });
        if (alreadyValid.valid) {
          finalRecord = recalculateTwdPrices(item, activeFx);
        } else {
          const normalized = normalizeLotRecord(
            {
              auction_house: house,
              auction_year: /^\d{4}$/.test(yearKey) ? Number(yearKey) : undefined,
              ...item,
            },
            activeFx,
            { requireUrl }
          );
          if (!normalized.accepted) {
            totalRejected += 1;
            slot.rejected_count += 1;
            const reasonKey = normalized.reason || 'unknown';
            rejectionReasons[reasonKey] = (rejectionReasons[reasonKey] || 0) + 1;
            continue;
          }
          finalRecord = normalized.record;
        }

        slot.accepted_count += 1;
        const dedupKey = getDedupKey(finalRecord);
        if (dedupMap.has(dedupKey)) {
          duplicatesRemoved += 1;
          const prev = dedupMap.get(dedupKey);
          if (scoreRecordCompleteness(finalRecord) > scoreRecordCompleteness(prev)) {
            dedupMap.set(dedupKey, finalRecord);
          } else if (
            scoreRecordCompleteness(finalRecord) === scoreRecordCompleteness(prev) &&
            String(finalRecord.scraped_at) > String(prev.scraped_at)
          ) {
            dedupMap.set(dedupKey, finalRecord);
          }
        } else {
          dedupMap.set(dedupKey, finalRecord);
        }
      }
    }
  }

  // 排序：依拍賣日期由新到舊、再依台幣成交價由高到低、最後依 id 升冪
  const records = [...dedupMap.values()].sort((a, b) => {
    if (a.sale_date !== b.sale_date) return a.sale_date < b.sale_date ? 1 : -1;
    if (a.realized_price_twd !== b.realized_price_twd) return b.realized_price_twd - a.realized_price_twd;
    return a.id.localeCompare(b.id);
  });

  // 統計彙總
  const byHouse = {};
  for (const h of SUPPORTED_HOUSES) {
    byHouse[h] = { count: 0, total_realized_twd: 0, total_hammer_twd: 0 };
  }

  const byYear = {};
  for (const y of TARGET_YEARS) {
    byYear[String(y)] = { count: 0, total_realized_twd: 0, total_hammer_twd: 0 };
  }

  const byGemCategory = {};
  for (const cat of ALLOWED_GEM_CATEGORIES) {
    byGemCategory[cat] = {
      name_zh: GEM_CATEGORY_ZH[cat],
      count: 0,
      single_stats_count: 0,
      multi_excluded_count: 0,
      total_realized_twd: 0,
      avg_price_per_carat_realized_twd: null,
      median_price_per_carat_realized_twd: null,
      avg_price_per_carat_hammer_twd: null,
      median_price_per_carat_hammer_twd: null,
      top_realized_twd: null,
      _ppcRealizedList: [],
      _ppcHammerList: [],
    };
  }

  const byCertificateLab = {};
  for (const lab of APPROVED_CERTIFICATE_LABS) {
    byCertificateLab[lab] = 0;
  }

  let appendixCount = 0;
  let brandedCount = 0;
  let reportedHammerCount = 0;

  for (const rec of records) {
    // 按拍賣行
    if (!byHouse[rec.auction_house]) {
      byHouse[rec.auction_house] = { count: 0, total_realized_twd: 0, total_hammer_twd: 0 };
    }
    byHouse[rec.auction_house].count += 1;
    byHouse[rec.auction_house].total_realized_twd += rec.realized_price_twd;
    byHouse[rec.auction_house].total_hammer_twd += rec.hammer_price_twd;

    // 按年份
    const yk = String(rec.auction_year);
    if (!byYear[yk]) {
      byYear[yk] = { count: 0, total_realized_twd: 0, total_hammer_twd: 0 };
    }
    byYear[yk].count += 1;
    byYear[yk].total_realized_twd += rec.realized_price_twd;
    byYear[yk].total_hammer_twd += rec.hammer_price_twd;

    // 按 7 大寶石分類（嚴格排除 exclude_from_single_stats === true 不混入單主石每克拉均價）
    const catStat = byGemCategory[rec.gem_category];
    catStat.count += 1;
    catStat.total_realized_twd += rec.realized_price_twd;
    if (catStat.top_realized_twd === null || rec.realized_price_twd > catStat.top_realized_twd) {
      catStat.top_realized_twd = rec.realized_price_twd;
    }

    if (rec.exclude_from_single_stats) {
      catStat.multi_excluded_count += 1;
    } else if (rec.price_per_carat_realized_twd && rec.price_per_carat_hammer_twd) {
      catStat.single_stats_count += 1;
      catStat._ppcRealizedList.push(rec.price_per_carat_realized_twd);
      catStat._ppcHammerList.push(rec.price_per_carat_hammer_twd);
    }

    // 按證書機構
    for (const lab of rec.certificate_labs) {
      if (byCertificateLab[lab] !== undefined) {
        byCertificateLab[lab] += 1;
      }
    }
    if (rec.has_appendix) appendixCount += 1;
    if (rec.is_branded) brandedCount += 1;
    if (rec.hammer_price_source === 'reported') reportedHammerCount += 1;
  }

  for (const cat of ALLOWED_GEM_CATEGORIES) {
    const s = byGemCategory[cat];
    s.avg_price_per_carat_realized_twd = calcAverage(s._ppcRealizedList);
    s.median_price_per_carat_realized_twd = calcMedian(s._ppcRealizedList);
    s.avg_price_per_carat_hammer_twd = calcAverage(s._ppcHammerList);
    s.median_price_per_carat_hammer_twd = calcMedian(s._ppcHammerList);
    delete s._ppcRealizedList;
    delete s._ppcHammerList;
  }

  const generatedAt = new Date().toISOString();
  const allAuctionsPayload = {
    schema_version: SCHEMA_VERSION,
    generated_at: generatedAt,
    fx_source: activeFx.source,
    fx_updated_at: activeFx.updated_at,
    fx_rates_to_twd: activeFx.rates_to_twd,
    total_count: records.length,
    records,
  };

  const summaryPayload = {
    schema_version: SCHEMA_VERSION,
    generated_at: generatedAt,
    fx_source: activeFx.source,
    fx_updated_at: activeFx.updated_at,
    fx_rates_to_twd: activeFx.rates_to_twd,
    scanned_files: scannedFiles,
    total_raw_scanned: totalRawScanned,
    total_records: records.length,
    total_rejected: totalRejected,
    duplicates_removed: duplicatesRemoved,
    rejection_reasons: rejectionReasons,
    appendix_count: appendixCount,
    branded_count: brandedCount,
    unbranded_count: records.length - brandedCount,
    reported_hammer_count: reportedHammerCount,
    estimated_hammer_count: records.length - reportedHammerCount,
    by_house: byHouse,
    by_year: byYear,
    by_gem_category: byGemCategory,
    by_certificate_lab: byCertificateLab,
    by_house_year: byHouseYear,
  };

  fs.mkdirSync(outputDir, { recursive: true });
  const allPath = path.join(outputDir, 'all-auctions.json');
  const summaryPath = path.join(outputDir, 'summary.json');
  fs.writeFileSync(allPath, `${JSON.stringify(allAuctionsPayload, null, 2)}\n`, 'utf8');
  fs.writeFileSync(summaryPath, `${JSON.stringify(summaryPayload, null, 2)}\n`, 'utf8');

  return {
    allPath,
    summaryPath,
    allAuctions: allAuctionsPayload,
    summary: summaryPayload,
  };
}

// 允許直接透過 `node scripts/merge-and-validate.mjs` 或 `npm run merge` 執行
const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectExecution) {
  const requireUrl = process.argv.includes('--require-url');
  const result = mergeAndValidate({ requireUrl });
  console.log(`[merge] 掃描完成：共 ${result.summary.scanned_files.length} 個檔案`);
  console.log(
    `[merge] 原始筆數=${result.summary.total_raw_scanned} | 通過=${result.summary.total_records} | 拒收=${result.summary.total_rejected} | 去重=${result.summary.duplicates_removed}`
  );
  console.log(`[merge] 輸出：${result.allPath}`);
  console.log(`[merge] 摘要：${result.summaryPath}`);
}
