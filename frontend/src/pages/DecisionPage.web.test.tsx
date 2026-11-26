// @vitest-environment jsdom
import '@/test/expectMatchers';
import '@/test/ragPageTestSetup';
import { describe, it, expect, beforeAll } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import React from 'react';
import { tauriState } from '@/test/ragPageTestSetup';

// The default export is chosen at module-evaluation time, so the web arm
// needs a module graph where isTauri() is false from the start.
tauriState.isTauri = false;
let WebDefault: React.FC;
beforeAll(async () => {
  const mod = await import('./DecisionPage');
  WebDefault = mod.default;
});

describe('DecisionPage (web build)', () => {
  it('renders nothing when not running inside Tauri', async () => {
    const { container } = render(<WebDefault />);
    expect(container.querySelector('[data-testid="decision-page"]')).toBeNull();
    cleanup();
  });
});
