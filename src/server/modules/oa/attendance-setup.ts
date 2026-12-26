// OA-04 考勤组、班次、打卡点（docs/OA.md 第 7 节；需求文档四（一）、四（二））：后台「人事与办公 → 考勤设置」。
//   · 班次：上下班时间（下班不晚于上班 = 跨天班）、休息段、打卡窗口的几个时长（默认值 OA9）；时间与窗口说不通的不让存（shiftProblem）。
//   · 打卡点：经纬度、有效半径；员工打卡时按距离判断（OA-06）。
//   · 考勤组：用哪几个打卡点、GPS / 人脸两个开关、成员（一人一组）。
// 都按门店分，不删只停用；改的时候带版本，别人先改过就拒绝。
// 新建带操作编号（结果待确认时原样重提只建一个，或确认作废后再重新填写）；修改带版本。
// 加锁（docs/LOCKING.md「考勤设置」）：操作编号（新建）→ 门店的考勤设置咨询锁（三样的保存之间串行）→ 全部总裁行 → 成员（员工行 FOR NO KEY UPDATE，按编号）
// → 要改的那一行（FOR UPDATE）→ 成员原来所在的组（按编号 FOR UPDATE，版本加一）。

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  OA_LOCATION_RADIUS_DEFAULT,
  OA_SHIFT_NAME_MAX,
  SHIFT_WINDOW_DEFAULTS,
  shiftProblem,
  type AttendanceSetup,
  type AttendanceSetupSaved,
  type OaAttendanceGroup,
  type OaLocation,
  type OaShift,
} from '@shared/oa';
import { shiftTimeText } from '@shared/technician-admin';
import type { Db, Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { claimOp, saveErpOp, type ErpOpKey } from '../../lib/op-keys';
import { onDuplicate } from '../../lib/duplicate';
import { overlapProblem } from './schedule-overlap';
import { NOT_EMPLOYEE_ROLES } from './org';

const manage = guard('hr.attendance');

export const lockSetup = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext(${currentStoreId() === DEFAULT_STORE_ID ? 'oa_attendance_setup' : `oa_attendance_setup:${currentStoreId()}`}))`;

const minute = (label: string) => z.number(`请填写${label}`).int().min(0, `${label}不正确`).max(1439, `${label}不正确`);
const span = (label: string, max: number) => z.number(`请填写${label}`).int().min(0, `${label}不能是负数`).max(max, `${label}最多 ${max} 分钟`);
const version = z.number().int().positive().optional();
/** 新建带操作编号（修改不带，靠版本） */
const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试').optional();
/** 新建时页面所在的门店：结果待确认的请求换了门店再重提时拒绝，不把 A 店的设置建到 B 店（Codex 审查 56b128b） */
const storeId = z.number().int().positive().optional();

const ShiftInput = z
  .object({
    name: z.string().trim().min(1, '请填写班次的名字').max(OA_SHIFT_NAME_MAX, `班次的名字最多 ${OA_SHIFT_NAME_MAX} 个字`),
    startMinute: minute('上班时间'),
    endMinute: minute('下班时间'),
    restStartMinute: minute('休息开始').nullable().default(null),
    restEndMinute: minute('休息结束').nullable().default(null),
    inAdvanceMinutes: span('上班卡可提前', 720).default(SHIFT_WINDOW_DEFAULTS.inAdvanceMinutes),
    lateGraceMinutes: span('迟到弹性', 240).default(SHIFT_WINDOW_DEFAULTS.lateGraceMinutes),
    inAfterMinutes: span('上班窗口在上班后再开', 480).default(SHIFT_WINDOW_DEFAULTS.inAfterMinutes),
    outBeforeMinutes: span('下班窗口在下班前开始', 480).default(SHIFT_WINDOW_DEFAULTS.outBeforeMinutes),
    outDelayMinutes: span('下班卡可延后', 720).default(SHIFT_WINDOW_DEFAULTS.outDelayMinutes),
    active: z.boolean().default(true),
    version,
    clientKey,
    storeId,
  })
  .superRefine((s, ctx) => {
    const problem = shiftProblem(s);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

const LocationInput = z.object({
  name: z.string().trim().min(1, '请填写打卡点的名字').max(30, '打卡点的名字最多 30 个字'),
  address: z.string().trim().max(100, '地址最多 100 个字').default(''),
  lat: z.number('请填写纬度').min(-90, '纬度在 -90 到 90 之间').max(90, '纬度在 -90 到 90 之间'),
  lng: z.number('请填写经度').min(-180, '经度在 -180 到 180 之间').max(180, '经度在 -180 到 180 之间'),
  radiusM: z.number().int().min(10, '有效半径至少 10 米').max(3000, '有效半径最多 3000 米').default(OA_LOCATION_RADIUS_DEFAULT),
  active: z.boolean().default(true),
  version,
  clientKey,
  storeId,
});

const GroupInput = z.object({
  name: z.string().trim().min(1, '请填写考勤组的名字').max(20, '考勤组的名字最多 20 个字'),
  gpsRequired: z.boolean().default(true),
  faceRequired: z.boolean().default(false),
  active: z.boolean().default(true),
  locationIds: z.array(z.number().int().positive()).max(50, '一个考勤组最多 50 个打卡点').default([]),
  memberIds: z.array(z.number().int().positive()).max(2000).default([]),
  version,
  clientKey,
  storeId,
});

/** 本店在职员工（专用账号、系统账号不算）；s 是 staff 表 */
export const storeEmployee = (db: Db) => db`
  s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES})
  AND (EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND x.store_id = ${currentStoreId()})
       OR (NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) AND ${currentStoreId()}::bigint = ${DEFAULT_STORE_ID}::bigint))`;

export const SHIFT_COLS = (db: Db) => db`id, name, start_minute, end_minute, rest_start_minute, rest_end_minute, in_advance_minutes, late_grace_minutes,
  in_after_minutes, out_before_minutes, out_delay_minutes, active, version`;

async function loadSetup(db: Db): Promise<AttendanceSetup> {
  const store = currentStoreId();
  const shifts = await db<OaShift[]>`SELECT ${SHIFT_COLS(db)} FROM oa_shifts WHERE store_id = ${store} ORDER BY active DESC, start_minute, id`;
  const locations = await db<(Omit<OaLocation, 'lat' | 'lng'> & { lat: string; lng: string })[]>`
    SELECT id, name, address, lat, lng, radius_m, active, version FROM oa_locations WHERE store_id = ${store} ORDER BY active DESC, id`;
  const groups = await db<Omit<OaAttendanceGroup, 'locationIds' | 'memberIds'>[]>`
    SELECT id, name, gps_required, face_required, active, version FROM oa_attendance_groups WHERE store_id = ${store} ORDER BY active DESC, id`;
  const links = await db<{ groupId: number; locationId: number }[]>`
    SELECT gl.group_id, gl.location_id FROM oa_group_locations gl JOIN oa_attendance_groups g ON g.id = gl.group_id WHERE g.store_id = ${store} ORDER BY gl.location_id`;
  const employees = await db<{ staffId: number; name: string; position: AttendanceSetup['employees'][number]['position']; groupId: number | null }[]>`
    SELECT s.id AS staff_id, s.display_name AS name, s.position, m.group_id
    FROM staff s
    LEFT JOIN oa_group_members m ON m.staff_id = s.id AND m.group_id IN (SELECT id FROM oa_attendance_groups WHERE store_id = ${store})
    WHERE ${storeEmployee(db)}
    ORDER BY s.id`;
  return {
    shifts,
    locations: locations.map((l) => ({ ...l, id: Number(l.id), lat: Number(l.lat), lng: Number(l.lng) })),
    groups: groups.map((g) => ({
      ...g,
      id: Number(g.id),
      locationIds: links.filter((x) => Number(x.groupId) === Number(g.id)).map((x) => Number(x.locationId)),
      memberIds: employees.filter((e) => e.groupId !== null && Number(e.groupId) === Number(g.id)).map((e) => Number(e.staffId)),
    })),
    employees: employees.map((e) => ({ staffId: Number(e.staffId), name: e.name, position: e.position, groupId: e.groupId === null ? null : Number(e.groupId) })),
  };
}

/** 改的时候带版本：别人先改过（或停用了）就拒绝，免得覆盖 */
function checkVersion(row: { version: number } | undefined, expected: number | undefined, what: string) {
  if (!row) throw notFound(`${what}不存在，请刷新`);
  if (expected === undefined) throw unprocessable('VERSION_REQUIRED', '缺少版本，请刷新后再改');
  if (row.version !== expected) throw conflict('VERSION_CONFLICT', `这个${what}刚被别人改过，请刷新后再改`);
}

/** 班次、打卡点、考勤组：提示里的叫法、审计里的叫法与动作、重名的约束 */
const KINDS = {
  shift: { what: '班次', title: '考勤班次', action: 'oa_shift_saved', targetType: 'oa_shift', nameUq: 'oa_shifts_name_uq' },
  location: { what: '打卡点', title: '打卡点', action: 'oa_location_saved', targetType: 'oa_location', nameUq: 'oa_locations_name_uq' },
  group: { what: '考勤组', title: '考勤组', action: 'oa_group_saved', targetType: 'oa_attendance_group', nameUq: 'oa_attendance_groups_name_uq' },
} as const;

/** 写完的那一行：审计里记改之前、改之后（不含版本、编号、门店），about 接在「新建考勤班次「早班」」后面 */
interface Written {
  id: number;
  before: object | undefined;
  after?: object;
  about: string;
}
type SetupInput = z.infer<typeof ShiftInput> | z.infer<typeof LocationInput> | z.infer<typeof GroupInput>;

export function registerOaAttendanceSetupRoutes(app: FastifyInstance, { sql, config }: Deps) {
  app.get('/api/oa/attendance/setup', { preHandler: manage }, async () => loadSetup(sql));

  /**
   * 三样共用的保存。新建的操作编号（与 OA-02 批量开通同一个做法）：同一编号原样重提返回原来建的那一行；换了内容拒绝；确认作废过的拒绝。
   * 认领编号 → 锁考勤设置 → write 写这一行（新建的写完调 created 记下编号）→ 记审计 → 返回整份设置
   */
  const save = async (
    kind: keyof typeof KINDS,
    id: number | null,
    input: SetupInput,
    by: { actorId: number; ip: string },
    write: (tx: Tx, created: (newId: number) => Promise<void>) => Promise<Written>,
  ): Promise<AttendanceSetupSaved> => {
    const { what, title, action, targetType, nameUq } = KINDS[kind];
    const { version: _v, clientKey, storeId, ...content } = input;
    return sql
      .begin(async (tx) => {
        let op: ErpOpKey | null = null;
        if (id === null) {
          if (!clientKey) throw unprocessable('CLIENT_KEY_REQUIRED', '缺少操作编号，请刷新页面后重试');
          if (storeId !== currentStoreId()) throw conflict('STORE_SWITCHED', '这一条是在别的门店新建的：请换回那家门店再查回或重新提交');
          op = { key: clientKey, type: 'oa_attendance_setup', requestHash: hashRequest({ kind, ...input, clientKey: undefined, version: undefined }), staffId: by.actorId };
          const done = await claimOp(tx, op, { mismatch: '该操作编号已用于另一次操作，请刷新页面后重新填写' });
          if (done !== null) return { ...(await loadSetup(tx)), created: { kind, id: done, replayed: true } };
        }
        await lockSetup(tx);
        const row = await write(tx, (newId) => saveErpOp(tx, op!, newId));
        const summary = `${id === null ? '新建' : '修改'}${title}「${input.name}」${row.about}${input.active ? '' : '（已停用）'}`;
        await writeAudit(tx, { staffId: by.actorId, action, targetType, targetId: row.id, detail: { before: row.before ?? null, after: { ...content, ...row.after }, summary }, ip: by.ip });
        return { ...(await loadSetup(tx)), created: id === null ? { kind, id: row.id, replayed: false } : null };
      })
      .catch(onDuplicate({ [nameUq]: () => conflict('NAME_TAKEN', `已经有叫「${input.name}」的${what}（停用的也算），请换一个名字`) }));
  };
  type SaveOne = (id: number | null, req: FastifyRequest) => Promise<AttendanceSetupSaved>;
  const create = (saveOne: SaveOne) => async (req: FastifyRequest, reply: FastifyReply) => {
    const out = await saveOne(null, req);
    reply.code(201);
    return out;
  };
  const update = (saveOne: SaveOne) => async (req: FastifyRequest) => saveOne(parse(idParam, req.params).id, req);

  // ── 班次 ──
  const saveShift: SaveOne = (id, req) => {
    const s = parse(ShiftInput, req.body);
    const actorId = req.actor.id;
    return save('shift', id, s, { actorId, ip: req.ip }, async (tx, created) => {
      let shiftId = id;
      let before: OaShift | undefined;
      if (shiftId === null) {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO oa_shifts (name, start_minute, end_minute, rest_start_minute, rest_end_minute, in_advance_minutes, late_grace_minutes,
                                 in_after_minutes, out_before_minutes, out_delay_minutes, active, created_by, updated_by)
          VALUES (${s.name}, ${s.startMinute}, ${s.endMinute}, ${s.restStartMinute}, ${s.restEndMinute}, ${s.inAdvanceMinutes}, ${s.lateGraceMinutes},
                  ${s.inAfterMinutes}, ${s.outBeforeMinutes}, ${s.outDelayMinutes}, ${s.active}, ${actorId}, ${actorId})
          RETURNING id`;
        shiftId = Number(row!.id);
        await created(shiftId);
      } else {
        [before] = await tx<OaShift[]>`SELECT ${SHIFT_COLS(tx)} FROM oa_shifts WHERE id = ${shiftId} AND store_id = ${currentStoreId()} FOR UPDATE`;
        checkVersion(before, s.version, '班次');
        await tx`
          UPDATE oa_shifts SET name = ${s.name}, start_minute = ${s.startMinute}, end_minute = ${s.endMinute},
                 rest_start_minute = ${s.restStartMinute}, rest_end_minute = ${s.restEndMinute},
                 in_advance_minutes = ${s.inAdvanceMinutes}, late_grace_minutes = ${s.lateGraceMinutes}, in_after_minutes = ${s.inAfterMinutes},
                 out_before_minutes = ${s.outBeforeMinutes}, out_delay_minutes = ${s.outDelayMinutes}, active = ${s.active},
                 version = version + 1, updated_by = ${actorId}, updated_at = now()
          WHERE id = ${shiftId}`;
        // 改了时间或打卡窗口：今天起用这个班次的排班重新核对（排班照着班次的当前设置算，OA-05）
        const timesChanged = (['startMinute', 'endMinute', 'inAdvanceMinutes', 'outDelayMinutes'] as const).some((k) => before![k] !== s[k]);
        if (timesChanged) {
          const today = todayIn(config.timezone);
          const used = await tx<{ staffId: number; last: string }[]>`
            SELECT staff_id, max(work_date)::text AS last FROM oa_schedules WHERE shift_id = ${shiftId} AND work_date >= ${today} GROUP BY staff_id`;
          const last = used
            .map((u) => u.last)
            .sort()
            .at(-1)!;
          const usedIds = used.map((u) => Number(u.staffId));
          const problem = used.length ? ((await overlapProblem(tx, usedIds, today, last, 'intended')) ?? (await overlapProblem(tx, usedIds, today, last, 'published'))) : null;
          if (problem) throw unprocessable('SCHEDULE_OVERLAP', `改了以后已排的班会重叠：${problem}。先到「排班」里调开或勾「连班」再改`);
        }
      }
      return { id: shiftId, before, about: shiftTimeText(s) };
    });
  };
  app.post('/api/oa/attendance/shifts', { preHandler: manage }, create(saveShift));
  app.put('/api/oa/attendance/shifts/:id', { preHandler: manage }, update(saveShift));

  // ── 打卡点 ──
  const saveLocation: SaveOne = (id, req) => {
    const l = parse(LocationInput, req.body);
    const actorId = req.actor.id;
    const lat = l.lat.toFixed(6);
    const lng = l.lng.toFixed(6);
    return save('location', id, l, { actorId, ip: req.ip }, async (tx, created) => {
      let locationId = id;
      let before: Record<string, unknown> | undefined;
      if (locationId === null) {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO oa_locations (name, address, lat, lng, radius_m, active, created_by, updated_by)
          VALUES (${l.name}, ${l.address}, ${lat}, ${lng}, ${l.radiusM}, ${l.active}, ${actorId}, ${actorId}) RETURNING id`;
        locationId = Number(row!.id);
        await created(locationId);
      } else {
        const [row] = await tx<{ name: string; address: string; lat: string; lng: string; radiusM: number; active: boolean; version: number }[]>`
          SELECT name, address, lat, lng, radius_m, active, version FROM oa_locations WHERE id = ${locationId} AND store_id = ${currentStoreId()} FOR UPDATE`;
        checkVersion(row, l.version, '打卡点');
        before = row;
        await tx`
          UPDATE oa_locations SET name = ${l.name}, address = ${l.address}, lat = ${lat}, lng = ${lng}, radius_m = ${l.radiusM}, active = ${l.active},
                 version = version + 1, updated_by = ${actorId}, updated_at = now()
          WHERE id = ${locationId}`;
      }
      return { id: locationId, before, about: `半径 ${l.radiusM} 米` };
    });
  };
  app.post('/api/oa/attendance/locations', { preHandler: manage }, create(saveLocation));
  app.put('/api/oa/attendance/locations/:id', { preHandler: manage }, update(saveLocation));

  // ── 考勤组 ──
  const saveGroup: SaveOne = (id, req) => {
    const g = parse(GroupInput, req.body);
    const actorId = req.actor.id;
    const locationIds = [...new Set(g.locationIds)].sort((a, b) => a - b);
    const memberIds = [...new Set(g.memberIds)].sort((a, b) => a - b);
    return save('group', id, { ...g, locationIds, memberIds }, { actorId, ip: req.ip }, async (tx, created) => {
      const store = currentStoreId();
      // 打卡点要是本店的；要 GPS 的考勤组至少一个启用的打卡点
      if (locationIds.length) {
        const found = await tx<{ id: number; active: boolean }[]>`SELECT id, active FROM oa_locations WHERE store_id = ${store} AND id IN ${tx(locationIds)}`;
        if (found.length !== locationIds.length) throw unprocessable('LOCATION_INVALID', '有打卡点不存在，请刷新');
        if (g.active && g.gpsRequired && !found.some((x) => x.active)) throw unprocessable('LOCATION_REQUIRED', '要 GPS 打卡的考勤组至少选一个启用中的打卡点');
      } else if (g.active && g.gpsRequired) {
        throw unprocessable('LOCATION_REQUIRED', '要 GPS 打卡的考勤组至少选一个启用中的打卡点');
      }
      // 成员要是本店在职员工；在别的门店的考勤组里的不能直接挪过来。
      // 员工行按编号 FOR NO KEY UPDATE（Codex 审查 8e60b6b）：两家店同时把同一个人加进各自的组时，门店咨询锁互不挡，
      // 这里让后一个等前一个提交、再核对他是不是已经在别的店的组里（共享锁两边都拿得到，挡不住）；也与办理离职、调店互斥
      if (memberIds.length) {
        // 与改员工账号、办理离职同一个顺序（Codex 审查 7db1559）：先锁全部总裁行，再按编号锁成员；
        // 不然组里有编号大的总裁时，这里先锁普通员工、那边先锁总裁，两边互相等
        await tx`SELECT id FROM staff WHERE role = 'owner' FOR NO KEY UPDATE`;
        const rows = await tx<{ id: number }[]>`SELECT s.id FROM staff s WHERE s.id IN ${tx(memberIds)} ORDER BY s.id FOR NO KEY UPDATE`;
        if (rows.length !== memberIds.length) throw unprocessable('MEMBER_INVALID', '有员工不存在，请刷新');
        const ok = await tx<{ id: number }[]>`SELECT s.id FROM staff s WHERE s.id IN ${tx(memberIds)} AND ${storeEmployee(tx)}`;
        if (ok.length !== memberIds.length) throw unprocessable('MEMBER_INVALID', '有员工已经离职或不在本店，请刷新');
        // 只算他现在还属于的那家店的组（Codex 审查 7dc7404）：调店以后原门店的组关联留在那里，原门店的页面上已经看不到他、移不出来，
        // 这种旧关联不挡新门店，照样挪过来（下面把原组的版本加一）
        const elsewhere = await tx<{ name: string }[]>`
          SELECT s.display_name AS name FROM oa_group_members m JOIN oa_attendance_groups og ON og.id = m.group_id JOIN staff s ON s.id = m.staff_id
          WHERE m.staff_id IN ${tx(memberIds)} AND og.store_id <> ${store}
            AND (EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND x.store_id = og.store_id)
                 OR (NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) AND og.store_id = ${DEFAULT_STORE_ID}))`;
        if (elsewhere.length) throw conflict('MEMBER_IN_OTHER_STORE', `${elsewhere.map((x) => x.name).join('、')} 在别的门店的考勤组里，先在那边移出来`);
      }
      let groupId = id;
      let before: Record<string, unknown> | undefined;
      if (groupId === null) {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO oa_attendance_groups (name, gps_required, face_required, active, created_by, updated_by)
          VALUES (${g.name}, ${g.gpsRequired}, ${g.faceRequired}, ${g.active}, ${actorId}, ${actorId}) RETURNING id`;
        groupId = Number(row!.id);
        await created(groupId);
      } else {
        const [row] = await tx<{ name: string; gpsRequired: boolean; faceRequired: boolean; active: boolean; version: number }[]>`
          SELECT name, gps_required, face_required, active, version FROM oa_attendance_groups WHERE id = ${groupId} AND store_id = ${store} FOR UPDATE`;
        checkVersion(row, g.version, '考勤组');
        const prevLocations = await tx<{ locationId: number }[]>`SELECT location_id FROM oa_group_locations WHERE group_id = ${groupId} ORDER BY location_id`;
        const prevMembers = await tx<{ staffId: number }[]>`SELECT staff_id FROM oa_group_members WHERE group_id = ${groupId} ORDER BY staff_id`;
        before = { ...row, locationIds: prevLocations.map((x) => Number(x.locationId)), memberIds: prevMembers.map((x) => Number(x.staffId)) };
        await tx`
          UPDATE oa_attendance_groups SET name = ${g.name}, gps_required = ${g.gpsRequired}, face_required = ${g.faceRequired}, active = ${g.active},
                 version = version + 1, updated_by = ${actorId}, updated_at = now()
          WHERE id = ${groupId}`;
      }
      await tx`DELETE FROM oa_group_locations WHERE group_id = ${groupId}`;
      if (locationIds.length)
        await tx`INSERT INTO oa_group_locations ${tx(
          locationIds.map((locationId) => ({ group_id: groupId, location_id: locationId })),
          'group_id',
          'location_id',
        )}`;
      // 停用的考勤组不留成员（成员回到「没进考勤组」）；其余：不在名单里的移出，名单里的挪进来（原来在本店别的组的照样挪）
      const keep = g.active ? memberIds : [];
      // 成员从本店别的组挪过来：那些组的版本也加一（Codex 审查 8e60b6b），免得别人照着旧页面保存那个组时把人又挪回去
      if (keep.length) {
        const sources = await tx<{ id: number }[]>`
          SELECT g.id FROM oa_attendance_groups g
          WHERE g.id <> ${groupId} AND g.id IN (SELECT m.group_id FROM oa_group_members m WHERE m.staff_id IN ${tx(keep)})
          ORDER BY g.id FOR UPDATE`;
        if (sources.length) await tx`UPDATE oa_attendance_groups SET version = version + 1, updated_by = ${actorId}, updated_at = now() WHERE id IN ${tx(sources.map((x) => Number(x.id)))}`;
      }
      await tx`DELETE FROM oa_group_members WHERE group_id = ${groupId} ${keep.length ? tx`AND staff_id NOT IN ${tx(keep)}` : tx``}`;
      if (keep.length) {
        await tx`
          INSERT INTO oa_group_members ${tx(
            keep.map((staffId) => ({ staff_id: staffId, group_id: groupId })),
            'staff_id',
            'group_id',
          )}
          ON CONFLICT (staff_id) DO UPDATE SET group_id = EXCLUDED.group_id, joined_at = now() WHERE oa_group_members.group_id <> EXCLUDED.group_id`;
      }
      return { id: groupId, before, after: { memberIds: keep }, about: `${keep.length} 人、${locationIds.length} 个打卡点` };
    });
  };
  app.post('/api/oa/attendance/groups', { preHandler: manage }, create(saveGroup));
  app.put('/api/oa/attendance/groups/:id', { preHandler: manage }, update(saveGroup));
}
