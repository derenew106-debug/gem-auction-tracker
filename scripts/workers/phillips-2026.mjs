/**
 * 富藝斯（Phillips）2026 年珠寶專場爬蟲
 * 執行：node scripts/workers/phillips-2026.mjs
 */
import { runPhillipsYear } from './phillips-common.mjs';

runPhillipsYear(2026).catch((err) => {
  console.error('[phillips-2026] 執行失敗：', err);
  process.exit(1);
});
