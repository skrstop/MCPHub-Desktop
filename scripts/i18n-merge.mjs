// scripts/i18n-merge.mjs — 用法: node scripts/i18n-merge.mjs <lang> <translated.json>
// <translated.json> = [{ "key": "pages.rag.title", "value": "…" }, …]（value 缺省时取 ru 译文字段名 `ru`/`pt`）
import fs from 'node:fs';
const [lang, file] = process.argv.slice(2);
if (!lang || !file) { console.error('usage: node scripts/i18n-merge.mjs <lang> <translated.json>'); process.exit(1); }
const target = 'locales/' + lang + '.json';
const doc = JSON.parse(fs.readFileSync(target, 'utf8'));
const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
const setPath = (obj, key, val) => {
  const parts = key.split('.'); let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    // ⚠️ 禁止创建空串中间层：flat 修复前会出现 `nav..servers` → 这里直接报错而不是写 `{"":{}}`
    if (parts[i] === '') throw new Error('empty path segment in key: ' + key);
    cur = cur[parts[i]] ??= {};
  }
  cur[parts[parts.length - 1]] = val;
};
let n = 0;
for (const r of rows) {
  const val = r.value ?? r.ru ?? r.pt ?? r[lang];
  if (typeof val !== 'string' || val === '') { console.error('SKIP empty/non-string: ' + r.key); continue; }
  setPath(doc, r.key, val); n++;
}
fs.writeFileSync(target, JSON.stringify(doc, null, 2) + '\n');
console.log('merged ' + n + ' keys into ' + target);
