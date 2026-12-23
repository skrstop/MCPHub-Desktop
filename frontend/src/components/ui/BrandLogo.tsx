import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useBranding } from '@/contexts/BrandingContext';

interface BrandingAssetData {
  mimeType: string;
  base64: string;
}

/**
 * 上游 #1840 BrandLogo.tsx 桌面适配：自定义品牌图经 Tauri 公共命令取字节
 * （data URL，sha256 作缓存键），未配置时回退默认 logo。
 */
export const BrandLogo: React.FC<{
  kind: 'logo' | 'favicon';
  fallbackSrc?: string;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
}> = ({ kind, fallbackSrc = '/assets/logo.png', alt = 'MCPHub Desktop', className, style }) => {
  const { brandingVersion } = useBranding();
  const [src, setSrc] = useState<string>(fallbackSrc);

  useEffect(() => {
    let cancelled = false;
    setSrc(fallbackSrc);
    void (async () => {
      try {
        const result = await invoke<{ success: boolean; data?: BrandingAssetData }>(
          'get_branding_asset_data',
          { kind },
        );
        if (!cancelled && result.success && result.data) {
          setSrc(`data:${result.data.mimeType};base64,${result.data.base64}`);
        }
      } catch {
        // 未配置 / 取失败 → 保持默认图
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, brandingVersion, fallbackSrc]);

  return <img src={src} alt={alt} className={className} style={style} />;
};

export default BrandLogo;
