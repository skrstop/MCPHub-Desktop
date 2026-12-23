import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import tailwindcss from '@tailwindcss/vite';
// Import the package.json to get the version
import { readdirSync, readFileSync } from 'fs';

// locales 文件名必须是规范 BCP-47（如 pt-BR，不是 pt-br）——
// API 按仪表盘发送的精确文件名解析目录。
for (const file of readdirSync(path.resolve(import.meta.dirname, '../locales'))) {
  if (!file.endsWith('.json')) continue;
  const code = path.basename(file, '.json');
  // ⚠️ Intl.getCanonicalLocales 对**非法标签**（如 `pt br`、`zh_Hans`）直接抛 RangeError，
  // 不返回 undefined —— 不 try/catch 的话下面那行友好改名提示永远不会触发，构建只报 RangeError。
  let canonical: string | undefined;
  try {
    [canonical] = Intl.getCanonicalLocales(code);
  } catch {
    canonical = undefined;
  }
  if (canonical !== code) {
    throw new Error(`Rename locales/${file} to locales/${canonical ?? code}.json`);
  }
}

// Get version from tauri.conf.json (single source of truth)
const tauriConf = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../src-tauri/tauri.conf.json'), 'utf-8'));

// For runtime configuration, we'll always use relative paths
// BASE_PATH will be determined at runtime
const basePath = '';

// https://vitejs.dev/config/
export default defineConfig({
  base: './', // Always use relative paths for runtime configuration
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  define: {
    // Make package version available as global variable
    // BASE_PATH will be loaded at runtime
    'import.meta.env.PACKAGE_VERSION': JSON.stringify(tauriConf.version),
  },
  build: {
    sourcemap: false, // Enable source maps for production build
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined;
          }

          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/scheduler/') ||
            id.includes('/react-router/') ||
            id.includes('/@remix-run/')
          ) {
            return 'framework-vendor';
          }

          if (
            id.includes('/i18next/') ||
            id.includes('/react-i18next/') ||
            id.includes('/i18next-browser-languagedetector/')
          ) {
            return 'i18n-vendor';
          }

          if (id.includes('/lucide-react/')) {
            return 'icons-vendor';
          }

          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      [`${basePath}/api`]: {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      [`${basePath}/auth`]: {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      [`${basePath}/config`]: {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      [`${basePath}/public-config`]: {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
