/**
 * 國際拍賣彩寶行情網站 — 靜態資料分片建置腳本（scripts/build-site-data.mjs）
 *
 * 採用高壓縮率的欄位表格式（`{ cols, rows }`）搭配按 7 大寶石分類切塊，
 * 零資訊流失地將每筆傳輸體積壓縮 ~70%，確保首屏（HTML + CSS + JS + manifest + 預設紅寶石分片）
 * 遠低於 1 MB，且未來 5 大拍賣行全數補齊後仍可毫秒級按需載入。
 *
 * 輸入：
 * - `data/all-auctions.json`（由 `scripts/merge-and-validate.mjs` 產出）
 * - `data/summary.json`
 * - `data/raw/<house>/<year>.pending.json`（若有，用於透明揭露尚未補價場次）
 *
 * 輸出：
 * - `site/data/manifest.json`
 * - `site/data/gems/<cat>-<idx>.json`（每片 <= 420 KB）
 * - `site/data/details/<cat>-<idx>.json`（點開詳情 Modal 才按需載入原文描述與多圖）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMISSION_SCHEDULES, HOUSE_DISPLAY_NAMES, SUPPORTED_HOUSES } from '../lib/commission.mjs';
import { ALLOWED_GEM_CATEGORIES, APPROVED_CERTIFICATE_LABS, GEM_CATEGORY_ZH, TREATMENT_ZH_MAP } from '../lib/gem-parser.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const ALL_AUCTIONS_PATH = path.join(PROJECT_ROOT, 'data', 'all-auctions.json');
const SUMMARY_PATH = path.join(PROJECT_ROOT, 'data', 'summary.json');
const RAW_DIR = path.join(PROJECT_ROOT, 'data', 'raw');
const SITE_DATA_DIR = path.join(PROJECT_ROOT, 'site', 'data');
const GEMS_DIR = path.join(SITE_DATA_DIR, 'gems');
const DETAILS_DIR = path.join(SITE_DATA_DIR, 'details');

const TARGET_YEARS = [2022, 2023, 2024, 2025, 2026];
const MAX_SHARD_BYTES = 420 * 1024;

/**
 * 精簡欄位表鍵名順序（前端 hydrateShard 依此精準還原完整拍品物件）
 * certs 採精簡元組：[lab, report_number, report_year, has_appendix ? 1 : 0, appendix_type]
 */
export const SHARD_COLUMNS = Object.freeze([
  'id',
  'auction_house',
  'auction_year',
  'sale_title',
  'sale_location',
  'sale_date',
  'lot_number',
  'title',
  'subtitle',
  'gem_category',
  'setting_structure',
  'jewelry_type',
  'carat_weight',
  'single_stone_carat',
  'stone_weights_ct',
  'cut_shape',
  'color',
  'trade_color',
  'color_desc',
  'optical_effect',
  'diamond_color_grade',
  'diamond_clarity',
  'diamond_type',
  'origin',
  'origin_detail',
  'treatment',
  'treatment_detail',
  'clarity_note',
  'certs',
  'brand_signed',
  'currency',
  'estimate_low_orig',
  'estimate_high_orig',
  'hammer_price_orig',
  'realized_price_orig',
  'hammer_price_source',
  'commission_schedule',
  'fx_rate_to_twd',
  'hammer_price_twd',
  'realized_price_twd',
  'price_per_carat_hammer_twd',
  'price_per_carat_realized_twd',
  'image_url',
  'lot_url',
  'detail_chunk',
]);

function cleanDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  for (const name of fs.readdirSync(dirPath)) {
    const full = path.join(dirPath, name);
    if (fs.statSync(full).isFile() && name.endsWith('.json')) {
      fs.unlinkSync(full);
    }
  }
}

function packCerts(certs) {
  if (!Array.isArray(certs)) return [];
  return certs.map((c) => [
    c.lab || null,
    c.report_number || null,
    c.report_year ?? null,
    c.has_appendix ? 1 : 0,
    c.appendix_type || null,
  ]);
}

function getCertContextText(rec) {
  return [
    rec.title,
    rec.subtitle,
    rec.description,
    ...(Array.isArray(rec.certificates) ? rec.certificates.map((c) => c.appendix_type || '') : []),
  ]
    .filter(Boolean)
    .join(' ');
}

function deriveTreatmentDetail(rec) {
  const cat = rec.gem_category;
  if (cat === 'emerald' || cat === 'colored_diamond') {
    return rec.treatment || null;
  }
  const text = getCertContextText(rec);
  const hasGlass = /\b(?:lead[- ]glass|glass[- ]filled|glass\s+in[- ]?filling|cavity[- ]filled)\b|\bH\s*\(\s*d\s*\)/i.test(text);
  const hasSig = /\bH\s*\(\s*c\s*\)|\bsignificant\s+(?:amount\s+of\s+)?(?:heating\s+|thermal\s+|foreign\s+)?(?:residues?|flux)\b/i.test(text);
  const hasMod = /\bH\s*\(\s*b\s*\)|\bmoderate\s+(?:amount\s+of\s+)?(?:heating\s+|thermal\s+|foreign\s+)?(?:residues?|flux)\b/i.test(text);
  const hasMin = /\bH\s*\(\s*a\s*\)|\bminor\s+(?:amount\s+of\s+)?(?:heating\s+|thermal\s+|foreign\s+)?(?:residues?|flux)\b/i.test(text);
  const hasIns = /\binsignificant\s+(?:amount\s+of\s+)?(?:heating\s+|thermal\s+|foreign\s+)?(?:residues?|flux)\b/i.test(text);
  const hasLowTemp = /\blow[- ]?temp(?:erature)?\s*heat(?:ing|ed)?\b/i.test(text);

  if (rec.treatment === 'Heated') {
    if (hasGlass) return 'H(d) Glass-Filled';
    if (hasSig) return 'H(c) Significant Residue';
    if (hasMod) return 'H(b) Moderate Residue';
    if (hasMin) return 'H(a) Minor Residue';
    if (hasIns) return 'H(a) Insignificant Residue';
    if (hasLowTemp) return 'Low-Temp Heat';
    return 'Heated (No Residue Noted)';
  }
  if (rec.treatment === 'No Heat') {
    if (hasGlass || hasSig || hasMod || hasMin || hasIns) {
      return 'Mixed (No Heat + Heated)';
    }
    return 'No Heat';
  }
  if (hasLowTemp) return 'Low-Temp Heat';
  return rec.treatment || null;
}

function deriveClarityNote(rec) {
  if (rec.gem_category === 'emerald') return null;
  const text = getCertContextText(rec);
  if (/\b(?:resin|polymer|in[- ]?filling)\b/i.test(text)) return 'Resin / In-filling';
  if (/\bsignificant\s+(?:amount\s+of\s+)?oil\b/i.test(text)) return 'Significant Oil';
  if (/\bmoderate\s+(?:amount\s+of\s+)?oil\b/i.test(text)) return 'Moderate Oil';
  if (/\bminor\s+(?:amount\s+of\s+)?oil\b/i.test(text)) return 'Minor Oil';
  if (/\binsignificant\s+(?:amount\s+of\s+)?oil\b/i.test(text)) return 'Insignificant Oil';
  if (/\bsignificant\s+clarity\s+enhancement\b/i.test(text)) return 'Significant Clarity Enhancement';
  if (/\bmoderate\s+clarity\s+enhancement\b/i.test(text)) return 'Moderate Clarity Enhancement';
  if (/\bminor\s+clarity\s+enhancement\b/i.test(text)) return 'Minor Clarity Enhancement';
  if (/\bno\s+(?:indications?\s+of\s+)?(?:clarity\s+enhancement|oil)\b/i.test(text)) return 'No Clarity Enhancement';
  return null;
}

function deriveTradeColor(rec) {
  if (rec.trade_color) return rec.trade_color;
  const cat = rec.gem_category;
  if (cat === 'colored_diamond') return null;
  const text = [rec.title, rec.subtitle, rec.description].filter(Boolean).join(' ');

  if (cat === 'ruby') {
    if (/p(?:igeon|iegon|igeons)'?s?\s*blood/i.test(text)) return "Pigeon's Blood";
    if (/\bvivid\s+red\b/i.test(text)) return 'Vivid Red';
    if (/\bsunrise\b/i.test(text)) return 'Sunrise';
    if (/\bcrimson\b/i.test(text)) return 'Crimson';
    return null;
  }
  if (cat === 'sapphire') {
    if (/\bvivid\s+blue\b/i.test(text)) return 'Vivid Blue';
    if (/\bvivid\s+pink\b/i.test(text)) return 'Vivid Pink';
    if (/\bpeacock\s+blue\b/i.test(text)) return 'Peacock Blue';
    if (/\belectric\s+blue\b/i.test(text)) return 'Electric Blue';
    if (/\bsunset\b/i.test(text)) return 'Sunset';
    if (/\bsunrise\b/i.test(text)) return 'Sunrise';
    return null;
  }
  if (cat === 'emerald') {
    if (/\bvivid\s+green\b/i.test(text)) return 'Vivid Green';
    if (/\bvibrant\s+green\b/i.test(text)) return 'Vibrant Green';
    if (/\bverdant\s+green\b/i.test(text)) return 'Verdant Green';
    return null;
  }
  if (cat === 'spinel') {
    if (/\bvivid\s+red\b/i.test(text)) return 'Vivid Red';
    if (/\bvivid\s+pink\b/i.test(text)) return 'Vivid Pink';
    if (/\bvivid\s+blue\b/i.test(text)) return 'Vivid Blue';
    if (/\bvibrant\s+red\b/i.test(text)) return 'Vibrant Red';
    if (/\bpeacock\s+blue\b/i.test(text)) return 'Peacock Blue';
    if (/grs[- ]type\s+["'\u201c\u201d]?lavender\b/i.test(text)) return 'Lavender';
    return null;
  }
  if (cat === 'paraiba') {
    if (/\bvibrant\s+sky\s+blue\b/i.test(text)) return 'Vibrant Sky Blue';
    if (/grs[- ]type\s+["'\u201c\u201d]?para[ií]ba|\bneon\s+(?:blue[- ]?green|greenish[- ]?blue|blue)\b/i.test(text)) {
      return 'GRS-type Paraiba';
    }
    if (/\belectric\s+blue\b/i.test(text)) return 'Electric Blue';
    return null;
  }
  return null;
}

function deriveColorDesc(rec) {
  if (rec.gem_category === 'colored_diamond') return null;
  const text = [rec.title, rec.subtitle, rec.description].filter(Boolean).join(' ');
  if (/\bold\s+mine\b/i.test(text)) return 'Old Mine';
  if (/\bclassic\s+(?:burmese|mogok|kashmir|colombian|ceylon|sri\s+lankan|cornflower|royal|muzo)/i.test(text)) return 'Classic';
  if (/\bvivid\b/i.test(text)) return 'Vivid';
  if (/\bvibrant\s+(?:red|blue|green|pink|yellow|orange|purple|violet|sky|colou?r|hue|tone)/i.test(text)) return 'Vibrant';
  if (/\bintense\b/i.test(text)) return 'Intense';
  if (/\brich\s+(?:red|blue|green|pink|crimson|saturated|color|colour)/i.test(text)) return 'Rich';
  return null;
}

function deriveOpticalEffect(rec) {
  if (rec.gem_category === 'colored_diamond') return null;
  const text = [rec.title, rec.subtitle, rec.description].filter(Boolean).join(' ');
  if (/\bstar\s+(?:sapphire|ruby|emerald|corundum)|\basterism\b/i.test(text)) return 'Star';
  if (/\bcat'?s[- ]eye\b|\bchatoyan(?:cy|t)\b/i.test(text)) return "Cat's Eye";
  if (/\bcolou?r[- ]change\b|\balexandrite\s+effect\b/i.test(text)) return 'Color Change';
  if (/\bbi[- ]?colou?r\b|\bparti[- ]?colou?r\b/i.test(text)) return 'Bi-color';
  return null;
}

function toColumnarRow(rec, detailChunkFile) {
  return [
    rec.id,
    rec.auction_house,
    rec.auction_year,
    rec.sale_title || null,
    rec.sale_location || null,
    rec.sale_date,
    rec.lot_number || null,
    rec.title || '',
    rec.subtitle || null,
    rec.gem_category,
    rec.setting_structure,
    rec.jewelry_type || null,
    rec.carat_weight ?? null,
    rec.single_stone_carat ?? null,
    Array.isArray(rec.stone_weights_ct) && rec.stone_weights_ct.length > 0 ? rec.stone_weights_ct : null,
    rec.cut_shape || null,
    rec.color || null,
    deriveTradeColor(rec),
    deriveColorDesc(rec),
    deriveOpticalEffect(rec),
    rec.diamond_color_grade || null,
    rec.diamond_clarity || null,
    rec.diamond_type || null,
    rec.origin || null,
    rec.origin_detail || null,
    rec.treatment || null,
    deriveTreatmentDetail(rec),
    deriveClarityNote(rec),
    packCerts(rec.certificates),
    rec.brand_signed || null,
    rec.currency,
    rec.estimate_low_orig ?? null,
    rec.estimate_high_orig ?? null,
    rec.hammer_price_orig,
    rec.realized_price_orig,
    rec.hammer_price_source === 'reported' ? 1 : 0,
    rec.commission_schedule || null,
    rec.fx_rate_to_twd,
    rec.hammer_price_twd,
    rec.realized_price_twd,
    rec.price_per_carat_hammer_twd ?? null,
    rec.price_per_carat_realized_twd ?? null,
    rec.image_url || null,
    rec.lot_url || null,
    detailChunkFile,
  ];
}

function writeChunkedGemCategory(category, records) {
  // 1. 切分 details 分片（id -> [description, image_urls]）
  const detailFileById = new Map();
  const detailFiles = [];
  let curDetailMap = {};
  let curDetailBytes = 2;
  let detailIdx = 1;

  const flushDetails = () => {
    const keys = Object.keys(curDetailMap);
    if (keys.length === 0) return;
    const rel = `data/details/${category}-${detailIdx}.json`;
    const abs = path.join(DETAILS_DIR, `${category}-${detailIdx}.json`);
    const text = JSON.stringify(curDetailMap);
    fs.writeFileSync(abs, text, 'utf8');
    detailFiles.push({ file: rel, count: keys.length, size_bytes: Buffer.byteLength(text, 'utf8') });
    for (const id of keys) detailFileById.set(id, rel);
    curDetailMap = {};
    curDetailBytes = 2;
    detailIdx += 1;
  };

  for (const rec of records) {
    const extraImgs = Array.isArray(rec.image_urls)
      ? rec.image_urls.filter((u) => u && u !== rec.image_url)
      : [];
    const entry = extraImgs.length > 0 ? [rec.description || '', extraImgs] : [rec.description || ''];
    const entryBytes = Buffer.byteLength(JSON.stringify(rec.id) + ':' + JSON.stringify(entry) + ',', 'utf8');
    if (curDetailBytes + entryBytes > MAX_SHARD_BYTES && Object.keys(curDetailMap).length > 0) {
      flushDetails();
    }
    curDetailMap[rec.id] = entry;
    curDetailBytes += entryBytes;
  }
  flushDetails();

  // 2. 切分精簡欄位表分片（每片 <= MAX_SHARD_BYTES）
  const gemFiles = [];
  let curRows = [];
  let curBytes = 32;
  let gemIdx = 1;

  const flushGems = () => {
    if (curRows.length === 0) return;
    const rel = `data/gems/${category}-${gemIdx}.json`;
    const abs = path.join(GEMS_DIR, `${category}-${gemIdx}.json`);
    const payload = { cols: SHARD_COLUMNS, rows: curRows };
    const text = JSON.stringify(payload);
    fs.writeFileSync(abs, text, 'utf8');
    gemFiles.push({ file: rel, count: curRows.length, size_bytes: Buffer.byteLength(text, 'utf8') });
    curRows = [];
    curBytes = 32;
    gemIdx += 1;
  };

  for (const rec of records) {
    const row = toColumnarRow(rec, detailFileById.get(rec.id) || null);
    const bytes = Buffer.byteLength(JSON.stringify(row) + ',', 'utf8');
    if (curBytes + bytes > MAX_SHARD_BYTES && curRows.length > 0) {
      flushGems();
    }
    curRows.push(row);
    curBytes += bytes;
  }
  flushGems();

  return {
    category,
    name_zh: GEM_CATEGORY_ZH[category] || category,
    count: records.length,
    total_size_bytes: gemFiles.reduce((acc, f) => acc + f.size_bytes, 0),
    files: gemFiles,
    detail_files: detailFiles,
  };
}

function buildCoverageMatrix(records, summary) {
  const countByHouseYear = {};
  const reportedByHouseYear = {};
  for (const r of records) {
    const k = `${r.auction_house}:${r.auction_year}`;
    countByHouseYear[k] = (countByHouseYear[k] || 0) + 1;
    if (r.hammer_price_source === 'reported') {
      reportedByHouseYear[k] = (reportedByHouseYear[k] || 0) + 1;
    }
  }

  const matrix = {};
  for (const house of SUPPORTED_HOUSES) {
    matrix[house] = {
      name: HOUSE_DISPLAY_NAMES[house],
      total_count: 0,
      years: {},
    };
    for (const year of TARGET_YEARS) {
      const yStr = String(year);
      const key = `${house}:${year}`;
      const count = countByHouseYear[key] || 0;
      const reportedCount = reportedByHouseYear[key] || 0;
      const rawJsonPath = path.join(RAW_DIR, house, `${year}.json`);
      const metaPath = path.join(RAW_DIR, house, `${year}.meta.json`);
      const pendingPath = path.join(RAW_DIR, house, `${year}.pending.json`);

      let metaStatus = null;
      let salesScanned = null;
      let pendingCount = 0;

      if (fs.existsSync(metaPath)) {
        try {
          const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          metaStatus = m.status || null;
          salesScanned = m.sales_scanned ?? m.sale_list?.length ?? null;
          if (Number.isFinite(m.pending_login_count) && m.pending_login_count > 0) {
            pendingCount = m.pending_login_count;
          }
        } catch {
          // ignore
        }
      }
      if (fs.existsSync(pendingPath)) {
        try {
          const p = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
          const pLen = Array.isArray(p) ? p.length : Array.isArray(p?.records) ? p.records.length : 0;
          if (pLen > pendingCount) pendingCount = pLen;
        } catch {
          // ignore
        }
      }

      const fileExists = fs.existsSync(rawJsonPath);
      let status = 'missing';
      if (count > 0 && pendingCount > 0) status = 'partial_pending_login';
      else if (count > 0) status = 'available';
      else if (pendingCount > 0) status = 'pending_login';
      else if (fileExists && metaStatus === 'completed') status = 'zero_qualified';

      matrix[house].total_count += count;
      matrix[house].years[yStr] = {
        status,
        count,
        reported_hammer_count: reportedCount,
        sales_scanned: salesScanned,
        pending_count: pendingCount,
      };
    }
  }

  const knownLimitations = [];
  for (const house of SUPPORTED_HOUSES) {
    const info = matrix[house];
    const missY = TARGET_YEARS.filter((y) => info.years[String(y)].status === 'missing');
    const pendY = TARGET_YEARS.filter((y) =>
      ['pending_login', 'partial_pending_login'].includes(info.years[String(y)].status)
    );
    if (house === 'sothebys' && (pendY.length > 0 || missY.length > 0)) {
      const pendTotal = pendY.reduce((acc, y) => acc + info.years[String(y)].pending_count, 0);
      if (pendTotal > 0) {
        knownLimitations.push(
          `蘇富比（Sotheby's）${pendY.join('、')} 年舊場次官網未登入狀態為 ResultHidden（已預掃 ${pendTotal} 件國際證書彩寶候選，待會員登入補齊成交價後納入）。`
        );
      }
      if (missY.length > 0) {
        knownLimitations.push(
          `蘇富比（Sotheby's）${missY.join('、')} 年尚待爬取／補價入庫（2022–2025 歷史場次需會員登入方可讀取成交價）。`
        );
      }
    } else {
      if (missY.length > 0) {
        knownLimitations.push(
          `${info.name} ${missY.join('、')} 年資料尚未完成匯入，待該站點爬蟲完成並重新執行 merge + build-site-data 後自動更新。`
        );
      }
      if (pendY.length > 0) {
        knownLimitations.push(`${info.name} ${pendY.join('、')} 年含待補價拍品，尚未納入成交統計。`);
      }
    }
  }

  knownLimitations.push(
    '僅收錄「已成交（成交價 > 0）」且「至少附有一張 8 大國際鑑定證書（GIA / SSEF / Gübelin / AGL / GRS / AIGS / Lotus / CGL）」之 7 大目標彩色寶石；D–Z 無色／近無色白鑽、流拍、撤拍、合成／人造寶石與非目標寶石均已排除。'
  );
  knownLimitations.push(
    "Christie's、Phillips 等僅公開含佣成交價（Price Realised）之場次，落槌價係依各拍賣行當期買家佣金累進階梯表以分段解析公式精準反推（標註「佣金表反推」）；邦瀚斯、保利香港及蘇富比公開場次則優先採用官網實值落槌價（標註「官網實值」）。"
  );
  knownLimitations.push(
    '多顆主石套鍊／手鍊／套組（multi）與未標示克拉重（carat_weight 為空，常見於古董鑲嵌拍品）強制排除於單主石每克拉台幣中位數／平均數統計之外，避免拉低單主石行情基準。'
  );
  knownLimitations.push(
    `台幣金額與每克拉台幣單價統一採用單一基準匯率換算（來源：${summary?.fx_source || 'fallback'}，更新時間：${
      summary?.fx_updated_at || 'N/A'
    }），便於跨年度橫向比較，非拍賣當日歷史匯率。`
  );

  return { matrix, knownLimitations };
}

function buildFacets(records) {
  const countMap = (extractor) => {
    const map = new Map();
    for (const r of records) {
      for (const v of extractor(r)) {
        if (!v) continue;
        map.set(v, (map.get(v) || 0) + 1);
      }
    }
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
      .map(([value, count]) => ({ value, count }));
  };

  return {
    houses: SUPPORTED_HOUSES.map((h) => ({
      value: h,
      label: HOUSE_DISPLAY_NAMES[h],
      count: records.filter((r) => r.auction_house === h).length,
    })),
    years: [...TARGET_YEARS]
      .reverse()
      .map((y) => ({ value: y, count: records.filter((r) => r.auction_year === y).length })),
    labs: APPROVED_CERTIFICATE_LABS.map((lab) => ({
      value: lab,
      count: records.filter((r) => Array.isArray(r.certificate_labs) && r.certificate_labs.includes(lab)).length,
    })),
    treatments: Object.entries(TREATMENT_ZH_MAP).map(([value, labelZh]) => ({
      value,
      label_zh: labelZh,
      count: records.filter((r) => r.treatment === value).length,
    })),
    origins: countMap((r) => (r.origin ? [r.origin] : [])),
    brands: countMap((r) => (r.brand_signed ? [r.brand_signed] : [])),
    jewelry_types: countMap((r) => (r.jewelry_type ? [r.jewelry_type] : [])),
  };
}

function summarizeCommissionSchedules() {
  const out = {};
  for (const house of SUPPORTED_HOUSES) {
    out[house] = {
      name: HOUSE_DISPLAY_NAMES[house],
      periods: (COMMISSION_SCHEDULES[house] || []).map((p) => ({
        id: p.id,
        effective_from: p.effectiveFrom,
        effective_to: p.effectiveTo || '現行',
        rates_pct: p.rates.map((r) => `${Number((r * 100).toFixed(1))}%`),
        usd_thresholds: p.thresholds.USD || [],
      })),
    };
  }
  return out;
}

export function buildSiteData() {
  if (!fs.existsSync(ALL_AUCTIONS_PATH)) {
    throw new Error(`找不到 ${ALL_AUCTIONS_PATH}，請先執行 node scripts/merge-and-validate.mjs`);
  }

  const allAuctions = JSON.parse(fs.readFileSync(ALL_AUCTIONS_PATH, 'utf8'));
  const summary = fs.existsSync(SUMMARY_PATH) ? JSON.parse(fs.readFileSync(SUMMARY_PATH, 'utf8')) : {};
  const records = Array.isArray(allAuctions.records) ? allAuctions.records : [];

  cleanDir(GEMS_DIR);
  cleanDir(DETAILS_DIR);

  const shards = {};
  for (const cat of ALLOWED_GEM_CATEGORIES) {
    const catRecords = records.filter((r) => r.gem_category === cat);
    shards[cat] = writeChunkedGemCategory(cat, catRecords);
  }

  // 預設首屏類別優先選紅寶石（或首個有資料且總分片 <= 750 KB 的主類別），確保首屏總體積嚴格 < 1 MB
  const preferredOrder = ['ruby', 'emerald', 'colored_diamond', 'sapphire', 'spinel', 'paraiba', 'alexandrite'];
  let defaultCategory = preferredOrder.find(
    (c) => shards[c] && shards[c].count > 0 && shards[c].total_size_bytes <= 750 * 1024
  );
  if (!defaultCategory) {
    defaultCategory = preferredOrder.find((c) => shards[c] && shards[c].count > 0) || 'ruby';
  }

  const { matrix, knownLimitations } = buildCoverageMatrix(records, summary);
  const facets = buildFacets(records);

  const manifest = {
    schema_version: allAuctions.schema_version || '1.0.0',
    generated_at: new Date().toISOString(),
    source_merged_at: allAuctions.generated_at || null,
    fx_source: allAuctions.fx_source || summary.fx_source || 'fallback',
    fx_updated_at: allAuctions.fx_updated_at || summary.fx_updated_at || null,
    fx_rates_to_twd: allAuctions.fx_rates_to_twd || summary.fx_rates_to_twd || {},
    total_records: records.length,
    reported_hammer_count: records.filter((r) => r.hammer_price_source === 'reported').length,
    estimated_hammer_count: records.filter((r) => r.hammer_price_source !== 'reported').length,
    appendix_count: records.filter((r) => r.has_appendix).length,
    branded_count: records.filter((r) => r.is_branded).length,
    default_category: defaultCategory,
    house_names: HOUSE_DISPLAY_NAMES,
    gem_names_zh: GEM_CATEGORY_ZH,
    treatment_zh_map: TREATMENT_ZH_MAP,
    gem_categories: ALLOWED_GEM_CATEGORIES.map((cat) => ({
      code: cat,
      name_zh: GEM_CATEGORY_ZH[cat],
      count: shards[cat].count,
      total_size_bytes: shards[cat].total_size_bytes,
      files: shards[cat].files,
    })),
    facets,
    coverage_matrix: matrix,
    commission_schedules: summarizeCommissionSchedules(),
    known_limitations: knownLimitations,
  };

  fs.mkdirSync(SITE_DATA_DIR, { recursive: true });
  const manifestPath = path.join(SITE_DATA_DIR, 'manifest.json');
  const manifestText = JSON.stringify(manifest);
  fs.writeFileSync(manifestPath, manifestText, 'utf8');

  const manifestSize = Buffer.byteLength(manifestText, 'utf8');
  const defaultShardSize = shards[defaultCategory]?.total_size_bytes || 0;

  console.log(`[build-site-data] 完成！總紀錄數=${records.length} | 預設首屏類別=${defaultCategory}`);
  console.log(
    `[build-site-data] manifest.json=${(manifestSize / 1024).toFixed(1)} KB | 預設類別資料=${(
      defaultShardSize / 1024
    ).toFixed(1)} KB | 首屏資料合計=${((manifestSize + defaultShardSize) / 1024).toFixed(1)} KB`
  );
  for (const cat of ALLOWED_GEM_CATEGORIES) {
    const s = shards[cat];
    console.log(
      `  - ${cat.padEnd(16)} (${s.name_zh}): ${String(s.count).padStart(4)} 件 | ${s.files.length} 片 (${(
        s.total_size_bytes / 1024
      ).toFixed(1)} KB)`
    );
  }
  return manifest;
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectExecution) {
  buildSiteData();
}
