/**
 * 五大國際拍賣行買家佣金（Buyer's Premium）累進階梯計算與解析精準反推模組
 * 涵蓋 2022–2026 各時期費率與 USD / HKD / CHF / GBP / EUR 幣別門檻：
 * - Sotheby's（蘇富比）
 * - Christie's（佳士得）
 * - Phillips（富藝斯）
 * - Bonhams（邦瀚斯）
 * - Poly Auction HK（保利香港）
 */

export const SUPPORTED_HOUSES = Object.freeze([
  'christies',
  'sothebys',
  'phillips',
  'bonhams',
  'polyhk',
]);

export const HOUSE_DISPLAY_NAMES = Object.freeze({
  christies: "Christie's",
  sothebys: "Sotheby's",
  phillips: 'Phillips',
  bonhams: 'Bonhams',
  polyhk: '保利香港',
});

export const SUPPORTED_CURRENCIES = Object.freeze([
  'USD',
  'HKD',
  'CHF',
  'GBP',
  'EUR',
  'JPY',
  'CNY',
  'TWD',
]);

/**
 * 針對非五大主要計價幣別（如 JPY / CNY / TWD）之 USD 門檻近似換算倍率，
 * 確保即使出現罕見幣別也不會拋出例外。
 */
const FALLBACK_THRESHOLD_MULTIPLIERS_FROM_USD = Object.freeze({
  JPY: 150,
  CNY: 7.2,
  TWD: 32,
});

/**
 * 2026 新門檻（Sotheby's 2026-02-13 起與 Christie's 2026-09-01 起共用）
 */
const NEW_2026_THRESHOLDS = Object.freeze({
  USD: [2_000_000, 8_000_000],
  HKD: [15_000_000, 60_000_000],
  CHF: [1_600_000, 7_000_000],
  GBP: [1_500_000, 6_000_000],
  EUR: [1_750_000, 7_000_000],
});

/**
 * 各拍賣行歷史與現行累進階梯買家佣金定義表
 * 每一時期依 effectiveFrom 遞增排列：
 * - rates：長度為 N 的費率陣列（例如 [0.26, 0.21, 0.15]）
 * - thresholds[currency]：長度為 N - 1 的累進上限門檻陣列（最後一階上限為 Infinity）
 */
export const COMMISSION_SCHEDULES = Object.freeze({
  sothebys: [
    {
      id: 'sothebys:2022-01-01..2024-05-19',
      effectiveFrom: '2022-01-01',
      effectiveTo: '2024-05-19',
      rates: [0.26, 0.20, 0.139],
      thresholds: {
        USD: [1_000_000, 4_500_000],
        HKD: [8_000_000, 35_000_000],
        CHF: [1_000_000, 4_500_000],
        GBP: [800_000, 3_800_000],
        EUR: [900_000, 4_000_000],
      },
    },
    {
      id: 'sothebys:2024-05-20..2025-02-16',
      effectiveFrom: '2024-05-20',
      effectiveTo: '2025-02-16',
      rates: [0.20, 0.10],
      thresholds: {
        USD: [6_000_000],
        HKD: [48_000_000],
        CHF: [5_500_000],
        GBP: [5_000_000],
        EUR: [5_500_000],
      },
    },
    {
      id: 'sothebys:2025-02-17..2026-02-12',
      effectiveFrom: '2025-02-17',
      effectiveTo: '2026-02-12',
      rates: [0.27, 0.22, 0.15],
      thresholds: {
        USD: [1_000_000, 8_000_000],
        HKD: [8_000_000, 60_000_000],
        CHF: [900_000, 7_000_000],
        GBP: [800_000, 6_000_000],
        EUR: [900_000, 7_000_000],
      },
    },
    {
      id: 'sothebys:2026-02-13..present',
      effectiveFrom: '2026-02-13',
      effectiveTo: null,
      rates: [0.28, 0.22, 0.15],
      thresholds: NEW_2026_THRESHOLDS,
    },
  ],

  christies: [
    {
      id: 'christies:2022-01-01..2026-08-31',
      effectiveFrom: '2022-01-01',
      effectiveTo: '2026-08-31',
      rates: [0.26, 0.21, 0.15],
      thresholds: {
        USD: [1_000_000, 6_000_000],
        HKD: [8_000_000, 50_000_000],
        CHF: [1_000_000, 6_000_000],
        GBP: [800_000, 4_500_000],
        EUR: [900_000, 5_000_000],
      },
    },
    {
      id: 'christies:2026-09-01..present',
      effectiveFrom: '2026-09-01',
      effectiveTo: null,
      rates: [0.28, 0.22, 0.15],
      thresholds: NEW_2026_THRESHOLDS,
    },
  ],

  phillips: [
    {
      id: 'phillips:2022-01-01..2026-04-11',
      effectiveFrom: '2022-01-01',
      effectiveTo: '2026-04-11',
      rates: [0.27, 0.21, 0.145],
      thresholds: {
        USD: [1_000_000, 6_000_000],
        HKD: [7_500_000, 50_000_000],
        CHF: [1_000_000, 6_000_000],
        GBP: [800_000, 4_500_000],
        EUR: [900_000, 5_000_000],
      },
    },
    {
      id: 'phillips:2026-04-12..present',
      effectiveFrom: '2026-04-12',
      effectiveTo: null,
      rates: [0.29, 0.22, 0.15],
      thresholds: {
        USD: [1_500_000, 6_000_000],
        HKD: [12_000_000, 50_000_000],
        CHF: [1_350_000, 6_000_000],
        GBP: [1_200_000, 4_500_000],
        EUR: [1_400_000, 5_000_000],
      },
    },
  ],

  bonhams: [
    {
      id: 'bonhams:2022-01-01..2026-09-30',
      effectiveFrom: '2022-01-01',
      effectiveTo: '2026-09-30',
      rates: [0.28, 0.27, 0.21, 0.145],
      thresholds: {
        USD: [50_000, 1_000_000, 6_000_000],
        HKD: [400_000, 7_500_000, 50_000_000],
        CHF: [50_000, 1_000_000, 6_000_000],
        GBP: [40_000, 800_000, 4_500_000],
        EUR: [50_000, 900_000, 5_000_000],
      },
    },
    {
      id: 'bonhams:2026-10-01..present',
      effectiveFrom: '2026-10-01',
      effectiveTo: null,
      rates: [0.30, 0.28, 0.25, 0.21, 0.14],
      thresholds: {
        USD: [50_000, 250_000, 1_000_000, 6_000_000],
        HKD: [400_000, 2_000_000, 7_500_000, 50_000_000],
        CHF: [50_000, 250_000, 1_000_000, 6_000_000],
        GBP: [40_000, 200_000, 800_000, 4_500_000],
        EUR: [50_000, 225_000, 900_000, 5_000_000],
      },
    },
  ],

  polyhk: [
    {
      id: 'polyhk:2022-01-01..present',
      effectiveFrom: '2022-01-01',
      effectiveTo: null,
      rates: [0.20],
      thresholds: {
        USD: [],
        HKD: [],
        CHF: [],
        GBP: [],
        EUR: [],
      },
    },
  ],
});

/**
 * 將各種寫法的拍賣行名稱正規化為標準識別鍵
 * @param {string} house
 * @returns {'christies'|'sothebys'|'phillips'|'bonhams'|'polyhk'|null}
 */
export function normalizeHouseKey(house) {
  if (!house || typeof house !== 'string') return null;
  const cleaned = house.trim().toLowerCase().replace(/['’.\-\s_]+/g, '');
  if (cleaned === 'christies' || cleaned === 'christie' || cleaned.includes('佳士得')) {
    return 'christies';
  }
  if (cleaned === 'sothebys' || cleaned === 'sotheby' || cleaned.includes('蘇富比') || cleaned.includes('苏富比')) {
    return 'sothebys';
  }
  if (cleaned === 'phillips' || cleaned.includes('富藝斯') || cleaned.includes('富艺斯')) {
    return 'phillips';
  }
  if (cleaned === 'bonhams' || cleaned === 'bonham' || cleaned.includes('邦瀚斯')) {
    return 'bonhams';
  }
  if (
    cleaned === 'polyhk' ||
    cleaned === 'polyauctionhk' ||
    cleaned === 'polyauctionhongkong' ||
    cleaned === 'poly' ||
    cleaned.includes('保利')
  ) {
    return 'polyhk';
  }
  return null;
}

/**
 * 將幣別符號或代碼正規化為大寫 ISO 4217 三碼
 * @param {string} currency
 * @returns {string|null}
 */
export function normalizeCurrency(currency) {
  if (!currency || typeof currency !== 'string') return null;
  const raw = currency.trim().toUpperCase();
  if (['USD', 'US$', 'US', '$', 'USD$'].includes(raw)) return 'USD';
  if (['HKD', 'HK$', 'HKD$'].includes(raw)) return 'HKD';
  if (['CHF', 'SFR', 'SFR.', 'SWF'].includes(raw)) return 'CHF';
  if (['GBP', '£', 'UK£', 'STG'].includes(raw)) return 'GBP';
  if (['EUR', '€', 'EURO'].includes(raw)) return 'EUR';
  if (['JPY', '¥', 'JP¥', 'YEN'].includes(raw)) return 'JPY';
  if (['CNY', 'RMB', 'CN¥'].includes(raw)) return 'CNY';
  if (['TWD', 'NT$', 'NTD'].includes(raw)) return 'TWD';
  if (/^[A-Z]{3}$/.test(raw)) return raw;
  return null;
}

const EN_MONTH_MAP = Object.freeze({
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
});

/**
 * 將輸入日期正規化為 YYYY-MM-DD 字串（純日曆解析，不受本機 UTC+8 等時區偏移影響）
 * @param {string|number|Date} dateInput
 * @returns {string}
 */
export function normalizeDateIso(dateInput) {
  if (dateInput instanceof Date && !Number.isNaN(dateInput.getTime())) {
    const y = String(dateInput.getFullYear());
    const m = String(dateInput.getMonth() + 1).padStart(2, '0');
    const d = String(dateInput.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof dateInput === 'number' && Number.isInteger(dateInput) && dateInput >= 1900 && dateInput <= 2100) {
    return `${dateInput}-01-01`;
  }
  if (typeof dateInput !== 'string' || !dateInput.trim()) {
    throw new Error(`無效的拍賣日期：${String(dateInput)}`);
  }
  const trimmed = dateInput.trim();

  // 1. YYYY-MM-DD 或 YYYY/MM/DD（含 ISO timestamp 前綴）
  const ymd = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[^\d])/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }
  // 2. YYYY-MM 或 YYYY/MM
  const ym = trimmed.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ym) {
    return `${ym[1]}-${ym[2].padStart(2, '0')}-01`;
  }
  // 3. 僅年份 YYYY
  if (/^\d{4}$/.test(trimmed)) {
    return `${trimmed}-01-01`;
  }
  // 4. 中文日期：2024年5月20日 / 2024年5月
  const zhYmd = trimmed.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?/);
  if (zhYmd) {
    const mm = zhYmd[2].padStart(2, '0');
    const dd = (zhYmd[3] || '1').padStart(2, '0');
    return `${zhYmd[1]}-${mm}-${dd}`;
  }
  // 5. 英文日期 DD Month YYYY（例如 "20 May 2024" / "1 January 2024" / "14th May, 2024"）
  const enDmy = trimmed.match(
    /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?\s*,?\s*(\d{4})$/
  );
  if (enDmy) {
    const mm = EN_MONTH_MAP[enDmy[2].toLowerCase()];
    if (mm) {
      return `${enDmy[3]}-${mm}-${enDmy[1].padStart(2, '0')}`;
    }
  }
  // 6. 英文日期 Month DD, YYYY（例如 "May 20, 2024" / "January 1 2024"）
  const enMdy = trimmed.match(
    /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(\d{4})$/
  );
  if (enMdy) {
    const mm = EN_MONTH_MAP[enMdy[1].toLowerCase()];
    if (mm) {
      return `${enMdy[3]}-${mm}-${enMdy[2].padStart(2, '0')}`;
    }
  }
  // 7. 英文日期 Month YYYY（例如 "May 2024"）
  const enMy = trimmed.match(/^([A-Za-z]+)\.?\s*,?\s*(\d{4})$/);
  if (enMy) {
    const mm = EN_MONTH_MAP[enMy[1].toLowerCase()];
    if (mm) {
      return `${enMy[2]}-${mm}-01`;
    }
  }
  // 8. 最後備援：使用本地年月日（避免 toISOString() 在 UTC+8 退回前一天）
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const y = String(parsed.getFullYear());
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  throw new Error(`無法解析的拍賣日期：${dateInput}`);
}

/**
 * 查詢指定拍賣行、拍賣日期與幣別所適用的買家佣金階梯表
 * @param {string} house
 * @param {string|number|Date} date
 * @param {string} currency
 * @returns {{
 *   house: string,
 *   scheduleId: string,
 *   effectiveFrom: string,
 *   effectiveTo: string|null,
 *   currency: string,
 *   tiers: Array<{ min: number, max: number, rate: number }>
 * }}
 */
export function getCommissionSchedule(house, date, currency) {
  const houseKey = normalizeHouseKey(house);
  if (!houseKey) {
    throw new Error(`不支援的拍賣行：${house}`);
  }
  const cur = normalizeCurrency(currency);
  if (!cur) {
    throw new Error(`不支援的幣別：${currency}`);
  }
  const dateIso = normalizeDateIso(date);
  const periods = COMMISSION_SCHEDULES[houseKey];

  // 依生效日由新往舊找第一個 <= dateIso 的時期；若早於最早時期則採用最早時期
  let matched = periods[0];
  for (const period of periods) {
    if (dateIso >= period.effectiveFrom) {
      matched = period;
    }
  }

  let cutoffs = matched.thresholds[cur];
  if (!cutoffs) {
    // 非五大主要幣別時，以 USD 門檻乘以近似匯率倍率換算
    const mult = FALLBACK_THRESHOLD_MULTIPLIERS_FROM_USD[cur];
    if (!mult) {
      throw new Error(`拍賣行 ${houseKey} 尚未定義幣別 ${cur} 的佣金門檻`);
    }
    cutoffs = matched.thresholds.USD.map((v) => Math.round(v * mult));
  }

  const tiers = [];
  let prev = 0;
  for (let i = 0; i < matched.rates.length; i += 1) {
    const upper = i < cutoffs.length ? cutoffs[i] : Infinity;
    tiers.push({
      min: prev,
      max: upper,
      rate: matched.rates[i],
    });
    prev = upper;
  }

  return {
    house: houseKey,
    scheduleId: matched.id,
    effectiveFrom: matched.effectiveFrom,
    effectiveTo: matched.effectiveTo,
    currency: cur,
    tiers,
  };
}

/**
 * 依分段累進函數精確計算含佣成交價（浮點精確值）
 * @param {Array<{ min: number, max: number, rate: number }>} tiers
 * @param {number} hammer
 * @returns {number}
 */
function calcExactRealized(tiers, hammer) {
  let total = 0;
  for (const tier of tiers) {
    if (hammer <= tier.min) break;
    const slice = Math.min(hammer, tier.max) - tier.min;
    total += slice * (1 + tier.rate);
  }
  return total;
}

/**
 * 正推計算：由落槌價（Hammer Price）計算含買家佣金成交價（Realized Price），四捨五入至整數
 * @param {string} house 拍賣行代碼或名稱
 * @param {string|number|Date} date 拍賣日期（YYYY-MM-DD）
 * @param {string} currency 計價幣別（USD / HKD / CHF / GBP / EUR）
 * @param {number} hammer 落槌價（正數）
 * @returns {number} 四捨五入後的整數含佣成交價
 */
export function calcRealizedFromHammer(house, date, currency, hammer) {
  const num = Number(hammer);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`無效的落槌價：${hammer}`);
  }
  if (num === 0) return 0;
  const { tiers } = getCommissionSchedule(house, date, currency);
  return Math.round(calcExactRealized(tiers, num));
}

/**
 * 解析精準反推：由含買家佣金成交價（Realized Price）分段解析反解落槌價（Hammer Price），四捨五入至整數。
 * 因分段累進函數在每一區段均為嚴格遞增線性函數（斜率 1 + rate >= 1.10 > 1），
 * 對任一整數落槌價先正推再反推之誤差恆為 0（嚴格小於 1）。
 * @param {string} house 拍賣行代碼或名稱
 * @param {string|number|Date} date 拍賣日期（YYYY-MM-DD）
 * @param {string} currency 計價幣別（USD / HKD / CHF / GBP / EUR）
 * @param {number} realized 含佣成交價（正數）
 * @returns {number} 四捨五入後的整數預估落槌價
 */
export function estimateHammerFromRealized(house, date, currency, realized) {
  const num = Number(realized);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`無效的成交價：${realized}`);
  }
  if (num === 0) return 0;

  const { tiers } = getCommissionSchedule(house, date, currency);
  let remainingRealized = num;
  let hammer = 0;

  for (const tier of tiers) {
    const multiplier = 1 + tier.rate;
    if (!Number.isFinite(tier.max)) {
      hammer += remainingRealized / multiplier;
      remainingRealized = 0;
      break;
    }

    const tierHammerCapacity = tier.max - tier.min;
    const tierRealizedCapacity = tierHammerCapacity * multiplier;

    if (remainingRealized <= tierRealizedCapacity + 1e-9) {
      hammer += remainingRealized / multiplier;
      remainingRealized = 0;
      break;
    }

    hammer += tierHammerCapacity;
    remainingRealized -= tierRealizedCapacity;
  }

  return Math.round(hammer);
}

/**
 * 雙軌價格解析器：
 * 1. 若官網已有實值落槌價（hammerPrice > 0），優先採用實值並標註 hammer_price_source: "reported"。
 * 2. 若官網僅提供含佣成交價（realizedPrice > 0），依當期累進費率表精準反推落槌價並標註 "estimated_from_realized"。
 * 3. 若僅提供實值落槌價而缺成交價，則正推補齊 realized_price_orig。
 * @param {{
 *   house: string,
 *   date: string|number|Date,
 *   currency: string,
 *   hammerPrice?: number|null,
 *   realizedPrice?: number|null
 * }} params
 */
export function resolvePrices({ house, date, currency, hammerPrice = null, realizedPrice = null }) {
  const schedule = getCommissionSchedule(house, date, currency);
  const h = hammerPrice !== null && hammerPrice !== undefined && Number(hammerPrice) > 0
    ? Math.round(Number(hammerPrice))
    : null;
  const r = realizedPrice !== null && realizedPrice !== undefined && Number(realizedPrice) > 0
    ? Math.round(Number(realizedPrice))
    : null;

  if (h === null && r === null) {
    return {
      valid: false,
      hammer_price_orig: null,
      realized_price_orig: null,
      buyer_premium_orig: null,
      hammer_price_source: null,
      commission_schedule: schedule.scheduleId,
    };
  }

  let finalHammer = h;
  let finalRealized = r;
  let source = 'reported';

  if (finalHammer !== null && finalRealized === null) {
    finalRealized = calcRealizedFromHammer(schedule.house, date, schedule.currency, finalHammer);
    source = 'reported';
  } else if (finalHammer === null && finalRealized !== null) {
    finalHammer = estimateHammerFromRealized(schedule.house, date, schedule.currency, finalRealized);
    source = 'estimated_from_realized';
  } else {
    // 兩者皆由官網提供：優先信任官網實值
    source = 'reported';
  }

  const premium = Math.max(0, finalRealized - finalHammer);

  return {
    valid: finalRealized > 0,
    hammer_price_orig: finalHammer,
    realized_price_orig: finalRealized,
    buyer_premium_orig: premium,
    hammer_price_source: source,
    commission_schedule: schedule.scheduleId,
  };
}
