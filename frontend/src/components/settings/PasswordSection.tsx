import React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import ChangePasswordForm from '@/components/ChangePasswordForm';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface PasswordSectionProps {
  skipAuth: boolean | undefined;
  expanded: boolean;
  onToggle: () => void;
}

/** 修改密码分区（skipAuth 免登录模式下隐藏）。 */
const PasswordSection: React.FC<PasswordSectionProps> = ({ skipAuth, expanded, onToggle }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const handlePasswordChangeSuccess = () => {
    setTimeout(() => {
      navigate('/');
    }, 2000);
  };

  if (skipAuth) return null;

  return (
    <div className="hub-card mb-6 overflow-hidden" data-section="password">
      <div
        className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
        onClick={onToggle}
        role="button"
      >
        <div className="flex items-center gap-2.5">
          <KeyRound size={15} className="text-[var(--hub-ink-2)]" />
          <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle titleKey='auth.changePassword' text={t('auth.changePassword')} /></h2>
        </div>
        <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
      </div>

      {expanded && (
        <div className="max-w-lg pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
          <ChangePasswordForm onSuccess={handlePasswordChangeSuccess} />
        </div>
      )}
    </div>
  );
};

export default PasswordSection;
