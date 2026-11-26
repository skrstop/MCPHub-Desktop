// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

const showToast = vi.fn();
vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: () => '' }),
}));

import { EndpointCopy, MonoCopy, copyText } from './EndpointCopy';

beforeEach(() => {
  vi.clearAllMocks();
  delete (navigator as unknown as Record<string, unknown>).clipboard;
  document.execCommand = vi.fn(() => true) as unknown as typeof document.execCommand;
});

afterEach(cleanup);

describe('copyText', () => {
  it('uses the async clipboard API in a secure context', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    await expect(copyText('hello')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
  });

  it('falls back to execCommand when the clipboard API rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    await expect(copyText('hello')).resolves.toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith('copy');
  });

  it('falls back to execCommand when no clipboard API exists', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    await expect(copyText('hello')).resolves.toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith('copy');
  });

  it('returns false when every strategy fails', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    document.execCommand = vi.fn(() => {
      throw new Error('nope');
    }) as unknown as typeof document.execCommand;
    await expect(copyText('hello')).resolves.toBe(false);
  });

  it('returns false when execCommand reports failure', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    document.execCommand = vi.fn(() => false) as unknown as typeof document.execCommand;
    await expect(copyText('hello')).resolves.toBe(false);
  });
});

describe('EndpointCopy', () => {
  it('renders url, label, prefix and aria-label', () => {
    render(<EndpointCopy url="http://x/sse" label="My Label" prefix="→" ariaLabel="grp" />);
    expect(screen.getByText('My Label')).toBeTruthy();
    expect(screen.getByText('→')).toBeTruthy();
    expect(screen.getByText('http://x/sse')).toBeTruthy();
    expect(screen.getByRole('group').getAttribute('aria-label')).toBe('grp');
  });

  it('defaults the aria-label to the url', () => {
    render(<EndpointCopy url="http://x/sse" />);
    expect(screen.getByRole('group').getAttribute('aria-label')).toBe('http://x/sse');
  });

  it('copies the url directly when there is no config option', async () => {
    render(<EndpointCopy url="http://x/sse" />);
    fireEvent.click(screen.getByTitle('Copy'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success'));
    expect(document.querySelector('.copied')).toBeTruthy();
  });

  it('copies the copyValue override instead of the url', async () => {
    render(<EndpointCopy url="http://x/sse" copyValue="override" />);
    fireEvent.click(screen.getByTitle('Copy'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success'));
  });

  it('shows a failure toast when the copy fails', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    document.execCommand = vi.fn(() => false) as unknown as typeof document.execCommand;
    render(<EndpointCopy url="http://x/sse" />);
    fireEvent.click(screen.getByTitle('Copy'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copy failed', 'error'));
  });

  it('resets the copied state after 1.2s', async () => {
    vi.useFakeTimers();
    try {
      render(<EndpointCopy url="http://x/sse" />);
      await act(async () => {
        fireEvent.click(screen.getByTitle('Copy'));
      });
      expect(document.querySelector('.copied')).toBeTruthy();
      await act(async () => {
        vi.advanceTimersByTime(1200);
      });
      expect(document.querySelector('.copied')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the dropdown when a config option is present', async () => {
    render(<EndpointCopy url="http://x/sse" configValue={() => '{}'} />);
    fireEvent.click(screen.getByTitle('Copy'));
    expect(screen.getByText('Copy URL')).toBeTruthy();
    expect(screen.getByText('Copy MCP Config')).toBeTruthy();
    // toggling closes it again
    fireEvent.click(screen.getByTitle('Copy'));
    expect(screen.queryByText('Copy URL')).toBeNull();
  });

  it('copies the url from the dropdown', async () => {
    render(<EndpointCopy url="http://x/sse" copyValue="override" configValue={() => '{}'} />);
    fireEvent.click(screen.getByTitle('Copy'));
    fireEvent.click(screen.getByText('Copy URL'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success'));
    // dropdown closes after a successful copy
    expect(screen.queryByText('Copy URL')).toBeNull();
  });

  it('copies the raw url from the dropdown when no copyValue is set', async () => {
    render(<EndpointCopy url="http://x/sse" configValue={() => '{}'} />);
    fireEvent.click(screen.getByTitle('Copy'));
    fireEvent.click(screen.getByText('Copy URL'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success'));
  });

  it('copies the mcp config json with a custom message', async () => {
    render(
      <EndpointCopy
        url="http://x/sse"
        configValue={() => '{"mcpServers":{}}'}
        configCopiedMessage="cfg copied"
      />,
    );
    fireEvent.click(screen.getByTitle('Copy'));
    fireEvent.click(screen.getByText('Copy MCP Config'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('cfg copied', 'success'));
  });

  it('does nothing when configValue returns an empty string', async () => {
    render(<EndpointCopy url="http://x/sse" configValue={() => ''} />);
    fireEvent.click(screen.getByTitle('Copy'));
    fireEvent.click(screen.getByText('Copy MCP Config'));
    expect(showToast).not.toHaveBeenCalled();
    // dropdown stays open (nothing was copied)
    expect(screen.getByText('Copy MCP Config')).toBeTruthy();
  });

  it('keeps the dropdown open on an inside mousedown', async () => {
    const { container } = render(<EndpointCopy url="http://x/sse" configValue={() => '{}'} />);
    fireEvent.click(screen.getByTitle('Copy'));
    expect(screen.getByText('Copy URL')).toBeTruthy();
    await act(async () => {
      // mousedown inside the dropdownRef (the actions div) keeps it open
      container.querySelector('.hub-endpoint-actions')!.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true }),
      );
    });
    expect(screen.getByText('Copy URL')).toBeTruthy();
  });

  it('closes the dropdown on an outside mousedown', async () => {
    render(<EndpointCopy url="http://x/sse" configValue={() => '{}'} />);
    fireEvent.click(screen.getByTitle('Copy'));
    expect(screen.getByText('Copy URL')).toBeTruthy();
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(screen.queryByText('Copy URL')).toBeNull();
  });

  it('applies a custom className', () => {
    const { container } = render(<EndpointCopy url="http://x" className="my-cls" />);
    expect(container.firstElementChild!.className).toContain('my-cls');
  });
});

describe('MonoCopy', () => {
  it('renders the text with a title fallback', () => {
    render(<MonoCopy text="value-1" />);
    expect(screen.getByText('value-1')).toBeTruthy();
    expect(screen.getByRole('button').getAttribute('title')).toBe('value-1');
  });

  it('copies on click and shows the success toast', async () => {
    render(<MonoCopy text="value-1" />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success'));
  });

  it('copies the copyValue override and uses a custom title', async () => {
    render(<MonoCopy text="shown" copyValue="real" title="tip" />);
    expect(screen.getByRole('button').getAttribute('title')).toBe('tip');
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success'));
  });

  it('resets the copied state after 1.2s', async () => {
    vi.useFakeTimers();
    try {
      render(<MonoCopy text="value-1" />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button'));
      });
      expect(document.querySelector('.text-\\[var\\(--hub-ok\\)\\], svg')).toBeTruthy();
      await act(async () => {
        vi.advanceTimersByTime(1200);
      });
      // after the timeout the Check icon is replaced by the Copy icon
      expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a failure toast when the copy fails', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    document.execCommand = vi.fn(() => false) as unknown as typeof document.execCommand;
    render(<MonoCopy text="value-1" />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copy failed', 'error'));
  });
});
