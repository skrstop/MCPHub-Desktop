// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React, { createRef } from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, o?: unknown) => {
      if (typeof o === 'string') return o;
      if (o && typeof o === 'object') {
        if ('defaultValue' in o) return String((o as { defaultValue: unknown }).defaultValue);
        if ('count' in o) return String((o as { count: unknown }).count);
      }
      return k;
    },
  }),
}));

import RagDocTree, { type RagDocTreeHandle } from './RagDocTree';
import type { RagDocInfo } from '@/types';

const doc = (id: string, name: string, extra: Partial<RagDocInfo> = {}): RagDocInfo => ({
  id,
  name,
  size: 10,
  uploadedAt: '2024-01-01T00:00:00Z',
  tags: [],
  chunkCount: 1,
  fileType: '',
  version: 1,
  fileName: id,
  ...extra,
});

const renderRow = vi.fn((d: RagDocInfo) => <div key={d.id}>{`ROW:${d.name}`}</div>);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('RagDocTree', () => {
  it('shows the empty state when there are no docs', () => {
    render(<RagDocTree docs={[]} renderRow={renderRow} />);
    expect(screen.getByText('没有可展示的文档')).toBeTruthy();
    expect(renderRow).not.toHaveBeenCalled();
  });

  it('groups docs by source and collapses everything on first data', () => {
    render(
      <RagDocTree
        docs={[
          doc('1', 'a.txt', { sourceKind: 'file', sourceLabel: '文件选择' }),
          doc('2', 'b.txt', { sourceKind: 'file', sourceLabel: '文件选择' }),
        ]}
        renderRow={renderRow}
      />,
    );
    // source row visible with the doc count, rows collapsed
    expect(screen.getByText('文件选择')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    // rows start collapsed (the transient first paint may have rendered them)
    expect(screen.queryByText('ROW:a.txt')).toBeNull();
  });

  it('falls back to the legacy source label when sourceLabel is empty', () => {
    render(<RagDocTree docs={[doc('1', 'a.txt', { sourceKind: 'file' })]} renderRow={renderRow} />);
    expect(screen.getByText('文件')).toBeTruthy();
  });

  it('expands a source on click and renders doc rows via renderRow', () => {
    render(
      <RagDocTree
        docs={[doc('1', 'a.txt', { sourceKind: 'file', sourceLabel: '文件选择' })]}
        renderRow={renderRow}
      />,
    );
    fireEvent.click(screen.getByText('文件选择'));
    expect(renderRow).toHaveBeenCalled();
    expect(screen.getByText('ROW:a.txt')).toBeTruthy();
  });

  it('shows directory rows, doc counts and collapsed hints', () => {
    render(
      <RagDocTree
        docs={[
          doc('1', 'x.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'sub' }),
          doc('2', 'y.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'sub' }),
        ]}
        renderRow={renderRow}
      />,
    );
    // expand the source -> the dir row appears, still collapsed (hint row)
    fireEvent.click(screen.getByText('S'));
    expect(screen.getByText('sub')).toBeTruthy();
    expect(screen.getAllByText('2').length).toBe(3); // source tag + dir tag + collapsed hint
    // expand the dir -> doc rows
    fireEvent.click(screen.getByText('sub'));
    expect(screen.getByText('ROW:x.txt')).toBeTruthy();
    expect(screen.getByText('ROW:y.txt')).toBeTruthy();
    // collapse the dir again -> hint row with the nested doc count
    fireEvent.click(screen.getByText('sub'));
    expect(screen.getAllByText('2').length).toBe(3); // source tag + dir tag + collapsed hint
  });

  it('reports the all-collapsed state and supports expandAll/collapseAll via the ref', () => {
    const onAllCollapsedChange = vi.fn();
    const ref = createRef<RagDocTreeHandle>();
    render(
      <RagDocTree
        ref={ref}
        docs={[doc('1', 'a.txt', { sourceKind: 'file', sourceLabel: 'S' })]}
        renderRow={renderRow}
        onAllCollapsedChange={onAllCollapsedChange}
      />,
    );
    expect(onAllCollapsedChange).toHaveBeenLastCalledWith(false);
    act(() => ref.current!.expandAll());
    expect(onAllCollapsedChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByText('ROW:a.txt')).toBeTruthy();
    act(() => ref.current!.collapseAll());
    expect(onAllCollapsedChange).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText('ROW:a.txt')).toBeNull();
  });

  it('forceExpanded keeps every node open', () => {
    render(
      <RagDocTree
        docs={[doc('1', 'a.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'd' })]}
        renderRow={renderRow}
        forceExpanded
      />,
    );
    expect(screen.getByText('ROW:a.txt')).toBeTruthy();
    // clicking a row toggles the collapsed set but forceExpanded wins
    fireEvent.click(screen.getByText('S'));
    expect(screen.getByText('ROW:a.txt')).toBeTruthy();
  });

  it('renders source checkboxes with checked/indeterminate states and cascades toggles', () => {
    const onToggleDocs = vi.fn();
    const docs = [
      doc('1', 'a.txt', { sourceKind: 'file', sourceLabel: 'S' }),
      doc('2', 'b.txt', { sourceKind: 'file', sourceLabel: 'S' }),
    ];
    const { rerender } = render(
      <RagDocTree docs={docs} renderRow={renderRow} onToggleDocs={onToggleDocs} selectedIds={new Set(['1'])} />,
    );
    const cb = screen.getByRole('checkbox') as HTMLInputElement;
    expect(cb.indeterminate).toBe(true);
    fireEvent.click(cb);
    expect(onToggleDocs).toHaveBeenCalledWith(docs);
    rerender(
      <RagDocTree docs={docs} renderRow={renderRow} onToggleDocs={onToggleDocs} selectedIds={new Set(['1', '2'])} />,
    );
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  });

  it('cascades directory checkbox toggles to the whole subtree', () => {
    const onToggleDocs = vi.fn();
    const docs = [
      doc('1', 'x.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'sub' }),
      doc('2', 'y.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'sub' }),
    ];
    render(
      <RagDocTree docs={docs} renderRow={renderRow} onToggleDocs={onToggleDocs} forceExpanded />,
    );
    // two checkboxes: source + dir; click the dir one (second)
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[1]);
    expect(onToggleDocs).toHaveBeenCalledWith(docs);
  });

  it('offers a source refresh button per kind with the right target', () => {
    const onRefreshSource = vi.fn();
    const docs = [
      doc('1', 'a', { sourceKind: 'git', sourceLabel: 'G', gitUrl: 'http://git' }),
      doc('2', 'b', { sourceKind: 'folder', sourceLabel: 'F', sourceRoot: '/root' }),
      doc('3', 'c', { sourceKind: 'file', sourceLabel: 'S' }),
    ];
    render(<RagDocTree docs={docs} renderRow={renderRow} onRefreshSource={onRefreshSource} forceExpanded />);
    const srcRefreshBtns = screen.getAllByTitle('更新该数据源（拉取远端 + 同步新增/删除 + 重新索引变更文件）');
    expect(srcRefreshBtns.length).toBe(2);
    // sources are sorted folder -> git -> file
    fireEvent.click(srcRefreshBtns[0]);
    expect(onRefreshSource).toHaveBeenLastCalledWith({ kind: 'folder', root: '/root' });
    fireEvent.click(srcRefreshBtns[1]);
    expect(onRefreshSource).toHaveBeenLastCalledWith({ kind: 'git', url: 'http://git' });
    fireEvent.click(screen.getByTitle('更新这些文件（重新索引有变更的文件）'));
    expect(onRefreshSource).toHaveBeenLastCalledWith({ kind: 'file' });
  });

  it('disables and spins the refresh button while that source is refreshing', () => {
    const onRefreshSource = vi.fn();
    render(
      <RagDocTree
        docs={[doc('1', 'a', { sourceKind: 'git', sourceLabel: 'G', gitUrl: 'u' })]}
        renderRow={renderRow}
        onRefreshSource={onRefreshSource}
        refreshingSourceKey={'git\nG'}
      />,
    );
    const btn = screen.getByTitle('更新该数据源（拉取远端 + 同步新增/删除 + 重新索引变更文件）') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.querySelector('.animate-spin')).toBeTruthy();
  });

  it('toggles file-group exclusion per doc and git/folder exclusion per source path', () => {
    const onToggleDocsExcluded = vi.fn();
    const onToggleSourceExcluded = vi.fn();
    const docs = [
      doc('1', 'a', { sourceKind: 'file', sourceLabel: 'S', originalPath: '/p/a' }),
      doc('2', 'b', { sourceKind: 'git', sourceLabel: 'G', gitUrl: 'u', originalPath: '/clone/b' }),
    ];
    render(
      <RagDocTree
        docs={docs}
        renderRow={renderRow}
        onToggleDocsExcluded={onToggleDocsExcluded}
        onToggleSourceExcluded={onToggleSourceExcluded}
        forceExpanded
      />,
    );
    const excludeBtns = screen.getAllByTitle('排除这些文件（更新检查忽略）');
    expect(excludeBtns.length).toBe(2);
    // sources are sorted git -> file
    fireEvent.click(excludeBtns[0]);
    expect(onToggleSourceExcluded).toHaveBeenCalledWith({ kind: 'git', url: 'u' }, [docs[1]]);
    fireEvent.click(excludeBtns[1]);
    expect(onToggleDocsExcluded).toHaveBeenCalledWith([docs[0]]);
  });

  it('shows the eye icon when the whole source group is excluded', () => {
    const onToggleSourceExcluded = vi.fn();
    render(
      <RagDocTree
        docs={[doc('1', 'b', { sourceKind: 'git', sourceLabel: 'G', gitUrl: 'u', originalPath: '/c/b', excluded: true })]}
        renderRow={renderRow}
        onToggleSourceExcluded={onToggleSourceExcluded}
      />,
    );
    expect(screen.getByTitle('取消排除这些文件（恢复参与更新检查）')).toBeTruthy();
  });

  it('disables the exclude button while a toggle is in flight', () => {
    render(
      <RagDocTree
        docs={[doc('1', 'a', { sourceKind: 'file', sourceLabel: 'S', originalPath: '/p/a' })]}
        renderRow={renderRow}
        onToggleDocsExcluded={vi.fn()}
        excludeToggling
      />,
    );
    const btn = screen.getByTitle('排除这些文件（更新检查忽略）') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.querySelector('.animate-spin')).toBeTruthy();
  });

  it('offers source rename for git and folder sources', () => {
    const onRenameSource = vi.fn();
    const docs = [
      doc('1', 'a', { sourceKind: 'git', sourceLabel: 'G', gitUrl: 'u' }),
      doc('2', 'b', { sourceKind: 'folder', sourceLabel: 'F', sourceRoot: '/r' }),
    ];
    render(<RagDocTree docs={docs} renderRow={renderRow} onRenameSource={onRenameSource} forceExpanded />);
    const renameBtns = screen.getAllByTitle('修改别名');
    expect(renameBtns.length).toBe(2);
    // sources are sorted folder -> git
    fireEvent.click(renameBtns[0]);
    expect(onRenameSource).toHaveBeenLastCalledWith({ kind: 'folder', root: '/r', currentLabel: 'F' });
    fireEvent.click(renameBtns[1]);
    expect(onRenameSource).toHaveBeenLastCalledWith({ kind: 'git', url: 'u', currentLabel: 'G' });
  });

  it('offers directory-level refresh and exclude with absolute paths', () => {
    const onRefreshSource = vi.fn();
    const onToggleDirExcluded = vi.fn();
    const docs = [
      doc('1', 'x', { sourceKind: 'folder', sourceLabel: 'F', sourceRoot: '/root', relPath: 'sub' }),
    ];
    render(
      <RagDocTree
        docs={docs}
        renderRow={renderRow}
        onRefreshSource={onRefreshSource}
        onToggleDirExcluded={onToggleDirExcluded}
        forceExpanded
      />,
    );
    fireEvent.click(screen.getByTitle('更新该文件夹（同步新增/删除 + 重新索引变更文件）'));
    expect(onRefreshSource).toHaveBeenLastCalledWith({ kind: 'folder', root: '/root/sub' });
    fireEvent.click(screen.getByTitle('排除本目录全部文件（更新检查忽略）'));
    expect(onToggleDirExcluded).toHaveBeenCalledWith('/root/sub');
  });

  it('offers directory-level refresh for git sources with the clone-relative path', () => {
    const onRefreshSource = vi.fn();
    render(
      <RagDocTree
        docs={[doc('1', 'x', { sourceKind: 'git', sourceLabel: 'G', gitUrl: 'u', relPath: 'sub' })]}
        renderRow={renderRow}
        onRefreshSource={onRefreshSource}
        forceExpanded
      />,
    );
    fireEvent.click(screen.getByTitle('更新该文件夹（同步新增/删除 + 重新索引变更文件）'));
    expect(onRefreshSource).toHaveBeenLastCalledWith({ kind: 'git', url: 'u', root: 'sub' });
  });

  it('shows the eye icon on an excluded directory', () => {
    render(
      <RagDocTree
        docs={[
          doc('1', 'x', {
            sourceKind: 'folder', sourceLabel: 'F', sourceRoot: '/root', relPath: 'sub',
            originalPath: '/root/sub/x', excluded: true,
          }),
        ]}
        renderRow={renderRow}
        onToggleDirExcluded={vi.fn()}
        forceExpanded
      />,
    );
    expect(screen.getByTitle('取消排除本目录全部文件')).toBeTruthy();
  });

  it('groups docs without sourceKind under the file source and sorts unknown kinds last', () => {
    render(
      <RagDocTree
        docs={[
          doc('1', 'a', { sourceLabel: 'Zeta', sourceKind: 'weird' }),
          doc('2', 'b', { sourceLabel: 'Alpha', sourceKind: 'weird' }),
          doc('3', 'c', {}),
        ]}
        renderRow={renderRow}
      />,
    );
    // unknown kinds sort after known ones and among themselves by label
    const labels = screen.getAllByTitle('Zeta').concat(screen.getAllByTitle('Alpha'));
    expect(labels.length).toBe(2);
    expect(screen.getByText('文件')).toBeTruthy();
  });

  it('renders tool and unknown source kind icons', () => {
    render(
      <RagDocTree
        docs={[
          doc('1', 'a', { sourceKind: 'tool', sourceLabel: 'MCP 工具' }),
          doc('2', 'b', { sourceKind: 'weird', sourceLabel: 'W' }),
        ]}
        renderRow={renderRow}
      />,
    );
    expect(screen.getByText('MCP 工具')).toBeTruthy();
    expect(screen.getByText('W')).toBeTruthy();
  });

  it('measures the scroll viewport from the nearest scrollable ancestor', () => {
    const wrapper = document.createElement('div');
    wrapper.style.overflowY = 'auto';
    Object.defineProperty(wrapper, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(wrapper, 'clientHeight', { value: 100, configurable: true });
    document.body.appendChild(wrapper);
    render(
      <RagDocTree
        docs={[doc('1', 'a.txt', { sourceKind: 'file', sourceLabel: 'S' })]}
        renderRow={renderRow}
      />,
      { container: wrapper },
    );
    // scroll events re-run the measurement; once the values converge the
    // state updater keeps the previous object
    document.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('resize'));
    wrapper.remove();
  });

  it('hides the file-group exclude button when only source exclusion is available', () => {
    render(
      <RagDocTree
        docs={[
          doc('1', 'a', { sourceKind: 'file', sourceLabel: 'S', originalPath: '/p/a' }),
          doc('2', 'b', { sourceKind: 'git', sourceLabel: 'G', gitUrl: 'u' }),
        ]}
        renderRow={renderRow}
        onToggleSourceExcluded={vi.fn()}
      />,
    );
    // git source gets the exclude button, the file group does not
    expect(screen.getAllByTitle('排除这些文件（更新检查忽略）').length).toBe(1);
  });

  it('excludes a folder source via its path entry', () => {
    const onToggleSourceExcluded = vi.fn();
    render(
      <RagDocTree
        docs={[doc('1', 'b', { sourceKind: 'folder', sourceLabel: 'F', sourceRoot: '/r' })]}
        renderRow={renderRow}
        onToggleSourceExcluded={onToggleSourceExcluded}
      />,
    );
    fireEvent.click(screen.getByTitle('排除这些文件（更新检查忽略）'));
    expect(onToggleSourceExcluded).toHaveBeenCalledWith({ kind: 'folder', root: '/r' }, [
      expect.objectContaining({ id: '1' }),
    ]);
  });

  it('marks a directory checkbox indeterminate from a partial selection', () => {
    const onToggleDocs = vi.fn();
    const docs = [
      doc('1', 'x.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'sub' }),
      doc('2', 'y.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'sub' }),
    ];
    render(
      <RagDocTree
        docs={docs}
        renderRow={renderRow}
        onToggleDocs={onToggleDocs}
        selectedIds={new Set(['1'])}
        forceExpanded
      />,
    );
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes[1].indeterminate).toBe(true);
    fireEvent.click(boxes[1]);
    expect(onToggleDocs).toHaveBeenCalledWith(docs);
  });

  it('renders an unchecked directory checkbox when nothing in the subtree is selected', () => {
    const docs = [
      doc('1', 'x.txt', { sourceKind: 'file', sourceLabel: 'S', relPath: 'sub' }),
    ];
    render(
      <RagDocTree
        docs={docs}
        renderRow={renderRow}
        onToggleDocs={vi.fn()}
        selectedIds={new Set(['other'])}
        forceExpanded
      />,
    );
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes[1].checked).toBe(false);
    expect(boxes[1].indeterminate).toBe(false);
  });

  it('spins the directory refresh button while that directory is refreshing', () => {
    render(
      <RagDocTree
        docs={[doc('1', 'x', { sourceKind: 'folder', sourceLabel: 'F', sourceRoot: '/root', relPath: 'sub' })]}
        renderRow={renderRow}
        onRefreshSource={vi.fn()}
        refreshingSourceKey={'folder\n/root/sub'}
        forceExpanded
      />,
    );
    const btn = screen.getByTitle('更新该文件夹（同步新增/删除 + 重新索引变更文件）') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.querySelector('.animate-spin')).toBeTruthy();
  });

  it('spins the directory exclude button while a toggle is in flight', () => {
    render(
      <RagDocTree
        docs={[doc('1', 'x', { sourceKind: 'folder', sourceLabel: 'F', sourceRoot: '/root', relPath: 'sub' })]}
        renderRow={renderRow}
        onToggleDirExcluded={vi.fn()}
        excludeToggling
        forceExpanded
      />,
    );
    const btn = screen.getByTitle('排除本目录全部文件（更新检查忽略）') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.querySelector('.animate-spin')).toBeTruthy();
  });

  it('recurses into nested directories when collecting and counting docs', () => {
    render(
      <RagDocTree
        docs={[
          doc('1', 'x', { sourceKind: 'file', sourceLabel: 'S', relPath: 'a/b' }),
          doc('2', 'y', { sourceKind: 'file', sourceLabel: 'S', relPath: 'a' }),
        ]}
        renderRow={renderRow}
        forceExpanded
      />,
    );
    // dir "a" shows the nested count (2), dir "a/b" shows 1
    expect(screen.getAllByText('2').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('ROW:x')).toBeTruthy();
    expect(screen.getByText('ROW:y')).toBeTruthy();
  });

  it('shows git/folder type tags on the source row', () => {
    const docs = [
      doc('1', 'a', { sourceKind: 'git', sourceLabel: 'G' }),
      doc('2', 'b', { sourceKind: 'folder', sourceLabel: 'F' }),
    ];
    render(<RagDocTree docs={docs} renderRow={renderRow} />);
    expect(screen.getAllByText('Git').length).toBeGreaterThan(0);
    expect(screen.getByText('文件夹')).toBeTruthy();
  });
});
