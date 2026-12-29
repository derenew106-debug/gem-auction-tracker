/**
 * 蘇富比（Sotheby's）2026 年彩色寶石拍賣爬蟲入口
 * 支援一般抓取與登入補價模式（--hydrate-prices [--cookie-file <path>]）
 */
import { parseCliArgs, runSothebysYear } from './sothebys-core.mjs';

const opts = parseCliArgs();
await runSothebysYear(2026, opts);
