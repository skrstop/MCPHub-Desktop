// scripts/i18n-reuse.mjs — 按键路径复用上游译文：A=值一致直接搬 B=校对 C=新译
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const [lang, sha] = process.argv.slice(2);
if (!lang || !sha) { console.error('usage: node scripts/i18n-reuse.mjs <lang> <upstreamSha>'); process.exit(1); }
const ORIGIN = '/Users/jphoebe/opt/code/IdeaProjects/github/mcphub-origin';
const flat = (o, p = '', out = {}) => {
  for (const [k, v] of Object.entries(o)) {
    const kk = p ? p + '.' + k : k;
    // ⚠️ 递归必须传 `kk`（不是 `kk + '.'`）：传 `kk + '.'` 会让子层再算
    // `p + '.' + k` → 所有嵌套键变双点（`nav..servers`），setPath 随即写出
    // `{"nav":{"":{…}}}` 空中间层；i18n-check.mjs 用同一个 flat 时会自洽假绿 PASS。
    if (v && typeof v === 'object' && v !== null) flat(v, kk, out); else out[kk] = v;
  }
  return out;
};
const den = flat(JSON.parse(fs.readFileSync('locales/en.json', 'utf8')));
const gitJson = (f) => JSON.parse(execFileSync('git', ['-C', ORIGIN, 'show', sha + ':locales/' + f], { encoding: 'utf8' }));
const uen = flat(gitJson('en.json'));
const utgt = flat(gitJson(lang + '.json'));
const A = {}, B = [], C = [];
for (const [k, v] of Object.entries(den)) {
  if (k in utgt) {
    if (uen[k] === v) A[k] = utgt[k]; else B.push({ key: k, desktop_en: v, upstream_en: uen[k], upstream_lang: utgt[k] });
  } else C.push({ key: k, en: v });
}
const setPath = (obj, key, val) => {
  const parts = key.split('.'); let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    // 空段 = flat 仍有双点 bug（`nav..servers`）→ 直接失败，别写出 `{"nav":{"":{…}}}`
    if (parts[i] === '') throw new Error('empty path segment in key: ' + key);
    cur = cur[parts[i]] ??= {};
  }
  cur[parts[parts.length - 1]] = val;
};
const out = {};
for (const [k, v] of Object.entries(A)) setPath(out, k, v);
for (const b of B) setPath(out, b.key, b.upstream_lang); // B=占位值，校对后才算完成
fs.writeFileSync('locales/' + lang + '.json', JSON.stringify(out, null, 2) + '\n');
console.log('A(直接搬)=' + Object.keys(A).length + ' B(校对)=' + B.length + ' C(新译)=' + C.length + ' total=' + Object.keys(den).length);
fs.mkdirSync('doc/i18n_work', { recursive: true });
fs.writeFileSync('doc/i18n_work/' + lang + '-B-proofread.json', JSON.stringify(B, null, 2));
const order = ['pages', 'settings', 'skills', 'users', 'server', 'groups', 'credentials', 'menu', 'accessUrl'];
const byDom = {}; const rest = [];
for (const c of C) { const d = c.key.split('.')[0]; if (order.includes(d)) (byDom[d] ??= []).push(c); else rest.push(c); }
const seq = [...order.flatMap((d) => byDom[d] ?? []), ...rest];
let batch = 1;
for (let i = 0; i < seq.length; i += 200) {
  fs.writeFileSync('doc/i18n_work/' + lang + '-batch' + batch + '.json', JSON.stringify(seq.slice(i, i + 200), null, 2));
  console.log('batch' + batch + ': ' + Math.min(200, seq.length - i) + ' keys'); batch++;
}
