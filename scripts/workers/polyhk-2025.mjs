/**
 * 保利香港（Poly Auction Hong Kong）2025 年彩色寶石國際拍賣紀錄專屬爬蟲腳本
 *
 * 零衝突輸出檔案（僅寫入以下 2 檔）：
 * - data/raw/polyhk/2025.json
 * - data/raw/polyhk/2025.meta.json
 *
 * 官方公開 REST API（免登入，單執行緒低頻禮貌限速）：
 * 1. 專場列表：GET /api/public/front/auction/saleroom/list?lang=tc&year=2025&page=<0..N>&limit=50（0-indexed 分頁）
 * 2. 專場拍品：GET /api/public/front/auction/saleroom/lots/list?lang=tc&saleroom_id=<UID>&page=<0..N>&limit=200（0-indexed 分頁）
 *    實測 lots/list 已完整回傳雙語標題、雙語描述、lot_attr（證書與品牌）、condition_en、lots_essay、
 *    images、hammer_price（落槌價）、sold_price（含 20% 買家佣金成交價），無需逐件呼叫 lots/detail。
 * 3. 安全規範：單執行緒請求間隔 >= 1.8 秒，遇 HTTP 405 / 429 或 WAF 阻斷頁立即中止，絕不重試撞擊或繞過 WAF。
 * 4. 支援選用參數 `--cache <path>` 讀取／儲存原始 API 快照，方便離線重跑規格化與複檢。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFxRates } from '../../lib/fx.mjs';
import { parseGemLot } from '../../lib/gem-parser.mjs';
import { normalizeLotRecord, validateRecord } from '../../lib/schema.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const HOUSE = 'polyhk';
const TARGET_YEAR = 2025;
const API_BASE = 'https://api.polyauction.com.hk/api/public/front/auction';
const WEB_BASE = 'https://www.polyauction.com.hk';
const CLIENT_SECRET_KEY = 'fea4f323d0e24ab30d267e290b45fd8e';
const JEWELRY_DEPT_UID = 'nil5ku8sbOY';
const REQUEST_DELAY_MS = 1800;

const HEADERS = Object.freeze({
  'Cccrm-Client-Secret-Key': CLIENT_SECRET_KEY,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
  Origin: 'https://www.polyauction.com.hk',
  Referer: 'https://www.polyauction.com.hk/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getCliArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return null;
}

/**
 * 單執行緒嚴格禮貌 GET JSON：
 * 遇 HTTP 405 / 429 或 HTML 攔截頁立刻中止拋錯（嚴禁重試撞擊或繞過 WAF）
 */
let lastRequestAt = 0;
async function fetchJsonStrict(url) {
  const elapsed = Date.now() - lastRequestAt;
  if (lastRequestAt > 0 && elapsed < REQUEST_DELAY_MS) {
    await sleep(REQUEST_DELAY_MS - elapsed);
  }
  lastRequestAt = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: controller.signal });
    const text = await res.text();
    if (res.status === 405 || res.status === 429) {
      throw new Error(`WAF/限流阻斷（HTTP ${res.status}），立即中止停止請求：${url}`);
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText} on ${url}`);
    }
    if (text.trim().startsWith('<')) {
      throw new Error(`收到 HTML 攔截頁而非 JSON，立即中止停止請求：${url}`);
    }
    const json = JSON.parse(text);
    if (json?.status === -1 || (typeof json?.code === 'number' && json.code !== 0)) {
      throw new Error(`API error code=${json.code} msg=${json.message || 'unknown'}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 清理 HTML 標籤與完整 HTML 實體
 */
function cleanHtml(input, { singleLine = false } = {}) {
  if (!input || typeof input !== 'string') return '';
  const lb = singleLine ? ' ' : '\n';
  let s = input
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/<br\s*\/?>/gi, lb)
    .replace(/<\/(?:div|p|li|tr|h[1-6])>/gi, lb)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&emsp;|&ensp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&uuml;/g, 'ü')
    .replace(/&Uuml;/g, 'Ü')
    .replace(/&eacute;/g, 'é')
    .replace(/&Eacute;/g, 'É')
    .replace(/&egrave;/g, 'è')
    .replace(/&agrave;/g, 'à')
    .replace(/&iacute;/g, 'í')
    .replace(/&frac12;/g, '½')
    .replace(/&frac14;/g, '¼')
    .replace(/&frac34;/g, '¾')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

  if (singleLine) {
    return s.replace(/\s+/g, ' ').trim();
  }
  return s
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 判斷是否屬於需抓取之珠寶相關專場（排除已實查確認無目標彩寶之純鐘錶／純手袋潮玩室內裝飾專場）
 */
function shouldFetchSaleroom(saleroom) {
  const name = `${saleroom?.saleroom_name_tc || ''} ${saleroom?.saleroom_name_en || ''}`;
  const isLuxDept = saleroom?.department?.uid === JEWELRY_DEPT_UID || /珠寶|璀璨|尚品|Jewel/i.test(name);
  if (!isLuxDept) return false;
  if (/珠寶|璀璨|Jewel/i.test(name)) return true;
  if (/名貴鐘錶|鐘錶網絡|手袋及潮玩|室內裝飾|愛尚生活/i.test(name)) return false;
  return /配飾|Accessories/i.test(name);
}

/**
 * 抓取目標年份全部專場（0-indexed 分頁）
 */
async function fetchYearSalerooms(year) {
  const all = [];
  const seen = new Set();
  const limit = 50;
  let page = 0;

  while (true) {
    const url = `${API_BASE}/saleroom/list?lang=tc&year=${year}&page=${page}&limit=${limit}`;
    const json = await fetchJsonStrict(url);
    const list = json?.data?.list || [];
    const total = Number(json?.data?.total || 0);
    for (const s of list) {
      if (s?.uid && !seen.has(s.uid)) {
        seen.add(s.uid);
        all.push(s);
      }
    }
    if (list.length === 0 || all.length >= total || list.length < limit) break;
    page += 1;
  }
  return all;
}

/**
 * 抓取單一專場全數拍品（0-indexed 分頁，使用正確參數 saleroom_id 並強制核驗歸屬）
 */
async function fetchSaleroomLots(saleroom) {
  const lots = [];
  const seen = new Set();
  const limit = 200;
  let page = 0;

  while (true) {
    const url = `${API_BASE}/saleroom/lots/list?lang=tc&saleroom_id=${encodeURIComponent(
      saleroom.uid
    )}&page=${page}&limit=${limit}`;
    const json = await fetchJsonStrict(url);
    const list = json?.data?.list || [];
    const total = Number(json?.data?.total || 0);

    for (const lot of list) {
      if (lot.saleroom_id && lot.saleroom_id !== saleroom.uid) {
        throw new Error(
          `專場歸屬驗證失敗：預期 saleroom_id=${saleroom.uid} (${saleroom.sales_no})，但回傳 lot ${lot.uid} 屬於 ${lot.saleroom_id}`
        );
      }
      if (lot?.uid && !seen.has(lot.uid)) {
        seen.add(lot.uid);
        lots.push(lot);
      }
    }
    if (list.length === 0 || lots.length >= total || list.length < limit) break;
    page += 1;
  }
  return lots;
}

/**
 * 從專場更正公告萃取針對特定拍品編號之更正內容
 */
function extractSaleroomNoticeForLot(noticeText, lotNumber) {
  if (!noticeText || !lotNumber) return '';
  const clean = cleanHtml(noticeText);
  if (!clean) return '';
  const escaped = String(lotNumber).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lineRe = new RegExp(`(?:^|\\b)(?:LOT\\s*(?:NO\\.?)?|拍品編號|編號)\\s*[:：#]?\\s*${escaped}\\b`, 'i');
  return clean
    .split('\n')
    .filter((line) => lineRe.test(line))
    .join('\n');
}

/**
 * 將圖片 URL 安全編碼空白並去除無效項
 */
function extractImageUrls(images) {
  if (!Array.isArray(images)) return [];
  const out = [];
  for (const img of images) {
    const raw = typeof img === 'string' ? img : img?.image || img?.url || '';
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!/^https?:\/\//i.test(trimmed)) continue;
    const encoded = trimmed.replace(/\s/g, '%20');
    if (!out.includes(encoded)) out.push(encoded);
  }
  return out;
}

/**
 * 結合品相報告 `condition_en` 安全補強匿名證書機構與明確編號：
 * 1. 若 `certText` 含匿名 `Accompanied by a [further] gemological report` 且 `condition_en` 的 `Please refer to ... report`
 *    指出尚未出現在 `certText` 之 8 大機構（如 AIGS / CGL），替換該匿名語句使其正確具名；
 * 2. 若 `condition_en` 明確提供帶編號之 8 大證書（如 `GRS report no. GRS2023-099237`、`SSEF report no. 136950`）
 *    且尚未出現在 `certText` 中，則補入。
 */
function enrichCertTextFromCondition(certText, condText) {
  let enriched = certText || '';
  if (!condText) return enriched;

  const referLineMatch = condText.match(/Please\s+refer\s+to\s+([^\n.]+?reports?[^\n.]*)/i);
  const referLine = referLineMatch ? referLineMatch[1] : '';

  // 1. 補具名匿名證書（如 2026 HKO2626NOV 之 AIGS / CGL）
  const anonRe = /Accompanied\s+by\s+a\s+(?:further\s+)?gemological\s+report/gi;
  if (referLine && anonRe.test(enriched)) {
    const labRe = /\b(GIA|SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus\s+Gemology|CGL)\b/gi;
    const condLabs = [...new Set([...referLine.matchAll(labRe)].map((m) => m[1]))];
    const missingLabs = condLabs.filter((lab) => {
      const norm = lab.replace(/ue/i, 'ü').replace(/^Gubelin$/i, 'Gübelin');
      const checkRe = norm === 'Gübelin' ? /G[üu]belin|Guebelin/i : new RegExp(`\\b${norm}\\b`, 'i');
      return !checkRe.test(enriched);
    });
    if (missingLabs.length === 1) {
      enriched = enriched.replace(anonRe, `${missingLabs[0]} report`);
    }
  }

  // 2. 補入 condition_en 中明確帶報告編號的 8 大證書（如 GRS2023-099237 / 2024-108573 / SSEF 136950）
  const numberedMatches = [
    ...condText.matchAll(
      /Please\s+refer\s+to\s+(GIA|SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus(?:\s+Gemology)?|CGL)\s+report\s+no\.?\s*([A-Z]{0,4}\d{4,12}(?:[-/.]\d{2,8})?)/gi
    ),
  ];
  for (const m of numberedMatches) {
    const lab = m[1].trim();
    const num = m[2].trim();
    if (!enriched.includes(num)) {
      const normalizedNum = lab.toUpperCase() === 'GRS' && /^\d{4}-\d+$/.test(num) ? `GRS${num}` : num;
      const line = `${lab} report no. ${normalizedNum}`;
      enriched = enriched ? `${enriched}\n${line}` : line;
    }
  }

  return enriched;
}

/**
 * 檢查是否屬於「主石彩寶本身無任何 8 大國際證書，僅配石 D–Z 白鑽附 GIA 證書」之假陽性拍品
 * （例：2022 HKA2622-1 #2160、2026 HKF2626 #2013）
 */
function isAccentWhiteDiamondCertsOnly({ gemCategory, descTc, descEn, certText, condText }) {
  if (!gemCategory || gemCategory === 'colored_diamond') return false;
  const certSection = certText || `${descTc}\n${descEn}`;
  const hasNonGiaLab =
    /\b(?:SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus\s+Gemology|CGL)\b|古柏林|瑞士珠寶研究院|美國寶石實驗室|瑞士寶石研究/i.test(
      `${certSection}\n${condText}`
    );
  if (hasNonGiaLab) return false;
  if (!/\bGIA\b/i.test(certSection)) return false;

  // 取出所有 GIA 條目文字，檢查是否全部都在描述 D–Z 白鑽且無任何彩寶鑑定語境
  const giaIdx = certSection.search(/(?:accompanied\s+by\s+\d+\s+)?GIA/i);
  if (giaIdx < 0) return false;
  const giaTail = certSection.slice(giaIdx);
  const hasWhiteDiamondGrade = /\b[D-Z](?:\s*[-–]\s*[D-Z])?\s*colou?r\b/i.test(giaTail);
  const hasColoredGemFinding =
    /\b(?:burma|myanmar|colombia|sri\s+lanka|ceylon|kashmir|mozambique|madagascar|zambia|brazil|tanzania|thailand|vietnam|cambodia|zimbabwe|afghanistan|nigeria|east\s+africa|malawi|no\s+indications?\s+of\s+heat|clarity\s+enhancement|clarity\s+modification|minor|moderate|no\s+oil|heated|unheated|pigeon|royal\s+blue|cornflower|padparadscha|para[ií]ba|tourmaline|ruby|rubies|sapphire|emerald|spinel|alexandrite)\b/i.test(
      giaTail
    );

  return hasWhiteDiamondGrade && !hasColoredGemFinding;
}

/**
 * 依寶石分類回傳對應英文詞正則，用於安全比對 `condition_en` 主石行（防止他種寶石誤植行干擾）
 */
function getGemRegexEn(gemCategory) {
  switch (gemCategory) {
    case 'ruby':
      return /\brub(?:y|ies)\b/i;
    case 'sapphire':
      return /\bsapphires?|padparadscha\b/i;
    case 'emerald':
      return /\bemeralds?\b/i;
    case 'paraiba':
      return /\bpara[ií]ba(?:\s+tourmalines?)?\b/i;
    case 'alexandrite':
      return /\balexandrites?\b/i;
    case 'spinel':
      return /\bspinels?\b/i;
    case 'colored_diamond':
      return /\bdiamonds?\b/i;
    default:
      return null;
  }
}

/**
 * 從 `condition_en` 萃取主石行的顆數、重量、顏色（嚴格對齊主石寶石類別，避免品相報告偶發誤植）
 */
function parseConditionPrimaryStone(condText, gemCategory) {
  if (!condText || !gemCategory) return { count: null, weight: null, weightsList: [], color: null, totalSumPieces: null };
  const gemRe = getGemRegexEn(gemCategory);
  if (!gemRe) return { count: null, weight: null, weightsList: [], color: null, totalSumPieces: null };

  // 先剝離行首 "Please refer to ... information." 前綴（避免無換行時把後段主石顆數整行濾除）
  const strippedCond = condText.replace(/Please\s+refer\s+to\s+[^\n]*?(?:further\s+information|more\s+information|reports?)\.?/gi, '\n');
  const lines = strippedCond
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !/^GRADED\s+AS/i.test(s));

  // 多件套組（Ring: ... / Earrings: ... / Necklace: ...）分別列各件主石總重時全域加總（不限行首）
  let pieceSum = 0;
  let pieceHits = 0;
  const pieceSections = strippedCond.matchAll(
    /\b(?:Ring|Earrings?|Necklace|Bracelet|Pendant|Brooch)\s*:\s*([^:\n]+)/gi
  );
  for (const m of pieceSections) {
    const seg = m[1];
    // 只取該件套組中屬於主石寶石種（而非 diamonds）的重量子句
    const mPiece = seg.match(
      new RegExp(`${gemRe.source}[^,;.\n]*?weighing\\s+(?:approximately\\s+|approx\\.?\\s*)?(\\d+(?:\\.\\d+)?)\\s*(?:carats?\\s*)?in\\s+total`, 'i')
    );
    if (mPiece) {
      pieceSum += Number(mPiece[1]);
      pieceHits += 1;
    }
  }
  const totalSumPieces = pieceHits >= 2 && pieceSum > 0 ? Number(pieceSum.toFixed(2)) : null;

  // 找第一條屬於主石寶石種的行
  const primaryLine = lines.find((line) => gemRe.test(line)) || null;
  if (!primaryLine) return { count: null, weight: null, weightsList: [], color: null, totalSumPieces };

  // 顆數：支援 "6 sapphire cabochons" / "14 cushion-shaped rubies" / "34 cabochon and 22 oval-cut ruby" / "2 cushion, 1 triangular and 3 oval-cut rubies"
  let count = null;
  const gemPos = primaryLine.search(gemRe);
  const beforeGem = gemPos > 0 ? primaryLine.slice(0, gemPos) : '';
  const countNums = [...beforeGem.matchAll(/(?:^|[,\s]|and\s+)(\d+)\s+(?=[a-z-]|$)/gi)].map((m) => Number(m[1]));
  if (countNums.length > 0) {
    count = countNums.reduce((a, b) => a + b, 0);
  }

  // 主石重量與並列各石重
  let weight = null;
  let weightsList = [];
  const mWeightsList = primaryLine.match(
    /\b(?:of|weighing)\s+((?:\d+(?:\.\d+)?\s*,\s*)+\d+(?:\.\d+)?\s+and\s+\d+(?:\.\d+)?)\s*carats?/i
  );
  if (mWeightsList) {
    weightsList = [...mWeightsList[1].matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])).filter((n) => n > 0);
    if (weightsList.length >= 2) {
      weight = Number(weightsList.reduce((a, b) => a + b, 0).toFixed(2));
    }
  }
  if (weight === null) {
    const mPairWt = primaryLine.match(
      /\b(?:of|weighing)\s+(\d+(?:\.\d+)?)\s*(?:carats?\s*)?and\s+(\d+(?:\.\d+)?)\s*carats?/i
    );
    if (mPairWt) {
      const w1 = Number(mPairWt[1]);
      const w2 = Number(mPairWt[2]);
      if (w1 > 0 && w2 > 0) {
        weightsList = [w1, w2];
        weight = Number((w1 + w2).toFixed(2));
      }
    }
  }
  if (weight === null) {
    const mSingleWt = primaryLine.match(
      /\b(?:weighing|of)\s+(?:approximately\s+|approx\.?\s*)?(\d+(?:\.\d+)?)\s*carats?(?:\s+in\s+total)?/i
    );
    if (mSingleWt) {
      const v = Number(mSingleWt[1]);
      if (v > 0 && v < 5000) weight = Number(v.toFixed(2));
    }
  }

  // 主石顏色（主要供尖晶石等未在標題寫色的品項使用）
  let color = null;
  const mColor = primaryLine.match(/\bof\s+([a-z][a-z\s-]{2,28}?)\s+color\b/i);
  if (mColor) {
    color = mColor[1]
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }

  return { count, weight, weightsList, color, totalSumPieces };
}

/**
 * 針對保利香港 2022–2026 共通實測邊界情境進行精準結構化校對（全數透過 `normalizeLotRecord` 合法欄位傳入，不修改 `lib/*`）：
 * 1. 中文「緬甸尖晶」（省略「石」字）且英文為 SPINEL -> 鎖定 `gem_category: 'spinel'`；
 * 2. 排除「僅配石白鑽附 GIA 證書、主石彩寶本身無 8 大證書」假陽性；
 * 3. 由 `condition_en` 主石顆數與標題精準決定 `single` / `pair` / `multi`，徹底防止多石耳環／多石胸針／套組／雙異種寶石污染單石每克拉均價；
 * 4. 補齊缺克拉重拍品、多件套組加總、單主石防副石覆蓋、雙主石彩鑽、空格雙色彩鑽（如 `Fancy Deep Purple Pink`）、SSEF `moderate modification`、以及 `Malawi` / `East Africa` 產地。
 */
function buildPolyStructuredOverrides({
  nameTc,
  nameEn,
  descTc,
  descEn,
  certText,
  condText,
  preParsed,
}) {
  const overrides = {};
  const titleAll = `${nameTc} ${nameEn}`;

  // 1. 標題主石為中文「尖晶」（省「石」字）且英文首主石為 SPINEL（例：2026 HKO2626NOV #119 火烈鳥胸針）
  let gemCategory = preParsed.gem_category;
  if (/尖晶(?!石)/u.test(nameTc) && /\bSPINEL\b/i.test(nameEn) && !/^[^\w]*(?:RUBY|SAPPHIRE|EMERALD)/i.test(nameEn)) {
    const tcSpinelPos = nameTc.search(/尖晶/u);
    const tcOtherPos = nameTc.search(/紅寶|藍寶|剛玉|祖母綠|帕拉/u);
    if (tcSpinelPos >= 0 && (tcOtherPos < 0 || tcSpinelPos < tcOtherPos)) {
      gemCategory = 'spinel';
      overrides.gem_category = 'spinel';
    }
  }

  // 2. 排除僅配石白鑽帶 GIA 證書之假陽性
  if (isAccentWhiteDiamondCertsOnly({ gemCategory, descTc, descEn, certText, condText })) {
    return { skip: true, skipReason: 'accent_white_diamond_certs_only', overrides };
  }

  if (!gemCategory) {
    return { skip: false, overrides };
  }

  const condInfo = parseConditionPrimaryStone(condText, gemCategory);
  const isSuiteTitle =
    preParsed.jewelry_type === 'Suite / Parure' ||
    /(?:套裝|套組|一組[兩三四]件)/u.test(`${titleAll} ${descTc}`) ||
    /\bSET\s+OF\b/i.test(nameEn);

  // 3. 偵測「雙不同 7 大寶石主石」（例：1.30ct 藍寶 + 1.00ct 紅寶；4.26ct 藍寶 + 2.29ct 紅寶；16.84ct 藍寶 + 5.56ct 尖晶套組）
  const dualDifferentMainGems =
    /(\d+(?:\.\d+)?)\s*克拉[^配]+?(?:及|與|、)\s*(\d+(?:\.\d+)?)\s*克拉[^配]*?(?:紅寶|藍寶|剛玉|祖母綠|尖晶|變石|帕拉)/u.test(
      nameTc
    ) &&
    !/(\d+(?:\.\d+)?)\s*(?:克拉)?(?:及|與)\s*(\d+(?:\.\d+)?)\s*克拉(?:緬甸|哥倫比亞|克什米爾|斯里蘭卡|莫桑比克|巴西|坦桑尼亞|馬達加斯加)?[^及與]*?(?:耳環|耳夾|鑽石)/u.test(
      nameTc
    );
  const hasExplicitDualDiffEn =
    /\b\d+(?:\.\d+)?\s*CARAT\s+[A-Z\s']+?(?:SAPPHIRE|RUBY|EMERALD|SPINEL)\b[^,]*?(?:AND|,)\s*\d+(?:\.\d+)?\s*CARAT\s+[A-Z\s']+?(?:SAPPHIRE|RUBY|EMERALD|SPINEL)\b/i.test(
      nameEn
    ) ||
    /\b(?:SAPPHIRE\s+OF\s+\d+(?:\.\d+)?\s*CARATS?,\s*RUBY\s+OF\s+\d+(?:\.\d+)?\s*CARATS?|RUBY\s+OF\s+\d+(?:\.\d+)?\s*CARATS?,\s*SAPPHIRE\s+OF\s+\d+(?:\.\d+)?\s*CARATS?)\b/i.test(
      descEn
    );

  // 4. 偵測多主石彩鑽戒（同時主鑲 >= 2 顆不同 Fancy 彩鑽，例：2024 HKO2624MAY #1209）
  const multiFancyMatches = [
    ...descEn.matchAll(
      /\bfancy\s+(?:(?:light|intense|vivid|deep|dark)\s+)?(?:[a-z]+\s+){0,2}diamond\s+(?:weighing|of)\s+(\d+(?:\.\d+)?)\s*carats?\b/gi
    ),
  ];

  // 5. 偵測多顆垂墜耳環或證書僅測單顆小尺寸卻共重 >= 15ct 之密鑲多石耳環（例：2022 #2137、2026 HKO2626NOV #120/#163）
  const hasMultiFringe = /suspending\s+fringes\s+of\s+(\d+)\s+/i.test(descEn);
  const titleTotalMatch =
    nameTc.match(/(?:共重|總重)\s*約?\s*(\d+(?:\.\d+)?)\s*克拉/u) ||
    nameEn.match(/\bTOTAL\s+OF\s+(?:APPROX(?:IMATELY)?\.?\s*)?(\d+(?:\.\d+)?)\s*CARATS?\b/i);
  const titleTotalCt = titleTotalMatch ? Number(Number(titleTotalMatch[1]).toFixed(2)) : null;

  const certMeasuresSmallSingleStone =
    preParsed.jewelry_type === 'Earrings' &&
    titleTotalCt !== null &&
    titleTotalCt >= 15 &&
    /measuring\s+(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*mm/i.test(certText) &&
    (() => {
      const mm = certText.match(/measuring\s+(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*mm/i);
      return mm && Number(mm[1]) <= 9 && Number(mm[2]) <= 9;
    })();

  // --- 決定最終結構與克拉重 ---
  if (multiFancyMatches.length >= 2 && preParsed.jewelry_type !== 'Earrings') {
    const weights = multiFancyMatches.map((m) => Number(m[1])).filter((n) => n > 0);
    overrides.setting_structure = 'multi';
    overrides.exclude_from_single_stats = true;
    overrides.carat_weight = Number(weights.reduce((a, b) => a + b, 0).toFixed(2));
    overrides.single_stone_carat = null;
    overrides.stone_weights_ct = weights;
    // 主彩鑽淨度取自第一張含 fancy 的證書行（避免抓到副石白鑽的 IF）
    const firstFancyCert = certText.split('\n').find((l) => /fancy/i.test(l));
    if (firstFancyCert) {
      const mClar = firstFancyCert.match(/\b(FL|IF|VVS1|VVS2|VS1|VS2|SI1|SI2|I1|I2|I3)\b/);
      if (mClar) overrides.diamond_clarity = mClar[1].toUpperCase();
    }
  } else if (isSuiteTitle || dualDifferentMainGems || hasExplicitDualDiffEn) {
    overrides.setting_structure = 'multi';
    overrides.exclude_from_single_stats = true;
    overrides.single_stone_carat = null;

    if (titleTotalCt !== null) {
      overrides.carat_weight = titleTotalCt;
    } else if (condInfo.totalSumPieces !== null) {
      overrides.carat_weight = condInfo.totalSumPieces;
    } else if (/ring[^;\n]*?weighing\s*(?:approximately\s*)?(\d+(?:\.\d+)?)\s*carats?/i.test(descEn) &&
               /earrings?[^;\n]*?weighing\s*(?:approximately\s*)?(\d+(?:\.\d+)?)\s*carats?\s*in\s*total/i.test(descEn)) {
      const m1 = descEn.match(/ring[^;\n]*?weighing\s*(?:approximately\s*)?(\d+(?:\.\d+)?)\s*carats?/i);
      const m2 = descEn.match(/earrings?[^;\n]*?weighing\s*(?:approximately\s*)?(\d+(?:\.\d+)?)\s*carats?\s*in\s*total/i);
      overrides.carat_weight = Number((Number(m1[1]) + Number(m2[1])).toFixed(2));
    } else if (preParsed.carat_weight === null && condInfo.weight !== null) {
      overrides.carat_weight = condInfo.weight;
    }
    if (condInfo.weightsList.length >= 2) {
      overrides.stone_weights_ct = condInfo.weightsList;
    }
  } else if (
    (condInfo.count !== null && condInfo.count >= 3) ||
    hasMultiFringe ||
    certMeasuresSmallSingleStone ||
    (titleTotalCt !== null && preParsed.jewelry_type !== 'Earrings' && !/\bPAIR\s+OF\b|一對/i.test(titleAll))
  ) {
    overrides.setting_structure = 'multi';
    overrides.exclude_from_single_stats = true;
    overrides.single_stone_carat = null;

    if (titleTotalCt !== null) {
      overrides.carat_weight = titleTotalCt;
    } else if (condInfo.weight !== null) {
      overrides.carat_weight = condInfo.weight;
    }
    if (condInfo.weightsList.length >= 2) {
      overrides.stone_weights_ct = condInfo.weightsList;
    }
  } else if (condInfo.count === 2 && preParsed.jewelry_type === 'Earrings') {
    overrides.setting_structure = 'pair';
    overrides.exclude_from_single_stats = false;
    // 若標題／證書已由 preParsed 精準解析出雙石重（如 4.52 & 3.39），優先保留，防止 condition_en 筆誤覆蓋
    if (Array.isArray(preParsed.stone_weights_ct) && preParsed.stone_weights_ct.length === 2) {
      overrides.stone_weights_ct = preParsed.stone_weights_ct;
      const sum = Number((preParsed.stone_weights_ct[0] + preParsed.stone_weights_ct[1]).toFixed(2));
      overrides.carat_weight = sum;
      overrides.single_stone_carat = Number((sum / 2).toFixed(2));
    } else if (condInfo.weightsList.length === 2) {
      overrides.stone_weights_ct = condInfo.weightsList;
      const sum = Number((condInfo.weightsList[0] + condInfo.weightsList[1]).toFixed(2));
      overrides.carat_weight = sum;
      overrides.single_stone_carat = Number((sum / 2).toFixed(2));
    } else if (titleTotalCt !== null) {
      overrides.carat_weight = titleTotalCt;
      overrides.single_stone_carat = Number((titleTotalCt / 2).toFixed(2));
    } else if (preParsed.carat_weight === null && condInfo.weight !== null) {
      overrides.carat_weight = condInfo.weight;
      overrides.single_stone_carat = Number((condInfo.weight / 2).toFixed(2));
    }
  } else {
    // 單主石判定：嚴格限於非耳環／非一對／非套裝／非共重之拍品，且僅檢查標題「配」字以前之主石段
    const isNonPairSingleTitle =
      preParsed.jewelry_type !== 'Earrings' &&
      !/(?:耳環|耳墜|耳夾|套裝|套組|總重|共重|一對|\bPAIR\s+OF\b|\bSET\s+OF\b|\bTOTAL\s+OF\b|\bEARRINGS?\b)/i.test(
        titleAll
      );
    const tcMainSegment = nameTc.split(/配/u)[0] || nameTc;
    const singleTitleCtMatch = tcMainSegment.match(/(?<![\d.及與和、])(\d+(?:\.\d+)?)\s*克拉(?!.*(?:及|與|總重|共重))/u);
    const condSaysOneStone = condInfo.count === 1 && isNonPairSingleTitle;

    if (condSaysOneStone || (isNonPairSingleTitle && singleTitleCtMatch)) {
      overrides.setting_structure = 'single';
      overrides.exclude_from_single_stats = false;
      const chosenCt = singleTitleCtMatch
        ? Number(Number(singleTitleCtMatch[1]).toFixed(2))
        : preParsed.carat_weight ?? condInfo.weight;
      if (chosenCt && chosenCt > 0 && chosenCt < 500) {
        overrides.carat_weight = chosenCt;
        overrides.single_stone_carat = chosenCt;
        overrides.stone_weights_ct = [chosenCt];
      }
    } else if (preParsed.carat_weight === null && condInfo.weight !== null) {
      overrides.carat_weight = condInfo.weight;
      if (preParsed.setting_structure === 'single') {
        overrides.single_stone_carat = condInfo.weight;
        overrides.stone_weights_ct = [condInfo.weight];
      } else if (preParsed.setting_structure === 'pair') {
        overrides.single_stone_carat = Number((condInfo.weight / 2).toFixed(2));
      }
    }
  }

  // 6. 雙主石耳環若兩顆重量列在 condition_en（如 2026 HKO2626NOV #126: 2.02 ct and 2.01ct），補齊 stone_weights_ct
  if ((overrides.setting_structure || preParsed.setting_structure) === 'pair' && !overrides.stone_weights_ct) {
    const mCondPair = condText.match(/\b(\d+(?:\.\d+)?)\s*cts?\s+and\s+(\d+(?:\.\d+)?)\s*cts?\b/i);
    if (mCondPair) {
      const w1 = Number(mCondPair[1]);
      const w2 = Number(mCondPair[2]);
      if (w1 > 0 && w2 > 0) {
        overrides.stone_weights_ct = [w1, w2];
        const sum = Number((w1 + w2).toFixed(2));
        overrides.carat_weight = sum;
        overrides.single_stone_carat = Number((sum / 2).toFixed(2));
      }
    }
  }

  // 7. 彩鑽空格雙色補強（例：2023 #584 `FANCY DEEP PURPLE PINK`）與無 Fancy 棕黃彩鑽顏色（例：2026 #2032 `brown-yellow`）
  if (gemCategory === 'colored_diamond') {
    const mSpacedDual = `${nameEn}\n${descEn}\n${certText}`.match(
      /\b(Fancy(?:\s+(?:Light|Intense|Vivid|Deep|Dark))?)\s+(Purple|Pink|Yellow|Orange|Green|Blue|Brown|Gray|Grey)\s+(Pink|Yellow|Orange|Green|Blue|Brown|Gray|Grey|Purple|Red|Violet)\b/i
    );
    if (mSpacedDual && mSpacedDual[2].toLowerCase() !== mSpacedDual[3].toLowerCase()) {
      const cap = (w) => w.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
      const fullGrade = `${cap(mSpacedDual[1])} ${cap(mSpacedDual[2])}-${cap(mSpacedDual[3])}`;
      if (!preParsed.diamond_color_grade || fullGrade.length > preParsed.diamond_color_grade.length) {
        overrides.diamond_color_grade = fullGrade;
        overrides.color = fullGrade;
      }
    }
    if (!overrides.color && !preParsed.color) {
      const mNonFancyHue = `${descEn}\n${condText}`.match(/\b(brown[-\s]?yellow|yellow[-\s]?brown|brownish[-\s]?yellow)\b/i);
      if (mNonFancyHue) {
        overrides.color = mNonFancyHue[1]
          .trim()
          .replace(/\s+/g, '-')
          .replace(/\b\w/g, (c) => c.toUpperCase());
      }
    }
  }

  // 8. SSEF 祖母綠 `indications of moderate modification`（省略 clarity）補齊油度
  if (gemCategory === 'emerald' && !preParsed.treatment) {
    const tSrc = `${certText}\n${descEn}`;
    if (/\bno\s+indications?\s+of\s+modification\b/i.test(tSrc)) {
      overrides.treatment = 'No Oil';
    } else if (/\binsignificant\s+modification\b/i.test(tSrc)) {
      overrides.treatment = 'Insignificant Oil';
    } else if (/\bminor\s+modification\b/i.test(tSrc)) {
      overrides.treatment = 'Minor Oil';
    } else if (/\bmoderate\s+modification\b/i.test(tSrc)) {
      overrides.treatment = 'Moderate Oil';
    } else if (/\b(?:significant|heavy|major)\s+modification\b/i.test(tSrc)) {
      overrides.treatment = 'Significant Oil';
    }
  }

  // 9. 補齊證書明示之 Malawi / East Africa 產地，並防雙寶石套組主石產地被副石覆蓋（例：2026 HKF2626 #2003 馬達加斯加藍寶+緬甸尖晶）
  if (!preParsed.origin) {
    const oSrc = `${nameTc}\n${nameEn}\n${certText}`;
    if (/\bMalawi\b|馬拉威|馬拉維/i.test(oSrc)) {
      overrides.origin = 'Malawi';
    } else if (/\bEast\s+Africa\b|東非/i.test(oSrc)) {
      overrides.origin = 'East Africa';
    }
  } else if (dualDifferentMainGems && gemCategory === 'sapphire' && /馬達加斯加[^及與]*藍寶|MADAGASCAR[^,&]*SAPPHIRE/i.test(titleAll)) {
    overrides.origin = 'Madagascar';
    overrides.origin_detail = null;
  }

  // 10. 尖晶石顏色由 condition_en 主石行補齊／防配石「粉色剛玉」污染；藍寶主石防配石「粉紅色剛玉」污染成 Pink
  if (gemCategory === 'spinel') {
    const spinelColor =
      condInfo.color ||
      (() => {
        const m = condText.match(/of\s+([a-z][a-z\s-]{2,28}?)\s+color/i);
        return m ? m[1].trim().replace(/\s+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : null;
      })();
    if (spinelColor) overrides.color = spinelColor;
  } else if (gemCategory === 'sapphire' && preParsed.color === 'Pink' && !/粉紅?色?(?:藍寶|剛玉)|PINK\s+SAPPHIRE/i.test(nameTc.split(/配|、/)[0] + ' ' + nameEn.split(',')[0])) {
    if (/\bblue\s+color\b|藍寶石/i.test(`${nameTc.split('配')[0]} ${condText}`)) {
      overrides.color = 'Blue';
    }
  }

  return { skip: false, overrides };
}

/**
 * 將單筆原始拍品轉換為 normalizeLotRecord 輸入
 */
function buildRawLotInput(saleroom, lot) {
  const lotNumber = lot.lot_id !== undefined && lot.lot_id !== null ? String(lot.lot_id).trim() : '';
  const nameTc = cleanHtml(lot.name_tc, { singleLine: true });
  const nameEn = cleanHtml(lot.name_en, { singleLine: true });
  const descTc = cleanHtml(lot.description_tc);
  const descEn = cleanHtml(lot.description_en);
  const condText = cleanHtml(lot.condition_en || lot.condition_tc);
  const essayTc = cleanHtml(lot.lots_essay_tc);
  const essayEn = cleanHtml(lot.lots_essay_en);

  // 萃取 lot_attr 內之證書與品牌
  const attrs = Array.isArray(lot.lot_attr) ? lot.lot_attr : [];
  const certAttrParts = [];
  let explicitBrand = null;
  for (const attr of attrs) {
    if (!attr?.key) continue;
    const vEn = cleanHtml(attr.value_en);
    const vTc = cleanHtml(attr.value_tc);
    if (attr.key === 'certificate') {
      if (vEn) certAttrParts.push(vEn);
      else if (vTc) certAttrParts.push(vTc);
    } else if (attr.key === 'brand') {
      explicitBrand = cleanHtml(vEn || vTc, { singleLine: true }) || null;
    }
  }

  const rawCertText = certAttrParts.join('\n');
  const certText = enrichCertTextFromCondition(rawCertText, condText);

  // 單品與專場更正公告
  const lotNotice = [
    cleanHtml(lot.saleroom_notice_message_tc),
    cleanHtml(lot.saleroom_notice_message_en),
    extractSaleroomNoticeForLot(saleroom.saleroom_notice_tc, lotNumber),
    extractSaleroomNoticeForLot(saleroom.saleroom_notice_en, lotNumber),
  ]
    .filter(Boolean)
    .join('\n');
  const isWithdrawn = /(?:此拍品撤拍|本拍品撤拍|lot\s+is\s+withdrawn|withdrawn\s+from)/i.test(lotNotice);

  // 若英文標題誤填為來源（如 "Property of an Important Collector"），改置於 subtitle；
  // 若中文標題簡寫「尖晶」（省略「石」字）且英文首主石為 SPINEL，正規化為「尖晶石」以防配石剛玉誤搶主石分類。
  const normalizedNameTc =
    /尖晶(?!石)/u.test(nameTc) && /\bSPINEL\b/i.test(nameEn)
      ? nameTc.replace(/尖晶(?!石)/gu, '尖晶石')
      : nameTc;
  const isEnProv = /^(?:the\s+)?property\s+of\s+/i.test(nameEn);
  const title = normalizedNameTc && nameEn && !isEnProv ? `${normalizedNameTc} | ${nameEn}` : normalizedNameTc || nameEn;
  const subtitle = isEnProv ? nameEn : null;

  // 合併中英文完整敘述＋證書明細＋更正公告（避免重複貼入已完全存在於 descEn 中的證書文字）
  const descParts = [];
  if (descTc) descParts.push(descTc);
  if (descEn && descEn !== descTc) descParts.push(descEn);
  if (certText) {
    const normDesc = `${descTc}\n${descEn}`.replace(/\s+/g, ' ');
    const normCert = certText.replace(/\s+/g, ' ');
    if (!normDesc.includes(normCert.slice(0, Math.min(48, normCert.length)))) {
      descParts.push(`Certificates:\n${certText}`);
    }
  }
  if (lotNotice) descParts.push(`Saleroom Notice:\n${lotNotice}`);
  const description = descParts.join('\n\n').trim();

  const catalogueNote = [essayTc, essayEn].filter(Boolean).join('\n\n').trim() || undefined;

  // 預解析並套用保利香港邊界校對
  const preParsed = parseGemLot({
    title,
    subtitle,
    description,
    catalogue_note: catalogueNote,
    brand_signed: explicitBrand,
  });

  const { skip, skipReason, overrides } = buildPolyStructuredOverrides({
    nameTc,
    nameEn,
    descTc,
    descEn,
    certText,
    condText,
    preParsed,
  });

  if (skip) {
    return { skip: true, skipReason };
  }

  // 拍賣日期：網拍優先採結標日，實體拍採專場開拍日
  let saleDateRaw = saleroom.saleroom_date || lot.saleroom_date || saleroom.auction_end_date;
  if (saleroom.auction_type === 'online_auction') {
    saleDateRaw =
      lot.lot_end_datetime || saleroom.saleroom_end_datetime || saleroom.auction_end_date || saleroom.saleroom_date;
  }
  const saleDate = String(saleDateRaw || `${TARGET_YEAR}-01-01`).slice(0, 10);

  // 價格：保利香港同時回傳實值落槌價 hammer_price 與含 20% 買家佣金成交價 sold_price（幣別 HKD）
  const rawSold = Number(lot.sold_price || 0);
  const rawHammer = Number(lot.hammer_price || 0);
  let realizedPriceOrig = rawSold > 0 ? Math.round(rawSold) : null;
  let hammerPriceOrig = null;
  if (rawSold > 0 && rawHammer > 0 && rawSold > rawHammer) {
    hammerPriceOrig = Math.round(rawHammer);
    realizedPriceOrig = Math.round(rawSold);
  } else if (rawSold > 0) {
    realizedPriceOrig = Math.round(rawSold);
  } else if (rawHammer > 0) {
    hammerPriceOrig = Math.round(rawHammer);
  }

  const statusStr = String(lot.lot_status || '').trim().toLowerCase();
  const isSold =
    !isWithdrawn &&
    !['unsold', 'bought_in', 'pass', 'passed', 'withdrawn'].includes(statusStr) &&
    (realizedPriceOrig > 0 || hammerPriceOrig > 0);

  const imageUrls = extractImageUrls(lot.images);
  const lotUrl = `${WEB_BASE}/tc/lot/${encodeURIComponent(lot.uid)}`;

  const saleNameTc = cleanHtml(saleroom.saleroom_name_tc, { singleLine: true });
  const saleNameEn = cleanHtml(saleroom.saleroom_name_en, { singleLine: true });
  const saleTitle = saleNameTc && saleNameEn ? `${saleNameTc} (${saleNameEn})` : saleNameTc || saleNameEn;

  return {
    skip: false,
    raw: {
      auction_house: HOUSE,
      sale_id: saleroom.sales_no || saleroom.uid,
      sale_title: saleTitle,
      sale_location: 'Hong Kong',
      sale_date: saleDate,
      lot_number: lotNumber || lot.uid,
      lot_url: lotUrl,
      image_url: imageUrls[0] || null,
      image_urls: imageUrls,
      title,
      subtitle,
      description,
      catalogue_note: catalogueNote,
      brand_signed: explicitBrand,
      currency: 'HKD',
      estimate_low_orig: Number(lot.estimate_start_price) > 0 ? Math.round(Number(lot.estimate_start_price)) : null,
      estimate_high_orig: Number(lot.estimate_end_price) > 0 ? Math.round(Number(lot.estimate_end_price)) : null,
      hammer_price_orig: hammerPriceOrig,
      realized_price_orig: realizedPriceOrig,
      is_sold: isSold,
      status: isWithdrawn ? 'withdrawn' : lot.lot_status || '',
      ...overrides,
    },
  };
}

/**
 * 抓取或從快取載入該年份原始 API 快照
 */
async function fetchOrLoadSnapshot(cachePath) {
  if (cachePath && fs.existsSync(cachePath)) {
    console.log(`[polyhk-${TARGET_YEAR}] 由快取載入原始資料：${cachePath}`);
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  }

  console.log(`[polyhk-${TARGET_YEAR}] 單執行緒低頻抓取 ${TARGET_YEAR} 年專場列表...`);
  const allSalerooms = await fetchYearSalerooms(TARGET_YEAR);
  const targetSalerooms = allSalerooms.filter(shouldFetchSaleroom);
  const skippedLux = allSalerooms
    .filter((s) => {
      const name = `${s?.saleroom_name_tc || ''} ${s?.saleroom_name_en || ''}`;
      const isLux = s?.department?.uid === JEWELRY_DEPT_UID || /珠寶|璀璨|尚品|Jewel/i.test(name);
      return isLux && !shouldFetchSaleroom(s);
    })
    .map((s) => ({
      uid: s.uid,
      sales_no: s.sales_no || null,
      name_tc: cleanHtml(s.saleroom_name_tc, { singleLine: true }),
      name_en: cleanHtml(s.saleroom_name_en, { singleLine: true }),
      saleroom_date: s.saleroom_date || null,
      reason: 'watch_or_handbag_only_saleroom',
    }));

  const saleroomLots = {};
  for (const saleroom of targetSalerooms) {
    console.log(
      `[polyhk-${TARGET_YEAR}] 抓取專場 ${saleroom.sales_no || saleroom.uid} (${cleanHtml(saleroom.saleroom_name_tc, {
        singleLine: true,
      })})...`
    );
    const lots = await fetchSaleroomLots(saleroom);
    saleroomLots[saleroom.uid] = lots;
    console.log(`[polyhk-${TARGET_YEAR}]   -> ${lots.length} 件`);
  }

  const snapshot = {
    year: TARGET_YEAR,
    fetched_at: new Date().toISOString(),
    all_year_salerooms_count: allSalerooms.length,
    target_salerooms: targetSalerooms,
    skipped_lux_salerooms: skippedLux,
    saleroom_lots: saleroomLots,
  };

  if (cachePath) {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  }
  return snapshot;
}

async function main() {
  const startedAt = new Date().toISOString();
  const fxRates = loadFxRates();
  const cachePath = getCliArgValue('--cache');

  const snapshot = await fetchOrLoadSnapshot(cachePath);
  const accepted = [];
  const seenIds = new Set();
  const rejectionReasons = {};
  const saleroomSummaries = [];
  const errors = [];

  let rawLotsFetched = 0;
  let rejectedCount = 0;

  for (const saleroom of snapshot.target_salerooms) {
    const lots = snapshot.saleroom_lots[saleroom.uid] || [];
    rawLotsFetched += lots.length;

    let srAccepted = 0;
    let srRejected = 0;

    for (const lot of lots) {
      if (lot.saleroom_id && lot.saleroom_id !== saleroom.uid) {
        errors.push(`跨專場異常：lot ${lot.uid} saleroom_id=${lot.saleroom_id} != ${saleroom.uid}`);
        continue;
      }

      const prepared = buildRawLotInput(saleroom, lot);
      if (prepared.skip) {
        rejectedCount += 1;
        srRejected += 1;
        rejectionReasons[prepared.skipReason] = (rejectionReasons[prepared.skipReason] || 0) + 1;
        continue;
      }

      const res = normalizeLotRecord(prepared.raw, fxRates, { requireUrl: true });
      if (res.accepted) {
        const v = validateRecord(res.record, { requireUrl: true });
        if (!v.valid) {
          errors.push(`validateRecord 失敗 ${res.record.id}: ${v.errors.join('；')}`);
          rejectedCount += 1;
          srRejected += 1;
          rejectionReasons.validation_failed = (rejectionReasons.validation_failed || 0) + 1;
          continue;
        }
        if (seenIds.has(res.record.id)) {
          rejectedCount += 1;
          srRejected += 1;
          rejectionReasons.duplicate_id = (rejectionReasons.duplicate_id || 0) + 1;
          continue;
        }
        seenIds.add(res.record.id);
        accepted.push(res.record);
        srAccepted += 1;
      } else {
        rejectedCount += 1;
        srRejected += 1;
        rejectionReasons[res.reason] = (rejectionReasons[res.reason] || 0) + 1;
      }
    }

    saleroomSummaries.push({
      uid: saleroom.uid,
      sales_no: saleroom.sales_no || null,
      name_tc: cleanHtml(saleroom.saleroom_name_tc, { singleLine: true }),
      name_en: cleanHtml(saleroom.saleroom_name_en, { singleLine: true }),
      auction_type: saleroom.auction_type || null,
      saleroom_date: saleroom.saleroom_date || null,
      auction_end_date: saleroom.auction_end_date || null,
      saleroom_status: saleroom.saleroom_status || null,
      lots_fetched: lots.length,
      accepted_count: srAccepted,
      rejected_count: srRejected,
    });
  }

  // 穩定排序：日期升序 -> 專場 -> 拍品編號升序
  accepted.sort((a, b) => {
    if (a.sale_date !== b.sale_date) return a.sale_date.localeCompare(b.sale_date);
    if ((a.sale_id || '') !== (b.sale_id || '')) return String(a.sale_id || '').localeCompare(String(b.sale_id || ''));
    const numA = Number(String(a.lot_number || '').replace(/[^0-9]/g, '')) || 0;
    const numB = Number(String(b.lot_number || '').replace(/[^0-9]/g, '')) || 0;
    if (numA !== numB) return numA - numB;
    return a.id.localeCompare(b.id);
  });

  // 全量最終複檢 validateRecord 確保 0 錯誤、年份一致、0 缺圖缺連結
  let validationErrorCount = 0;
  for (const rec of accepted) {
    const v = validateRecord(rec, { requireUrl: true });
    if (!v.valid) {
      validationErrorCount += 1;
      errors.push(`最終驗證失敗 ${rec.id}: ${v.errors.join('；')}`);
    }
    if (rec.auction_year !== TARGET_YEAR) {
      validationErrorCount += 1;
      errors.push(`年份異常 ${rec.id}: auction_year=${rec.auction_year} != ${TARGET_YEAR}`);
    }
  }
  if (validationErrorCount > 0) {
    throw new Error(`最終驗證失敗（${validationErrorCount} 筆），中止寫入！`);
  }

  const categoryBreakdown = {};
  const labBreakdown = {};
  const structureBreakdown = { single: 0, pair: 0, multi: 0 };
  for (const rec of accepted) {
    categoryBreakdown[rec.gem_category] = (categoryBreakdown[rec.gem_category] || 0) + 1;
    structureBreakdown[rec.setting_structure] = (structureBreakdown[rec.setting_structure] || 0) + 1;
    for (const lab of rec.certificate_labs) {
      labBreakdown[lab] = (labBreakdown[lab] || 0) + 1;
    }
  }

  const outDir = path.join(PROJECT_ROOT, 'data', 'raw', HOUSE);
  fs.mkdirSync(outDir, { recursive: true });
  const dataPath = path.join(outDir, `${TARGET_YEAR}.json`);
  const metaPath = path.join(outDir, `${TARGET_YEAR}.meta.json`);

  const meta = {
    house: HOUSE,
    year: TARGET_YEAR,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    status: errors.length === 0 ? 'completed' : 'completed_with_warnings',
    total_year_salerooms: snapshot.all_year_salerooms_count,
    sales_scanned: snapshot.target_salerooms.length,
    sales_with_accepted_lots: saleroomSummaries.filter((s) => s.accepted_count > 0).length,
    raw_lots_fetched: rawLotsFetched,
    accepted_count: accepted.length,
    rejected_count: rejectedCount,
    validation_errors: validationErrorCount,
    category_breakdown: categoryBreakdown,
    structure_breakdown: structureBreakdown,
    certificate_lab_breakdown: labBreakdown,
    rejection_reasons: rejectionReasons,
    salerooms: saleroomSummaries,
    excluded_same_dept_salerooms: snapshot.skipped_lux_salerooms || [],
    fx_source: fxRates.source,
    fx_updated_at: fxRates.updated_at,
    notes: [
      '保利香港 API 分頁為 0-indexed（page=0 為第 1 頁），使用 saleroom_id 精準篩選並核驗每筆拍品歸屬。',
      '全數實體與網拍珠寶專場皆同時公布落槌價 hammer_price 與含 20% 買家佣金成交價 sold_price（幣別 HKD），標註 hammer_price_source: "reported"。',
      '原拍品連結統一使用全域唯一 https://www.polyauction.com.hk/tc/lot/<uid>（已驗證 HTTP 200 且與 Angular 路由相容，防止跨年同名 page_url 碰撞去重）。',
    ],
    errors,
  };

  fs.writeFileSync(dataPath, `${JSON.stringify(accepted, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log(
    `[polyhk-${TARGET_YEAR}] 完成：${meta.sales_scanned} 場（有收錄 ${meta.sales_with_accepted_lots} 場）、掃描 ${rawLotsFetched} 件、收錄 ${accepted.length} 件、驗證錯誤 0`
  );
  console.log(`  寶石分佈：${JSON.stringify(categoryBreakdown)}`);
  console.log(`  結構分佈：${JSON.stringify(structureBreakdown)}`);
  console.log(`  證書分佈：${JSON.stringify(labBreakdown)}`);
  console.log(`  拒收統計：${JSON.stringify(rejectionReasons)}`);
}

main().catch((err) => {
  console.error(`[polyhk-${TARGET_YEAR}] 執行失敗：`, err.message || err);
  process.exit(1);
});
