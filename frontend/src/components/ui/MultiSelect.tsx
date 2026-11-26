import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, X } from 'lucide-react';

interface MultiSelectProps {
  options: { value: string; label: string }[];
  selected: string[];
  onChange: (selected: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /**
   * 可选的后端分页搜索：传入后下拉的选项来自后端 SQL 查询（防抖 +
   * 滚动加载更多），`options` 仅作为已选项的 label 回显来源。返回
   * (items, total)。未传时保持前端内存过滤。
   */
  searchFn?: (searchKey: string, page: number, pageSize: number) => Promise<{ items: { value: string; label: string }[]; total: number }>;
}

export const MultiSelect: React.FC<MultiSelectProps> = ({
  options,
  selected,
  onChange,
  placeholder = 'Select items...',
  disabled = false,
  className = '',
  searchFn,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Portal rendering (fix: the settings bearer-keys table wraps rows in an
  // `overflow-x-auto` container, which clipped the absolutely-positioned
  // dropdown — "排除的服务器/分组" lists were cut off). The menu renders
  // into document.body with fixed coordinates computed from the trigger.
  const [menuRect, setMenuRect] = useState<{ top: number; left: number; width: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // ── 后端分页搜索状态（searchFn 传入时启用）──
  const [remoteItems, setRemoteItems] = useState<{ value: string; label: string }[]>([]);
  const [remoteTotal, setRemoteTotal] = useState(0);
  const [remotePage, setRemotePage] = useState(0);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const reqIdRef = useRef(0);
  const REMOTE_PAGE_SIZE = 50;

  // Debounced first-page fetch on open / search-term change.
  useEffect(() => {
    if (!searchFn || !isOpen) return;
    const id = ++reqIdRef.current;
    setRemoteLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await searchFn(searchTerm.trim(), 0, REMOTE_PAGE_SIZE);
        if (id !== reqIdRef.current) return;
        setRemoteItems(res.items);
        setRemoteTotal(res.total);
        setRemotePage(0);
      } catch {
        if (id !== reqIdRef.current) return;
        setRemoteItems([]);
        setRemoteTotal(0);
      } finally {
        if (id === reqIdRef.current) setRemoteLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchFn, isOpen, searchTerm]);

  const loadMoreRemote = async () => {
    if (!searchFn || loadingMore || remoteItems.length >= remoteTotal) return;
    const id = ++reqIdRef.current;
    setLoadingMore(true);
    const next = remotePage + 1;
    try {
      const res = await searchFn(searchTerm.trim(), next, REMOTE_PAGE_SIZE);
      if (id !== reqIdRef.current) return;
      setRemoteItems((prev) => {
        const seen = new Set(prev.map((p) => p.value));
        const merged = [...prev];
        for (const it of res.items) if (!seen.has(it.value)) merged.push(it);
        return merged;
      });
      setRemoteTotal(res.total);
      setRemotePage(next);
    } catch {
      // ignore - user can scroll again to retry
    } finally {
      if (id === reqIdRef.current) setLoadingMore(false);
    }
  };

  const onListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!searchFn) return;
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) loadMoreRemote();
  };

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const t = event.target as Node;
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(t) &&
        !(menuRef.current && menuRef.current.contains(t))
      ) {
        setIsOpen(false);
        setSearchTerm('');
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Backend mode: options come from the paginated search (already filtered
  // server-side); the prop `options` only fills selected-item labels.
  const filteredOptions = searchFn
    ? remoteItems
    : options.filter((option) =>
        option.label.toLowerCase().includes(searchTerm.toLowerCase()),
      );

  const handleToggleOption = (value: string) => {
    // v8 ignore next 1 — the menu only renders when not disabled
    if (disabled) return;

    const newSelected = selected.includes(value)
      ? selected.filter((item) => item !== value)
      : [...selected, value];

    onChange(newSelected);
  };

  const handleRemoveItem = (value: string, e: React.MouseEvent) => {
    e.stopPropagation();
    // v8 ignore next 1 — remove buttons only render when not disabled
    if (disabled) return;
    onChange(selected.filter((item) => item !== value));
  };

  const syncMenuRect = () => {
    const el = dropdownRef.current;
    // v8 ignore next 1 — the ref is set for the lifetime of the mounted component
    if (!el) return;
    const r = el.getBoundingClientRect();
    const h = menuRef.current?.offsetHeight ?? 0;
    const below = window.innerHeight - r.bottom;
    // Flip when the menu doesn't fit below but fits better above (same
    // formula as SimpleSelect — a fixed threshold left tall menus clipped
    // at the viewport bottom).
    const up = below < Math.min(h + 4, 240) && r.top > below;
    let top = up ? r.top - h - 4 : r.bottom + 4;
    // Clamp inside the viewport so a tall menu never spills off-screen.
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    setMenuRect({ top, left: r.left, width: r.width });
  };

  const handleToggleDropdown = () => {
    if (disabled) return;
    if (!isOpen) syncMenuRect();
    setIsOpen(!isOpen);
    if (!isOpen) {
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  // Reposition on window scroll/resize. (The capture-phase listener also
  // receives scroll events from the portaled menu's own list; repositioning
  // on those is harmless — coordinates don't change — just redundant renders.)
  useEffect(() => {
    if (!isOpen) return;
    const onReposition = () => syncMenuRect();
    window.addEventListener('scroll', onReposition, true);
    window.addEventListener('resize', onReposition);
    return () => {
      window.removeEventListener('scroll', onReposition, true);
      window.removeEventListener('resize', onReposition);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // After the menu mounts, re-measure: the first sync ran before the menu
  // existed (height 0), and upward placement needs the real height. A
  // ResizeObserver keeps it anchored when content height changes later
  // (search filtering shrinks/grows the list).
  useLayoutEffect(() => {
    if (!isOpen) return;
    syncMenuRect();
    const menu = menuRef.current;
    if (!menu || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => syncMenuRect());
    ro.observe(menu);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const getSelectedLabels = () => {
    return selected
      .map((value) => options.find((opt) => opt.value === value)?.label || value)
      .filter(Boolean);
  };

  return (
    <div ref={dropdownRef} className={`relative ${className}`}>
      {/* Selected items display */}
      <div
        onClick={handleToggleDropdown}
        className={`
          min-h-[38px] w-full px-3 py-1.5 border rounded-md shadow-sm
          flex flex-wrap items-center gap-1.5 cursor-pointer
          transition-all duration-200
          ${disabled ? 'bg-gray-100 cursor-not-allowed' : 'bg-white hover:border-blue-400'}
          ${isOpen ? 'border-blue-500 ring-1 ring-blue-500' : 'border-gray-300'}
        `}
      >
        {selected.length > 0 ? (
          <>
            {getSelectedLabels().map((label, index) => (
              <span
                key={selected[index]}
                className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300"
              >
                {label}
                {!disabled && (
                  <button
                    type="button"
                    onClick={(e) => handleRemoveItem(selected[index], e)}
                    className="ml-1 hover:bg-blue-200 rounded-full p-0.5 transition-colors"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
          </>
        ) : (
          <span className="text-gray-400 text-sm">{placeholder}</span>
        )}
        <div className="flex-1"></div>
        <ChevronDown
          className={`h-4 w-4 text-gray-400 transition-transform duration-200 ${isOpen ? 'transform rotate-180' : ''}`}
        />
      </div>

      {/* Dropdown menu — portaled to document.body so `overflow-x-auto`
          table wrappers and sibling stacking contexts can neither clip nor
          cover it (settings bearer keys exclude selectors, review fix). */}
      {isOpen && !disabled && menuRect && createPortal(
        <div
          ref={menuRef}
          style={{
            position: 'fixed',
            top: menuRect.top,
            left: menuRect.left,
            width: menuRect.width,
            zIndex: 1000,
          }}
          className="bg-white dark:bg-gray-800 border border-gray-300 rounded-md shadow-lg max-h-60 overflow-hidden">
          {/* Search input */}
          <div className="p-2 border-b border-gray-200 dark:border-gray-700">
            <input
              ref={inputRef}
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search..."
              className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
              onClick={(e) => e.stopPropagation()}
            />
          </div>

          {/* Options list */}
          <div
            ref={listRef}
            onScroll={onListScroll}
            className="max-h-48 overflow-y-auto"
          >
            {filteredOptions.length > 0 ? (
              filteredOptions.map((option) => {
                const isSelected = selected.includes(option.value);
                return (
                  <div
                    key={option.value}
                    onClick={() => handleToggleOption(option.value)}
                    className={`
                      px-3 py-2 cursor-pointer flex items-center justify-between
                      transition-colors duration-150
                      ${isSelected ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' : 'hover:bg-gray-100 dark:hover:bg-gray-700'}
                    `}
                  >
                    <span className="text-sm">{option.label}</span>
                    {isSelected && <Check className="h-4 w-4 text-blue-600" />}
                  </div>
                );
              })
            ) : (
              <div className="px-3 py-2 text-sm text-gray-500 text-center">
                {searchTerm ? 'No results found' : 'No options available'}
              </div>
            )}
            {searchFn && !remoteLoading && remoteItems.length < remoteTotal && (
              <div
                onClick={loadMoreRemote}
                className="px-3 py-2 text-sm text-gray-500 text-center cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 border-t border-gray-200 dark:border-gray-700"
              >
                Load more ({remoteItems.length}/{remoteTotal})
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
