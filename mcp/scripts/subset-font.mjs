// One-off: node scripts/subset-font.mjs after npm i --no-save subset-font. Cuts DejaVu Sans to the glyphs the charts print.
import subsetFont from 'subset-font';
import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf');
const chars = Array.from({length:95},(_,i)=>String.fromCharCode(32+i)).join('') + '−–—·×÷±≈≤≥→←↑↓σΔΘΓνδ%°…✓Δ$€';
const out = await subsetFont(src, chars, { targetFormat: 'truetype' });
writeFileSync(new URL('../assets/DejaVuSans-subset.ttf', import.meta.url), out);
console.log(out.length);
