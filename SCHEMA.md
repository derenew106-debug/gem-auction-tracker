# 彩色寶石國際拍賣紀錄 — 核心資料規格書（SCHEMA.md）

> **規格版本**：`1.0.0`  
> **適用對象**：5 大國際拍賣網站 × 5 年份（2022–2026，共 25 位年份爬蟲代理人）、合併驗證管線（`scripts/merge-and-validate.mjs`）與前端檢索儀表板。  
> **共用程式庫**：所有模組均採 Node.js ESM（`"type": "module"`），請統一匯入 `lib/schema.mjs`、`lib/fx.mjs`、`lib/commission.mjs`、`lib/gem-parser.mjs`。

---

## 1. 專案資料流架構

```text
25 位年份爬蟲代理人（5 拍賣行 × 2022..2026）
  │  各自呼叫 normalizeLotRecord(raw, fxRates)
  ▼
data/raw/<house>/<year>.json          （零衝突拍品標準陣列）
data/raw/<house>/<year>.meta.json     （該年份爬取統計與錯誤紀錄）
  │
  │  npm run fx     -> 更新 data/fx-rates.json（離線自動採用內建備援匯率）
  │  npm run merge  -> scripts/merge-and-validate.mjs（去重、驗證、重算最新台幣單價）
  ▼
data/all-auctions.json                （全站單一總表，供前端載入）
data/summary.json                     （各拍賣行、年份、7 大彩寶統計摘要）
```

---

## 2. 七大目標彩色寶石分類（`gem_category`）

僅收錄以下 **7 大目標彩色寶石**，其餘寶石與無色白鑽皆嚴格拒收：

| `gem_category` | 中文名稱（`gem_category_zh`） | 收錄範圍 | 嚴格排除項目 |
| --- | --- | --- | --- |
| `ruby` | 紅寶石 | 天然紅寶石（含鴿血紅、星光紅寶、配鑽紅寶珠寶） | 合成紅寶、鉛玻璃填充紅寶、非紅寶主石僅紅寶配石之品項 |
| `sapphire` | 藍寶石 | 天然藍寶石（含皇家藍、矢車菊藍、帕帕拉恰 Padparadscha、粉紅／黃／紫／星光／變色藍寶） | 合成藍寶、非藍寶主石之配石品項 |
| `alexandrite` | 亞歷山大變石 | 天然金綠寶石亞歷山大變石（Alexandrite） | 普通貓眼金綠寶石（Cat's Eye Chrysoberyl，無變石敘述）、合成變石 |
| `colored_diamond` | 彩色鑽石 | **僅收錄 Fancy Color 彩鑽**（Fancy Light / Fancy / Fancy Intense / Fancy Vivid / Fancy Deep / Fancy Dark；中文淡彩／彩／濃彩／豔彩／深彩／暗彩） | **嚴格排除 D–Z 無色／近無色／Faint／Very Light／Light 非 Fancy 白鑽**、實驗室培育鑽石（Lab-Grown） |
| `paraiba` | 帕拉依巴碧璽 | 含銅帕拉依巴碧璽（Paraíba / Cuprian / Copper-bearing Tourmaline，不限巴西或莫三比克／奈及利亞產地） | 一般非含銅碧璽（如紅碧璽 Rubellite、綠碧璽、藍碧璽 Indicolite） |
| `emerald` | 祖母綠 | 天然祖母綠（含穆佐綠、達碧茲祖母綠等） | 合成祖母綠、僅為「祖母綠形切工（Emerald-cut）」之他種寶石 |
| `spinel` | 尖晶石 | 天然尖晶石（含絕地武士 Jedi、熱粉紅、馬亨蓋、鈷藍尖晶等） | 合成尖晶石 |

### 主石與配石判定規則（防誤歸類）
1. **標題主石優先**：如 `Burmese Ruby and Diamond Ring` 或 `緬甸紅寶石配粉紅鑽戒指`，主石為 `ruby`，配石鑽石不應導致誤判為 `colored_diamond`。
2. **中文「配」字切分**：如 `天然翡翠配紅寶石吊墜`，主石為「翡翠」（非目標寶石），「配紅寶石」屬配石，必須拒收（`non_target_gem:jadeite`）。
3. **切工防誤判**：`emerald-cut` / `祖母綠形切工` 僅代表切工形狀，絕不可觸發 `emerald` 分類。
4. **白鑽嚴格攔截**：標題僅為 `Diamond Ring` 且內文標註 `D–Z color`（例如 `10.13ct K color SI2 clarity`）或 `Light Yellow`（無 `Fancy`）者，必回傳 `{ accepted: false, reason: "white_diamond_excluded" }`。

---

## 3. 雙重硬性收錄門檻

任何拍品必須同時通過以下兩項硬性條件，`normalizeLotRecord()` 才會回傳 `{ accepted: true, record }`：

### 門檻一：必須已成交
- `is_sold !== false`（且狀態文字不得為 `unsold` / `passed` / `bought in` / `withdrawn` / `流拍` / `撤拍`）。
- 必須有有效成交價格：`realized_price_orig > 0`（若僅有官網實值 `hammer_price_orig > 0`，模組會依當期佣金表正推補齊 `realized_price_orig`）。

### 門檻二：必須至少含一張 8 大國際鑑定證書
`certificates` 陣列長度必須 `>= 1`，且每張證書的 `lab` 必須屬於下列 **8 大標準機構代碼**（嚴格區分拼寫）：

| 標準代碼（`lab`） | 機構全名（英／中） | 備註與防誤判規則 |
| --- | --- | --- |
| `GIA` | Gemological Institute of America（美國寶石學院） | — |
| `SSEF` | Swiss Gemmological Institute（瑞士珠寶研究院） | 支援 Appendix Letter 附信偵測 |
| `Gübelin` | Gübelin Gem Lab（古柏林寶石鑑定所） | **注意**：標準代碼含變音符號 `ü`。另須區分「珠寶商簽名 `signed Gübelin`」與「鑑定證書 `Gübelin report / Gem Lab`」，單純簽名不得視為證書 |
| `AGL` | American Gemological Laboratories（美國寶石實驗室） | 支援 Prestige Report / JewelFolio 附信偵測 |
| `GRS` | GemResearch Swisslab（瑞士寶石研究實驗室） | 支援 Platinum Award / 編號年份自動萃取（如 `GRS2024-xxxxxx`） |
| `AIGS` | Asian Institute of Gemological Sciences（亞洲寶石學院） | — |
| `Lotus` | Lotus Gemology（蓮花寶石鑑定所） | 須具證書語境（`Lotus Gemology` / `Lotus Gold report` / `Lotus 證書`），避免將蓮花造型胸針誤認 |
| `CGL` | Central Gem Laboratory（日本中央寶石研究所） | — |

#### 附信標記（`has_appendix`）
凡提及 `Appendix`、`Appendix Letter`、`Appendices`、`Folio`、`JewelFolio`、`Gemmological Profile`、`Special Letter`、`Prestige Report`、`Information Sheet`、`Gold Report`、`Platinum Award`、`附信`、`特別信函`、`評級信`、`專刊` 者，對應證書與拍品頂層皆標記 `has_appendix: true`。

---

## 4. 珠寶結構（`setting_structure`）與單主石均價防污染規則

| `setting_structure` | 定義 | `carat_weight` | `single_stone_carat` | `exclude_from_single_stats` | 說明 |
| --- | --- | --- | --- | --- | --- |
| `single` | 單主石（戒指、單主石吊墜／胸針、裸石） | 單主石克拉重 | 同 `carat_weight` | `false` | 納入單主石每克拉均價統計 |
| `pair` | 成對耳環／耳夾／袖扣／雙主石（Toi et Moi）戒指 | 兩顆主石總重（如 `3.12 + 3.08 = 6.20`） | 單顆平均重（如 `3.10`）；個別重記於 `stone_weights_ct: [3.12, 3.08]` | `false` | `price_per_carat_*_twd` 以總重計算；前端可依 `single_stone_carat` 分級比價 |
| `multi` | 多顆套鍊、手鍊、排戒、珠寶套組（Parure / Suite）、冠冕 | 全部主石總重 | `null` | **`true`** | **強制不混入單主石每克拉均價與中位數計算**（`summary.json` 自動排除） |

---

## 5. 完整標準 JSON 欄位定義

以下為 `normalizeLotRecord()` 產出並存於 `data/raw/<house>/<year>.json` 與 `data/all-auctions.json` 中每一筆拍品的標準結構：

| 欄位名稱 | 型別 | 必填 | 說明與枚舉值 |
| --- | --- | --- | --- |
| `id` | `string` | 是 | 唯一識別碼，格式 `<house>_<year>_<sale>_lot-<num>` |
| `auction_house` | `string` | 是 | `'christies' \| 'sothebys' \| 'phillips' \| 'bonhams' \| 'polyhk'` |
| `auction_house_name` | `string` | 是 | 顯示名稱：`"Christie's"`, `"Sotheby's"`, `"Phillips"`, `"Bonhams"`, `"保利香港"` |
| `auction_year` | `number` | 是 | 拍賣年份整數（`2022`–`2026`） |
| `sale_id` | `string \| null` | 否 | 拍賣會場次 ID |
| `sale_title` | `string \| null` | 否 | 拍賣會場次名稱（如 `"Magnificent Jewels"`） |
| `sale_location` | `string \| null` | 否 | 拍賣地點（`Geneva` / `Hong Kong` / `New York` / `London` / `Paris` 等） |
| `sale_date` | `string` | 是 | 拍賣日期 ISO 格式 `YYYY-MM-DD`（決定適用買家佣金費率表） |
| `lot_number` | `string \| null` | 建議必填 | 拍品編號字串（保留字母如 `"128A"`） |
| `title` | `string` | 是 | 拍品原始標題 |
| `subtitle` | `string \| null` | 否 | 拍品副標（常見品牌或專名） |
| `description` | `string` | 是 | 拍品完整圖錄敘述（英文或繁體中文） |
| `gem_category` | `string` | 是 | 7 大分類代碼之一（見第 2 節） |
| `gem_category_zh` | `string` | 是 | 7 大分類繁體中文名稱 |
| `setting_structure` | `string` | 是 | `'single' \| 'pair' \| 'multi'` |
| `exclude_from_single_stats` | `boolean` | 是 | `multi` 為 `true`，其餘為 `false` |
| `jewelry_type` | `string \| null` | 否 | `'Ring' \| 'Earrings' \| 'Necklace' \| 'Pendant' \| 'Bracelet' \| 'Brooch' \| 'Suite / Parure' \| 'Tiara / Diadem' \| 'Cufflinks' \| 'Loose Stone'` |
| `carat_weight` | `number \| null` | 建議必填 | 主石總克拉重（取至小數點後兩位） |
| `single_stone_carat` | `number \| null` | 否 | 單顆主石克拉重（`single` 等於 `carat_weight`、`pair` 為單顆重、`multi` 為 `null`） |
| `stone_weights_ct` | `number[]` | 是 | 個別主石重量陣列（例如 `[3.12, 3.08]` 或 `[16.4]`） |
| `cut_shape` | `string \| null` | 否 | `'Cushion' \| 'Oval' \| 'Emerald Cut' \| 'Radiant' \| 'Asscher' \| 'Pear' \| 'Round' \| 'Heart' \| 'Marquise' \| 'Princess / Square' \| 'Sugar-loaf Cabochon' \| 'Cabochon' \| 'Briolette' \| 'Bead' \| 'Carved' \| 'Trillion'` |
| `color` | `string \| null` | 否 | 顏色描述（彩鑽則同 `diamond_color_grade`） |
| `trade_color` | `string \| null` | 否 | 商業色級：`"Pigeon's Blood"`（鴿血紅）、`"Royal Blue"`（皇家藍）、`"Cornflower Blue"`（矢車菊藍）、`"Padparadscha"`（帕帕拉恰）、`"Muzo Green"`（穆佐綠）、`"Neon Blue-Green"`（霓虹藍綠）、`"Jedi"`（絕地武士）、`"Cobalt Blue"`（鈷藍）、`"Hot Pink"`（熱粉紅） |
| `diamond_color_grade` | `string \| null` | 彩鑽選填 | 彩鑽色級（如 `"Fancy Vivid Pink"`, `"Fancy Intense Purplish-Pink"`, `"Fancy Deep Blue"`） |
| `diamond_clarity` | `string \| null` | 彩鑽選填 | GIA 淨度：`FL`, `IF`, `VVS1`, `VVS2`, `VS1`, `VS2`, `SI1`, `SI2`, `I1`, `I2`, `I3` |
| `diamond_type` | `string \| null` | 彩鑽選填 | 鑽石型態：`Type IIa`, `Type IIb`, `Type Ia`, `Type Ib`, `Type IaA`, `Type IaB` |
| `origin` | `string \| null` | 否 | 標準產地：`"Burma (Mogok)"`, `"Burma"`, `"Mozambique"`, `"Kashmir"`, `"Sri Lanka"`, `"Madagascar"`, `"Colombia"`, `"Zambia"`, `"Brazil"`, `"Tanzania"`, `"Russia"`, `"Tajikistan"`, `"Vietnam"`, `"Afghanistan"`, `"Ethiopia"`, `"Thailand"`, `"Cambodia"`, `"Nigeria"`, `"Australia"`, `"India"` |
| `origin_detail` | `string \| null` | 否 | 細部礦區（如 `"Mogok"`, `"Muzo"`, `"Chivor"`, `"Mahenge"`, `"Montepuez"`, `"Argyle"`, `"Golconda"`） |
| `treatment` | `string \| null` | 否 | `"No Heat"`, `"Heated"`, `"No Oil"`, `"Insignificant Oil"`, `"Minor Oil"`, `"Moderate Oil"`, `"Significant Oil"`, `"Natural Color"`, `"Treated Color"` |
| `treatment_zh` | `string \| null` | 否 | `"無燒"`, `"加熱"`, `"無油"`, `"極微油"`, `"微油"`, `"中油"`, `"重油"`, `"天然色"`, `"優化改色"` |
| `certificates` | `Certificate[]` | 是（長度 >= 1） | 證書物件陣列：`{ lab, report_number, report_date, report_year, has_appendix, appendix_type }` |
| `certificate_labs` | `string[]` | 是（長度 >= 1） | 去重後的 8 大機構名稱陣列（如 `["SSEF", "Gübelin"]`） |
| `has_appendix` | `boolean` | 是 | 是否附帶任何 Appendix / Folio / Special Letter / 附信 |
| `brand_signed` | `string \| null` | 否 | 大牌簽名（如 `"Cartier"`, `"Van Cleef & Arpels"`, `"Harry Winston"`, `"Bulgari"`, `"Graff"`, `"Tiffany & Co."`, `"Chopard"`, `"Boucheron"`, `"Chaumet"`, `"JAR"`, `"Moussaieff"`, `"David Webb"`, `"Buccellati"`, `"Piaget"`, `"Wallace Chan"`, `"Cindy Chao"` 等） |
| `is_branded` | `boolean` | 是 | 是否具大牌簽名（`brand_signed !== null`） |
| `currency` | `string` | 是 | ISO 三碼幣別：`USD` / `HKD` / `CHF` / `GBP` / `EUR` / `JPY` |
| `estimate_low_orig` | `number \| null` | 否 | 原幣估價低標（整數） |
| `estimate_high_orig` | `number \| null` | 否 | 原幣估價高標（整數） |
| `hammer_price_orig` | `number` | 是（> 0） | 原幣落槌價（整數，無買家佣金） |
| `realized_price_orig` | `number` | 是（> 0） | 原幣成交價（整數，含買家佣金） |
| `buyer_premium_orig` | `number` | 是（>= 0） | 原幣買家佣金金額（`realized - hammer`） |
| `hammer_price_source` | `string` | 是 | `'reported'`（官網實值落槌價，如 Bonhams / Sotheby's）或 `'estimated_from_realized'`（依當期累進階梯精準反推） |
| `commission_schedule` | `string` | 是 | 套用的買家佣金費率時期代碼（如 `"sothebys:2024-05-20..2025-02-16"`） |
| `fx_rate_to_twd` | `number` | 是 | 換算當下 1 單位原幣兌新台幣匯率 |
| `fx_updated_at` | `string` | 是 | 匯率更新時間 ISO 字串 |
| `estimate_low_twd` | `number \| null` | 否 | 新台幣估價低標（整數） |
| `estimate_high_twd` | `number \| null` | 否 | 新台幣估價高標（整數） |
| `hammer_price_twd` | `number` | 是（> 0） | 新台幣落槌價（整數） |
| `realized_price_twd` | `number` | 是（> 0） | 新台幣含佣成交價（整數） |
| `price_per_carat_hammer_twd` | `number \| null` | 有克拉時必填 | 每克拉新台幣落槌單價（`Math.round(hammer_price_twd / carat_weight)`） |
| `price_per_carat_realized_twd` | `number \| null` | 有克拉時必填 | 每克拉新台幣含佣單價（`Math.round(realized_price_twd / carat_weight)`） |
| `price_per_carat_hammer_orig` | `number \| null` | 否 | 每克拉原幣落槌單價 |
| `price_per_carat_realized_orig` | `number \| null` | 否 | 每克拉原幣含佣單價 |
| `image_url` | `string \| null` | 強烈建議 | 主圖公開 URL |
| `image_urls` | `string[]` | 是 | 多圖 URL 陣列（無圖時為 `[]`） |
| `lot_url` | `string \| null` | 正式爬蟲必填 | 拍賣行官方原拍品詳情頁 URL（`https://...`） |
| `scraped_at` | `string` | 是 | 爬取時間 ISO-8601 時間戳 |

---

## 6. 五大拍賣行 2022–2026 累進買家佣金表（`lib/commission.mjs`）

`calcRealizedFromHammer(house, date, currency, hammer)` 與 `estimateHammerFromRealized(house, date, currency, realized)` 嚴格實作分段累進線性函數與解析精準反解，所有拍賣行 × 時期 × 幣別 × 多階梯金額之正反推誤差均小於 1（整數落槌價正推再反推誤差恆為 `0`）。

| 拍賣行（`house`） | 生效期間 | 累進費率 | 門檻摘要（USD / HKD / CHF / GBP / EUR） |
| --- | --- | --- | --- |
| `sothebys` | `2022-01-01` ~ `2024-05-19` | `26% / 20% / 13.9%` | USD 1M/4.5M · HKD 8M/35M · CHF 1M/4.5M · GBP 800k/3.8M · EUR 900k/4M |
| `sothebys` | `2024-05-20` ~ `2025-02-16` | `20% / 10%`（簡化期） | USD 6M · HKD 48M · CHF 5.5M · GBP 5M · EUR 5.5M |
| `sothebys` | `2025-02-17` ~ `2026-02-12` | `27% / 22% / 15%` | USD 1M/8M · HKD 8M/60M · CHF 900k/7M · GBP 800k/6M · EUR 900k/7M |
| `sothebys` | `2026-02-13` 起 | `28% / 22% / 15%` | USD 2M/8M · HKD 15M/60M · CHF 1.6M/7M · GBP 1.5M/6M · EUR 1.75M/7M |
| `christies` | `2022-01-01` ~ `2026-08-31` | `26% / 21% / 15%` | USD 1M/6M · HKD 8M/50M · CHF 1M/6M · GBP 800k/4.5M · EUR 900k/5M |
| `christies` | `2026-09-01` 起 | `28% / 22% / 15%` | USD 2M/8M · HKD 15M/60M · CHF 1.6M/7M · GBP 1.5M/6M · EUR 1.75M/7M |
| `phillips` | `2022-01-01` ~ `2026-04-11` | `27% / 21% / 14.5%` | USD 1M/6M · HKD 7.5M/50M · CHF 1M/6M · GBP 800k/4.5M · EUR 900k/5M |
| `phillips` | `2026-04-12` 起 | `29% / 22% / 15%` | USD 1.5M/6M · HKD 12M/50M · CHF 1.35M/6M · GBP 1.2M/4.5M · EUR 1.4M/5M |
| `bonhams` | `2022-01-01` ~ `2026-09-30` | `28% / 27% / 21% / 14.5%` | USD 50k/1M/6M · HKD 400k/7.5M/50M · CHF 50k/1M/6M · GBP 40k/800k/4.5M · EUR 50k/900k/5M |
| `bonhams` | `2026-10-01` 起 | `30% / 28% / 25% / 21% / 14%` | USD 50k/250k/1M/6M · HKD 400k/2M/7.5M/50M · CHF 50k/250k/1M/6M · GBP 40k/200k/800k/4.5M · EUR 50k/225k/900k/5M |
| `polyhk` | `2022-01-01` 起（全期） | `20%`（單一固定費率） | 全金額固定 20% |

> 若官網已公布實值落槌價（如 Bonhams、部分 Sotheby's 場次），請將數值填入 `hammer_price_orig`，系統將優先採用實值並標記 `hammer_price_source: "reported"`。

---

## 7. 25 位爬蟲代理人零衝突輸出路徑與呼叫規範

為讓 5 大拍賣行 × 5 年份（共 25 位年份爬蟲代理人）完全平行執行且**絕對零檔案寫入衝突**，每位代理人**只允許寫入自己專屬的 2 個檔案**：

- **拍品資料檔**：`data/raw/<house>/<year>.json`
- **爬取詮釋檔**：`data/raw/<house>/<year>.meta.json`

其中：
- `<house>` ∈ `christies` | `sothebys` | `phillips` | `bonhams` | `polyhk`
- `<year>` ∈ `2022` | `2023` | `2024` | `2025` | `2026`

### `<year>.json` 格式
直接儲存通過 `normalizeLotRecord()` 的標準紀錄陣列（`Record[]`）：
```json
[
  {
    "id": "phillips_2024_ch060124_lot-128",
    "auction_house": "phillips",
    "auction_year": 2024,
    "sale_date": "2024-05-13",
    "gem_category": "sapphire",
    "...": "..."
  }
]
```

### `<year>.meta.json` 標準格式
```json
{
  "house": "phillips",
  "year": 2024,
  "started_at": "2026-12-28T03:30:00.000Z",
  "finished_at": "2026-12-28T03:34:12.000Z",
  "status": "completed",
  "sales_scanned": 4,
  "raw_lots_fetched": 412,
  "accepted_count": 38,
  "rejected_count": 374,
  "rejection_reasons": {
    "white_diamond_excluded": 162,
    "no_approved_certificate": 98,
    "non_target_gem:jadeite": 44,
    "unsold": 70
  },
  "errors": []
}
```

### 爬蟲代理人標準呼叫範例（Node.js ESM）
```js
import fs from 'node:fs';
import path from 'node:path';
import { loadFxRates } from '../../lib/fx.mjs';
import { normalizeLotRecord } from '../../lib/schema.mjs';

const house = 'phillips';
const year = 2024;
const fxRates = loadFxRates();

const accepted = [];
const rejectionReasons = {};
let rejectedCount = 0;

for (const rawLot of scrapedLots) {
  const res = normalizeLotRecord(
    {
      auction_house: house,
      sale_id: rawLot.saleId,
      sale_title: rawLot.saleTitle,
      sale_location: rawLot.location,
      sale_date: rawLot.saleDate,        // 'YYYY-MM-DD'
      lot_number: rawLot.lotNumber,
      lot_url: rawLot.lotUrl,            // 必填 https://...
      image_url: rawLot.imageUrl,
      image_urls: rawLot.imageUrls,
      title: rawLot.title,
      subtitle: rawLot.subtitle,
      description: rawLot.description,
      catalogue_note: rawLot.catalogueNote,
      currency: rawLot.currency,         // 'USD' | 'HKD' | 'CHF' | 'GBP' | 'EUR'
      estimate_low_orig: rawLot.estimateLow,
      estimate_high_orig: rawLot.estimateHigh,
      hammer_price_orig: rawLot.hammerPrice ?? null,
      realized_price_orig: rawLot.realizedPrice ?? null,
      is_sold: rawLot.isSold,
    },
    fxRates,
    { requireUrl: true }
  );

  if (res.accepted) {
    accepted.push(res.record);
  } else {
    rejectedCount += 1;
    rejectionReasons[res.reason] = (rejectionReasons[res.reason] || 0) + 1;
  }
}

const outDir = path.resolve('data', 'raw', house);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, `${year}.json`), `${JSON.stringify(accepted, null, 2)}\n`, 'utf8');
fs.writeFileSync(
  path.join(outDir, `${year}.meta.json`),
  `${JSON.stringify({ house, year, status: 'completed', accepted_count: accepted.length, rejected_count: rejectedCount, rejection_reasons: rejectionReasons, finished_at: new Date().toISOString() }, null, 2)}\n`,
  'utf8'
);
```

---

## 8. 常用維護指令（Windows PowerShell 5.1）

```powershell
# 執行核心單元測試
npm test

# 更新即時匯率至 data/fx-rates.json（無外網自動退回備援匯率）
npm run fx

# 合併 data/raw/<house>/<year>.json 並輸出 data/all-auctions.json 與 data/summary.json
npm run merge
```
