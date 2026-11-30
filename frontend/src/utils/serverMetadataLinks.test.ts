import { describe, expect, it } from 'vitest';
import type { Server, ServerFormData } from '@/types';
import { getInitialMetadataLinks } from './serverMetadataLinks';
import { buildServerPayload } from './serverFormPayload';

const toFormData = (links: Pick<ServerFormData, 'repositoryUrl' | 'documentationUrl'>) =>
  ({
    name: 'github-server',
    description: '',
    tags: [],
    url: '',
    command: 'npx',
    arguments: '',
    args: [],
    type: 'stdio',
    env: [],
    headers: [],
    visibility: 'private',
    sharedWithUsers: [],
    options: {},
    ...links,
  }) as unknown as ServerFormData;

const storedServer = (): Server =>
  ({
    name: 'github-server',
    status: 'disconnected',
    config: {
      command: 'npx',
      args: ['-y', 'server-github'],
      repositoryUrl: 'https://github.com/owner/repo',
      documentationUrl: 'https://docs.example.com',
    },
  }) as unknown as Server;

describe('getInitialMetadataLinks (origin #1495 review)', () => {
  it('seeds both stored links into the edit form', () => {
    expect(getInitialMetadataLinks(storedServer())).toEqual({
      repositoryUrl: 'https://github.com/owner/repo',
      documentationUrl: 'https://docs.example.com',
    });
  });

  it('seeds nothing for the add form, which has no initial data', () => {
    expect(getInitialMetadataLinks(null)).toEqual({
      repositoryUrl: undefined,
      documentationUrl: undefined,
    });
  });

  it('keeps the seeded links through an unrelated edit save', () => {
    const seeded = getInitialMetadataLinks(storedServer());
    const payload = buildServerPayload({
      formData: {
        ...toFormData(seeded),
        // The maintainer's repro: change only the description, save.
        description: 'A renamed copy of the server',
      },
      serverType: 'stdio',
      envVars: [],
      headerVars: [],
    });

    expect(payload.config.repositoryUrl).toBe('https://github.com/owner/repo');
    expect(payload.config.documentationUrl).toBe('https://docs.example.com');
  });

  it('clears a link the user emptied, even though it was seeded', () => {
    const seeded = getInitialMetadataLinks(storedServer());
    const payload = buildServerPayload({
      formData: { ...toFormData(seeded), repositoryUrl: '   ' },
      serverType: 'stdio',
      envVars: [],
      headerVars: [],
    });

    expect(payload.config.repositoryUrl).toBeUndefined();
    expect(payload.config.documentationUrl).toBe('https://docs.example.com');
  });
});
