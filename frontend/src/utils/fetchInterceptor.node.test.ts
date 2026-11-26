// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { addInterceptor, clearInterceptors, fetchWithInterceptors } from './fetchInterceptor';

// Importing fetchInterceptor in a non-DOM environment covers the module-level
// `typeof document !== 'undefined'` guard's false branch.
describe('fetchInterceptor outside the browser', () => {
  it('works without document', async () => {
    clearInterceptors();
    addInterceptor({ error: async (e) => e });
    await expect(fetchWithInterceptors('http://x/', {})).rejects.toThrow();
  });
});
