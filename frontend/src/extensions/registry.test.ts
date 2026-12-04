import { afterEach, describe, expect, it } from 'vitest';
import {
  RESERVED_EXTENSION_PATH_SEGMENTS,
  applyFrontendExtensionLocales,
  getFrontendExtensionNavItems,
  getFrontendExtensionRoutes,
  getFrontendExtensions,
  registerFrontendExtension,
  resetFrontendExtensionsForTests,
} from '../extensions/registry';

const ReportsPage = () => null;
const ReportsIcon = () => null;

describe('frontend extension registry (origin #1658)', () => {
  afterEach(() => {
    resetFrontendExtensionsForTests();
  });

  it('registers routes, navigation items and locales and unregisters idempotently', () => {
    const unregister = registerFrontendExtension({
      id: 'reports',
      routes: [{ path: '/reports', component: ReportsPage }],
      navItems: [{ id: 'reports', path: '/reports', labelKey: 'reports.nav' }],
      locales: { en: { reports: { nav: 'Reports' } } },
    });

    expect(getFrontendExtensions().map((extension) => extension.id)).toEqual(['reports']);
    expect(getFrontendExtensionRoutes().map((route) => route.path)).toEqual(['/reports']);
    expect(getFrontendExtensionNavItems().map((item) => item.id)).toEqual(['reports']);

    unregister();
    unregister();
    expect(getFrontendExtensions()).toEqual([]);
  });

  it('does not let a stale unregister callback remove a re-registered extension', () => {
    const unregisterFirst = registerFrontendExtension({ id: 'reports' });
    unregisterFirst();
    registerFrontendExtension({ id: 'reports' });
    unregisterFirst();

    expect(getFrontendExtensions().map((extension) => extension.id)).toEqual(['reports']);
  });

  it('rejects invalid IDs, duplicates and conflicting paths', () => {
    expect(() => registerFrontendExtension({ id: 'Bad ID' })).toThrow(/Invalid/);

    registerFrontendExtension({
      id: 'reports',
      routes: [{ path: '/reports', component: ReportsPage }],
      navItems: [{ id: 'reports', path: '/reports', labelKey: 'reports.nav' }],
    });

    expect(() => registerFrontendExtension({ id: 'reports' })).toThrow(/already registered/);
    expect(() =>
      registerFrontendExtension({
        id: 'other',
        routes: [{ path: '/reports', component: ReportsPage }],
      }),
    ).toThrow(/already registered/);
    expect(() =>
      registerFrontendExtension({
        id: 'other',
        navItems: [{ id: 'reports', path: '/other', labelKey: 'other.nav' }],
      }),
    ).toThrow(/already registered/);
    expect(() =>
      registerFrontendExtension({
        id: 'other',
        routes: [
          { path: '/other', component: ReportsPage },
          { path: '/other', component: ReportsPage },
        ],
      }),
    ).toThrow(/already registered/);
    expect(() =>
      registerFrontendExtension({
        id: 'other',
        routes: [{ path: 'relative', component: ReportsPage }],
      }),
    ).toThrow(/invalid route path/);
    expect(() =>
      registerFrontendExtension({
        id: 'other',
        locales: { en: [] as unknown as Record<string, unknown> },
      }),
    ).toThrow(/invalid "en" locale bundle/);

    // Failed registrations leave no partial state behind.
    expect(getFrontendExtensions().map((extension) => extension.id)).toEqual(['reports']);
  });

  it.each([...RESERVED_EXTENSION_PATH_SEGMENTS].filter(Boolean).map((seg) => `/${seg}`))(
    'refuses to shadow the reserved path %s',
    (path) => {
      expect(() =>
        registerFrontendExtension({
          id: 'shadow',
          routes: [{ path, component: ReportsPage }],
        }),
      ).toThrow(/reserved route path/);
      expect(() =>
        registerFrontendExtension({
          id: 'shadow',
          navItems: [{ id: 'shadow', path, labelKey: 'shadow' }],
        }),
      ).toThrow(/reserved navigation path/);
    },
  );

  it('sorts nav items by order with registration order as tiebreak', () => {
    registerFrontendExtension({
      id: 'a',
      navItems: [
        { id: 'a2', path: '/a-two', labelKey: 'a.two', order: 1 },
        { id: 'a1', path: '/a-one', labelKey: 'a.one', order: 0 },
      ],
    });
    registerFrontendExtension({
      id: 'b',
      navItems: [{ id: 'b1', path: '/b-one', labelKey: 'b.one', order: 0 }],
    });

    expect(getFrontendExtensionNavItems().map((item) => item.id)).toEqual(['a1', 'b1', 'a2']);
  });

  it('merges locale bundles without overwriting existing keys', () => {
    const calls: Array<{ lng: string; bundle: Record<string, unknown> }> = [];
    const fakeI18n = {
      addResourceBundle: (
        lng: string,
        _ns: string,
        bundle: Record<string, unknown>,
        _deep?: boolean,
        overwrite?: boolean,
      ) => {
        expect(overwrite).toBe(false);
        calls.push({ lng, bundle });
      },
    };
    registerFrontendExtension({
      id: 'reports',
      locales: {
        en: { reports: { nav: 'Reports' } },
        zh: { reports: { nav: '报表' } },
      },
    });
    applyFrontendExtensionLocales(fakeI18n);
    expect(calls).toEqual([
      { lng: 'en', bundle: { reports: { nav: 'Reports' } } },
      { lng: 'zh', bundle: { reports: { nav: '报表' } } },
    ]);
  });
});
