/**
 * B13/T14.3 技能历史修订纯函数（移植上游 #1833 utils/skillRevision.ts，
 * 桌面差异：SkillRevision 类型本地定义；语言取 i18n.language）。
 */
import type { TFunction } from 'i18next';

export interface RevisionFileDigest {
  path: string;
  digest: string;
}

export type SkillFileChange = 'changed' | 'notCurrent';

/** 修订时间格式化（medium 日期 + 短时间；无效值返回 undefined）。 */
export const formatRevisionDate = (value: string | undefined, language: string) => {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? undefined
    : new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

/** 修订者标签（桌面无 actor 写入场景——保留上游签名以对齐移植面）。 */
export const revisionActorLabel = (
  t: TFunction,
  actor?: { username: string; keyName?: string } | null,
) =>
  actor
    ? actor.keyName
      ? t('skills.revisionActorKey', { username: actor.username, key: actor.keyName })
      : actor.username
    : t('skills.revisionUnknownActor');

/**
 * 文件级比对：viewed 修订 vs 当前版本。path 是任意文件名（如 `constructor`），
 * 用 Map 而非对象查找。
 */
export const compareRevisionFiles = (
  viewed: RevisionFileDigest[],
  current: RevisionFileDigest[],
) => {
  const currentDigests = new Map(current.map(({ path, digest }) => [path, digest]));
  const changes = new Map<string, SkillFileChange>();
  for (const { path, digest } of viewed) {
    const currentDigest = currentDigests.get(path);
    if (currentDigest === undefined) changes.set(path, 'notCurrent');
    else if (currentDigest !== digest) changes.set(path, 'changed');
  }
  const viewedPaths = new Set(viewed.map(({ path }) => path));
  return {
    changes,
    /** 当前版本有而所选修订没有的文件。 */
    added: current.map(({ path }) => path).filter((path) => !viewedPaths.has(path)),
  };
};

/**
 * 请求竞态守卫：只有最后一次请求生效。start 使早前请求全部失效并返回
 * 「本次是否仍有效」检查；cancel 使全部失效（结果不再需要时）。
 */
export const createLatestRequest = () => {
  let latest = 0;
  return {
    start: () => {
      const request = ++latest;
      return () => request === latest;
    },
    cancel: () => {
      latest += 1;
    },
  };
};
