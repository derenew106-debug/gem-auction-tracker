/**
 * 補強 亞歷山大變石（變色組合）、帕拉伊巴碧璽（證書顏色）、祖母綠（GRS／商業色級與色調）
 * 直接從 data/all-auctions.json 原始圖錄／證書敘述萃取並回寫 site/data/gems/*.json（不破壞既有欄位順序）
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const allData = JSON.parse(fs.readFileSync(path.join(root, 'data/all-auctions.json'), 'utf8'));
const allRows = Array.isArray(allData) ? allData : (allData.records || allData.items || []);
const byId = new Map(allRows.map(r => [r.id, r]));

function titleCaseHue(raw) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\bcolour\b|\bcolor\b|\blight:?\b|\bin\b|\band\b|\bof\b|\bto\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, c => c.toUpperCase())
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function parseAlexandriteColor(raw, existingColor) {
  const desc = [raw?.title, raw?.subtitle, raw?.description].filter(Boolean).join('\n');
  // 1) "in daylight: X; in incandescent light: Y"
  const mDay = desc.match(/(?:in|by)\s+daylight[:\s]+([a-z][a-z\- ]{2,26}?)(?:\s+colou?r)?[,;\n\s]+(?:and\s+)?(?:in|by)\s+(?:incandescent|artificial)(?:\s+light)?[:\s]+([a-z][a-z\- ]{2,26}?)(?:\s+colou?r)?(?:[,.;\n]|$)/i);
  if (mDay) {
    const a = titleCaseHue(mDay[1]).replace(/Gray/g, 'Grey');
    const b = titleCaseHue(mDay[2]).replace(/Gray/g, 'Grey');
    if (a && b && /green|blue|yellow|olive/i.test(a) && /red|purple|violet|pink|brown|grey|magenta/i.test(b)) {
      return `${a} → ${b}`;
    }
  }
  // 2) "X changing to Y"
  const mChg = desc.match(/\b((?:(?:yellowish|bluish|greenish|grayish|greyish|brownish|purplish)[- ]+)?(?:green|blue)(?:[- ]?(?:green|blue))?)\s+(?:changing\s+(?:from\s+\w+\s+)?to|changes?\s+to)\s+((?:(?:purplish|reddish|pinkish|brownish|grayish|greyish)[- ]+)?(?:red|purple|violet|pink|brown|grey|gray|magenta)(?:[- ]?(?:red|purple|violet|pink|brown|grey|gray))?)\b/i);
  if (mChg) {
    const a = titleCaseHue(mChg[1]).replace(/Gray/g, 'Grey');
    const b = titleCaseHue(mChg[2]).replace(/Gray/g, 'Grey');
    if (a && b) return `${a} → ${b}`;
  }
  // 3) Check explicit existing color field
  if (existingColor === 'Color-Change Green to Purplish-Red') {
    return 'Green → Purplish-Red';
  }
  return 'Color-Change (Unspecified)';
}

function parseAlexandriteStrength(raw, existingDesc) {
  const desc = [raw?.title, raw?.subtitle, raw?.description].filter(Boolean).join('\n');
  if (/prominent\s*\(?90|degree\s+of\s+colou?r[- ]change[:\s]+prominent/i.test(desc)) return 'Prominent (90–100%)';
  if (/degree\s+of\s+colou?r[- ]change[:\s]+strong|strong\s+colou?r[- ]change/i.test(desc)) return 'Strong';
  if (/degree\s+of\s+colou?r[- ]change[:\s]+distinct|distinct\s+colou?r[- ]change/i.test(desc)) return 'Distinct';
  if (/degree\s+of\s+colou?r[- ]change[:\s]+moderate|moderate\s+colou?r[- ]change/i.test(desc)) return 'Moderate';
  if (/degree\s+of\s+colou?r[- ]change[:\s]+weak|slight\s+colou?r[- ]change/i.test(desc)) return 'Weak';
  return existingDesc || null;
}

function parseParaibaColor(raw, existingColor, existingTrade) {
  const desc = [raw?.title, raw?.subtitle, raw?.description].filter(Boolean).join('\n');
  // Preserve explicit GRS/high-value trade designations first
  if (existingTrade === 'GRS-type Paraiba' || /grs[- ]?type\s+para[ií]ba/i.test(desc)) return 'GRS-type Paraiba';
  if (existingTrade === 'Vibrant Sky Blue' || /vibrant\s+sky\s+blue/i.test(desc)) return 'Vibrant Sky Blue';
  if (/electric\s+blue/i.test(desc)) return 'Electric Blue';
  if (/neon\s+blue[- ]?green/i.test(desc) || existingTrade === 'Neon Blue-Green') return 'Neon Blue-Green';
  if (/vivid\s+green\b/i.test(desc) || existingColor === 'Vivid Green') return 'Vivid Green';
  if (/light\s+greenish[- ]?blue/i.test(desc)) return 'Light Greenish-Blue';
  if (/greenish[- ]?blue/i.test(desc)) return 'Greenish-Blue';
  if (/bluish[- ]?green/i.test(desc)) return 'Bluish-Green';
  if (/yellowish[- ]?green/i.test(desc)) return 'Yellowish-Green';
  if (/turquoise/i.test(desc)) return 'Turquoise';
  if (existingColor === 'Blue-Green') return 'Blue-Green';
  if (existingColor === 'Blue') return 'Blue';
  if (existingColor === 'Green') return 'Green';
  return existingColor || null;
}

function parseEmeraldColor(raw, existingColor, existingTrade) {
  const desc = [raw?.title, raw?.subtitle, raw?.description].filter(Boolean).join('\n');
  // Strip "old mine-cut diamond" style phrases before matching emerald trade grades
  const cleanDesc = desc.replace(/old\s+mine[- ]?(?:cut|shape|diamond|brilliant|european|pear)/gi, '');
  if (existingTrade === 'Muzo Green' || /muzo\s+green/i.test(cleanDesc)) return 'Muzo Green';
  if (/intense\s+to\s+vivid\s+green/i.test(cleanDesc)) return 'Intense to Vivid Green';
  if (existingTrade === 'Vivid Green' || /vivid\s+green/i.test(cleanDesc)) return 'Vivid Green';
  if (existingTrade === 'Vibrant Green' || /vibrant\s+green/i.test(cleanDesc)) return 'Vibrant Green';
  if (/\bold\s+mine\b/i.test(cleanDesc)) return 'Old Mine';
  if (/intense\s+green/i.test(cleanDesc)) return 'Intense Green';
  if (/slightly\s+bluish[- ]?green/i.test(cleanDesc)) return 'Slightly Bluish-Green';
  if (/bluish[- ]?green/i.test(cleanDesc)) return 'Bluish-Green';
  if (/yellowish[- ]?green/i.test(cleanDesc)) return 'Yellowish-Green';
  return 'Green';
}

const gemsDir = path.join(root, 'site/data/gems');
for (const prefix of ['alexandrite', 'paraiba', 'emerald']) {
  const files = fs.readdirSync(gemsDir).filter(f => f.startsWith(`${prefix}-`) && f.endsWith('.json')).sort();
  const counts = {};
  const strCounts = {};
  let total = 0;

  for (const fn of files) {
    const fp = path.join(gemsDir, fn);
    const data = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const cols = data.cols;
    const iId = cols.indexOf('id');
    const iColor = cols.indexOf('color');
    const iTrade = cols.indexOf('trade_color');
    const iDesc = cols.indexOf('color_desc');

    for (const row of data.rows) {
      const raw = byId.get(row[iId]);
      let newVal = row[iTrade];
      if (prefix === 'alexandrite') {
        newVal = parseAlexandriteColor(raw, row[iColor]);
        row[iDesc] = parseAlexandriteStrength(raw, row[iDesc]);
        strCounts[row[iDesc] || '(null)'] = (strCounts[row[iDesc] || '(null)'] || 0) + 1;
      } else if (prefix === 'paraiba') {
        newVal = parseParaibaColor(raw, row[iColor], row[iTrade]);
      } else if (prefix === 'emerald') {
        newVal = parseEmeraldColor(raw, row[iColor], row[iTrade]);
      }
      row[iTrade] = newVal;
      counts[newVal || '(null)'] = (counts[newVal || '(null)'] || 0) + 1;
      total++;
    }
    fs.writeFileSync(fp, JSON.stringify(data));
  }

  console.log(`\n=== ${prefix.toUpperCase()} (${total} rows updated across ${files.length} shards) ===`);
  for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(v).padStart(4)} | ${k}`);
  }
  if (prefix === 'alexandrite') {
    console.log('  [color_desc / 變色強度]:');
    for (const [k, v] of Object.entries(strCounts).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${String(v).padStart(4)} | ${k}`);
    }
  }
}
