import { describe, expect, it } from 'vitest';
import { buildMcpClientConfig, mcpConfigUsesTokenPlaceholder } from './mcpConfig';

describe('mcpConfigUsesTokenPlaceholder', () => {
  it('is false when bearer auth is off', () => {
    expect(mcpConfigUsesTokenPlaceholder(undefined, [])).toBe(false);
    expect(mcpConfigUsesTokenPlaceholder({ enableBearerAuth: false }, [])).toBe(false);
  });

  it('is true when auth is on and there is no enabled key', () => {
    expect(mcpConfigUsesTokenPlaceholder({ enableBearerAuth: true }, [])).toBe(true);
  });

  it('is true when auth is on with multiple enabled keys', () => {
    expect(
      mcpConfigUsesTokenPlaceholder({ enableBearerAuth: true }, [
        { token: 'a', enabled: true },
        { token: 'b', enabled: true },
      ]),
    ).toBe(true);
  });

  it('is false when exactly one enabled key exists', () => {
    expect(
      mcpConfigUsesTokenPlaceholder({ enableBearerAuth: true }, [
        { token: '', enabled: true },
        { token: 'real', enabled: true },
        { token: 'off', enabled: false },
      ]),
    ).toBe(false);
  });
});

describe('buildMcpClientConfig', () => {
  it('builds a plain streamable-http config without auth', () => {
    const cfg = JSON.parse(buildMcpClientConfig('http://x:1/mcp'));
    expect(cfg).toEqual({
      mcpServers: { mcphub: { url: 'http://x:1/mcp', type: 'streamable-http' } },
    });
  });

  it('fills the real token for a single enabled key', () => {
    const cfg = JSON.parse(
      buildMcpClientConfig('u', { enableBearerAuth: true }, [{ token: 'tok', enabled: true }]),
    );
    expect(cfg.mcpServers.mcphub.headers).toEqual({ Authorization: 'Bearer tok' });
  });

  it('uses a placeholder with multiple enabled keys', () => {
    const cfg = JSON.parse(
      buildMcpClientConfig('u', { enableBearerAuth: true }, [
        { token: 'a', enabled: true },
        { token: 'b', enabled: true },
      ]),
    );
    expect(cfg.mcpServers.mcphub.headers).toEqual({ Authorization: 'Bearer <your-bearer-token>' });
  });

  it('uses a placeholder when auth is on but no keys exist', () => {
    const cfg = JSON.parse(buildMcpClientConfig('u', { enableBearerAuth: true }));
    expect(cfg.mcpServers.mcphub.headers).toEqual({ Authorization: 'Bearer <your-bearer-token>' });
  });

  it('honors a custom bearer header name', () => {
    const cfg = JSON.parse(
      buildMcpClientConfig(
        'u',
        { enableBearerAuth: true, bearerAuthHeaderName: 'X-Key' },
        [{ token: 't', enabled: true }],
      ),
    );
    expect(cfg.mcpServers.mcphub.headers).toEqual({ 'X-Key': 'Bearer t' });
  });
});
