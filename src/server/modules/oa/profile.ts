// WCP 个人资料与头像（店主 2026-12-06 CH1、CH6，docs/PENDING_DECISIONS.md；docs/OA.md 第 17 节）：
//   · GET /api/oa/me/profile：本人的资料（只读，有误找人事在后台改）：姓名、工号、部门（从最上级到本部门）、岗位、职务与职级、手机号、入职日期、门店、头像。
//   · PUT /api/oa/me/avatar { imageId }：换头像（图片先传成 OA 附件，小程序先裁成 1:1）；POST /api/oa/me/avatar/reset：恢复成姓名头像。都记审计。
//     头像图片的附件 ref_type = oa_avatar：在职员工都看得到（通讯录、聊天里显示）；换下来的旧图片删掉。
// 加锁（docs/LOCKING.md「即时通讯」）：换头像、恢复 = 本人的头像锁 oa_avatar:<员工>（advisory）→ 新图片的附件行（bindAttachments 锁）→ 本人的头像行（upsert）→ 删旧图片的附件行。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AvatarResult, MyProfile } from '@shared/oa-profile';
import { positionLabel } from '@shared/positions';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { bindAttachments, registerAttachmentRef } from './attachments';
import { avatarUrls } from './avatars';
import { employeeOnly, onDutyIds } from './im';
import { loadOrg, NOT_EMPLOYEE_ROLES } from './org';

const REF = 'oa_avatar';
const AvatarInput = z.object({ imageId: z.number().int().positive('请先选一张图片') });

// 头像：在职员工都看得到（专用账号、离职的看不到）
registerAttachmentRef(REF, async (db, actor) => !(NOT_EMPLOYEE_ROLES as readonly string[]).includes(actor.role) && (await onDutyIds(db, [actor.id])).length > 0);

/** 本人的头像锁：换头像、恢复成姓名头像串行 */
const lockAvatar = (tx: Tx, staffId: number) => tx`SELECT pg_advisory_xact_lock(hashtextextended(${`oa_avatar:${staffId}`}, 0))`;

/** 本人的资料 */
export async function myProfile(db: Db, staffId: number): Promise<MyProfile> {
  const org = await loadOrg(db);
  const me = org.employees.find((e) => e.staffId === staffId);
  if (!me) throw notFound('没有你的员工档案');
  const byKey = new Map(org.departments.map((d) => [d.key, d]));
  const path: string[] = [];
  const seen = new Set<string>();
  for (let k: string | null = me.department; k && byKey.has(k) && !seen.has(k); k = byKey.get(k)!.parentKey) {
    seen.add(k);
    path.unshift(byKey.get(k)!.name);
  }
  const stores = await db<{ name: string }[]>`
    SELECT st.name FROM staff_stores ss JOIN stores st ON st.id = ss.store_id WHERE ss.staff_id = ${staffId} ORDER BY st.id`;
  return {
    staffId,
    name: me.name,
    empNo: me.empNo,
    departmentPath: path,
    positionName: positionLabel(me.position),
    jobTitleName: me.jobTitleName,
    grade: me.grade,
    phone: me.phone,
    hireDate: me.hireDate,
    stores: stores.map((s) => s.name),
    avatarUrl: (await avatarUrls(db, [staffId])).get(staffId) ?? null,
  };
}

export function registerOaProfileRoutes(app: FastifyInstance, { sql }: Deps) {
  const auth = employeeOnly(sql);

  app.get('/api/oa/me/profile', { preHandler: auth }, async (req): Promise<MyProfile> => myProfile(sql, req.actor.id));

  // 换头像：同一张图再换一次照常成功（重复点不要紧）
  app.put('/api/oa/me/avatar', { preHandler: auth }, async (req): Promise<AvatarResult> => {
    const { imageId } = parse(AvatarInput, req.body);
    const me = req.actor.id;
    await sql.begin(async (tx) => {
      // 同一个人同时换两次：先拿本人的头像锁（还没有头像行时 FOR UPDATE 锁不住），拿到以后再读现在的头像（可靠性清单 R33）
      await lockAvatar(tx, me);
      const [cur] = await tx<{ attachmentId: number }[]>`SELECT attachment_id FROM oa_staff_avatars WHERE staff_id = ${me}`;
      if (cur && Number(cur.attachmentId) === imageId) return;
      const [img] = await tx<{ mime: string }[]>`SELECT mime FROM oa_attachments WHERE id = ${imageId}`;
      if (!img?.mime.startsWith('image/')) throw unprocessable('ATTACHMENT_INVALID', '头像要选一张图片');
      await bindAttachments(tx, [imageId], req.actor, { type: REF, id: me });
      await tx`
        INSERT INTO oa_staff_avatars (staff_id, attachment_id) VALUES (${me}, ${imageId})
        ON CONFLICT (staff_id) DO UPDATE SET attachment_id = EXCLUDED.attachment_id, updated_at = now()`;
      if (cur) await tx`DELETE FROM oa_attachments WHERE id = ${cur.attachmentId} AND ref_type = ${REF}`;
      await writeAudit(tx, { staffId: me, action: 'oa_avatar', targetType: 'staff', targetId: me, detail: { summary: '换了头像', attachmentId: imageId }, ip: req.ip });
    });
    return { avatarUrl: (await avatarUrls(sql, [me])).get(me) ?? null };
  });

  // 恢复成姓名头像：没换过的照常成功
  app.post('/api/oa/me/avatar/reset', { preHandler: auth }, async (req): Promise<AvatarResult> => {
    const me = req.actor.id;
    await sql.begin(async (tx) => {
      await lockAvatar(tx, me);
      const [cur] = await tx<{ attachmentId: number }[]>`DELETE FROM oa_staff_avatars WHERE staff_id = ${me} RETURNING attachment_id`;
      if (!cur) return;
      await tx`DELETE FROM oa_attachments WHERE id = ${cur.attachmentId} AND ref_type = ${REF}`;
      await writeAudit(tx, { staffId: me, action: 'oa_avatar', targetType: 'staff', targetId: me, detail: { summary: '恢复成姓名头像' }, ip: req.ip });
    });
    return { avatarUrl: null };
  });
}
