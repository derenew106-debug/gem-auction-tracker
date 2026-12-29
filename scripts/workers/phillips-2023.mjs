/**
 * 富藝斯（Phillips）2023 年珠寶專場爬蟲
 * 執行：node scripts/workers/phillips-2023.mjs
 */
import { runPhillipsYear } from './phillips-common.mjs';

runPhillipsYear(2023).catch((err) => {
  console.error('[phillips-2023] 執行失敗：', err);
  process.exit(1);
});
