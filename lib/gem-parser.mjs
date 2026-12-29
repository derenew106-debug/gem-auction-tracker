/**
 * 彩色寶石國際拍賣中英文語意解析器（lib/gem-parser.mjs）
 * 支援 Christie's / Sotheby's / Phillips / Bonhams 英文圖錄與保利香港繁體／簡體中文圖錄：
 * 1. 7 大目標彩色寶石分類（嚴格排除 D–Z 白鑽與非目標寶石、區分主石與配石）
 * 2. 8 大國際鑑定證書萃取（GIA, SSEF, Gübelin, AGL, GRS, AIGS, Lotus, CGL）與 Appendix 附信標記
 * 3. 珠寶結構（single / pair / multi）與主石克拉重／雙主石單顆重拆解
 * 4. 顏色與商業色名、彩鑽等級＋淨度＋Type、產地、處理、切工、珠寶品項、大牌簽名
 */

export const ALLOWED_GEM_CATEGORIES = Object.freeze([
  'ruby',
  'sapphire',
  'alexandrite',
  'colored_diamond',
  'paraiba',
  'emerald',
  'spinel',
]);

export const GEM_CATEGORY_ZH = Object.freeze({
  ruby: '紅寶石',
  sapphire: '藍寶石',
  alexandrite: '亞歷山大變石',
  colored_diamond: '彩色鑽石',
  paraiba: '帕拉依巴碧璽',
  emerald: '祖母綠',
  spinel: '尖晶石',
});

export const APPROVED_CERTIFICATE_LABS = Object.freeze([
  'GIA',
  'SSEF',
  'Gübelin',
  'AGL',
  'GRS',
  'AIGS',
  'Lotus',
  'CGL',
]);

export const TREATMENT_ZH_MAP = Object.freeze({
  'No Heat': '無燒',
  Heated: '加熱',
  'No Oil': '無油',
  'Insignificant Oil': '極微油',
  'Minor Oil': '微油',
  'Moderate Oil': '中油',
  'Significant Oil': '重油',
  'Natural Color': '天然色',
  'Treated Color': '優化改色',
});

/**
 * 強制排除的合成／人造寶石關鍵詞
 */
const SYNTHETIC_PATTERNS = [
  /\bsynthetic\s+(?:ruby|rubies|sapphire|sapphires|emerald|emeralds|spinel|alexandrite|diamond)\b/i,
  /\b(?:lab|laboratory)[-\s]?grown\s+(?:diamond|ruby|rubies|sapphire|sapphires|emerald|emeralds|spinel|alexandrite)s?\b/i,
  /\b(?:imitation|simulated|cultured\s+emerald|glass[-\s]?filled|lead[-\s]?glass)\b/i,
  /(?:合成紅寶石|合成藍寶石|合成祖母綠|合成鑽石|培育鑽石|實驗室培育|人造紅寶|人造藍寶|人造祖母綠)/u,
];

/**
 * 明確屬於 D–Z 無色／近無色／微黃／淡黃白鑽（非 Fancy Color）之訊號
 */
const WHITE_DIAMOND_GRADE_REGEX =
  /\b(?:[D-Z]\s*(?:colour|color)\b|[D-Z]\s*(?:to|-)\s*[E-Z]\s*(?:colour|color|range)\b|(?:colour|color)(?:\s+grade)?\s+(?:of|is|as|[:：])\s*[D-Z](?:\s*(?:to|-)\s*[E-Z])?\b|(?:colour|color)\s*[:：]\s*[D-Z]\b|(?:faint|very\s+light|light)\s+(?:yellow|brown|pink|blue|gray|grey|green)(?!\s*diamond\s*,?\s*fancy))/i;

const CHINESE_WHITE_DIAMOND_REGEX =
  /(?:[D-Z]\s*色|無色鑽石|无色钻石|白鑽(?!配)|微黃鑽|淡黃鑽(?!.*(?:淡彩|彩黃|濃彩|豔彩|艷彩)))/u;

/**
 * 英文 GIA Fancy Color 彩鑽色級正則（支援 `-ish` 副色修飾詞與雙主色連字如 `Fancy Vivid Orange-Yellow` / `Fancy Purple-Pink`）
 */
const FANCY_INTENSITY_EN = '(?:Fancy\\s+(?:Light|Intense|Vivid|Deep|Dark)|Fancy)';
const FANCY_MODIFIERS_EN =
  '(?:(?:Slightly|Very|Faint|Light|Dark)?\\s*(?:Yellowish|Pinkish|Purplish|Orangy|Orangey|Greenish|Bluish|Blueish|Brownish|Grayish|Greyish|Violetish|Reddish)[\\s-]+){0,2}';
const FANCY_HUE_EN = '(?:Yellow|Pink|Blue|Green|Orange|Red|Purple|Violet|Brown|Gray|Grey|Chameleon)';

const FANCY_COLOR_GRADE_EN_REGEX = new RegExp(
  `\\b(${FANCY_INTENSITY_EN}\\s+${FANCY_MODIFIERS_EN}${FANCY_HUE_EN}(?:-${FANCY_MODIFIERS_EN}${FANCY_HUE_EN})?)\\b`,
  'i'
);

/**
 * 英文標題常見彩鑽簡寫（不含 Yellow Diamond，因 Yellow Diamond 若無 Fancy 可能是 W-Z 淡黃白鑽，需額外檢查）
 */
const COLORED_DIAMOND_TITLE_HUE_EN =
  /\b(Fancy\s+(?:Light|Intense|Vivid|Deep|Dark)?\s*(?:Colou?red\s+)?Diamond|(?:Pink|Blue|Red|Green|Orange|Purple|Violet|Chameleon)\s+Diamond|Colou?red\s+Diamond)\b/i;

/**
 * 中文彩鑽色級正則
 */
const FANCY_COLOR_ZH_REGEX =
  /(豔彩|艷彩|艳彩|濃彩|浓彩|深彩|暗彩|淡彩|天然彩|彩)\s*(帶紫|帶橘|帶橙|帶綠|帶藍|帶棕|帶灰|帶粉|帶黃|偏紫|偏橘|偏綠)?\s*(粉紅|粉|黃|黄|藍|蓝|綠|绿|橘|橙|紅|红|紫羅蘭|紫|棕|褐|灰)(?:色)?(?:鑽石|鑽|钻)?/u;

const CHINESE_COLORED_DIAMOND_SHORT_REGEX =
  /(?:彩鑽|彩钻|彩色鑽石|彩色钻石|粉紅鑽|粉紅鑽石|粉鑽|粉钻|藍鑽|蓝钻|藍鑽石|黃鑽|黄钻|黃鑽石|綠鑽|绿钻|橘鑽|橙鑽|紅鑽|红钻|紫鑽)/u;

/**
 * 7 大目標寶石關鍵詞（含英／中／法文，嚴格防誤判：排除 emerald-cut / 祖母綠形切工、ruby-red 等顏色形容詞）
 */
const TARGET_GEM_PATTERNS = [
  {
    category: 'paraiba',
    en: /\b(?:para[ií]ba(?:\s+tourmaline)?|tourmaline\s+para[ií]ba|cuprian\s+tourmaline|copper[-\s]bearing\s+tourmaline)\b/i,
    zh: /(?:帕拉[依伊]巴(?:碧璽|碧玺|電氣石)?|含銅碧璽|含铜碧玺)/u,
  },
  {
    category: 'alexandrite',
    en: /\b(?:alexandrites?|chrysoberyl\s+alexandrite)\b/i,
    zh: /(?:亞歷山大變石|亞歷山大石|亚历山大变石|金綠寶石變石|(?<![色轉])變石)/u,
  },
  {
    category: 'ruby',
    en: /\b(?:rub(?:y|ies|is)(?!\s*-\s*red\b))\b/i,
    zh: /(?:紅寶石|红宝石|紅寶(?![色調]))/u,
  },
  {
    category: 'sapphire',
    en: /\b(?:sapphires?(?!\s*-\s*blue\b)|saphirs?|padparadscha)\b/i,
    zh: /(?:藍寶石|蓝宝石|藍寶(?![色調])|帕帕拉恰|帕德瑪|蓮花剛玉|(?:粉紅|粉色|黃|橙|橘|紫|藍|星光|變色)(?:色)?剛玉)/u,
  },
  {
    category: 'emerald',
    // 排除英文並列切工如 "Emerald and baguette-cut diamonds" / "Square emerald, old, triangle and rectangle-cut diamonds" / "emerald brilliant"；並正確支援 Unicode 法文 Émeraude
    en: /(?:(?<![A-Za-zÀ-ÖØ-öø-ÿ])emeralds?(?!\s*[-\s]?\s*(?:cut|shaped|shape|green|brilliant)\b)(?!\s*(?:,|and|or)\s+[a-z0-9,\s-]{1,65}?-(?:cut|shaped)\s+(?:diamonds?|diamants?)\b)\b|(?<![A-Za-zÀ-ÖØ-öø-ÿ])[eé]meraudes?(?!\s*[-\s]?\s*(?:taille|cut)\b)(?![A-Za-zÀ-ÖØ-öø-ÿ]))/iu,
    zh: /(?:祖母[綠绿](?![形切車车色]))/u,
  },
  {
    category: 'spinel',
    en: /\b(?:spinels?|spinelles?)\b/i,
    zh: /(?:尖晶石|紅尖晶|粉尖晶|鈷藍尖晶)/u,
  },
];

/**
 * 常見非目標主寶石（用於避免如「翡翠配紅寶石吊墜」被誤歸為紅寶石）
 */
const NON_TARGET_PRIMARY_GEMS = [
  { name: 'jadeite', en: /\b(?:jadeite|jad[eé]ite|nephrite|jade)\b/i, zh: /(?:翡翠|硬玉|和田玉|白玉)/u },
  { name: 'pearl', en: /\b(?:natural\s+pearls?|pearls?|perles?|conch\s+pearl|melo\s+pearl)\b/i, zh: /(?:珍珠|海螺珠|美樂珠|孔克珠)/u },
  { name: 'tanzanite', en: /\btanzanites?\b/i, zh: /(?:坦桑石|丹泉石)/u },
  { name: 'opal', en: /\b(?:opals?|opales?)\b/i, zh: /(?:蛋白石|歐泊|黑歐泊)/u },
  { name: 'coral', en: /\b(?:corals?|corail)\b/i, zh: /(?:珊瑚|紅珊瑚)/u },
  { name: 'aquamarine', en: /\b(?:aquamarines?|aigue[-\s]?marine)\b/i, zh: /(?:海藍寶|海藍寶石)/u },
  { name: 'turquoise', en: /\bturquoise\b/i, zh: /(?:綠松石|土耳其石)/u },
  { name: 'tourmaline', en: /\b(?:rubellite|indicolite|tourmalines?)\b/i, zh: /(?:碧璽|碧玺|盧比萊)/u },
  { name: 'garnet', en: /\b(?:tsavorite|demantoid|spessartite|mandarin\s+garnet|garnets?|grenats?)\b/i, zh: /(?:沙弗萊|翠榴石|石榴石|芬達石)/u },
  { name: 'topaz', en: /\b(?:imperial\s+topaz|topaz|topaze)\b/i, zh: /(?:拓帕石|帝王托帕石|托帕石)/u },
  { name: 'cats_eye', en: /\b(?:cat'?s[-\s]?eye(?:\s+chrysoberyl)?)\b/i, zh: /(?:貓眼石|金綠貓眼)/u },
  { name: 'peridot', en: /\b(?:peridots?|p[eé]ridots?)\b/i, zh: /(?:橄欖石)/u },
  { name: 'amethyst', en: /\b(?:amethysts?|am[eé]thystes?)\b/i, zh: /(?:紫水晶)/u },
  { name: 'kunzite', en: /\bkunzites?\b/i, zh: /(?:孔賽石|紫鋰輝石)/u },
  { name: 'morganite', en: /\bmorganites?\b/i, zh: /(?:摩根石)/u },
  { name: 'citrine', en: /\bcitrines?\b/i, zh: /(?:黃水晶)/u },
  { name: 'moonstone', en: /\bmoonstones?\b/i, zh: /(?:月光石)/u },
  { name: 'zircon', en: /\bzircons?\b/i, zh: /(?:鋯石)/u },
  { name: 'chrysoprase', en: /\bchrysoprase\b/i, zh: /(?:澳玉|綠玉髓)/u },
  { name: 'watch', en: /\b(?:wristwatch|pocket\s+watch|table\s+clock|chronograph|montre(?:\s+bracelet)?)\b/i, zh: /(?:腕錶|手錶|懷錶|座鐘)/u },
];

/**
 * 截取標題中的「主石段」（排除英文 accented/flanked/surrounded/set with 與中文 配/鑲鑽 後方配石）
 * @param {string} title
 * @returns {string}
 */
function extractTitlePrimarySegment(title) {
  if (!title) return '';
  let seg = title;
  // 中文「配」字後方通常為配石（例如「緬甸紅寶石配粉紅鑽戒指」、「約10.13克拉白鑽配粉紅鑽戒指」、「天然翡翠配紅寶石吊墜」）
  const zhAccentIdx = seg.search(
    /配(?:鑲|以|飾|白鑽|鑽|彩|粉|黃|藍|綠|紅|橘|橙|紫|紅寶|藍寶|祖母綠|尖晶|碧璽|寶石|副石|小鑽)/u
  );
  if (zhAccentIdx > 0) {
    seg = seg.slice(0, zhAccentIdx);
  }
  const enAccentIdx = seg.search(
    /\b(?:accented\s+by|flanked\s+by|surrounded\s+by|embellished\s+with|highlighted\s+by|within\s+a\s+surround\s+of)\b/i
  );
  if (enAccentIdx > 0) {
    seg = seg.slice(0, enAccentIdx);
  }
  return seg;
}

/**
 * 剝離敘述中的配石／配鑽／戒臂配鑲子句（避免白鑽主石配粉鑽配石誤判為彩鑽，或單主石抓到配鑽重量）
 * 注意：句子邊界判定不於小數點（如 1.05）中斷，並於逗號處適時收束以保留後方主石子句。
 * @param {string} text
 * @returns {string}
 */
function stripAccentDiamondClauses(text) {
  if (!text) return '';
  const nonStop = '(?:[^,.;。；\\n]|\\.(?=\\d))*';
  const optionalWeightTail = `(?:,\\s*(?:weighing|totalling|totaling|total\\s+weight|of\\s+total)${nonStop})?`;

  return text
    // 英文：within a surround/halo/border/gallery of ... diamonds
    .replace(
      new RegExp(
        `\\b(?:within\\s+a\\s+(?:surround|halo|border|frame)\\s+of|halo\\s+of|surround\\s+of)${nonStop}\\bdiamonds?\\b${nonStop}${optionalWeightTail}`,
        'gi'
      ),
      ' '
    )
    // 英文：surrounded/flanked/accented/bordered/framed/embellished/highlighted/surmounted by ... diamond(s) / pavé
    .replace(
      new RegExp(
        `\\b(?:each\\s+)?(?:flanked|surrounded|accented|bordered|framed|embellished|highlighted|surmounted|set\\s+with\\s+surrounding)\\s+by${nonStop}(?:\\bdiamonds?\\b|pav[eé])${nonStop}${optionalWeightTail}`,
        'gi'
      ),
      ' '
    )
    // 英文：shoulders/surmount/gallery/mount/band/hoop/halo set with ... diamonds
    .replace(
      new RegExp(
        `\\b(?:each\\s+|the\\s+)?(?:shoulders?|surmounts?|gallery|mounts?|mounting|band|hoop|halo|surround|frame)\\b\\s+(?:set|accented|pav[eé][-\\s]?set)\\s+with${nonStop}(?:\\bdiamonds?\\b|pav[eé])${nonStop}${optionalWeightTail}`,
        'gi'
      ),
      ' '
    )
    // 英文：accent/surrounding/flanking/remaining/shoulder/side/smaller diamonds ...
    .replace(
      new RegExp(
        `\\b(?:for\\s+)?(?:the\\s+)?(?:(?:two|pair\\s+of)\\s+)?(?:accent|surrounding|flanking|remaining|shoulder|side|smaller)(?:\\s+[a-z-]+){0,3}\\s+diamonds?\\b${nonStop}${optionalWeightTail}`,
        'gi'
      ),
      ' '
    )
    // 英文：佳士得獨立行或句首配鑽重量說明（如 "Diamonds: for an approximate total weight of 1.70 - 1.90 carats" 或 "\nDiamonds: approx. 2.50 carats"），
    // 注意此規則於 colored_diamond 不適用，故改於 extractStructureAndCarat 依 gemCategory 處理
    // 中文：配鑲...鑽石 / 鋪鑲...鑽石 / 配鑽... / 副石... / 戒臂鑲...鑽（涵蓋「鋪鑲12顆...鑽石，分別共重約0.79及1.84克拉」與「配鑲粉紅藍寶石共重2.15克拉」）
    .replace(
      /(?:配(?:鑲|以)|鋪鑲|密鑲|群鑲|圍鑲)[^，,。；;\n]*?(?:鑽石|白鑽|粉紅鑽|粉鑽|黃鑽|藍鑽|彩鑽|鑽|钻|副石|粉紅藍寶石|藍寶石|紅寶石|祖母綠|寶石)[^。；;\n]*(?:分別)?(?:共)?重[^，,。；;\n]*?克拉/gu,
      ' '
    )
    .replace(/(?:配(?:鑲|以)?|鋪鑲|密鑲|群鑲|圍鑲)[^，,。；;\n]*?(?:鑽石|白鑽|粉紅鑽|粉鑽|黃鑽|藍鑽|彩鑽|鑽|钻|副石)[^，,。；;\n]*/gu, ' ')
    .replace(/(?:副石|配石|戒臂(?:配)?鑲|周圍(?:配)?鑲)[^，,。；;\n]*?(?:鑽石|鑽|钻|克拉)[^，,。；;\n]*/gu, ' ');
}

/**
 * 掃描文字中所有目標與非目標寶石的首次出現位置
 * @param {string} text
 */
function findGemMentions(text) {
  if (!text) return [];
  const hits = [];

  // 1. 7 大目標彩寶（非彩鑽）
  for (const spec of TARGET_GEM_PATTERNS) {
    const mEn = spec.en.exec(text);
    if (mEn) {
      hits.push({ category: spec.category, isTarget: true, index: mEn.index, match: mEn[0] });
    }
    const mZh = spec.zh.exec(text);
    if (mZh) {
      hits.push({ category: spec.category, isTarget: true, index: mZh.index, match: mZh[0] });
    }
  }

  // 2. 彩鑽（明確 Fancy Color 或中文彩鑽用語）
  const mFancyEn = FANCY_COLOR_GRADE_EN_REGEX.exec(text);
  if (mFancyEn) {
    hits.push({ category: 'colored_diamond', isTarget: true, index: mFancyEn.index, match: mFancyEn[0] });
  } else {
    const mCdTitleEn = COLORED_DIAMOND_TITLE_HUE_EN.exec(text);
    if (mCdTitleEn) {
      hits.push({ category: 'colored_diamond', isTarget: true, index: mCdTitleEn.index, match: mCdTitleEn[0] });
    }
  }
  const mFancyZh = FANCY_COLOR_ZH_REGEX.exec(text);
  if (mFancyZh) {
    // 需確認其後或上下文與鑽石有關，避免將「彩紅寶」誤認（此處排除非鑽石詞）
    if (/(?:鑽|钻)/u.test(text)) {
      hits.push({ category: 'colored_diamond', isTarget: true, index: mFancyZh.index, match: mFancyZh[0] });
    }
  } else {
    const mCdZh = CHINESE_COLORED_DIAMOND_SHORT_REGEX.exec(text);
    if (mCdZh) {
      hits.push({ category: 'colored_diamond', isTarget: true, index: mCdZh.index, match: mCdZh[0] });
    }
  }

  // 3. 非目標主寶石（注意：Paraíba Tourmaline 已命中 paraiba，不應再被普通 tourmaline 蓋過）
  const hasParaiba = hits.some((h) => h.category === 'paraiba');
  for (const nt of NON_TARGET_PRIMARY_GEMS) {
    if (nt.name === 'tourmaline' && hasParaiba) continue;
    const mEn = nt.en.exec(text);
    if (mEn) {
      hits.push({ category: nt.name, isTarget: false, index: mEn.index, match: mEn[0] });
    }
    const mZh = nt.zh.exec(text);
    if (mZh) {
      hits.push({ category: nt.name, isTarget: false, index: mZh.index, match: mZh[0] });
    }
  }

  hits.sort((a, b) => a.index - b.index);
  return hits;
}

/**
 * 剝離「未經天然顏色測試」免責註腳（如 "Remaining coloured diamonds have not been tested for natural colour" / "其餘彩色鑽石未經天然顏色測試"），
 * 防止主石為白鑽或 Faint/Light 非 Fancy 鑽石時因註腳含 "coloured diamonds" 或 "natural colour" 而誤判為彩鑽或 Natural Color。
 * @param {string} text
 * @returns {string}
 */
function stripUntestedColoredDiamondNotes(text) {
  if (!text) return '';
  return text
    .replace(
      /\b(?:please\s+note\s+that\s+)?(?:the\s+)?(?:remaining\s+|accent\s+|surrounding\s+|small\s+|pink\s+|yellow\s+|blue\s+|other\s+)?colou?red\s+diamonds?\s+have\s+not\s+been\s+tested\s+for\s+natural\s+colou?r[^.;\n]*[.;]?/gi,
      ' '
    )
    .replace(
      /(?:其餘|其馀|配鑲|副石|其他)?(?:彩色鑽石|彩色钻石|彩鑽|彩钻|粉紅鑽|黃鑽)(?:均)?未經天然(?:顏色|颜色|色彩)測試[^。；;\n]*[。；;]?/gu,
      ' '
    );
}

/**
 * 剝離非 8 大白名單機構（如 GCS、IGL、IGI、HRD、IDL、EGL、Gem & Pearl Laboratory）的證書段落，
 * 防止主石僅有 GIA D–Z / Light Pink 白鑽證書，卻因非白名單實驗室對配石或同石給出 Fancy 評級而誤收為彩鑽。
 * 嚴格於換行、點列符號「•」、下一個 Accompanied by、8 大機構名稱或 OVERALL CONDITION 處停止，絕不誤刪 8 大證書。
 * @param {string} text
 * @returns {string}
 */
function stripNonApprovedLabCertClauses(text) {
  if (!text) return '';
  return text.replace(
    /(?:Accompanied\s+by\s+(?:a\s+|an\s+|copy\s+of\s+(?:a\s+|an\s+)?)?(?:report|certificate|letter)[^.;\n•]{0,40}?\b(?:from\s+)?)?\b(?:GCS|IGL|IGI|HRD|IDL|International\s+Diamond\s+Laborator(?:y|ies)|Gem\s*(?:&|and)\s*Pearl\s+Laboratory|EGL|DSEF|LFG|GGTL|CISGEM|Bellerophon|IAJA)\b(?:(?!\n|•|\bAccompanied\s+by\b|\b(?:GIA|SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus|CGL)\b|\bOVERALL\s+CONDITION\b)[\s\S])*/gi,
    ' '
  );
}

/**
 * 判斷彩鑽是否其實為非 Fancy 的 D–Z / Light / Very Light / Faint 白鑽
 * @param {string} fullText
 * @param {string} title
 * @returns {boolean}
 */
function hasExplicitFancyDiamond(fullText, title) {
  const cleanBody = stripNonApprovedLabCertClauses(
    stripUntestedColoredDiamondNotes(stripAccentDiamondClauses(fullText || ''))
  );
  const cleanTitle = extractTitlePrimarySegment(title || '');
  const combined = `${cleanTitle}\n${cleanBody}`;

  // 檢查英文明確 Fancy 等級（排除 "not fancy" 或無 Fancy 的 Light Yellow）
  if (FANCY_COLOR_GRADE_EN_REGEX.test(combined)) {
    return true;
  }
  if (/\bfancy\s+colou?r(?:ed)?\s+diamond\b/i.test(combined)) {
    return true;
  }

  // 若主石標題或 GIA/CGL 證書明確降級為非 Fancy 的 Faint / Very Light / Light <hue> 或 D–Z 白鑽（且無 Fancy 等級），直接排除！
  const nonFancyLightGradeRe =
    /\b(?:faint|very\s+light|light)\s+(?:pink|blue|yellow|brown|green|gray|grey|orange|purple|violet)\b/i;
  const hasWhiteMainCert =
    /(?:stating(?:\s+that)?[^.;\n•]{0,140}\b(?:[D-Z](?:\s*(?:to|-)\s*[E-Z])?\s*(?:colour|color)\b|(?:colour|color)\s+grade\s+(?:of|is|as|[:：])\s*(?:[D-Z]\b|(?:faint|very\s+light|light)\s+(?:pink|blue|yellow|brown|green|gray|grey|orange|purple|violet)\b)|(?:faint|very\s+light|light)\s+(?:pink|blue|yellow|brown|green|gray|grey|orange|purple|violet)\b))/i.test(
      cleanBody
    ) ||
    /(?:^|\b)(?:faint|very\s+light|light)\s+(?:pink|blue|yellow|brown|green|gray|grey)\s+diamond\b/i.test(cleanTitle);

  if (hasWhiteMainCert) {
    return false;
  }

  // 若標題明確寫 "Coloured Diamond" / "Colored Diamond" 且附 GIA/CGL 證書（如 "Coloured Diamond and Diamond Bracelet ... Accompanied by ten GIA reports"），
  // 只要無任何 D–Z 或 Faint/Very Light/Light 降級證書訊號，視為合法彩鑽（不因圖錄未逐顆列出每張色級而誤殺）
  if (/\bcolou?red\s+diamonds?\b/i.test(cleanTitle) && /\b(?:GIA|CGL)\b/i.test(cleanBody)) {
    if (!nonFancyLightGradeRe.test(cleanBody) && !WHITE_DIAMOND_GRADE_REGEX.test(cleanBody)) {
      return true;
    }
  }

  // 檢查中文明確彩鑽色級或粉鑽/藍鑽/綠鑽/紅鑽/紫鑽/橘鑽/彩黃鑽（已先剝離配石「配彩色鑽石」與未測註腳）
  if (/(?:豔彩|艷彩|艳彩|濃彩|浓彩|深彩|暗彩|淡彩|彩黃|彩粉|彩藍|彩綠|彩橘|彩橙|彩紅|彩紫|彩色鑽石|彩鑽|彩钻)/u.test(combined)) {
    // 若英文原文同時標示為 Faint/Very Light/Light（無 Fancy）或 D–Z，不得被中文泛稱覆蓋
    if (nonFancyLightGradeRe.test(combined) || WHITE_DIAMOND_GRADE_REGEX.test(cleanBody)) {
      return false;
    }
    return true;
  }
  // 若僅出現 "Pink Diamond" / "Blue Diamond" / "粉紅鑽" / "藍鑽" 等（不含普通 Yellow Diamond），
  // 必須確認內文沒有明確降級為 Faint / Very Light / Light / D-Z
  const nonYellowColoredTitle =
    /\b(?:Pink|Blue|Red|Green|Orange|Purple|Violet|Chameleon)\s+Diamond\b/i.test(combined) ||
    /(?:粉紅鑽|粉鑽|藍鑽|綠鑽|橘鑽|橙鑽|紅鑽|紫鑽)/u.test(combined);
  if (nonYellowColoredTitle) {
    // 若證書敘述主石僅為 Faint/Very Light/Light（無 Fancy）或 D–Z，則排除
    if (nonFancyLightGradeRe.test(combined) || WHITE_DIAMOND_GRADE_REGEX.test(cleanBody)) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * 判斷單件拍品的主寶石分類（7 大彩寶之一，或回傳 null 與拒絕原因）
 * @param {{ title?: string, subtitle?: string, description?: string, catalogue_note?: string, gem_category?: string|null }} input
 * @returns {{ gem_category: string|null, reject_reason: string|null }}
 */
export function classifyGemCategory({
  title = '',
  subtitle = '',
  description = '',
  catalogue_note = '',
  gem_category = null,
} = {}) {
  const titleText = `${title || ''} ${subtitle || ''}`.trim();
  const bodyText = `${description || ''}\n${catalogue_note || ''}`.trim();
  const fullText = `${titleText}\n${bodyText}`.trim();

  if (!fullText && !gem_category) {
    return { gem_category: null, reject_reason: 'empty_text' };
  }

  // 1. 排除合成／人造／灌膠寶石
  for (const pat of SYNTHETIC_PATTERNS) {
    if (pat.test(fullText)) {
      return { gem_category: null, reject_reason: 'synthetic_or_imitation_excluded' };
    }
  }

  // 2. 分析標題主石段
  const primaryTitle = extractTitlePrimarySegment(titleText);
  const titleHits = findGemMentions(primaryTitle);

  if (titleHits.length > 0) {
    const firstHit = titleHits[0];
    // 若標題最優先主石為非目標寶石（如翡翠、珍珠、坦桑石、蛋白石、腕錶），直接排除
    if (!firstHit.isTarget) {
      return { gem_category: null, reject_reason: `non_target_gem:${firstHit.category}` };
    }
    if (firstHit.category === 'colored_diamond') {
      // 檢查標題是否為「白鑽主石配彩鑽副石」（如 "DIAMOND AND COLOURED DIAMOND 'SOLESTE' RING"），且主石 GIA 明確為 D–Z 白鑽
      const plainDiamondBeforeCd = primaryTitle.match(/\b(?:diamonds?|diamants?)\b|(?:白鑽|白钻|鑽石|钻石)/iu);
      const isWhiteMainBeforeColoredAccent =
        plainDiamondBeforeCd &&
        plainDiamondBeforeCd.index < firstHit.index &&
        !/\b(?:fancy|pink|blue|yellow|green|orange|red|purple|violet|colou?red)\s*$/i.test(
          primaryTitle.slice(0, plainDiamondBeforeCd.index)
        );
      if (isWhiteMainBeforeColoredAccent) {
        const cleanedCdBody = stripNonApprovedLabCertClauses(
          stripUntestedColoredDiamondNotes(stripAccentDiamondClauses(bodyText))
        );
        if (
          !FANCY_COLOR_GRADE_EN_REGEX.test(cleanedCdBody) &&
          (WHITE_DIAMOND_GRADE_REGEX.test(cleanedCdBody) || CHINESE_WHITE_DIAMOND_REGEX.test(cleanedCdBody))
        ) {
          return { gem_category: null, reject_reason: 'white_diamond_excluded' };
        }
      }
      if (hasExplicitFancyDiamond(fullText, titleText)) {
        return { gem_category: 'colored_diamond', reject_reason: null };
      }
      return { gem_category: null, reject_reason: 'white_diamond_excluded' };
    }

    // 重要防誤收：
    // (a) 標題為 "DIAMOND AND SAPPHIRE RING" / "ANNA HU DIAMOND AND PARAÍBA TOURMALINE RING" 等「白鑽在彩寶之前」結構，或
    // (b) 內文明確為「單顆白鑽中心主石＋彩寶配石」（如 "centering a round brilliant-cut diamond, accented by circular-cut sapphires"），
    // 且內文證書僅有白鑽 D–Z 證書（無彩寶原產地／熱處理／浸油／彩色證書敘述）-> 主石為白鑽、彩寶僅為配石！
    const plainDiamondInTitleMatch = primaryTitle.match(/\b(?:diamonds?|diamants?)\b|(?:白鑽|白钻|鑽石|钻石)/iu);
    const titleWhiteDiamondBeforeGem =
      Boolean(plainDiamondInTitleMatch && plainDiamondInTitleMatch.index < firstHit.index) &&
      !(
        /\b(?:fancy|pink|blue|yellow|green|orange|red|purple|violet|colou?red)\s*$/i.test(
          primaryTitle.slice(0, plainDiamondInTitleMatch.index)
        ) || /(?:彩|粉紅|粉|藍|黃|綠|紅|紫|橘|橙)$/u.test(primaryTitle.slice(0, plainDiamondInTitleMatch.index))
      );
    const bodyCentersWhiteDiamondWithGemAccent =
      /\b(?:cent(?:er|r)ing|each\s+set\s+with|set\s+with)\s+(?:a|an|one)\s+(?![^,.;\n]{0,40}\b(?:fancy|pink|blue|yellow|green|orange|red|purple|violet|colou?red)\b)[^,.;\n]{0,45}\bdiamond\b/i.test(
        bodyText
      ) &&
      /\b(?:accented|flanked|surrounded|embellished|framed)\s+by\b[^.;\n]{0,100}\b(?:sapphires?|rub(?:y|ies)|emeralds?|spinels?|para[ií]ba|alexandrites?)\b/i.test(
        bodyText
      );
    // 若唯一證書僅來自白鑽常用實驗室（GIA / CGL，無任何 SSEF/Gübelin/AGL/GRS/AIGS/Lotus），
    // 且證書只鑑定白鑽 D–Z 色級、完全不含彩寶產地／加熱／油度／物種（corundum/beryl/spinel/tourmaline/chrysoberyl）語境時，
    // 即使標題把彩寶寫在前面（如 Graff 'Rosette' "Pair of Ruby and Diamond Ear Pendants" 或 "Sapphire and Diamond Ring" 只有配石白鑽 GIA），亦必為「白鑽證書假陽性」，嚴格排除！
    // 重要：必須先剝離 CONDITION REPORT（邦瀚斯常於檢視備註寫配鑽 "Diamonds: G-H colour, VS clarity"），僅針對證書本體做判定，絕不誤殺合法的 GIA 彩寶／彩鑽證書！
    const bodyWithoutBrandOriginCard = bodyText.replace(/\bcertificate\s+of\s+origin(?:\s+and\s+warranty)?\b/gi, ' ');
    const certScopeText = bodyWithoutBrandOriginCard.replace(
      /\b(?:OVERALL\s+CONDITION|CONDITION\s+REPORT(?!\s+NOTES)|DIAMONDS\s*:\s*(?:round|baguette|pear|oval|marquise|cushion|square|emerald|single|old|step|brilliant|tapered))[\s\S]*$/i,
      ' '
    );
    const hasWhiteDiamondCertInBody =
      WHITE_DIAMOND_GRADE_REGEX.test(certScopeText) ||
      CHINESE_WHITE_DIAMOND_REGEX.test(certScopeText) ||
      /\bGIA\s+Diamond\s+Dossier\b/i.test(certScopeText) ||
      /\b(?:GIA|CGL)[^.;\n]{0,140}(?:\b[D-Z](?:\s*(?:to|-)\s*[E-Z])?\s*(?:colour|color)\b|(?:colour|color)(?:\s+grade)?\s+(?:of|is|as|[:：])\s*[D-Z]\b)/i.test(
        certScopeText
      );
    const hasNonDiamondApprovedLab = /\b(?:SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus)\b|古柏林|瑞士珠寶研究院|美國寶石實驗室|瑞士寶石研究|亞洲寶石學院|蓮花寶石/i.test(
      bodyWithoutBrandOriginCard
    );
    const hasColoredStoneCertSignal =
      hasNonDiamondApprovedLab ||
      /\b(?:origin|no\s+indications?\s+of\s+(?:heating|heat|clarity)|no\s+gemm?ological\s+evidence\s+of\s+(?:heat|clarity|enhancement)|unheated|heated|heat\s+treatment|clarity\s+enhanc(?:ed|ement)|no\s+oil|minor\s+(?:oil|clarity|amounts?)|moderate\s+(?:oil|clarity|amounts?)|pigeon'?s?\s+blood|royal\s+blue|cornflower|padparadscha|muzo\s+green|cuprian|copper\s+and\s+manganese|copper[-\s]bearing|natural\s+(?:corundum|beryl|spinel|chrysoberyl|tourmaline|ruby|sapphire|emerald|alexandrite))\b/i.test(
        certScopeText
      ) ||
      /\b(?:GIA|CGL)\s*,?\s*(?:(?:one|selected|tested)\s+)?(?:Ruby|Sapphire|Emerald|Spinel|Alexandrite|Tourmaline|Para[ií]ba|Padparadscha|Gemstone|Colored\s+Stone)\b/i.test(
        certScopeText
      ) ||
      /\b(?:GIA|CGL)[^.;\n]{0,120}\b(?:stating[^.;\n]{0,80}\b(?:ruby|sapphire|emerald|spinel|tourmaline|alexandrite|corundum|beryl|chrysoberyl)\b)\b/i.test(
        certScopeText
      ) ||
      /\b(?:GIA|CGL)[^\n]{0,90}\b(?:burma|myanmar|kashmir|ceylon|sri\s+lanka|colombia|zambia|mozambique|madagascar|brazil|thailand|tanzania|tajikistan|vietnam|afghanistan)\b/i.test(
        certScopeText
      ) ||
      /(?:產地|無燒|未經加熱|無油|微油|中油|鴿血紅|皇家藍|矢車菊|穆佐綠)/u.test(certScopeText);
    const hasColoredGemOriginOrTreatmentCert =
      hasColoredStoneCertSignal || FANCY_COLOR_GRADE_EN_REGEX.test(certScopeText);

    // 若標題原為彩寶（如 Cindy Chao "SAPPHIRE, COLOURED DIAMOND AND DIAMOND BROOCH"）但唯一 GIA 證書僅為 Fancy 彩鑽（且全篇完全無任何彩寶證書／產地／加熱／油度語境）-> 改歸 colored_diamond 而非誤判為白鑽！
    if (
      !hasNonDiamondApprovedLab &&
      !hasColoredStoneCertSignal &&
      FANCY_COLOR_GRADE_EN_REGEX.test(certScopeText) &&
      !/\b(?:ruby|sapphire|emerald|spinel|tourmaline|alexandrite|corundum|beryl|chrysoberyl)\b/i.test(
        (certScopeText.match(/\b(?:GIA|CGL)[^.;\n]{0,180}/gi) || []).join(' ')
      )
    ) {
      return { gem_category: 'colored_diamond', reject_reason: null };
    }

    if (
      (titleWhiteDiamondBeforeGem ||
        bodyCentersWhiteDiamondWithGemAccent ||
        (!hasNonDiamondApprovedLab && /\b(?:GIA|CGL)\b|美國寶石學院|中央寶石研究所/i.test(certScopeText))) &&
      hasWhiteDiamondCertInBody &&
      !hasColoredGemOriginOrTreatmentCert
    ) {
      return { gem_category: null, reject_reason: 'white_diamond_excluded' };
    }

    return { gem_category: firstHit.category, reject_reason: null };
  }

  // 3. 標題僅寫 "Diamond Ring" / "Bague Diamant" / "白鑽戒指" 或特色拍品暱稱時，先剝離配石子句再深入檢查主石內文
  const titleMentionsPlainDiamond =
    /\bdiamonds?\b|\bdiamants?\b/i.test(primaryTitle) || /(?:鑽石|钻石|美鑽|白鑽|白钻|鑽戒|钻戒)/u.test(primaryTitle);
  const cleanedBodyForDiamond = stripAccentDiamondClauses(bodyText);

  // 若標題含純鑽石／白鑽詞彙，先判定主石是否其實是 Fancy Color 彩鑽（已剝離配鑲粉鑽等副石敘述）
  if (titleMentionsPlainDiamond) {
    // 若標題或證書明確指明主石為 D–Z 白鑽且標題未宣告 Fancy，直接排除（涵蓋 "with a color grade of K"；但若同篇另附 GIA Fancy 彩鑽證書如 Toi et Moi 則交由 hasExplicitFancyDiamond 判定）
    const titleExplicitWhiteZh = /(?:白鑽|白钻|無色鑽石|无色钻石)/u.test(primaryTitle);
    const cleanedBodyNoNonApproved = stripNonApprovedLabCertClauses(cleanedBodyForDiamond);
    const hasApprovedFancyInBody = FANCY_COLOR_GRADE_EN_REGEX.test(cleanedBodyNoNonApproved);
    const certExplicitWhiteMain =
      !hasApprovedFancyInBody &&
      (/(?:stating(?:\s+that)?[^.;\n•]{0,120}(?:\b[D-Z](?:\s*(?:to|-)\s*[E-Z])?\s*(?:colour|color)\b|(?:colour|color)\s+grade\s+(?:of|is|as|[:：])\s*[D-Z]\b)|report[^.;\n•]{0,60}stating[^.;\n•]{0,80}(?:\b[D-Z]\s*(?:colour|color)\b|(?:colour|color)\s+grade\s+(?:of|is|as|[:：])\s*[D-Z]\b))/i.test(
        cleanedBodyNoNonApproved
      ) ||
        /鑑定為\s*[D-Z]\s*色/u.test(cleanedBodyNoNonApproved));

    if (titleExplicitWhiteZh || certExplicitWhiteMain) {
      return { gem_category: null, reject_reason: 'white_diamond_excluded' };
    }
    if (hasExplicitFancyDiamond(cleanedBodyForDiamond, primaryTitle)) {
      return { gem_category: 'colored_diamond', reject_reason: null };
    }
    if (
      WHITE_DIAMOND_GRADE_REGEX.test(cleanedBodyForDiamond) ||
      CHINESE_WHITE_DIAMOND_REGEX.test(cleanedBodyForDiamond)
    ) {
      return { gem_category: null, reject_reason: 'white_diamond_excluded' };
    }
    // 標題寫 "Diamond Ring" 且內文主石無任何 Fancy Color 彩鑽敘述 -> 視為白鑽排除
    return { gem_category: null, reject_reason: 'white_diamond_excluded' };
  }

  // 4. 標題無任何寶石名稱（例如僅寫拍品專名），從剝離配石後的內文找最先出現的寶石
  const bodyHits = findGemMentions(cleanedBodyForDiamond);
  if (bodyHits.length > 0) {
    const firstBody = bodyHits[0];
    if (!firstBody.isTarget) {
      return { gem_category: null, reject_reason: `non_target_gem:${firstBody.category}` };
    }
    if (firstBody.category === 'colored_diamond') {
      if (hasExplicitFancyDiamond(cleanedBodyForDiamond, primaryTitle)) {
        return { gem_category: 'colored_diamond', reject_reason: null };
      }
      return { gem_category: null, reject_reason: 'white_diamond_excluded' };
    }
    return { gem_category: firstBody.category, reject_reason: null };
  }

  // 5. 若全篇僅出現鑽石但非 Fancy -> 白鑽排除
  if (/\bdiamonds?\b/i.test(fullText) || /(?:鑽石|钻石)/u.test(fullText)) {
    return { gem_category: null, reject_reason: 'white_diamond_excluded' };
  }

  // 6. 若呼叫端有顯式指定合法 gem_category，作為最後備援
  if (gem_category && ALLOWED_GEM_CATEGORIES.includes(gem_category)) {
    if (gem_category === 'colored_diamond' && !hasExplicitFancyDiamond(fullText, titleText) && fullText.length > 0) {
      return { gem_category: null, reject_reason: 'white_diamond_excluded' };
    }
    return { gem_category, reject_reason: null };
  }

  return { gem_category: null, reject_reason: 'unsupported_gem_category' };
}

/**
 * 8 大國際鑑定證書定義與匹配規則
 */
const LAB_SPECS = [
  {
    lab: 'GIA',
    pattern: /\b(?:G\.?I\.?A\.?|Gemological\s+Institute\s+of\s+America)\b|美國寶石學院|美国宝石学院/gi,
    requireCertContext: false,
  },
  {
    lab: 'SSEF',
    pattern: /\b(?:S\.?S\.?E\.?F\.?|Swiss\s+Gemmological\s+Institute)\b|瑞士珠寶研究院|瑞士珠宝研究院/gi,
    requireCertContext: false,
  },
  {
    lab: 'Gübelin',
    pattern: /\b(?:G[üu]belin|Guebelin)(?:\s+Gem\s+Lab)?\b|古柏林(?:寶石鑑定所|寶石實驗室|鑑定所|證書)?/gi,
    // Gübelin 亦是瑞士珠寶商號（signed Gübelin），需確認鄰近有證書／鑑定／報告語境
    requireCertContext: true,
  },
  {
    lab: 'AGL',
    pattern: /\b(?:A\.?G\.?L\.?|American\s+Gemological\s+Laborator(?:y|ies))\b|美國寶石實驗室|美国宝石实验室/gi,
    requireCertContext: false,
  },
  {
    lab: 'GRS',
    pattern: /\b(?:G\.?R\.?S\.?|GemResearch\s+Swisslab)\b|\bGRS(?=\d{4}-)|瑞士寶石研究實驗室|瑞士宝石研究实验室/gi,
    requireCertContext: false,
  },
  {
    lab: 'AIGS',
    pattern: /\b(?:A\.?I\.?G\.?S\.?|Asian\s+Institute\s+of\s+Gemological\s+Sciences)\b|亞洲寶石學院|亚洲宝石学院/gi,
    requireCertContext: false,
  },
  {
    lab: 'Lotus',
    pattern: /\bLotus\s+Gemology\b|\bLotus\s+(?:Gold|Silver)?\s*(?:report|certificate|dossier|gemmological)\b|蓮花寶石(?:鑑定所|實驗室)?|蓮花證書|蓮花鑑定|Lotus\s*證書|Lotus\s*鑑定/gi,
    requireCertContext: false,
  },
  {
    lab: 'CGL',
    pattern: /\b(?:C\.?G\.?L\.?|Central\s+Gem\s+Laboratory)\b|(?:日本)?中央寶石研究所/gi,
    requireCertContext: false,
  },
];

const CERT_CONTEXT_REGEX =
  /\b(?:report|reports|rapport|rapports|certificate|certificates|certificat|cert\.?|dossier|gem\s+passport|passport|gem\s+lab|gemmological|gemological|laboratory|appendix|appendices|folio|jewelfolio|information\s+sheet|letter|stating\s+that|n[°ºo]\.?\s*[A-Z0-9])\b|,\s*(?:19|20)\d{2}\s*(?::|,|\breport\b|\brapport\b|\bcertificate\b)|(?:證書|证书|鑑定|鉴定|報告|报告|實驗室|实验室|編號|编号|附信|特別信函|專刊)/i;

const APPENDIX_REGEX =
  /\b(Appendix(?:\s+Letter)?|Appendices|JewelFolio|Folio|Gemmological\s+Profile|Special\s+Letter|Prestige\s+Report|Premium\s+Appendix|Information\s+Sheet|Gold\s+Report|Platinum\s+Award)\b|(附信|附加信|特別信函|特別評級信|評級信|專刊|寶石檔案|大證書)/i;

const MONTH_MAP = {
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
};

/**
 * 從證書局部語境中擷取報告編號
 * @param {string} lab
 * @param {string} afterSlice 緊接在機構名稱之後的文字片段
 * @returns {string|null}
 */
function extractReportNumberFromSlice(lab, afterSlice) {
  if (!afterSlice) return null;
  // 若片段中出現另一個不同證書機構名稱，先截斷避免抓到別家證書編號
  const otherLabCut = afterSlice.search(
    /\b(?:GIA|SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus\s+Gemology|CGL)\b|古柏林|美國寶石學院|瑞士珠寶研究院|蓮花寶石/i
  );
  const local = otherLabCut > 0 ? afterSlice.slice(0, otherLabCut) : afterSlice;

  // GRS 常見格式：GRS2023-051234 / GRS 2024-051234（含 GRS 與年份間空格，或緊接在 GRS 之後的 2023-051234）
  if (lab === 'GRS') {
    const mGrs = local.match(/\b(GRS\s*\d{4}[-\s]?\d{4,8})\b/i);
    if (mGrs) return mGrs[1].replace(/^GRS\s+/i, 'GRS').replace(/\s+/g, '');
    const mGrsAttached = local.match(/^\s*(\d{4}-\d{4,8})\b/);
    if (mGrsAttached) return `GRS${mGrsAttached[1]}`;
  }
  // AGL 常見格式：CS 1098765 或 1098765（含邦瀚斯 "numbered 1098765" 與 "Report #CS 54821"）
  if (lab === 'AGL') {
    const mAgl = local.match(/(?:n[°ºo]\.?|nos?\.?|numbered|#|編號|编号)?\s*[:：]?\s*(CS\s*\d{4,9}|\d{6,10})\b/i);
    if (mAgl) return mAgl[1].replace(/\s+/g, ' ').trim();
  }
  // 一般格式：report no. 123456 / Gem Passport no. 26095316 / report numbered #6224269122 / Reference no. 1226833262 / report n° 152427 / Report #13105080 / inscription number 1169265228 / 編號 135790 / No. GF23041234
  // 排除 "Approximate total number: 470+" / "Total number: 19" 寶石顆數統計，並於 "signed ... numbered ..." 珠寶商序號語境截斷避免抓錯假編號
  const localNoStoneCount = local
    .replace(/\b(?:approximate\s+)?total\s+number\s*:\s*\d+\+?/gi, ' ')
    .replace(/\b(?:signed|maker'?s\s+mark|stamped)[^.;\n]{0,60}\b(?:numbered|nos?\.?)\s*[:：]?\s*[A-Z0-9-]+/gi, ' ');
  const mGeneral = localNoStoneCount.match(
    /(?:(?:report|rapport|certificate|certificat|dossier|passport|prestige|gold|reference|inscription)?\s*(?:n[°º]\.?|nos?\.?|numbers?|numbner|numbered|#)|(?:報告|證書|证书)?(?:編號|编号))\s*[:：]?\s*#?\s*([A-Z]{0,4}\d{3,12}(?:[-/.]\d{2,8})?)/i
  );
  if (mGeneral) {
    return mGeneral[1].trim();
  }
  // 無 no. 直寫編號或冒號直寫編號：GIA Report 2239367095 / GIA Diamond Dossier Report 6485123456 / GIA Sapphire Origin Report: 2215706503 / SSEF Gemstone Report: 120099 / Gübelin Gem Passport: 26095316
  // 嚴格限定純數字 >= 5 碼（或 AGL CS + 4-9 碼、或 Lotus/GRS 連字號格式），避免將 4 位數年份（如 "report 2024"）誤當編號
  const mDirectAfterReport = localNoStoneCount.match(
    /\b(?:report|rapport|certificate|certificat|dossier|passport)\s*[:：]?\s+(?:copy\s+)?#?\s*(CS\s*\d{4,9}|[A-Z]{0,3}\d{5,12}(?:[-/]\d{2,8})?|\d{4}-\d{4,8})\b/i
  );
  if (mDirectAfterReport) {
    return mDirectAfterReport[1].replace(/\s+/g, ' ').trim();
  }
  // 括號內直接帶編號，如「（GRS2024-031888）」或「(123456)」
  const mParen = local.match(/^[（(]\s*([A-Z]{0,4}\d{4,12}(?:[-/.]\d{2,8})?)\s*[）),，]/);
  if (mParen) {
    return mParen[1].trim();
  }
  // 邦瀚斯香港行內括號「編號＋日期」格式，如 "Certificate: GIA, emerald, ..., (6511839428, 16 April 2025)"
  const mParenDateNum = local.slice(0, 260).match(
    /[（(]\s*([A-Z]{0,4}\d{5,12}(?:[-/]\d{2,8})?)\s*[,，]\s*(?:\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\s+(?:19|20)\d{2}|[A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?,?\s*(?:19|20)\d{2}|(?:19|20)\d{2})/
  );
  if (mParenDateNum) {
    return mParenDateNum[1].trim();
  }
  return null;
}

/**
 * 從證書局部語境中擷取日期與年份
 * @param {string} localSlice
 * @param {string|null} reportNumber
 * @returns {{ report_date: string|null, report_year: number|null }}
 */
function extractReportDateFromSlice(localSlice, reportNumber) {
  if (localSlice) {
    // 1. 英文日期：支援 dated/both/逗號後直寫、序數詞 (28th/22nd/2nd/1st) 與雙日合寫 (dated 18 and 11 March 2022)
    const mDmy = localSlice.match(
      /(?:dated|date\s*[:：]?|both|,|;|\()\s*(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:and|&)\s*\d{1,2}(?:st|nd|rd|th)?)?\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*,?\s*((?:19|20)\d{2})\b/i
    );
    if (mDmy) {
      const mm = MONTH_MAP[mDmy[2].toLowerCase()];
      const dd = mDmy[1].padStart(2, '0');
      const yyyy = Number(mDmy[3]);
      return { report_date: `${yyyy}-${mm}-${dd}`, report_year: yyyy };
    }
    const mMdy = localSlice.match(
      /(?:dated|date\s*[:：]?|both|,|;|\()\s*(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:and|&)\s*\d{1,2}(?:st|nd|rd|th)?)?,?\s*((?:19|20)\d{2})\b/i
    );
    if (mMdy) {
      const mm = MONTH_MAP[mMdy[1].toLowerCase()];
      const dd = mMdy[2].padStart(2, '0');
      const yyyy = Number(mMdy[3]);
      return { report_date: `${yyyy}-${mm}-${dd}`, report_year: yyyy };
    }
    const mMy = localSlice.match(
      /(?:dated|date\s*[:：]?|both|,|;|\()\s*(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*,?\s*((?:19|20)\d{2})\b/i
    );
    if (mMy) {
      const mm = MONTH_MAP[mMy[1].toLowerCase()];
      const yyyy = Number(mMy[2]);
      return { report_date: `${yyyy}-${mm}`, report_year: yyyy };
    }
    // 嚴格限定合法月份 01..12 與合法日 01..31，且前後不黏接英數字（避免 GRS2024-881234 / GRS2024-031888 誤切為日期）
    const mIso = localSlice.match(
      /(?:dated|date\s*[:：]?)?\s*(?<![A-Za-z0-9])((?:19|20)\d{2})[-/](0?[1-9]|1[0-2])(?:[-/](0?[1-9]|[12]\d|3[01]))?(?!\d)/i
    );
    if (mIso) {
      const yyyy = Number(mIso[1]);
      const mm = mIso[2].padStart(2, '0');
      const dd = mIso[3] ? `-${mIso[3].padStart(2, '0')}` : '';
      return { report_date: `${yyyy}-${mm}${dd}`, report_year: yyyy };
    }
    const mDatedYear = localSlice.match(/\bdated\s+((?:19|20)\d{2})\b/i);
    if (mDatedYear) {
      const yyyy = Number(mDatedYear[1]);
      return { report_date: String(yyyy), report_year: yyyy };
    }
    // 佳士得標準格式：緊接機構名稱後方帶年份（如 "SSEF, 2026, report no. 151749:" / "Gübelin, 2026: ..." / "GIA, 2024, report n°.146633" / "GIA (2025)"）
    const mLeadingYear = localSlice.match(
      /^\s*(?:[,(（:\-\s]+|(?:gem\s+lab|reports?|rapports?)\s*,?\s*)+((?:19|20)\d{2})(?=$|\s*[,)）:;.]|\s+(?:report|rapport|certificate|no\.?|n[°º]\.?|stating|origin))/i
    );
    if (mLeadingYear) {
      const yyyy = Number(mLeadingYear[1]);
      return { report_date: String(yyyy), report_year: yyyy };
    }
    // 2. 中文日期：2024年3月12日 / 2024年3月 / 2024年
    const mZhDate = localSlice.match(/((?:19|20)\d{2})\s*年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?)?/u);
    if (mZhDate) {
      const yyyy = Number(mZhDate[1]);
      if (mZhDate[2] && mZhDate[3]) {
        return {
          report_date: `${yyyy}-${mZhDate[2].padStart(2, '0')}-${mZhDate[3].padStart(2, '0')}`,
          report_year: yyyy,
        };
      }
      if (mZhDate[2]) {
        return { report_date: `${yyyy}-${mZhDate[2].padStart(2, '0')}`, report_year: yyyy };
      }
      return { report_date: String(yyyy), report_year: yyyy };
    }
  }

  // 3. 若無顯式日期但 GRS 編號內含年份（例如 GRS2023-051234）
  if (reportNumber) {
    const mGrsYear = reportNumber.match(/^GRS((?:19|20)\d{2})-/i);
    if (mGrsYear) {
      return { report_date: mGrsYear[1], report_year: Number(mGrsYear[1]) };
    }
  }

  return { report_date: null, report_year: null };
}

/**
 * 正規化鑑定機構名稱為 8 大標準代碼之一；若非 8 大機構回傳 null
 * @param {string} labInput
 * @returns {string|null}
 */
export function normalizeLabName(labInput) {
  if (!labInput || typeof labInput !== 'string') return null;
  const s = labInput.trim();
  if (/^(?:G\.?I\.?A\.?|Gemological\s+Institute\s+of\s+America|美國寶石學院|美国宝石学院)$/i.test(s)) return 'GIA';
  if (/^(?:S\.?S\.?E\.?F\.?|Swiss\s+Gemmological\s+Institute|瑞士珠寶研究院|瑞士珠宝研究院)$/i.test(s)) return 'SSEF';
  if (/^(?:G[üu]belin|Guebelin)(?:\s+Gem\s+Lab)?$|^古柏林/i.test(s)) return 'Gübelin';
  if (/^(?:A\.?G\.?L\.?|American\s+Gemological\s+Laborator(?:y|ies)|美國寶石實驗室|美国宝石实验室)$/i.test(s)) return 'AGL';
  if (/^(?:G\.?R\.?S\.?|GemResearch\s+Swisslab|瑞士寶石研究實驗室|瑞士宝石研究实验室)$/i.test(s)) return 'GRS';
  if (/^(?:A\.?I\.?G\.?S\.?|Asian\s+Institute\s+of\s+Gemological\s+Sciences|亞洲寶石學院|亚洲宝石学院)$/i.test(s)) return 'AIGS';
  if (/^(?:Lotus(?:\s+Gemology)?|蓮花寶石|蓮花實驗室|蓮花鑑定)$/i.test(s)) return 'Lotus';
  if (/^(?:C\.?G\.?L\.?|Central\s+Gem\s+Laboratory|(?:日本)?中央寶石研究所)$/i.test(s)) return 'CGL';
  return null;
}

/**
 * 從拍品全文萃取 8 大國際鑑定證書陣列（可與呼叫端預先提供的結構化證書合併去重）
 * @param {string} text
 * @param {Array<object>} [preParsedCerts]
 * @returns {Array<{
 *   lab: string,
 *   report_number: string|null,
 *   report_date: string|null,
 *   report_year: number|null,
 *   has_appendix: boolean,
 *   appendix_type: string|null
 * }>}
 */
export function extractCertificates(text, preParsedCerts = []) {
  const rawMentions = [];

  // 1. 先納入預先提供的結構化證書（嚴格過濾至 8 大機構）
  if (Array.isArray(preParsedCerts)) {
    for (const item of preParsedCerts) {
      if (!item) continue;
      const lab = normalizeLabName(typeof item === 'string' ? item : item.lab || item.laboratory || item.issuer);
      if (!lab) continue;
      rawMentions.push({
        lab,
        report_number: item.report_number || item.reportNumber || item.number || null,
        report_date: item.report_date || item.reportDate || null,
        report_year: item.report_year ? Number(item.report_year) : null,
        has_appendix: Boolean(item.has_appendix || item.hasAppendix || item.appendix_type),
        appendix_type: item.appendix_type || item.appendixType || (item.has_appendix ? 'Appendix' : null),
        order: -1,
      });
    }
  }

  // 2. 從中英文全文掃描 8 大機構
  if (text && typeof text === 'string') {
    for (const spec of LAB_SPECS) {
      spec.pattern.lastIndex = 0;
      let match;
      while ((match = spec.pattern.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;

        // 放大往後搜尋窗至 600 字元（長段 SSEF/Gübelin 敘述常逾 240 字元才接 Appendix），仍於下一個機構前截斷
        const beforeContext = text.slice(Math.max(0, start - 80), start);
        const afterContext = text.slice(end, Math.min(text.length, end + 600));

        // 限制向後搜尋區間至下一個不同證書機構前
        const nextLabIdx = afterContext.search(
          /\b(?:GIA|SSEF|G[üu]belin|Guebelin|AGL|GRS(?:\d{4}-)?|AIGS|Lotus\s+Gemology|CGL)\b|古柏林|美國寶石學院|瑞士珠寶研究院|蓮花寶石/i
        );
        const localAfter = nextLabIdx > 0 ? afterContext.slice(0, nextLabIdx) : afterContext;

        if (spec.requireCertContext) {
          // 針對 Gübelin，將語境嚴格限制於同一句子且位於下一個不同證書機構之前，
          // 防止 "BY GÜBELIN. ... Accompanied by GIA report" 或 "signed Gübelin, accompanied by GIA report" 跨句／跨機構偽造證書
          const prevSentBreak = Math.max(
            beforeContext.lastIndexOf('.'),
            beforeContext.lastIndexOf(';'),
            beforeContext.lastIndexOf('。'),
            beforeContext.lastIndexOf('；'),
            beforeContext.lastIndexOf('\n')
          );
          const sameClauseBefore = prevSentBreak >= 0 ? beforeContext.slice(prevSentBreak + 1) : beforeContext;
          const nextSentBreak = localAfter.search(/(?<!\b(?:No|Nos|approx|ct|cts))\.(?!\d)|[;。；\n]/i);
          const sameClauseAfter = nextSentBreak >= 0 ? localAfter.slice(0, nextSentBreak) : localAfter;
          const sameClause = `${sameClauseBefore}${match[0]}${sameClauseAfter}`;

          const looksLikeMakerOnly =
            /(?:\bsigned\s+|\bby\s+|maker'?s\s+mark\s+for\s+|簽名|署名為)\s*$/i.test(sameClauseBefore) &&
            !CERT_CONTEXT_REGEX.test(sameClauseAfter);
          if (looksLikeMakerOnly) continue;
          if (!CERT_CONTEXT_REGEX.test(sameClause)) continue;
        }

        // 僅對實際證書語境做擷取：跳過 "Inscribed: GIA 2474092867"、"GIA certified: ..."、"Please note that the GIA report is more than 10 years old..." 等重述／過期提醒句（避免無編號提醒句往後誤抓珠寶商編號）
        const nearBefore = beforeContext.slice(-45);
        if (/\b(?:inscribed|laser\s+inscribed)\s*[:：]?\s*$/i.test(nearBefore) && /^\s*\d{5,12}\b/.test(localAfter)) {
          continue;
        }
        if (/^\s*certified\s*[:：]/i.test(localAfter)) {
          continue;
        }
        if (/^\s*(?:reports?|certificates?|dossiers?|passports?)\s+(?:is|are)\s+(?:more\s+than|over)\s+\d+\s+years?\s+old\b/i.test(localAfter)) {
          continue;
        }
        const reportNumber = extractReportNumberFromSlice(spec.lab, localAfter);
        // localAfter 已於下一個證書機構前截斷，放寬搜尋窗至 380 字元以涵蓋邦瀚斯「Accompanied by a Gübelin report stating that ... Report #13105080, dated 26 October 2013.」
        const { report_date, report_year } = extractReportDateFromSlice(localAfter.slice(0, 380), reportNumber);

        // 檢查是否同機構並列兩張報告（常見於成對耳環，如 "two GIA reports nos. 111111 and 222222" / "reports no. 2233455943 and no.5232455940"）
        const dualNumbersMatch = localAfter.match(
          /(?:reports?|rapports?|certificates?|dossiers?)\s+(?:n[°º]\.?|nos?\.?|numbers?|numbered|#)\s*[:：]?\s*#?\s*([A-Z]{0,4}\d{4,12}(?:[-/.]\d{2,8})?)\s+(?:and|&|et)\s+(?:(?:n[°º]\.?|nos?\.?|#)\s*)?([A-Z]{0,4}\d{4,12}(?:[-/.]\d{2,8})?)/i
        );

        // 檢查是否含 Appendix / Folio / Special Letter / 附信
        // 注意：像 "SSEF and Gübelin reports with Appendix letters" 共享附信語境時也要捕捉
        const localClause = `${match[0]}${localAfter}`;
        const sharedClause = `${match[0]}${afterContext.slice(0, 140)}`;
        let appMatch = localClause.match(APPENDIX_REGEX);
        if (
          !appMatch &&
          /(?:and|with)\s+(?:an?\s+)?(?:Appendices|Appendix(?:\s+Letters?)?)\b|及附信|均附特別信函/i.test(sharedClause) &&
          /^(?:\s*(?:and|&|及|與)\s*)$/i.test(localAfter.slice(0, 10))
        ) {
          appMatch = sharedClause.match(APPENDIX_REGEX);
        }

        if (dualNumbersMatch) {
          for (const num of [dualNumbersMatch[1].trim(), dualNumbersMatch[2].trim()]) {
            rawMentions.push({
              lab: spec.lab,
              report_number: num,
              report_date,
              report_year,
              has_appendix: Boolean(appMatch),
              appendix_type: appMatch ? (appMatch[1] || appMatch[2] || 'Appendix').trim() : null,
              order: start,
            });
          }
        } else {
          rawMentions.push({
            lab: spec.lab,
            report_number: reportNumber,
            report_date,
            report_year,
            has_appendix: Boolean(appMatch),
            appendix_type: appMatch ? (appMatch[1] || appMatch[2] || 'Appendix').trim() : null,
            order: start,
          });
        }
      }
    }
  }

  // 3. 依出現順序排序並合併同機構重複提及（不同 report_number 則保留多張證書）
  rawMentions.sort((a, b) => a.order - b.order);
  const merged = [];

  for (const cert of rawMentions) {
    const existing = merged.find((c) => {
      if (c.lab !== cert.lab) return false;
      if (c.report_number && cert.report_number) {
        return c.report_number.toUpperCase() === cert.report_number.toUpperCase();
      }
      // 同一機構若其中一方沒有編號，合併為同一張證書（保留有編號那一方的資料）
      return true;
    });

    if (existing) {
      if (!existing.report_number && cert.report_number) existing.report_number = cert.report_number;
      if (!existing.report_date && cert.report_date) existing.report_date = cert.report_date;
      if (!existing.report_year && cert.report_year) existing.report_year = cert.report_year;
      if (!existing.has_appendix && cert.has_appendix) {
        existing.has_appendix = true;
        existing.appendix_type = cert.appendix_type;
      }
    } else {
      merged.push({
        lab: cert.lab,
        report_number: cert.report_number,
        report_date: cert.report_date,
        report_year: cert.report_year,
        has_appendix: cert.has_appendix,
        appendix_type: cert.appendix_type,
      });
    }
  }

  return merged;
}

/**
 * 萃取珠寶品項（jewelry_type）
 */
export function extractJewelryType(title = '', description = '') {
  const checks = [
    {
      type: 'Suite / Parure',
      re: /\b(?:parures?|demi[-\s]?parures?|jewelry\s+suite|jewellery\s+suite|suite\s+of|ensemble\s+de|ring\s+and\s+(?:a\s+)?(?:matching\s+)?(?:pair\s+of\s+)?(?:ear[-\s]?(?:rings?|clips?)|earring\s+set|brooch(?:es)?|bracelets?|necklaces?|dress\s+set)|(?:pendant\s+)?necklace\s+and\s+(?:a\s+)?(?:matching\s+)?(?:pair\s+of\s+)?(?:ear[-\s]?(?:rings?|clips?)|earring\s+set|rings?|bracelets?)|(?:bracelet|bangle|brooch)\s+and\s+(?:a\s+)?(?:matching\s+)?(?:pair\s+of\s+)?(?:ear[-\s]?(?:rings?|clips?)|earring\s+set|rings?|necklaces?))\b|(?:珠寶套組|套裝|套組)/iu,
    },
    { type: 'Tiara / Diadem', re: /\b(?:tiaras?|diadems?|diad[eè]mes?|coronets?)\b|(?:冠冕|皇冠)/iu },
    {
      type: 'Earrings',
      re: /\b(?:ear[-\s]?(?:rings?|clips?|pendants?|studs?|drops?)|pendant\s+ear[-\s]?(?:rings?|clips?)|boucles?\s+d['’]oreilles?|pendants?\s+d['’]oreilles?|clips?\s+d['’]oreilles?|puces?\s+d['’]oreilles?|dormeus(?:e|es))\b|(?:耳環|耳墜|耳釘|耳夾|耳飾)/iu,
    },
    { type: 'Cufflinks', re: /\b(?:cufflinks?|boutons?\s+de\s+manchettes?)\b|(?:袖扣)/iu },
    { type: 'Necklace', re: /\b(?:necklaces?|chokers?|colliers?|rivi[eè]res?|sautoirs?)\b|(?:項鍊|項鏈|頸鍊|套鍊|頸鏈)/iu },
    { type: 'Pendant', re: /\b(?:pendants?|pendentifs?)\b|(?:吊墜|墜鍊|墜子|墬子)/iu },
    { type: 'Bracelet', re: /\b(?:bracelets?|bangles?|cuffs?|joncs?)\b|(?:手鍊|手鏈|手鐲|手環)/iu },
    { type: 'Brooch', re: /\b(?:brooch(?:es)?|broches?|dress\s+clips?|lapel\s+pins?|pins?|[eé]pingles?|clips?)\b|(?:胸針|別針|胸花)/iu },
    { type: 'Ring', re: /\b(?:rings?|bands?|bagues?|chevali[eè]res?)\b|(?:戒指|指環)/iu },
    { type: 'Loose Stone', re: /\b(?:unmounted|non\s+mont[eé]e?|loose\s+(?:stone|ruby|sapphire|emerald|diamond|spinel|alexandrite|para[ií]ba))\b|(?:裸石|未鑲嵌)/iu },
  ];

  // 優先檢查標題，避免內文 "detachable as a pendant" 覆蓋主品項
  for (const item of checks) {
    if (item.re.test(title)) {
      // 若標題同時寫 "Pendant Necklace" / "Collier Pendentif" 或 "吊墜項鍊"，且為單主石時以 Pendant 為主；若為套鍊則 Necklace
      if (item.type === 'Necklace' && /\b(?:pendant|pendentif)\b|吊墜/i.test(title) && !/\bsuite|graduated|rivi[eè]re|套鍊/i.test(title)) {
        return 'Pendant';
      }
      return item.type;
    }
  }
  for (const item of checks) {
    if (item.re.test(description)) return item.type;
  }
  return null;
}

/**
 * 萃取切工形狀（cut_shape）
 */
export function extractCutShape(title = '', description = '') {
  const combined = `${title}\n${description}`;
  const shapes = [
    { shape: 'Sugar-loaf Cabochon', re: /\bsugar[-\s]?loaf(?:\s+cabochon)?\b|糖塔|糖麵包山/iu },
    { shape: 'Cabochon', re: /\bcabochons?\b|蛋面|弧面|素面/iu },
    { shape: 'Cushion', re: /\bcushion(?:[-\s]+(?:shaped|cut|mixed[-\s]?cut|modified|brilliant))?\b|枕形|墊形/iu },
    { shape: 'Emerald Cut', re: /\b(?:emerald[-\s]+cut|octagonal(?:[-\s]+(?:step[-\s]?cut|shaped|mixed[-\s]?cut))?|rectangular\s+step[-\s]?cut|cut[-\s]?cornered\s+rectangular\s+step[-\s]?cut)\b|祖母[綠绿][形切]|八角形(?:階梯)?/iu },
    { shape: 'Radiant', re: /\b(?:radiant[-\s]?cut|cut[-\s]?cornered\s+rectangular\s+(?:modified\s+brilliant|mixed[-\s]?cut))\b|雷迪恩|雷地恩|切角長方形混合/iu },
    { shape: 'Asscher', re: /\b(?:asscher[-\s]?cut|square\s+emerald[-\s]?cut)\b|阿斯切/iu },
    { shape: 'Oval', re: /\boval(?:[-\s]+(?:shaped|cut|mixed[-\s]?cut|brilliant))?\b|橢圓形|椭圆形/iu },
    { shape: 'Pear', re: /\bpear(?:[-\s]+(?:shaped|cut|modified\s+brilliant|brilliant))?\b|梨形|水滴形/iu },
    { shape: 'Heart', re: /\bheart(?:[-\s]+(?:shaped|cut|modified\s+brilliant))?\b|心形/iu },
    { shape: 'Marquise', re: /\b(?:marquise(?:[-\s]+(?:shaped|cut|brilliant))?|navette)\b|馬眼形|欖尖形/iu },
    { shape: 'Round', re: /\b(?:round(?:\s+brilliant)?|circular[-\s]?cut|old\s+european[-\s]?cut|old\s+mine[-\s]?cut)\b|圓形|圓明亮式/iu },
    { shape: 'Princess / Square', re: /\b(?:princess[-\s]?cut|square(?:[-\s]+(?:shaped|cut|modified))?)\b|公主方|正方形/iu },
    { shape: 'Briolette', re: /\bbriolettes?\b|水滴多面切/iu },
    { shape: 'Bead', re: /\bbeads?\b|圓珠|珠串/iu },
    { shape: 'Carved', re: /\bcarved\b|雕刻/iu },
    { shape: 'Trillion', re: /\b(?:trillion|triangular[-\s]?cut)\b|三角形/iu },
  ];
  for (const s of shapes) {
    if (s.re.test(combined)) return s.shape;
  }
  return null;
}

/**
 * 依寶石類別回傳對應的主石文字匹配詞，用來在克拉提取時避開配石鑽石重量
 */
function getGemWordPattern(gemCategory) {
  switch (gemCategory) {
    case 'ruby':
      return '(?:rub(?:y|ies|is)|紅寶石|红宝石|紅寶)';
    case 'sapphire':
      return '(?:sapphires?|saphirs?|padparadscha|藍寶石|蓝宝石|藍寶|帕帕拉恰)';
    case 'emerald':
      return '(?:emeralds?|[eé]meraudes?|祖母[綠绿])';
    case 'paraiba':
      return '(?:para[ií]ba(?:[-\\s]type)?(?:\\s+tourmalines?)?|tourmalines?|帕拉[依伊]巴(?:類)?(?:碧璽|碧玺)?)';
    case 'alexandrite':
      return '(?:alexandrites?|亞歷山大(?:變石|石)|變石)';
    case 'spinel':
      return '(?:spinels?|spinelles?|尖晶石)';
    case 'colored_diamond':
      return '(?:diamonds?|diamants?|鑽石|钻石|彩鑽|粉鑽|藍鑽|黃鑽|綠鑽|紅鑽|橘鑽|紫鑽)';
    default:
      return '(?:stone|gemstone|主石)';
  }
}

/**
 * 依寶石類別回傳「單數／複數」主石文字匹配詞，用來區分單石中心鑲嵌與多顆目標主石
 */
function getSingularGemWordPattern(gemCategory) {
  switch (gemCategory) {
    case 'ruby':
      return '(?:ruby|紅寶石|红宝石|紅寶)';
    case 'sapphire':
      return '(?:sapphire|padparadscha|藍寶石|蓝宝石|藍寶|帕帕拉恰)';
    case 'emerald':
      return '(?:emerald|祖母[綠绿])';
    case 'paraiba':
      return '(?:para[ií]ba(?:[-\\s]type)?(?:\\s+tourmaline)?|tourmaline|帕拉[依伊]巴(?:類)?(?:碧璽|碧玺)?)';
    case 'alexandrite':
      return '(?:alexandrite|亞歷山大(?:變石|石)|變石)';
    case 'spinel':
      return '(?:spinel|尖晶石)';
    case 'colored_diamond':
      return '(?:diamond|鑽石|钻石|彩鑽|粉鑽|藍鑽|黃鑽|綠鑽|紅鑽|橘鑽|紫鑽)';
    default:
      return '(?:ruby|sapphire|emerald|spinel|alexandrite|para[ií]ba|diamond|gemstone|stone|主石)';
  }
}

function getPluralGemWordPattern(gemCategory) {
  switch (gemCategory) {
    case 'ruby':
      return '(?:rubies|紅寶石|红宝石)';
    case 'sapphire':
      return '(?:sapphires|藍寶石|蓝宝石)';
    case 'emerald':
      return '(?:emeralds|祖母[綠绿])';
    case 'paraiba':
      return '(?:para[ií]ba(?:[-\\s]type)?\\s+tourmalines|tourmalines|para[ií]bas)';
    case 'alexandrite':
      return '(?:alexandrites|亞歷山大(?:變石|石)|變石)';
    case 'spinel':
      return '(?:spinels|尖晶石)';
    case 'colored_diamond':
      return '(?:fancy[\\s\\w-]{0,35}diamonds|彩鑽|粉鑽|黃鑽|藍鑽)';
    default:
      return '(?:rubies|sapphires|emeralds|spinels|alexandrites|para[ií]ba\\s+tourmalines?)';
  }
}

/**
 * 剝離敘述中屬於「非當前主石之副寶石」的總重子句（例如單主石帕拉依巴戒配鑲「pink sapphires weighing 2.15 carats in total」或「粉紅藍寶石共重2.15克拉」）
 * @param {string} text
 * @param {string|null} gemCategory
 */
function stripSecondaryColoredGemClauses(text, gemCategory) {
  if (!text || !gemCategory) return text || '';
  const otherGemPatterns = {
    ruby: '(?:sapphires?|emeralds?|spinels?|tourmalines?|garnets?|tsavorites?|藍寶石|粉紅藍寶石|祖母綠|尖晶石|碧璽|沙弗萊)',
    sapphire: '(?:rub(?:y|ies)|emeralds?|spinels?|tourmalines?|garnets?|tsavorites?|紅寶石|祖母綠|尖晶石|碧璽|沙弗萊)',
    emerald: '(?:rub(?:y|ies)|sapphires?|spinels?|tourmalines?|garnets?|紅寶石|藍寶石|尖晶石|碧璽)',
    paraiba: '(?:rub(?:y|ies)|(?:pink\\s+|yellow\\s+|blue\\s+)?sapphires?|emeralds?|spinels?|garnets?|紅寶石|粉紅藍寶石|藍寶石|祖母綠|尖晶石)',
    alexandrite: '(?:rub(?:y|ies)|sapphires?|emeralds?|spinels?|紅寶石|藍寶石|祖母綠|尖晶石)',
    spinel: '(?:rub(?:y|ies)|sapphires?|emeralds?|tourmalines?|紅寶石|藍寶石|祖母綠|碧璽)',
    colored_diamond: '(?:rub(?:y|ies)|sapphires?|emeralds?|spinels?|tourmalines?|紅寶石|藍寶石|祖母綠|尖晶石)',
  };
  const otherPat = otherGemPatterns[gemCategory];
  if (!otherPat) return text;
  const nonStop = '(?:[^,.;。；\\n]|\\.(?=\\d))*';
  const nonStopSentence = '(?:[^.;。；\\n]|\\.(?=\\d))*';
  return text
    .replace(
      new RegExp(
        `\\b(?:accented|flanked|surrounded|embellished|highlighted|bordered|framed)\\s+(?:by|with)${nonStopSentence}\\b${otherPat}\\b${nonStopSentence}`,
        'gi'
      ),
      ' '
    )
    .replace(
      new RegExp(
        `\\bset\\s+with${nonStop}\\b${otherPat}\\b${nonStop}`,
        'gi'
      ),
      ' '
    )
    .replace(
      new RegExp(
        `\\b${otherPat}\\s+(?:weighing|of|totalling|totaling)(?:[^.;\\n]|\\.(?=\\d)){0,45}?(?:carats?|cts?\\.?)(?:\\s+in\\s+total|\\s+total)?`,
        'gi'
      ),
      ' '
    )
    .replace(
      new RegExp(
        `(?:配(?:鑲|以)?|鑲嵌|輔以)?[^，,。；;\\n]{0,12}${otherPat}[^，,。；;\\n]{0,20}(?:共)?重[^，,。；;\\n]{0,15}克拉`,
        'gu'
      ),
      ' '
    );
}

/**
 * 將含千分位逗號的數字字串轉為浮點數（如 "1,244.69" -> 1244.69）
 */
function parseCaratNumber(rawNum) {
  if (rawNum === null || rawNum === undefined) return NaN;
  return Number(String(rawNum).replace(/,/g, ''));
}

const CARAT_NUM = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)';

/**
 * 解析主石克拉重量與珠寶結構（single / pair / multi）
 * @param {{ title?: string, description?: string, gemCategory?: string|null, jewelryType?: string|null }} params
 */
export function extractStructureAndCarat({
  title = '',
  description = '',
  gemCategory = null,
  jewelryType = null,
} = {}) {
  const combined = `${title}\n${description}`;
  const gemWord = getGemWordPattern(gemCategory);
  const singularGemWord = getSingularGemWordPattern(gemCategory);
  const pluralGemWord = getPluralGemWordPattern(gemCategory);

  // 先剝離配鑽／副石子句與非當前主石的副彩寶子句（如單顆帕拉依巴戒配鑲 pink sapphires weighing 2.15 carats in total）
  // 另針對佳士得常見格式做三層安全清理：
  // (a) 剝離 Gübelin 附信標題 "Information Sheet on Unheated Sapphires/Rubies/Emeralds"（避免複數寶石詞誤觸 multi）
  // (b) 非 colored_diamond 時，剝離獨立行配鑽摘要 "Diamonds: for an approximate total weight of ..." 與逗號後配鑽 "..., pear brilliant-cut diamonds of 3.11, 1.44 and 0.73 carats"
  // (c) colored_diamond 時，剝離逗號後「不帶 Fancy/彩鑽修飾」的白鑽配石清單（保護 The Eden Rose 10.20ct、The Golden Flame 8.92ct）
  let cleanedDesc = stripSecondaryColoredGemClauses(stripAccentDiamondClauses(description), gemCategory);
  cleanedDesc = cleanedDesc.replace(
    /\b(?:Information\s+Sheet|Gemmological\s+Profile|Appendix(?:\s+Letter)?)\s+(?:on|for)\s+[^.;\n]*/gi,
    ' '
  );
  // 剝離配石白鑽 GIA/CGL 證書行（明確標示 D–Z 白鑽色級者，永不代表彩寶或 Fancy 彩鑽主石，避免 "12 GIA ... D colour ... 7.56 carats total" 覆蓋主石重量或將單主石戒誤標為 multi）
  cleanedDesc = cleanedDesc.replace(
    /(?:^|\n)[ \t]*(?:copy\s+of\s+)?(?:\d{1,2}[ \t]+)?(?:GIA|CGL)\b[^\n]*?\b[D-Z](?:\s+to\s+[E-Z])?\s*(?:colour|color)\b[^\n]*/gi,
    '\n'
  );
  // 剝離點列式（•）純配鑽總重列（如 "• Numerous round diamonds weighing approxdimatly 0.29 carat total" / "• 16 round diamonds weighing approximately 1.90 carats total" / "• 40 round-cut diamonds weighing approximately 0.35 - 0.45 carat total"）
  // 僅針對不含目標彩寶詞（非彩鑽時）或不含 Fancy 彩鑽色詞（彩鑽時）之「複數配鑽 total」點列，絕不誤刪彩鑽主石列或單顆主石列！
  if (cleanedDesc.includes('•')) {
    const bulletTargetGuard =
      gemCategory === 'colored_diamond'
        ? /\bfancy\b|colou?red\s+diamonds?/i
        : new RegExp(`(?<![A-Za-zÀ-ÖØ-öø-ÿ])${gemWord}(?![A-Za-zÀ-ÖØ-öø-ÿ])`, 'iu');
    cleanedDesc = cleanedDesc.replace(/•[^•\n]+/g, (seg) => {
      if (bulletTargetGuard.test(seg)) return seg;
      if (
        /\bdiamonds\b/i.test(seg) &&
        (/\btotal\b/i.test(seg) ||
          /^(?:•\s*)?(?:numerous|several|accent|remaining|[2-9]\d*|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/i.test(
            seg
          ))
      ) {
        return ' ';
      }
      return seg;
    });
  }
  if (gemCategory && gemCategory !== 'colored_diamond') {
    // (1) 邦瀚斯主石與配鑽並列雙重正規化：
    //     "estimated sapphire and total diamond weight 18.60 and 1.30 carats respectively" -> 只保留主石重 "sapphire weighing 18.60 carats"
    //     "the emeralds and diamonds together weighing approximately 50.75 and 37.55 carats respectively" -> "emeralds weighing a total of 50.75 carats"（複數保留 total 訊號，防止後方 ranging from 覆蓋成 null）
    //     "藍寶石及鑽石分別共重約18.60及1.30克拉" -> 只保留主石重 "藍寶石共重約18.60克拉"
    // 注意：先於逗號配鑽剝離前正規化，且用 (?:[^.;\n]{0,25}) 容忍前面連接詞（如 ", the rubies and diamonds together weighing approximately 16.85 and 15.00 carats respectively"）
    cleanedDesc = cleanedDesc
      .replace(
        new RegExp(
          `(?:estimated|approximate|approx\\.?)?\\s*(?:total\\s+)?(?:the\\s+)?(${gemWord})\\s+and\\s+(?:the\\s+)?(?:estimated\\s+|approximate\\s+|approx\\.?\\s+)?(?:total\\s+)?diamonds?\\s+(?:(?:combined|together)\\s+)?(?:weights?|weighing)\\s*(?:of\\s+|(?:very\\s+)?approximately\\s+|approx\\.?\\s+)?(\\d+(?:\\.\\d+)?)\\s*(?:carats?|cts?\\.?)?\\s+and\\s+\\d+(?:\\.\\d+)?\\s*(?:carats?|cts?\\.?)(?:\\s+respectively)?`,
          'gi'
        ),
        (_, gemMatch, wt) =>
          /s$|ies$/i.test(gemMatch)
            ? `${gemMatch} weighing a total of ${wt} carats`
            : `${gemMatch} weighing ${wt} carats`
      )
      .replace(
        new RegExp(
          `(${gemWord})\\s*(?:及|與|和)\\s*(?:配)?鑽石\\s*分別(?:共|總)?重(?:約)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:克拉)?\\s*(?:及|與|和)\\s*\\d+(?:\\.\\d+)?\\s*克拉`,
          'gu'
        ),
        '$1共重約$2克拉'
      )
      // (2) 剝離獨立配鑽重量子句（如 "estimated total diamond weight 3.00 carats" / "Diamonds: stamped 1.42cts total" / "鑽石共重約3.00克拉" / ", ... diamonds of ..."）
      .replace(
        /\b(?:estimated|approximate|approx\.?|remaining)?\s*(?:total\s+)?diamonds?\s+(?:total\s+)?weight\s*(?:of|approx(?:imately)?\.?|:)?\s*(?:[^.;\n]|\.(?=\d))*?(?:carats?|cts?\.?)/gi,
        ' '
      )
      .replace(/(?:(?<![彩粉黃藍綠橘橙紅紫])鑽石|白鑽)(?:共|總)?重(?:約)?\s*\d+(?:\.\d+)?\s*克拉/gu, ' ')
      .replace(/(?:^|\n|\s)Diamonds?\s*:\s*(?:stamped\s+|approx\.?\s+|approximately\s+)?\d+(?:\.\d+)?\s*(?:carats?|cts?\.?)(?:\s+total)?/gi, ' ')
      .replace(/(?:^|\n)\s*Diamonds?\s*:\s*[^\n]*/gi, ' ')
      .replace(
        new RegExp(
          `(?<!\\b(?:weighing|of)\\s+\\d+(?:\\.\\d+)?\\s*(?:carats?|cts?\\.?)?\\s+(?:and|or)\\s+\\d+(?:\\.\\d+)?\\s*(?:carats?|cts?\\.?)?\\s+respectively\\s*),\\s*(?:[^,.;\\n]*?(?:emerald|square|baguette|pear|round|oval|marquise|cushion|shield|heart|brilliant|step|old|single|rose|tapered|trilliant|triangular|trapezoid|half[-\\s]?moon)[-\\s]?(?:cut|shaped)?\\s+)*(?:[^,.;\\n]|\\.(?=\\d)){0,45}\\bdiamonds?\\b(?:\\s+(?:of|weighing|weighs|totalling|totaling|ranging\\s+from))?(?:[^.;\\n]|\\.(?=\\d)){0,90}?(?:carats?|cts?\\.?)(?:\\s+(?:in\\s+)?total)?`,
          'gi'
        ),
        (match) => {
          const withoutCutWord = match.replace(/\bemerald[-\s]?(?:cut|shaped)\b/gi, ' ');
          if (new RegExp(`(?<![A-Za-zÀ-ÖØ-öø-ÿ])${gemWord}(?![A-Za-zÀ-ÖØ-öø-ÿ])`, 'iu').test(withoutCutWord)) {
            return match;
          }
          return ' ';
        }
      );
  } else if (gemCategory === 'colored_diamond') {
    // 剝離獨立行純白鑽／剩餘副鑽配石摘要行（如 "Diamonds: 2 half moon ..." / "Remaining colored diamonds: ..."）與逗號後純白鑽配石清單
    cleanedDesc = cleanedDesc
      .replace(/(?:^|\n)[ \t]*(?:Remaining[ \t]+(?:colou?red[ \t]+)?)?Diamonds?[ \t]*:[ \t]*(?![^\n]*\bfancy\b)[^\n]*/gi, '\n')
      .replace(
        /\b(?:estimated|approximate|approx\.?)?\s*(?:total\s+)?(?:remaining|accent)\s+diamonds?\s+weight\s*(?:of|approx(?:imately)?\.?|:)?\s*(?:[^.;\n]|\.(?=\d))*?(?:carats?|cts?\.?)/gi,
        ' '
      )
      .replace(
        /,\s*(?!(?:[^,.;\n]*\b(?:fancy|pink|blue|yellow|green|orange|red|purple|violet|brown|colou?red)\b))(?:[^,.;\n]|\.(?=\d)){0,45}\bdiamonds?\b\s+(?:of|weighing|totalling|totaling|ranging\s+from)(?:[^.;\n]|\.(?=\d)){0,110}?(?:carats?|cts?\.?)(?:\s+(?:in\s+)?total)?/gi,
        ' '
      );
  }
  const primaryDesc = cleanedDesc;
  const primaryText = `${title}\n${primaryDesc}`;

  // 1. 判斷是否為明確的成對結構（pair）或多主石結構（multi）
  // 重要：必須基於已剝離配鑽後的 primaryText 判斷，且非耳環／袖扣品項時，
  // "pair of" 必須位於標題或緊扣目標寶石（防止 "flanked by a pair of triangle-shaped diamonds" 或 "designed as a pair of intertwining feathers" 誤將單石戒判為 pair！）
  const isEarringOrCufflink = jewelryType === 'Earrings' || jewelryType === 'Cufflinks';
  const pairOfTitleOrGemRe = new RegExp(
    `\\b(?:pair\\s+of|paire\\s+de)\\s+(?:[^,.;\\n]{0,35}?)${gemWord}\\b`,
    'i'
  );
  const hasPairHint =
    isEarringOrCufflink ||
    /\b(?:pair\s+of|paire\s+de)\b/i.test(title) ||
    pairOfTitleOrGemRe.test(primaryText) ||
    /\b(?:two[-\s]?stone|toi\s+et\s+moi|twin[-\s]?stone)\b/i.test(primaryText) ||
    /(?:一對|成對|雙主石|耳環|耳墜|耳釘|耳夾)/u.test(primaryText);

  // 多主石數量詞必須緊扣目標寶石（不可因 "ring size six" 或 "ten pear-shaped diamonds" 配鑽而誤判！）
  const multiCountPrefix =
    '(?:three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:-[a-z]+)?|thirty(?:-[a-z]+)?|forty(?:-[a-z]+)?|fifty(?:-[a-z]+)?|sixty(?:-[a-z]+)?|seventy(?:-[a-z]+)?|eighty(?:-[a-z]+)?|ninety(?:-[a-z]+)?|hundred|several|numerous|[3-9]|[1-9]\\d+)';
  const multiTargetGemRe = new RegExp(
    `\\b(?:(?:graduated\\s+)?(?:line|row|series|strand|cluster|group)\\s+of\\s+(?:${multiCountPrefix}\\s+)?|comprising\\s+${multiCountPrefix}\\s+|${multiCountPrefix}\\s+)(?:[^,.;。；\\n]{0,55}?)${pluralGemWord}\\b`,
    'i'
  );
  const hasGroupOrComprisingMulti =
    /\b(?:group\s+of\s+(?:unmounted\s+)?(?:colou?red\s+)?(?:diamonds|rubies|sapphires|emeralds|spinels|alexandrites|para[ií]ba|gemstones)|comprising\s+(?:three|four|five|six|seven|eight|nine|ten|[3-9]|[1-9]\d+)\b)/i.test(
      primaryText
    ) || /\bgroup\s+of\s+unmounted\b/i.test(title);
  const hasRangingFromMulti =
    /\branging\s+from\s+(?:\d+(?:\.\d+)?)\s*(?:carats?|cts?\.?)?\s+to\s+(?:\d+(?:\.\d+)?)\s*(?:carats?|cts?\.?)/i.test(
      primaryText
    );
  const hasMultiCountWords =
    multiTargetGemRe.test(primaryText) ||
    hasGroupOrComprisingMulti ||
    hasRangingFromMulti ||
    /(?:多顆|套組|套鍊|套裝|串鍊|排戒|共(?:鑲|計)?\s*(?:[三四五六七八九十百]|[3-9]|[1-9]\d+)\s*顆)/u.test(primaryText);

  // 單主石中心鑲嵌判斷：
  // 1) 明確指向單一目標主石（suspending/centring/set with a ...）
  // 2) 佳士得簡潔式單主石項鍊（例如 "THE BLUE BELLE" 項鍊內文寫 "Cushion modified mixed-cut sapphire of 392.52 carats" 且無複數目標寶石或多顆數量詞）
  const singleStoneCenterRe = new RegExp(
    `\\b(?:suspending|cent(?:er|r)ing|cent(?:er|r)ed\\s+(?:on|with|by)|set\\s+with)\\s+(?:a|an|one)\\s+(?!graduated\\b|row\\b|line\\b|series\\b|strand\\b|pair\\b|cluster\\b|group\\b|suite\\b|set\\b)(?:[^,.;。；\\n]{0,50}?)${singularGemWord}\\b`,
    'i'
  );
  const hasPluralTargetGemsEarly = new RegExp(`(?<![A-Za-zÀ-ÖØ-öø-ÿ])${pluralGemWord}(?![A-Za-zÀ-ÖØ-öø-ÿ])`, 'iu').test(
    primaryText
  );
  // 檢查是否有 3 顆以上逗號並列重量（如 "11.17, 9.46 and 7.01 carats" 或 "7.90, 6.86, 3.07 and 2.28 carats"）
  // 僅當該並列清單屬於目標主石（且非已在前段明示單數主石重量的三石／群鑲戒）才視為 multi
  // 支援括號尺寸夾在寶石與重量之間，如 "1 heart shape diamond (5.88 x 6.21 x 3.78 mm) weighing 1.02carats" 或 "stated to weigh 1.73 carats"
  const singularStoneOfSingleWeightRe = new RegExp(
    `(?<![A-Za-zÀ-ÖØ-öø-ÿ])${singularGemWord}(?:\\s*\\([^)]{1,45}\\))?(?:\\s*,\\s*|\\s+)(?:of|weigh(?:ing|s)|stated\\s+to\\s+weigh|(?:very\\s+)?approximately|approx\\.?)\\s+(?:(?:very\\s+)?approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)\\d+(?:\\.\\d+)?\\s*(?:carats?|cts?\\.?)(?!\\s*(?:total|and\\s+\\d))`,
    'iu'
  );
  const multiWeightListRe =
    /(?<!\d|\.)(\d+(?:\.\d+)?)\s*(?:,\s*\d+(?:\.\d+)?){1,}\s*(?:and|&|et|及|與|和)\s*(?<!\d|\.)(\d+(?:\.\d+)?)\s*(?:carats?|cts?\.?|克拉)/i;
  const isUnmountedSingleLooseStone =
    jewelryType === 'Loose Stone' &&
    !hasGroupOrComprisingMulti &&
    !hasPairHint &&
    !hasMultiCountWords &&
    !multiWeightListRe.test(primaryText) &&
    !/\bgroup\s+of\b/i.test(title) &&
    !/\b(?:two|three|four|five|six|seven|eight|nine|ten|[2-9]|[1-9]\d+)\s+(?:unmounted|loose)\b/i.test(title) &&
    !/\b(?:diamonds|rubies|sapphires|emeralds|spinels|alexandrites|tourmalines|gemstones)\b/i.test(title) &&
    (singularStoneOfSingleWeightRe.test(primaryText) ||
      /\b(?:an?\s+unmounted|one\s+loose|1\s+loose)\b/i.test(primaryText));
  const hasSingularMainStoneFirst =
    (!hasPairHint && singularStoneOfSingleWeightRe.test(primaryText)) || isUnmountedSingleLooseStone;

  const multiWeightListMatch = !hasSingularMainStoneFirst ? primaryText.match(multiWeightListRe) : null;
  const hasMultiWeightList = Boolean(multiWeightListMatch);

  const isSingularMainRingPendantBrooch =
    hasSingularMainStoneFirst && ['Ring', 'Pendant', 'Brooch', 'Loose Stone'].includes(jewelryType);

  // 注意：必須使用水平空白 [ \t]+ 且限制 2 位數以內（3..99），嚴格防止 "circa 1910\n\nGIA" 跨換行被誤當 "1910 GIA"！
  const hasMultiCertSummary =
    !isSingularMainRingPendantBrooch &&
    (/\b(?:[3-9]|[1-9]\d)[ \t]+(?:GIA|SSEF|G[üu]belin|Guebelin|AGL|GRS|AIGS|Lotus|CGL)\b/i.test(primaryText) ||
      /\b\d+(?:\.\d+)?[ \t]+to[ \t]+\d+(?:\.\d+)?[ \t]*(?:carats?|cts?\.?)\b/i.test(primaryText));
  // 若已明確「單主石中心鑲嵌」（如 "Centering an oval-shaped ruby, weighing 5.03 carats"）且全文無任何複數目標寶石（rubies），
  // 則配鑽結構詞 "graduated diamond necklace" / "alternating baguette and round ... diamonds" 絕不可把單主石項鍊覆寫為 multi！
  const hasStructuralMultiDesignWords =
    /\b(?:rivi[eè]re|graduated|alternating\s+with|line\s+of|row\s+of|strand\s+of|suite|parure|set\s+with\s+(?:three|four|five|six|seven|eight|nine|ten|\d{2,}))\b/i.test(
      primaryText
    ) &&
    !(
      !hasPluralTargetGemsEarly &&
      (singleStoneCenterRe.test(primaryText) || isUnmountedSingleLooseStone) &&
      !/\b(?:suite|parure)\b/i.test(primaryText)
    );
  const hasExplicitMultiStoneCount =
    !isUnmountedSingleLooseStone &&
    (hasMultiCountWords || hasMultiWeightList || hasMultiCertSummary || hasStructuralMultiDesignWords);
  const hasTrailingTotalCarat = new RegExp(`(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)\\s+(?:in\\s+)?total\\b`, 'i').test(
    primaryText
  );

  const isSingleStoneNecklaceOrBracelet =
    !hasExplicitMultiStoneCount &&
    !hasPluralTargetGemsEarly &&
    !hasTrailingTotalCarat &&
    (singleStoneCenterRe.test(primaryText) ||
      singularStoneOfSingleWeightRe.test(primaryText) ||
      /(?:主石(?:鑲嵌)?一顆|單主石|鑲嵌一顆)/u.test(primaryText));

  // (1) 若為明確成對耳環（hasPairHint），排除被 "or" 連接的雙重（如 "ruby weighing 1.04 or 1.01 carats respectively"）被誤拆成單石，
  // 並僅在「確實非成對雙重」且「非多顆總重」時才走單重或總重分支
  const pairNearGemRe = new RegExp(
    `${gemCategory === 'colored_diamond' && !hasPairHint ? '(?:fancy[\\s\\w-]{1,35}diamonds|colou?red\\s+diamonds|彩鑽|粉鑽|黃鑽|藍鑽)' : gemWord}(?:[^,.;。；\\n]|\\.(?=\\d)){0,35}?(?:weighing|of|重(?:約)?|分別重(?:約)?)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:carats?|cts?\\.?|克拉)?\\s*(?:and\\s+the\\s+other\\s+weighing|and|or|&|及|與|和|、)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:(?:carats?|cts?\\.?|克拉)(?:\\s+respectively)?|respectively\\b)`,
    'i'
  );
  const hasExplicitPairWeightsEarly =
    hasPairHint &&
    !hasMultiCountWords &&
    !hasTrailingTotalCarat &&
    !new RegExp(`${gemWord}\\s*:[^\\n]{0,60}?total\\s+weight\\s+of`, 'i').test(primaryText) &&
    pairNearGemRe.test(primaryText);

  // 2. 優先擷取「3 顆以上並列多主石重量」或「雙主石個別重量」模式
  let stoneWeights = [];
  let totalCarat = null;
  let singleStoneCarat = null;
  let explicitPairWeights = false;
  let explicitMultiWeights = false;
  let forceSingleForColoredDiamond = false;

  // 2a. 彩鑽專屬：Toi et Moi / Twin-Stone / Crossover / 雙石結構精準區分
  //     (i) 兩顆獨立 Fancy 彩鑽（如 Mouawad "Fancy Intense Blue diamond, weighing 5.03 carats ... Fancy Purple-Pink diamond, weighing 5.13 carats"）-> pair / 10.16ct / [5.03, 5.13]
  //     (ii) 1 顆白鑽 + 1 顆 Fancy 彩鑽（如 Toi et Moi / Crossover / Pair of Ear Studs 1白+1彩）-> 彩鑽主石僅 1 顆，鎖定緊貼 Fancy 的重量（6.11ct / 0.67ct / 3.17ct / 2.65ct）並標 single！
  if (gemCategory === 'colored_diamond') {
    const fancySingleWeightRe = new RegExp(
      `\\b(${FANCY_INTENSITY_EN}\\s+${FANCY_MODIFIERS_EN}${FANCY_HUE_EN}(?:-${FANCY_MODIFIERS_EN}${FANCY_HUE_EN})?)(?:\\s+(?:center\\s+)?(?:[a-z-]+\\s+){0,5}?)?(?:diamond)?(?:\\s*\\([^)]{1,45}\\))?(?:\\s*,\\s*|\\s+)(?:weigh(?:ing|s)|of|stated\\s+to\\s+weigh)\\s+(?:(?:very\\s+)?approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:carats?|cts?\\.?)`,
      'gi'
    );
    const fancyWeightMatches = [];
    for (const m of primaryDesc.matchAll(fancySingleWeightRe)) {
      const w = Number(m[2]);
      if (Number.isFinite(w) && w > 0 && w < 1000) {
        const gradeKey = m[1].toLowerCase().replace(/\s+/g, ' ').trim();
        // 避免把圖錄正文與證書重複提及「同一顆彩鑽（同色級且同重量）」算成兩顆
        const dup = fancyWeightMatches.some((x) => x.gradeKey === gradeKey && Math.abs(x.weight - w) < 0.015);
        if (!dup) {
          fancyWeightMatches.push({ gradeKey, weight: w });
        }
      }
    }

    // 也捕捉證書敘述 "stating that the diamond, weighing 6.11 carats, is Fancy Yellow" / "The diamond weighing 0.67ct, Fancy Vivid Orange-Yellow" / "GIA, 2008, report no. 2105435051: 1.31 carats, Fancy Light Bluish Green"
    if (fancyWeightMatches.length < 2) {
      const certWeightThenFancyRe = new RegExp(
        `(?:\\bdiamond(?:\\s*,\\s*|\\s+)(?:weigh(?:ing|s)|of)\\s+|:\\s*)(?:(?:very\\s+)?approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:carats?|cts?\\.?)(?:\\s*,\\s*|\\s+)(?:is\\s+(?:natural\\s+)?)?(${FANCY_INTENSITY_EN}\\s+${FANCY_MODIFIERS_EN}${FANCY_HUE_EN}(?:-${FANCY_MODIFIERS_EN}${FANCY_HUE_EN})?)\\b`,
        'gi'
      );
      for (const m of primaryDesc.matchAll(certWeightThenFancyRe)) {
        const w = Number(m[1]);
        if (Number.isFinite(w) && w > 0 && w < 1000) {
          const gradeKey = m[2].toLowerCase().replace(/\s+/g, ' ').trim();
          const dup = fancyWeightMatches.some((x) => Math.abs(x.weight - w) < 0.015);
          if (!dup) {
            fancyWeightMatches.push({ gradeKey, weight: w });
          }
        }
      }
    }

    // 額外保護：在單主石（非 hasPairHint）時，避免抓到配鑽點列以外的小裝飾石，僅當「全文確實只有 1 顆獨立 Fancy 重量」且無多顆數量詞時鎖定
    if (fancyWeightMatches.length === 2 && hasPairHint) {
      const w1 = fancyWeightMatches[0].weight;
      const w2 = fancyWeightMatches[1].weight;
      // 防極端每克拉失真：若標題為「白鑽在前、彩鑽在後」（如 "PAIR OF DIAMOND AND COLOURED DIAMOND EARRINGS"：主石為 8.21 + 8.01ct D/IF 白鑽，僅綴兩顆 0.16 + 0.14ct 裝飾粉鑽），
      // 不可把 0.30ct 微小粉鑽當成整對 NT$3,820 萬白鑽耳環的單石均價分母（會炸出 NT$1.27 億/ct 假單價），標為 multi 隔離單石統計！
      const plainDiamBeforeCdTitle =
        /\bdiamonds?\b[^.;\n]{0,25}\band\s+(?:fancy\s+)?colou?red\s+diamonds?\b/i.test(title) &&
        w1 + w2 < 0.6 &&
        /\b(?:[D-F]\s*(?:colour|color)\b|Internally\s+Flawless|Flawless)\b/i.test(description);
      if (plainDiamBeforeCdTitle) {
        stoneWeights = [w1, w2];
        totalCarat = Number((w1 + w2).toFixed(2));
        explicitMultiWeights = true;
      } else {
        stoneWeights = [w1, w2];
        totalCarat = Number((w1 + w2).toFixed(2));
        singleStoneCarat = Number(((w1 + w2) / 2).toFixed(2));
        explicitPairWeights = true;
      }
    } else if (fancyWeightMatches.length === 1 && !hasExplicitMultiStoneCount && !isEarringOrCufflink) {
      // 檢查是否屬於「1 白鑽＋1 彩鑽」之 Toi et Moi / Twin-stone / Crossover 雙主石戒或三石戒（含 D–Z / near-colorless / 無修飾白鑽伴侶石）
      const hasPartnerWhiteDiamond =
        /\b(?:toi\s+et\s+moi|twin[-\s]?stone|two[-\s]?stone|crossover|bypass)\b/i.test(primaryText) ||
        /\b(?:near[-\s]?colou?rless|[D-Z]\s*(?:colour|color)\b|(?:colour|color)(?:\s+grade)?\s+(?:of|is|as|[:：])\s*[D-Z]\b)\b/i.test(
          description
        );
      if (hasPartnerWhiteDiamond && !/\b(?:and\s+(?:a\s+)?(?:second|another)\s+fancy|both\s+fancy)\b/i.test(primaryText)) {
        const w = fancyWeightMatches[0].weight;
        totalCarat = Number(w.toFixed(2));
        singleStoneCarat = totalCarat;
        stoneWeights = [totalCarat];
        forceSingleForColoredDiamond = true;
      } else if (!hasPairHint) {
        // 單主石彩鑽戒（含三石戒如 "old-cut diamond stated to weigh 1.12 carats ... fancy light blueish green diamond of 1.31 carats"）：優先鎖定緊貼 Fancy 之彩鑽重！
        const w = fancyWeightMatches[0].weight;
        totalCarat = Number(w.toFixed(2));
        singleStoneCarat = totalCarat;
        stoneWeights = [totalCarat];
      }
    }
  }

  if (multiWeightListMatch) {
    const nums = [...multiWeightListMatch[0].matchAll(/(?<!\d|\.)(\d+(?:\.\d+)?)/g)]
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n) && n > 0 && n < 1000);
    if (nums.length >= 3) {
      stoneWeights = nums;
      totalCarat = Number(nums.reduce((a, b) => a + b, 0).toFixed(2));
      explicitMultiWeights = true;
    }
  }

  // 若為明確多顆總重（如 "16 sapphires of 13.37 to 3.43 carats ... 104.61 carats total" 或 "16 GIA, 2005: 4.07 to 1.03 carat ... 26.77 carats total"），優先先取總重避免抓成單顆重
  // 若已屬單主石戒指／吊墜／胸針（isSingularMainRingPendantBrooch），不讓後方副彩鑽總重（如 "Colored diamonds: 8 pear with approximate total weight of 2.68 carats"）蓋掉單主石重量！
  // 若已屬明確成對雙重（hasExplicitPairWeightsEarly），也交由下方 pair 支線處理，避免漏抓兩顆！
  if (
    totalCarat === null &&
    !isSingularMainRingPendantBrooch &&
    !hasExplicitPairWeightsEarly &&
    (!hasSingularMainStoneFirst || hasExplicitMultiStoneCount || hasTrailingTotalCarat)
  ) {
    const trailingTotalRe = new RegExp(
      `(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)\\s+(?:in\\s+)?total\\b`,
      'i'
    );
    const gemTotalPrefixRe = new RegExp(
      `${gemWord}(?:[^.;\\n]|\\.(?=\\d)){0,80}?(?:weighing\\s+a\\s+total\\s+of|(?:approximate\\s+|approx\\.?\\s*)?total\\s+weight\\s+of|totalling|totaling|combined\\s+weight\\s+of)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
      'i'
    );
    const mGemTotal = primaryText.match(gemTotalPrefixRe);
    const mTrailingTotal =
      !mGemTotal && (hasMultiCountWords || hasPluralTargetGemsEarly || hasMultiCertSummary || hasTrailingTotalCarat)
        ? primaryText.match(trailingTotalRe)
        : null;
    if (mGemTotal) {
      const val = parseCaratNumber(mGemTotal[1]);
      if (Number.isFinite(val) && val > 0 && val < 50000) {
        totalCarat = Number(val.toFixed(2));
      }
    } else if (mTrailingTotal) {
      const val = parseCaratNumber(mTrailingTotal[1]);
      if (Number.isFinite(val) && val > 0 && val < 50000) {
        totalCarat = Number(val.toFixed(2));
      }
    }
  }

  // 若非 3 顆以上並列清單，且非已明確標示單數主石重量的三石戒，才檢查「雙主石個別重量」模式
  if (!explicitMultiWeights && totalCarat === null && (!hasSingularMainStoneFirst || hasExplicitPairWeightsEarly)) {
    // 重要防誤判：pairNearGemRe 嚴格不可橫跨逗號（[^,.;。；\n]），防止 "ruby of 25.59 carats, shield-shaped diamonds of 2.70 and 2.47 carats" 跨逗號把配鑽雙重黏到紅寶石上！
    // 且非 colored_diamond 時，主石詞與重量之間不得出現 diamonds?；若為 colored_diamond 且非成對耳環(!hasPairHint)，雙重必須緊貼含 Fancy/彩鑽修飾的複數 diamonds 或由 hasPairHint 觸發。
    // 支援：(a) "weighing 4.31 and 5.63 respectively"（漏寫 carats）、(b) "weighing 1.04 or 1.01 carats respectively"（or 連接）、
    //       (c) "One set with an oval ruby weighing 4.03 carats, the other with a cushion-shaped ruby weighing 4.11 carats"（兩段各自描述）、
    //       (d) "weighing 1.00 carat each"（each 後置）。
    const pairTwoWeightsRe =
      /(?<!,\s*)(?:(?:weighing|of|approximately|approx\.?|重(?:約)?|分別重(?:約)?)\s*)?(?:approximately\s+|approx\.?\s*)?(?<!\d|\.|,\s)(\d+(?:\.\d+)?)\s*(?:carats?|cts?\.?|克拉)?\s*(?:and\s+the\s+other\s+weighing|and|or|&|及|與|和|、)\s*(?:approximately\s+|approx\.?\s*)?(?<!\d|\.)(\d+(?:\.\d+)?)\s*(?:(?:carats?|cts?\.?|克拉)(?:\s+respectively)?|respectively\b)/i;

    const pairGemPrefix =
      gemCategory === 'colored_diamond' && !hasPairHint
        ? '(?:fancy[\\s\\w-]{1,35}diamonds|colou?red\\s+diamonds|彩鑽|粉鑽|黃鑽|藍鑽)'
        : gemWord;

    const pairNearGemRe = new RegExp(
      `${pairGemPrefix}(?:[^,.;。；\\n]|\\.(?=\\d)){0,35}?(?:weighing|of|重(?:約)?|分別重(?:約)?)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:carats?|cts?\\.?|克拉)?\\s*(?:and\\s+the\\s+other\\s+weighing|and|or|&|及|與|和|、)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:(?:carats?|cts?\\.?|克拉)(?:\\s+respectively)?|respectively\\b)`,
      'i'
    );

    const pairTwoClausesSameGemRe = new RegExp(
      `${singularGemWord}(?:\\s*,\\s*|\\s+)(?:weigh(?:ing|s)|of)\\s+(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:carats?|cts?\\.?)(?:[^.;\\n]|\\.(?=\\d)){0,95}?\\b(?:the\\s+other|another|and\\s+(?:an?|one))\\b(?:[^.;\\n]|\\.(?=\\d)){0,55}?${singularGemWord}(?:\\s*,\\s*|\\s+)(?:weigh(?:ing|s)|of)\\s+(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)(\\d+(?:\\.\\d+)?)\\s*(?:carats?|cts?\\.?)`,
      'i'
    );

    // 重要：當 hasPairHint 為真且內文無 "respectively" 時，勿讓 pairTwoWeightsRe 搶先配到「主石＋配鑽」；但若有 pairNearGemRe（緊扣主石，如 "sapphire weighing 4.31 and 5.63 respectively" / "ruby weighing 1.04 or 1.01 carats respectively"）則一律優先採用！
    const pairMatch =
      primaryText.match(pairNearGemRe) ||
      (hasPairHint ? primaryText.match(pairTwoClausesSameGemRe) : null) ||
      (hasPairHint ? primaryText.match(pairTwoWeightsRe) : null);

    const eachWeightRe =
      /(?:(?:each\s+weighing|weighing\s+each|每顆(?:各)?重(?:約)?|各重(?:約)?)\s*(?:approximately\s+|approx\.?\s*)?(?<!\d|\.)(\d+(?:\.\d+)?)\s*(?:carats?|cts?\.?|克拉)|weigh(?:ing|s)\s+(?:approximately\s+|approx\.?\s*)?(?<!\d|\.)(\d+(?:\.\d+)?)\s*(?:carats?|cts?\.?)\s+each\b)/i;
    const eachMatch = primaryText.match(eachWeightRe);

    if (pairMatch) {
      const w1 = Number(pairMatch[1]);
      const w2 = Number(pairMatch[2]);
      if (w1 > 0 && w2 > 0 && w1 < 1000 && w2 < 1000) {
        stoneWeights = [w1, w2];
        totalCarat = Number((w1 + w2).toFixed(2));
        singleStoneCarat = Number(((w1 + w2) / 2).toFixed(2));
        explicitPairWeights = true;
      }
    } else if (eachMatch && hasPairHint) {
      const w = Number(eachMatch[1] || eachMatch[2]);
      if (w > 0 && w < 1000) {
        stoneWeights = [w, w];
        totalCarat = Number((w * 2).toFixed(2));
        singleStoneCarat = Number(w.toFixed(2));
        explicitPairWeights = true;
      }
    }
  }

  // 3. 若非成對個別重量，依優先序抽取主石重量（支援千分位逗號 1,244.69，並防小數點斷裂 (?<!\d|\.)）
  // 特別注意：若為 "ranging from 2.09 to 0.27 carats" 或 "Comprising 26 ... coloured diamonds" 且沒有明確總重，
  // 絕不可退回單顆 fallback 抓成 0.27ct 最小顆或其中一張證書小石！
  if (totalCarat === null) {
    const isUnweightedMultiGroup = hasRangingFromMulti || hasGroupOrComprisingMulti;
    const candidates = isUnweightedMultiGroup
      ? [
          // 僅接受明確總重（weighing a total of / total weight of / X carats total）
          new RegExp(
            `${gemWord}(?:[^.;\\n]|\\.(?=\\d)){0,80}?(?:weighing\\s+a\\s+total\\s+of|(?:approximate\\s+|approx\\.?\\s*)?total\\s+weight\\s+of|totalling|totaling|combined\\s+weight\\s+of)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
            'i'
          ),
          new RegExp(
            `(?:(?:approximate\\s+|approx\\.?\\s*)?total\\s+weight\\s+of|weighing\\s+a\\s+total\\s+of|totalling|totaling)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
            'i'
          ),
          new RegExp(`(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)\\s+(?:in\\s+)?total\\b`, 'i'),
        ]
      : [
          // 若為單主石戒指／吊墜／胸針，先優先抓主石緊鄰重量（避免後方副石總重覆蓋主石重）
          ...(isSingularMainRingPendantBrooch
            ? []
            : [
                // (a) 英文總重明確標示：weighing a total of 52.30 carats / approximate total weight of 1,244.69 carats / 104.61 carats total
                new RegExp(
                  `${gemWord}(?:[^.;\\n]|\\.(?=\\d)){0,60}?(?:weighing\\s+a\\s+total\\s+of|(?:approximate\\s+|approx\\.?\\s*)?total\\s+weight\\s+of|totalling|totaling|combined\\s+weight\\s+of)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
                  'i'
                ),
                new RegExp(`(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)\\s+(?:in\\s+)?total\\b`, 'i'),
              ]),
          // (b) 英文主石緊鄰重量：sapphire weighing 16.40 carats / sapphire, weighing 6.99 carats / tourmaline (12.79 x 11.30 x 8.29 mm) weighing 8.25 carats / diamond (5.88 x 6.21 x 3.78 mm) weighing 1.02carats / ruby stated to weigh 7.59 carats / sapphire weighing and measuring approximately 3.00 carats / Cabochon sapphire of 32.24 carats
          new RegExp(
            `${gemWord}(?:\\s*\\([^)]{1,45}\\))?(?:\\s*,\\s*(?:weigh(?:ing|s)|stated\\s+to\\s+weigh|(?:very\\s+)?approximately|approx\\.?)|(?:[^,.;\\n]|\\.(?=\\d)){0,50}?(?:weigh(?:ing|s)(?:\\s+and\\s+measuring)?|stated\\s+to\\s+weigh|(?<![a-z])of|(?:very\\s+)?approximately|approx\\.?))\\s+(?:an?\\s+approximate\\s+weight\\s+of\\s+|(?:very\\s+)?approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
            'i'
          ),
          // (b2) 佳士得／邦瀚斯估重區間格式：Ruby: with an approximate weight of 34.00 - 36.00 carats / emerald (13.27 x 11.49 x 5.73 mm) weighing approximately 5.90 - 5.95 carats（取區間中值）
          {
            range: true,
            re: new RegExp(
              `${gemWord}(?:\\s*\\([^)]{1,45}\\))?(?:[^.;\\n]|\\.(?=\\d)){0,65}?(?:weight\\s+of|weigh(?:ing|s)|of)\\s*(?:(?:very\\s+)?approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:-|–|—|to)\\s*(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
              'i'
            ),
          },
          // (c) 英文前置重量：16.40-carat Kashmir sapphire / 6.12ct ruby
          new RegExp(
            `(?<!\\d|\\.)${CARAT_NUM}\\s*[-\\s]?(?:carats?|cts?\\.?)\\s+(?:[^,.;\\n]|\\.(?=\\d)){0,45}?${gemWord}`,
            'i'
          ),
          // (d) 中文主石明確標示：主石重約8.52克拉 / 重約8.52克拉...祖母綠 / 約8.52克拉哥倫比亞...祖母綠
          new RegExp(`(?:主石(?:約)?重|主石鑲嵌一顆重(?:約)?|共重(?:約)?|總重(?:約)?)\\s*(?<!\\d|\\.)${CARAT_NUM}\\s*克拉`, 'u'),
          new RegExp(`(?:重約|約重|約)?\\s*(?<!\\d|\\.)${CARAT_NUM}\\s*克拉[^，,。；;\\n]{0,25}?${gemWord}`, 'iu'),
          // (e) 總重通用語句（常用於對石耳環與巨量珠串如 "approximate total weight of 1,244.69 carats"）
          new RegExp(
            `(?:(?:approximate\\s+|approx\\.?\\s*)?total\\s+weight\\s+of|weighing\\s+a\\s+total\\s+of|totalling|totaling)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
            'i'
          ),
          // (e2) 通用估重區間 fallback（取中值）
          {
            range: true,
            re: new RegExp(
              `(?:weight\\s+of|weighing)\\s*(?:approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:-|–|—|to)\\s*(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
              'i'
            ),
          },
          // (f) 通用 fallback：主石段落第一個 weighing/weighs X carats 或 X carats / X克拉（略過明顯屬配石的 "diamonds of X and Y carats"）
          new RegExp(
            `weigh(?:ing|s)\\s*(?:(?:very\\s+)?approximately\\s+|approx\\.?\\s*)?(?<!\\d|\\.)${CARAT_NUM}\\s*(?:carats?|cts?\\.?)`,
            'i'
          ),
          new RegExp(`(?<!\\d|\\.)${CARAT_NUM}\\s*[-\\s]?(?:carats?|cts?\\.?|克拉)`, 'i'),
        ];

    // 若非 colored_diamond，在 (f) fallback 前先清除「, ... diamonds of X and Y carats」的佳士得三石戒配鑽片段，避免像 "Octagonal-shaped emerald, square emerald-cut diamonds of 3.26 and 3.17 carats. SSEF ... 8.50 carats" 錯抓到 3.26ct
    const fallbackText =
      gemCategory && gemCategory !== 'colored_diamond'
        ? primaryText.replace(
            /,\s*(?:[^,.;\n]|\.(?=\d)){0,45}\bdiamonds?\b\s+(?:of|weighing)\s+(?:[^,.;\n]|\.(?=\d)){0,45}(?:carats?|cts?\.?)/gi,
            ' '
          )
        : primaryText;

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const entry = candidates[idx];
      const isRange = !(entry instanceof RegExp);
      const re = isRange ? entry.re : entry;
      const searchStr = !isUnweightedMultiGroup && idx >= candidates.length - 2 ? fallbackText : primaryText;
      const m = searchStr.match(re);
      if (m) {
        const val = isRange
          ? (parseCaratNumber(m[1]) + parseCaratNumber(m[2])) / 2
          : parseCaratNumber(m[1]);
        if (Number.isFinite(val) && val > 0 && val < 50000) {
          totalCarat = Number(val.toFixed(2));
          break;
        }
      }
    }
  }

  // 4. 決定最終 setting_structure（single / pair / multi）
  let settingStructure = 'single';

  const isMultiJewelryType =
    jewelryType === 'Suite / Parure' ||
    jewelryType === 'Tiara / Diadem' ||
    ((jewelryType === 'Necklace' || jewelryType === 'Bracelet') && !isSingleStoneNecklaceOrBracelet);

  const hasPluralTargetGems = hasPluralTargetGemsEarly;

  if (forceSingleForColoredDiamond || isUnmountedSingleLooseStone) {
    settingStructure = 'single';
  } else if (
    explicitMultiWeights ||
    hasMultiCertSummary ||
    hasGroupOrComprisingMulti ||
    jewelryType === 'Suite / Parure' ||
    jewelryType === 'Tiara / Diadem'
  ) {
    settingStructure = 'multi';
  } else if (isMultiJewelryType && !explicitPairWeights) {
    settingStructure = 'multi';
  } else if (explicitPairWeights) {
    settingStructure = 'pair';
  } else if (hasPairHint) {
    // 僅在明確指涉 3 顆以上「目標寶石」或「多色／多切工群鑲複數目標寶石總重」（如 "Each set with ten oval, cushion- and pear-shaped rubies weighing 11.74 carats in total" 或 "Variously cut multi-coloured spinels, 44.62 carats total"）時，
    // 才將耳環視為 multi（不可被 "four pear-shaped diamonds" 配鑽或單純 "two rubies weighing 6.20 carats in total" 成對主石誤導！）
    const multiInEarring =
      multiTargetGemRe.test(primaryText) ||
      new RegExp(
        `\\b(?:multi[-\\s]?colou?red|variously[-\\s]?cut|cluster\\s+of|each\\s+set\\s+with\\s+(?:three|four|five|six|seven|eight|nine|ten|[3-9]|[1-9]\\d+)|(?:oval|cushion|pear|round|circular|marquise|baguette|square)[-\\s]?(?:shaped|cut)?\\s*,\\s*(?:[a-z-]+\\s+){0,3}and\\s+[a-z-]+\\s+)(?:[^.;\\n]{0,45}?)${pluralGemWord}\\b`,
        'i'
      ).test(primaryText) ||
      /共(?:鑲)?\s*(?:[三四五六七八九十]|[3-9]|[1-9]\d+)\s*顆/u.test(primaryText);
    settingStructure = multiInEarring ? 'multi' : 'pair';
  } else if (hasMultiCountWords && !isSingleStoneNecklaceOrBracelet && !isSingularMainRingPendantBrooch) {
    settingStructure = 'multi';
  } else if (
    hasPluralTargetGems &&
    /\b(?:total\s+weight|totalling|totaling|weighing\s+a\s+total|carats?\s+total)\b/i.test(primaryText) &&
    !isSingleStoneNecklaceOrBracelet &&
    !isSingularMainRingPendantBrooch
  ) {
    settingStructure = 'multi';
  }

  // 5. 依結構補齊 single_stone_carat / stone_weights_ct / exclude_from_single_stats
  if (settingStructure === 'single') {
    singleStoneCarat = totalCarat;
    if (totalCarat !== null && stoneWeights.length === 0) {
      stoneWeights = [totalCarat];
    }
  } else if (settingStructure === 'pair') {
    if (singleStoneCarat === null && totalCarat !== null) {
      singleStoneCarat = Number((totalCarat / 2).toFixed(2));
    }
  } else {
    // multi：多顆套鍊／手鍊／套組不混入單主石每克拉均價
    singleStoneCarat = null;
  }

  return {
    setting_structure: settingStructure,
    exclude_from_single_stats: settingStructure === 'multi',
    carat_weight: totalCarat,
    single_stone_carat: singleStoneCarat,
    stone_weights_ct: stoneWeights,
  };
}

/**
 * 萃取顏色、商業色名（trade_color）及彩鑽色級／淨度／Type
 */
export function extractColorAndDiamondGrades(text, gemCategory) {
  let color = null;
  let tradeColor = null;
  let diamondColorGrade = null;
  let diamondClarity = null;
  let diamondType = null;

  if (!text) {
    return {
      color,
      trade_color: tradeColor,
      diamond_color_grade: diamondColorGrade,
      diamond_clarity: diamondClarity,
      diamond_type: diamondType,
    };
  }

  // 1. 商業色名（trade_color）
  const tradeMatchers = [
    { name: "Pigeon's Blood", re: /\bpigeon'?s?\s+blood\b|鴿血紅|鸽血红/iu, cats: ['ruby'] },
    { name: 'Royal Blue', re: /\broyal\s+blue\b|皇家藍|皇家蓝/iu, cats: ['sapphire'] },
    { name: 'Cornflower Blue', re: /\bcornflower(?:\s+blue)?\b|矢車菊藍|矢車菊|矢车菊/iu, cats: ['sapphire'] },
    { name: 'Padparadscha', re: /\bpadparadscha\b|帕帕拉恰|帕德瑪|蓮花剛玉/iu, cats: ['sapphire'] },
    { name: 'Muzo Green', re: /\bmuzo\s+green\b|穆佐[綠绿]/iu, cats: ['emerald'] },
    {
      name: 'Neon Blue-Green',
      re: /\b(?:neon\s+blue[-\s]?green|neon\s+blue|electric\s+blue|windex\s+blue|swimming\s+pool\s+blue|neon\s+greenish[-\s]?blue)\b|霓虹藍[綠绿]|霓虹藍|電光藍/iu,
      cats: ['paraiba'],
    },
    { name: 'Jedi', re: /\bjedi\b|絕地武士|绝地武士|絕地尖晶/iu, cats: ['spinel'] },
    { name: 'Cobalt Blue', re: /\bcobalt(?:\s+blue)?\b|鈷藍|钴蓝/iu, cats: ['spinel'] },
    { name: 'Hot Pink', re: /\b(?:hot\s+pink|vibrant\s+pink)\b|熱粉紅|热粉红/iu, cats: ['spinel'] },
  ];

  for (const tm of tradeMatchers) {
    if (!gemCategory || tm.cats.includes(gemCategory)) {
      if (tm.re.test(text)) {
        tradeColor = tm.name;
        break;
      }
    }
  }

  // 2. 彩鑽專屬：色級 + 淨度 + Type（先剝離配石白鑽子句，避免誤抓配石白鑽的 VVS1 / Type IIa）
  if (gemCategory === 'colored_diamond') {
    const primaryDiamondText = stripAccentDiamondClauses(text);
    const gradeSourceText = primaryDiamondText.trim() ? primaryDiamondText : text;

    // 優先取主石敘述中最精確（含副色修飾、字串較長）之英文 Fancy Color 色級；若無再退回原文
    const findEnGrades = (src) =>
      [...src.matchAll(new RegExp(FANCY_COLOR_GRADE_EN_REGEX.source, 'gi'))].map((m) =>
        m[1]
          .toLowerCase()
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/\b\w/g, (ch) => ch.toUpperCase())
      );

    let enGradeMatches = findEnGrades(gradeSourceText);
    if (enGradeMatches.length === 0) {
      enGradeMatches = findEnGrades(text);
    }

    if (enGradeMatches.length > 0) {
      enGradeMatches.sort((a, b) => b.length - a.length);
      diamondColorGrade = enGradeMatches[0];
      color = diamondColorGrade;
    } else {
      const mZhGrade = gradeSourceText.match(FANCY_COLOR_ZH_REGEX) || text.match(FANCY_COLOR_ZH_REGEX);
      if (mZhGrade) {
        const intensityMap = {
          豔彩: 'Fancy Vivid',
          艷彩: 'Fancy Vivid',
          艳彩: 'Fancy Vivid',
          濃彩: 'Fancy Intense',
          浓彩: 'Fancy Intense',
          深彩: 'Fancy Deep',
          暗彩: 'Fancy Dark',
          淡彩: 'Fancy Light',
          天然彩: 'Fancy',
          彩: 'Fancy',
        };
        const modMap = {
          帶紫: 'Purplish-',
          偏紫: 'Purplish-',
          帶橘: 'Orangy-',
          偏橘: 'Orangy-',
          帶橙: 'Orangy-',
          帶綠: 'Greenish-',
          偏綠: 'Greenish-',
          帶藍: 'Bluish-',
          帶棕: 'Brownish-',
          帶灰: 'Grayish-',
          帶粉: 'Pinkish-',
          帶黃: 'Yellowish-',
        };
        const hueMap = {
          粉紅: 'Pink',
          粉: 'Pink',
          黃: 'Yellow',
          黄: 'Yellow',
          藍: 'Blue',
          蓝: 'Blue',
          綠: 'Green',
          绿: 'Green',
          橘: 'Orange',
          橙: 'Orange',
          紅: 'Red',
          红: 'Red',
          紫羅蘭: 'Violet',
          紫: 'Purple',
          棕: 'Brown',
          褐: 'Brown',
          灰: 'Gray',
        };
        const inten = intensityMap[mZhGrade[1]] || 'Fancy';
        const mod = mZhGrade[2] ? modMap[mZhGrade[2]] || '' : '';
        const hue = hueMap[mZhGrade[3]] || '';
        if (hue) {
          diamondColorGrade = `${inten} ${mod}${hue}`.trim();
          color = diamondColorGrade;
        }
      }
    }

    // 彩鑽淨度：僅由已剝離配鑽的主石文本（優先取含 Fancy 之證書敘述句）判讀，絕不誤抓配石白鑽的 VVS1/IF
    const fancyCertClauseMatch = gradeSourceText.match(
      /(?:stating|鑑定為)[^.;。\n]*?(?:fancy|豔彩|艷彩|濃彩|深彩|暗彩|淡彩|彩(?:黃|粉|藍|綠|橘|橙|紅|紫))[^.;。\n]*/i
    );
    const claritySearchSources = [fancyCertClauseMatch?.[0], gradeSourceText].filter(Boolean);

    for (const src of claritySearchSources) {
      if (
        /\bInternally\s+Flawless\b|內部無瑕|内部无瑕/i.test(src) ||
        /\bIF\b(?=\s*(?:clarity|淨度|净度|,|\.|;|\)))/.test(src) ||
        /(?:clarity|淨度|净度)\s*[:：]?\s*IF\b/.test(src)
      ) {
        diamondClarity = 'IF';
        break;
      }
      if (
        /\bFlawless\b|(?<!內部|内部)無瑕/i.test(src) ||
        /\bFL\b(?=\s*(?:clarity|淨度|净度|,|\.|;|\)))/.test(src)
      ) {
        diamondClarity = 'FL';
        break;
      }
      const mClarity = src.match(/\b(VVS1|VVS2|VS1|VS2|SI1|SI2|I1|I2|I3)\b/);
      if (mClarity) {
        diamondClarity = mClarity[1].toUpperCase();
        break;
      }
    }

    // 鑽石化學型態 Type IIa / Type IIb / Type Ia / Type Ib：同樣僅由主石文本判讀，不誤抓配石白鑽的 Type IIa
    for (const src of claritySearchSources) {
      const mType = src.match(/\bType\s*(IIa|IIb|2a|2b|IaA|IaB|Ia|Ib)\b|(IIa|IIb|Ia|Ib)\s*型/i);
      if (mType) {
        const rawType = (mType[1] || mType[2]).replace(/^2a$/i, 'IIa').replace(/^2b$/i, 'IIb');
        const normalizedType = rawType
          .replace(/^iia$/i, 'IIa')
          .replace(/^iib$/i, 'IIb')
          .replace(/^iaa$/i, 'IaA')
          .replace(/^iab$/i, 'IaB')
          .replace(/^ia$/i, 'Ia')
          .replace(/^ib$/i, 'Ib');
        diamondType = `Type ${normalizedType}`;
        break;
      }
    }
  }

  // 3. 一般彩寶基礎色描述（若尚未設定 color）：先剝離盒／袋／包裝顏色（如 "blue Graff case" / "red Carl Ernst case"），並依寶石合理色系限定
  if (!color) {
    if (tradeColor) {
      color = tradeColor;
    } else if (gemCategory === 'alexandrite') {
      if (/color[-\s]?change|變色|变色/i.test(text)) {
        color = 'Color-Change Green to Purplish-Red';
      } else {
        color = 'Color-Change';
      }
    } else {
      const colorSafeText = text
        .replace(
          /\b(?:blue|red|green|black|brown|white|cream|beige|pink|purple|yellow|burgundy|navy|maroon|grey|gray|velvet|leather|suede|fitted)(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ&.'-]{1,20}){0,4}\s+(?:cases?|pouch(?:es)?|box(?:es)?|folders?|envelopes?)\b/gi,
          ' '
        )
        .replace(/\b(?:fitted|original|signed)\s+(?:case|pouch|box)\b[^.;\n]*/gi, ' ');

      const generalColorMatchers = [
        { val: 'Vivid Red', re: /\bvivid\s+red\b|艷紅|鮮紅/iu, cats: ['ruby', 'spinel'] },
        { val: 'Vivid Blue', re: /\bvivid\s+blue\b|艷藍|鮮藍/iu, cats: ['sapphire', 'paraiba', 'spinel'] },
        { val: 'Vivid Green', re: /\bvivid\s+green\b|艷綠|鮮綠/iu, cats: ['emerald', 'paraiba'] },
        { val: 'Neon Blue-Green', re: /\b(?:blue[-\s]?green|greenish[-\s]?blue)\b|藍[綠绿]/iu, cats: ['paraiba', 'sapphire', 'emerald'] },
        { val: 'Pinkish-Orange', re: /\b(?:pinkish[-\s]?orange|orangy[-\s]?pink)\b|粉橘|橘粉/iu, cats: ['sapphire', 'spinel'] },
        { val: 'Pink', re: /\b(?:vivid\s+pink|hot\s+pink|pink)\s+(?:sapphire|spinel|diamond)\b|粉紅(?:藍寶|尖晶)/iu, cats: ['sapphire', 'spinel'] },
        { val: 'Yellow', re: /\byellow\s+sapphire\b|黃色藍寶石|黃藍寶/iu, cats: ['sapphire'] },
        { val: 'Purple', re: /\b(?:purple|violet)\s+(?:sapphire|spinel)\b|紫色藍寶石|紫尖晶/iu, cats: ['sapphire', 'spinel'] },
        { val: 'Red', re: /\bred\b|紅色/iu, cats: ['ruby', 'spinel'] },
        { val: 'Blue', re: /\bblue\b|藍色/iu, cats: ['sapphire', 'paraiba', 'spinel'] },
        { val: 'Green', re: /\bgreen\b|綠色/iu, cats: ['emerald', 'paraiba', 'sapphire'] },
      ];
      for (const cm of generalColorMatchers) {
        if (gemCategory && cm.cats && !cm.cats.includes(gemCategory)) continue;
        if (cm.re.test(colorSafeText)) {
          color = cm.val;
          break;
        }
      }
      if (!color) {
        const defaultColorByCat = {
          ruby: 'Red',
          sapphire: 'Blue',
          emerald: 'Green',
          paraiba: 'Blue-Green',
        };
        color = defaultColorByCat[gemCategory] || null;
      }
    }
  }

  return {
    color,
    trade_color: tradeColor,
    diamond_color_grade: diamondColorGrade,
    diamond_clarity: diamondClarity,
    diamond_type: diamondType,
  };
}

const ORIGIN_MATCHERS = [
  { origin: 'Burma (Mogok)', detail: 'Mogok', re: /\bmogok\b|抹谷|莫谷/iu },
  { origin: 'Burma', detail: 'Mong Hsu', re: /\bmong\s+hsu\b|孟素/iu },
  { origin: 'Burma', detail: 'Namya', re: /\bnamya\b|南亞/iu },
  { origin: 'Burma', detail: null, re: /\b(?:burma|burmese|myanmar)\b|緬甸|缅甸/iu },
  { origin: 'Kashmir', detail: null, re: /\bkashmir(?:i)?\b|喀什米爾|克什米爾|克什米尔/iu },
  { origin: 'Mozambique', detail: 'Montepuez', re: /\bmontepuez\b|蒙特普埃茲/iu },
  { origin: 'Mozambique', detail: null, re: /\bmozambi(?:que|can)\b|莫三比克|莫桑比克/iu },
  { origin: 'Colombia', detail: 'Muzo', re: /\bmuzo\b|穆佐/iu },
  { origin: 'Colombia', detail: 'Chivor', re: /\bchivor\b|契沃爾|契沃尔/iu },
  { origin: 'Colombia', detail: 'Coscuez', re: /\bcoscuez\b|科斯奎茲/iu },
  { origin: 'Colombia', detail: null, re: /\bcolombia(?:n)?\b|哥倫比亞|哥伦比亚/iu },
  { origin: 'Sri Lanka', detail: null, re: /\b(?:sri\s+lanka(?:n)?|ceylon(?:ese)?|ratnapura)\b|斯里蘭卡|斯里兰卡|錫蘭|锡兰/iu },
  { origin: 'Madagascar', detail: null, re: /\b(?:madagascar|malagasy|ilakaka)\b|馬達加斯加|马达加斯加/iu },
  { origin: 'Zambia', detail: null, re: /\b(?:zambia(?:n)?|kagem)\b|尚比亞|贊比亞|赞比亚/iu },
  { origin: 'Zimbabwe', detail: 'Sandawana', re: /\bsandawana\b|桑達瓦納/iu },
  { origin: 'Zimbabwe', detail: null, re: /\bzimbabwe(?:an)?\b|辛巴威|津巴布韋|津巴布韦/iu },
  {
    origin: 'Brazil',
    detail: 'Paraíba State',
    re: /\b(?:para[ií]ba\s+state|batalha|s[aã]o\s+jos[eé]\s+da\s+batalha)\b|巴塔利亞/iu,
  },
  { origin: 'Brazil', detail: null, re: /\b(?:brazil(?:ian)?|minas\s+gerais|rio\s+grande\s+do\s+norte)\b|巴西/iu },
  { origin: 'Tanzania', detail: 'Mahenge', re: /\bmahenge\b|馬亨蓋|马亨盖/iu },
  { origin: 'Tanzania', detail: null, re: /\b(?:tanzania(?:n)?|tunduru|winza|umba)\b|坦尚尼亞|坦桑尼亞|坦桑尼亚/iu },
  { origin: 'Russia', detail: 'Ural', re: /\burals?\b|烏拉爾|乌拉尔/iu },
  { origin: 'Russia', detail: null, re: /\brussia(?:n)?\b|俄羅斯|俄罗斯/iu },
  { origin: 'Tajikistan', detail: 'Pamir', re: /\b(?:pamir|badakhshan)\b|帕米爾|帕米尔/iu },
  { origin: 'Tajikistan', detail: null, re: /\btajik(?:istan)?\b|塔吉克(?:斯坦)?/iu },
  { origin: 'Vietnam', detail: 'Luc Yen', re: /\bluc\s+yen\b|陸安|陆安/iu },
  { origin: 'Vietnam', detail: null, re: /\bvietnam(?:ese)?\b|越南/iu },
  { origin: 'Afghanistan', detail: 'Panjshir', re: /\bpanjshir\b|潘傑希爾/iu },
  { origin: 'Afghanistan', detail: null, re: /\bafghan(?:istan)?\b|阿富汗/iu },
  { origin: 'Ethiopia', detail: null, re: /\bethiopia(?:n)?\b|衣索比亞|埃塞俄比亞/iu },
  { origin: 'Thailand', detail: null, re: /\b(?:thailand|thai|siam(?:ese)?)\b|泰國|暹羅/iu },
  { origin: 'Cambodia', detail: null, re: /\b(?:cambodia(?:n)?|pailin)\b|柬埔寨|拜林/iu },
  { origin: 'Nigeria', detail: null, re: /\bnigeria(?:n)?\b|奈及利亞|尼日利亞/iu },
  { origin: 'Australia', detail: 'Argyle', re: /\bargyle\b|阿蓋爾|阿盖尔/iu },
  { origin: 'Australia', detail: null, re: /\baustralia(?:n)?\b|澳洲|澳大利亞/iu },
  { origin: 'India', detail: 'Golconda', re: /\bgolconda\b|戈爾康達/iu },
  { origin: 'India', detail: null, re: /\bindia\s+origin\b|\borigin\s*[:：]?\s*india\b|印度產地/iu },
];

/**
 * 剝離圖錄比較修辭句（如 "comparable to historic Burmese Mogok rubies" / "媲美緬甸抹谷"），防止比較產地覆蓋真實產地
 */
function stripOriginComparisons(text) {
  if (!text) return '';
  return text
    .replace(
      /\b(?:comparable\s+to|reminiscent\s+of|similar\s+to|rival(?:s|ling|ing)?|resembling|unlike|as\s+opposed\s+to)\b[^.;\n]*/gi,
      ' '
    )
    .replace(/(?:媲美|堪比|類似|相較於|有別於)[^，,。；;\n]*/gu, ' ');
}

function scanOriginInSlice(slice) {
  if (!slice) return { origin: null, origin_detail: null };
  let matchedOrigin = null;
  let matchedDetail = null;

  for (const item of ORIGIN_MATCHERS) {
    if (item.re.test(slice)) {
      if (!matchedOrigin) {
        matchedOrigin = item.origin;
        matchedDetail = item.detail;
      } else if (matchedOrigin === item.origin && !matchedDetail && item.detail) {
        matchedDetail = item.detail;
      }
      if (matchedOrigin && matchedDetail) break;
    }
  }
  return { origin: matchedOrigin, origin_detail: matchedDetail };
}

/**
 * 從文字中擷取證書明示之產地子句（最高優先級）
 */
function extractCertOriginClauses(text) {
  if (!text) return '';
  const clauses = [];
  const patterns = [
    /\bstating(?:\s+that)?[^.;\n]{0,160}?\borigin\b[^.;\n]{0,60}/gi,
    /\bof\s+[A-Za-z\s()-]{2,40}\borigin\b/gi,
    /\borigin\s*(?:of|:|：)?\s*[A-Za-z\s()-]{2,40}/gi,
    /[A-Za-z][A-Za-z\s()-]{1,35}\borigin\b/gi,
    /(?:鑑定為|產地(?:為|[:：]))[^。；;\n]{1,40}/gu,
    /[^，,。；;\n]{1,15}產地/gu,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      clauses.push(m[0]);
    }
  }
  return clauses.join(' ; ');
}

/**
 * 依優先序萃取產地（origin 與 origin_detail）：
 * 1. 證書明示產地（description 內 stating ... origin / 鑑定為...產地）
 * 2. title / subtitle
 * 3. description（剝離比較句）
 * 4. catalogue_note / provenance（剝離比較句）
 * 支援傳入字串（向下相容）或分層物件 `{ title, subtitle, description, catalogue_note, provenance }`。
 */
export function extractOrigin(input) {
  if (!input) return { origin: null, origin_detail: null };

  const sections =
    typeof input === 'string'
      ? [
          extractCertOriginClauses(input),
          stripOriginComparisons(input),
        ]
      : [
          extractCertOriginClauses(`${input.description || ''}\n${input.title || ''}`),
          `${input.title || ''} ${input.subtitle || ''}`.trim(),
          stripOriginComparisons(input.description || ''),
          stripOriginComparisons(`${input.catalogue_note || ''}\n${input.provenance || ''}`),
        ];

  let result = { origin: null, origin_detail: null };
  for (const sec of sections) {
    if (!sec) continue;
    const hit = scanOriginInSlice(sec);
    if (hit.origin) {
      result = hit;
      break;
    }
  }

  // 若已決定主產地但尚缺細部礦區，僅從同一主產地（且非比較句）補齊 detail（例如 Colombia -> Muzo）
  if (result.origin && !result.origin_detail) {
    const safeCombined =
      typeof input === 'string'
        ? stripOriginComparisons(input)
        : [input.title || '', input.subtitle || '', stripOriginComparisons(input.description || '')].join('\n');
    for (const item of ORIGIN_MATCHERS) {
      if (item.origin === result.origin && item.detail && item.re.test(safeCombined)) {
        result.origin_detail = item.detail;
        break;
      }
      // 特別處理 Burma -> Burma (Mogok)：若非比較句明確含 Mogok 則升格
      if (result.origin === 'Burma' && item.origin === 'Burma (Mogok)' && item.re.test(safeCombined)) {
        result.origin = 'Burma (Mogok)';
        result.origin_detail = 'Mogok';
        break;
      }
    }
  }

  return result;
}

/**
 * 萃取優化處理狀態（無燒 / 加熱 / 無油 / 極微油 / 微油 / 中油 / 重油 / 天然色 / 優化改色）
 */
export function extractTreatment(text, gemCategory) {
  if (!text) return { treatment: null, treatment_zh: null };

  let treatment = null;

  if (gemCategory === 'emerald') {
    // 祖母綠油量詞必須明確搭配 oil / clarity enhancement / clarity modification / artificial resin / fissure / CE: / F1-F3，
    // 或位於證書產地簡寫後之逗號結尾（如 "Colombia, minor" / "Colombia, insignificant to minor" / "Zimbabwe (Sandawana), moderate"）
    // 嚴格禁止單純匹配標題形容詞（如 "A SIGNIFICANT COLOMBIAN EMERALD"）
    const oilNoun =
      '(?:(?:amounts?|degrees?|indications?|evidence)\\s+of\\s+)?(?:clarity\\s+(?:enhancement|modifications?)|oil(?:ing)?|(?:artificial\\s+)?resin|fissure\\s+filling|traditional(?:\\s+clarity\\s+(?:enhancement|modifications?)|\\s+oil)?|modern(?:\\s+clarity\\s+(?:enhancement|modifications?)|\\s+oil)?|enhancement|modifications?\\s+in\\s+fissures|treatment)';
    const oilPrefix = '(?:clarity\\s+(?:enhancement|modifications?)|ce|oil(?:ing)?|fissure\\s+filling|enhancement)';
    const originTail =
      '(?:colombia(?:\\s*\\([^)]+\\))?|zambia(?:\\s*\\([^)]+\\))?|brazil(?:\\s*\\([^)]+\\))?|zimbabwe(?:\\s*\\([^)]+\\))?|ethiopia|afghanistan|russia|panjshir|muzo|chivor|sandawana)\\s*,\\s*';

    if (
      /\b(?:no\s+(?:gemm?ological\s+)?(?:indications?|evidence)\s+of\s+(?:clarity\s+(?:enhancement|modifications?)|oil|(?:artificial\\s+)?resin|fissure\s+filling|enhancement|modifications?)|no\s+clarity\s+(?:enhancement|modifications?)|no\s+oil|without\s+oil|unenhanced|untreated|ce\s*[:：]?\s*none|clarity\s+(?:enhancement|modifications?)\s*[:：(]?\s*none)\b/i.test(
        text
      ) ||
      /(?:無油|无油|無浸油|無注油|未經注油|未经注油|未經淨度優化|未经净度优化|未經浸油|無淨度處理|無優化|未經任何優化)/u.test(text)
    ) {
      treatment = 'No Oil';
    } else if (
      // 區間式處理：none to minor / insignificant to minor / insignificant and minor -> 歸類為保守較高油度 Minor Oil；minor to moderate -> Moderate Oil
      new RegExp(
        `\\b(?:(?:minor\\s+(?:to|and)\\s+moderate)\\s+${oilNoun}|${originTail}minor\\s+(?:to|and)\\s+moderate(?=$|[,.;\\n]))`,
        'i'
      ).test(text)
    ) {
      treatment = 'Moderate Oil';
    } else if (
      new RegExp(
        `\\b(?:(?:(?:none|no|insignificant)\\s+(?:to|and)\\s+minor)\\s+${oilNoun}|${originTail}(?:none|no|insignificant)\\s+(?:to|and)\\s+minor(?=$|[,.;\\n]))`,
        'i'
      ).test(text)
    ) {
      treatment = 'Minor Oil';
    } else if (
      new RegExp(
        `\\b(?:insignificant\\s+${oilNoun}|${oilPrefix}\\s*(?:[:：(]|\\bof\\b)\\s*insignificant|${originTail}insignificant(?=$|[,.;\\n]))`,
        'i'
      ).test(text) ||
      /(?:極微油|极微油|極輕微浸油|極微量浸油|極微淨度優化)/u.test(text)
    ) {
      treatment = 'Insignificant Oil';
    } else if (
      new RegExp(
        `\\b(?:(?:significant|heavy|major)\\s+${oilNoun}|${oilPrefix}\\s*(?:[:：(]|\\bof\\b)\\s*(?:significant|heavy|major)|${originTail}(?:significant|heavy|major)(?=$|[,.;\\n])|F3)\\b`,
        'i'
      ).test(text) ||
      /(?:重油|重度浸油|顯著浸油|明顯浸油)/u.test(text)
    ) {
      treatment = 'Significant Oil';
    } else if (
      new RegExp(
        `\\b(?:moderate\\s+${oilNoun}|${oilPrefix}\\s*(?:[:：(]|\\bof\\b)\\s*moderate|${originTail}moderate(?=$|[,.;\\n])|F2)\\b`,
        'i'
      ).test(text) ||
      /(?:中油|中度浸油|中等浸油|中度淨度優化)/u.test(text)
    ) {
      treatment = 'Moderate Oil';
    } else if (
      new RegExp(
        `\\b(?:(?:minor|slight)\\s+${oilNoun}|${oilPrefix}\\s*(?:[:：(]|\\bof\\b)\\s*(?:minor|slight)|${originTail}(?:minor|slight)(?=$|[,.;\\n])|F1)\\b`,
        'i'
      ).test(text) ||
      /(?:(?<![極极])微油|輕微浸油|微量浸油|微浸油|輕微淨度優化)/u.test(text)
    ) {
      treatment = 'Minor Oil';
    }
  } else if (gemCategory === 'colored_diamond') {
    const cdTreatText = stripUntestedColoredDiamondNotes(text);
    if (
      /\b(?:hpht|irradiated|artificially\s+irradiated|treated\s+colou?r|colou?r\s+origin\s*[:：]?\s*treated)\b|人工改色|輻照改色|優化色/iu.test(
        cdTreatText
      )
    ) {
      treatment = 'Treated Color';
    } else if (
      /\b(?:natural\s+colou?r|colou?r\s+origin\s*[:：]?\s*natural|natural\s*,?\s*fancy|even\s*\(\s*natural\s*\))/iu.test(
        cdTreatText
      ) ||
      /(?:天然色|天然顏色|天然色彩|天然彩鑽)/u.test(cdTreatText)
    ) {
      treatment = 'Natural Color';
    }
  } else {
    // 紅寶石／藍寶石／尖晶石／亞歷山大變石／帕拉依巴碧璽：涵蓋 GIA / SSEF / Gübelin / AGL / GRS 全部常見措辭（含 AGL "enhancement: heat" / "no gemological evidence of enhancements/treatments" / "low temperature heating" / "enhanced by heating" / "Beryllium diffused"）
    if (
      /\b(?:no\s+(?:gemm?ological\s+)?(?:indications?|evidence)\s+of\s+(?:heating|heat(?:\s+treatment|\s+enhancement)?|thermal\s+(?:treatment|enhancement)|enhancements?(?:\s*\/\s*treatments?)?|treatments?)|no\s+(?:heat|thermal)\s+(?:treatment|enhancement)|(?:heat|enhancement|thermal\s+treatment)\s*[:：]\s*none|unheated|non[-\s]?heated|no\s+heat|unenhanced|untreated|\bNTE\b|H\s*[:：]?\s*None)\b/i.test(
        text
      ) ||
      /(?:無燒|无烧|未經加熱|未经加热|無加熱|無熱處理|未經熱處理|未經任何處理|未經優化)/u.test(text)
    ) {
      treatment = 'No Heat';
    } else if (
      /\b(?:(?:gemm?ological\s+)?(?:indications?|evidence)\s+of\s+(?:heating|heat(?:\s+treatment|\s+enhancement)?|thermal\s+(?:treatment|enhancement))|enhancement\s*[:：]\s*heat(?:ed|ing)?\b|enhanced\s+by\s+heating\b|low[-\s]?temperature\s+heating\b|beryllium\s+diffused\b|heat[-\s]?treated|(?<!no\s)(?<!without\s)(?<!un)(?<!non-)heat\s+(?:treatment|enhancement)|(?<!no\s)(?<!without\s)(?<!un)(?<!non-)heated|(?<!no\s)(?<!without\s)thermal\s+(?:treatment|enhancement)|H\([a-c]\))\b/i.test(
        text
      ) ||
      /(?:(?<![無无未])經加熱|(?<![無无未])加熱處理|有燒|有烧|(?<![無无未])熱處理)/u.test(text)
    ) {
      treatment = 'Heated';
    }
  }

  return {
    treatment,
    treatment_zh: treatment ? TREATMENT_ZH_MAP[treatment] || null : null,
  };
}

/**
 * 知名高級珠寶大牌簽名白名單
 */
const BRAND_SPECS = [
  { name: 'Cartier', re: /\bCartier\b|卡地亞|卡地亚/iu },
  { name: 'Van Cleef & Arpels', re: /\bVan\s+Cleef\s*(?:&|and)\s*Arpels\b|\bVan\s+Cleef\b|\bVCA\b|梵克雅寶|梵克雅宝/iu },
  { name: 'Harry Winston', re: /\bHarry\s+Winston\b|海瑞[·‧\s]?溫斯頓|海瑞温斯顿/iu },
  { name: 'Bulgari', re: /\bB(?:u|v)lgari\b|寶格麗|宝格丽/iu },
  { name: 'Graff', re: /\bGraff\b|格拉夫/iu },
  { name: 'Tiffany & Co.', re: /\bTiffany\s*(?:&|and)\s*Co\.?\b|\bTiffany\b|蒂芙尼|蒂芬妮/iu },
  { name: 'Chopard', re: /\bChopard\b|蕭邦|肖邦/iu },
  { name: 'Boucheron', re: /\bBoucheron\b|寶詩龍|宝诗龙/iu },
  { name: 'Chaumet', re: /\bChaumet\b|尚美巴黎|尚美/iu },
  // JAR 必須全大寫或全名 Joel Arthur Rosenthal，不可比對小寫英文單字 jar
  { name: 'JAR', re: /\bJAR\b|\bJoel\s+Arthur\s+Rosenthal\b/u },
  { name: 'Moussaieff', re: /\bMoussaieff\b|慕莎依芙/iu },
  { name: 'David Webb', re: /\bDavid\s+Webb\b|大衛[·‧\s]?韋伯/iu },
  { name: 'Buccellati', re: /\b(?:Mario\s+|Gianmaria\s+)?Buccellati\b|布契拉提/iu },
  { name: 'Piaget', re: /\bPiaget\b|伯爵/iu },
  { name: 'Wallace Chan', re: /\bWallace\s+Chan\b|陳世英|陈世英/iu },
  { name: 'Cindy Chao', re: /\bCindy\s+Chao\b|趙心綺|赵心绮/iu },
  { name: 'Boghossian', re: /\bBoghossian\b/iu },
  { name: 'Verdura', re: /\bVerdura\b/iu },
  { name: 'Mauboussin', re: /\bMauboussin\b/iu },
  { name: 'Mellerio', re: /\bMellerio(?:\s+dits\s+Meller)?\b/iu },
  { name: 'Suzanne Belperron', re: /\b(?:Suzanne\s+)?Belperron\b/iu },
  { name: 'René Boivin', re: /\bRen[eé]\s+Boivin\b|\bBoivin\b/iu },
  { name: 'Raymond Yard', re: /\bRaymond\s+Yard\b/iu },
  { name: 'Oscar Heyman', re: /\bOscar\s+Heyman(?:\s*&\s*Brothers)?\b/iu },
  { name: 'Hemmerle', re: /\bHemmerle\b/iu },
  { name: 'Sabbadini', re: /\bSabbadini\b/iu },
  { name: 'De Beers', re: /\bDe\s+Beers\b|戴比爾斯/iu },
  { name: 'Chanel', re: /\bChanel\b|香奈兒/iu },
  { name: 'Dior', re: /\b(?:Christian\s+)?Dior\b|迪奧/iu },
  // Gübelin 僅在明確簽名／製作語境下視為品牌，絕不可把 Gübelin Gem Lab 證書誤當大牌簽名
  {
    name: 'Gübelin',
    re: /\b(?:signed\s+G[üu]belin|by\s+G[üu]belin|maker'?s\s+mark\s+for\s+G[üu]belin)\b|古柏林簽名|古柏林設計/iu,
  },
];

/**
 * 萃取大牌簽名（brand_signed 與 is_branded）
 */
export function extractBrandSignature({ title = '', subtitle = '', description = '', brand_signed = null } = {}) {
  if (brand_signed && typeof brand_signed === 'string' && brand_signed.trim()) {
    const explicit = brand_signed.trim();
    for (const spec of BRAND_SPECS) {
      if (spec.re.test(explicit)) {
        return { brand_signed: spec.name, is_branded: true };
      }
    }
    return { brand_signed: explicit, is_branded: true };
  }

  // 優先檢查副標與標題，再檢查內文；排除 "in the style of <Brand>" 或 "after <Brand>"
  const sections = [subtitle, title, description].filter(Boolean);
  for (const sec of sections) {
    for (const spec of BRAND_SPECS) {
      const m = spec.re.exec(sec);
      if (!m) continue;
      const before = sec.slice(Math.max(0, m.index - 28), m.index);
      if (/(?:in\s+the\s+style\s+of|style\s+of|after|manner\s+of|box\s+by|case\s+by|仿|風格)\s*$/i.test(before)) {
        continue;
      }
      return { brand_signed: spec.name, is_branded: true };
    }
  }

  return { brand_signed: null, is_branded: false };
}

/**
 * 整合解析單一拍品的完整寶石與證書結構化屬性
 * @param {{
 *   title?: string,
 *   subtitle?: string,
 *   description?: string,
 *   catalogue_note?: string,
 *   provenance?: string,
 *   certificates?: Array<object>,
 *   gem_category?: string|null,
 *   brand_signed?: string|null
 * }} input
 */
export function parseGemLot(input = {}) {
  const title = String(input.title || '').trim();
  const subtitle = String(input.subtitle || '').trim();
  const description = String(input.description || '').trim();
  const catalogueNote = String(input.catalogue_note || '').trim();
  const provenance = String(input.provenance || '').trim();

  const fullText = [title, subtitle, description, catalogueNote, provenance].filter(Boolean).join('\n');
  const descWithNote = [description, catalogueNote].filter(Boolean).join('\n');

  const { gem_category, reject_reason } = classifyGemCategory({
    title,
    subtitle,
    description,
    catalogue_note: catalogueNote,
    gem_category: input.gem_category || null,
  });

  const certificates = extractCertificates(fullText, input.certificates || []);
  const certificate_labs = [...new Set(certificates.map((c) => c.lab))];
  const has_appendix = certificates.some((c) => c.has_appendix);

  // 優先以 title + description 判讀品項、切工、結構與克拉重，防止長篇 catalogue_note 專文中的歷史比價／他件拍品（如蘇富比專文引用同場另一對耳環或紐約歷史拍品重量）污染主石！
  const jewelry_type = extractJewelryType(title, description) || (catalogueNote ? extractJewelryType('', catalogueNote) : null);
  const cut_shape = extractCutShape(title, description) || (catalogueNote ? extractCutShape('', stripOriginComparisons(catalogueNote)) : null);

  let structureAndCarat = extractStructureAndCarat({
    title,
    description,
    gemCategory: gem_category,
    jewelryType: jewelry_type,
  });
  if (structureAndCarat.carat_weight === null && catalogueNote) {
    const noteFallback = extractStructureAndCarat({
      title,
      description: stripOriginComparisons(catalogueNote),
      gemCategory: gem_category,
      jewelryType: jewelry_type,
    });
    if (noteFallback.carat_weight !== null) {
      structureAndCarat = {
        ...structureAndCarat,
        carat_weight: noteFallback.carat_weight,
        single_stone_carat:
          structureAndCarat.setting_structure === 'single'
            ? noteFallback.carat_weight
            : structureAndCarat.setting_structure === 'pair'
              ? Number((noteFallback.carat_weight / 2).toFixed(2))
              : null,
        stone_weights_ct:
          structureAndCarat.stone_weights_ct.length > 0
            ? structureAndCarat.stone_weights_ct
            : structureAndCarat.setting_structure === 'single'
              ? [noteFallback.carat_weight]
              : noteFallback.stone_weights_ct,
      };
    }
  }

  const colorInfo = extractColorAndDiamondGrades(fullText, gem_category);
  const originInfo = extractOrigin({
    title,
    subtitle,
    description,
    catalogue_note: catalogueNote,
    provenance,
  });
  // 處理狀態優先由描述與標題判讀，僅於未提及時才退回圖錄註解（避免圖錄比較句干擾）
  const primaryTreatmentText = [description, title, subtitle].filter(Boolean).join('\n');
  let treatmentInfo = extractTreatment(primaryTreatmentText, gem_category);
  if (!treatmentInfo.treatment && catalogueNote) {
    treatmentInfo = extractTreatment(stripOriginComparisons(catalogueNote), gem_category);
  }
  const brandInfo = extractBrandSignature({
    title,
    subtitle,
    description: fullText,
    brand_signed: input.brand_signed || null,
  });

  return {
    gem_category,
    gem_category_zh: gem_category ? GEM_CATEGORY_ZH[gem_category] : null,
    reject_reason,
    setting_structure: structureAndCarat.setting_structure,
    exclude_from_single_stats: structureAndCarat.exclude_from_single_stats,
    jewelry_type,
    carat_weight: structureAndCarat.carat_weight,
    single_stone_carat: structureAndCarat.single_stone_carat,
    stone_weights_ct: structureAndCarat.stone_weights_ct,
    cut_shape,
    color: colorInfo.color,
    trade_color: colorInfo.trade_color,
    diamond_color_grade: colorInfo.diamond_color_grade,
    diamond_clarity: colorInfo.diamond_clarity,
    diamond_type: colorInfo.diamond_type,
    origin: originInfo.origin,
    origin_detail: originInfo.origin_detail,
    treatment: treatmentInfo.treatment,
    treatment_zh: treatmentInfo.treatment_zh,
    certificates,
    certificate_labs,
    has_appendix,
    brand_signed: brandInfo.brand_signed,
    is_branded: brandInfo.is_branded,
  };
}
