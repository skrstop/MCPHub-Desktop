import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { useBranding } from '@/contexts/BrandingContext';
import { useToast } from '@/contexts/ToastContext';
import BrandLogo from '@/components/ui/BrandLogo';

interface UploadResult {
  success: boolean;
  data?: { sha256: string };
  message?: string;
}

/**
 * 上游 #1840 BrandingAssetsControl 桌面适配：logo/favicon 上传（base64 经
 * Tauri 命令）+ 重置。校验在 Rust 侧（branding_image），错误消息原样透出。
 */
const BrandingAssetRow: React.FC<{ kind: 'logo' | 'favicon' }> = ({ kind }) => {
  const { t } = useTranslation();
  const { refreshBranding } = useBranding();
  const { showToast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const handleUpload = async (file: File) => {
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const result = await invoke<UploadResult>('upload_branding_asset', {
        kind,
        data: btoa(binary),
      });
      if (result.success) {
        showToast(t(`settings.brandingUploadSuccess`, { kind: t(`settings.branding_${kind}`) }), 'success');
        refreshBranding();
      } else {
        showToast(result.message || t('settings.brandingUploadFailed'), 'error');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('settings.brandingUploadFailed'), 'error');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleReset = async () => {
    setBusy(true);
    try {
      await invoke('delete_branding_asset', { kind });
      showToast(t('settings.brandingResetSuccess'), 'success');
      refreshBranding();
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('settings.brandingUploadFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-4 p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
      <div className="flex items-center gap-3 min-w-0">
        <BrandLogo kind={kind} style={{ width: 32, height: 32, borderRadius: 6 }} />
        <div className="min-w-0">
          <h3 className="font-medium text-gray-700">{t(`settings.branding_${kind}`)}</h3>
          <p className="text-sm text-gray-500">
            {kind === 'logo'
              ? t('settings.brandingLogoDescription')
              : t('settings.brandingFaviconDescription')}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <input
          ref={fileRef}
          type="file"
          accept={kind === 'logo' ? 'image/png' : 'image/png,image/x-icon,.ico'}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleUpload(file);
          }}
        />
        <button
          type="button"
          className="hub-btn"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          {t('settings.brandingUpload')}
        </button>
        <button type="button" className="hub-btn" disabled={busy} onClick={handleReset}>
          {t('settings.brandingReset')}
        </button>
      </div>
    </div>
  );
};

const BrandingAssetsControl: React.FC = () => (
  <div className="space-y-3">
    <BrandingAssetRow kind="logo" />
    <BrandingAssetRow kind="favicon" />
  </div>
);

export default BrandingAssetsControl;
