# 國際拍賣彩寶行情查詢網站（本機預覽版）

本目錄（`site/`）為純靜態 HTML / CSS / ES Module 網站，沿用「Medusa 暖白精品風」，**無框架依賴、無需 API Key、僅限本機預覽（請勿 `git push`）**。

---

## 1. 快速啟動本機預覽（Windows PowerShell 5.1）

因瀏覽器安全限制不允許 `file://` 直接 `fetch()` JSON 分片，請在專案目錄 `彩色寶石國際拍賣紀錄` 下執行以下任一方式啟動本機靜態伺服器：

### 方式 A：使用內建零相依 Node.js 靜態伺服器（推薦）
```powershell
cd "c:\Users\user\Desktop\大千AI百寶袋\鑑定 收購品處理系統.手錶價格追蹤 採購外出系統\彩色寶石國際拍賣紀錄"
node -e "const http=require('http'),fs=require('fs'),path=require('path');const root=path.resolve('site');const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg'};http.createServer((req,res)=>{const clean=decodeURIComponent((req.url||'/').split('?')[0]);const rel=clean==='/'?'index.html':clean.replace(/^\/+/,'');const full=path.resolve(root,rel);if(!full.startsWith(root)||!fs.existsSync(full)||fs.statSync(full).isDirectory()){res.writeHead(404);res.end('Not Found');return;}res.writeHead(200,{'Content-Type':mime[path.extname(full).toLowerCase()]||'application/octet-stream'});fs.createReadStream(full).pipe(res);}).listen(4173,'127.0.0.1',()=>console.log('Preview ready: http://127.0.0.1:4173'));"
```
啟動後，於瀏覽器開啟：**`http://127.0.0.1:4173`**

### 方式 B：使用 Python 內建伺服器
```powershell
cd "c:\Users\user\Desktop\大千AI百寶袋\鑑定 收購品處理系統.手錶價格追蹤 採購外出系統\彩色寶石國際拍賣紀錄\site"
python -m http.server 4173 --bind 127.0.0.1
```

### 方式 C：使用 `npx serve`
```powershell
cd "c:\Users\user\Desktop\大千AI百寶袋\鑑定 收購品處理系統.手錶價格追蹤 採購外出系統\彩色寶石國際拍賣紀錄"
npx serve site -l 4173
```

---

## 2. 其他拍賣行資料更新後如何刷新網站？

當其餘拍賣行（保利香港、邦瀚斯、富藝斯、蘇富比）完成爬取或補價並寫入 `data/raw/<house>/<year>.json` 後，只需依序執行兩行指令（PowerShell 5.1 使用 `;`）：

```powershell
cd "c:\Users\user\Desktop\大千AI百寶袋\鑑定 收購品處理系統.手錶價格追蹤 採購外出系統\彩色寶石國際拍賣紀錄"
node scripts/merge-and-validate.mjs; node scripts/build-site-data.mjs
```

1. `scripts/merge-and-validate.mjs`：合併所有 `data/raw/<house>/<year>.json`、去重、驗證並重算最新台幣單價，產出 `data/all-auctions.json` 與 `data/summary.json`。
2. `scripts/build-site-data.mjs`：自動切分高壓縮欄位表 JSON 分片至 `site/data/`，更新首頁 5×5 資料涵蓋矩陣、篩選選項與「已知限制」清單，重新整理瀏覽器即可生效。

---

## 3. 目錄架構與首屏效能設計

```text
site/
├── index.html          # 主頁面（Medusa 暖白精品風、手機優先、桌機表格雙視圖）
├── styles.css          # 獨立設計系統樣式（亮／暗色模式、按鈕 >= 46px、輸入框 16px）
├── app.js              # 原生 ES Module 前端邏輯（篩選、KPI、克拉級距、燈箱、Excel/CSV 匯出）
├── README.md           # 本說明文件
└── data/
    ├── manifest.json         # 全站中繼資訊、匯率、涵蓋矩陣、佣金表、篩選選項（~12 KB）
    ├── gems/<cat>-<n>.json   # 按 7 大寶石切塊（每片 <= 420 KB）之欄位表行情資料
    └── details/<cat>-<n>.json # 點開詳情 Modal 才按需載入之圖錄原文與多圖網址
```

- **首屏載入體積嚴格 < 1 MB**：首屏僅載入 `index.html` + `styles.css` + `app.js` + `manifest.json` + 預設「紅寶石」分片（合計約 400 KB）；切換其他寶石或點選「全部 7 大彩寶」時才按需載入並快取。
- **Excel 匯出與離線降級**：連網時透過免 API Key 之 SheetJS CDN 產生含「拍品行情明細」與「統計摘要」兩張工作表的 `.xlsx`；完全離線環境自動無縫降級為帶 UTF-8 BOM 的 Excel 相容 `.csv`。
