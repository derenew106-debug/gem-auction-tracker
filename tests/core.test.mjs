/**
 * 彩色寶石國際拍賣紀錄 — 核心基礎程式庫單元測試（node:test）
 * 涵蓋：
 * 1. 五大拍賣行 × 多時期 × 多幣別 × 跨階梯買家佣金正推與解析精準反推（誤差 < 1）
 * 2. 7 大目標彩寶辨識、白鑽 D–Z 嚴格排除、非目標寶石排除、主石／配石區分
 * 3. 8 大國際鑑定證書萃取（含編號、年份、Appendix 附信、Gübelin 品牌 vs 證書防誤判）
 * 4. 珠寶結構（single / pair / multi）與雙主石耳環拆重
 * 5. 商業色名、彩鑽色級＋淨度＋Type、產地、處理、大牌簽名、保利香港繁體中文解析
 * 6. 匯率模組、normalizeLotRecord / validateRecord 與 merge-and-validate 整合管線
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  calcRealizedFromHammer,
  estimateHammerFromRealized,
  getCommissionSchedule,
  normalizeDateIso,
  normalizeHouseKey,
  resolvePrices,
} from '../lib/commission.mjs';
import {
  APPROVED_CERTIFICATE_LABS,
  extractCertificates,
  parseGemLot,
} from '../lib/gem-parser.mjs';
import {
  FALLBACK_RATES_TO_TWD,
  convertToTwd,
  getFallbackFxData,
  loadFxRates,
} from '../lib/fx.mjs';
import { normalizeLotRecord, validateRecord } from '../lib/schema.mjs';
import { mergeAndValidate } from '../scripts/merge-and-validate.mjs';

const FIXED_FX = {
  base: 'TWD',
  updated_at: '2026-05-01T00:00:00.000Z',
  source: 'test-fixed',
  rates_to_twd: { ...FALLBACK_RATES_TO_TWD },
};

// =============================================================================
// 1. 買家佣金正推與精準反推測試（5 家 × 多時期 × 多幣別 × 跨階梯）
// =============================================================================
test('佣金模組：五大拍賣行 × 全時期 × 五大幣別 × 跨多階梯可逆誤差 < 1', () => {
  const scenarios = [
    // Sotheby's 4 個時期
    { house: 'sothebys', date: '2023-05-15', expectedId: 'sothebys:2022-01-01..2024-05-19' },
    { house: 'sothebys', date: '2024-05-20', expectedId: 'sothebys:2024-05-20..2025-02-16' },
    { house: 'sothebys', date: '2025-02-17', expectedId: 'sothebys:2025-02-17..2026-02-12' },
    { house: 'sothebys', date: '2026-02-13', expectedId: 'sothebys:2026-02-13..present' },
    // Christie's 2 個時期
    { house: 'christies', date: '2024-11-12', expectedId: 'christies:2022-01-01..2026-08-31' },
    { house: 'christies', date: '2026-09-01', expectedId: 'christies:2026-09-01..present' },
    // Phillips 2 個時期
    { house: 'phillips', date: '2025-11-10', expectedId: 'phillips:2022-01-01..2026-04-11' },
    { house: 'phillips', date: '2026-04-12', expectedId: 'phillips:2026-04-12..present' },
    // Bonhams 2 個時期（含 4 階梯與 5 階梯）
    { house: 'bonhams', date: '2025-06-01', expectedId: 'bonhams:2022-01-01..2026-09-30' },
    { house: 'bonhams', date: '2026-10-01', expectedId: 'bonhams:2026-10-01..present' },
    // Poly Auction HK 固定 20%
    { house: 'polyhk', date: '2024-04-08', expectedId: 'polyhk:2022-01-01..present' },
  ];

  const currencyAmounts = {
    USD: [25_000, 150_000, 500_000, 1_000_000, 3_000_000, 10_000_000],
    HKD: [300_000, 5_000_000, 15_000_000, 20_000_000, 80_000_000],
    CHF: [40_000, 500_000, 2_000_000, 9_000_000],
    GBP: [30_000, 500_000, 1_000_000, 7_500_000],
    EUR: [45_000, 800_000, 2_500_000, 9_500_000],
  };

  for (const s of scenarios) {
    for (const [currency, hammers] of Object.entries(currencyAmounts)) {
      const schedule = getCommissionSchedule(s.house, s.date, currency);
      assert.equal(schedule.scheduleId, s.expectedId);

      for (const hammer of hammers) {
        const realized = calcRealizedFromHammer(s.house, s.date, currency, hammer);
        assert.ok(realized > hammer, `${s.house} ${s.date} ${currency} realized 應大於 hammer`);
        const backHammer = estimateHammerFromRealized(s.house, s.date, currency, realized);
        assert.ok(
          Math.abs(backHammer - hammer) < 1,
          `正反推誤差過大：${s.house} ${s.date} ${currency} hammer=${hammer} -> realized=${realized} -> back=${backHammer}`
        );
      }
    }
  }
});

test('佣金模組：手工驗算關鍵累進階梯數值與 reported/estimated 雙軌標記', () => {
  // 1. Christie's 2024 USD 3,000,000（門檻 1M / 6M，費率 26% / 21% / 15%）
  //    1,000,000 * 1.26 + 2,000,000 * 1.21 = 1,260,000 + 2,420,000 = 3,680,000
  assert.equal(calcRealizedFromHammer("Christie's", '2024-05-14', 'USD', 3_000_000), 3_680_000);
  assert.equal(estimateHammerFromRealized('christies', '2024-05-14', 'USD', 3_680_000), 3_000_000);

  // 2. Sotheby's 2024-06 簡化期 USD 10,000,000（門檻 6M，費率 20% / 10%）
  //    6,000,000 * 1.20 + 4,000,000 * 1.10 = 7,200,000 + 4,400,000 = 11,600,000
  assert.equal(calcRealizedFromHammer("Sotheby's", '2024-06-15', 'USD', 10_000_000), 11_600_000);
  assert.equal(estimateHammerFromRealized('sothebys', '2024-06-15', 'USD', 11_600_000), 10_000_000);

  // 3. Sotheby's 2026-02-13 新制 HKD 80,000,000（門檻 15M / 60M，費率 28% / 22% / 15%）
  //    15M*1.28 + 45M*1.22 + 20M*1.15 = 19.2M + 54.9M + 23M = 97,100,000
  assert.equal(calcRealizedFromHammer('sothebys', '2026-04-01', 'HKD', 80_000_000), 97_100_000);
  assert.equal(estimateHammerFromRealized('sothebys', '2026-04-01', 'HKD', 97_100_000), 80_000_000);

  // 4. Bonhams 2026-10-01 5階梯 USD 1,500,000（50k@30% + 200k@28% + 750k@25% + 500k@21%）
  //    50k*1.30 + 200k*1.28 + 750k*1.25 + 500k*1.21 = 65,000 + 256,000 + 937,500 + 605,000 = 1,863,500
  assert.equal(calcRealizedFromHammer('bonhams', '2026-10-15', 'USD', 1_500_000), 1_863_500);
  assert.equal(estimateHammerFromRealized('bonhams', '2026-10-15', 'USD', 1_863_500), 1_500_000);

  // 5. Poly Auction HK 全期固定 20%
  assert.equal(calcRealizedFromHammer('保利香港', '2025-10-05', 'HKD', 5_000_000), 6_000_000);
  assert.equal(estimateHammerFromRealized('polyhk', '2025-10-05', 'HKD', 6_000_000), 5_000_000);

  // 6. resolvePrices 優先採用官網實值落槌價（reported）vs 反推（estimated_from_realized）
  const reported = resolvePrices({
    house: 'bonhams',
    date: '2024-11-20',
    currency: 'HKD',
    hammerPrice: 1_000_000,
    realizedPrice: 1_274_000,
  });
  assert.equal(reported.hammer_price_source, 'reported');
  assert.equal(reported.hammer_price_orig, 1_000_000);
  assert.equal(reported.realized_price_orig, 1_274_000);

  const estimated = resolvePrices({
    house: 'christies',
    date: '2024-05-14',
    currency: 'USD',
    realizedPrice: 3_680_000,
  });
  assert.equal(estimated.hammer_price_source, 'estimated_from_realized');
  assert.equal(estimated.hammer_price_orig, 3_000_000);

  // 拍賣行別名正規化
  assert.equal(normalizeHouseKey("Christie's"), 'christies');
  assert.equal(normalizeHouseKey('保利香港'), 'polyhk');
});

// =============================================================================
// 2. 7 大目標寶石辨識、白鑽排除與主石／配石消歧
// =============================================================================
test('寶石解析器：7 大目標彩寶精準辨識（含商業色級、產地、處理與大牌簽名）', () => {
  // (1) Ruby + Diamond ring 必須歸類為 ruby 而非 colored_diamond
  const ruby = parseGemLot({
    title: 'AN IMPORTANT BURMESE RUBY AND DIAMOND RING, BY CARTIER',
    description:
      'Set with a cushion-shaped ruby weighing 5.08 carats, flanked by shield-shaped diamonds weighing 0.85 and 0.82 carats, signed Cartier. Accompanied by SSEF report no. 128801 dated 15 March 2024 stating Burma (Mogok) origin, Pigeon\'s Blood red, no indications of heating, with Appendix letter.',
  });
  assert.equal(ruby.gem_category, 'ruby');
  assert.equal(ruby.setting_structure, 'single');
  assert.equal(ruby.carat_weight, 5.08);
  assert.equal(ruby.single_stone_carat, 5.08);
  assert.equal(ruby.origin, 'Burma (Mogok)');
  assert.equal(ruby.trade_color, "Pigeon's Blood");
  assert.equal(ruby.treatment, 'No Heat');
  assert.equal(ruby.brand_signed, 'Cartier');
  assert.equal(ruby.is_branded, true);
  assert.equal(ruby.has_appendix, true);
  assert.deepEqual(ruby.certificate_labs, ['SSEF']);

  // (2) Phillips 16.40ct Kashmir Sapphire SSEF + Gübelin Appendix（Gübelin 不可被誤認成大牌簽名）
  const sapphire = parseGemLot({
    title: 'A MAGNIFICENT KASHMIR SAPPHIRE AND DIAMOND RING',
    description:
      'Set with an octagonal step-cut sapphire weighing 16.40 carats, flanked by tapered baguette diamonds. Accompanied by SSEF report no. 129456 dated 12 March 2024 stating Kashmir origin, Royal Blue, no indications of heating, with an Appendix letter; and Gübelin report no. 24030188 dated 18 March 2024 stating Kashmir origin, no indications of heating, with Appendix and Information Sheet.',
  });
  assert.equal(sapphire.gem_category, 'sapphire');
  assert.equal(sapphire.carat_weight, 16.4);
  assert.equal(sapphire.origin, 'Kashmir');
  assert.equal(sapphire.trade_color, 'Royal Blue');
  assert.equal(sapphire.treatment, 'No Heat');
  assert.equal(sapphire.cut_shape, 'Emerald Cut');
  assert.equal(sapphire.is_branded, false);
  assert.equal(sapphire.brand_signed, null);
  assert.deepEqual(sapphire.certificate_labs, ['SSEF', 'Gübelin']);
  assert.equal(sapphire.certificates.length, 2);
  assert.equal(sapphire.certificates[0].report_number, '129456');
  assert.equal(sapphire.certificates[0].has_appendix, true);
  assert.equal(sapphire.certificates[1].lab, 'Gübelin');
  assert.equal(sapphire.certificates[1].report_number, '24030188');
  assert.equal(sapphire.certificates[1].has_appendix, true);

  // (3) Alexandrite (Russia + CGL + Lotus Gemology)
  const alex = parseGemLot({
    title: 'A RARE RUSSIAN ALEXANDRITE AND DIAMOND RING, BY VAN CLEEF & ARPELS',
    description:
      'Set with a cushion-shaped alexandrite weighing 6.15 carats, signed Van Cleef & Arpels. Accompanied by CGL report no. 88990011 dated 2023 and Lotus Gemology Gold report no. 4455-6677 stating Russia origin, strong color change green to purplish-red, unheated.',
  });
  assert.equal(alex.gem_category, 'alexandrite');
  assert.equal(alex.origin, 'Russia');
  assert.equal(alex.treatment, 'No Heat');
  assert.equal(alex.brand_signed, 'Van Cleef & Arpels');
  assert.deepEqual(alex.certificate_labs, ['CGL', 'Lotus']);
  assert.equal(alex.has_appendix, true);

  // (4) Colored Diamond (Fancy Vivid Pink + VVS2 + Type IIa)
  const pinkDiamond = parseGemLot({
    title: 'A FANCY VIVID PINK DIAMOND AND DIAMOND RING, BY GRAFF',
    description:
      'Set with a cut-cornered rectangular mixed-cut Fancy Vivid Purplish-Pink diamond weighing 5.03 carats, signed Graff. Accompanied by GIA report no. 6224567890 dated 4 April 2024 stating that the diamond is Fancy Vivid Purplish-Pink, Natural Color, VVS2 clarity, Type IIa.',
  });
  assert.equal(pinkDiamond.gem_category, 'colored_diamond');
  assert.equal(pinkDiamond.diamond_color_grade, 'Fancy Vivid Purplish-Pink');
  assert.equal(pinkDiamond.diamond_clarity, 'VVS2');
  assert.equal(pinkDiamond.diamond_type, 'Type IIa');
  assert.equal(pinkDiamond.treatment, 'Natural Color');
  assert.equal(pinkDiamond.brand_signed, 'Graff');
  assert.equal(pinkDiamond.carat_weight, 5.03);

  // (5) Paraíba Tourmaline（Mozambique 不可被誤推為 Brazil）
  const paraiba = parseGemLot({
    title: 'A 7.45 CARAT MOZAMBIQUE PARAÍBA TOURMALINE AND DIAMOND RING',
    description:
      'Set with an oval copper-bearing Paraíba tourmaline weighing 7.45 carats, neon blue-green color. Accompanied by AGL Prestige report no. CS 1098765 dated May 2024 stating Mozambique origin, heated.',
  });
  assert.equal(paraiba.gem_category, 'paraiba');
  assert.equal(paraiba.origin, 'Mozambique');
  assert.equal(paraiba.trade_color, 'Neon Blue-Green');
  assert.equal(paraiba.treatment, 'Heated');
  assert.deepEqual(paraiba.certificate_labs, ['AGL']);
  assert.equal(paraiba.has_appendix, true);

  // (6) Emerald (Colombia, Minor Oil)
  const emerald = parseGemLot({
    title: 'A COLOMBIAN EMERALD AND DIAMOND RING, BY HARRY WINSTON',
    description:
      'Set with an emerald-cut emerald weighing 9.18 carats, signed Harry Winston. Accompanied by SSEF report no. 119002 dated 2023 stating Colombia origin, minor amount of oil in fissures.',
  });
  assert.equal(emerald.gem_category, 'emerald');
  assert.equal(emerald.origin, 'Colombia');
  assert.equal(emerald.treatment, 'Minor Oil');
  assert.equal(emerald.brand_signed, 'Harry Winston');

  // (7) Spinel (Burma Mogok Jedi + AIGS)
  const spinel = parseGemLot({
    title: 'A BURMESE JEDI SPINEL AND DIAMOND RING, BY JAR',
    description:
      'Set with a cushion-shaped spinel weighing 4.88 carats, signed JAR. Accompanied by AIGS report no. GF23041234 dated 2023 stating Burma (Mogok) origin, Jedi neon pink-red, no indications of heating.',
  });
  assert.equal(spinel.gem_category, 'spinel');
  assert.equal(spinel.origin, 'Burma (Mogok)');
  assert.equal(spinel.trade_color, 'Jedi');
  assert.equal(spinel.treatment, 'No Heat');
  assert.equal(spinel.brand_signed, 'JAR');
  assert.deepEqual(spinel.certificate_labs, ['AIGS']);
});

test('寶石解析器：嚴格排除 D–Z 無色白鑽、翡翠、珍珠、坦桑石、非含銅碧璽與合成寶石', () => {
  // Christie's 10.13ct K SI2 白鑽（即使有 emerald-cut 與 GIA 證書，也必須排除！）
  const whiteK = parseGemLot({
    title: 'A 10.13 CARAT DIAMOND RING',
    description:
      'Set with an emerald-cut diamond weighing 10.13 carats. Accompanied by GIA report no. 2195432101 dated 10 May 2023 stating that the diamond is K color, SI2 clarity.',
  });
  assert.equal(whiteK.gem_category, null);
  assert.equal(whiteK.reject_reason, 'white_diamond_excluded');

  // D color Flawless Type IIa 白鑽排除
  const whiteD = parseGemLot({
    title: 'AN IMPORTANT DIAMOND RING',
    description:
      'Set with a pear-shaped diamond weighing 12.01 carats. Accompanied by GIA report no. 111222333 stating D color, Flawless clarity, Type IIa.',
  });
  assert.equal(whiteD.gem_category, null);
  assert.equal(whiteD.reject_reason, 'white_diamond_excluded');

  // Light Yellow（非 Fancy）排除
  const lightYellow = parseGemLot({
    title: 'A YELLOW DIAMOND RING',
    description:
      'Set with a radiant-cut diamond weighing 6.50 carats. Accompanied by GIA report no. 555666777 stating W to X range, Light Yellow color, VS2 clarity.',
  });
  assert.equal(lightYellow.gem_category, null);
  assert.equal(lightYellow.reject_reason, 'white_diamond_excluded');

  // 翡翠配紅寶石吊墜（主石是翡翠，必須排除！）
  const jadeite = parseGemLot({
    title: '天然翡翠配紅寶石及鑽石吊墜',
    description: '主石為冰種滿綠翡翠，配鑲小顆紅寶石與鑽石。附GRS證書。',
  });
  assert.equal(jadeite.gem_category, null);
  assert.equal(jadeite.reject_reason, 'non_target_gem:jadeite');

  // 非含銅紅碧璽（Rubellite Tourmaline）必須排除
  const rubellite = parseGemLot({
    title: 'A 14.20 CARAT RUBELLITE TOURMALINE AND DIAMOND RING',
    description: 'Set with a cushion-shaped rubellite tourmaline weighing 14.20 carats. Accompanied by GIA report no. 99887766.',
  });
  assert.equal(rubellite.gem_category, null);

  // 坦桑石排除
  const tanzanite = parseGemLot({
    title: 'A TANZANITE AND DIAMOND PENDANT',
    description: 'Set with a 25.00 carat tanzanite. Accompanied by GIA report no. 11223344.',
  });
  assert.equal(tanzanite.gem_category, null);
  assert.equal(tanzanite.reject_reason, 'non_target_gem:tanzanite');
});

// =============================================================================
// 3. 8 大證書完整覆蓋與防誤判（signed Gübelin / lotus flower）
// =============================================================================
test('證書解析器：覆蓋全部 8 大國際實驗室，且排除 signed Gübelin 與 lotus flower 誤判', () => {
  const allEightText = [
    'GIA report no. 100001 dated 2022;',
    'SSEF report no. 100002 dated 2023 with Appendix letter;',
    'Gübelin Gem Lab report no. 100003 dated 2024;',
    'AGL report no. CS 100004 dated 2023;',
    'GRS report no. GRS2024-100005;',
    'AIGS report no. GF23010006 dated 2023;',
    'Lotus Gemology report no. 1000-0007 dated 2024;',
    'CGL report no. 100008 dated 2024.',
  ].join(' ');

  const certs = extractCertificates(allEightText);
  const labs = certs.map((c) => c.lab);
  for (const expectedLab of APPROVED_CERTIFICATE_LABS) {
    assert.ok(labs.includes(expectedLab), `應成功萃取出 ${expectedLab}`);
  }
  assert.equal(certs.find((c) => c.lab === 'GRS')?.report_year, 2024);

  // 僅有 "signed Gübelin" 與 "lotus flower" 設計描述，完全無任何國際證書
  const falsePositiveCheck = parseGemLot({
    title: 'A BURMESE RUBY LOTUS FLOWER BROOCH, BY GÜBELIN',
    description:
      'Designed as a lotus flower set with a cushion-shaped ruby weighing 3.50 carats, mounted in platinum, signed Gübelin, circa 1965. Accompanied by a velvet jar box in the style of Cartier.',
  });
  assert.equal(falsePositiveCheck.certificates.length, 0);
  assert.equal(falsePositiveCheck.brand_signed, 'Gübelin');
  assert.equal(falsePositiveCheck.is_branded, true);
});

// =============================================================================
// 4. 雙石耳環拆重（pair）與多顆套鍊排除單石統計（multi）
// =============================================================================
test('珠寶結構與克拉拆解：成對耳環分記總重與單顆重、多顆套鍊標記 exclude_from_single_stats', () => {
  // Pair A: 明確兩顆個別重量 3.12 and 3.08 carats
  const pairA = parseGemLot({
    title: 'A PAIR OF KASHMIR SAPPHIRE AND DIAMOND EAR PENDANTS',
    description:
      'Set with cushion-shaped sapphires weighing 3.12 and 3.08 carats respectively, accented by diamonds. Accompanied by SSEF report no. 123001 stating Kashmir origin, Cornflower Blue, no heat.',
  });
  assert.equal(pairA.setting_structure, 'pair');
  assert.equal(pairA.exclude_from_single_stats, false);
  assert.equal(pairA.carat_weight, 6.2);
  assert.equal(pairA.single_stone_carat, 3.1);
  assert.deepEqual(pairA.stone_weights_ct, [3.12, 3.08]);
  assert.equal(pairA.trade_color, 'Cornflower Blue');

  // Pair B: 僅給總重 total weight of 6.20 carats
  const pairB = parseGemLot({
    title: 'A PAIR OF BURMESE RUBY AND DIAMOND EARRINGS',
    description:
      'Set with two oval rubies of total weight of 6.20 carats. Accompanied by GRS report no. GRS2024-010203 stating Burma origin, unheated.',
  });
  assert.equal(pairB.setting_structure, 'pair');
  assert.equal(pairB.carat_weight, 6.2);
  assert.equal(pairB.single_stone_carat, 3.1);

  // Multi: 多顆紅寶石項鍊
  const multi = parseGemLot({
    title: 'A MAGNIFICENT BURMESE RUBY AND DIAMOND NECKLACE',
    description:
      'Designed as a graduated line of thirty-two oval rubies weighing a total of 48.60 carats, alternating with pear-shaped diamonds. Accompanied by SSEF report no. 987654 dated 2022 stating Burma origin, no indications of heating.',
  });
  assert.equal(multi.setting_structure, 'multi');
  assert.equal(multi.exclude_from_single_stats, true);
  assert.equal(multi.carat_weight, 48.6);
  assert.equal(multi.single_stone_carat, null);
});

// =============================================================================
// 5. 保利香港繁體中文描述解析
// =============================================================================
test('保利香港繁體中文解析：哥倫比亞無油穆佐綠祖母綠（GRS + SSEF 附特別信函）與繁中彩鑽', () => {
  const polyEmerald = parseGemLot({
    title: '約8.52克拉哥倫比亞「穆佐綠」天然無油祖母綠配鑽石戒指',
    description:
      '主石鑲嵌一顆重約8.52克拉八角形階梯切工哥倫比亞天然祖母綠，配鑲總重約1.85克拉梯方形鑽石，18K白金鑲嵌。附GRS證書（編號GRS2024-031888，2024年3月）及SSEF證書（編號135790，附特別信函），鑑定為哥倫比亞產地，未經淨度優化（無油），穆佐綠。',
  });
  assert.equal(polyEmerald.gem_category, 'emerald');
  assert.equal(polyEmerald.gem_category_zh, '祖母綠');
  assert.equal(polyEmerald.setting_structure, 'single');
  assert.equal(polyEmerald.carat_weight, 8.52);
  assert.equal(polyEmerald.single_stone_carat, 8.52);
  assert.equal(polyEmerald.origin, 'Colombia');
  assert.equal(polyEmerald.origin_detail, 'Muzo');
  assert.equal(polyEmerald.trade_color, 'Muzo Green');
  assert.equal(polyEmerald.treatment, 'No Oil');
  assert.equal(polyEmerald.treatment_zh, '無油');
  assert.equal(polyEmerald.cut_shape, 'Emerald Cut');
  assert.equal(polyEmerald.jewelry_type, 'Ring');
  assert.deepEqual(polyEmerald.certificate_labs, ['GRS', 'SSEF']);
  assert.equal(polyEmerald.has_appendix, true);

  const polyYellowDiamond = parseGemLot({
    title: '約6.18克拉豔彩黃色鑽石配鑽石戒指，海瑞溫斯頓',
    description:
      '主石為一顆6.18克拉雷迪恩切工豔彩黃鑽，附GIA證書（編號6198765432，2024年6月），鑑定為豔彩黃色（Fancy Vivid Yellow），天然色，IF淨度。',
  });
  assert.equal(polyYellowDiamond.gem_category, 'colored_diamond');
  assert.equal(polyYellowDiamond.diamond_color_grade, 'Fancy Vivid Yellow');
  assert.equal(polyYellowDiamond.diamond_clarity, 'IF');
  assert.equal(polyYellowDiamond.treatment, 'Natural Color');
  assert.equal(polyYellowDiamond.brand_signed, 'Harry Winston');
  assert.equal(polyYellowDiamond.carat_weight, 6.18);
});

// =============================================================================
// 6. normalizeLotRecord / validateRecord 與匯率模組測試
// =============================================================================
test('Schema 正規化與硬性門檻：收錄合格拍品並攔截無證書／流拍／白鑽', () => {
  // 匯率備援驗證
  const fallbackFx = getFallbackFxData();
  assert.ok(fallbackFx.rates_to_twd.USD > 20);
  assert.equal(convertToTwd(1000, 'USD', FIXED_FX), Math.round(1000 * FIXED_FX.rates_to_twd.USD));
  assert.ok(loadFxRates(path.join(os.tmpdir(), 'nonexistent-fx-file-xyz.json')).rates_to_twd.CHF > 0);

  // 合格拍品：Phillips 16.40ct Kashmir Sapphire
  const okRes = normalizeLotRecord(
    {
      auction_house: 'Phillips',
      sale_id: 'CH060124',
      sale_title: 'The Geneva Jewels Auction: TWO',
      sale_location: 'Geneva',
      sale_date: '2024-05-13',
      lot_number: '128',
      lot_url: 'https://www.phillips.com/detail/kashmir-sapphire/CH060124/128',
      image_url: 'https://www.phillips.com/images/CH060124_128.jpg',
      title: 'A MAGNIFICENT KASHMIR SAPPHIRE AND DIAMOND RING',
      description:
        'Set with a cushion-shaped sapphire weighing 16.40 carats. Accompanied by SSEF report no. 129456 dated March 2024 with Appendix letter and Gübelin report no. 24030188 stating Kashmir origin, Royal Blue, no indications of heating.',
      currency: 'CHF',
      estimate_low_orig: 1_500_000,
      estimate_high_orig: 2_500_000,
      realized_price_orig: 2_480_000,
    },
    FIXED_FX,
    { requireUrl: true }
  );

  assert.equal(okRes.accepted, true);
  assert.equal(okRes.record.auction_house, 'phillips');
  assert.equal(okRes.record.gem_category, 'sapphire');
  assert.equal(okRes.record.hammer_price_source, 'estimated_from_realized');
  assert.equal(
    okRes.record.hammer_price_orig,
    estimateHammerFromRealized('phillips', '2024-05-13', 'CHF', 2_480_000)
  );
  assert.equal(
    okRes.record.realized_price_twd,
    Math.round(2_480_000 * FIXED_FX.rates_to_twd.CHF)
  );
  assert.equal(
    okRes.record.price_per_carat_realized_twd,
    Math.round(okRes.record.realized_price_twd / 16.4)
  );
  assert.equal(
    okRes.record.price_per_carat_hammer_twd,
    Math.round(okRes.record.hammer_price_twd / 16.4)
  );
  assert.equal(validateRecord(okRes.record, { requireUrl: true }).valid, true);

  // 拒收 1：無國際證書之緬甸鴿血紅寶
  const noCert = normalizeLotRecord(
    {
      auction_house: 'christies',
      sale_date: '2024-05-14',
      currency: 'CHF',
      realized_price_orig: 500_000,
      title: 'A BURMESE RUBY AND DIAMOND RING',
      description: 'Set with a 4.20 carat Burmese Pigeon Blood ruby, flanked by diamonds.',
    },
    FIXED_FX
  );
  assert.equal(noCert.accepted, false);
  assert.equal(noCert.reason, 'no_approved_certificate');

  // 拒收 2：流拍（is_sold: false 或 realized = 0）
  const unsold = normalizeLotRecord(
    {
      auction_house: 'sothebys',
      sale_date: '2024-05-15',
      currency: 'CHF',
      realized_price_orig: 0,
      is_sold: false,
      title: 'A KASHMIR SAPPHIRE RING',
      description: 'Set with a 5.00 carat Kashmir sapphire. SSEF report no. 123456.',
    },
    FIXED_FX
  );
  assert.equal(unsold.accepted, false);
  assert.equal(unsold.reason, 'unsold');

  // 拒收 3：10.13ct K SI2 白鑽（有 GIA 證書仍須排除）
  const whiteDiamond = normalizeLotRecord(
    {
      auction_house: 'christies',
      sale_date: '2023-11-08',
      currency: 'CHF',
      realized_price_orig: 120_000,
      title: 'A 10.13 CARAT DIAMOND RING',
      description: 'Set with an emerald-cut diamond weighing 10.13 carats. GIA report no. 2195432101 stating K color, SI2 clarity.',
    },
    FIXED_FX
  );
  assert.equal(whiteDiamond.accepted, false);
  assert.equal(whiteDiamond.reason, 'white_diamond_excluded');
});

// =============================================================================
// 7. merge-and-validate.mjs 端對端合併、去重、匯率重算與多主石均價隔離測試
// =============================================================================
test('合併驗證管線：掃描 data/raw/<house>/<year>.json、去重、重算台幣且隔離 multi 均價', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gem-auction-merge-test-'));
  const rawDir = path.join(tmpRoot, 'raw');
  const outDir = path.join(tmpRoot, 'out');

  try {
    fs.mkdirSync(path.join(rawDir, 'phillips'), { recursive: true });
    fs.mkdirSync(path.join(rawDir, 'polyhk'), { recursive: true });

    const singleRuby = {
      auction_house: 'phillips',
      sale_date: '2024-05-13',
      lot_number: '10',
      lot_url: 'https://www.phillips.com/detail/ruby/10',
      title: 'A BURMESE RUBY AND DIAMOND RING',
      description: 'Set with a 5.00 carat Burmese ruby. SSEF report no. 1001 stating Burma origin, no heat.',
      currency: 'USD',
      hammer_price_orig: 500_000,
      realized_price_orig: 635_000,
    };

    // 同一 lot 重複出現（少了實值落槌價），去重應保留 reported 版本
    const duplicateRuby = {
      ...singleRuby,
      hammer_price_orig: null,
      lot_url: 'https://www.phillips.com/detail/ruby/10/?utm_source=test',
    };

    // 多主石套鍊（exclude_from_single_stats: true），絕不可混入 ruby 單石每克拉均價！
    const multiRubyNecklace = {
      auction_house: 'phillips',
      sale_date: '2024-05-13',
      lot_number: '11',
      lot_url: 'https://www.phillips.com/detail/ruby-necklace/11',
      title: 'A BURMESE RUBY AND DIAMOND NECKLACE',
      description:
        'Set with thirty graduated rubies weighing a total of 50.00 carats. Accompanied by SSEF report no. 1002 stating Burma origin, no heat.',
      currency: 'USD',
      realized_price_orig: 1_000_000,
    };

    // 無效拍品（白鑽）應在合併期被拒收
    const invalidWhiteDiamond = {
      auction_house: 'phillips',
      sale_date: '2024-05-13',
      lot_number: '12',
      lot_url: 'https://www.phillips.com/detail/white-diamond/12',
      title: 'A 10.13 CARAT DIAMOND RING',
      description: 'GIA report no. 999999 stating K color, SI2 clarity.',
      currency: 'USD',
      realized_price_orig: 150_000,
    };

    fs.writeFileSync(
      path.join(rawDir, 'phillips', '2024.json'),
      JSON.stringify([singleRuby, duplicateRuby, multiRubyNecklace, invalidWhiteDiamond], null, 2),
      'utf8'
    );

    const polyEmerald = {
      auction_house: 'polyhk',
      sale_date: '2025-04-06',
      lot_number: '205',
      lot_url: 'https://www.polyauction.com.hk/lot/205',
      title: '約10.00克拉哥倫比亞天然無油祖母綠配鑽石戒指',
      description: '主石重10.00克拉哥倫比亞祖母綠，附GRS證書（編號GRS2025-001234），無油。',
      currency: 'HKD',
      realized_price_orig: 12_000_000,
    };

    fs.writeFileSync(
      path.join(rawDir, 'polyhk', '2025.json'),
      JSON.stringify([polyEmerald], null, 2),
      'utf8'
    );

    const customFx = {
      base: 'TWD',
      updated_at: '2026-06-01T00:00:00.000Z',
      source: 'test-custom',
      rates_to_twd: { ...FALLBACK_RATES_TO_TWD, USD: 30, HKD: 4 },
    };

    const { allAuctions, summary } = mergeAndValidate({
      rawDir,
      outputDir: outDir,
      fxRates: customFx,
      requireUrl: true,
    });

    assert.equal(allAuctions.total_count, 3);
    assert.equal(summary.duplicates_removed, 1);
    assert.equal(summary.total_rejected, 1);
    assert.equal(summary.rejection_reasons.white_diamond_excluded, 1);

    // 驗證重複衝突解決：保留 hammer_price_source === 'reported'
    const mergedRuby = allAuctions.records.find((r) => r.lot_number === '10');
    assert.equal(mergedRuby.hammer_price_source, 'reported');
    assert.equal(mergedRuby.realized_price_twd, 635_000 * 30);

    // 驗證 multi 項鍊未混入 ruby 單主石均價（單主石均價應等於 singleRuby 的每克拉台幣成交價）
    assert.equal(summary.by_gem_category.ruby.count, 2);
    assert.equal(summary.by_gem_category.ruby.single_stats_count, 1);
    assert.equal(summary.by_gem_category.ruby.multi_excluded_count, 1);
    assert.equal(
      summary.by_gem_category.ruby.avg_price_per_carat_realized_twd,
      Math.round((635_000 * 30) / 5)
    );

    // 驗證保利香港 20% 反推與最新匯率重算
    const mergedPoly = allAuctions.records.find((r) => r.auction_house === 'polyhk');
    assert.equal(mergedPoly.hammer_price_orig, 10_000_000);
    assert.equal(mergedPoly.hammer_price_twd, 40_000_000);
    assert.equal(mergedPoly.realized_price_twd, 48_000_000);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// =============================================================================
// 8. 邊界壓力與審查回饋回歸測試（覆蓋全部 8 項實務圖錄邊界案例）
// =============================================================================
test('回歸測試：英文日期時區不退日、對石配鑽不干擾、single/pair/multi 精準分類、EAR-CLIPS、白鑽配粉鑽排除、長段證書與產地/處理防誤判', () => {
  // 1. 英文日期純日曆解析，在 UTC+8 下絕不退回前一天
  assert.equal(normalizeDateIso('20 May 2024'), '2024-05-20');
  assert.equal(normalizeDateIso('1 January 2024'), '2024-01-01');
  assert.equal(normalizeDateIso('May 20, 2024'), '2024-05-20');
  assert.equal(normalizeDateIso('2024年5月20日'), '2024-05-20');
  assert.equal(
    getCommissionSchedule('sothebys', '20 May 2024', 'USD').scheduleId,
    'sothebys:2024-05-20..2025-02-16'
  );

  // 2. 對石耳環含小數點配鑽 surmount，不可於 1.05 截斷，須正確抓到 4.12 + 4.08 = 8.20ct 與 EAR-CLIPS -> Earrings
  const earClips = parseGemLot({
    title: 'A PAIR OF KASHMIR SAPPHIRE AND DIAMOND EAR-CLIPS',
    description:
      'Each surmount set with a pear-shaped diamond weighing 1.05 and 1.02 carats, suspending a cushion-shaped sapphire weighing 4.12 and 4.08 carats. Accompanied by SSEF report no. 120001 stating Kashmir origin, no indications of heating.',
  });
  assert.equal(earClips.jewelry_type, 'Earrings');
  assert.equal(earClips.setting_structure, 'pair');
  assert.equal(earClips.exclude_from_single_stats, false);
  assert.equal(earClips.carat_weight, 8.2);
  assert.equal(earClips.single_stone_carat, 4.1);
  assert.deepEqual(earClips.stone_weights_ct, [4.12, 4.08]);

  // 3a. 多顆帕拉依巴套鍊不可因 "Set with a " 誤判成 single
  const multiParaiba = parseGemLot({
    title: 'A PARAÍBA TOURMALINE AND DIAMOND NECKLACE',
    description:
      'Set with a graduated row of twenty-five oval Paraíba tourmalines weighing a total of 52.30 carats, alternating with diamonds. Accompanied by SSEF report no. 131111 stating Mozambique origin.',
  });
  assert.equal(multiParaiba.gem_category, 'paraiba');
  assert.equal(multiParaiba.setting_structure, 'multi');
  assert.equal(multiParaiba.exclude_from_single_stats, true);
  assert.equal(multiParaiba.carat_weight, 52.3);
  assert.equal(multiParaiba.single_stone_carat, null);

  // 3b. 單石紅寶戒含 "ten pear-shaped diamonds" 與 "ring size six" 不可誤判成 multi（且支援英式 Centring）
  const singleCentringRuby = parseGemLot({
    title: 'A BURMESE RUBY AND DIAMOND RING',
    description:
      'Centring a 6.12ct ruby, within a surround of ten pear-shaped diamonds, ring size six. Accompanied by AGL report no. CS 1099887 stating Burma origin, no gemological evidence of heat.',
  });
  assert.equal(singleCentringRuby.setting_structure, 'single');
  assert.equal(singleCentringRuby.exclude_from_single_stats, false);
  assert.equal(singleCentringRuby.carat_weight, 6.12);
  assert.equal(singleCentringRuby.treatment, 'No Heat');

  // 3c. 雙石耳環含 "four pear-shaped diamonds" 配鑽不可誤判成 multi
  const pairFourDiamondAccents = parseGemLot({
    title: 'A PAIR OF KASHMIR SAPPHIRE AND DIAMOND EARRINGS',
    description:
      'Each surmounted by four pear-shaped diamonds, suspending a cushion-shaped sapphire weighing 4.12 and 4.08 carats. Accompanied by GIA report no. 2211009988 stating Kashmir origin, indications of heat treatment.',
  });
  assert.equal(pairFourDiamondAccents.setting_structure, 'pair');
  assert.equal(pairFourDiamondAccents.carat_weight, 8.2);
  assert.equal(pairFourDiamondAccents.treatment, 'Heated');

  // 5a. 英文白鑽主石配粉紅鑽 pavé 必須被排除（不得誤收為 colored_diamond）
  const whiteWithPinkPaveEn = normalizeLotRecord(
    {
      auction_house: 'christies',
      sale_date: '2024-05-14',
      currency: 'CHF',
      realized_price_orig: 950_000,
      title: 'AN IMPORTANT 10.13 CARAT DIAMOND RING',
      description:
        'Set with a cushion-shaped diamond weighing 10.13 carats, surrounded by Fancy Intense Pink diamond pavé, mounted in platinum. Accompanied by GIA report no. 2195550001 stating D colour, Internally Flawless.',
    },
    FIXED_FX
  );
  assert.equal(whiteWithPinkPaveEn.accepted, false);
  assert.equal(whiteWithPinkPaveEn.reason, 'white_diamond_excluded');

  // 5b. 中文白鑽配粉紅鑽戒臂必須被排除
  const whiteWithPinkPaveZh = normalizeLotRecord(
    {
      auction_house: 'polyhk',
      sale_date: '2024-10-05',
      currency: 'HKD',
      realized_price_orig: 6_800_000,
      title: '約10.13克拉白鑽配粉紅鑽戒指',
      description: '主石為一顆10.13克拉D色內部無瑕白鑽，配鑲粉紅鑽戒臂。附GIA證書（編號2195550002），鑑定為D色，IF淨度。',
    },
    FIXED_FX
  );
  assert.equal(whiteWithPinkPaveZh.accepted, false);
  assert.equal(whiteWithPinkPaveZh.reason, 'white_diamond_excluded');

  // 6a. 逾 260 字元長段 SSEF 敘述後才接 Appendix letter 必須正確檢出 has_appendix: true
  const longSsefAppendix = parseGemLot({
    title: 'A MAGNIFICENT 16.40 CARAT KASHMIR SAPPHIRE RING',
    description:
      'Set with a cushion-shaped sapphire weighing 16.40 carats. Accompanied by SSEF report no. 129999 dated 12 March 2024 stating that the natural sapphire of 16.40 carats is of Kashmir origin, exhibits an exceptional saturated and velvety royal blue colour combined with fine purity and classic internal features characteristic of historic late 19th century Kashmir mines, with no indications of heating, together with an Appendix letter attesting to its rarity.',
  });
  assert.equal(longSsefAppendix.certificates.length, 1);
  assert.equal(longSsefAppendix.certificates[0].lab, 'SSEF');
  assert.equal(longSsefAppendix.certificates[0].has_appendix, true);
  assert.equal(longSsefAppendix.has_appendix, true);

  // 6b. BY GÜBELIN / signed Gübelin 僅附 GIA 證書，絕不可偽造 Gübelin 證書
  const signedGubelinOnlyGia = parseGemLot({
    title: 'A BURMESE RUBY AND DIAMOND RING, BY GÜBELIN',
    description:
      'Set with an oval ruby weighing 4.10 carats, signed Gübelin, accompanied by GIA report no. 2198887766 dated 10 June 2024 stating Burma origin, no indications of heating.',
  });
  assert.deepEqual(signedGubelinOnlyGia.certificate_labs, ['GIA']);
  assert.equal(signedGubelinOnlyGia.certificates.length, 1);
  assert.equal(signedGubelinOnlyGia.brand_signed, 'Gübelin');

  // 6c. GRS2024-881234 不可切出無效日期 "2024-88"
  const grsHighSeq = extractCertificates('Accompanied by GRS report no. GRS2024-881234 stating Mozambique origin.');
  assert.equal(grsHighSeq.length, 1);
  assert.equal(grsHighSeq[0].lab, 'GRS');
  assert.equal(grsHighSeq[0].report_number, 'GRS2024-881234');
  assert.equal(grsHighSeq[0].report_date, '2024');
  assert.equal(grsHighSeq[0].report_year, 2024);

  // 7. 標題含 "SIGNIFICANT" 形容詞的微油祖母綠不可誤判為 Significant Oil（重油）
  const sigEmeraldMinorOil = parseGemLot({
    title: 'A SIGNIFICANT COLOMBIAN EMERALD AND DIAMOND RING',
    description:
      'Set with an octagonal emerald weighing 11.20 carats. Accompanied by SSEF report no. 134455 stating Colombia origin, minor amount of oil in fissures.',
  });
  assert.equal(sigEmeraldMinorOil.gem_category, 'emerald');
  assert.equal(sigEmeraldMinorOil.treatment, 'Minor Oil');
  assert.equal(sigEmeraldMinorOil.treatment_zh, '微油');

  // 8. 圖錄註解比較句 "comparable to historic Burmese Mogok rubies" 不可覆蓋莫三比克真實產地
  const mozambiqueWithCompareNote = parseGemLot({
    title: 'A FINE RUBY AND DIAMOND RING',
    description:
      'Set with a cushion-shaped ruby weighing 7.25 carats. Accompanied by SSEF report no. 139001 stating Mozambique origin, Pigeon\'s Blood red, no indications of heating.',
    catalogue_note:
      'With its vivid crimson saturation and remarkable clarity, this ruby is comparable to historic Burmese Mogok rubies of the finest quality.',
  });
  assert.equal(mozambiqueWithCompareNote.origin, 'Mozambique');
  assert.equal(mozambiqueWithCompareNote.origin_detail, null);

  // 9. 彩鑽主石配高淨度白鑽副石（D color VVS1 Type IIa）：淨度與 Type 不得誤抓副石白鑽
  const coloredDiamondWithVvs1Sides = parseGemLot({
    title: 'A FANCY INTENSE YELLOW DIAMOND AND DIAMOND RING',
    description:
      'Set with a radiant-cut Fancy Intense Yellow diamond weighing 8.15 carats, flanked by two pear-shaped D color VVS1 Type IIa white diamonds weighing 0.85 and 0.82 carats. Accompanied by GIA report no. 6234567890 stating Fancy Intense Yellow, Natural Color, VS1 clarity.',
  });
  assert.equal(coloredDiamondWithVvs1Sides.gem_category, 'colored_diamond');
  assert.equal(coloredDiamondWithVvs1Sides.carat_weight, 8.15);
  assert.equal(coloredDiamondWithVvs1Sides.diamond_color_grade, 'Fancy Intense Yellow');
  assert.equal(coloredDiamondWithVvs1Sides.diamond_clarity, 'VS1');
  assert.equal(coloredDiamondWithVvs1Sides.diamond_type, null);

  const coloredDiamondWithVvs1SidesZh = parseGemLot({
    title: '約8.15克拉濃彩黃鑽配鑽石戒指',
    description:
      '主石為8.15克拉雷迪恩切工濃彩黃鑽，配鑲兩顆共重1.67克拉D色VVS1白鑽。附GIA證書（編號6234567890），鑑定為濃彩黃色，天然色，VS1淨度。',
  });
  assert.equal(coloredDiamondWithVvs1SidesZh.gem_category, 'colored_diamond');
  assert.equal(coloredDiamondWithVvs1SidesZh.carat_weight, 8.15);
  assert.equal(coloredDiamondWithVvs1SidesZh.diamond_color_grade, 'Fancy Intense Yellow');
  assert.equal(coloredDiamondWithVvs1SidesZh.diamond_clarity, 'VS1');
});

// =============================================================================
// 9. 佳士得巴黎法文場與實戰圖錄語法補強測試（回應 #20 回報）
// =============================================================================
test('實戰圖錄補強：法文標題與品項、report n°、機構後直帶年份（SSEF, 2026）、of X carats 與估重區間', () => {
  // 1. 巴黎場法文標題 + report n° + SSEF, 2026 + Cabochon sapphire of 32.24 carats
  const parisSapphire = parseGemLot({
    title: 'BAGUE SAPHIR ET DIAMANTS',
    description:
      'Cabochon sapphire of 32.24 carats, flanked by tapered baguette diamonds. SSEF, 2026, report n° 152427: Sri Lanka origin, no indications of heating.',
  });
  assert.equal(parisSapphire.gem_category, 'sapphire');
  assert.equal(parisSapphire.jewelry_type, 'Ring');
  assert.equal(parisSapphire.carat_weight, 32.24);
  assert.equal(parisSapphire.cut_shape, 'Cabochon');
  assert.equal(parisSapphire.origin, 'Sri Lanka');
  assert.equal(parisSapphire.treatment, 'No Heat');
  assert.equal(parisSapphire.certificates.length, 1);
  assert.equal(parisSapphire.certificates[0].lab, 'SSEF');
  assert.equal(parisSapphire.certificates[0].report_number, '152427');
  assert.equal(parisSapphire.certificates[0].report_year, 2026);
  assert.equal(parisSapphire.certificates[0].report_date, '2026');

  // 2. 法文品牌 + ÉMERAUDE + Gübelin, 2026, report no. 26020100
  const parisEmerald = parseGemLot({
    title: 'BOUCHERON BAGUE ÉMERAUDE ET DIAMANTS',
    description:
      'Octagonal step-cut emerald of 11.91 carats. Gübelin, 2026, report no. 26020100: Colombia origin, minor clarity enhancement.',
  });
  assert.equal(parisEmerald.gem_category, 'emerald');
  assert.equal(parisEmerald.jewelry_type, 'Ring');
  assert.equal(parisEmerald.brand_signed, 'Boucheron');
  assert.equal(parisEmerald.carat_weight, 11.91);
  assert.equal(parisEmerald.certificates[0].lab, 'Gübelin');
  assert.equal(parisEmerald.certificates[0].report_number, '26020100');
  assert.equal(parisEmerald.certificates[0].report_year, 2026);
  assert.equal(parisEmerald.treatment, 'Minor Oil');

  // 3. 法文 RUBIS + 估重區間 34.00 - 36.00 carats（取中值 35.00）
  const parisRubyRange = parseGemLot({
    title: 'BULGARI BAGUE RUBIS ÉTOILÉ ET DIAMANTS',
    description:
      'Ruby: with an approximate weight of 34.00 - 36.00 carats. SSEF, 2026, report no. 151749: Burma origin, no indications of heating.',
  });
  assert.equal(parisRubyRange.gem_category, 'ruby');
  assert.equal(parisRubyRange.jewelry_type, 'Ring');
  assert.equal(parisRubyRange.brand_signed, 'Bulgari');
  assert.equal(parisRubyRange.carat_weight, 35);
  assert.equal(parisRubyRange.certificates[0].report_number, '151749');
  assert.equal(parisRubyRange.certificates[0].report_year, 2026);

  // 4. 法文成對耳環 PAIRE DE BOUCLES D'OREILLES + 估重區間 29.00 - 35.50 carats
  const parisEarrings = parseGemLot({
    title: "PAIRE DE BOUCLES D'OREILLES SAPHIRS ET DIAMANTS",
    description:
      'Sapphire: for an approximate weight of 29.00 - 35.50 carats. SSEF, 2025, report n° 148001: Kashmir origin, no indications of heating.',
  });
  assert.equal(parisEarrings.gem_category, 'sapphire');
  assert.equal(parisEarrings.jewelry_type, 'Earrings');
  assert.equal(parisEarrings.setting_structure, 'pair');
  assert.equal(parisEarrings.carat_weight, 32.25);
  assert.equal(parisEarrings.single_stone_carat, 16.13);
  assert.equal(parisEarrings.certificates[0].report_number, '148001');
  assert.equal(parisEarrings.certificates[0].report_year, 2025);

  // 5. 白鑽主石配彩寶（唯一證書是 GIA 白鑽 D 色，無彩寶證書）必須排除為 white_diamond_excluded
  const whiteDiamondWithParaibaAccents = parseGemLot({
    title: 'ANNA HU DIAMOND AND PARAÍBA TOURMALINE RING',
    description:
      'Cushion-cut diamond of 8.10 carats, accented by small Paraíba tourmalines. GIA, 2025, report no. 2211223344: 8.10 carats, D colour, VVS1 clarity.',
  });
  assert.equal(whiteDiamondWithParaibaAccents.gem_category, null);
  assert.equal(whiteDiamondWithParaibaAccents.reject_reason, 'white_diamond_excluded');

  // 6. 巴黎場法文白鑽戒含 "Emerald and baguette-cut diamonds" 切工簡寫，必須排除（不可誤判為 emerald）
  const parisWhiteEmeraldCut = parseGemLot({
    title: 'BAGUE DIAMANTS',
    description:
      'Emerald and baguette-cut diamonds, the principal diamond of 5.12 carats. GIA, 2024, report n°.146633: 5.12 carats, F colour, VS1 clarity.',
  });
  assert.equal(parisWhiteEmeraldCut.gem_category, null);
  assert.equal(parisWhiteEmeraldCut.reject_reason, 'white_diamond_excluded');
  assert.equal(parisWhiteEmeraldCut.certificates[0].report_number, '146633');
  assert.equal(parisWhiteEmeraldCut.certificates[0].report_year, 2024);

  // 7. 雙色連字彩鑽（Fancy Purple-Pink / Fancy Vivid Orange-Yellow）不可截斷
  const marieTherese = parseGemLot({
    title: 'THE MARIE-THÉRÈSE PINK, A FANCY PURPLE-PINK DIAMOND RING',
    description:
      'Kite-shaped diamond of 10.38 carats. GIA, 2025, report no. 5211009988: 10.38 carats, Fancy Purple-Pink, Natural colour, Type IIa.',
  });
  assert.equal(marieTherese.gem_category, 'colored_diamond');
  assert.equal(marieTherese.diamond_color_grade, 'Fancy Purple-Pink');

  const orangeYellow = parseGemLot({
    title: 'FANCY VIVID ORANGE-YELLOW DIAMOND RING',
    description: 'Radiant-cut diamond of 4.08 carats. GIA, 2024, report no. 1122334455: Fancy Vivid Orange-Yellow, Natural color, VVS2 clarity.',
  });
  assert.equal(orangeYellow.diamond_color_grade, 'Fancy Vivid Orange-Yellow');

  // 8. SSEF 祖母綠 clarity modifications / artificial resin + AGL enhancement: heat + 4 Gübelin, 2024:
  const ssefNoMod = parseGemLot({
    title: 'COLOMBIAN EMERALD AND DIAMOND RING',
    description:
      'Emerald of 14.90 carats, fitted in a blue Graff case. SSEF, 2025, report no. 145311: Colombia, no indications of clarity modifications in fissures. 4 Gübelin, 2024: Colombia, moderate amount of artificial resin.',
  });
  assert.equal(ssefNoMod.gem_category, 'emerald');
  assert.equal(ssefNoMod.treatment, 'No Oil');
  assert.equal(ssefNoMod.color, 'Green'); // 不可被 blue Graff case 污染成 Blue
  assert.deepEqual(ssefNoMod.certificate_labs, ['SSEF', 'Gübelin']);
  assert.equal(ssefNoMod.certificates[1].report_year, 2024);

  const ssefModResin = parseGemLot({
    title: 'EMERALD AND DIAMOND RING',
    description:
      'Emerald of 6.50 carats, red Carl Ernst case. SSEF, 2025, report no. 145312: Colombia, moderate amount of artificial resin.',
  });
  assert.equal(ssefModResin.treatment, 'Moderate Oil');
  assert.equal(ssefModResin.color, 'Green');

  const aglHeat = parseGemLot({
    title: 'SAPPHIRE AND DIAMOND RING',
    description: 'Sapphire of 7.10 carats. AGL, 2025, report no. 1138152: Sri Lanka origin, enhancement: heat.',
  });
  assert.equal(aglHeat.treatment, 'Heated');

  // 9. 3 顆以上並列重量必須判為 multi（非 pair）並正確加總；多石範圍＋尾端 total 必須抓 total（非最小重）
  const threeSapphires = parseGemLot({
    title: 'SAPPHIRE AND DIAMOND RING',
    description:
      'Oval-shaped sapphires of 11.17, 9.46 and 7.01 carats. SSEF, 2025, report no. 149001: Kashmir, no heat.',
  });
  assert.equal(threeSapphires.setting_structure, 'multi');
  assert.equal(threeSapphires.exclude_from_single_stats, true);
  assert.equal(threeSapphires.carat_weight, 27.64);
  assert.deepEqual(threeSapphires.stone_weights_ct, [11.17, 9.46, 7.01]);

  const kashmirNecklace16 = parseGemLot({
    title: 'KASHMIR SAPPHIRE AND DIAMOND NECKLACE',
    description:
      '16 sapphires of 13.37 to 3.43 carats, 104.61 carats total. SSEF, 2025, report no. 149002: Kashmir origin, no indications of heating.',
  });
  assert.equal(kashmirNecklace16.setting_structure, 'multi');
  assert.equal(kashmirNecklace16.exclude_from_single_stats, true);
  assert.equal(kashmirNecklace16.carat_weight, 104.61);

  // 10. 單主石巨鑽級藍寶項鍊（THE BLUE BELLE 392.52ct）必須判為 single（非 multi）
  const blueBelle = parseGemLot({
    title: 'THE BLUE BELLE, AN EXCEPTIONAL SAPPHIRE AND DIAMOND NECKLACE',
    description:
      'Cushion modified mixed-cut sapphire of 392.52 carats, suspended from a diamond necklace. SSEF, 2025, report no. 149999: Sri Lanka origin, Royal Blue, no indications of heating.',
  });
  assert.equal(blueBelle.setting_structure, 'single');
  assert.equal(blueBelle.exclude_from_single_stats, false);
  assert.equal(blueBelle.carat_weight, 392.52);
  assert.equal(blueBelle.single_stone_carat, 392.52);

  // 11. laboratory-grown 合成彩寶排除（#23）
  const labGrownRuby = parseGemLot({
    title: 'NO RESERVE - DIAMOND AND LABORATORY-GROWN RUBY BROOCH',
    description: 'Set with a laboratory-grown ruby weighing 4.10 carats. GIA, 2022, report no. 1234567.',
  });
  assert.equal(labGrownRuby.gem_category, null);
  assert.equal(labGrownRuby.reject_reason, 'synthetic_or_imitation_excluded');

  // 12. 千分位重量 1,244.69 carats 不截斷（#24）
  const thousandCarats = parseGemLot({
    title: 'EMERALD BEAD AND DIAMOND NECKLACE',
    description:
      'Graduated emerald beads with an approximate total weight of 1,244.69 carats. SSEF, 2022, report no. 122334: Colombia, moderate oil.',
  });
  assert.equal(thousandCarats.carat_weight, 1244.69);
  assert.equal(thousandCarats.setting_structure, 'multi');

  // 13. 區間油度（insignificant to minor / minor to moderate / none to minor）與產地逗號簡寫 + Zimbabwe Sandawana + 中文未經注油（#24, #27）
  const aglRangeOil = parseGemLot({
    title: 'COLOMBIAN EMERALD RING',
    description:
      'Emerald of 5.50 carats. AGL, 2021, report no. 1118433: Classic Colombia, insignificant to minor clarity enhancement.',
  });
  assert.equal(aglRangeOil.treatment, 'Minor Oil');

  const polyShortMinor = parseGemLot({
    title: '約4.20克拉哥倫比亞祖母綠戒指',
    description: 'Emerald of 4.20 carats. GIA, 2026, report no. 2546461588, 9.31 x 8.95 mm, Colombia, minor.',
  });
  assert.equal(polyShortMinor.treatment, 'Minor Oil');

  const polyZimbabwe = parseGemLot({
    title: '約3.10克拉辛巴威祖母綠戒指',
    description: 'Emerald of 3.10 carats. GIA, 2026, report no. 6541461573, Zimbabwe (Sandawana), moderate.',
  });
  assert.equal(polyZimbabwe.origin, 'Zimbabwe');
  assert.equal(polyZimbabwe.origin_detail, 'Sandawana');
  assert.equal(polyZimbabwe.treatment, 'Moderate Oil');

  const polyNoOilZh = parseGemLot({
    title: '約6.00克拉哥倫比亞未經注油祖母綠戒指',
    description: '主石重6.00克拉哥倫比亞天然未經注油祖母綠，附SSEF證書（編號145001）。',
  });
  assert.equal(polyNoOilZh.treatment, 'No Oil');
  assert.equal(polyNoOilZh.treatment_zh, '無油');

  // 14. 保利香港 8.388ct 卡地亞緬甸紅寶戒（鋪鑲鑽石分別共重0.79及1.84克拉）必須為 single 8.39ct，不可誤抓配鑽成 pair 2.63ct（#26）
  const polyCartierRuby = parseGemLot({
    title: '8.388克拉緬甸「鴿血紅」天然未經加熱紅寶石配鑽石戒指，卡地亞',
    description:
      '主石鑲嵌一顆重約8.388克拉枕形緬甸紅寶石，鋪鑲12顆長方形及156顆圓形明亮切割鑽石，分別共重約0.79及1.84克拉，18K白金鑲嵌。SSEF, 2018, report no. 100529: Burma, Pigeon\'s Blood, no indications of heating.',
  });
  assert.equal(polyCartierRuby.gem_category, 'ruby');
  assert.equal(polyCartierRuby.setting_structure, 'single');
  assert.equal(polyCartierRuby.carat_weight, 8.39);
  assert.equal(polyCartierRuby.single_stone_carat, 8.39);
  assert.equal(polyCartierRuby.brand_signed, 'Cartier');

  // 15. 單主石帕拉依巴戒配粉紅藍寶石共重 2.15ct，必須為 single 11.61ct（不可因副石藍寶石 in total 誤判為 multi）（#26）
  const polyParaibaSingle = parseGemLot({
    title: '11.61克拉莫三比克帕拉依巴碧璽配粉紅藍寶石及鑽石戒指',
    description:
      'Set with an oval Paraíba tourmaline weighing 11.61 carats, surrounded by pink sapphires weighing 2.15 carats in total and diamonds. 主石重11.61克拉帕拉依巴碧璽，配鑲粉紅藍寶石共重2.15克拉。GRS, 2022, report no. GRS2022-012345: Mozambique.',
  });
  assert.equal(polyParaibaSingle.gem_category, 'paraiba');
  assert.equal(polyParaibaSingle.setting_structure, 'single');
  assert.equal(polyParaibaSingle.exclude_from_single_stats, false);
  assert.equal(polyParaibaSingle.carat_weight, 11.61);

  // 16. 保利香港中文「粉紅色剛玉」歸類為 sapphire（#27）
  const polyPinkCorundum = parseGemLot({
    title: '約5.20克拉粉紅色剛玉配鑽石戒指',
    description: '主石為5.20克拉馬達加斯加未經加熱粉紅色剛玉，附GRS證書（編號GRS2025-009988）。',
  });
  assert.equal(polyPinkCorundum.gem_category, 'sapphire');
  assert.equal(polyPinkCorundum.carat_weight, 5.2);

  // 17. 三石單主石頂級戒指（The Sunrise Ruby 25.59ct / The Golden Flame 8.92ct / 祖母綠戒）不可被兩側配鑽劫持成 pair（#32, #34）
  const sunriseRuby = parseGemLot({
    title: 'THE SUNRISE RUBY, AN IMPORTANT RUBY AND DIAMOND RING, BY CARTIER',
    description:
      'Cushion-shaped brilliant-cut ruby of 25.59 carats, shield-shaped diamonds of 2.70 and 2.47 carats, signed Cartier. SSEF, 2023, report no. 129000: Burma, Pigeon\'s Blood, no indications of heating.',
  });
  assert.equal(sunriseRuby.gem_category, 'ruby');
  assert.equal(sunriseRuby.setting_structure, 'single');
  assert.equal(sunriseRuby.carat_weight, 25.59);
  assert.equal(sunriseRuby.single_stone_carat, 25.59);

  const goldenFlame = parseGemLot({
    title: 'THE GOLDEN FLAME, A FANCY VIVID YELLOW-ORANGE DIAMOND RING',
    description:
      'Fancy vivid yellow-orange pear modified brilliant-cut diamond of 8.92 carats, pear brilliant-cut diamonds of 1.12 and 1.11 carats. GIA, 2023, report no. 6221110000: 8.92 carats, Fancy Vivid Yellow-Orange, Natural colour, VS1 clarity.',
  });
  assert.equal(goldenFlame.gem_category, 'colored_diamond');
  assert.equal(goldenFlame.setting_structure, 'single');
  assert.equal(goldenFlame.carat_weight, 8.92);
  assert.equal(goldenFlame.diamond_color_grade, 'Fancy Vivid Yellow-Orange');

  const emeraldWithSideDiamonds = parseGemLot({
    title: 'COLOMBIAN EMERALD AND DIAMOND RING',
    description:
      'Octagonal-shaped emerald, square emerald-cut diamonds of 3.26 and 3.17 carats. SSEF, 2023, report no. 130100: 8.40 carats, Colombia, minor amount of oil.',
  });
  assert.equal(emeraldWithSideDiamonds.gem_category, 'emerald');
  assert.equal(emeraldWithSideDiamonds.setting_structure, 'single');
  assert.equal(emeraldWithSideDiamonds.carat_weight, 8.4);

  // 18. 2024 最高價 THE EDEN ROSE 10.20ct 粉紅鑽戒 + 多顆白鑽配石，不可被白鑽串燒劫持成 multi 10.95ct（#34）
  const edenRose = parseGemLot({
    title: 'THE EDEN ROSE, A FANCY INTENSE PINK DIAMOND AND DIAMOND RING',
    description:
      'Fancy intense pink round brilliant-cut diamond of 10.20 carats, pear brilliant-cut diamonds of 3.11, 1.44, 1.40, 1.30, 1.07, 1.06, 0.84 and 0.73 carats. GIA, 2024, report no. 2233445566: 10.20 carats, Fancy Intense Pink, Natural colour, SI1 clarity, Type IIa.',
  });
  assert.equal(edenRose.gem_category, 'colored_diamond');
  assert.equal(edenRose.setting_structure, 'single');
  assert.equal(edenRose.exclude_from_single_stats, false);
  assert.equal(edenRose.carat_weight, 10.2);
  assert.equal(edenRose.single_stone_carat, 10.2);

  // 19. 單主石藍寶戒含 "Information Sheet on Unheated Sapphires" + 獨立行 "Diamonds: total weight of 1.70 - 1.90 carats"，必須維持 single（#34）
  const infoSheetRing = parseGemLot({
    title: 'KASHMIR SAPPHIRE AND DIAMOND RING',
    description:
      'Cushion-shaped sapphire of 15.68 carats.\nDiamonds: for an approximate total weight of 1.70 - 1.90 carats.\nGübelin, 2024, report no. 24010001: 15.68 carats, Kashmir, no indications of heating, Information Sheet on Unheated Sapphires.',
  });
  assert.equal(infoSheetRing.gem_category, 'sapphire');
  assert.equal(infoSheetRing.setting_structure, 'single');
  assert.equal(infoSheetRing.exclude_from_single_stats, false);
  assert.equal(infoSheetRing.carat_weight, 15.68);
  assert.equal(infoSheetRing.has_appendix, true);

  // 20. 多顆彩鑽胸針（ranging from 2.09 to 0.27 carats）與散裝組（Comprising 26 ... coloured diamonds）無總重時必須為 multi 且 carat_weight: null（#32）
  const butterflyBrooch = parseGemLot({
    title: 'CARVIN FRENCH COLOURED DIAMOND BUTTERFLY BROOCH',
    description:
      'Green, yellow, orange and pink diamonds ranging from 2.09 to 0.27 carats. GIA, 2023, report no. 111222333: 0.27 carat, Fancy Vivid Pink.',
  });
  assert.equal(butterflyBrooch.gem_category, 'colored_diamond');
  assert.equal(butterflyBrooch.setting_structure, 'multi');
  assert.equal(butterflyBrooch.exclude_from_single_stats, true);
  assert.equal(butterflyBrooch.carat_weight, null);

  const unmountedGroup = parseGemLot({
    title: 'GROUP OF UNMOUNTED COLOURED DIAMONDS',
    description:
      'Comprising 26 natural and treated coloured diamonds. GIA, 2023, report no. 444555666: 0.36 carat, Fancy Intense Yellow.',
  });
  assert.equal(unmountedGroup.gem_category, 'colored_diamond');
  assert.equal(unmountedGroup.setting_structure, 'multi');
  assert.equal(unmountedGroup.exclude_from_single_stats, true);
  assert.equal(unmountedGroup.carat_weight, null);

  // 21. 多石彩鑽手鍊含單數句 + "16 GIA, 2005: 4.07 to 1.03 carat ... 26.77 carats total" 必須判為 multi / 26.77ct（#36）
  const graffBracelet = parseGemLot({
    title: 'GRAFF COLOURED DIAMOND BRACELET',
    description:
      'Fancy yellow cushion-cut diamond of 4.07 carats, graduated yellow diamonds. 16 GIA, 2005: 4.07 to 1.03 carat, Fancy Yellow to Fancy Intense Yellow, 26.77 carats total.',
  });
  assert.equal(graffBracelet.gem_category, 'colored_diamond');
  assert.equal(graffBracelet.setting_structure, 'multi');
  assert.equal(graffBracelet.exclude_from_single_stats, true);
  assert.equal(graffBracelet.carat_weight, 26.77);

  // 22. 古董單主石戒 "circa 1910\n\nGIA" 不可跨換行誤判為 "1910 GIA" multi（#48 佳士得 5 年總驗收）
  const circaRing = parseGemLot({
    title: 'BELLE ÉPOQUE COLORED DIAMOND RING',
    description:
      'Fancy light yellow marquise brilliant-cut diamond of 8.60 carats, platinum, circa 1910\n\nGIA, 2022, report no. 6224620314: 8.60 carats, Fancy Light Yellow, natural color, VS2 clarity',
  });
  assert.equal(circaRing.gem_category, 'colored_diamond');
  assert.equal(circaRing.setting_structure, 'single');
  assert.equal(circaRing.exclude_from_single_stats, false);
  assert.equal(circaRing.carat_weight, 8.6);

  // 23. 單主石紅寶／祖母綠／彩鑽戒含多張配鑽 D-E 白鑽 GIA 總重，必須維持 single 且取主石重量（不抓配鑽總重）
  const rubyWith12GiaSides = parseGemLot({
    title: 'AN EXCEPTIONAL RUBY AND DIAMOND RING',
    description:
      'Oval-cut ruby of 6.05 carats, oval and round diamonds, platinum and gold\n\nSSEF, 2022, report no. 120685: 6.049 carats, Burma (Myanmar), no indications of heating, pigeon blood red, Appendix letter\n\n12 GIA, 2019 to 2021: 1.06 to 0.41 carat, D colour, VVS1 to Flawless clarity',
  });
  assert.equal(rubyWith12GiaSides.gem_category, 'ruby');
  assert.equal(rubyWith12GiaSides.setting_structure, 'single');
  assert.equal(rubyWith12GiaSides.exclude_from_single_stats, false);
  assert.equal(rubyWith12GiaSides.carat_weight, 6.05);

  const rubyWith756SideDiamTotal = parseGemLot({
    title: 'A RARE RUBY AND DIAMOND RING',
    description:
      'Oval brilliant-cut ruby of 5.07 carats, pear brilliant-cut diamonds of 2.02, 2.00, 1.84, 1.70 carat, round diamonds\n\nGübelin, 2026, report no. 26031194: 5.07 carats, Burma (Myanmar), no indications of heating\nGIA, 2015 - 2016: 2.02 to 1.70 carat, D colour, Flawless to Internally Flawless clarity, 7.56 carats total',
  });
  assert.equal(rubyWith756SideDiamTotal.gem_category, 'ruby');
  assert.equal(rubyWith756SideDiamTotal.setting_structure, 'single');
  assert.equal(rubyWith756SideDiamTotal.carat_weight, 5.07);

  const orangeDiamondWith15GiaSides = parseGemLot({
    title: 'CINDY CHAO COLOURED DIAMOND RING',
    description:
      'Fancy vivid yellowish orange pear modified brilliant-cut diamond of 2.10 carats, oval brilliant-cut diamonds of 1.08 to 0.50 carat\n\nGIA, 2019, report no. 2173218550: 2.10 carats, Fancy Vivid Yellowish Orange colour, SI1 clarity\n15 GIA, 2021-2022: 1.08 to 0.50 carat, D to E colour, VVS1 to VVS2 clarity, 11.69 carats total',
  });
  assert.equal(orangeDiamondWith15GiaSides.gem_category, 'colored_diamond');
  assert.equal(orangeDiamondWith15GiaSides.setting_structure, 'single');
  assert.equal(orangeDiamondWith15GiaSides.carat_weight, 2.1);

  // 24. 三詞連字彩鑽色級（Fancy Dark Brown-Greenish Yellow / Fancy Dark Gray-Greenish Yellow）不截斷，且副彩鑽總重不蓋主石 5.05ct
  const brownGreenishYellow = parseGemLot({
    title: 'NO RESERVE COLORED DIAMOND AND DIAMOND RING',
    description:
      'Fancy dark brown-greenish yellow cushion modified brilliant-cut diamond of 5.05 carats, pear-shaped colored diamonds, round diamonds\n\nGIA, 2015, report no. 2165955151: 5.05 carats, Fancy Dark Brown-Greenish Yellow, natural color, SI2 clarity\n\nColored diamonds: 8 pear with approximate total weight of 2.68 carats',
  });
  assert.equal(brownGreenishYellow.gem_category, 'colored_diamond');
  assert.equal(brownGreenishYellow.diamond_color_grade, 'Fancy Dark Brown-Greenish Yellow');
  assert.equal(brownGreenishYellow.setting_structure, 'single');
  assert.equal(brownGreenishYellow.carat_weight, 5.05);

  // 25. 多件式套組（PENDANT NECKLACE AND RING / RING AND EARRINGS）歸為 Suite / Parure + multi；單石 NECKLACE AND PENDANT-BROOCH 維持 single
  const multiSet = parseGemLot({
    title: 'NO RESERVE - EMERALD AND DIAMOND PENDANT NECKLACE AND RING',
    description:
      'Octagonal step-cut emeralds of 8.01 and 5.34 carats, baguette-cut and round diamonds. SSEF, 2022, report no. 120001: Zambia, minor clarity enhancement.',
  });
  assert.equal(multiSet.jewelry_type, 'Suite / Parure');
  assert.equal(multiSet.setting_structure, 'multi');
  assert.equal(multiSet.exclude_from_single_stats, true);

  const singlePendantNecklace = parseGemLot({
    title: 'EMERALD AND DIAMOND NECKLACE AND PENDANT-BROOCH',
    description:
      'Pear modified brilliant-cut emerald of 47.76 carats, round, marquise and pear-shaped diamonds. AGL, 2022, report no. 1125811: 47.76 carats, Colombia, minor to moderate clarity enhancement.',
  });
  assert.equal(singlePendantNecklace.setting_structure, 'single');
  assert.equal(singlePendantNecklace.carat_weight, 47.76);

  // 26. 白鑽主石配小彩寶＋品牌 "Certificate of Origin and Warranty" 必須判定為白鑽排除
  const cindyChaoWhiteDiamond = parseGemLot({
    title: "CINDY CHAO DIAMOND AND SAPPHIRE 'RIBBON COLLECTION' RING",
    description:
      'Oval modified brilliant-cut diamond of 1.04 carat, round diamonds and sapphires, gold, signed Cindy Chao\n\nCopy of GIA, 2013, report no. 2155384917: 1.04 carat, E colour, VVS1 clarity\nCindy Chao: Certificate of Origin and Warranty',
  });
  assert.equal(cindyChaoWhiteDiamond.gem_category, null);
  assert.equal(cindyChaoWhiteDiamond.reject_reason, 'white_diamond_excluded');

  // 27. 邦瀚斯實戰補強（#54）：estimated total diamond weight、分別共重 X and Y、numbered 編號、長距離 dated、非 Fancy Light/Faint 排除、Graff centering diamond 排除、very approximately / weighs
  const bonhamsKashmir = parseGemLot({
    title: 'AN IMPORTANT SAPPHIRE AND DIAMOND RING',
    description:
      'Set with a cushion-shaped sapphire, weighing 6.99 carats, within a pavé-set diamond surround; estimated total diamond weight 3.00 carats; mounted in platinum; size 6\n\nAccompanied by a Gübelin report stating that the natural sapphire originates from Kashmir, blue colour, with no indications of heating. Sapphires which have not been heated are scarce. Report #13105080, dated 26 October 2013.\n\nAccompanied by an AGL report stating that the natural sapphire originates from Kashmir, blue colour, with no gemological evidence of heat and clarity enhancement. Report #CS 54821, dated 30 October 2013.',
  });
  assert.equal(bonhamsKashmir.gem_category, 'sapphire');
  assert.equal(bonhamsKashmir.setting_structure, 'single');
  assert.equal(bonhamsKashmir.carat_weight, 6.99);
  assert.equal(bonhamsKashmir.certificates.find((c) => c.lab === 'Gübelin')?.report_number, '13105080');
  assert.equal(bonhamsKashmir.certificates.find((c) => c.lab === 'Gübelin')?.report_year, 2013);
  assert.equal(bonhamsKashmir.certificates.find((c) => c.lab === 'AGL')?.report_number, 'CS 54821');
  assert.equal(bonhamsKashmir.certificates.find((c) => c.lab === 'AGL')?.report_year, 2013);

  const bonhamsRespWeight = parseGemLot({
    title: 'A CABOCHON SAPPHIRE AND DIAMOND RING',
    description:
      'Set with a cabochon sapphire, flanked by triangular-cut diamonds and accented by round brilliant-cut diamonds; estimated sapphire and total diamond weight 18.60 and 1.30 carats respectively; size 6¼\n\nAccompanied by a GRS report stating that the natural sapphire is blue colour, with indication of heat treatment. Report #GRS2018-039261, dated 20 March 2018.\n\n天然藍寶石配鑽石戒指\n藍寶石及鑽石分別共重約18.60及1.30克拉,戒圍6¼,附GRS證書',
  });
  assert.equal(bonhamsRespWeight.gem_category, 'sapphire');
  assert.equal(bonhamsRespWeight.setting_structure, 'single');
  assert.equal(bonhamsRespWeight.carat_weight, 18.6);

  const bonhamsNumberedCert = extractCertificates(
    'Accompanied by a GIA report numbered 6445911160, dated 4 November 2022, stating Fancy Intense Yellow.'
  );
  assert.equal(bonhamsNumberedCert[0]?.report_number, '6445911160');
  assert.equal(bonhamsNumberedCert[0]?.report_year, 2022);

  const bonhamsTiffanySolesteWhite = parseGemLot({
    title: "TIFFANY & CO.: DIAMOND AND COLOURED DIAMOND 'SOLESTE' RING",
    description:
      'The round brilliant-cut diamond weighing 10.56 carats, accented by similarly cut diamonds and diamonds of pink tint.\nAccompanied by a GIA report numbered 6224549214, dated 25 July 2022, stating that the 10.56-carat diamond is G colour, VVS2 clarity.\n蒂芬妮：10.56克拉G色VVS2淨度鑽石配彩色鑽石「SOLESTE」戒指',
  });
  assert.equal(bonhamsTiffanySolesteWhite.gem_category, null);
  assert.equal(bonhamsTiffanySolesteWhite.reject_reason, 'white_diamond_excluded');

  const bonhamsLightBlueNonFancy = parseGemLot({
    title: 'LIGHT BLUE DIAMOND AND COLOURED DIAMOND RING',
    description:
      'The rectangular brilliant-cut light blue diamond weighing 3.64 carats, framed by round brilliant-cut diamonds of pink tint.\nAccompanied by a GIA report numbered 644147747, dated 22 September 2022, stating that the 3.64-carat light blue diamond is natural, internally flawless.\n3.64克拉天然淡藍色內部無瑕鑽石配彩色鑽石戒指\nRemaining coloured diamonds have not been tested for natural colour.\n其餘彩色鑽石未經天然顏色測試',
  });
  assert.equal(bonhamsLightBlueNonFancy.gem_category, null);
  assert.equal(bonhamsLightBlueNonFancy.reject_reason, 'white_diamond_excluded');

  const bonhamsFaintPinkNonFancy = parseGemLot({
    title: 'FAINT PINK DIAMOND AND DIAMOND PENDANT NECKLACE',
    description:
      'Set with a kite-shaped step-cut faint pink diamond weighing 1.38 carats.\nAccompanied by a GIA report numbered 2387518084, dated 26 May 2021, stating that the 1.38-carat diamond is natural, Faint Pink colour, VVS1 clarity.\n1.38克拉天然淡粉紅色鑽石配彩色鑽石及鑽石吊墜項鏈\nRemaining coloured diamonds have not been tested for natural colour.',
  });
  assert.equal(bonhamsFaintPinkNonFancy.gem_category, null);
  assert.equal(bonhamsFaintPinkNonFancy.reject_reason, 'white_diamond_excluded');

  const bonhamsGraffRosetteWhite = parseGemLot({
    title: "GRAFF: A SAPPHIRE AND DIAMOND 'ROSETTE' RING, ENGLAND",
    description:
      'Of floral design, centering a round brilliant-cut diamond, accented by circular-cut sapphires and round brilliant-cut diamonds.\nAccompanied by GIA report no. 6191658810, dated 17 March 2017, stating the diamond, weighing 0.72 carat, is G color, VVS1 clarity.',
  });
  assert.equal(bonhamsGraffRosetteWhite.gem_category, null);
  assert.equal(bonhamsGraffRosetteWhite.reject_reason, 'white_diamond_excluded');

  const bonhamsVeryApproxAndWeighs = parseGemLot({
    title: 'A SAPPHIRE AND DIAMOND RING',
    description:
      'Set with a cushion-shaped sapphire very approximately 5.00 carats. Saleroom notice: the sapphire weighs 5.12 carats. Accompanied by SSEF report no. 111222 stating Ceylon origin.',
  });
  assert.equal(bonhamsVeryApproxAndWeighs.carat_weight, 5);
  const bonhamsWeighsOnly = parseGemLot({
    title: 'A RUBY RING',
    description: 'Saleroom notice: the ruby weighs 4.25 carats. Accompanied by GIA report no. 111222 stating Burma origin.',
  });
  assert.equal(bonhamsWeighsOnly.carat_weight, 4.25);

  // 28. 蘇富比實戰補強（#55）：flanked by a pair of diamonds 不誤判 pair、catalogue_note 專文不污染結構與重量、中文標題非 Fancy 淺粉鑽排除、序數詞/無 dated 逗號日期/雙日合寫/GRS 空格編號
  const sothebysFlankedPair = parseGemLot({
    title: 'RUBY AND DIAMOND RING',
    description:
      'Featuring an oval-shaped ruby, flanked by a pair of triangle-shaped diamonds, designed as a pair of intertwining feathers set with brilliant-cut diamonds. Ruby weighing 2.55 carats. SSEF report no. 140001, dated 28th January 2026.',
  });
  assert.equal(sothebysFlankedPair.setting_structure, 'single');
  assert.equal(sothebysFlankedPair.carat_weight, 2.55);
  assert.equal(sothebysFlankedPair.single_stone_carat, 2.55);
  assert.equal(sothebysFlankedPair.certificates[0]?.report_date, '2026-01-28');
  assert.equal(sothebysFlankedPair.certificates[0]?.report_year, 2026);

  const sothebysCatalogueNoteIsolation = parseGemLot({
    title: 'PARAÍBA TOURMALINE AND DIAMOND RING',
    description:
      'Set with a cushion-shaped Paraíba tourmaline weighing 7.52 carats. Accompanied by SSEF report no. 145555, 17 April 2024 stating Brazil origin.',
    catalogue_note:
      'Compare with a pair of rubies each over 5 carats sold in the same sale, and a remarkable 16.18-carat Paraíba ring sold in New York for a record price.',
  });
  assert.equal(sothebysCatalogueNoteIsolation.setting_structure, 'single');
  assert.equal(sothebysCatalogueNoteIsolation.carat_weight, 7.52);
  assert.equal(sothebysCatalogueNoteIsolation.single_stone_carat, 7.52);
  assert.equal(sothebysCatalogueNoteIsolation.certificates[0]?.report_date, '2024-04-17');

  const sothebysVeryLightPinkExcluded = parseGemLot({
    title: 'Pair of Coloured Diamond and Diamond Pendent Earrings | 彩色鑽石 配 鑽石 耳墜一對',
    description:
      'Set with four diamonds weighing 1.05, 1.02, 0.85 and 0.80 carats. GIA reports nos. 111111, 222222, 333333 and 444444, dated 18 and 11 March 2022, stating Very Light Pink, Light Pink and Faint Pink colour.',
  });
  assert.equal(sothebysVeryLightPinkExcluded.gem_category, null);
  assert.equal(sothebysVeryLightPinkExcluded.reject_reason, 'white_diamond_excluded');

  const sothebysDateFormats = extractCertificates(
    'AGL report no. 1139826, 17 April 2024; GIA report no. 2245134758, November 6, 2026; SSEF reports both 27 February 2026; Gübelin report no. 22010011, dated 18 and 11 March 2022; GRS report no. GRS 2025-041234, dated 2nd April 2025.'
  );
  assert.equal(sothebysDateFormats.find((c) => c.lab === 'AGL')?.report_date, '2024-04-17');
  assert.equal(sothebysDateFormats.find((c) => c.lab === 'GIA')?.report_date, '2026-11-06');
  assert.equal(sothebysDateFormats.find((c) => c.lab === 'SSEF')?.report_date, '2026-02-27');
  assert.equal(sothebysDateFormats.find((c) => c.lab === 'Gübelin')?.report_date, '2022-03-18');
  assert.equal(sothebysDateFormats.find((c) => c.lab === 'GRS')?.report_number, 'GRS2025-041234');
  assert.equal(sothebysDateFormats.find((c) => c.lab === 'GRS')?.report_date, '2025-04-02');

  // 29. 邦瀚斯（#58）與富藝斯（#60）實戰精修整合回歸測試
  // (a) 無 no. 直寫編號（GIA Report 2239367095 / GIA Sapphire Origin Report: 2215706503 / Reference no. 1226833262）、Gübelin Gem Passport、過期警告句不抓珠寶商序號
  const directAndPassportCerts = extractCertificates(
    'Accompanied by GIA Report 2239367095, dated August 13, 2024. ' +
      'ACCOMPANYING REPORTS: GIA Sapphire Origin Report: 2215706503, dated May 24, 2021; SSEF Gemstone Report: 120099, 17 December 2021; Gübelin Gem Passport no. 26095316, dated 12 March 2026. ' +
      'Please note that the GIA report is more than 20 years old and may require an update. Signed Cartier, numbered 67267.'
  );
  assert.ok(directAndPassportCerts.some((c) => c.lab === 'GIA' && c.report_number === '2239367095'));
  assert.ok(directAndPassportCerts.some((c) => c.lab === 'GIA' && c.report_number === '2215706503'));
  assert.ok(directAndPassportCerts.some((c) => c.lab === 'SSEF' && c.report_number === '120099'));
  assert.ok(directAndPassportCerts.some((c) => c.lab === 'Gübelin' && c.report_number === '26095316'));
  assert.ok(!directAndPassportCerts.some((c) => c.report_number === '67267'));

  // (b) 邦瀚斯 together weighing ... respectively（50.75ct 祖母綠項鍊 / 16.85ct 紅寶手鍊）
  const bonhamsTogetherEmeralds = parseGemLot({
    title: 'IMPORTANT EMERALD AND DIAMOND NECKLACE, CIRCA 1950',
    description:
      'The front suspending a gradating fringe of step-cut emeralds and marquise-cut diamonds; the emeralds and diamonds together weighing approximately 50.75 and 37.55 carats respectively.\nAccompanied by an AGL report numbered CS 85026, dated 24 September 2015, stating that the seven emeralds are natural, Colombian origin.',
  });
  assert.equal(bonhamsTogetherEmeralds.setting_structure, 'multi');
  assert.equal(bonhamsTogetherEmeralds.carat_weight, 50.75);

  const bonhamsTogetherRubies = parseGemLot({
    title: 'HARRY WINSTON: CLASSIC RUBY AND DIAMOND BRACELET, LATE 1950S',
    description:
      'Designed as two rows of twenty pear-shaped rubies and twenty marquise-cut diamonds, the rubies and diamonds together weighing approximately 16.85 and 15.00 carats respectively.\nAccompanied by a Lotus report numbered 3330-6444 stating the 20 rubies ranging from 1.23 to 0.46 carats are Burmese, unheated.',
  });
  assert.equal(bonhamsTogetherRubies.setting_structure, 'multi');
  assert.equal(bonhamsTogetherRubies.carat_weight, 16.85);

  // (c) 白鑽假陽性根除：color grade of K（人物介紹含 6.50ct blue diamond）、GIA U-V 配非白名單 GCS、彩寶標題但唯一證書僅白鑽 GIA
  const bonhamsBigBillWhite = parseGemLot({
    title: 'A PLATINUM AND DIAMOND RING, CIRCA 1920',
    description:
      'Centering a round diamond weighing 6.90 carats, flanked by baguette diamonds. Accompanied by GIA Report 2239367095, dated August 13, 2024, stating the center diamond weighing 6.90 carats as Natural with a color grade of K and a clarity grade of VS2.\nMaysie Thompson lost a 6.50 carat blue diamond ring in a 1930 theft.',
  });
  assert.equal(bonhamsBigBillWhite.gem_category, null);
  assert.equal(bonhamsBigBillWhite.reject_reason, 'white_diamond_excluded');

  const bonhamsGcsFancyWhite = parseGemLot({
    title: 'DIAMOND AND COLOURED DIAMOND NECKLACE',
    description:
      'Set with a brilliant-cut diamond of yellow tint, weighing 8.07 carats. Accompanied by a report from GIA stating that the diamond is U to V colour, VVS1 clarity. Report number 2221964239.\nAccompanied by a report from GCS stating that a sample of the diamonds of pink tint are natural, Fancy Purplish Pink colour.',
  });
  assert.equal(bonhamsGcsFancyWhite.gem_category, null);
  assert.equal(bonhamsGcsFancyWhite.reject_reason, 'white_diamond_excluded');

  const phillipsGraffRosetteRubyWhite = parseGemLot({
    title: "Pair of Ruby and Diamond Ear Pendants, 'Rosette'",
    description:
      'Each set with a brilliant-cut diamond weighing 0.70 carat, surrounded by circular-cut rubies and diamonds, signed Graff. Accompanied by two GIA reports no. 2217198060 and no. 1166556056, stating that the diamonds are F Colour, VS1 Clarity.',
  });
  assert.equal(phillipsGraffRosetteRubyWhite.gem_category, null);
  assert.equal(phillipsGraffRosetteRubyWhite.reject_reason, 'white_diamond_excluded');

  // (d) 頂級單主石項鍊（Centering an oval-shaped ruby ... graduated diamond necklace）與 181.61ct 裸石帕拉依巴必為 single
  const bonhamsSingleRubyNecklace = parseGemLot({
    title: 'A RUBY AND DIAMOND NECKLACE',
    description:
      'Centering an oval-shaped ruby, weighing 5.03 carats, within a surround of alternating baguette and round brilliant-cut diamonds, to a graduated diamond necklace of similar design; estimated total diamond weight 39.00 carats. Accompanied by AGL report no. 1157563 dated June 3, 2026 stating Classic Burma origin, no heat.',
  });
  assert.equal(bonhamsSingleRubyNecklace.setting_structure, 'single');
  assert.equal(bonhamsSingleRubyNecklace.carat_weight, 5.03);

  const bonhamsLuminaParaiba = parseGemLot({
    title: "'THE KAT FLORENCE LUMINA': AN IMPRESSIVE PARAÍBA-TYPE TOURMALINE",
    description:
      'An unmounted cushion-shaped Paraíba-type tourmaline weighing 181.61 carats. Accompanied by an AGL report numbered 8093045, dated 24 March 2025, stating that the 181.61-carat Paraíba-type tourmaline is natural, Bluish-green colour, of Mozambique origin.\nParaiba tourmalines are found in Brazil and Mozambique.',
  });
  assert.equal(bonhamsLuminaParaiba.gem_category, 'paraiba');
  assert.equal(bonhamsLuminaParaiba.setting_structure, 'single');
  assert.equal(bonhamsLuminaParaiba.carat_weight, 181.61);

  // (e) Toi et Moi 雙彩鑽加總（5.03 + 5.13 = 10.16ct）與 1 白鑽 + 1 彩鑽 Toi et Moi 鎖定彩鑽重（6.11ct / single）
  const bonhamsMouawadToi = parseGemLot({
    title: "MOUAWAD: DIAMOND AND COLOURED DIAMOND 'TOI ET MOI' RING",
    description:
      'The radiant-cut Fancy Intense Blue diamond, weighing 5.03 carats, obliquely-set with a radiant-cut Fancy Purple-Pink diamond, weighing 5.13 carats.\nAccompanied by a report from GIA stating that the diamond weighing 5.03 carats is natural Fancy Intense Blue colour, VVS2 clarity. Report number 7235268860.\nAccompanied by a report from GIA stating that the diamond weighing 5.13 carats is natural Fancy Purple-Pink colour, I1 clarity. Report number 2231269039.',
  });
  assert.equal(bonhamsMouawadToi.setting_structure, 'pair');
  assert.equal(bonhamsMouawadToi.carat_weight, 10.16);
  assert.equal(bonhamsMouawadToi.single_stone_carat, 5.08);
  assert.deepEqual(bonhamsMouawadToi.stone_weights_ct, [5.03, 5.13]);

  const bonhamsWhitePlusFancyToi = parseGemLot({
    title: "AN IMPRESSIVE DIAMOND 'TOI ET MOI' RING",
    description:
      'Of bypass design centering two stones, one near-colorless cushion-cut diamond, weighing 4.34 carats, and one cut-cornered rectangular-shaped Fancy Yellow diamond, weighing 6.11 carats.\nAccompanied by GIA report stating that the diamond, weighing 4.34 carats, is H color with SI1 clarity. Reference no. 1226833262.\nAccompanied by GIA report stating that the diamond, weighing 6.11 carats, is Fancy Yellow color with VS1 clarity. Reference no. 5221833253.',
  });
  assert.equal(bonhamsWhitePlusFancyToi.gem_category, 'colored_diamond');
  assert.equal(bonhamsWhitePlusFancyToi.setting_structure, 'single');
  assert.equal(bonhamsWhitePlusFancyToi.carat_weight, 6.11);
  assert.equal(bonhamsWhitePlusFancyToi.single_stone_carat, 6.11);
  assert.ok(bonhamsWhitePlusFancyToi.certificates.some((c) => c.report_number === '5221833253'));

  // (f) 點列式（•）配鑽不劫持主石重（含括號尺寸與 1.02carats 無空格寫法）
  const bonhamsBulletRing = parseGemLot({
    title: '18K BI-COLOR GOLD AND DIAMOND HEART DOUBLE HALO RING WITH COPY OF GIA REPORT',
    description:
      '• 18k white and rose gold\n• 1 heart shape diamond (5.88 x 6.21 x 3.78 mm) weighing 1.02carats\n• Numerous round diamonds weighing approxdimatly 0.29 carat total\n• Accompanied by copy of GIA report no.1395033627 stating the diamond is natural and is a Fancy Light Yellow-Green color, SI2 clarity.',
  });
  assert.equal(bonhamsBulletRing.gem_category, 'colored_diamond');
  assert.equal(bonhamsBulletRing.setting_structure, 'single');
  assert.equal(bonhamsBulletRing.carat_weight, 1.02);

  // (g) 富藝斯成對雙重變體（兩段各自描述、漏寫 carats、or 連接、each 後置）＋多石耳環歸 multi ＋ 處理詞組補強
  const phillipsPairTwoClauses = parseGemLot({
    title: 'Pair of ruby and diamond earrings',
    description:
      'One set with an oval ruby weighing 4.03 carats, the other with a cushion-shaped ruby weighing 4.11 carats. Accompanied by Gübelin report no. 26095303 stating Burma origin, no indications of heating.',
  });
  assert.equal(phillipsPairTwoClauses.setting_structure, 'pair');
  assert.equal(phillipsPairTwoClauses.carat_weight, 8.14);
  assert.deepEqual(phillipsPairTwoClauses.stone_weights_ct, [4.03, 4.11]);

  const phillipsPairNoCaratsAndOr = parseGemLot({
    title: 'Pair of sapphire and diamond ear clips',
    description:
      'Supporting a cushion-shaped sapphire weighing 4.31 and 5.63 respectively. Accompanied by SSEF report no. 147830 stating Ceylon origin, no heat.',
  });
  assert.equal(phillipsPairNoCaratsAndOr.carat_weight, 9.94);
  assert.deepEqual(phillipsPairNoCaratsAndOr.stone_weights_ct, [4.31, 5.63]);

  const phillipsPairOrWeights = parseGemLot({
    title: 'Pair of Ruby, Sapphire, Emerald and Diamond Earrings',
    description:
      'Each set with an oval ruby weighing 1.04 or 1.01 carats respectively, suspended from an oval emerald or sapphire. GRS report no. GRS2016-042909 stating Burma origin, no indication of thermal treatment.',
  });
  assert.equal(phillipsPairOrWeights.carat_weight, 2.05);
  assert.deepEqual(phillipsPairOrWeights.stone_weights_ct, [1.04, 1.01]);

  const phillipsPairEachTrailing = parseGemLot({
    title: 'Pair of Fancy Pink Diamond and Diamond Ear Pendants',
    description:
      'Each suspending an oval fancy pink diamond weighing 1.00 carat each. Accompanied by two GIA reports no. 2156539090 and no. 5136500657 stating Fancy Pink, natural colour.',
  });
  assert.equal(phillipsPairEachTrailing.setting_structure, 'pair');
  assert.equal(phillipsPairEachTrailing.carat_weight, 2);
  assert.equal(phillipsPairEachTrailing.single_stone_carat, 1);

  const phillipsMultiEarrings = parseGemLot({
    title: 'A Pair of Multi-Coloured Spinel and Diamond Earrings',
    description:
      '- Oval-shaped, cushion-shaped and circular-cut multicoloured spinels, 30.38 carats total. GIA Report: Burma, no indications of heating.',
  });
  assert.equal(phillipsMultiEarrings.setting_structure, 'multi');
  assert.equal(phillipsMultiEarrings.exclude_from_single_stats, true);
  assert.equal(phillipsMultiEarrings.carat_weight, 30.38);

  const phillipsMinorAmounts = parseGemLot({
    title: 'Emerald and Diamond Ring',
    description: 'Emerald weighing 2.58 carats. SSEF Gemstone Report: 120099: Colombia, minor amounts of oil in fissures.',
  });
  assert.equal(phillipsMinorAmounts.treatment, 'Minor Oil');

  const phillipsBerylliumAndNatural = parseGemLot({
    title: 'Ruby Ring',
    description: 'Ruby weighing 13.50 carats. GIA Report: 2235546560, has been Beryllium diffused.',
  });
  assert.equal(phillipsBerylliumAndNatural.treatment, 'Heated');

  const phillipsEvenNatural = parseGemLot({
    title: 'Fancy Brown Diamond Ring',
    description: 'Diamond, 1.00 ct. GIA Report: Fancy Brown, even (natural), VS2 clarity.',
  });
  assert.equal(phillipsEvenNatural.treatment, 'Natural Color');
});
