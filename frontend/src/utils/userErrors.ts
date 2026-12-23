/**
 * 后端用户管理错误信息 → i18n 映射。
 * 后端返回英文哨兵串（如 "Username 'x' already exists"），在此按模式
 * 匹配并翻译；未匹配的原样透传（兜底）。
 */
export const mapUserError = (
  message: string | undefined | null,
  t: import('i18next').TFunction,
): string => {
  if (!message) return '';
  const m = message.match(/Username '(.+?)' already exists/);
  if (m) return t('users.usernameExists', { name: m[1] });
  if (message.includes('already exists')) return t('users.usernameExists', { name: '' });
  if (message.includes('Username must not be empty')) return t('users.usernameRequired');
  if (message.includes('Password must not be empty') || message.includes('password must not be empty'))
    return t('users.passwordRequired');
  if (message.includes('cannot suspend your own account')) return t('users.perm.cannotSuspendSelf');
  if (message.includes("'admin' account is reserved")) return t('users.adminRenameLocked');
  if (message.includes('cannot suspend the last admin') || message.includes('cannot delete the last admin') || message.includes('cannot demote the last admin'))
    return t('users.perm.lastAdminGuard');
  if (message.includes('Permission denied')) return t('errors.permissionDenied');
  if (message.includes('Admin access required')) return t('users.adminRequired');
  if (message.includes('Account is suspended')) return t('users.perm.accountSuspended');
  return message;
};
