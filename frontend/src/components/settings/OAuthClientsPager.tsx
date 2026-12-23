import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

export const OAUTH_CLIENTS_PAGE_SIZE = 5;

export interface OAuthClientRow {
  clientId: string;
  name: string;
  redirectUris: string[];
  scopes: string[];
  createdAt: number;
  revoked: boolean;
}

const OAuthClientsPager: React.FC<{
  clients: OAuthClientRow[];
  t: ReturnType<typeof useTranslation>['t'];
  onRevoke: (clientId: string) => void;
  disabled: boolean;
  revokingClientId: string | null;
}> = ({ clients, t, onRevoke, disabled, revokingClientId }) => {
  const [page, setPage] = useState(0);
  const [viewTarget, setViewTarget] = useState<OAuthClientRow | null>(null);

  // Escape closes the detail dialog (document-level: the overlay never has focus).
  // stopImmediatePropagation keeps the clients-list dialog's own document-level
  // Escape handler from also firing (child effects register first, so this
  // listener runs first) — one Escape closes only the topmost dialog.
  useEffect(() => {
    if (!viewTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        setViewTarget(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [viewTarget]);
  const totalPages = Math.max(1, Math.ceil(clients.length / OAUTH_CLIENTS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const start = safePage * OAUTH_CLIENTS_PAGE_SIZE;
  const visible = clients.slice(start, start + OAUTH_CLIENTS_PAGE_SIZE);
  const tr = t as unknown as (key: string, fallback?: string) => string;
  return (
    <div>
      <ul className="divide-y divide-[var(--hub-line-2)]">
        {visible.map((c) => (
          <li key={c.clientId} className="flex items-center justify-between py-2 gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium text-gray-700 truncate">
                {c.name || c.clientId}
                {c.revoked && (
                  <span className="ml-2 text-xs text-red-500">{tr('settings.oauthClientRevoked')}</span>
                )}
              </div>
              <div className="text-xs text-gray-500 truncate">{c.clientId}</div>
              <div className="text-xs text-gray-400 truncate">
                {c.scopes.join(' ') || 'mcp:all'} · {new Date(c.createdAt * 1000).toLocaleString()}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                className="hub-btn px-2 py-1 text-xs"
                disabled={disabled}
                onClick={() => setViewTarget(c)}
              >
                {tr('settings.oauthClientView')}
              </button>
              {!c.revoked && (
                <button
                  className="hub-btn danger shrink-0"
                  disabled={disabled || revokingClientId === c.clientId}
                  onClick={() => onRevoke(c.clientId)}
                >
                  {tr('settings.oauthClientRevoke')}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-2 pt-2 border-t border-[var(--hub-line-2)]">
          <span className="text-xs text-gray-500">
            {start + 1}-{Math.min(start + OAUTH_CLIENTS_PAGE_SIZE, clients.length)} / {clients.length}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="hub-btn px-2 py-1 text-xs"
              disabled={safePage === 0}
              onClick={() => setPage(safePage - 1)}
            >
              {tr('common.previous', 'Previous')}
            </button>
            <span className="text-xs text-gray-500">
              {safePage + 1} / {totalPages}
            </span>
            <button
              type="button"
              className="hub-btn px-2 py-1 text-xs"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage(safePage + 1)}
            >
              {tr('common.next', 'Next')}
            </button>
          </div>
        </div>
      )}
      {viewTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={() => setViewTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr('settings.oauthClientDetail')}
            className="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full max-w-lg mx-4 max-h-[80vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-base font-medium text-gray-900 dark:text-gray-100">
                {tr('settings.oauthClientDetail')}
              </h3>
              <button
                type="button"
                autoFocus
                onClick={() => setViewTarget(null)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                aria-label={t('common.close', 'Close')}
              >
                <X size={18} />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3 text-sm">
              <div>
                <div className="text-xs text-gray-500 mb-0.5">{tr('settings.oauthClientName')}</div>
                <div className="text-gray-900 dark:text-gray-100 break-all">
                  {viewTarget.name || '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500 mb-0.5">{tr('settings.oauthClientId')}</div>
                <div className="font-mono text-xs text-gray-900 dark:text-gray-100 break-all">
                  {viewTarget.clientId}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500 mb-0.5">{tr('settings.oauthClientRedirectUris')}</div>
                {viewTarget.redirectUris.length > 0 ? (
                  <ul className="font-mono text-xs text-gray-900 dark:text-gray-100 break-all list-disc list-inside">
                    {viewTarget.redirectUris.map((u) => (
                      <li key={u} className="break-all">{u}</li>
                    ))}
                  </ul>
                ) : (
                  <div className="text-gray-400">—</div>
                )}
              </div>
              <div>
                <div className="text-xs text-gray-500 mb-0.5">{tr('settings.oauthClientScopes')}</div>
                <div className="text-gray-900 dark:text-gray-100 break-all">
                  {viewTarget.scopes.join(' ') || 'mcp:all'}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500 mb-0.5">{tr('settings.oauthClientCreatedAt')}</div>
                <div className="text-gray-900 dark:text-gray-100">
                  {new Date(viewTarget.createdAt * 1000).toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500 mb-0.5">{tr('settings.oauthClientStatus')}</div>
                <div>
                  {viewTarget.revoked ? (
                    <span className="text-xs text-red-500">{tr('settings.oauthClientRevoked')}</span>
                  ) : (
                    <span className="text-xs text-green-600 dark:text-green-400">
                      {tr('settings.oauthClientStatusActive')}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};


export default OAuthClientsPager;
