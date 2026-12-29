// 管家会员的主账号归属与手机号可见范围，名单、查询和历史服务档案共用。
import { maskPhone } from '@shared/labels';
import { can } from '@shared/permissions';
import type { Db } from '../../db';
import type { Actor } from '../../lib/context';
import { WorkspaceError } from './validation';

/** 历史记录保留原来的关联，只在读取时沿合并关系找到主账号。 */
export async function canonicalMemberId(db: Db, id: number): Promise<number | null> {
  const seen = new Set<number>();
  for (let depth = 0; depth < 30 && !seen.has(id); depth++) {
    seen.add(id);
    const [row] = await db`SELECT id,merged_into_id FROM members WHERE id=${id}`;
    if (!row) return null;
    if (row.mergedIntoId == null) return Number(row.id);
    id = Number(row.mergedIntoId);
  }
  throw new WorkspaceError('系统会员合并关系异常，请联系经理核对', 409);
}

/**
 * 没有「查找与查看会员」权限的人看会员名单时，还没建管家服务档案的会员手机号打码（8.0.18 整合）：
 * 看全体会员的档阶、余额、到访是店主定的（GJ13、GJ18、GJ26），手机号不在那几项里；
 * 已经建了服务档案的是服务要用的，照旧显示。
 */
export function maskUnservedPhone<T extends { phone: string; profiles: unknown[] }>(member: T, actor: Actor): T {
  if (can(actor, 'member.read') || member.profiles.length || !member.phone) return member;
  return { ...member, phone: maskPhone(member.phone) };
}

/** 一批编号各自落到哪位主账号（沿「合并到」走到头）；不存在的不在结果里。 */
export async function canonicalMemberIds(db: Db, ids: number[]): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  const wanted = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!wanted.length) return result;
  const rows = await db<{ origin: number; id: number; depth: number }[]>`WITH RECURSIVE chain AS (
      SELECT m.id AS origin,m.id,m.merged_into_id,0 AS depth FROM members m WHERE m.id = ANY(${wanted}::bigint[])
      UNION ALL
      SELECT c.origin,m.id,m.merged_into_id,c.depth+1 FROM chain c JOIN members m ON m.id=c.merged_into_id
      WHERE c.depth < 30
    ) SELECT origin,id,depth FROM chain WHERE merged_into_id IS NULL`;
  for (const row of rows) result.set(Number(row.origin), Number(row.id));
  return result;
}
