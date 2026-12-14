import React from 'react';
import { useTranslation } from 'react-i18next';
import { Palette, Monitor, Sun, Moon } from 'lucide-react';
import { useTheme } from '@/contexts/ThemeContext';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface AppearanceSectionProps {
  expanded: boolean;
  onToggle: () => void;
}

/** 外观分区：主题（浅色/深色/跟随系统）+ 语言切换。 */
const AppearanceSection: React.FC<AppearanceSectionProps> = ({ expanded, onToggle }) => {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();

  // 语言切换用原生 select（LanguageSwitch 的浮层会被卡片 overflow 裁剪）
  const languages = [
    { code: 'zh', label: '中文' },
    { code: 'en', label: 'English' },
    { code: 'vi', label: 'Tiếng Việt' },
    { code: 'fr', label: 'Français' },
    { code: 'tr', label: 'Türkçe' },
    { code: 'es', label: 'Español' },
  ];
  const currentLang =
    languages.find((l) => (i18n?.language || '').startsWith(l.code))?.code ?? 'en';

  const options: Array<{ value: 'system' | 'light' | 'dark'; label: string; Icon: typeof Monitor }> = [
    { value: 'system', label: t('theme.system'), Icon: Monitor },
    { value: 'light', label: t('theme.light'), Icon: Sun },
    { value: 'dark', label: t('theme.dark'), Icon: Moon },
  ];

  return (
    <div className="hub-card mb-6 overflow-hidden" data-section="appearance">
      <div
        className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
        onClick={onToggle}
        role="button"
      >
        <div className="flex items-center gap-2.5">
          <Palette size={15} className="text-[var(--hub-ink-2)]" />
          <h2 className="font-medium text-[var(--hub-ink)]">
            <SectionTitle text={t('pages.settings.appearance')} />
          </h2>
        </div>
        <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
      </div>

      {expanded && (
        <div className="pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)] space-y-4">
          <div>
            <div className="text-[12.5px] font-medium text-[var(--hub-ink-2)] mb-1.5">
              {t('theme.title')}
            </div>
            <div className="flex flex-wrap gap-2">
              {options.map(({ value, label, Icon }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setTheme(value)}
                  className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] transition-colors"
                  style={
                    theme === value
                      ? {
                          background: 'var(--hub-accent)',
                          color: '#fff',
                        }
                      : {
                          border: '1px solid var(--hub-line)',
                          color: 'var(--hub-ink-2)',
                        }
                  }
                >
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-[12.5px] font-medium text-[var(--hub-ink-2)] mb-1.5">
              {t('pages.settings.language')}
            </div>
            <select
              className="hub-input w-full max-w-xs"
              value={currentLang}
              onChange={(e) => {
                localStorage.setItem('i18nextLng', e.target.value);
                void (i18n?.changeLanguage?.(e.target.value) ?? Promise.resolve()).then(() =>
                  window.location.reload(),
                );
              }}
            >
              {languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </div>
  );
};

export default AppearanceSection;
