import React, { createContext, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getPublicConfig } from '../services/configService';

export interface BrandingAssetInfo {
  sha256: string;
  mimeType: string;
}

interface BrandingContextValue {
  dashboardName: string;
  dashboardTitle: string;
  setDashboardName: (name: string) => void;
  /** 上游 #1840：品牌资产元数据（null = 未配置，用默认图）。 */
  logo: BrandingAssetInfo | null;
  favicon: BrandingAssetInfo | null;
  /** 上传/删除后递增，驱动 BrandLogo 重新拉取。 */
  brandingVersion: number;
  refreshBranding: () => void;
}

const BrandingContext = createContext<BrandingContextValue | null>(null);

export const BrandingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useTranslation();
  const [dashboardName, setDashboardName] = useState('');
  const [logo, setLogo] = useState<BrandingAssetInfo | null>(null);
  const [favicon, setFavicon] = useState<BrandingAssetInfo | null>(null);
  const [brandingVersion, setBrandingVersion] = useState(0);
  const dashboardTitle = dashboardName || t('app.title');

  useEffect(() => {
    let active = true;
    void getPublicConfig().then((config) => {
      if (!active) return;
      setDashboardName(config.dashboardName?.trim() || '');
      setLogo(config.branding?.logo ?? null);
      setFavicon(config.branding?.favicon ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    // Reuse dashboardTitle so the fallback matches the in-app title (i18n
    // aware) — a hardcoded English string showed "MCPHub Dashboard" on the
    // window tab for non-English users with no custom name set.
    document.title = dashboardTitle || 'MCPHub Dashboard';
  }, [dashboardTitle]);

  // 上游 #1840：自定义 favicon 时替换浏览器标签图标（data URL 由
  // get_branding_asset_data 拉取）。
  useEffect(() => {
    let cancelled = false;
    if (!favicon) {
      return;
    }
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const result = await invoke<{ success: boolean; data?: { mimeType: string; base64: string } }>(
          'get_branding_asset_data',
          { kind: 'favicon' },
        );
        if (!cancelled && result.success && result.data) {
          let link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
          if (!link) {
            link = document.createElement('link');
            link.rel = 'icon';
            document.head.appendChild(link);
          }
          link.href = `data:${result.data.mimeType};base64,${result.data.base64}`;
        }
      } catch {
        // 保持默认 favicon
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [favicon]);

  const refreshBranding = () => setBrandingVersion((v) => v + 1);

  return (
    <BrandingContext.Provider
      value={{ dashboardName, dashboardTitle, setDashboardName, logo, favicon, brandingVersion, refreshBranding }}
    >
      {children}
    </BrandingContext.Provider>
  );
};

export const useBranding = () => {
  const context = useContext(BrandingContext);
  if (!context) throw new Error('useBranding must be used within a BrandingProvider');
  return context;
};
