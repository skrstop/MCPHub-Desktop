import { useTranslation } from 'react-i18next';

export default function UserGroupSelection({
  options,
  selected,
  disabled,
  onChange,
  hint,
}: {
  options: string[];
  selected: string[];
  disabled?: boolean;
  onChange: (groups: string[]) => void;
  /** 提示文案；缺省用 MCP 分组分享提示（ServerForm 语义），用户表单传 users.userGroupsHint。 */
  hint?: string;
}) {
  const { t } = useTranslation();
  const groups = [...new Set([...options, ...selected])].sort();
  return (
    <fieldset disabled={disabled} className="mb-4">
      <legend className="text-sm font-medium">{t('users.userGroups')}</legend>
      <p className="text-xs text-gray-500 mt-1 mb-2">{hint ?? t('users.shareUserGroupsHint')}</p>
      {groups.map((group) => (
        <label key={group} className="flex items-center gap-2 py-1 text-sm">
          <input
            type="checkbox"
            checked={selected.includes(group)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...selected, group]
                  : selected.filter((name) => name !== group),
              )
            }
          />
          {group}
        </label>
      ))}
    </fieldset>
  );
}
