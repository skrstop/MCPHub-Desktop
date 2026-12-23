// #1777 用户组前端唯一 REST 面：7 个 REST 封装（组件不直接调 api）。
// ⚠️ apiGet/apiPost/apiPut/apiDelete 只是 apiRequest<T> 的别名，返回 Promise<T>
// 而非 Promise<ApiResponse<T>> —— 一律不传类型实参，结果显式标注 ApiResponse<X> 再返回。
import { apiGet, apiPost, apiPut, apiDelete } from '@/utils/fetchInterceptor';
import type { ApiResponse } from '@/utils/fetchInterceptor';
import type { UserGroupSummary, UserGroupMemberSummary } from '@/types';

/** 组名进路径前必须编码（含 `/` 的组名不误切段；tauriClient 侧 decodeURIComponent 往返）。 */
const seg = (name: string) => encodeURIComponent(name);

export async function listUserGroups(): Promise<ApiResponse<UserGroupSummary[]>> {
  const r: ApiResponse<UserGroupSummary[]> = await apiGet('/user-groups');
  return r;
}

export async function getUserGroup(name: string): Promise<ApiResponse<UserGroupSummary>> {
  const r: ApiResponse<UserGroupSummary> = await apiGet(`/user-groups/${seg(name)}`);
  return r;
}

export async function createUserGroup(
  input: { name: string; description?: string },
): Promise<ApiResponse<UserGroupSummary>> {
  const r: ApiResponse<UserGroupSummary> = await apiPost('/user-groups', input);
  return r;
}

export async function updateUserGroup(
  name: string,
  input: { name?: string; description?: string },
): Promise<ApiResponse<UserGroupSummary>> {
  const r: ApiResponse<UserGroupSummary> = await apiPut(`/user-groups/${seg(name)}`, input);
  return r;
}

export async function deleteUserGroup(name: string): Promise<ApiResponse> {
  const r: ApiResponse = await apiDelete(`/user-groups/${seg(name)}`);
  return r;
}

export async function listUserGroupMembers(
  name: string,
): Promise<ApiResponse<UserGroupMemberSummary[]>> {
  const r: ApiResponse<UserGroupMemberSummary[]> = await apiGet(`/user-groups/${seg(name)}/members`);
  return r;
}

export async function setUserGroupMembers(
  name: string,
  usernames: string[],
): Promise<ApiResponse<UserGroupMemberSummary[]>> {
  // body 必须是 `{ usernames }` 对象（PUT 全量替换；裸数组会映射成 usernames: []）。
  const r: ApiResponse<UserGroupMemberSummary[]> = await apiPut(
    `/user-groups/${seg(name)}/members`,
    { usernames },
  );
  return r;
}
