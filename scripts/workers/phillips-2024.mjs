/**
 * 富藝斯（Phillips）2024 年珠寶專場爬蟲
 * 執行：node scripts/workers/phillips-2024.mjs
 */
import { runPhillipsYear } from './phillips-common.mjs';

runPhillipsYear(2024).catch((err) => {
  console.error('[phillips-2024] 執行失敗：', err);
  process.exit(1);
});
