import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronsUpDown, Info, LogOut, Settings, User } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useUpdateCheck } from '@/contexts/UpdateCheckContext';

interface UserProfileMenuProps {
  collapsed: boolean;
  /** Kept for API compatibility; the version shown in the About dialog now comes
   *  from the root-level UpdateCheckProvider (uses the Tauri app version). */
  version: string;
  onNavigate?: () => void;
}

const MENU_ITEM_CLASS =
  'flex items-center gap-2.5 w-full rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ' +
  'text-[var(--hub-ink-2)] hover:bg-[var(--hub-surface-hover)] hover:text-[var(--hub-ink)] ' +
  'focus:outline-none focus-visible:bg-[var(--hub-surface-hover)] focus-visible:text-[var(--hub-ink)]';

const UserProfileMenu: React.FC<UserProfileMenuProps> = ({ collapsed, onNavigate }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { auth, logout, exitGuestMode } = useAuth();
  const { showUpdateBadge, openAbout } = useUpdateCheck();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const isGuest = auth.skipAuth === true;
  const displayName = auth.user?.username || t('auth.user');
  const settingsRouteActive = location.pathname === '/settings';

  const closeMenu = useCallback((restoreFocus = false) => {
    setIsOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }, []);

  // Close the menu when clicking outside or pressing Escape.
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu(true);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, closeMenu]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    // The menu is only rendered with items, so this guard never trips.
    /* v8 ignore next 2 */
    if (!items || items.length === 0) return;

    const currentIndex = Array.from(items).indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      // Nothing focused yet: start at the first item instead of skipping it.
      items[currentIndex === -1 ? 0 : (currentIndex + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      // Nothing focused yet: start at the last item ((-1-1+len)%len would
      // wrongly land on the second-to-last one).
      items[currentIndex === -1 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    }
  };

  const handleNavigate = (path: string) => {
    navigate(path);
    closeMenu();
    onNavigate?.();
  };

  const handleLogoutClick = () => {
    closeMenu();
    onNavigate?.();
    if (isGuest) {
      // Guest mode exit: disable skipAuth server-side, then clear local
      // auth state. Navigate to /login after state clears.
      exitGuestMode().finally(() => navigate('/login'));
      return;
    }
    logout();
    navigate('/login');
  };

  const handleAboutClick = () => {
    closeMenu();
    openAbout();
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-label={displayName}
        title={collapsed ? displayName : undefined}
        className={[
          'flex w-full items-center rounded-md transition-colors',
          collapsed ? 'justify-center px-2 py-2' : 'gap-2.5 px-2 py-1.5',
          isOpen || settingsRouteActive
            ? 'bg-[var(--hub-surface)] text-[var(--hub-ink)] ring-1 ring-inset ring-[var(--hub-line)]'
            : 'text-[var(--hub-ink-2)] hover:bg-[var(--hub-surface-hover)] hover:text-[var(--hub-ink)]',
        ].join(' ')}
      >
        <div className="relative flex-shrink-0">
          <div className="grid h-6 w-6 place-items-center rounded-full border border-[var(--hub-line)] bg-[var(--hub-surface)] text-[var(--hub-ink-2)]">
            <User className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
          {showUpdateBadge && (
            <span
              className="absolute -top-0.5 -right-0.5 block h-2 w-2 rounded-full ring-2 ring-[var(--hub-bg-2)]"
              style={{ background: 'var(--hub-err)' }}
            />
          )}
        </div>
        {!collapsed && (
          <>
            <div className="min-w-0 flex-1 text-left">
              <div className="truncate text-[13px] font-medium leading-tight text-[var(--hub-ink)]">
                {displayName}
              </div>
              {auth.user?.isAdmin ? (
                <div className="truncate text-[11px] leading-tight text-[var(--hub-ink-3)]">
                  {t('users.admin')}
                </div>
              ) : (
                <div className="truncate text-[11px] leading-tight text-[var(--hub-ink-3)]">
                  {t('users.userRole')}
                </div>
              )}
            </div>
            <ChevronsUpDown
              className="h-3.5 w-3.5 shrink-0 text-[var(--hub-ink-3)]"
              aria-hidden="true"
            />
          </>
        )}
      </button>

      {isOpen && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={t('nav.account')}
          onKeyDown={handleMenuKeyDown}
          className={[
            'absolute bottom-full left-0 mb-1.5 z-50 rounded-lg border border-[var(--hub-line)]',
            'bg-[var(--hub-surface)] p-1 shadow-lg',
            collapsed ? 'w-[220px]' : 'w-full min-w-[216px]',
          ].join(' ')}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => handleNavigate('/settings')}
            className={MENU_ITEM_CLASS}
          >
            <Settings className="h-4 w-4 shrink-0 text-[var(--hub-ink-3)]" aria-hidden="true" />
            <span className="truncate">{t('nav.settings')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={handleAboutClick}
            className={MENU_ITEM_CLASS}
          >
            <Info className="h-4 w-4 shrink-0 text-[var(--hub-ink-3)]" aria-hidden="true" />
            <span className="truncate">{t('about.title')}</span>
            {showUpdateBadge && (
              <span
                className="ml-auto block h-2 w-2 shrink-0 rounded-full"
                style={{ background: 'var(--hub-err)' }}
              />
            )}
          </button>

          <div className="my-1 border-t border-[var(--hub-line-2)]" role="separator" />

          <button
            type="button"
            role="menuitem"
            onClick={handleLogoutClick}
            className={
              'flex items-center gap-2.5 w-full rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ' +
              'text-[var(--hub-ink-2)] hover:bg-[var(--hub-surface-hover)] hover:text-[var(--hub-err)] ' +
              'focus:outline-none focus-visible:bg-[var(--hub-surface-hover)] focus-visible:text-[var(--hub-err)]'
            }
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{isGuest ? t('app.exitGuestMode') : t('app.logout')}</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default UserProfileMenu;
