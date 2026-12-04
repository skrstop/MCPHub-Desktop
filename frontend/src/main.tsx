import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { BrandingProvider } from './contexts/BrandingContext';
import './index.css';
// Import the i18n configuration
import './i18n';
// Register optional dashboard extension modules before the app renders (origin #1658)
import './extensions/loadExtensions';
// Setup fetch interceptors
import './utils/setupInterceptors';
import { loadRuntimeConfig } from './utils/runtime';
import { installExternalLinkInterceptor } from './utils/externalLink';
import { initUiLanguageSync } from './utils/uiLanguageSync';

/** Remove the splash loading screen (index.html) with a fade-out animation */
function removeSplash() {
  const splash = document.getElementById('splash-loader');
  if (splash) {
    splash.classList.add('fade-out');
    setTimeout(() => splash.remove(), 350);
  }
}

/**
 * Production builds disable the webview context menu (right-click) so packaged
 * users don't get the browser's "Save image / Inspect / Back" menu over app
 * content. Dev keeps it for debugging. Implemented as a capture-phase
 * contextmenu listener so it wins over any component's own handler.
 */
function setupProductionContextMenuGuard() {
  // Vite 浏览器环境没有 process，必须用 import.meta.env（PROD=true 即打包 release）
  if (!import.meta.env.PROD) return;
  document.addEventListener(
    'contextmenu',
    (e) => {
      // Allow the native menu inside editable fields + the dev-rendered code/
      // snippet viewers where the user may legitimately want copy/paste.
      const target = e.target as HTMLElement | null;
      const editable =
        target &&
        (target.isContentEditable ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.closest('input,textarea,[contenteditable]'));
      if (editable) return;
      e.preventDefault();
    },
    { capture: true },
  );
}

// Load runtime configuration before starting the app
async function initializeApp() {
  try {
    console.log('Loading runtime configuration...');
    const config = await loadRuntimeConfig();
    console.log('Runtime configuration loaded:', config);

    // Store config in window object
    window.__MCPHUB_CONFIG__ = config;
    // Disable the right-click context menu in packaged builds (dev keeps it).
    setupProductionContextMenuGuard();
    // Route bare target="_blank" external links through the `open_external_url`
    // Tauri command (replaces the removed tauri-plugin-shell's interceptor).
    installExternalLinkInterceptor();
    // Persist the UI language (mcp.uiLanguage) so `mcp.toolLanguage: "auto"`
    // can follow it; also re-syncs on every language switch.
    initUiLanguageSync();
    // Start React app
    ReactDOM.createRoot(document.getElementById('root')!).render(
      // 注意：StrictMode 在 dev 下会把 setState updater 以不同 base 重放两次，
      // toggle 类 updater 会自我抵消导致更新丢失（实测踩坑，见 AGENTS.md）。
      // 桌面端开发不需要 StrictMode 的副作用检查，故不启用。
      <BrandingProvider>
        <App />
      </BrandingProvider>,
    );
  } catch (error) {
    console.error('Failed to initialize app:', error);

    // Fallback: start app with default config
    console.log('Starting app with default configuration...');
    window.__MCPHUB_CONFIG__ = {
      basePath: '',
      version: 'dev',
      name: 'mcphub',
    };

    ReactDOM.createRoot(document.getElementById('root')!).render(
      // 注意：StrictMode 在 dev 下会把 setState updater 以不同 base 重放两次，
      // toggle 类 updater 会自我抵消导致更新丢失（实测踩坑，见 AGENTS.md）。
      // 桌面端开发不需要 StrictMode 的副作用检查，故不启用。
      <BrandingProvider>
        <App />
      </BrandingProvider>,
    );
  }

  // Hide splash once React has mounted
  removeSplash();
}

// Initialize the app
initializeApp();