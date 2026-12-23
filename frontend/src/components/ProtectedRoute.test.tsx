// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import ProtectedRoute from './ProtectedRoute';
import { GUARDED_ROUTES } from '../App';
import {
  canViewServers,
  canViewGroups,
  canViewPrompts,
  canViewResources,
  canViewMarket,
  canViewRag,
  canViewDecision,
  type NavigationUser,
} from '../utils/navigationPermissions';

const authState: any = {
  auth: { isAuthenticated: true, user: { isAdmin: false }, skipAuth: false },
  reloadAuth: vi.fn(),
  exitGuestMode: vi.fn(),
};

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rd-party', init: () => {} },
  useTranslation: () => ({
    t: (k: string) =>
      ({
        'common.noAccess': '无访问权限',
        'common.noAccessHint': '你没有打开此页面的权限。请联系管理员或返回仪表盘。',
        'common.backToDashboard': '返回仪表盘',
      })[k] ?? k,
  }),
}));

afterEach(cleanup);

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<ProtectedRoute />}>
          <Route path="*" element={<div>OUTLET_CONTENT</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );

describe('ProtectedRoute', () => {
  beforeEach(() => {
    authState.auth = { isAuthenticated: true, user: { isAdmin: false }, skipAuth: false };
  });

  it('redirects unauthenticated to /login', () => {
    authState.auth = { isAuthenticated: false, user: null, skipAuth: false };
    render(
      <MemoryRouter initialEntries={['/servers']}>
        <Routes>
          <Route path="/login" element={<div>LOGIN_PAGE</div>} />
          <Route element={<ProtectedRoute />}>
            <Route path="*" element={<div>OUTLET_CONTENT</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('LOGIN_PAGE')).toBeTruthy();
  });

  it('renders the no-access notice when canAccess is false', () => {
    render(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route element={<ProtectedRoute canAccess={() => false} />}>
            <Route path="*" element={<div>OUTLET_CONTENT</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('无访问权限')).toBeTruthy();
    expect(screen.getByText('你没有打开此页面的权限。请联系管理员或返回仪表盘。')).toBeTruthy();
    expect(screen.getByText('返回仪表盘')).toBeTruthy();
    expect(screen.queryByText('OUTLET_CONTENT')).toBeNull();
  });

  it('renders the Outlet when canAccess passes', () => {
    renderAt('/x');
    expect(screen.getByText('OUTLET_CONTENT')).toBeTruthy();
  });

  it('shows AppLoading while auth is loading', () => {
    authState.auth = { isAuthenticated: false, user: null, skipAuth: false, loading: true };
    const { container } = renderAt('/x');
    expect(container.innerHTML).not.toBe('');
    expect(screen.queryByText('OUTLET_CONTENT')).toBeNull();
  });
});

describe('GUARDED_ROUTES wiring (#1678)', () => {
  const expected: Array<[string, (u: NavigationUser) => boolean]> = [
    ['/servers', canViewServers],
    ['/groups', canViewGroups],
    ['/prompts', canViewPrompts],
    ['/resources', canViewResources],
    ['/market', canViewMarket],
    ['/market/:serverName', canViewMarket],
    ['/rag', canViewRag],
    ['/decision', canViewDecision],
  ];

  it('binds each path to the same-source guard', () => {
    expect(GUARDED_ROUTES).toHaveLength(8);
    expected.forEach(([path, guard], i) => {
      expect(GUARDED_ROUTES[i].path).toBe(path);
      expect(GUARDED_ROUTES[i].canAccess).toBe(guard);
    });
  });

  it('uses 7 distinct guards (market duplicated)', () => {
    const guards = new Set(GUARDED_ROUTES.map((r) => r.canAccess));
    expect(guards.size).toBe(7);
  });
});
