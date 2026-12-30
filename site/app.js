/**
 * 國際拍賣彩寶行情查詢網站 — 前端主程式（site/app.js）
 * 零框架依賴、零 API Key、按需載入分片 JSON（首屏 < 1MB）
 * 支援：
 * - 7 大彩寶分頁按需載入與快取 + 全部 7 大彩寶跨類別查詢
 * - 10 維度即時篩選 + 動態 KPI 統計 + 7 階克拉級距分佈圖表
 * - 卡片視圖（手機優先）與桌機專業表格視圖雙切換
 * - 主圖全螢幕燈箱（含多圖切換）與拍品詳情 Modal（按需載入圖錄長文）
 * - 純前端 Excel (.xlsx) 匯出，無網路時自動無縫降級為 UTF-8 BOM CSV
 */

const CARAT_BUCKETS = [
  { key: '0-1', label: '< 1 ct', min: 0, max: 1 },
  { key: '1-2', label: '1 – 2 ct', min: 1, max: 2 },
  { key: '2-3', label: '2 – 3 ct', min: 2, max: 3 },
  { key: '3-5', label: '3 – 5 ct', min: 3, max: 5 },
  { key: '5-10', label: '5 – 10 ct', min: 5, max: 10 },
  { key: '10-20', label: '10 – 20 ct', min: 10, max: 20 },
  { key: '20-99999', label: '20+ ct', min: 20, max: Infinity },
];

const TRADE_COLOR_ZH = {
  "Pigeon's Blood": '鴿血紅',
  'Vivid Red': '鮮豔紅',
  'Royal Blue': '皇家藍',
  'Cornflower Blue': '矢車菊藍',
  'Vivid Blue': '鮮豔藍',
  'Electric Blue': '電光藍',
  'Peacock Blue': '孔雀藍',
  Padparadscha: '帕帕拉恰',
  Sunset: '日落色',
  Sunrise: '日出色',
  Crimson: '深緋紅',
  'Muzo Green': '穆佐綠 (GRS)',
  'Old Mine': '老礦綠 (GRS/AGL)',
  'Intense to Vivid Green': '濃至鮮豔綠 (GRS)',
  'Vivid Green': '鮮豔綠',
  'Vibrant Green': '生機綠',
  'Intense Green': '濃郁綠',
  'Slightly Bluish-Green': '微藍綠',
  'Bluish-Green': '帶藍綠',
  'Yellowish-Green': '黃綠',
  'Verdant Green': '翠綠',
  Green: '綠',
  Blue: '藍',
  'Blue-Green': '藍綠',
  'Greenish-Blue': '帶綠藍',
  'Light Greenish-Blue': '淺帶綠藍',
  'Neon Blue-Green': '霓虹藍綠',
  'GRS-type Paraiba': 'GRS 帕拉伊巴色 (GRS)',
  'Vibrant Sky Blue': '生機天藍',
  'Green → Purplish-Red': '綠 → 紫紅',
  'Color-Change (Unspecified)': '變色（未標明色調）',
  'Yellowish-Green → Purplish-Brown': '黃綠 → 紫棕',
  'Greyish-Green → Purple-Red': '灰綠 → 紫紅',
  'Bluish-Green → Greyish-Purple': '藍綠 → 灰紫',
  'Green → Purple-Grey': '綠 → 紫灰',
  'Purplish-Blue → Purple': '紫藍 → 紫',
  'Green-Blue → Reddish-Purple': '綠藍 → 紅紫',
  'Green → Brown-Purple': '綠 → 棕紫',
  'Yellowish-Green → Pinkish-Brown': '黃綠 → 粉棕',
  'Brownish-Green → Brown-Purple': '棕綠 → 棕紫',
  'Bluish-Green → Purple': '藍綠 → 紫',
  'Blue-Green → Pink': '藍綠 → 粉紅',
  Jedi: '絕地武士',
  'Cobalt Blue': '鈷藍',
  'Hot Pink': '熱粉紅',
  'Vivid Pink': '鮮豔粉紅',
  'Vibrant Red': '生機紅',
  Lavender: '薰衣草紫',
};

const ORIGIN_ZH = {
  'Burma (Mogok)': '緬甸抹谷',
  Burma: '緬甸',
  Mozambique: '莫三比克',
  Kashmir: '喀什米爾',
  'Sri Lanka': '斯里蘭卡',
  Madagascar: '馬達加斯加',
  Colombia: '哥倫比亞',
  Zambia: '尚比亞',
  Zimbabwe: '辛巴威',
  Brazil: '巴西',
  Tanzania: '坦尚尼亞',
  Russia: '俄羅斯',
  Tajikistan: '塔吉克',
  Vietnam: '越南',
  Afghanistan: '阿富汗',
  Ethiopia: '衣索比亞',
  Thailand: '泰國',
  Cambodia: '柬埔寨',
  Nigeria: '奈及利亞',
  Australia: '澳洲',
  India: '印度',
};

const STRUCT_ZH = {
  single: '單主石',
  pair: '成對／雙石',
  multi: '多顆／套組',
};

const TREATMENT_DETAIL_ZH = {
  'No Heat': '無燒',
  'Low-Temp Heat': '低溫燒',
  'H(a) Insignificant Residue': 'H(a) 極微殘留',
  'H(a) Minor Residue': 'H(a) 微殘留',
  'H(b) Moderate Residue': 'H(b) 中殘留',
  'H(c) Significant Residue': 'H(c) 重殘留',
  'H(d) Glass-Filled': 'H(d) 鉛玻璃充填',
  'Heated (No Residue Noted)': '純加熱（未註明殘留）',
  'Mixed (No Heat + Heated)': '混合（無燒＋有殘留）',
  'No Oil': '無油',
  'Insignificant Oil': '極微油',
  'Minor Oil': '微油',
  'Moderate Oil': '中油',
  'Significant Oil': '重油',
  'Natural Color': '天然色',
  'Treated Color': '優化改色',
};

const CLARITY_NOTE_ZH = {
  'No Clarity Enhancement': '無淨度優化／無油',
  'Insignificant Oil': '極微油',
  'Minor Oil': '微油',
  'Moderate Oil': '中油',
  'Significant Oil': '重油',
  'Resin / In-filling': '樹脂／填縫',
  'Minor Clarity Enhancement': '微淨度優化',
  'Moderate Clarity Enhancement': '中淨度優化',
  'Significant Clarity Enhancement': '重淨度優化',
};

const CLARITY_ORDER = ['FL', 'IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2', 'I1', 'I2', 'I3'];

const DIAMOND_PRIMARY_ZH = {
  Yellow: '黃 Yellow',
  Pink: '粉紅 Pink',
  Blue: '藍 Blue',
  Green: '綠 Green',
  Orange: '橘 Orange',
  Brown: '棕 Brown',
  Purple: '紫 Purple',
  Red: '紅 Red',
  Gray: '灰 Gray',
  Violet: '紫羅蘭 Violet',
  Black: '黑 Black',
  White: '白 White',
};

const DIAMOND_INTENSITY_ORDER = [
  'Faint',
  'Very Light',
  'Light',
  'Fancy Light',
  'Fancy',
  'Fancy Intense',
  'Fancy Vivid',
  'Fancy Deep',
  'Fancy Dark',
];

function parseDiamondColor(grade) {
  if (!grade || typeof grade !== 'string') return { intensity: null, primary: null, modifier: null };
  let rest = grade.trim();
  let intensity = null;
  for (const int of [
    'Fancy Intense',
    'Fancy Vivid',
    'Fancy Deep',
    'Fancy Dark',
    'Fancy Light',
    'Very Light',
    'Fancy',
    'Light',
    'Faint',
  ]) {
    if (rest.toLowerCase().startsWith(`${int.toLowerCase()} `)) {
      intensity = int;
      rest = rest.slice(int.length).trim();
      break;
    }
  }
  if (!rest) return { intensity, primary: null, modifier: null };
  const parts = rest.split(/[\s-]+/).filter(Boolean);
  let primary = parts[parts.length - 1];
  if (primary === 'Grey') primary = 'Gray';
  if (parts.length === 1) {
    return { intensity, primary, modifier: 'None' };
  }
  const modifier = parts
    .slice(0, -1)
    .map((w) => (w === 'Grey' ? 'Gray' : w === 'Greyish' ? 'Grayish' : w))
    .join(' ')
    .trim();
  return { intensity, primary, modifier: modifier || 'None' };
}

const COLOR_DESC_ZH = {
  'Old Mine': '老礦 Old Mine',
  Classic: '經典 Classic',
  Vivid: '鮮豔 Vivid',
  Vibrant: '生機 Vibrant',
  Intense: '濃郁 Intense',
  Rich: '飽滿 Rich',
  'Prominent (90–100%)': '顯著 (90–100%) Prominent',
  Strong: '強烈 Strong',
  Distinct: '明顯 Distinct',
  Moderate: '中等 Moderate',
  Weak: '微弱 Weak',
};

const OPTICAL_EFFECT_ZH = {
  Star: '星光 Star',
  'Color Change': '變色 Color Change',
  'Bi-color': '雙色 Bi-color',
  "Cat's Eye": "貓眼 Cat's Eye",
};

const LAB_TIER_ORDER = [
  'swiss_appendix',
  'swiss_trade',
  'swiss_std',
  'grs_trade',
  'grs_std',
  'agl_gia',
  'other',
];

const LAB_TIER_META = {
  swiss_appendix: { label: '瑞士雙強＋附信 (SSEF/Gübelin)', short: '瑞士＋附信', cls: 'badge badge-tier-swiss-top' },
  swiss_trade: { label: '瑞士雙強＋商業色名', short: '瑞士＋商業名', cls: 'badge badge-tier-swiss-top' },
  swiss_std: { label: '瑞士雙強（一般色名）', short: '瑞士一般色', cls: 'badge badge-tier-swiss' },
  grs_trade: { label: 'GRS＋商業色名', short: 'GRS 商業名', cls: 'badge badge-danger' },
  grs_std: { label: 'GRS（僅一般色／未達商業名）', short: 'GRS 一般色', cls: 'badge badge-tier-grs-std' },
  agl_gia: { label: 'AGL / GIA', short: 'AGL/GIA', cls: 'badge' },
  other: { label: '其他機構 (Lotus / AIGS / CGL)', short: '其他證書', cls: 'badge' },
};

function computeLabTier(labs, hasAppendix, tradeColor) {
  const hasSwiss = labs.includes('SSEF') || labs.includes('Gübelin');
  const hasGrs = labs.includes('GRS');
  const hasAglGia = labs.includes('AGL') || labs.includes('GIA');
  if (hasSwiss && hasAppendix) return 'swiss_appendix';
  if (hasSwiss && tradeColor) return 'swiss_trade';
  if (hasSwiss) return 'swiss_std';
  if (hasGrs && tradeColor) return 'grs_trade';
  if (hasGrs) return 'grs_std';
  if (hasAglGia) return 'agl_gia';
  return 'other';
}

function getCertCountLabel(labCount) {
  if (labCount >= 5) return `${labCount}證`;
  if (labCount === 4) return '四證';
  if (labCount === 3) return '三證';
  if (labCount === 2) return '雙證';
  return '';
}

const state = {
  manifest: null,
  loadedByCategory: new Map(), // category -> Record[]
  detailCache: new Map(), // detailChunkPath -> { [id]: [desc, extraImgs?] }
  recordById: new Map(),
  activeCategory: 'ruby', // 'ruby' | ... | 'all'
  filters: {
    keyword: '',
    house: '',
    year: '',
    lab: '',
    labGroup: 'all', // 'all' | 'swiss' | 'agl_gia' | 'grs'
    labTier: '',
    multiCertOnly: false,
    treatment: '',
    clarityNote: '',
    tradeColor: '',
    colorDesc: '',
    opticalEffect: '',
    origin: '',
    originDetail: '',
    diamondPrimary: '',
    diamondIntensity: '',
    diamondModifier: '',
    diamondColorGrade: '',
    diamondClarity: '',
    diamondType: '',
    cutShape: '',
    branded: '',
    caratMin: '',
    caratMax: '',
    structs: new Set(['single']), // 預設僅單主石；成對與多顆預設排除
    appendixOnly: false,
  },
  sort: 'realized_desc',
  pageSize: 24,
  page: 1,
  view: 'cards',
  distMode: 'realized', // 'realized' | 'hammer'
  filteredRecords: [],
  lastStats: null,
  lightbox: { images: [], index: 0, caption: '' },
};

// ---------------------------------------------------------------------------
// 基礎工具與 XSS 防護
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // ignore
  }
  return '';
}

function fmtInt(num) {
  if (num === null || num === undefined || !Number.isFinite(Number(num))) return '—';
  return Math.round(Number(num)).toLocaleString('zh-TW');
}

function fmtTwd(num) {
  if (num === null || num === undefined || !Number.isFinite(Number(num))) return '—';
  return `NT$ ${Math.round(Number(num)).toLocaleString('zh-TW')}`;
}

function fmtTwdShort(num) {
  if (num === null || num === undefined || !Number.isFinite(Number(num))) return '—';
  const n = Number(num);
  if (n >= 1e8) return `NT$ ${(n / 1e8).toFixed(2)} 億`;
  if (n >= 1e4) return `NT$ ${Math.round(n / 1e4).toLocaleString('zh-TW')} 萬`;
  return `NT$ ${Math.round(n).toLocaleString('zh-TW')}`;
}

function fmtOrig(currency, amount) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return '—';
  return `${currency || ''} ${Math.round(Number(amount)).toLocaleString('en-US')}`.trim();
}

function fmtCarat(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '未標示';
  return `${Number(val).toFixed(2)} ct`;
}

function fmtOriginLabel(origin, detail) {
  if (!origin) return '未標示';
  const zh = ORIGIN_ZH[origin];
  const base = zh ? `${zh} (${origin})` : origin;
  if (detail && !origin.toLowerCase().includes(detail.toLowerCase())) {
    return `${base}・${detail}`;
  }
  return base;
}

function fmtIsoDateTime(iso) {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[1]} ${m[2]} UTC` : String(iso);
}

let toastTimer = null;
function showToast(msg, ms = 3200) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------------------------------------------------------------------------
// 欄位表分片解包還原（零資訊流失）
// ---------------------------------------------------------------------------
function hydrateShard(shardPayload, manifest) {
  const cols = shardPayload.cols || [];
  const rows = shardPayload.rows || [];
  const houseNames = manifest.house_names || {};
  const gemNamesZh = manifest.gem_names_zh || {};
  const treatmentZhMap = manifest.treatment_zh_map || {};

  const idx = {};
  cols.forEach((c, i) => {
    idx[c] = i;
  });

  return rows.map((row) => {
    const get = (name) => (idx[name] !== undefined ? row[idx[name]] : null);
    const rawCerts = Array.isArray(get('certs')) ? get('certs') : [];
    const certificates = rawCerts.map((c) => ({
      lab: c[0] || null,
      report_number: c[1] || null,
      report_year: c[2] ?? null,
      has_appendix: Boolean(c[3]),
      appendix_type: c[4] || null,
    }));
    const certificate_labs = [...new Set(certificates.map((c) => c.lab).filter(Boolean))];
    const has_appendix = certificates.some((c) => c.has_appendix);
    const house = get('auction_house');
    const cat = get('gem_category');
    const struct = get('setting_structure') || 'single';
    const treatment = get('treatment');
    const treatmentDetail = get('treatment_detail') || treatment || null;
    const clarityNote = get('clarity_note') || null;
    const brandSigned = get('brand_signed');
    const hammerOrig = get('hammer_price_orig');
    const realizedOrig = get('realized_price_orig');
    const carat = get('carat_weight');

    const rec = {
      id: get('id'),
      auction_house: house,
      auction_house_name: houseNames[house] || house,
      auction_year: get('auction_year'),
      sale_title: get('sale_title'),
      sale_location: get('sale_location'),
      sale_date: get('sale_date'),
      lot_number: get('lot_number'),
      title: get('title') || '',
      subtitle: get('subtitle'),
      gem_category: cat,
      gem_category_zh: gemNamesZh[cat] || cat,
      setting_structure: struct,
      exclude_from_single_stats: struct === 'multi',
      jewelry_type: get('jewelry_type'),
      carat_weight: carat,
      single_stone_carat: get('single_stone_carat'),
      stone_weights_ct: Array.isArray(get('stone_weights_ct')) ? get('stone_weights_ct') : [],
      cut_shape: get('cut_shape'),
      color: get('color'),
      trade_color: get('trade_color'),
      color_desc: get('color_desc') || null,
      optical_effect: get('optical_effect') || null,
      diamond_color_grade: get('diamond_color_grade'),
      ...(() => {
        const dc = parseDiamondColor(get('diamond_color_grade'));
        return {
          diamond_primary: dc.primary,
          diamond_intensity: dc.intensity,
          diamond_modifier: dc.modifier,
        };
      })(),
      diamond_clarity: get('diamond_clarity'),
      diamond_type: get('diamond_type'),
      origin: get('origin'),
      origin_detail: get('origin_detail'),
      treatment,
      treatment_detail: treatmentDetail,
      treatment_detail_zh: treatmentDetail ? TREATMENT_DETAIL_ZH[treatmentDetail] || treatmentZhMap[treatment] || null : null,
      treatment_zh: treatment ? treatmentZhMap[treatment] || null : null,
      clarity_note: clarityNote,
      clarity_note_zh: clarityNote ? CLARITY_NOTE_ZH[clarityNote] || clarityNote : null,
      certificates,
      certificate_labs,
      cert_lab_count: certificate_labs.length,
      cert_count_label: getCertCountLabel(certificate_labs.length),
      lab_tier: computeLabTier(certificate_labs, has_appendix, get('trade_color')),
      is_swiss: certificate_labs.includes('SSEF') || certificate_labs.includes('Gübelin'),
      is_agl_gia: certificate_labs.includes('AGL') || certificate_labs.includes('GIA'),
      is_grs: certificate_labs.includes('GRS'),
      has_appendix,
      brand_signed: brandSigned,
      is_branded: Boolean(brandSigned),
      currency: get('currency'),
      estimate_low_orig: get('estimate_low_orig'),
      estimate_high_orig: get('estimate_high_orig'),
      hammer_price_orig: hammerOrig,
      realized_price_orig: realizedOrig,
      buyer_premium_orig: Math.max(0, (realizedOrig || 0) - (hammerOrig || 0)),
      hammer_price_source: get('hammer_price_source') === 1 ? 'reported' : 'estimated_from_realized',
      commission_schedule: get('commission_schedule'),
      fx_rate_to_twd: get('fx_rate_to_twd'),
      hammer_price_twd: get('hammer_price_twd'),
      realized_price_twd: get('realized_price_twd'),
      price_per_carat_hammer_twd: get('price_per_carat_hammer_twd'),
      price_per_carat_realized_twd: get('price_per_carat_realized_twd'),
      price_per_carat_hammer_orig: carat && carat > 0 && hammerOrig ? Math.round(hammerOrig / carat) : null,
      price_per_carat_realized_orig: carat && carat > 0 && realizedOrig ? Math.round(realizedOrig / carat) : null,
      image_url: get('image_url'),
      lot_url: get('lot_url'),
      detail_chunk: get('detail_chunk'),
    };

    // 預先建立小寫全文搜尋索引，確保數千筆即時輸入篩選零延遲
    rec._search = [
      rec.title,
      rec.subtitle,
      rec.sale_title,
      rec.sale_location,
      rec.lot_number,
      rec.gem_category,
      rec.gem_category_zh,
      rec.jewelry_type,
      rec.cut_shape,
      rec.color,
      rec.trade_color,
      TRADE_COLOR_ZH[rec.trade_color],
      rec.color_desc,
      COLOR_DESC_ZH[rec.color_desc],
      rec.optical_effect,
      OPTICAL_EFFECT_ZH[rec.optical_effect],
      rec.diamond_color_grade,
      rec.diamond_clarity,
      rec.diamond_type,
      rec.origin,
      ORIGIN_ZH[rec.origin],
      rec.origin_detail,
      rec.treatment,
      rec.treatment_detail,
      rec.treatment_detail_zh,
      rec.treatment_zh,
      rec.clarity_note,
      rec.clarity_note_zh,
      rec.cert_count_label,
      LAB_TIER_META[rec.lab_tier]?.label,
      rec.brand_signed,
      rec.auction_house_name,
      ...rec.certificates.map((c) => `${c.lab || ''} ${c.report_number || ''} ${c.appendix_type || ''}`),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    state.recordById.set(rec.id, rec);
    return rec;
  });
}

// ---------------------------------------------------------------------------
// 按需分片載入管理
// ---------------------------------------------------------------------------
async function fetchJson(relPath) {
  const res = await fetch(`./${relPath}`);
  if (!res.ok) {
    throw new Error(`無法載入 ${relPath}（HTTP ${res.status}）`);
  }
  return await res.json();
}

async function ensureCategoryLoaded(catCode) {
  if (catCode === 'all') {
    const missing = (state.manifest.gem_categories || [])
      .map((g) => g.code)
      .filter((code) => !state.loadedByCategory.has(code));
    if (missing.length > 0) {
      $('loadingHint').textContent = `正在按需載入其餘 ${missing.length} 類彩寶分片...`;
      await Promise.all(missing.map((code) => ensureCategoryLoaded(code)));
      $('loadingHint').textContent = '';
    }
    return;
  }

  if (state.loadedByCategory.has(catCode)) return;
  const meta = (state.manifest.gem_categories || []).find((g) => g.code === catCode);
  if (!meta || !Array.isArray(meta.files) || meta.files.length === 0) {
    state.loadedByCategory.set(catCode, []);
    return;
  }

  $('loadingHint').textContent = `載入${meta.name_zh}資料中...`;
  const payloads = await Promise.all(meta.files.map((f) => fetchJson(f.file)));
  const combined = [];
  for (const p of payloads) {
    combined.push(...hydrateShard(p, state.manifest));
  }
  state.loadedByCategory.set(catCode, combined);
  $('loadingHint').textContent = '';
}

async function loadRecordDetail(rec) {
  if (!rec || !rec.detail_chunk) return { description: '', image_urls: rec?.image_url ? [rec.image_url] : [] };
  if (!state.detailCache.has(rec.detail_chunk)) {
    const chunkData = await fetchJson(rec.detail_chunk);
    state.detailCache.set(rec.detail_chunk, chunkData);
  }
  const map = state.detailCache.get(rec.detail_chunk) || {};
  const entry = map[rec.id];
  const desc = Array.isArray(entry) ? entry[0] || '' : '';
  const extraImgs = Array.isArray(entry) && Array.isArray(entry[1]) ? entry[1] : [];
  const imgs = [];
  if (rec.image_url) imgs.push(rec.image_url);
  for (const u of extraImgs) {
    if (u && !imgs.includes(u)) imgs.push(u);
  }
  return { description: desc, image_urls: imgs };
}

function getActiveSourceRecords() {
  if (state.activeCategory === 'all') {
    const all = [];
    for (const g of state.manifest.gem_categories || []) {
      const arr = state.loadedByCategory.get(g.code);
      if (arr) all.push(...arr);
    }
    return all;
  }
  return state.loadedByCategory.get(state.activeCategory) || [];
}

// ---------------------------------------------------------------------------
// 篩選、排序與統計引擎
// ---------------------------------------------------------------------------
function calcMedian(sortedAsc) {
  if (!sortedAsc.length) return null;
  const mid = Math.floor(sortedAsc.length / 2);
  return sortedAsc.length % 2 === 1
    ? sortedAsc[mid]
    : Math.round((sortedAsc[mid - 1] + sortedAsc[mid]) / 2);
}

function calcAvg(arr) {
  if (!arr.length) return null;
  return Math.round(arr.reduce((acc, v) => acc + v, 0) / arr.length);
}

function parseFilterContext(f) {
  return {
    f,
    kwTokens: f.keyword
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean),
    minCt: f.caratMin !== '' && Number.isFinite(Number(f.caratMin)) ? Number(f.caratMin) : null,
    maxCt: f.caratMax !== '' && Number.isFinite(Number(f.caratMax)) ? Number(f.caratMax) : null,
    yearNum: f.year ? Number(f.year) : null,
  };
}

function recordMatchesFilters(r, ctx, excludeKey = null) {
  const { f, kwTokens, minCt, maxCt, yearNum } = ctx;
  if (!f.structs.has(r.setting_structure)) return false;
  if (excludeKey !== 'house' && f.house && r.auction_house !== f.house) return false;
  if (excludeKey !== 'year' && yearNum && r.auction_year !== yearNum) return false;
  if (excludeKey !== 'lab' && f.lab && !r.certificate_labs.includes(f.lab)) return false;
  if (excludeKey !== 'labGroup' && f.labGroup === 'swiss' && !r.is_swiss) return false;
  if (excludeKey !== 'labGroup' && f.labGroup === 'agl_gia' && !r.is_agl_gia) return false;
  if (excludeKey !== 'labGroup' && f.labGroup === 'grs' && !r.is_grs) return false;
  if (excludeKey !== 'labTier' && f.labTier && r.lab_tier !== f.labTier) return false;
  if (f.multiCertOnly && r.cert_lab_count < 2) return false;
  if (excludeKey !== 'treatment' && f.treatment && r.treatment_detail !== f.treatment) return false;
  if (excludeKey !== 'clarityNote' && f.clarityNote && r.clarity_note !== f.clarityNote) return false;
  if (excludeKey !== 'tradeColor' && f.tradeColor && r.trade_color !== f.tradeColor) return false;
  if (excludeKey !== 'colorDesc' && f.colorDesc && r.color_desc !== f.colorDesc) return false;
  if (excludeKey !== 'opticalEffect' && f.opticalEffect && r.optical_effect !== f.opticalEffect) return false;
  if (excludeKey !== 'origin' && f.origin && r.origin !== f.origin) return false;
  if (excludeKey !== 'originDetail' && f.originDetail && r.origin_detail !== f.originDetail) return false;
  if (excludeKey !== 'diamondPrimary' && f.diamondPrimary && r.diamond_primary !== f.diamondPrimary) return false;
  if (excludeKey !== 'diamondIntensity' && f.diamondIntensity && r.diamond_intensity !== f.diamondIntensity) return false;
  if (excludeKey !== 'diamondModifier' && f.diamondModifier && r.diamond_modifier !== f.diamondModifier) return false;
  if (excludeKey !== 'diamondColorGrade' && f.diamondColorGrade && r.diamond_color_grade !== f.diamondColorGrade) return false;
  if (excludeKey !== 'diamondClarity' && f.diamondClarity && r.diamond_clarity !== f.diamondClarity) return false;
  if (excludeKey !== 'diamondType' && f.diamondType && r.diamond_type !== f.diamondType) return false;
  if (excludeKey !== 'cutShape' && f.cutShape && r.cut_shape !== f.cutShape) return false;
  if (excludeKey !== 'branded' && f.branded === 'branded' && !r.is_branded) return false;
  if (excludeKey !== 'branded' && f.branded === 'unbranded' && r.is_branded) return false;
  if (f.appendixOnly && !r.has_appendix) return false;
  if (minCt !== null && (r.carat_weight === null || r.carat_weight < minCt)) return false;
  if (maxCt !== null && (r.carat_weight === null || r.carat_weight > maxCt)) return false;
  if (kwTokens.length > 0) {
    for (const tok of kwTokens) {
      if (!r._search.includes(tok)) return false;
    }
  }
  return true;
}

function applyFiltersAndSort() {
  const source = getActiveSourceRecords();
  const ctx = parseFilterContext(state.filters);
  const filtered = source.filter((r) => recordMatchesFilters(r, ctx, null));

  // 排序（無數值者一律置尾）
  const numVal = (v, desc) => {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) {
      return desc ? -Infinity : Infinity;
    }
    return Number(v);
  };

  filtered.sort((a, b) => {
    switch (state.sort) {
      case 'realized_asc':
        return numVal(a.realized_price_twd, false) - numVal(b.realized_price_twd, false);
      case 'ppc_desc':
        return numVal(b.price_per_carat_realized_twd, true) - numVal(a.price_per_carat_realized_twd, true);
      case 'ppc_asc':
        return numVal(a.price_per_carat_realized_twd, false) - numVal(b.price_per_carat_realized_twd, false);
      case 'date_desc':
        return b.sale_date.localeCompare(a.sale_date) || b.realized_price_twd - a.realized_price_twd;
      case 'date_asc':
        return a.sale_date.localeCompare(b.sale_date) || b.realized_price_twd - a.realized_price_twd;
      case 'carat_desc':
        return numVal(b.carat_weight, true) - numVal(a.carat_weight, true);
      case 'carat_asc':
        return numVal(a.carat_weight, false) - numVal(b.carat_weight, false);
      case 'realized_desc':
      default:
        return numVal(b.realized_price_twd, true) - numVal(a.realized_price_twd, true);
    }
  });

  state.filteredRecords = filtered;
  state.lastStats = computeStats(filtered);
}

/**
 * 統計計算：嚴格排除 multi（exclude_from_single_stats）與無克拉記錄
 */
function computeStats(records) {
  let multiExcluded = 0;
  let noCaratExcluded = 0;
  const eligible = [];

  for (const r of records) {
    if (r.exclude_from_single_stats || r.setting_structure === 'multi') {
      multiExcluded += 1;
      continue;
    }
    if (!r.carat_weight || r.carat_weight <= 0 || !r.price_per_carat_realized_twd) {
      noCaratExcluded += 1;
      continue;
    }
    eligible.push(r);
  }

  const realizedPpcs = eligible.map((r) => r.price_per_carat_realized_twd).sort((a, b) => a - b);
  const hammerPpcs = eligible
    .map((r) => r.price_per_carat_hammer_twd)
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);

  let maxRec = null;
  let minRec = null;
  for (const r of eligible) {
    if (!maxRec || r.price_per_carat_realized_twd > maxRec.price_per_carat_realized_twd) maxRec = r;
    if (!minRec || r.price_per_carat_realized_twd < minRec.price_per_carat_realized_twd) minRec = r;
  }

  // 依克拉級距統計（pair 依單顆平均重 single_stone_carat 或總重？為與每克拉單價一致，依該筆統計用克拉 single_stone_carat ?? carat_weight 歸桶）
  const buckets = CARAT_BUCKETS.map((b) => {
    const list = eligible.filter((r) => {
      const ct = r.carat_weight;
      return ct >= b.min && (b.max === Infinity ? true : ct < b.max);
    });
    const rList = list.map((r) => r.price_per_carat_realized_twd).sort((x, y) => x - y);
    const hList = list
      .map((r) => r.price_per_carat_hammer_twd)
      .filter((v) => Number.isFinite(v) && v > 0)
      .sort((x, y) => x - y);
    return {
      ...b,
      count: list.length,
      median_realized: calcMedian(rList),
      avg_realized: calcAvg(rList),
      min_realized: rList.length ? rList[0] : null,
      max_realized: rList.length ? rList[rList.length - 1] : null,
      median_hammer: calcMedian(hList),
      avg_hammer: calcAvg(hList),
      min_hammer: hList.length ? hList[0] : null,
      max_hammer: hList.length ? hList[hList.length - 1] : null,
    };
  });

  return {
    totalFiltered: records.length,
    eligibleCount: eligible.length,
    multiExcluded,
    noCaratExcluded,
    medianRealizedPpc: calcMedian(realizedPpcs),
    avgRealizedPpc: calcAvg(realizedPpcs),
    medianHammerPpc: calcMedian(hammerPpcs),
    avgHammerPpc: calcAvg(hammerPpcs),
    maxRec,
    minRec,
    buckets,
  };
}

// ---------------------------------------------------------------------------
// 介面渲染：頁首、分頁、篩選下拉、KPI、分佈表、拍品列表、頁尾說明
// ---------------------------------------------------------------------------
function renderHeaderAndNotice() {
  const m = state.manifest;
  const fxTime = fmtIsoDateTime(m.fx_updated_at);
  $('headerMeta').textContent = `已收錄 ${fmtInt(m.total_records)} 件國際證書彩寶（2022–2026）｜匯率更新：${fxTime}（${m.fx_source}）`;

  // 彙整覆蓋率一句話摘要（絕不隱瞞缺漏）
  const cov = m.coverage_matrix || {};
  const readyHouses = [];
  const partialHouses = [];
  const pendingHouses = [];
  for (const [, info] of Object.entries(cov)) {
    const years = Object.values(info.years || {});
    const avail = years.filter((y) => y.status === 'available').length;
    if (avail === 5) readyHouses.push(`${info.name}（5年完整・${fmtInt(info.total_count)}件）`);
    else if (info.total_count > 0) partialHouses.push(`${info.name}（已入庫 ${avail}/5 年・${fmtInt(info.total_count)}件）`);
    else pendingHouses.push(info.name);
  }
  const parts = [];
  if (readyHouses.length) parts.push(`<strong>已完整收錄：</strong>${escapeHtml(readyHouses.join('、'))}`);
  if (partialHouses.length) parts.push(`<strong>部分收錄：</strong>${escapeHtml(partialHouses.join('、'))}`);
  if (pendingHouses.length) parts.push(`<strong>待入庫／補價：</strong>${escapeHtml(pendingHouses.join('、'))}`);
  $('coverageNoticeText').innerHTML = parts.join('　｜　');
}

function renderGemTabs() {
  const container = $('gemTabs');
  const cats = state.manifest.gem_categories || [];
  const total = state.manifest.total_records || 0;

  const buttons = [
    ...cats.map(
      (g) => `
      <button type="button" class="gem-tab${state.activeCategory === g.code ? ' active' : ''}" data-gem="${escapeHtml(g.code)}">
        <span>${escapeHtml(g.name_zh)}</span>
        <span class="gem-tab-count">${fmtInt(g.count)}</span>
      </button>`
    ),
    `<button type="button" class="gem-tab${state.activeCategory === 'all' ? ' active' : ''}" data-gem="all">
      <span>全部 7 大彩寶</span>
      <span class="gem-tab-count">${fmtInt(total)}</span>
    </button>`,
  ];
  container.innerHTML = buttons.join('');
}

function computeFacetsFromRecords(records, filterCtx = null) {
  const manifestFacets = state.manifest.facets || {};
  const houseNames = state.manifest.house_names || {};

  const houseCounts = new Map();
  const yearCounts = new Map();
  const labCounts = new Map();
  const labTierCounts = new Map();
  const treatmentCounts = new Map();
  const clarityNoteCounts = new Map();
  const tradeColorCounts = new Map();
  const colorDescCounts = new Map();
  const opticalEffectCounts = new Map();
  const originCounts = new Map();
  const originDetailCounts = new Map();
  const diamondPrimaryCounts = new Map();
  const diamondIntensityCounts = new Map();
  const diamondModifierCounts = new Map();
  const diamondColorGradeCounts = new Map();
  const diamondClarityCounts = new Map();
  const diamondTypeCounts = new Map();
  const cutShapeCounts = new Map();
  let brandedCount = 0;
  let unbrandedCount = 0;

  const inc = (map, val) => {
    if (val !== null && val !== undefined && val !== '') {
      map.set(val, (map.get(val) || 0) + 1);
    }
  };

  for (const r of records) {
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'house')) inc(houseCounts, r.auction_house);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'year')) inc(yearCounts, r.auction_year);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'lab')) {
      if (Array.isArray(r.certificate_labs)) {
        for (const lab of r.certificate_labs) inc(labCounts, lab);
      }
    }
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'labTier')) inc(labTierCounts, r.lab_tier);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'treatment')) inc(treatmentCounts, r.treatment_detail);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'clarityNote')) inc(clarityNoteCounts, r.clarity_note);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'tradeColor')) inc(tradeColorCounts, r.trade_color);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'colorDesc')) inc(colorDescCounts, r.color_desc);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'opticalEffect')) inc(opticalEffectCounts, r.optical_effect);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'origin')) inc(originCounts, r.origin);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'originDetail')) inc(originDetailCounts, r.origin_detail);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'diamondPrimary')) {
      inc(diamondPrimaryCounts, r.diamond_primary);
    }
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'diamondIntensity')) {
      inc(diamondIntensityCounts, r.diamond_intensity);
    }
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'diamondModifier')) {
      inc(diamondModifierCounts, r.diamond_modifier);
    }
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'diamondColorGrade')) {
      inc(diamondColorGradeCounts, r.diamond_color_grade);
    }
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'diamondClarity')) {
      inc(diamondClarityCounts, r.diamond_clarity);
    }
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'diamondType')) inc(diamondTypeCounts, r.diamond_type);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'cutShape')) inc(cutShapeCounts, r.cut_shape);
    if (!filterCtx || recordMatchesFilters(r, filterCtx, 'branded')) {
      if (r.is_branded) brandedCount += 1;
      else unbrandedCount += 1;
    }
  }

  const orderedFromList = (orderList, countsMap, makeItem) => {
    const out = [];
    const seen = new Set();
    for (const val of orderList || []) {
      const count = countsMap.get(val) || 0;
      if (count > 0) {
        out.push(makeItem(val, count));
        seen.add(val);
      }
    }
    for (const [val, count] of [...countsMap.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))) {
      if (!seen.has(val) && count > 0) {
        out.push(makeItem(val, count));
      }
    }
    return out;
  };

  const sortedByCount = (countsMap) =>
    [...countsMap.entries()]
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
      .map(([value, count]) => ({ value, count }));

  const houses = orderedFromList(
    (manifestFacets.houses || []).map((x) => x.value),
    houseCounts,
    (value, count) => {
      const entry = (manifestFacets.houses || []).find((x) => x.value === value);
      return { value, label: entry?.label || houseNames[value] || value, count };
    }
  );

  const years = [...yearCounts.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => Number(b[0]) - Number(a[0]))
    .map(([value, count]) => ({ value, count }));

  const labs = orderedFromList(
    (manifestFacets.labs || []).map((x) => x.value),
    labCounts,
    (value, count) => ({ value, count })
  );

  const labTiers = orderedFromList(LAB_TIER_ORDER, labTierCounts, (value, count) => ({
    value,
    label: LAB_TIER_META[value]?.label || value,
    count,
  }));

  const treatments = orderedFromList(Object.keys(TREATMENT_DETAIL_ZH), treatmentCounts, (value, count) => ({
    value,
    label_zh: TREATMENT_DETAIL_ZH[value] || '',
    count,
  }));

  const clarityNotes = orderedFromList(Object.keys(CLARITY_NOTE_ZH), clarityNoteCounts, (value, count) => ({
    value,
    label_zh: CLARITY_NOTE_ZH[value] || '',
    count,
  }));

  const tradeColors = sortedByCount(tradeColorCounts).map((x) => ({
    ...x,
    label_zh: TRADE_COLOR_ZH[x.value] || '',
  }));

  const colorDescs = orderedFromList(Object.keys(COLOR_DESC_ZH), colorDescCounts, (value, count) => ({
    value,
    label_zh: COLOR_DESC_ZH[value] || value,
    count,
  }));

  const opticalEffects = orderedFromList(Object.keys(OPTICAL_EFFECT_ZH), opticalEffectCounts, (value, count) => ({
    value,
    label_zh: OPTICAL_EFFECT_ZH[value] || value,
    count,
  }));

  const origins = sortedByCount(originCounts);
  const originDetails = sortedByCount(originDetailCounts);
  const diamondPrimaries = sortedByCount(diamondPrimaryCounts).map((x) => ({
    ...x,
    label: DIAMOND_PRIMARY_ZH[x.value] || x.value,
  }));
  const diamondIntensities = orderedFromList(DIAMOND_INTENSITY_ORDER, diamondIntensityCounts, (value, count) => ({
    value,
    count,
  }));
  const diamondModifiers = sortedByCount(diamondModifierCounts).map((x) => ({
    ...x,
    label: x.value === 'None' ? '無輔色（純色）' : x.value,
  }));
  const diamondColorGrades = sortedByCount(diamondColorGradeCounts);
  const diamondClarities = orderedFromList(CLARITY_ORDER, diamondClarityCounts, (value, count) => ({
    value,
    count,
  }));
  const diamondTypes = sortedByCount(diamondTypeCounts);
  const cutShapes = sortedByCount(cutShapeCounts);

  const branded = [];
  if (brandedCount > 0) {
    branded.push({ value: 'branded', label: '僅有品牌（Cartier / VCA / HW / Bulgari / Graff…）', count: brandedCount });
  }
  if (unbrandedCount > 0) {
    branded.push({ value: 'unbranded', label: '僅無品牌珠寶／裸石', count: unbrandedCount });
  }

  return {
    houses,
    years,
    labs,
    labTiers,
    treatments,
    clarityNotes,
    tradeColors,
    colorDescs,
    opticalEffects,
    origins,
    originDetails,
    diamondPrimaries,
    diamondIntensities,
    diamondModifiers,
    diamondColorGrades,
    diamondClarities,
    diamondTypes,
    cutShapes,
    branded,
  };
}

function populateSelectOptions() {
  const source = getActiveSourceRecords();
  const filterCtx = parseFilterContext(state.filters);
  const facets = computeFacetsFromRecords(source, filterCtx);

  const setOpts = (selectEl, filterKey, firstLabel, items, formatLabel, wrapId = null) => {
    if (!selectEl) return;
    if (wrapId) {
      const wrapEl = $(wrapId);
      if (wrapEl) {
        const hasData = items.length > 0 || Boolean(state.filters[filterKey]);
        wrapEl.classList.toggle('hidden', !hasData);
      }
    }
    const prev = state.filters[filterKey] !== undefined ? String(state.filters[filterKey]) : selectEl.value;
    const opts = [`<option value="">${escapeHtml(firstLabel)}</option>`];
    for (const item of items) {
      opts.push(`<option value="${escapeHtml(item.value)}">${escapeHtml(formatLabel(item))}</option>`);
    }
    selectEl.innerHTML = opts.join('');
    if (prev && [...selectEl.options].some((o) => o.value === prev)) {
      selectEl.value = prev;
    } else {
      selectEl.value = '';
      if (filterKey && state.filters[filterKey]) {
        state.filters[filterKey] = '';
      }
    }
  };

  const labAllLabel =
    facets.labs.length > 0 && facets.labs.length < 8
      ? `全部國際證書（${facets.labs.length} 家）`
      : '全部 8 大國際證書';

  setOpts($('fHouse'), 'house', '全部拍賣行', facets.houses, (x) => `${x.label}（${fmtInt(x.count)}）`);
  setOpts($('fYear'), 'year', '全部年份（2022–2026）', facets.years, (x) => `${x.value} 年（${fmtInt(x.count)}）`);
  setOpts($('fLab'), 'lab', labAllLabel, facets.labs, (x) => `${x.value}（${fmtInt(x.count)}）`);
  setOpts(
    $('fLabTier'),
    'labTier',
    '全部層級',
    facets.labTiers,
    (x) => `${x.label}（${fmtInt(x.count)}）`,
    'wrapLabTier'
  );
  setOpts(
    $('fTreatment'),
    'treatment',
    '全部優化處理細分',
    facets.treatments,
    (x) => (x.label_zh ? `${x.label_zh}（${fmtInt(x.count)}）` : `${x.value}（${fmtInt(x.count)}）`)
  );
  setOpts(
    $('fClarityNote'),
    'clarityNote',
    '全部淨度優化',
    facets.clarityNotes,
    (x) => (x.label_zh ? `${x.label_zh}（${fmtInt(x.count)}）` : `${x.value}（${fmtInt(x.count)}）`),
    'wrapClarityNote'
  );
  setOpts(
    $('fTradeColor'),
    'tradeColor',
    '全部商業色級',
    facets.tradeColors,
    (x) => `${x.label_zh ? `${x.label_zh} ` : ''}${x.value}（${fmtInt(x.count)}）`,
    'wrapTradeColor'
  );
  setOpts(
    $('fColorDesc'),
    'colorDesc',
    '全部形容詞',
    facets.colorDescs,
    (x) => `${x.label_zh}（${fmtInt(x.count)}）`,
    'wrapColorDesc'
  );
  setOpts(
    $('fOpticalEffect'),
    'opticalEffect',
    '全部效應',
    facets.opticalEffects,
    (x) => `${x.label_zh}（${fmtInt(x.count)}）`,
    'wrapOpticalEffect'
  );
  setOpts($('fOrigin'), 'origin', '全部產地', facets.origins, (x) => {
    const zh = ORIGIN_ZH[x.value];
    return `${zh ? `${zh} (${x.value})` : x.value}（${fmtInt(x.count)}）`;
  });
  setOpts(
    $('fOriginDetail'),
    'originDetail',
    '全部細部礦區',
    facets.originDetails,
    (x) => `${x.value}（${fmtInt(x.count)}）`,
    'wrapOriginDetail'
  );
  setOpts(
    $('fDiamondPrimary'),
    'diamondPrimary',
    '全部主色',
    facets.diamondPrimaries,
    (x) => `${x.label}（${fmtInt(x.count)}）`,
    'wrapDiamondPrimary'
  );
  setOpts(
    $('fDiamondIntensity'),
    'diamondIntensity',
    '全部等級',
    facets.diamondIntensities,
    (x) => `${x.value}（${fmtInt(x.count)}）`,
    'wrapDiamondIntensity'
  );
  setOpts(
    $('fDiamondModifier'),
    'diamondModifier',
    '全部輔色',
    facets.diamondModifiers,
    (x) => `${x.label}（${fmtInt(x.count)}）`,
    'wrapDiamondModifier'
  );
  setOpts(
    $('fDiamondColorGrade'),
    'diamondColorGrade',
    '全部彩鑽色級',
    facets.diamondColorGrades,
    (x) => `${x.value}（${fmtInt(x.count)}）`,
    'wrapDiamondColorGrade'
  );
  setOpts(
    $('fDiamondClarity'),
    'diamondClarity',
    '全部淨度',
    facets.diamondClarities,
    (x) => `${x.value}（${fmtInt(x.count)}）`,
    'wrapDiamondClarity'
  );
  setOpts(
    $('fDiamondType'),
    'diamondType',
    '全部 Type',
    facets.diamondTypes,
    (x) => `${x.value}（${fmtInt(x.count)}）`,
    'wrapDiamondType'
  );
  setOpts(
    $('fCutShape'),
    'cutShape',
    '全部切工',
    facets.cutShapes,
    (x) => `${x.value}（${fmtInt(x.count)}）`,
    'wrapCutShape'
  );
  setOpts(
    $('fBranded'),
    'branded',
    '全部（含品牌與無品牌）',
    facets.branded,
    (x) => `${x.label}（${fmtInt(x.count)}）`
  );
}

function updateActiveFilterBadge() {
  const f = state.filters;
  let active = 0;
  if (f.keyword.trim()) active += 1;
  if (f.house) active += 1;
  if (f.year) active += 1;
  if (f.lab) active += 1;
  if (f.labGroup && f.labGroup !== 'all') active += 1;
  if (f.labTier) active += 1;
  if (f.multiCertOnly) active += 1;
  if (f.treatment) active += 1;
  if (f.clarityNote) active += 1;
  if (f.tradeColor) active += 1;
  if (f.colorDesc) active += 1;
  if (f.opticalEffect) active += 1;
  if (f.origin) active += 1;
  if (f.originDetail) active += 1;
  if (f.diamondPrimary) active += 1;
  if (f.diamondIntensity) active += 1;
  if (f.diamondModifier) active += 1;
  if (f.diamondColorGrade) active += 1;
  if (f.diamondClarity) active += 1;
  if (f.diamondType) active += 1;
  if (f.cutShape) active += 1;
  if (f.branded) active += 1;
  if (f.caratMin !== '' || f.caratMax !== '') active += 1;
  if (f.appendixOnly) active += 1;
  if (f.structs.has('multi') || f.structs.has('pair') || !f.structs.has('single')) active += 1;
  $('activeFilterBadge').textContent = active > 0 ? `已啟用 ${active} 項` : '預設';
  const isDia = state.activeCategory === 'colored_diamond';
  const moreActive = [
    f.colorDesc,
    f.opticalEffect,
    f.clarityNote,
    f.originDetail,
    isDia ? f.origin : '',
    isDia ? f.cutShape : '',
    isDia ? f.branded : '',
    isDia ? f.diamondColorGrade : '',
    isDia ? '' : f.diamondPrimary,
    isDia ? '' : f.diamondIntensity,
    isDia ? '' : f.diamondModifier,
    isDia ? '' : f.diamondColorGrade,
    isDia ? '' : f.diamondClarity,
    isDia ? '' : f.diamondType,
    f.labTier,
    f.keyword.trim(),
    f.house,
    f.year,
    f.lab,
  ].filter(Boolean).length;
  const moreBadge = $('moreFilterBadge');
  if (moreBadge) {
    moreBadge.textContent = String(moreActive);
    moreBadge.classList.toggle('hidden', moreActive === 0);
  }
  const tbReset = $('btnResetFiltersToolbar');
  if (tbReset) {
    tbReset.textContent = active > 0 ? `重設篩選 (${active})` : '重設篩選';
    tbReset.classList.toggle('btn-reset-active', active > 0);
  }
}

function renderKpis() {
  const s = state.lastStats;
  if (!s) return;

  $('kpiCount').textContent = `${fmtInt(s.totalFiltered)} 件`;
  $('kpiCountSub').textContent = `單石／成對有效計價 ${fmtInt(s.eligibleCount)} 件（排除 multi ${fmtInt(
    s.multiExcluded
  )} 件、無克拉 ${fmtInt(s.noCaratExcluded)} 件）`;

  $('kpiMedianPpc').textContent = s.medianRealizedPpc ? `${fmtTwd(s.medianRealizedPpc)} / ct` : '—';
  $('kpiMedianPpcSub').textContent = s.medianHammerPpc
    ? `落槌中位數：${fmtTwd(s.medianHammerPpc)} / ct`
    : '落槌中位數：—';

  $('kpiAvgPpc').textContent = s.avgRealizedPpc ? `${fmtTwd(s.avgRealizedPpc)} / ct` : '—';
  $('kpiAvgPpcSub').textContent = s.avgHammerPpc ? `落槌平均：${fmtTwd(s.avgHammerPpc)} / ct` : '落槌平均：—';

  if (s.maxRec && s.minRec) {
    $('kpiMaxPpc').textContent = `${fmtTwdShort(s.maxRec.price_per_carat_realized_twd)} / ct`;
    $('kpiMinPpcSub').innerHTML = `最高：<button type="button" class="kpi-link-btn" data-open-detail="${escapeHtml(
      s.maxRec.id
    )}">${escapeHtml(s.maxRec.carat_weight?.toFixed(2) || '')}ct ${escapeHtml(
      s.maxRec.gem_category_zh
    )}</button>　｜　最低：<button type="button" class="kpi-link-btn" data-open-detail="${escapeHtml(
      s.minRec.id
    )}">${fmtTwdShort(s.minRec.price_per_carat_realized_twd)} / ct</button>`;
  } else {
    $('kpiMaxPpc').textContent = '—';
    $('kpiMinPpcSub').textContent = '最低：—';
  }
}

function renderDistribution() {
  const s = state.lastStats;
  const tbody = $('distTableBody');
  if (!s || !s.buckets) {
    tbody.innerHTML = '<tr><td colspan="6" class="panel-sub">尚無資料</td></tr>';
    return;
  }

  const isHammer = state.distMode === 'hammer';
  const medKey = isHammer ? 'median_hammer' : 'median_realized';
  const avgKey = isHammer ? 'avg_hammer' : 'avg_realized';
  const minKey = isHammer ? 'min_hammer' : 'min_realized';
  const maxKey = isHammer ? 'max_hammer' : 'max_realized';

  const maxMed = Math.max(0, ...s.buckets.map((b) => b[medKey] || 0));

  tbody.innerHTML = s.buckets
    .map((b) => {
      const pct = maxMed > 0 && b[medKey] ? Math.max(2, Math.round((b[medKey] / maxMed) * 100)) : 0;
      const rangeText = b.count > 0 ? `${fmtTwdShort(b[minKey])} – ${fmtTwdShort(b[maxKey])}` : '—';
      const clickable = b.count > 0 ? ` class="dist-clickable" data-bucket-key="${escapeHtml(b.key)}" title="點擊篩選 ${escapeHtml(b.label)}"` : '';
      return `<tr${clickable}>
        <td><strong>${escapeHtml(b.label)}</strong></td>
        <td class="num-right">${fmtInt(b.count)}</td>
        <td class="num-right"><strong>${b[medKey] ? fmtTwd(b[medKey]) : '—'}</strong></td>
        <td class="num-right">${b[avgKey] ? fmtTwd(b[avgKey]) : '—'}</td>
        <td class="num-right">${rangeText}</td>
        <td class="dist-bar-cell">
          <div class="dist-bar-track"><div class="dist-bar-fill" style="width:${pct}%"></div></div>
        </td>
      </tr>`;
    })
    .join('');
}

function renderLabTierComparison() {
  const tbody = $('labTierTableBody');
  if (!tbody) return;
  const isHammer = state.distMode === 'hammer';
  const ppcField = isHammer ? 'price_per_carat_hammer_twd' : 'price_per_carat_realized_twd';

  const valid = state.filteredRecords.filter(
    (r) => !r.exclude_from_single_stats && Number.isFinite(Number(r[ppcField])) && Number(r[ppcField]) > 0
  );

  const rows = [];
  for (const tier of LAB_TIER_ORDER) {
    const vals = valid
      .filter((r) => r.lab_tier === tier)
      .map((r) => Number(r[ppcField]))
      .sort((a, b) => a - b);
    if (vals.length === 0) continue;
    rows.push({
      tier,
      label: LAB_TIER_META[tier]?.label || tier,
      cls: LAB_TIER_META[tier]?.cls || 'badge',
      count: vals.length,
      median: calcMedian(vals),
      avg: calcAvg(vals),
      min: vals[0],
      max: vals[vals.length - 1],
    });
  }

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="panel-sub">目前篩選無可統計之單石／成對每克拉資料</td></tr>';
    return;
  }

  const maxMed = Math.max(0, ...rows.map((r) => r.median || 0));
  tbody.innerHTML = rows
    .map((r) => {
      const pct = maxMed > 0 && r.median ? Math.max(2, Math.round((r.median / maxMed) * 100)) : 0;
      const rangeText = `${fmtTwdShort(r.min)} – ${fmtTwdShort(r.max)}`;
      return `<tr class="dist-clickable" data-lab-tier-row="${escapeHtml(r.tier)}" title="點擊篩選「${escapeHtml(r.label)}」">
        <td><span class="${r.cls}">${escapeHtml(r.label)}</span></td>
        <td class="num-right">${fmtInt(r.count)}</td>
        <td class="num-right"><strong>${fmtTwd(r.median)}</strong></td>
        <td class="num-right">${fmtTwd(r.avg)}</td>
        <td class="num-right">${rangeText}</td>
        <td class="dist-bar-cell">
          <div class="dist-bar-track"><div class="dist-bar-fill" style="width:${pct}%"></div></div>
        </td>
      </tr>`;
    })
    .join('');
}

function buildTreatmentBadge(rec) {
  if (!rec.treatment && !rec.treatment_detail) return '<span class="badge">處理未載</span>';
  const detail = rec.treatment_detail;
  const label = detail && TREATMENT_DETAIL_ZH[detail]
    ? TREATMENT_DETAIL_ZH[detail]
    : rec.treatment_zh
      ? `${rec.treatment_zh} ${rec.treatment}`
      : rec.treatment || detail;
  const isNatural = ['No Heat', 'No Oil', 'Natural Color'].includes(detail || rec.treatment);
  const isTreated =
    ['Heated', 'Moderate Oil', 'Significant Oil', 'Treated Color'].includes(rec.treatment) ||
    String(detail || '').startsWith('H(') ||
    detail === 'Mixed (No Heat + Heated)';
  const cls = isNatural ? 'badge badge-success' : isTreated ? 'badge badge-warn' : 'badge';
  const main = `<span class="${cls}">${escapeHtml(label)}</span>`;
  if (rec.clarity_note) {
    const cLabel = rec.clarity_note_zh || rec.clarity_note;
    const cCls = rec.clarity_note === 'No Clarity Enhancement' ? 'badge badge-success' : 'badge badge-info';
    return `${main} <span class="${cCls}">${escapeHtml(cLabel)}</span>`;
  }
  return main;
}

function buildCertBadges(rec) {
  if (!Array.isArray(rec.certificates) || rec.certificates.length === 0) return '';
  const badges = [];
  if (rec.cert_count_label) {
    badges.push(`<span class="badge badge-cert-multi">${escapeHtml(rec.cert_count_label)}</span>`);
  }
  const tierMeta = LAB_TIER_META[rec.lab_tier];
  if (tierMeta && ['swiss_appendix', 'swiss_trade', 'swiss_std', 'grs_trade', 'grs_std'].includes(rec.lab_tier)) {
    badges.push(`<span class="${tierMeta.cls}" title="${escapeHtml(tierMeta.label)}">${escapeHtml(tierMeta.short)}</span>`);
  }
  for (const c of rec.certificates) {
    const numPart = c.report_number ? ` #${c.report_number}` : '';
    const yrPart = c.report_year ? ` (${c.report_year})` : '';
    const appPart = c.has_appendix ? ` ★${c.appendix_type || 'Appendix'}` : '';
    const cls = c.has_appendix ? 'badge badge-info' : 'badge';
    badges.push(`<span class="${cls}">${escapeHtml(`${c.lab}${numPart}${yrPart}${appPart}`)}</span>`);
  }
  return badges.join('');
}

function buildColorLabel(rec) {
  const parts = [];
  if (rec.diamond_color_grade) {
    let cd = rec.diamond_color_grade;
    if (rec.diamond_clarity) cd += `・${rec.diamond_clarity}`;
    if (rec.diamond_type) cd += `・${rec.diamond_type}`;
    parts.push(`<span class="badge badge-dark">${escapeHtml(cd)}</span>`);
  } else if (rec.color) {
    parts.push(`<span class="badge">${escapeHtml(rec.color)}</span>`);
  }
  if (rec.trade_color) {
    const zh = TRADE_COLOR_ZH[rec.trade_color];
    parts.push(
      `<span class="badge badge-danger">${escapeHtml(zh ? `${zh} ${rec.trade_color}` : rec.trade_color)}</span>`
    );
  }
  if (rec.color_desc && !(rec.trade_color && rec.trade_color.includes(rec.color_desc))) {
    parts.push(`<span class="badge badge-info">${escapeHtml(COLOR_DESC_ZH[rec.color_desc] || rec.color_desc)}</span>`);
  }
  if (rec.optical_effect) {
    parts.push(`<span class="badge badge-cert-multi">${escapeHtml(OPTICAL_EFFECT_ZH[rec.optical_effect] || rec.optical_effect)}</span>`);
  }
  return parts.join('');
}

function buildCaratSummary(rec) {
  if (!rec.carat_weight) return '克拉未標示';
  if (rec.setting_structure === 'pair') {
    const singlePart = rec.single_stone_carat ? `（單顆約 ${rec.single_stone_carat.toFixed(2)} ct）` : '';
    return `總重 ${rec.carat_weight.toFixed(2)} ct${singlePart}`;
  }
  if (rec.setting_structure === 'multi') {
    return `總重 ${rec.carat_weight.toFixed(2)} ct（多顆不計入單石均價）`;
  }
  return `${rec.carat_weight.toFixed(2)} ct`;
}

function buildHammerSourceBadge(rec) {
  if (rec.hammer_price_source === 'reported') {
    return '<span class="badge badge-success" title="拍賣行官方公開之實值落槌價">落槌：官網實值 (reported)</span>';
  }
  const sched = rec.commission_schedule ? `套用費率時期：${rec.commission_schedule}` : '依當期累進買家佣金表精準反推';
  return `<span class="badge" title="${escapeHtml(sched)}">落槌：佣金表反推 (estimated)</span>`;
}

function renderResults() {
  const records = state.filteredRecords;
  const total = records.length;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;

  const startIdx = (state.page - 1) * state.pageSize;
  const pageItems = records.slice(startIdx, startIdx + state.pageSize);

  const catObj = (state.manifest.gem_categories || []).find((g) => g.code === state.activeCategory);
  const catLabel = state.activeCategory === 'all' ? '全部 7 大彩寶' : catObj?.name_zh || state.activeCategory;
  $('resultSummary').textContent = `${catLabel}：共 ${fmtInt(total)} 筆符合（顯示第 ${
    total ? startIdx + 1 : 0
  }–${startIdx + pageItems.length} 筆）`;

  const stateMsg = $('stateMessage');
  const cardsEl = $('cardsContainer');
  const tableWrapEl = $('tableContainer');

  if (total === 0) {
    stateMsg.textContent = '目前篩選條件下查無符合拍品，請放寬條件或點選「重設全部篩選條件」。';
    stateMsg.classList.remove('hidden');
    cardsEl.classList.add('hidden');
    tableWrapEl.classList.add('hidden');
    $('paginationBar').innerHTML = '';
    return;
  }

  stateMsg.classList.add('hidden');

  if (state.view === 'table') {
    cardsEl.classList.add('hidden');
    tableWrapEl.classList.remove('hidden');
    renderTableRows(pageItems);
  } else {
    tableWrapEl.classList.add('hidden');
    cardsEl.classList.remove('hidden');
    renderCards(pageItems);
  }

  renderPagination(totalPages);
}

function renderCards(items) {
  const html = items
    .map((r) => {
      const imgUrl = sanitizeUrl(r.image_url);
      const lotUrl = sanitizeUrl(r.lot_url);
      const structLabel = STRUCT_ZH[r.setting_structure] || r.setting_structure;
      const ppcRealized = r.price_per_carat_realized_twd ? `${fmtTwd(r.price_per_carat_realized_twd)} / ct` : '—';
      const ppcHammer = r.price_per_carat_hammer_twd ? `${fmtTwd(r.price_per_carat_hammer_twd)} / ct` : '—';

      return `<article class="lot-card${r.brand_signed ? ' lot-card-branded' : ''}" data-record-id="${escapeHtml(r.id)}">
        <div class="lot-img-box" data-open-lightbox="${escapeHtml(r.id)}" role="button" tabindex="0" aria-label="放大檢視 ${escapeHtml(r.title)} 圖片">
          ${
            imgUrl
              ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(r.title)}" loading="lazy" decoding="async" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><div class="lot-img-fallback" style="display:none;">圖片無法載入</div>`
              : '<div class="lot-img-fallback">暫無拍品圖片</div>'
          }
          <span class="img-pill-tl">${escapeHtml(r.auction_house_name)}</span>
          <span class="img-pill-tr">${escapeHtml(r.gem_category_zh)}・${escapeHtml(structLabel)}</span>
          ${imgUrl ? '<span class="img-zoom-hint">點擊放大</span>' : ''}
        </div>
        <div class="lot-body">
          <div class="lot-meta-top">
            <span>${escapeHtml(r.sale_date)}・${escapeHtml(r.sale_location || '—')}${
        r.lot_number ? `・Lot ${escapeHtml(r.lot_number)}` : ''
      }</span>
            ${r.brand_signed ? `<span class="badge badge-brand">★ 品牌：${escapeHtml(r.brand_signed)}</span>` : ''}
          </div>
          <h3 class="lot-title" data-open-detail="${escapeHtml(r.id)}">${escapeHtml(r.title)}${
        r.price_per_carat_realized_twd
          ? ` <span class="badge badge-ppc">克拉價 ${fmtTwd(r.price_per_carat_realized_twd)} / ct</span>`
          : ''
      }</h3>
          <div class="lot-badges">
            <span class="badge badge-dark">${escapeHtml(buildCaratSummary(r))}</span>
            ${buildColorLabel(r)}
            <span class="badge">${escapeHtml(fmtOriginLabel(r.origin, r.origin_detail))}</span>
            ${buildTreatmentBadge(r)}
          </div>
          <div class="lot-certs-line">${buildCertBadges(r)}</div>

          <div class="price-matrix">
            <div class="price-hero-row">
              <span class="price-hero-main">${fmtTwd(r.realized_price_twd)}</span>
              <span class="price-hero-ppc">${
                r.price_per_carat_realized_twd ? `${fmtTwdShort(r.price_per_carat_realized_twd)}/ct` : '無單價'
              }</span>
            </div>
            <div class="price-tracks-grid">
              <div class="price-track-item">
                <span class="price-track-label">原幣成交價（含佣）</span>
                <span class="price-track-val">${escapeHtml(fmtOrig(r.currency, r.realized_price_orig))}</span>
              </div>
              <div class="price-track-item">
                <span class="price-track-label">原幣落槌價</span>
                <span class="price-track-val">${escapeHtml(fmtOrig(r.currency, r.hammer_price_orig))}</span>
              </div>
              <div class="price-track-item">
                <span class="price-track-label">台幣成交價（含佣）</span>
                <span class="price-track-val">${fmtTwd(r.realized_price_twd)}</span>
              </div>
              <div class="price-track-item">
                <span class="price-track-label">台幣落槌價</span>
                <span class="price-track-val">${fmtTwd(r.hammer_price_twd)}</span>
              </div>
              <div class="price-track-item">
                <span class="price-track-label">每克拉台幣（含佣）</span>
                <span class="price-track-val">${ppcRealized}</span>
              </div>
              <div class="price-track-item">
                <span class="price-track-label">每克拉台幣（落槌）</span>
                <span class="price-track-val">${ppcHammer}</span>
              </div>
            </div>
            <div class="price-source-row">
              ${buildHammerSourceBadge(r)}
            </div>
            <div class="lot-actions">
              <button type="button" class="btn-outline" data-open-detail="${escapeHtml(r.id)}">拍品詳情</button>
              ${
                lotUrl
                  ? `<a class="btn-primary" href="${escapeHtml(lotUrl)}" target="_blank" rel="noopener noreferrer">拍賣行原頁 ↗</a>`
                  : '<button type="button" class="btn-primary" disabled>無原頁連結</button>'
              }
            </div>
          </div>
        </div>
      </article>`;
    })
    .join('');

  $('cardsContainer').innerHTML = html;
}

function renderTableRows(items) {
  const rowsHtml = items
    .map((r) => {
      const imgUrl = sanitizeUrl(r.image_url);
      const lotUrl = sanitizeUrl(r.lot_url);
      const structLabel = STRUCT_ZH[r.setting_structure] || r.setting_structure;
      const ppcR = r.price_per_carat_realized_twd ? fmtTwd(r.price_per_carat_realized_twd) : '—';
      const ppcH = r.price_per_carat_hammer_twd ? fmtTwd(r.price_per_carat_hammer_twd) : '—';

      return `<tr${r.brand_signed ? ' class="tr-branded"' : ''}>
        <td>
          <div class="tbl-item-cell">
            ${
              imgUrl
                ? `<img class="tbl-thumb" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(r.title)}" loading="lazy" data-open-lightbox="${escapeHtml(r.id)}" title="點擊放大主圖" />`
                : '<div class="tbl-thumb" style="display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--muted);">無圖</div>'
            }
            <div>
              ${
                r.brand_signed
                  ? `<div style="margin-bottom:4px;"><span class="badge badge-brand">★ 品牌：${escapeHtml(r.brand_signed)}</span></div>`
                  : ''
              }
              <div class="tbl-title" data-open-detail="${escapeHtml(r.id)}">${escapeHtml(r.title)}${
        r.price_per_carat_realized_twd
          ? ` <span class="badge badge-ppc">克拉價 ${fmtTwd(r.price_per_carat_realized_twd)} / ct</span>`
          : ''
      }</div>
              <div class="tbl-sub">
                <strong>${escapeHtml(r.auction_house_name)}</strong>・${escapeHtml(r.sale_location || '—')}・${escapeHtml(
        r.sale_date
      )}${r.lot_number ? `・Lot ${escapeHtml(r.lot_number)}` : ''}
              </div>
            </div>
          </div>
        </td>
        <td>
          <div class="lot-badges" style="margin-bottom:4px;">
            <span class="badge">${escapeHtml(r.gem_category_zh)}</span>
            <span class="badge badge-dark">${escapeHtml(fmtCarat(r.carat_weight))}</span>
            <span class="badge">${escapeHtml(structLabel)}</span>
          </div>
          ${
            r.setting_structure === 'pair' && r.single_stone_carat
              ? `<div class="tbl-sub">單顆約 ${r.single_stone_carat.toFixed(2)} ct</div>`
              : ''
          }
          <div class="lot-badges" style="margin-top:4px;">${buildColorLabel(r)}</div>
        </td>
        <td>
          <div style="font-weight:600;">${escapeHtml(fmtOriginLabel(r.origin, r.origin_detail))}</div>
          <div style="margin-top:4px;">${buildTreatmentBadge(r)}</div>
        </td>
        <td class="tbl-price-cell">
          <div class="tbl-price-main">含佣 ${ppcR}</div>
          <div class="tbl-price-sub">落槌 ${ppcH}</div>
          ${r.exclude_from_single_stats ? '<div class="tbl-sub">multi 不計入單石均價</div>' : ''}
        </td>
        <td class="tbl-price-cell">
          <div class="tbl-price-main" title="原幣成交價（含佣）">含佣 ${escapeHtml(
            fmtOrig(r.currency, r.realized_price_orig)
          )}</div>
          <div class="tbl-price-sub" title="原幣落槌價">落槌 ${escapeHtml(fmtOrig(r.currency, r.hammer_price_orig))}</div>
          <div style="margin-top:4px;">${buildHammerSourceBadge(r)}</div>
        </td>
        <td class="tbl-price-cell">
          <div class="tbl-price-main">含佣 ${fmtTwd(r.realized_price_twd)}</div>
          <div class="tbl-price-sub">落槌 ${fmtTwd(r.hammer_price_twd)}</div>
        </td>
        <td>
          <div class="lot-certs-line">${buildCertBadges(r)}</div>
        </td>
        <td>
          <div class="tbl-actions">
            <button type="button" class="btn-outline" data-open-detail="${escapeHtml(r.id)}">詳情</button>
            ${
              lotUrl
                ? `<a class="btn-primary" href="${escapeHtml(lotUrl)}" target="_blank" rel="noopener noreferrer">原頁 ↗</a>`
                : ''
            }
          </div>
        </td>
      </tr>`;
    })
    .join('');

  $('tableBody').innerHTML = rowsHtml;
}

function renderPagination(totalPages) {
  const nav = $('paginationBar');
  if (totalPages <= 1) {
    nav.innerHTML = '';
    return;
  }
  const p = state.page;
  nav.innerHTML = `
    <button type="button" class="btn-outline" data-page="1"${p <= 1 ? ' disabled' : ''}>« 首頁</button>
    <button type="button" class="btn-outline" data-page="${p - 1}"${p <= 1 ? ' disabled' : ''}>← 上一頁</button>
    <span class="page-info">第 <strong>${p}</strong> / ${totalPages} 頁</span>
    <button type="button" class="btn-outline" data-page="${p + 1}"${p >= totalPages ? ' disabled' : ''}>下一頁 →</button>
    <button type="button" class="btn-outline" data-page="${totalPages}"${p >= totalPages ? ' disabled' : ''}>末頁 »</button>
  `;
}

function renderMethodologySection() {
  const m = state.manifest;
  const cov = m.coverage_matrix || {};
  const years = ['2022', '2023', '2024', '2025', '2026'];

  let readySlots = 0;
  const covRows = Object.entries(cov)
    .map(([, info]) => {
      const cells = years
        .map((y) => {
          const cell = info.years?.[y] || { status: 'missing', count: 0, pending_count: 0 };
          if (cell.status === 'available') {
            readySlots += 1;
            return `<td class="cov-ok">${fmtInt(cell.count)}</td>`;
          }
          if (cell.status === 'partial_pending_login') {
            readySlots += 1;
            return `<td class="cov-pending">${fmtInt(cell.count)}<br/><small>待補 ${fmtInt(cell.pending_count)}</small></td>`;
          }
          if (cell.status === 'pending_login') {
            return `<td class="cov-pending">待登入補價<br/><small>${fmtInt(cell.pending_count)} 件</small></td>`;
          }
          if (cell.status === 'zero_qualified') {
            readySlots += 1;
            return '<td class="cov-miss">0（已掃）</td>';
          }
          return '<td class="cov-miss">待匯入</td>';
        })
        .join('');
      return `<tr><td>${escapeHtml(info.name)}</td>${cells}<td><strong>${fmtInt(info.total_count)}</strong></td></tr>`;
    })
    .join('');

  $('coverageTableBody').innerHTML = covRows;
  $('coverageSummaryBadge').textContent = `已完成 ${readySlots} / 25 個年份分片`;

  // 匯率資訊
  $('fxMetaText').textContent = `匯率來源：${m.fx_source || 'fallback'}｜更新時間：${fmtIsoDateTime(m.fx_updated_at)}`;
  const fxRates = m.fx_rates_to_twd || {};
  const tracked = ['USD', 'HKD', 'CHF', 'GBP', 'EUR', 'CNY', 'JPY'];
  $('fxGrid').innerHTML = tracked
    .filter((c) => fxRates[c])
    .map((c) => `<span class="fx-pill">1 ${c} = NT$ ${Number(fxRates[c]).toFixed(4)}</span>`)
    .join('');

  // 已知限制
  $('limitationsList').innerHTML = (m.known_limitations || [])
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join('');

  // 佣金表摘要
  const comm = m.commission_schedules || {};
  const commRows = Object.values(comm)
    .flatMap((h) =>
      (h.periods || []).map(
        (p) => `<tr>
          <td><strong>${escapeHtml(h.name)}</strong></td>
          <td>${escapeHtml(p.effective_from)} ～ ${escapeHtml(p.effective_to)}</td>
          <td>${escapeHtml(p.rates_pct.join(' / '))}</td>
        </tr>`
      )
    )
    .join('');

  $('commissionTableWrap').innerHTML = `<table class="dist-table">
    <thead><tr><th>拍賣行</th><th>生效期間</th><th>累進買家佣金費率</th></tr></thead>
    <tbody>${commRows}</tbody>
  </table>`;
}

// ---------------------------------------------------------------------------
// 拍品詳情 Modal 與全螢幕主圖燈箱
// ---------------------------------------------------------------------------
async function openDetailModal(recordId) {
  const rec = state.recordById.get(recordId);
  if (!rec) return;

  const modal = $('detailModal');
  $('detailModalTitle').textContent = rec.title;
  $('detailModalSub').textContent = `${rec.auction_house_name}｜${rec.sale_title || ''}｜${rec.sale_location || '—'}｜${
    rec.sale_date
  }${rec.lot_number ? `｜Lot ${rec.lot_number}` : ''}`;

  const imgUrl = sanitizeUrl(rec.image_url);
  const lotUrl = sanitizeUrl(rec.lot_url);

  $('detailModalBody').innerHTML = `
    <div class="modal-grid">
      <div>
        ${
          imgUrl
            ? `<img id="modalMainImg" class="modal-main-img" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(
                rec.title
              )}" data-open-lightbox="${escapeHtml(rec.id)}" title="點擊全螢幕放大" />`
            : '<div class="state-box" style="padding:36px 12px;">暫無拍品圖片</div>'
        }
        <div class="modal-thumbs" id="modalThumbs"></div>
        <div style="margin-top:12px;display:flex;flex-direction:column;gap:8px;">
          ${
            lotUrl
              ? `<a class="btn-primary" href="${escapeHtml(lotUrl)}" target="_blank" rel="noopener noreferrer">到拍賣行原頁面檢視 ↗</a>`
              : ''
          }
          ${
            imgUrl
              ? `<button type="button" class="btn-outline" data-open-lightbox="${escapeHtml(rec.id)}">全螢幕燈箱放大主圖</button>`
              : ''
          }
        </div>
      </div>

      <div>
        <div class="price-tracks-grid" style="margin-bottom:12px;">
          <div class="price-track-item">
            <span class="price-track-label">原幣成交價（含佣）</span>
            <span class="price-track-val">${escapeHtml(fmtOrig(rec.currency, rec.realized_price_orig))}</span>
          </div>
          <div class="price-track-item">
            <span class="price-track-label">原幣落槌價</span>
            <span class="price-track-val">${escapeHtml(fmtOrig(rec.currency, rec.hammer_price_orig))}</span>
          </div>
          <div class="price-track-item">
            <span class="price-track-label">台幣成交價（含佣）</span>
            <span class="price-track-val">${fmtTwd(rec.realized_price_twd)}</span>
          </div>
          <div class="price-track-item">
            <span class="price-track-label">台幣落槌價</span>
            <span class="price-track-val">${fmtTwd(rec.hammer_price_twd)}</span>
          </div>
          <div class="price-track-item">
            <span class="price-track-label">每克拉台幣（含佣）</span>
            <span class="price-track-val">${
              rec.price_per_carat_realized_twd ? `${fmtTwd(rec.price_per_carat_realized_twd)} / ct` : '—'
            }</span>
          </div>
          <div class="price-track-item">
            <span class="price-track-label">每克拉台幣（落槌）</span>
            <span class="price-track-val">${
              rec.price_per_carat_hammer_twd ? `${fmtTwd(rec.price_per_carat_hammer_twd)} / ct` : '—'
            }</span>
          </div>
        </div>

        <div style="margin-bottom:12px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
          ${buildHammerSourceBadge(rec)}
          <span class="badge">買家佣金差額：${escapeHtml(fmtOrig(rec.currency, rec.buyer_premium_orig))}</span>
          ${rec.commission_schedule ? `<span class="badge">費率時期：${escapeHtml(rec.commission_schedule)}</span>` : ''}
        </div>

        <div class="spec-grid">
          <div class="spec-row"><div class="spec-k">寶石分類</div><div class="spec-v">${escapeHtml(
            rec.gem_category_zh
          )} (${escapeHtml(rec.gem_category)})</div></div>
          <div class="spec-row"><div class="spec-k">珠寶品項 ／ 結構</div><div class="spec-v">${escapeHtml(
            rec.jewelry_type || '—'
          )} ／ ${escapeHtml(STRUCT_ZH[rec.setting_structure] || rec.setting_structure)}</div></div>
          <div class="spec-row"><div class="spec-k">克拉重量</div><div class="spec-v">${escapeHtml(
            buildCaratSummary(rec)
          )}${rec.stone_weights_ct.length > 1 ? ` [${rec.stone_weights_ct.join(' + ')} ct]` : ''}</div></div>
          <div class="spec-row"><div class="spec-k">切工形狀</div><div class="spec-v">${escapeHtml(
            rec.cut_shape || '未標示'
          )}</div></div>
          <div class="spec-row"><div class="spec-k">顏色 ／ 彩鑽色級</div><div class="spec-v">${escapeHtml(
            rec.diamond_color_grade || rec.color || '未標示'
          )}${rec.diamond_clarity ? `・${escapeHtml(rec.diamond_clarity)}` : ''}${
    rec.diamond_type ? `・${escapeHtml(rec.diamond_type)}` : ''
  }</div></div>
          <div class="spec-row"><div class="spec-k">商業色名</div><div class="spec-v">${
            rec.trade_color
              ? escapeHtml(
                  TRADE_COLOR_ZH[rec.trade_color]
                    ? `${TRADE_COLOR_ZH[rec.trade_color]} (${rec.trade_color})`
                    : rec.trade_color
                )
              : '—'
          }</div></div>
          <div class="spec-row"><div class="spec-k">產地</div><div class="spec-v">${escapeHtml(
            fmtOriginLabel(rec.origin, rec.origin_detail)
          )}</div></div>
          <div class="spec-row"><div class="spec-k">優化處理</div><div class="spec-v">${
            rec.treatment ? escapeHtml(`${rec.treatment_zh || ''} (${rec.treatment})`.trim()) : '未標示'
          }</div></div>
          <div class="spec-row"><div class="spec-k">品牌</div><div class="spec-v">${
            rec.brand_signed
              ? `<span class="badge badge-brand">★ ${escapeHtml(rec.brand_signed)}</span>`
              : '無品牌'
          }</div></div>
          <div class="spec-row"><div class="spec-k">原幣估價區間</div><div class="spec-v">${
            rec.estimate_low_orig || rec.estimate_high_orig
              ? `${escapeHtml(fmtOrig(rec.currency, rec.estimate_low_orig))} – ${escapeHtml(
                  fmtOrig(rec.currency, rec.estimate_high_orig)
                )}`
              : '未公開'
          }</div></div>
        </div>

        <div style="margin-top:12px;">
          <div class="filter-label" style="margin-bottom:5px;">8 大國際鑑定證書明細</div>
          <div class="lot-certs-line">${buildCertBadges(rec)}</div>
        </div>

        <div class="modal-desc-box" id="modalDescBox">正在載入原廠圖錄完整描述...</div>
      </div>
    </div>
  `;

  modal.classList.add('open');
  document.body.style.overflow = 'hidden';

  try {
    const detail = await loadRecordDetail(rec);
    const descEl = $('modalDescBox');
    if (descEl) {
      descEl.textContent = detail.description || '（原廠圖錄未提供額外敘述）';
    }
    const thumbsEl = $('modalThumbs');
    if (thumbsEl && detail.image_urls.length > 1) {
      thumbsEl.innerHTML = detail.image_urls
        .map((u, i) => {
          const safe = sanitizeUrl(u);
          return safe
            ? `<img src="${escapeHtml(safe)}" alt="縮圖 ${i + 1}" class="${i === 0 ? 'active' : ''}" data-thumb-src="${escapeHtml(safe)}" />`
            : '';
        })
        .join('');
    }
  } catch (err) {
    const descEl = $('modalDescBox');
    if (descEl) descEl.textContent = `無法載入完整圖錄描述：${err.message}`;
  }
}

function closeDetailModal() {
  $('detailModal').classList.remove('open');
  if (!$('lightbox').classList.contains('open')) {
    document.body.style.overflow = '';
  }
}

async function openLightbox(recordId) {
  const rec = state.recordById.get(recordId);
  if (!rec) return;
  let imgs = rec.image_url ? [sanitizeUrl(rec.image_url)].filter(Boolean) : [];
  if (imgs.length === 0) return;

  state.lightbox = {
    images: imgs,
    index: 0,
    caption: `${rec.auction_house_name}｜${rec.title}（${fmtTwd(rec.realized_price_twd)}）`,
  };
  renderLightbox();
  $('lightbox').classList.add('open');
  document.body.style.overflow = 'hidden';

  // 背景按需補齊多圖
  try {
    const detail = await loadRecordDetail(rec);
    const fullImgs = detail.image_urls.map(sanitizeUrl).filter(Boolean);
    if (fullImgs.length > imgs.length && $('lightbox').classList.contains('open')) {
      state.lightbox.images = fullImgs;
      renderLightbox();
    }
  } catch {
    // 保留主圖即可
  }
}

function renderLightbox() {
  const lb = state.lightbox;
  $('lightboxCaption').textContent = lb.caption;
  $('lightboxImg').src = lb.images[lb.index] || '';
  $('lightboxCounter').textContent = `${lb.index + 1} / ${lb.images.length}`;
  $('lightboxNav').style.display = lb.images.length > 1 ? 'flex' : 'none';
}

function closeLightbox() {
  $('lightbox').classList.remove('open');
  if (!$('detailModal').classList.contains('open')) {
    document.body.style.overflow = '';
  }
}

// ---------------------------------------------------------------------------
// 匯出 Excel (.xlsx) 與離線 UTF-8 CSV 優雅降級
// ---------------------------------------------------------------------------
function buildExportRows(records) {
  return records.map((r) => ({
    拍品編號ID: r.id,
    拍賣行: r.auction_house_name,
    拍賣年份: r.auction_year,
    拍賣日期: r.sale_date,
    拍賣地點: r.sale_location || '',
    拍賣場次: r.sale_title || '',
    Lot編號: r.lot_number || '',
    拍品標題: r.title,
    寶石分類: r.gem_category_zh,
    珠寶品項: r.jewelry_type || '',
    結構: STRUCT_ZH[r.setting_structure] || r.setting_structure,
    排除單石均價: r.exclude_from_single_stats ? '是' : '否',
    總克拉重: r.carat_weight ?? '',
    單顆克拉重: r.single_stone_carat ?? '',
    切工: r.cut_shape || '',
    顏色或彩鑽色級: r.diamond_color_grade || r.color || '',
    彩鑽淨度: r.diamond_clarity || '',
    彩鑽Type: r.diamond_type || '',
    商業色名: r.trade_color || '',
    產地: r.origin || '',
    細部礦區: r.origin_detail || '',
    優化處理: r.treatment_zh ? `${r.treatment_zh} (${r.treatment})` : r.treatment || '',
    優化處理細分: r.treatment_detail_zh || r.treatment_detail || '',
    淨度優化備註: r.clarity_note_zh || r.clarity_note || '',
    客觀色調形容: r.color_desc || '',
    光學效應: r.optical_effect ? OPTICAL_EFFECT_ZH[r.optical_effect] || r.optical_effect : '',
    國際證書機構: r.certificate_labs.join(', '),
    證書家數: r.cert_count_label || (r.cert_lab_count === 1 ? '單證' : ''),
    證書層級: LAB_TIER_META[r.lab_tier]?.label || '',
    證書明細: r.certificates
      .map((c) => `${c.lab}${c.report_number ? ` #${c.report_number}` : ''}${c.report_year ? ` (${c.report_year})` : ''}${c.has_appendix ? ` [${c.appendix_type || 'Appendix'}]` : ''}`)
      .join(' ; '),
    含Appendix附信: r.has_appendix ? '是' : '否',
    品牌: r.brand_signed || '',
    計價幣別: r.currency,
    原幣估價低標: r.estimate_low_orig ?? '',
    原幣估價高標: r.estimate_high_orig ?? '',
    原幣落槌價: r.hammer_price_orig,
    原幣成交價含佣: r.realized_price_orig,
    落槌價來源: r.hammer_price_source === 'reported' ? '官網實值 (reported)' : '佣金表反推 (estimated)',
    套用佣金時期: r.commission_schedule || '',
    匯率對TWD: r.fx_rate_to_twd,
    台幣落槌價: r.hammer_price_twd,
    台幣成交價含佣: r.realized_price_twd,
    每克拉台幣落槌價: r.price_per_carat_hammer_twd ?? '',
    每克拉台幣成交價含佣: r.price_per_carat_realized_twd ?? '',
    主圖URL: r.image_url || '',
    拍賣行原頁面: r.lot_url || '',
  }));
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportFilteredData() {
  const records = state.filteredRecords;
  if (!records || records.length === 0) {
    showToast('目前無符合條件的拍品可供匯出。');
    return;
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const catSlug = state.activeCategory;
  const rows = buildExportRows(records);

  // 若 SheetJS (CDN) 載入成功，產生標準雙工作表 .xlsx
  if (typeof window.XLSX !== 'undefined' && window.XLSX?.utils) {
    try {
      const wb = window.XLSX.utils.book_new();
      const wsLots = window.XLSX.utils.json_to_sheet(rows);
      window.XLSX.utils.book_append_sheet(wb, wsLots, '拍品行情明細');

      const s = state.lastStats;
      const summaryRows = [
        { 項目: '篩選總件數', 數值: s.totalFiltered },
        { 項目: '單石／成對有效計價樣本數', 數值: s.eligibleCount },
        { 項目: '排除多顆套組 (multi) 件數', 數值: s.multiExcluded },
        { 項目: '排除無克拉件數', 數值: s.noCaratExcluded },
        { 項目: '每克拉台幣中位數（含佣）', 數值: s.medianRealizedPpc ?? '' },
        { 項目: '每克拉台幣平均（含佣）', 數值: s.avgRealizedPpc ?? '' },
        { 項目: '每克拉台幣中位數（落槌）', 數值: s.medianHammerPpc ?? '' },
        { 項目: '每克拉台幣平均（落槌）', 數值: s.avgHammerPpc ?? '' },
        { 項目: '匯率更新時間', 數值: state.manifest?.fx_updated_at || '' },
        { 項目: '', 數值: '' },
        ...s.buckets.map((b) => ({
          項目: `克拉級距 ${b.label}（件數 ${b.count}）— 每克拉含佣中位數 / 落槌中位數`,
          數值: b.count > 0 ? `${fmtTwd(b.median_realized)} / ${fmtTwd(b.median_hammer)}` : '—',
        })),
      ];
      const wsSum = window.XLSX.utils.json_to_sheet(summaryRows);
      window.XLSX.utils.book_append_sheet(wb, wsSum, '統計摘要');

      window.XLSX.writeFile(wb, `國際拍賣彩寶行情_${catSlug}_${stamp}.xlsx`);
      showToast(`已匯出 Excel（.xlsx），共 ${fmtInt(records.length)} 筆拍品＋統計摘要。`);
      return;
    } catch (err) {
      console.warn('XLSX export fallback to CSV:', err);
    }
  }

  // 離線優雅降級：純前端產生 UTF-8 BOM CSV（Excel 開啟繁中完全不亂碼）
  const headers = Object.keys(rows[0]);
  const csvEscape = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const csvLines = [headers.map(csvEscape).join(','), ...rows.map((row) => headers.map((h) => csvEscape(row[h])).join(','))];
  const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, `國際拍賣彩寶行情_${catSlug}_${stamp}.csv`);
  showToast(`目前為離線模式，已自動降級匯出 Excel 相容 UTF-8 CSV（共 ${fmtInt(records.length)} 筆）。`);
}

// ---------------------------------------------------------------------------
// 刷新循環與事件綁定
// ---------------------------------------------------------------------------
function syncCategoryFilterLayout() {
  const core = $('coreFilterGrid');
  const more = $('moreFilterGrid');
  if (!core || !more) return;

  const isDia = state.activeCategory === 'colored_diamond';
  const wTrade = $('wrapTradeColor');
  const wTreat = $('wrapTreatment');
  const wOrigin = $('wrapOrigin');
  const wCut = $('wrapCutShape');
  const wBrand = $('fBranded')?.closest('.filter-field');
  const wDiaPrimary = $('wrapDiamondPrimary');
  const wDiaIntensity = $('wrapDiamondIntensity');
  const wDiaModifier = $('wrapDiamondModifier');
  const wDiaColor = $('wrapDiamondColorGrade');
  const wDiaClarity = $('wrapDiamondClarity');
  const wDiaType = $('wrapDiamondType');
  const wOriginDetail = $('wrapOriginDetail');

  if (isDia) {
    // 彩色鑽石：核心欄顯示「主色 / 顏色等級 / 輔色 / 彩鑽淨度 / 彩鑽 Type」，隱藏優化處理，產地/切工/品牌/完整色級移至更多篩選
    if (wTreat) {
      wTreat.classList.add('hidden');
      if (state.filters.treatment) state.filters.treatment = '';
    }
    if (wDiaPrimary) core.appendChild(wDiaPrimary);
    if (wDiaIntensity) core.appendChild(wDiaIntensity);
    if (wDiaModifier) core.appendChild(wDiaModifier);
    if (wDiaClarity) core.appendChild(wDiaClarity);
    if (wDiaType) core.appendChild(wDiaType);

    if (wDiaColor) more.insertBefore(wDiaColor, more.firstChild);
    if (wCut) more.insertBefore(wCut, wOriginDetail || more.firstChild);
    if (wBrand) more.insertBefore(wBrand, wOriginDetail || more.firstChild);
    if (wOrigin) more.insertBefore(wOrigin, wOriginDetail || more.firstChild);
    if (wTrade) more.appendChild(wTrade);
  } else {
    // 一般彩寶：核心欄顯示「商業色級／變色組合／證書顏色 + 優化處理 + 產地 + 切工 + 品牌」
    const lblTrade = wTrade?.querySelector('label');
    if (lblTrade) {
      if (state.activeCategory === 'alexandrite') lblTrade.textContent = '變色組合（日→燈）';
      else if (state.activeCategory === 'paraiba') lblTrade.textContent = '證書顏色／色級';
      else if (state.activeCategory === 'emerald') lblTrade.textContent = '商業色級／GRS 顏色';
      else lblTrade.textContent = '商業色級';
    }
    const lblDesc = $('wrapColorDesc')?.querySelector('label');
    if (lblDesc) {
      lblDesc.textContent = state.activeCategory === 'alexandrite' ? '變色強度' : '客觀色調';
    }
    if (wTreat) wTreat.classList.remove('hidden');
    if (wTrade) core.appendChild(wTrade);
    if (wTreat) core.appendChild(wTreat);
    if (wOrigin) core.appendChild(wOrigin);
    if (wCut) core.appendChild(wCut);
    if (wBrand) core.appendChild(wBrand);

    if (wDiaPrimary) more.appendChild(wDiaPrimary);
    if (wDiaIntensity) more.appendChild(wDiaIntensity);
    if (wDiaModifier) more.appendChild(wDiaModifier);
    if (wDiaColor) more.appendChild(wDiaColor);
    if (wDiaClarity) more.appendChild(wDiaClarity);
    if (wDiaType) more.appendChild(wDiaType);
  }
}

function refreshAll() {
  syncCategoryFilterLayout();
  populateSelectOptions();
  updateActiveFilterBadge();
  applyFiltersAndSort();
  renderKpis();
  renderDistribution();
  renderLabTierComparison();
  renderResults();
}

function clearFilterStateAndUI() {
  state.filters = {
    keyword: '',
    house: '',
    year: '',
    lab: '',
    labGroup: 'all',
    labTier: '',
    multiCertOnly: false,
    treatment: '',
    clarityNote: '',
    tradeColor: '',
    colorDesc: '',
    opticalEffect: '',
    origin: '',
    originDetail: '',
    diamondPrimary: '',
    diamondIntensity: '',
    diamondModifier: '',
    diamondColorGrade: '',
    diamondClarity: '',
    diamondType: '',
    cutShape: '',
    branded: '',
    caratMin: '',
    caratMax: '',
    structs: new Set(['single']),
    appendixOnly: false,
  };
  $('fKeyword').value = '';
  $('fHouse').value = '';
  $('fYear').value = '';
  $('fLab').value = '';
  $('fLabTier').value = '';
  $('fTreatment').value = '';
  $('fClarityNote').value = '';
  $('fTradeColor').value = '';
  $('fColorDesc').value = '';
  $('fOpticalEffect').value = '';
  $('fOrigin').value = '';
  $('fOriginDetail').value = '';
  $('fDiamondPrimary').value = '';
  $('fDiamondIntensity').value = '';
  $('fDiamondModifier').value = '';
  $('fDiamondColorGrade').value = '';
  $('fDiamondClarity').value = '';
  $('fDiamondType').value = '';
  $('fCutShape').value = '';
  $('fBranded').value = '';
  $('fCaratMin').value = '';
  $('fCaratMax').value = '';
  document.querySelectorAll('[data-lab-group]').forEach((btn) => {
    const on = btn.dataset.labGroup === 'all';
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  $('btnMultiCertOnly')?.classList.remove('active');
  $('btnMultiCertOnly')?.setAttribute('aria-pressed', 'false');
  document.querySelectorAll('[data-struct]').forEach((btn) => {
    const on = state.filters.structs.has(btn.dataset.struct);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  $('btnAppendixOnly').classList.remove('active');
  $('btnAppendixOnly').setAttribute('aria-pressed', 'false');
  syncCaratPresetChips();
  state.page = 1;
}

async function selectCategory(catCode) {
  const changed = catCode !== state.activeCategory;
  state.activeCategory = catCode;
  if (changed) {
    // 切換寶石類別分頁時自動重設全部篩選條件
    clearFilterStateAndUI();
  } else {
    state.page = 1;
  }
  renderGemTabs();
  try {
    await ensureCategoryLoaded(catCode);
    refreshAll();
  } catch (err) {
    $('stateMessage').textContent = `載入分片失敗：${err.message}`;
    $('stateMessage').classList.remove('hidden');
  }
}

function resetAllFilters() {
  clearFilterStateAndUI();
  refreshAll();
  showToast('已重設全部篩選條件。');
}

function syncCaratPresetChips() {
  const minVal = $('fCaratMin').value.trim();
  const maxVal = $('fCaratMax').value.trim();
  const key = minVal === '' && maxVal === '' ? '' : `${minVal}-${maxVal}`;
  document.querySelectorAll('[data-carat-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.caratPreset === key);
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  $('btnThemeToggle').textContent = theme === 'dark' ? '淺色模式' : '深色模式';
  try {
    localStorage.setItem('gem_auction_theme', theme);
  } catch {
    // ignore
  }
}

function setViewMode(mode) {
  state.view = mode === 'table' ? 'table' : 'cards';
  $('btnViewCards').classList.toggle('active', state.view === 'cards');
  $('btnViewTable').classList.toggle('active', state.view === 'table');
  try {
    localStorage.setItem('gem_auction_view', state.view);
  } catch {
    // ignore
  }
  renderResults();
}

function bindEvents() {
  // 主題切換
  $('btnThemeToggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  // 匯出 Excel / CSV
  $('btnExportExcel').addEventListener('click', exportFilteredData);

  // 寶石類別分頁切換
  $('gemTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-gem]');
    if (!btn) return;
    selectCategory(btn.dataset.gem);
  });

  // 手機進階篩選展開/收合
  $('btnToggleFilters').addEventListener('click', () => {
    const body = $('filterBody');
    const isCollapsed = body.classList.toggle('collapsed');
    $('btnToggleFilters').setAttribute('aria-expanded', String(!isCollapsed));
  });

  // 桌機「更多篩選」展開/收合
  $('btnToggleMoreFilters')?.addEventListener('click', () => {
    const more = $('moreFiltersBody');
    const btn = $('btnToggleMoreFilters');
    if (!more || !btn) return;
    const isHidden = more.classList.toggle('hidden');
    btn.setAttribute('aria-expanded', String(!isHidden));
    btn.firstChild.textContent = isHidden ? '▾ 更多篩選 ' : '▴ 收合篩選 ';
  });

  // 重設篩選
  $('btnResetFilters').addEventListener('click', resetAllFilters);
  $('btnResetFiltersMobile').addEventListener('click', resetAllFilters);
  $('btnResetFiltersToolbar')?.addEventListener('click', resetAllFilters);

  // 關鍵字防抖搜尋
  let kwTimer = null;
  $('fKeyword').addEventListener('input', (e) => {
    state.filters.keyword = e.target.value;
    if (kwTimer) clearTimeout(kwTimer);
    kwTimer = setTimeout(() => {
      state.page = 1;
      refreshAll();
    }, 150);
  });

  // 下拉選單篩選
  for (const [id, key] of [
    ['fHouse', 'house'],
    ['fYear', 'year'],
    ['fLab', 'lab'],
    ['fLabTier', 'labTier'],
    ['fTreatment', 'treatment'],
    ['fClarityNote', 'clarityNote'],
    ['fTradeColor', 'tradeColor'],
    ['fColorDesc', 'colorDesc'],
    ['fOpticalEffect', 'opticalEffect'],
    ['fOrigin', 'origin'],
    ['fOriginDetail', 'originDetail'],
    ['fDiamondPrimary', 'diamondPrimary'],
    ['fDiamondIntensity', 'diamondIntensity'],
    ['fDiamondModifier', 'diamondModifier'],
    ['fDiamondColorGrade', 'diamondColorGrade'],
    ['fDiamondClarity', 'diamondClarity'],
    ['fDiamondType', 'diamondType'],
    ['fCutShape', 'cutShape'],
    ['fBranded', 'branded'],
  ]) {
    $(id).addEventListener('change', (e) => {
      state.filters[key] = e.target.value;
      state.page = 1;
      refreshAll();
    });
  }

  // 克拉最小／最大輸入
  for (const [id, key] of [
    ['fCaratMin', 'caratMin'],
    ['fCaratMax', 'caratMax'],
  ]) {
    $(id).addEventListener('input', (e) => {
      state.filters[key] = e.target.value.trim();
      syncCaratPresetChips();
      state.page = 1;
      refreshAll();
    });
  }

  // 結構切換（至少維持 1 種結構選中）
  document.querySelectorAll('[data-struct]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = btn.dataset.struct;
      if (state.filters.structs.has(s)) {
        if (state.filters.structs.size === 1) {
          showToast('請至少保留一種珠寶結構。');
          return;
        }
        state.filters.structs.delete(s);
      } else {
        state.filters.structs.add(s);
      }
      const on = state.filters.structs.has(s);
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
      state.page = 1;
      refreshAll();
    });
  });

  // 證書分級快選 chip
  document.querySelectorAll('[data-lab-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.labGroup = btn.dataset.labGroup;
      document.querySelectorAll('[data-lab-group]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      state.page = 1;
      refreshAll();
    });
  });

  // 雙證／三證以上
  $('btnMultiCertOnly')?.addEventListener('click', () => {
    state.filters.multiCertOnly = !state.filters.multiCertOnly;
    $('btnMultiCertOnly').classList.toggle('active', state.filters.multiCertOnly);
    $('btnMultiCertOnly').setAttribute('aria-pressed', String(state.filters.multiCertOnly));
    state.page = 1;
    refreshAll();
  });

  // 僅 Appendix 附信
  $('btnAppendixOnly').addEventListener('click', () => {
    state.filters.appendixOnly = !state.filters.appendixOnly;
    $('btnAppendixOnly').classList.toggle('active', state.filters.appendixOnly);
    $('btnAppendixOnly').setAttribute('aria-pressed', String(state.filters.appendixOnly));
    state.page = 1;
    refreshAll();
  });

  // 克拉快選
  document.querySelectorAll('[data-carat-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.caratPreset;
      if (!preset) {
        state.filters.caratMin = '';
        state.filters.caratMax = '';
      } else {
        const [mn, mx] = preset.split('-');
        state.filters.caratMin = mn;
        state.filters.caratMax = mx === '99999' ? '' : mx;
      }
      $('fCaratMin').value = state.filters.caratMin;
      $('fCaratMax').value = state.filters.caratMax;
      syncCaratPresetChips();
      state.page = 1;
      refreshAll();
    });
  });

  // 分佈模式切換 & 收合
  $('btnDistRealized').addEventListener('click', () => {
    state.distMode = 'realized';
    $('btnDistRealized').classList.add('active');
    $('btnDistRealized').setAttribute('aria-pressed', 'true');
    $('btnDistHammer').classList.remove('active');
    $('btnDistHammer').setAttribute('aria-pressed', 'false');
    renderDistribution();
    renderLabTierComparison();
  });
  $('btnDistHammer').addEventListener('click', () => {
    state.distMode = 'hammer';
    $('btnDistHammer').classList.add('active');
    $('btnDistHammer').setAttribute('aria-pressed', 'true');
    $('btnDistRealized').classList.remove('active');
    $('btnDistRealized').setAttribute('aria-pressed', 'false');
    renderDistribution();
    renderLabTierComparison();
  });
  $('btnToggleDist').addEventListener('click', () => {
    const body = $('distBody');
    const hidden = body.classList.toggle('hidden');
    $('btnToggleDist').textContent = hidden ? '展開' : '收合';
  });

  // 證書層級對比表收合與點擊篩選
  $('btnToggleLabTier')?.addEventListener('click', () => {
    const body = $('labTierBody');
    const hidden = body.classList.toggle('hidden');
    $('btnToggleLabTier').textContent = hidden ? '展開' : '收合';
  });
  $('labTierTableBody')?.addEventListener('click', (e) => {
    const tr = e.target.closest('[data-lab-tier-row]');
    if (!tr) return;
    const tier = tr.dataset.labTierRow;
    state.filters.labTier = state.filters.labTier === tier ? '' : tier;
    $('fLabTier').value = state.filters.labTier;
    state.page = 1;
    refreshAll();
  });

  // 點擊分佈表任一克拉級距列套用篩選
  $('distTableBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-bucket-key]');
    if (!tr) return;
    const [mn, mx] = tr.dataset.bucketKey.split('-');
    state.filters.caratMin = mn;
    state.filters.caratMax = mx === '99999' ? '' : mx;
    $('fCaratMin').value = state.filters.caratMin;
    $('fCaratMax').value = state.filters.caratMax;
    syncCaratPresetChips();
    state.page = 1;
    refreshAll();
    showToast(`已套用克拉級距篩選：${mn}${mx === '99999' ? '+ ct' : ` – ${mx} ct`}`);
  });

  // 排序與每頁筆數
  $('fSort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    state.page = 1;
    refreshAll();
  });
  $('fPageSize').addEventListener('change', (e) => {
    state.pageSize = Number(e.target.value) || 24;
    state.page = 1;
    renderResults();
  });

  // 視圖切換
  $('btnViewCards').addEventListener('click', () => setViewMode('cards'));
  $('btnViewTable').addEventListener('click', () => setViewMode('table'));

  // 分頁按鈕
  $('paginationBar').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-page]');
    if (!btn || btn.disabled) return;
    state.page = Number(btn.dataset.page) || 1;
    renderResults();
    $('resultsRegion').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // 委派點擊：開啟詳情 / 開啟主圖燈箱 / 縮圖切換
  document.addEventListener('click', (e) => {
    const lbTarget = e.target.closest('[data-open-lightbox]');
    if (lbTarget) {
      e.preventDefault();
      openLightbox(lbTarget.dataset.openLightbox);
      return;
    }
    const detailTarget = e.target.closest('[data-open-detail]');
    if (detailTarget) {
      e.preventDefault();
      openDetailModal(detailTarget.dataset.openDetail);
      return;
    }
    const thumbTarget = e.target.closest('img[data-thumb-src]');
    if (thumbTarget) {
      const mainImg = $('modalMainImg');
      if (mainImg) mainImg.src = thumbTarget.dataset.thumbSrc;
      document.querySelectorAll('#modalThumbs img').forEach((im) => im.classList.remove('active'));
      thumbTarget.classList.add('active');
    }
  });

  // Modal 與燈箱關閉控制
  $('btnCloseDetail').addEventListener('click', closeDetailModal);
  $('detailModal').addEventListener('click', (e) => {
    if (e.target === $('detailModal')) closeDetailModal();
  });

  $('btnCloseLightbox').addEventListener('click', closeLightbox);
  $('lightbox').addEventListener('click', (e) => {
    if (e.target === $('lightbox') || e.target.classList.contains('lightbox-stage')) closeLightbox();
  });
  $('btnLightboxPrev').addEventListener('click', () => {
    const lb = state.lightbox;
    if (lb.images.length <= 1) return;
    lb.index = (lb.index - 1 + lb.images.length) % lb.images.length;
    renderLightbox();
  });
  $('btnLightboxNext').addEventListener('click', () => {
    const lb = state.lightbox;
    if (lb.images.length <= 1) return;
    lb.index = (lb.index + 1) % lb.images.length;
    renderLightbox();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('lightbox').classList.contains('open')) closeLightbox();
      else if ($('detailModal').classList.contains('open')) closeDetailModal();
    } else if ($('lightbox').classList.contains('open')) {
      if (e.key === 'ArrowLeft') $('btnLightboxPrev').click();
      if (e.key === 'ArrowRight') $('btnLightboxNext').click();
    }
  });
}

// ---------------------------------------------------------------------------
// 初始化啟動
// ---------------------------------------------------------------------------
async function init() {
  try {
    const savedTheme = localStorage.getItem('gem_auction_theme');
    if (savedTheme === 'dark' || savedTheme === 'light') applyTheme(savedTheme);
    const savedView = localStorage.getItem('gem_auction_view');
    if (savedView === 'table' || savedView === 'cards') {
      state.view = savedView;
    } else {
      state.view = window.innerWidth >= 1100 ? 'table' : 'cards';
    }
  } catch {
    state.view = window.innerWidth >= 1100 ? 'table' : 'cards';
  }

  $('btnViewCards').classList.toggle('active', state.view === 'cards');
  $('btnViewTable').classList.toggle('active', state.view === 'table');

  bindEvents();

  if (window.location.protocol === 'file:') {
    $('stateMessage').innerHTML =
      '請透過本機靜態伺服器開啟本網站（瀏覽器安全政策禁止 <code>file://</code> 讀取 JSON 分片）。<br/>請參閱 <code>site/README.md</code> 執行本機預覽指令後開啟 <code>http://127.0.0.1:4173</code>。';
    return;
  }

  try {
    state.manifest = await fetchJson('data/manifest.json');
    state.activeCategory = state.manifest.default_category || 'ruby';

    renderHeaderAndNotice();
    renderGemTabs();
    renderMethodologySection();

    // 首屏僅載入預設類別分片（例如紅寶石 ~342 KB），確保總載入遠低於 1 MB
    await ensureCategoryLoaded(state.activeCategory);
    refreshAll();
  } catch (err) {
    $('stateMessage').textContent = `載入網站資料失敗：${err.message}（請確認已執行 node scripts/merge-and-validate.mjs 與 node scripts/build-site-data.mjs）`;
    $('stateMessage').classList.remove('hidden');
  }
}

init();
