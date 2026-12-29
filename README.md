# 彩色寶石國際拍賣紀錄（2022–2026）

本專案完整收錄五大國際拍賣行（**Christie's 佳士得、Sotheby's 蘇富比、Phillips 富藝斯、Bonhams 邦瀚斯、保利香港**）2022–2026 年共 **9,632 件**已成交、且具備 **8 大國際證書**（GIA / SSEF / Gübelin / AGL / GRS / AIGS / Lotus / CGL）之 7 大彩色寶石紀錄，並內建純靜態「Medusa 暖白精品風」行情查詢網站。

---

## 收錄範圍

- **7 大彩寶**：紅寶石、藍寶石、亞歷山大變石、彩色鑽石（排除 D–Z 白鑽）、帕拉依巴碧璽、祖母綠、尖晶石
- **關鍵欄位**：顏色／商業色名、克拉數、結構（`single` / `pair` / `multi`）、產地、優化處理、國際證書明細與 Appendix 附信、大牌簽名、原幣落槌價、原幣成交價（含佣）、台幣落槌價、台幣成交價（含佣）、每克拉台幣落槌價／成交價、主圖與拍賣行原頁連結
- **五大拍賣行件數（驗收 0 錯誤、0 重複）**：
  - Christie's 佳士得：**3,161 件**
  - Sotheby's 蘇富比：**2,997 件**
  - Bonhams 邦瀚斯：**2,133 件**（100% 官網實值落槌價）
  - Phillips 富藝斯：**1,088 件**
  - 保利香港：**253 件**（100% 官網實值落槌價）

---

## 快速啟動查詢網站

瀏覽器安全性禁止直接以 `file://` 開啟 JSON 分片，請使用內建零相依 Node.js 伺服器預覽（詳見 [site/README.md](site/README.md)）：

```powershell
cd "彩色寶石國際拍賣紀錄"
node -e "const http=require('http'),fs=require('fs'),path=require('path');const root=path.resolve('site');const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg'};http.createServer((req,res)=>{const clean=decodeURIComponent((req.url||'/').split('?')[0]);const rel=clean==='/'?'index.html':clean.replace(/^\/+/,'');const full=path.resolve(root,rel);if(!full.startsWith(root)||!fs.existsSync(full)||fs.statSync(full).isDirectory()){res.writeHead(404);res.end('Not Found');return;}res.writeHead(200,{'Content-Type':mime[path.extname(full).toLowerCase()]||'application/octet-stream'});fs.createReadStream(full).pipe(res);}).listen(4173,'127.0.0.1',()=>console.log('READY http://127.0.0.1:4173'));"
```

啟動後於瀏覽器開啟：**`http://127.0.0.1:4173`**

---

## 常用維護指令

```powershell
# 執行核心單元測試（佣金反推、匯率、寶石解析、Schema）
node --test tests/core.test.mjs

# 更新最新匯率至 data/fx-rates.json
node lib/fx.mjs --update

# 合併原始資料並重建網站靜態分片
node scripts/merge-and-validate.mjs; node scripts/build-site-data.mjs
```

---

## 文件索引

- 資料欄位規格：[SCHEMA.md](SCHEMA.md)
- 查詢網站說明：[site/README.md](site/README.md)
- 佣金累進階梯引擎：[lib/commission.mjs](lib/commission.mjs)
- 對應全域 Skill：`gem-auction-tracker`
