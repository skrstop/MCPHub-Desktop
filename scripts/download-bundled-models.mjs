#!/usr/bin/env node
/**
 * Download model files for `bundle: true` sizes before `tauri build`.
 *
 * Model binaries are no longer tracked in git (LFS capacity/bandwidth limits),
 * so a fresh CI checkout only has each size's deploy.json. This script scans
 * the same model dirs as gen-model-resources.mjs and, for every size marked
 * `bundle: true` (legacy `default: true` honored), downloads the model file
 * into the size dir when it is not already present — so the tauri bundler
 * per-size glob picks up the real file and the installer ships a
 * working out-of-box model.
 *
 * Sources are tried in deploy.json `downloadUrls` order (enabled entries
 * only). ModelScope `?useModelScope=true&file=...` URLs are resolved to the
 * direct `/resolve/master/<file>` download URL. A `sha256` field, when
 * present, is verified after download.
 *
 * Skips sizes whose model file already exists (idempotent; local dev keeps
 * its files). Fails the build when a bundled model cannot be fetched.
 *
 * Output: model files written into src-tauri/runtimes/.../<family>/<size>/.
 * Run automatically by `npm run build` (see package.json).
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const kinds = [
  { kind: 'embedding', src: join('runtimes', 'rag', 'model', 'embedding') },
  { kind: 'decision', src: join('runtimes', 'decision', 'model') },
];

// ModelScope `?useModelScope=true&file=<path>` page URL → direct download URL.
// Non-modelscope URLs are returned unchanged.
function resolveSourceUrl(url) {
  const u = new URL(url);
  if (!/^(www\.)?modelscope\.cn$/.test(u.hostname)) return url;
  const file = u.searchParams.get('file');
  const revision = u.searchParams.get('revision') || 'master';
  if (!file || u.searchParams.get('useModelScope') !== 'true') return null;
  const m = u.pathname.match(/^\/models\/(.+)$/);
  if (!m) return null;
  return `https://modelscope.cn/models/${m[1]}/resolve/${revision}/${file}`;
}

async function downloadTo(url, dest) {
  const resp = await fetch(url, { redirect: 'follow' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  await pipeline(Readable.fromWeb(resp.body), createWriteStream(dest));
}

const sha256 = (p) =>
  createHash('sha256').update(readFileSync(p)).digest('hex');

let failures = 0;
for (const { kind, src: srcRel } of kinds) {
  const src = join(root, 'src-tauri', srcRel);
  let fams = [];
  try {
    fams = readdirSync(src);
  } catch {
    continue; // kind dir absent
  }
  for (const fam of fams) {
    const famPath = join(src, fam);
    if (!statSync(famPath).isDirectory()) continue;
    for (const size of readdirSync(famPath)) {
      const sizePath = join(famPath, size);
      if (!statSync(sizePath).isDirectory()) continue;
      let cfg;
      try {
        cfg = JSON.parse(readFileSync(join(sizePath, 'deploy.json'), 'utf-8'));
      } catch {
        continue;
      }
      if ((cfg.bundle ?? cfg.default) !== true) continue;
      // Already have a model file locally (local dev / re-run) → skip.
      const hasModel = readdirSync(sizePath).some((f) => f.endsWith('.gguf'));
      if (hasModel) {
        console.log(`[download-bundled-models] ${kind}/${fam}/${size}: model file present, skip`);
        continue;
      }
      const sources = Object.entries(cfg.downloadUrls ?? {})
        .filter(([, s]) => s?.enabled !== false)
        .map(([name, s]) => ({ name, url: resolveSourceUrl(s.url) }));
      let ok = false;
      for (const { name, url } of sources) {
        if (!url) continue;
        const dest = join(sizePath, 'model.gguf');
        try {
          console.log(`[download-bundled-models] ${kind}/${fam}/${size}: downloading via ${name} ...`);
          await downloadTo(url, dest);
          if (cfg.sha256 && sha256(dest) !== cfg.sha256) {
            throw new Error('sha256 mismatch');
          }
          const mb = (statSync(dest).size / 1024 / 1024).toFixed(1);
          console.log(`[download-bundled-models] ${kind}/${fam}/${size}: ok (${mb} MB via ${name})`);
          ok = true;
          break;
        } catch (e) {
          console.warn(`[download-bundled-models] ${kind}/${fam}/${size}: ${name} failed: ${e.message}`);
          try { unlinkSync(join(sizePath, 'model.gguf')); } catch {}
        }
      }
      if (!ok) {
        console.error(`[download-bundled-models] ERROR: bundled model ${kind}/${fam}/${size} could not be downloaded from any source`);
        failures++;
      }
    }
  }
}

if (failures > 0) process.exit(1);
