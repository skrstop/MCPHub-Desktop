import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Search, AlertCircle, X } from 'lucide-react';
import HostedMarket from '@/pages/HostedMarket';
import {
  MarketServer,
  ServerConfig,
  RegistryServerEntry,
  RegistryServerData,
} from '@/types';
import { useMarketData } from '@/hooks/useMarketData';
import { useRegistryData } from '@/hooks/useRegistryData';
import { useToast } from '@/contexts/ToastContext';
import { apiPost } from '@/utils/fetchInterceptor';
import {
  getInitialMarketPerPage,
  MARKET_PAGE_SIZE_OPTIONS,
  saveMarketPerPage,
} from '@/utils/marketPagination';
import { slugifyServerName } from '@/utils/serverName';
import MarketServerCard from '@/components/MarketServerCard';
import MarketServerDetail from '@/components/MarketServerDetail';
import RegistryServerCard from '@/components/RegistryServerCard';
import RegistryServerDetail from '@/components/RegistryServerDetail';
import Pagination from '@/components/ui/Pagination';
import { Select } from '@/components/ui/Select';
import CursorPagination from '@/components/ui/CursorPagination';

const LegacyMarket: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { serverName } = useParams<{ serverName?: string }>();
  const { showToast } = useToast();

  const [searchParams, setSearchParams] = useSearchParams();
  // The cloud (MCPRouter) tab is hidden; only 'local' and 'registry' remain.
  const currentTab: 'local' | 'registry' =
    searchParams.get('tab') === 'registry' ? 'registry' : 'local';
  const isLocalTab = currentTab === 'local';
  const isRegistryTab = currentTab === 'registry';
  const [sharedServersPerPage, setSharedServersPerPage] = useState(getInitialMarketPerPage);

  const {
    servers: localServers,
    allServers: allLocalServers,
    totalCatalogCount: localTotalCatalogCount,
    categoryCounts: localCategoryCounts,
    categories: localCategories,
    loading: localLoading,
    error: localError,
    setError: setLocalError,
    searchServers: searchLocalServers,
    filterByCategory: filterLocalByCategory,
    filterByTag: filterLocalByTag,
    selectedCategory: selectedLocalCategory,
    selectedTag: selectedLocalTag,
    installServer: installLocalServer,
    fetchServerByName: fetchLocalServerByName,
    isServerInstalled,
    currentPage: localCurrentPage,
    totalPages: localTotalPages,
    changePage: changeLocalPage,
    serversPerPage: localServersPerPage,
    changeServersPerPage: changeLocalServersPerPage,
  } = useMarketData(sharedServersPerPage);

  const {
    servers: registryServers,
    allServers: allRegistryServers,
    loading: registryLoading,
    error: registryError,
    setError: setRegistryError,
    searchServers: searchRegistryServers,
    clearSearch: clearRegistrySearch,
    fetchServerByName: fetchRegistryServerByName,
    fetchServerVersions: fetchRegistryServerVersions,
    currentPage: registryCurrentPage,
    totalPages: registryTotalPages,
    hasNextPage: registryHasNextPage,
    hasPreviousPage: registryHasPreviousPage,
    changePage: changeRegistryPage,
    goToNextPage: goToRegistryNextPage,
    goToPreviousPage: goToRegistryPreviousPage,
    serversPerPage: registryServersPerPage,
    changeServersPerPage: changeRegistryServersPerPage,
  } = useRegistryData({
    serversPerPage: sharedServersPerPage,
    active: isRegistryTab && !serverName,
  });

  const [selectedServer, setSelectedServer] = useState<MarketServer | null>(null);
  const [selectedRegistryServer, setSelectedRegistryServer] = useState<RegistryServerEntry | null>(
    null,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [registrySearchQuery, setRegistrySearchQuery] = useState('');
  const [installing, setInstalling] = useState(false);
  const [installedRegistryServers, setInstalledRegistryServers] = useState<Set<string>>(new Set());
  // Seed from actually-installed servers so a registry server installed in a
  // PREVIOUS session renders as installed instead of re-POSTing a duplicate
  // name. localServers arrives asynchronously (useMarketData fetch), so the
  // seed must be an EFFECT — the round-13 useState initializer always saw an
  // empty array. Keys are slugified server names everywhere (the install
  // path posts the slug as the local server's name); union-merge so
  // in-session installs are never clobbered (round 14 review).
  useEffect(() => {
    if (localServers.length === 0) return;
    setInstalledRegistryServers((prev) => {
      const next = new Set(prev);
      for (const sv of localServers) next.add(slugifyServerName(sv.name));
      return next;
    });
  }, [localServers]);

  useEffect(() => {
    // R14: stale-response guard — fast A→B navigation must not let A's
    // late response overwrite B's detail view.
    let cancelled = false;
    const loadServerDetails = async () => {
      if (serverName) {
        if (currentTab === 'registry') {
          const serverEntry = await fetchRegistryServerByName(serverName);
          if (cancelled) return;
          if (serverEntry) setSelectedRegistryServer(serverEntry);
          else navigate('/market?tab=registry');
        } else {
          const server = await fetchLocalServerByName(serverName);
          if (cancelled) return;
          if (server) setSelectedServer(server);
          else navigate('/market?tab=local');
        }
      } else {
        setSelectedServer(null);
        setSelectedRegistryServer(null);
      }
    };
    loadServerDetails();
    return () => {
      cancelled = true;
    };
  }, [
    serverName,
    currentTab,
    fetchLocalServerByName,
    fetchRegistryServerByName,
    navigate,
  ]);

  const switchTab = (tab: 'local' | 'registry') => {
    const newParams = new URLSearchParams(searchParams);
    newParams.set('tab', tab);
    setSearchParams(newParams);
    if (serverName) navigate('/market?' + newParams.toString());
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentTab === 'local') searchLocalServers(searchQuery);
    else if (currentTab === 'registry') searchRegistryServers(registrySearchQuery);
  };

  const handleCategoryClick = (category: string) => {
    if (currentTab === 'local') filterLocalByCategory(category);
  };

  const handleClearFilters = () => {
    if (currentTab === 'local') {
      setSearchQuery('');
      filterLocalByCategory('');
      filterLocalByTag('');
    } else if (currentTab === 'registry') {
      setRegistrySearchQuery('');
      clearRegistrySearch();
    }
  };

  const handleServerClick = (server: MarketServer | RegistryServerEntry) => {
    if (currentTab === 'registry') {
      const registryServer = server as RegistryServerEntry;
      const name = registryServer.server?.name;
      if (name) navigate(`/market/${encodeURIComponent(name)}?tab=registry`);
    } else {
      const marketServer = server as MarketServer;
      navigate(`/market/${marketServer.name}?tab=local`);
    }
  };

  const handleBackToList = () => navigate(`/market?tab=${currentTab}`);

  const handleLocalInstall = async (server: MarketServer, config: ServerConfig) => {
    try {
      setInstalling(true);
      const success = await installLocalServer(server, config);
      if (success) {
        showToast(t('market.installSuccess', { serverName: server.display_name }), 'success');
      }
    } finally {
      setInstalling(false);
    }
  };

  const handleRegistryInstall = async (server: RegistryServerData, config: ServerConfig) => {
    try {
      setInstalling(true);
      // Registry names are reverse-DNS (`io.github.user/weather`); the `/` is
      // not part of the MCP tool-name charset, so slugify before creating.
      const payload = { name: slugifyServerName(server.name), config };
      const result = await apiPost('/servers', payload);
      if (!result.success) {
        showToast(result?.message || t('server.addError'), 'error');
        return;
      }
      setInstalledRegistryServers((prev) => new Set(prev).add(slugifyServerName(server.name)));
      showToast(t('registry.installSuccess', { name: server.title || server.name }), 'success');
    } catch (error) {
      showToast(
        t('registry.installError', { error: error instanceof Error ? error.message : String(error) }),
        'error',
      );
    } finally {
      setInstalling(false);
    }
  };

  const handlePageChange = (page: number) => {
    if (currentTab === 'local') changeLocalPage(page);
    else changeRegistryPage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleChangeItemsPerPage = (nextValue: string) => {
    const nextPerPage = saveMarketPerPage(parseInt(nextValue, 10));
    setSharedServersPerPage(nextPerPage);
    if (isLocalTab) changeLocalServersPerPage(nextPerPage);
    else changeRegistryServersPerPage(nextPerPage);
  };

  if (selectedServer) {
    return (
      <MarketServerDetail
        server={selectedServer}
        onBack={handleBackToList}
        onInstall={handleLocalInstall}
        installing={installing}
        isInstalled={isServerInstalled(selectedServer.name)}
      />
    );
  }

  if (selectedRegistryServer) {
    return (
      <RegistryServerDetail
        serverEntry={selectedRegistryServer}
        onBack={handleBackToList}
        onInstall={handleRegistryInstall}
        installing={installing}
        isInstalled={installedRegistryServers.has(slugifyServerName(selectedRegistryServer.server.name))}
        fetchVersions={fetchRegistryServerVersions}
      />
    );
  }

  const servers = isLocalTab ? localServers : registryServers;
  const allServers = isLocalTab ? allLocalServers : allRegistryServers;
  const categories = isLocalTab ? localCategories : [];
  const loading = isLocalTab ? localLoading : registryLoading;
  const error = isLocalTab ? localError : registryError;
  const setError = isLocalTab ? setLocalError : setRegistryError;
  const selectedCategory = isLocalTab ? selectedLocalCategory : '';
  const selectedTag = isLocalTab ? selectedLocalTag : '';
  const currentPage = isLocalTab ? localCurrentPage : registryCurrentPage;
  const totalPages = isLocalTab ? localTotalPages : registryTotalPages;
  const serversPerPage = isLocalTab ? localServersPerPage : registryServersPerPage;

  const tabs: { id: 'local' | 'registry'; label: string; sourceLabel: string; sourceUrl: string }[] = [
    { id: 'local', label: t('market.title'), sourceLabel: 'MCPM', sourceUrl: 'https://mcpm.sh' },
    {
      id: 'registry',
      label: t('registry.title'),
      sourceLabel: t('registry.official'),
      sourceUrl: 'https://registry.modelcontextprotocol.io',
    },
  ];

  return (
    <div>
      {/* Header（embedded：外层包装已渲染页头与 tab，此处整体隐藏防双页头） */}
      {!embedded && (
        <div className="flex items-end justify-between gap-4 mb-6">
          <div>
            <h1 className="hub-h1">{t('nav.market')}</h1>
            <p className="hub-sub">
              {tabs.map((tab) => tab.label).join(' · ')}
            </p>
          </div>
        </div>
      )}

      {/* Tabs */}
      {!embedded && (
      <div className="mb-5">
        <div style={{ borderBottom: '1px solid var(--hub-line)' }}>
          <nav className="flex -mb-px gap-1.5">
            {tabs.map((tab) => {
              const active = currentTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => switchTab(tab.id)}
                  className="py-2 px-3 transition-colors text-[14px]"
                  style={{
                    borderBottom: '2px solid ' + (active ? 'var(--hub-ink)' : 'transparent'),
                    color: active ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                    fontWeight: active ? 500 : 400,
                  }}
                >
                  {tab.label}
                  <a
                    href={tab.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hub-mono ml-1.5"
                    style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    ({tab.sourceLabel})
                  </a>
                </button>
              );
            })}
          </nav>
        </div>
      </div>
      )}

      {error && (
        <div
          className="hub-card flex items-center justify-between gap-3 mb-4"
          style={{
            padding: '10px 14px',
            borderColor: 'oklch(0.85 0.1 25)',
            background: 'oklch(0.97 0.03 25)',
            color: 'oklch(0.4 0.18 25)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={14} className="flex-shrink-0" />
            <span className="truncate text-[13px]">{error}</span>
          </div>
          <button className="hub-icon-btn sm" onClick={() => setError(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Search bar */}
      {(isLocalTab || isRegistryTab) && (
        <form onSubmit={handleSearch} className="hub-card flex items-center gap-2 px-3 mb-5" style={{ padding: 6 }}>
          <Search size={16} style={{ color: 'var(--hub-ink-3)', margin: '0 6px 0 6px' }} />
          <input
            type="text"
            value={isRegistryTab ? registrySearchQuery : searchQuery}
            onChange={(e) => {
              if (isRegistryTab) setRegistrySearchQuery(e.target.value);
              else setSearchQuery(e.target.value);
            }}
            placeholder={
              isRegistryTab ? t('registry.searchPlaceholder') : t('market.searchPlaceholder')
            }
            className="flex-1 bg-transparent outline-none"
            style={{ height: 32, fontSize: 14, color: 'var(--hub-ink)' }}
          />
          <button type="submit" className="hub-btn">
            {t('common.search')}
          </button>
          {((isLocalTab && (searchQuery || selectedCategory || selectedTag)) ||
            (isRegistryTab && registrySearchQuery)) && (
            <button type="button" onClick={handleClearFilters} className="hub-btn ghost">
              {t('common.clear')}
            </button>
          )}
        </form>
      )}

      <div className={isLocalTab ? 'grid gap-5' : ''} style={isLocalTab ? { gridTemplateColumns: '180px 1fr' } : undefined}>
        {/* Categories sidebar (local only) */}
        {isLocalTab && (
          <div>
            <h3 className="hub-sect mb-2">{t('market.categories')}</h3>
            <div className="flex flex-col gap-0.5">
              <button
                onClick={() => filterLocalByCategory('')}
                className="flex items-center justify-between transition-colors text-[13px]"
                style={{
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: !selectedCategory ? 'var(--hub-surface)' : 'transparent',
                  color: !selectedCategory ? 'var(--hub-ink)' : 'var(--hub-ink-2)',
                  border: '1px solid ' + (!selectedCategory ? 'var(--hub-line)' : 'transparent'),
                }}
              >
                <span>{t('common.all')}</span>
                <span className="hub-mono" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}>
                  {/* T20.2 (origin #1995): the All count stays the unfiltered
                      catalog size even while a filter is active. */}
                  {localTotalCatalogCount ?? allLocalServers.length}
                </span>
              </button>
              {categories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => handleCategoryClick(cat)}
                  className="flex items-center justify-between transition-colors text-[13px]"
                  style={{
                    padding: '6px 10px',
                    borderRadius: 6,
                    background: selectedCategory === cat ? 'var(--hub-surface)' : 'transparent',
                    color: selectedCategory === cat ? 'var(--hub-ink)' : 'var(--hub-ink-2)',
                    border:
                      '1px solid ' + (selectedCategory === cat ? 'var(--hub-line)' : 'transparent'),
                  }}
                >
                  <span className="truncate">{cat}</span>
                  <span className="hub-mono" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}>
                    {localCategoryCounts[cat]}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Grid */}
        <div>
          {loading ? (
            <div className="hub-card p-6 text-center" style={{ color: 'var(--hub-ink-3)' }}>
              {t('app.loading')}
            </div>
          ) : servers.length === 0 ? (
            <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
              {isLocalTab ? t('market.noServers') : t('registry.noServers')}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {servers.map((server) =>
                  isLocalTab ? (
                    <MarketServerCard
                      key={(server as MarketServer).name}
                      server={server as MarketServer}
                      onClick={handleServerClick}
                    />
                  ) : (
                    <RegistryServerCard
                      key={(server as RegistryServerEntry).server?.name}
                      serverEntry={server as RegistryServerEntry}
                      onClick={handleServerClick}
                    />
                  ),
                )}
              </div>

              <div
                className="flex items-center mt-4 text-[12px]"
                style={{ color: 'var(--hub-ink-3)' }}
              >
                <div className="flex-[2]">
                  {isLocalTab
                    ? t('market.showing', {
                        from: (currentPage - 1) * serversPerPage + 1,
                        to: Math.min(currentPage * serversPerPage, allServers.length),
                        total: allServers.length,
                      })
                    : t('registry.showing', {
                        from: (currentPage - 1) * serversPerPage + 1,
                        to: (currentPage - 1) * serversPerPage + servers.length,
                        total: allServers.length + (registryHasNextPage ? '+' : ''),
                      })}
                </div>
                <div className="flex-[4] flex justify-center">
                  {isRegistryTab ? (
                    <CursorPagination
                      currentPage={currentPage}
                      hasNextPage={registryHasNextPage}
                      hasPreviousPage={registryHasPreviousPage}
                      onNextPage={goToRegistryNextPage}
                      onPreviousPage={goToRegistryPreviousPage}
                    />
                  ) : (
                    <Pagination
                      currentPage={currentPage}
                      totalPages={totalPages}
                      onPageChange={handlePageChange}
                    />
                  )}
                </div>
                <div className="flex-[2] flex items-center justify-end gap-2">
                  <label htmlFor="perPage">
                    {isLocalTab ? t('market.perPage') : t('registry.perPage')}:
                  </label>
                  <Select
                    id="perPage"
                    value={String(serversPerPage)}
                    onChange={handleChangeItemsPerPage}
                    size="sm"
                    style={{ width: 70 }}
                    options={MARKET_PAGE_SIZE_OPTIONS.map((size) => ({
                      value: String(size),
                      label: String(size),
                    }))}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default function MarketPage() {
  const { t } = useTranslation();
  const { serverName } = useParams<{ serverName?: string }>();
  const [query] = useSearchParams();
  const tab = query.get('tab');
  const active = tab === 'hosted' ? 'hosted' : tab === 'registry' ? 'registry' : 'local';

  if (serverName) return <LegacyMarket embedded={false} />; // 本地/官方 registry 详情走原路径（独立页，自带页头）
  const showHostedDetail = active === 'hosted' && query.has('entry');

  const tabs = [
    { id: 'local', href: '/market?tab=local', label: t('market.title'), source: 'MCPM', url: 'https://mcpm.sh' },
    { id: 'hosted', href: '/market?tab=hosted', label: 'MCPHub Registry' },
    {
      id: 'registry',
      href: '/market?tab=registry',
      label: t('registry.title'),
      source: t('registry.official'),
      url: 'https://registry.modelcontextprotocol.io',
    },
  ];
  return (
    <div>
      <h1 hidden={showHostedDetail} className="hub-h1 mb-5">{t('nav.market')}</h1>
      <nav
        aria-label={t('nav.market')}
        className={showHostedDetail ? 'hidden' : 'mb-5 flex flex-wrap gap-x-1.5 border-b border-[var(--hub-line)]'}
      >
        {tabs.map(({ id, href, label, source, url }) => {
          const selected = id === active;
          return (
            <div
              key={id}
              className="flex items-center gap-1.5 border-b-2 px-3 text-sm"
              style={{
                borderColor: selected ? 'var(--hub-ink)' : 'transparent',
                color: selected ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                fontWeight: selected ? 500 : 400,
              }}
            >
              <Link to={href} aria-current={selected ? 'page' : undefined} className="py-2">
                {label}
              </Link>
              {url && (
                <a href={url} target="_blank" rel="noreferrer" className="hub-mono text-[11px] text-[var(--hub-ink-3)]">
                  ({source})
                </a>
              )}
            </div>
          );
        })}
      </nav>
      {active === 'hosted' ? <HostedMarket /> : <LegacyMarket embedded />}
    </div>
  );
}
