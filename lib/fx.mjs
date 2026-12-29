/**
 * 匯率對照與即時更新模組（USD / HKD / CHF / GBP / EUR / JPY / CNY -> TWD）
 * - 支援讀取與寫入 `data/fx-rates.json`
 * - 內建安全備援參考匯率，即使於離線或無外網環境亦可穩定運作
 * - 可直接以 CLI 執行：`node lib/fx.mjs --update`（對應 `npm run fx`）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeCurrency } from './commission.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_FX_FILE_PATH = path.join(PROJECT_ROOT, 'data', 'fx-rates.json');

/**
 * 內建安全備援參考匯率（1 單位外幣兌新台幣 TWD）
 */
export const FALLBACK_RATES_TO_TWD = Object.freeze({
  TWD: 1,
  USD: 32.5,
  HKD: 4.18,
  CHF: 36.8,
  GBP: 41.5,
  EUR: 35.2,
  JPY: 0.215,
  CNY: 4.48,
});

const TRACKED_CURRENCIES = ['USD', 'HKD', 'CHF', 'GBP', 'EUR', 'JPY', 'CNY'];

/**
 * 公開即時匯率端點清單（無需 API Key，依序嘗試）
 */
const LIVE_FX_ENDPOINTS = [
  {
    name: 'open.er-api.com',
    url: 'https://open.er-api.com/v6/latest/TWD',
    extractRatesFromTwd: (json) => json?.rates || null,
  },
  {
    name: 'api.exchangerate-api.com',
    url: 'https://api.exchangerate-api.com/v4/latest/TWD',
    extractRatesFromTwd: (json) => json?.rates || null,
  },
];

/**
 * 建立使用內建備援匯率的標準 FX 物件
 * @returns {{ base: string, updated_at: string, source: string, rates_to_twd: Record<string, number> }}
 */
export function getFallbackFxData() {
  return {
    base: 'TWD',
    updated_at: new Date().toISOString(),
    source: 'fallback',
    rates_to_twd: { ...FALLBACK_RATES_TO_TWD },
  };
}

/**
 * 同步讀取匯率檔；若檔案不存在或格式異常則安全退回內建備援匯率
 * @param {string} [filePath]
 * @returns {{ base: string, updated_at: string, source: string, rates_to_twd: Record<string, number> }}
 */
export function loadFxRates(filePath = DEFAULT_FX_FILE_PATH) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const rates = raw?.rates_to_twd;
      if (rates && typeof rates === 'object' && Number(rates.USD) > 0) {
        return {
          base: 'TWD',
          updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
          source: typeof raw.source === 'string' ? raw.source : 'file',
          rates_to_twd: {
            ...FALLBACK_RATES_TO_TWD,
            ...rates,
            TWD: 1,
          },
        };
      }
    }
  } catch {
    // 檔案損毀或無法讀取時安全退回內建備援匯率
  }
  return getFallbackFxData();
}

/**
 * 透過公開匯率 API 抓取最新即時匯率；無外網或逾時時自動退回備援匯率
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ base: string, updated_at: string, source: string, rates_to_twd: Record<string, number>, warning?: string }>}
 */
export async function fetchLiveFxRates({ timeoutMs = 8000 } = {}) {
  let lastError = null;

  for (const endpoint of LIVE_FX_ENDPOINTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint.url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      const fromTwd = endpoint.extractRatesFromTwd(json);
      if (!fromTwd || typeof fromTwd !== 'object') {
        throw new Error('回傳格式缺少 rates 欄位');
      }

      const ratesToTwd = { TWD: 1 };
      for (const cur of TRACKED_CURRENCIES) {
        const twdToCur = Number(fromTwd[cur]);
        if (Number.isFinite(twdToCur) && twdToCur > 0) {
          // 1 外幣 = 1 / (1 TWD 兌外幣)
          ratesToTwd[cur] = Number((1 / twdToCur).toFixed(4));
        } else {
          ratesToTwd[cur] = FALLBACK_RATES_TO_TWD[cur];
        }
      }

      // 基本合理性防呆檢查（USD/TWD 應落於合理區間 20..45）
      if (ratesToTwd.USD < 20 || ratesToTwd.USD > 45) {
        throw new Error(`USD/TWD 異常值：${ratesToTwd.USD}`);
      }

      return {
        base: 'TWD',
        updated_at: new Date().toISOString(),
        source: endpoint.name,
        rates_to_twd: ratesToTwd,
      };
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ...getFallbackFxData(),
    warning: `無法連線取得即時匯率，已採用內建備援參考匯率（${lastError?.message || 'network unavailable'}）`,
  };
}

/**
 * 更新並寫入 `data/fx-rates.json`
 * @param {{ filePath?: string, timeoutMs?: number }} [options]
 */
export async function updateFxRates({ filePath = DEFAULT_FX_FILE_PATH, timeoutMs = 8000 } = {}) {
  const fxData = await fetchLiveFxRates({ timeoutMs });
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = {
    base: fxData.base,
    updated_at: fxData.updated_at,
    source: fxData.source,
    rates_to_twd: fxData.rates_to_twd,
  };
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return fxData;
}

/**
 * 查詢單一幣別對 TWD 的匯率
 * @param {string} currency
 * @param {object} [fxData]
 * @returns {number|null}
 */
export function getRateToTwd(currency, fxData = null) {
  const cur = normalizeCurrency(currency);
  if (!cur) return null;
  const table = fxData?.rates_to_twd || fxData || FALLBACK_RATES_TO_TWD;
  const rate = Number(table[cur] ?? FALLBACK_RATES_TO_TWD[cur]);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * 將原幣金額換算為新台幣整數
 * @param {number|null|undefined} amount
 * @param {string} currency
 * @param {object} [fxData]
 * @returns {number|null}
 */
export function convertToTwd(amount, currency, fxData = null) {
  if (amount === null || amount === undefined) return null;
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rate = getRateToTwd(currency, fxData);
  if (!rate) return null;
  return Math.round(num * rate);
}

// 允許透過 `node lib/fx.mjs --update` 或 `npm run fx` 直接執行更新
const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectExecution) {
  const shouldUpdate = process.argv.includes('--update') || process.argv.includes('-u') || process.argv.length === 2;
  if (shouldUpdate) {
    const result = await updateFxRates();
    console.log(`[fx] 匯率檔已更新：${DEFAULT_FX_FILE_PATH}`);
    console.log(`[fx] 來源：${result.source} | 更新時間：${result.updated_at}`);
    if (result.warning) {
      console.warn(`[fx] 注意：${result.warning}`);
    }
    console.log(JSON.stringify(result.rates_to_twd, null, 2));
  } else {
    const loaded = loadFxRates();
    console.log(JSON.stringify(loaded, null, 2));
  }
}
