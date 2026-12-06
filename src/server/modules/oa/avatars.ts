// 员工头像的地址（店主 2026-12-06 CH1）：通讯录、聊天、个人资料共用。换头像的接口在 profile.ts。
import type { Db } from '../../db';

const avatarUrl = (id: number, hasThumb: boolean) => (hasThumb ? `/api/oa/attachments/${id}/thumb` : `/api/oa/attachments/${id}`);

/** 一批员工的头像地址（没换过的不在里面） */
export async function avatarUrls(db: Db, staffIds: readonly number[]): Promise<Map<number, string>> {
  const ids = [...new Set(staffIds)];
  if (!ids.length) return new Map();
  const rows = await db<{ staffId: number; attachmentId: number; hasThumb: boolean }[]>`
    SELECT v.staff_id, v.attachment_id, a.thumb IS NOT NULL AS has_thumb
    FROM oa_staff_avatars v JOIN oa_attachments a ON a.id = v.attachment_id WHERE v.staff_id IN ${db(ids)}`;
  return new Map(rows.map((r) => [Number(r.staffId), avatarUrl(Number(r.attachmentId), r.hasThumb)]));
}
