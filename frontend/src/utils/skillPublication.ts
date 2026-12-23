import type { Group, Skill } from '@/types';
import type { SkillPublicationUpdate } from '@/services/skillService';

export type SkillVisibility = 'private' | 'group' | 'public';

export type SkillsDeliveryMode = 'native' | 'tools' | 'both' | 'off';

/** 技能↔分组关联双形态匹配：skills.group_ids 存分组 id 或 name（后端
 * update_skill_sharing / published_skills 均按 id||name 命中）。 */
export function isGroupLink(linkId: string, group: Pick<Group, 'id' | 'name'>): boolean {
  return linkId === group.id || linkId === group.name;
}

/** 把 name 形态的关联归一化为 group.id（未知分组原样保留，交后端校验）。 */
export function normalizeGroupIds(ids: string[] | undefined, groups: Group[]): string[] {
  return (ids ?? []).map((gid) => groups.find((g) => isGroupLink(gid, g))?.id ?? gid);
}

export interface SkillPublicationLike {
  enabled?: boolean;
  global?: boolean;
  groupIds?: string[];
}

export const skillDeliveryLabels = {
  native: 'groups.skillsDeliveryNative',
  tools: 'groups.skillsDeliveryTools',
  both: 'groups.skillsDeliveryBoth',
  off: 'groups.skillsDeliveryOff',
} satisfies Record<SkillsDeliveryMode, string>;

export function skillPublicationStatus(publication: SkillPublicationLike, groups: Group[]) {
  const groupIds = publication.groupIds ?? [];
  const configured = groupIds.length + Number(publication.global ?? false);
  const available =
    Number(publication.global ?? false) +
    groups.filter(
      (group) =>
        group.skillsDelivery !== 'off' && groupIds.some((gid) => isGroupLink(gid, group)),
    ).length;
  const label = !configured
    ? 'skills.unpublished'
    : !publication.enabled
      ? 'skills.paused'
      : available
        ? 'skills.published'
        : 'skills.noAvailableEndpoints';
  return { configured, available, label };
}

export function skillPublicationTone(label: string): 'ok' | 'warn' | 'muted' {
  if (label === 'skills.published') return 'ok';
  if (label === 'skills.paused') return 'warn';
  return 'muted';
}

export function skillPublicationFeedbackKey(
  before: SkillPublicationLike,
  after: SkillPublicationLike,
):
  | 'skills.publishedSuccess'
  | 'skills.unpublishedSuccess'
  | 'skills.pausedSuccess'
  | 'skills.resumedSuccess'
  | 'skills.publicationSaved' {
  const beforeConfigured = (before.groupIds ?? []).length + Number(before.global ?? false);
  const afterConfigured = (after.groupIds ?? []).length + Number(after.global ?? false);
  if (beforeConfigured === 0 && afterConfigured > 0 && after.enabled) {
    return 'skills.publishedSuccess';
  }
  if (beforeConfigured > 0 && afterConfigured === 0) {
    return 'skills.unpublishedSuccess';
  }
  if (before.enabled && !after.enabled && afterConfigured > 0) {
    return 'skills.pausedSuccess';
  }
  if (!before.enabled && after.enabled && afterConfigured > 0) {
    return 'skills.resumedSuccess';
  }
  return 'skills.publicationSaved';
}

export function buildSkillPublicationUpdate(options: {
  skill: Pick<Skill, 'enabled' | 'global' | 'groupIds'>;
  destination: {
    global: boolean;
    groupIds: string[];
    visibility: SkillVisibility;
    sharedWithUsers: string[];
    sharedWithUserGroups: string[];
  };
  mutableGroupIds: ReadonlySet<string>;
  isAdmin: boolean;
  enabled: boolean;
  preserveEnabled?: boolean;
}): SkillPublicationUpdate {
  const { skill, destination, mutableGroupIds, isAdmin, enabled, preserveEnabled } = options;
  const groupIds = destination.groupIds.filter((id) => mutableGroupIds.has(id));
  const globalValue = isAdmin ? destination.global : (skill.global ?? false);
  const hasVisibleTargets =
    globalValue ||
    groupIds.length > 0 ||
    (skill.groupIds ?? []).some((id) => !mutableGroupIds.has(id));
  return {
    enabled: preserveEnabled ? enabled : enabled && hasVisibleTargets,
    global: globalValue,
    groupIds,
    visibility: destination.visibility,
    sharedWithUsers: destination.visibility === 'group' ? destination.sharedWithUsers : [],
    sharedWithUserGroups:
      destination.visibility === 'group' ? destination.sharedWithUserGroups : [],
  };
}
