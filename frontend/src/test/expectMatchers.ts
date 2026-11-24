// Minimal stand-in for @testing-library/jest-dom: registers only the matchers
// used by the settings section tests, so no new dependency is required.
import { expect } from 'vitest';

declare module 'vitest' {
  interface Assertion<R extends void | Promise<void> = void, T = unknown> {
    toBeInTheDocument(): R;
    toBeDisabled(): R;
    toBeEnabled(): R;
    toBeEmptyDOMElement(): R;
  }
}

expect.extend({
  toBeInTheDocument(received: unknown) {
    const pass = received != null;
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to be in the document` };
  },
  toBeDisabled(received: unknown) {
    const el = received as { disabled?: boolean } | null;
    const pass = !!el && el.disabled === true;
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to be disabled` };
  },
  toBeEnabled(received: unknown) {
    const el = received as { disabled?: boolean } | null;
    const pass = !!el && el.disabled !== true;
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to be enabled` };
  },
  toBeEmptyDOMElement(received: unknown) {
    const el = received as { childElementCount?: number; textContent?: string } | null;
    const pass = !!el && el.childElementCount === 0 && !el.textContent;
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to be empty` };
  },
});
