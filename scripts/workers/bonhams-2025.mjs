/**
 * Bonhams（邦瀚斯）2025 年彩色寶石國際拍賣爬蟲
 * 輸出：data/raw/bonhams/2025.json、data/raw/bonhams/2025.meta.json
 */
import { scrapeBonhamsYear } from './bonhams-core.mjs';

const args = process.argv.slice(2);
const cacheArg = args.find((a) => a.startsWith('--cache='));
const cachePath = cacheArg ? cacheArg.slice('--cache='.length) : null;
const useCache = args.includes('--reparse');

await scrapeBonhamsYear(2025, { cachePath, useCache });
