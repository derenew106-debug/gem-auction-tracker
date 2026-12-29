/**
 * 富藝斯（Phillips）2022 年珠寶專場爬蟲
 * 執行：node scripts/workers/phillips-2022.mjs
 */
import { runPhillipsYear } from './phillips-common.mjs';

runPhillipsYear(2022).catch((err) => {
  console.error('[phillips-2022] 執行失敗：', err);
  process.exit(1);
});
