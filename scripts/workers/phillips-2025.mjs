/**
 * 富藝斯（Phillips）2025 年珠寶專場爬蟲
 * 執行：node scripts/workers/phillips-2025.mjs
 */
import { runPhillipsYear } from './phillips-common.mjs';

runPhillipsYear(2025).catch((err) => {
  console.error('[phillips-2025] 執行失敗：', err);
  process.exit(1);
});
