// scripts/i18n-check.mjs — 用法: node scripts/i18n-check.mjs <lang> [--allow-missing]
import fs from 'node:fs';
const lang = process.argv[2];
const allowMissing = process.argv.includes('--allow-missing');
if (!lang) { console.error('usage: node scripts/i18n-check.mjs <lang> [--allow-missing]'); process.exit(1); }
const flat = (o, p = '', out = {}) => {
  for (const [k, v] of Object.entries(o)) {
    const kk = p ? p + '.' + k : k;
    // ⚠️ 与 i18n-reuse.mjs 同步修复：递归传 `kk`（非 `kk + '.'`），否则双点键 + 假绿。
    if (v && typeof v === 'object' && v !== null) flat(v, kk, out); else out[kk] = v;
  }
  return out;
};
const en = flat(JSON.parse(fs.readFileSync('locales/en.json', 'utf8')));
const tgt = flat(JSON.parse(fs.readFileSync('locales/' + lang + '.json', 'utf8')));
let fail = 0;
const missing = Object.keys(en).filter((k) => !(k in tgt));
const empty = Object.keys(tgt).filter((k) => tgt[k] === '');
const ph = (s) => (String(s).match(/{{.*?}}/g) || []).sort().join(',');
const badPh = Object.keys(en).filter((k) => k in tgt && ph(en[k]) !== ph(tgt[k]));
const SUF = ['_one', '_few', '_many', '_other'];
const badFam = new Set();
for (const k of Object.keys(en)) {
  for (const s of SUF) {
    if (k.endsWith(s)) {
      const base = k.slice(0, -s.length);
      // groups.risk_* 是动作分类标签而非复数族（任务卡 T7.1 步骤 7 例外条款），豁免族检查
      if (base === 'groups.risk') continue;
      for (const s2 of SUF) if (!((base + s2) in tgt)) badFam.add(base + s2);
    }
  }
}
for (const [name, arr] of [['missing', missing], ['empty', empty], ['placeholder mismatch', badPh], ['plural family missing', [...badFam]]]) {
  if (arr.length) {
    // --allow-missing：missing / plural family missing 属分批阶段的预期缺口，只打印不失败。
    const soft = allowMissing && (name === 'missing' || name === 'plural family missing');
    if (!soft) fail = 1;
    console.log((soft ? 'WARN ' : 'FAIL ') + name + ' (' + arr.length + '):');
    console.log(arr.slice(0, 20).join('\n')); if (arr.length > 20) console.log('...(截断)');
  }
}
console.log('en keys=' + Object.keys(en).length + ' ' + lang + ' keys=' + Object.keys(tgt).length + ' => ' + (fail ? 'FAIL' : 'PASS') + (allowMissing ? ' (--allow-missing)' : ''));
process.exit(fail);
