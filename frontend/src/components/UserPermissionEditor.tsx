import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import {
  PERMISSION_TREE,
  collectKeys,
  PermNode,
} from '@/utils/domainAccess';

export type PermissionPoints = string[];

interface UserPermissionEditorProps {
  value: PermissionPoints;
  onChange: (next: PermissionPoints) => void;
  disabled?: boolean;
}

/**
 * 权限点树形编辑器：父节点 = 菜单（可展开），子节点 = 功能点，可多层。
 * - 勾选父节点 = 授予整棵子树（写入父 key，后端 point.* 前缀放行）
 * - 父节点三态：全选 ✓ / 部分选中 − / 未选 空
 * 管理员不渲染此组件（admin 隐式全权）。
 */
const UserPermissionEditor: React.FC<UserPermissionEditorProps> = ({ value, onChange, disabled }) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const expandableKeys = PERMISSION_TREE.filter((n) => n.children?.length).map((n) => n.key);
  const allExpanded = expandableKeys.every((k) => expanded[k]);

  const nodeState = (node: PermNode): 'all' | 'some' | 'none' => {
    if (value.includes(node.key)) return 'all';
    if (!node.children?.length) return value.includes(node.key) ? 'all' : 'none';
    const keys = collectKeys(node).filter((k) => k !== node.key);
    const count = keys.filter((k) => value.includes(k)).length;
    if (count === 0) return 'none';
    return count === keys.length ? 'all' : 'some';
  };

  const toggleNode = (node: PermNode) => {
    const state = nodeState(node);
    const subtree = collectKeys(node);
    if (state === 'all') {
      // 全选 → 清空整棵子树
      onChange(value.filter((k) => !subtree.includes(k)));
    } else {
      // 未选/部分 → 授予整棵子树（写父 key 即可，后端前缀放行；同时写入
      // 子 key 让 UI 状态自洽）
      const next = new Set(value);
      subtree.forEach((k) => next.add(k));
      onChange([...next]);
    }
  };

  const toggleLeaf = (key: string) => {
    onChange(value.includes(key) ? value.filter((k) => k !== key) : [...value, key]);
  };

  const renderNode = (node: PermNode, depth: number): React.ReactNode => {
    const state = nodeState(node);
    const hasChildren = !!node.children?.length;
    const isOpen = expanded[node.key] ?? false;
    return (
      <div key={node.key}>
        <div
          className="flex items-center gap-2 p-1.5 rounded-md hover:bg-gray-100 dark:hover:bg-[var(--hub-item,rgba(255,255,255,0.05))]"
          style={{ paddingLeft: depth * 20 + 6 }}
        >
          {hasChildren ? (
            <button
              type="button"
              className="hub-icon-btn sm"
              style={{ width: 20, height: 20 }}
              onClick={() => setExpanded((p) => ({ ...p, [node.key]: !isOpen }))}
              tabIndex={-1}
            >
              {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : (
            <span style={{ width: 20, flexShrink: 0 }} />
          )}
          <input
            type="checkbox"
            checked={state === 'all'}
            ref={(el) => {
              if (el) el.indeterminate = state === 'some';
            }}
            onChange={() => (hasChildren ? toggleNode(node) : toggleLeaf(node.key))}
            disabled={disabled}
            className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded"
          />
          <span
            className="text-gray-700 truncate"
            style={{ fontSize: depth === 0 ? 13 : 12.5, fontWeight: depth === 0 ? 500 : 400 }}
          >
            {t(node.labelKey)}
          </span>
        </div>
        {hasChildren && isOpen && node.children!.map((c) => renderNode(c, depth + 1))}
      </div>
    );
  };

  return (
    <div className="border-t border-gray-100 dark:border-gray-700 pt-4 mt-2">
      <p className="text-xs text-gray-500 uppercase font-semibold tracking-wider mb-1">
        {t('users.perm.title')}
      </p>
      <p className="text-xs text-gray-400 mb-3">{t('users.perm.hint')}</p>
      <div className="flex items-center gap-2 mb-2">
        <button
          type="button"
          className="hub-btn sm"
          disabled={disabled}
          onClick={() => {
            const next: Record<string, boolean> = {};
            expandableKeys.forEach((k) => (next[k] = !allExpanded));
            setExpanded(next);
          }}
        >
          {allExpanded ? t('users.perm.collapseAll') : t('users.perm.expandAll')}
        </button>
      </div>
      <div className="space-y-0.5">
        {PERMISSION_TREE.map((n) => renderNode(n, 0))}
      </div>
    </div>
  );
};

export default UserPermissionEditor;
