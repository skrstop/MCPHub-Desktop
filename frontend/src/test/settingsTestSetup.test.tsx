// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import {
  mockT,
  setupWebEnv,
  setupTauriEnv,
  clearTauriEnv,
  invokeMock,
  emitMock,
  listenMock,
  authState,
  settingsState,
  settingsMocks,
  apiMocks,
  toastMocks,
} from './settingsTestSetup';

// Importing the mocked modules executes the vi.mock factories registered by
// settingsTestSetup (their factory bodies are part of its coverage).
import { useTranslation, withTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { useAuth } from '@/contexts/AuthContext';
import { useSettings } from '@/contexts/SettingsContext';
import { useToast, ToastProvider } from '@/contexts/ToastContext';
import * as apiModule from '@/utils/api';
// apiGet 等仅存在于 settingsTestSetup 注册的 vi.mock 工厂中，真实模块无此导出
const { apiGet, apiPut, apiPost, apiDelete } = apiModule as unknown as {
  apiGet: (...a: unknown[]) => Promise<unknown>;
  apiPut: (...a: unknown[]) => Promise<unknown>;
  apiPost: (...a: unknown[]) => Promise<unknown>;
  apiDelete: (...a: unknown[]) => Promise<unknown>;
};
import PermissionCheckerDefault, { PermissionChecker, usePermissionCheck } from '@/components/PermissionChecker';

describe('settingsTestSetup helpers', () => {
  it('mockT returns the key, or the defaultValue when provided', () => {
    expect(mockT('some.key')).toBe('some.key');
    expect(mockT('some.key', { defaultValue: 'fallback' })).toBe('fallback');
    expect(mockT('some.key', { other: 1 })).toBe('some.key');
  });

  it('environment helpers toggle the Tauri marker on window', () => {
    clearTauriEnv();
    setupWebEnv();
    expect('__TAURI_INTERNALS__' in window).toBe(false);
    setupTauriEnv();
    expect('__TAURI_INTERNALS__' in window).toBe(true);
    clearTauriEnv();
    expect('__TAURI_INTERNALS__' in window).toBe(false);
  });

  it('routes tauri core/event calls through the shared mocks', async () => {
    await invoke('cmd', { a: 1 });
    expect(invokeMock).toHaveBeenCalledWith('cmd', { a: 1 });
    emit('evt', { b: 2 });
    expect(emitMock).toHaveBeenCalledWith('evt', { b: 2 });
    const off = await listen('evt2', () => {});
    expect(listenMock).toHaveBeenCalledWith('evt2', expect.any(Function));
    expect(typeof off).toBe('function');
    off(); // the unsubscribe handle returned by the listen mock
  });

  it('exposes the auth context state and callbacks', () => {
    const auth = useAuth();
    expect(auth).toBe(authState);
    authState.reloadAuth();
    authState.exitGuestMode();
    expect(authState.reloadAuth).toHaveBeenCalled();
    expect(authState.exitGuestMode).toHaveBeenCalled();
  });

  it('exposes the settings context state and update helpers', async () => {
    const s = useSettings();
    expect(s).toBe(settingsState);
    await settingsMocks.updateSystemConfig();
    await settingsMocks.updateRoutingConfig();
    await settingsMocks.updateInstallConfig();
    await settingsMocks.updateMCPRouterConfig();
    await settingsMocks.updateToolResultCompressionConfig();
    await settingsMocks.updateToolResultCompressionConfigBatch();
    await settingsMocks.updateOAuthServerConfig();
    await settingsMocks.updateSmartRoutingConfig();
    await settingsMocks.updateSmartRoutingConfigBatch();
    await settingsMocks.updateNameSeparator();
    await settingsMocks.updateToolPolicies();
    await settingsMocks.updateDashboardName();
    await settingsMocks.createBearerKey();
    await settingsMocks.updateBearerKey();
    await settingsMocks.deleteBearerKey();
    await settingsMocks.refreshBearerKeys();
    await settingsMocks.fetchSettings();
    await settingsMocks.loadOauthClients();
    expect(settingsMocks.updateSystemConfig).toHaveBeenCalled();
  });

  it('routes the api layer through the shared mocks', async () => {
    await apiGet('/x');
    await apiPut('/x', {});
    await apiPost('/x', {});
    await apiDelete('/x');
    expect(apiMocks.apiGet).toHaveBeenCalledWith('/x', undefined);
    expect(apiMocks.apiPut).toHaveBeenCalledWith('/x', {});
    expect(apiMocks.apiPost).toHaveBeenCalledWith('/x', {});
    expect(apiMocks.apiDelete).toHaveBeenCalledWith('/x', undefined);
  });

  it('exposes the toast context and renders the ToastProvider', () => {
    const toast = useToast();
    expect(toast).toBe(toastMocks);
    toastMocks.showToast('hi', 'success');
    expect(toastMocks.showToast).toHaveBeenCalledWith('hi', 'success');
    render(<ToastProvider><div>child</div></ToastProvider>);
    expect(screen.getByText('child')).toBeTruthy();
  });

  it('renders the PermissionChecker pass-through and reports permission', () => {
    expect(usePermissionCheck([])).toBe(true);
    render(<PermissionChecker permissions={['p']}><div>allowed</div></PermissionChecker>);
    expect(screen.getByText('allowed')).toBeTruthy();
    render(<PermissionCheckerDefault permissions={['p']}><div>default-too</div></PermissionCheckerDefault>);
    expect(screen.getByText('default-too')).toBeTruthy();
  });

  it('withTranslation returns the component unchanged', () => {
    const Comp = () => <div>translated</div>;
    const Wrapped = withTranslation()(Comp as unknown as React.FC<unknown>);
    expect(Wrapped).toBe(Comp);
    render(<Wrapped />);
    expect(screen.getByText('translated')).toBeTruthy();
  });
});
