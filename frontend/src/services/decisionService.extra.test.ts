import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../utils/fetchInterceptor', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

import { apiGet, apiPost, apiDelete, apiPut } from '../utils/fetchInterceptor';
import {
  decideDecision,
  selectDecisionModel,
  downloadDecisionModel,
  decisionModelDownloadStatus,
  cancelDecisionModelDownload,
  getDecisionHistory,
  countDecisionHistory,
  clearDecisionHistory,
  decisionStatus,
  listDecisionModels,
  listDecisionHistory,
  decisionSetEnabled,
} from './decisionService';

const mockedGet = vi.mocked(apiGet);
const mockedPost = vi.mocked(apiPost);
const mockedDelete = vi.mocked(apiDelete);
const mockedPut = vi.mocked(apiPut);

beforeEach(() => {
  mockedGet.mockReset();
  mockedPost.mockReset();
  mockedDelete.mockReset();
});

describe('decisionStatus / listDecisionModels / listDecisionHistory — remaining branches', () => {
  it('decisionStatus falls back to the disabled status when data is missing', async () => {
    mockedGet.mockResolvedValue({ success: true } as never);
    await expect(decisionStatus()).resolves.toEqual({
      enabled: false, model: null, modelReady: false,
    });
  });

  it('decisionStatus throws the fallback message on failure without a message', async () => {
    mockedGet.mockResolvedValue({ success: false } as never);
    await expect(decisionStatus()).rejects.toThrow('Failed to get decision status');
  });

  it('listDecisionModels returns the model list on success', async () => {
    const models = [{ family: 'qwen', size: '0.6b' }] as never[];
    mockedGet.mockResolvedValue({ success: true, data: models } as never);
    await expect(listDecisionModels()).resolves.toBe(models);
    expect(mockedGet).toHaveBeenCalledWith('/decision/models');
  });

  it('listDecisionModels falls back to [] when data is missing', async () => {
    mockedGet.mockResolvedValue({ success: true } as never);
    await expect(listDecisionModels()).resolves.toEqual([]);
  });

  it('listDecisionModels throws the server message on failure', async () => {
    mockedGet.mockResolvedValue({ success: false, message: 'no models' } as never);
    await expect(listDecisionModels()).rejects.toThrow('no models');
  });

  it('listDecisionModels throws the fallback message on failure without a message', async () => {
    mockedGet.mockResolvedValue({ success: false } as never);
    await expect(listDecisionModels()).rejects.toThrow('Failed to list decision models');
  });

  it('listDecisionHistory falls back to [] when data is missing', async () => {
    mockedGet.mockResolvedValue({ success: true } as never);
    await expect(listDecisionHistory()).resolves.toEqual([]);
    expect(mockedGet).toHaveBeenCalledWith('/decision/history?limit=50&offset=0');
  });
});

it('decisionSetEnabled throws the fallback message on failure without a message', async () => {
  mockedPut.mockResolvedValue({ success: false } as never);
  await expect(decisionSetEnabled(true)).rejects.toThrow('Failed to toggle decision support');
});

it('listDecisionHistory throws the fallback message on failure without a message', async () => {
  mockedGet.mockResolvedValue({ success: false } as never);
  await expect(listDecisionHistory()).rejects.toThrow('Failed to list decision history');
});

describe('decideDecision', () => {
  it('posts the request and returns the decision data', async () => {
    const data = { selectedIndex: 1 };
    mockedPost.mockResolvedValue({ success: true, data });
    const req = { state: 's', question: 'q', options: ['a', 'b'] };
    await expect(decideDecision(req)).resolves.toBe(data);
    expect(mockedPost).toHaveBeenCalledWith('/decision/decide', req);
  });

  it('throws the server message on failure', async () => {
    mockedPost.mockResolvedValue({ success: false, message: 'bad state' });
    await expect(
      decideDecision({ state: 's', question: 'q', options: [] }),
    ).rejects.toThrow('bad state');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedPost.mockResolvedValue({ success: false });
    await expect(
      decideDecision({ state: 's', question: 'q', options: [] }),
    ).rejects.toThrow('Failed to run decision');
  });
});

describe('selectDecisionModel', () => {
  it('posts the model and resolves on success', async () => {
    mockedPost.mockResolvedValue({ success: true });
    await expect(selectDecisionModel('0.6b')).resolves.toBeUndefined();
    expect(mockedPost).toHaveBeenCalledWith('/decision/select-model', { model: '0.6b' });
  });

  it('throws the server message on failure', async () => {
    mockedPost.mockResolvedValue({ success: false, message: 'unknown model' });
    await expect(selectDecisionModel('x')).rejects.toThrow('unknown model');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedPost.mockResolvedValue({ success: false });
    await expect(selectDecisionModel('x')).rejects.toThrow('Failed to select decision model');
  });
});

describe('downloadDecisionModel', () => {
  it('posts model + source and resolves on success', async () => {
    mockedPost.mockResolvedValue({ success: true });
    await expect(downloadDecisionModel('0.6b', 'hf')).resolves.toBeUndefined();
    expect(mockedPost).toHaveBeenCalledWith('/decision/download-model', {
      model: '0.6b',
      source: 'hf',
    });
  });

  it('passes undefined source through', async () => {
    mockedPost.mockResolvedValue({ success: true });
    await downloadDecisionModel('0.6b');
    expect(mockedPost).toHaveBeenCalledWith('/decision/download-model', {
      model: '0.6b',
      source: undefined,
    });
  });

  it('throws the server message on failure', async () => {
    mockedPost.mockResolvedValue({ success: false, message: 'no space' });
    await expect(downloadDecisionModel('m')).rejects.toThrow('no space');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedPost.mockResolvedValue({ success: false });
    await expect(downloadDecisionModel('m')).rejects.toThrow('Failed to start download');
  });
});

describe('decisionModelDownloadStatus', () => {
  it('returns the progress payload', async () => {
    const progress = { percent: 50, status: 'downloading' } as never;
    mockedGet.mockResolvedValue({ success: true, data: progress });
    await expect(decisionModelDownloadStatus('0.6b')).resolves.toBe(progress);
    expect(mockedGet).toHaveBeenCalledWith(
      `/decision/download-status?model=${encodeURIComponent('0.6b')}`,
    );
  });

  it('returns null when data is missing', async () => {
    mockedGet.mockResolvedValue({ success: true, data: undefined as never });
    await expect(decisionModelDownloadStatus('m')).resolves.toBeNull();
  });

  it('throws the server message on failure', async () => {
    mockedGet.mockResolvedValue({ success: false, message: 'gone' });
    await expect(decisionModelDownloadStatus('m')).rejects.toThrow('gone');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedGet.mockResolvedValue({ success: false });
    await expect(decisionModelDownloadStatus('m')).rejects.toThrow(
      'Failed to get download status',
    );
  });
});

describe('cancelDecisionModelDownload', () => {
  it('returns the data flag on success', async () => {
    mockedPost.mockResolvedValue({ success: true, data: true });
    await expect(cancelDecisionModelDownload('m')).resolves.toBe(true);
    expect(mockedPost).toHaveBeenCalledWith('/decision/download-cancel', { model: 'm' });
  });

  it('defaults to false when data is missing', async () => {
    mockedPost.mockResolvedValue({ success: true, data: undefined as never });
    await expect(cancelDecisionModelDownload('m')).resolves.toBe(false);
  });

  it('throws the server message on failure', async () => {
    mockedPost.mockResolvedValue({ success: false, message: 'not running' });
    await expect(cancelDecisionModelDownload('m')).rejects.toThrow('not running');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedPost.mockResolvedValue({ success: false });
    await expect(cancelDecisionModelDownload('m')).rejects.toThrow('Failed to cancel download');
  });
});

describe('getDecisionHistory', () => {
  it('returns the entry', async () => {
    const entry = { id: 'h1', question: 'q' } as never;
    mockedGet.mockResolvedValue({ success: true, data: entry });
    await expect(getDecisionHistory('h/1')).resolves.toBe(entry);
    expect(mockedGet).toHaveBeenCalledWith(
      `/decision/history/${encodeURIComponent('h/1')}`,
    );
  });

  it('returns null when data is missing', async () => {
    mockedGet.mockResolvedValue({ success: true, data: null });
    await expect(getDecisionHistory('h1')).resolves.toBeNull();
  });

  it('throws the server message on failure', async () => {
    mockedGet.mockResolvedValue({ success: false, message: 'not found' });
    await expect(getDecisionHistory('h1')).rejects.toThrow('not found');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedGet.mockResolvedValue({ success: false });
    await expect(getDecisionHistory('h1')).rejects.toThrow('Failed to get decision history');
  });
});

describe('countDecisionHistory', () => {
  it('returns the count', async () => {
    mockedGet.mockResolvedValue({ success: true, data: 7 });
    await expect(countDecisionHistory()).resolves.toBe(7);
    expect(mockedGet).toHaveBeenCalledWith('/decision/history/count');
  });

  it('defaults to 0 when data is missing', async () => {
    mockedGet.mockResolvedValue({ success: true, data: undefined as never });
    await expect(countDecisionHistory()).resolves.toBe(0);
  });

  it('throws the server message on failure', async () => {
    mockedGet.mockResolvedValue({ success: false, message: 'db down' });
    await expect(countDecisionHistory()).rejects.toThrow('db down');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedGet.mockResolvedValue({ success: false });
    await expect(countDecisionHistory()).rejects.toThrow('Failed to count decision history');
  });
});

describe('clearDecisionHistory', () => {
  it('returns the deleted count', async () => {
    mockedDelete.mockResolvedValue({ success: true, data: 12 });
    await expect(clearDecisionHistory()).resolves.toBe(12);
    expect(mockedDelete).toHaveBeenCalledWith('/decision/history');
  });

  it('defaults to 0 when data is missing', async () => {
    mockedDelete.mockResolvedValue({ success: true, data: undefined as never });
    await expect(clearDecisionHistory()).resolves.toBe(0);
  });

  it('throws the server message on failure', async () => {
    mockedDelete.mockResolvedValue({ success: false, message: 'locked' });
    await expect(clearDecisionHistory()).rejects.toThrow('locked');
  });

  it('throws the fallback message on failure without a message', async () => {
    mockedDelete.mockResolvedValue({ success: false });
    await expect(clearDecisionHistory()).rejects.toThrow('Failed to clear decision history');
  });
});
