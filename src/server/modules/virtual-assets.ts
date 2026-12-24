// 虚拟资产（店主 2026-12-23，docs/DEPT_ITEMS.md 第 2 节，迁移 1083）：部门自己买的软件、会员、账号、域名。
//   · 部门员工登记，部门主管确认以后算「在用」；主管（或店主）自己登记的直接在用。没设主管的部门由店主确认。
//   · 不进库存、不用库管管；不存密码（明显把密码写进来的拒绝）。
//   · 到期前 remind_days 天提醒保管人与主管，保管人选「续费」（填新的到期日与费用）或「停用」；过了到期日再提醒一次。
//   · 每次登记、修改、确认、续费、停用都记变动记录（只追加）。
// 锁：先取操作编号的咨询锁（与「确认作废」串行），改动只锁资产一行（带版本号）；到期提醒逐条开事务，跳过正被改的。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  daysUntil,
  expiryState,
  looksLikePassword,
  VIRTUAL_ASSET_KINDS,
  VIRTUAL_ASSET_REMIND_DEFAULT,
  VIRTUAL_ASSET_REMIND_MAX,
  VIRTUAL_ASSET_STATUSES,
  type VirtualAsset,
  type VirtualAssetDetail,
  type VirtualAssetEvent,
  type VirtualAssetEventKind,
  type VirtualAssetKind,
  type VirtualAssetList,
  type VirtualAssetStatus,
} from '@shared/dept-items';
import { VIRTUAL_PLANNED_MONTHS_MAX } from '@shared/dept-cost';
import { can } from '@shared/permissions';
import { readSnapshot, type Db, type Sql, type Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { todayIn } from '../lib/dates';
import { findErpOp, saveErpOp } from '../lib/erp-op';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { eachIsolated } from '../lib/throttle';
import { nextDocNo, setTxTimeouts } from '../lib/tx';
import { cents, dateSchema, idParam, parse } from '../lib/validate';
import { actorDepartmentId, canSeePrices } from './inventory';
import { notify } from './oa';

// ───────────────────────── 谁能看、谁能做 ─────────────────────────

interface Viewer {
  actor: Actor;
  /** 能看所有部门：店主、管部门小仓的（库管、财务成本岗） */
  all: boolean;
  /** 自己所属的部门（领料小仓），要有「本部门小仓」权限 */
  mine: number | null;
  /** 自己当主管的部门 */
  heads: number[];
  prices: boolean;
}

async function viewerOf(db: Db, actor: Actor): Promise<Viewer> {
  const heads = await db<{ id: number }[]>`SELECT id FROM departments WHERE head_id = ${actor.id}`;
  return {
    actor,
    all: actor.role === 'owner' || can(actor, 'deptStock.audit'),
    mine: can(actor, 'deptStock.operate') ? await actorDepartmentId(db, actor.id) : null,
    heads: heads.map((h) => Number(h.id)),
    prices: canSeePrices(actor),
  };
}
const isOwner = (v: Viewer) => v.actor.role === 'owner';
const isHead = (v: Viewer, departmentId: number) => isOwner(v) || v.heads.includes(departmentId);
const isInside = (v: Viewer, departmentId: number) => isHead(v, departmentId) || v.mine === departmentId;
const canView = (v: Viewer, departmentId: number) => v.all || isInside(v, departmentId);

interface Row {
  id: number;
  assetNo: string;
  departmentId: number;
  departmentName: string;
  name: string;
  kind: VirtualAssetKind;
  platform: string;
  account: string;
  keeperId: number;
  keeperName: string;
  keeperActive: boolean;
  costCents: number;
  boughtOn: string;
  expiresOn: string | null;
  plannedMonths: number | null;
  remindDays: number;
  note: string;
  status: VirtualAssetStatus;
  returnedReason: string;
  stopReason: string;
  version: number;
  createdBy: number;
  createdByName: string;
  createdAt: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
}

const SELECT = (db: Db) => db`
  SELECT a.id, a.asset_no, a.department_id, d.name AS department_name, a.name, a.kind, a.platform, a.account,
         a.keeper_id, k.display_name AS keeper_name, k.active AS keeper_active, a.cost_cents,
         a.bought_on::text AS bought_on, a.expires_on::text AS expires_on, a.planned_months, a.remind_days, a.note, a.status, a.returned_reason, a.stop_reason,
         a.version, a.created_by, c.display_name AS created_by_name, a.created_at, f.display_name AS confirmed_by_name, a.confirmed_at
  FROM virtual_assets a JOIN departments d ON d.id = a.department_id JOIN staff k ON k.id = a.keeper_id JOIN staff c ON c.id = a.created_by
  LEFT JOIN staff f ON f.id = a.confirmed_by`;

/** 谁能续费、停用、改在用的：保管人、部门主管、店主 */
const canRun = (v: Viewer, r: { departmentId: number; keeperId: number }) => isHead(v, Number(r.departmentId)) || Number(r.keeperId) === v.actor.id;

function toAsset(v: Viewer, r: Row, today: string): VirtualAsset {
  const departmentId = Number(r.departmentId);
  const draft = r.status === 'pending' || r.status === 'returned';
  const mineOrHead = Number(r.createdBy) === v.actor.id || isHead(v, departmentId);
  return {
    id: Number(r.id),
    assetNo: r.assetNo,
    department: { id: departmentId, name: r.departmentName },
    name: r.name,
    kind: r.kind,
    platform: r.platform,
    account: r.account,
    keeper: { id: Number(r.keeperId), name: r.keeperName, active: r.keeperActive },
    costCents: v.prices || isInside(v, departmentId) ? Number(r.costCents) : null,
    boughtOn: r.boughtOn,
    expiresOn: r.expiresOn,
    plannedMonths: r.plannedMonths,
    remindDays: r.remindDays,
    expiry: expiryState(r.expiresOn, r.remindDays, today),
    daysLeft: r.expiresOn === null ? null : daysUntil(r.expiresOn, today),
    note: r.note,
    status: r.status,
    returnedReason: r.returnedReason,
    stopReason: r.stopReason,
    version: r.version,
    createdBy: { id: Number(r.createdBy), name: r.createdByName },
    createdAt: r.createdAt,
    confirmedByName: r.confirmedByName,
    confirmedAt: r.confirmedAt,
    can: {
      edit: draft ? mineOrHead : r.status === 'active' && canRun(v, r),
      decide: r.status === 'pending' && isHead(v, departmentId),
      cancel: draft && mineOrHead,
      renew: r.status === 'active' && canRun(v, r),
      stop: r.status === 'active' && canRun(v, r),
    },
  };
}

// ───────────────────────── 读取 ─────────────────────────

const ListQuery = z.object({
  departmentId: z.coerce.number().int().positive(),
  status: z.enum(VIRTUAL_ASSET_STATUSES).optional(),
});

/** 一个部门的虚拟资产：默认不列停用、撤回的；待确认的在前，再按到期日从近到远 */
export async function listVirtualAssets(db: Db, actor: Actor, raw: unknown, today: string): Promise<VirtualAssetList> {
  const q = parse(ListQuery, raw);
  const v = await viewerOf(db, actor);
  if (!canView(v, q.departmentId)) throw forbidden('只能看自己部门的虚拟资产');
  const [d] = await db<{ active: boolean; headName: string | null }[]>`
    SELECT d.active, CASE WHEN h.active THEN h.display_name END AS head_name FROM departments d LEFT JOIN staff h ON h.id = d.head_id WHERE d.id = ${q.departmentId}`;
  if (!d) throw notFound('部门不存在');
  const rows = await db<Row[]>`
    ${SELECT(db)}
    WHERE a.department_id = ${q.departmentId} AND ${q.status ? db`a.status = ${q.status}` : db`a.status IN ('pending', 'returned', 'active')`}
    ORDER BY (a.status IN ('pending', 'returned')) DESC, a.expires_on NULLS LAST, a.id DESC LIMIT 500`;
  return { items: rows.map((r) => toAsset(v, r, today)), canAdd: d.active && isInside(v, q.departmentId), headName: d.headName, selfConfirm: isHead(v, q.departmentId) };
}

export async function getVirtualAsset(db: Db, actor: Actor, id: number, today: string): Promise<VirtualAssetDetail> {
  const v = await viewerOf(db, actor);
  const [r] = await db<Row[]>`${SELECT(db)} WHERE a.id = ${id}`;
  // 保管人不在这个部门也看得到自己保管的（到期提醒发给他）
  if (!r || !(canView(v, Number(r.departmentId)) || Number(r.keeperId) === actor.id)) throw notFound('虚拟资产不存在');
  const asset = toAsset(v, r, today);
  const events = await db<VirtualAssetEvent[]>`
    SELECT e.id, e.kind, e.detail, e.cost_cents, e.note, s.display_name AS created_by_name, e.created_at
    FROM virtual_asset_events e JOIN staff s ON s.id = e.created_by WHERE e.asset_id = ${id} ORDER BY e.id DESC LIMIT 200`;
  return {
    ...asset,
    events: events.map((e) => {
      const { costCents: _cost, ...rest } = e.detail as { costCents?: unknown };
      return {
        ...e,
        id: Number(e.id),
        costCents: e.costCents === null || asset.costCents === null ? null : Number(e.costCents),
        detail: asset.costCents === null ? rest : e.detail,
      };
    }),
  };
}

// ───────────────────────── 登记与改动 ─────────────────────────

const noPassword = (label: string) => (s: string) => !looksLikePassword(s) || `${label}里不要写密码：系统不存密码，请放在部门自己的密码本里`;
const text = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label}最多 ${max} 个字`)
    .superRefine((s, c) => {
      const r = noPassword(label)(s);
      if (r !== true) c.addIssue({ code: 'custom', message: r });
    });

const Fields = z.object({
  name: text(60, '名称').min(1, '请填写名称'),
  kind: z.enum(VIRTUAL_ASSET_KINDS, '请选择类型'),
  platform: text(40, '平台 / 供应商').default(''),
  account: text(60, '账号').default(''),
  keeperId: z.number('请选择保管人').int().positive('请选择保管人'),
  costCents: cents('费用'),
  boughtOn: dateSchema('购买日期'),
  /** 不填是长期有效 */
  expiresOn: dateSchema('到期日').nullable().default(null),
  /** 长期有效的打算用几个月：每月使用成本按这么久摊，不填全算在购买那天（docs/DEPT_ASSETS.md 第 3.2 节） */
  plannedMonths: z.number('打算用几个月要是数字').int('打算用几个月要是整数').min(1, '至少 1 个月').max(VIRTUAL_PLANNED_MONTHS_MAX, `最多 ${VIRTUAL_PLANNED_MONTHS_MAX} 个月`).nullable().default(null),
  remindDays: z.number('提前提醒的天数要是数字').int().min(1, '至少提前 1 天提醒').max(VIRTUAL_ASSET_REMIND_MAX, `最多提前 ${VIRTUAL_ASSET_REMIND_MAX} 天提醒`).default(VIRTUAL_ASSET_REMIND_DEFAULT),
  note: text(200, '备注').default(''),
});
type FieldValues = z.infer<typeof Fields>;
const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const CreateInput = Fields.extend({ clientKey, departmentId: z.number('请选择部门').int().positive() });

const Base = { clientKey, expectedVersion: z.number().int().positive() };
const reason = (what: string) => z.string(`请写${what}`).trim().min(2, `请写${what}（至少 2 个字）`).max(200);
const ActInput = z.discriminatedUnion('action', [
  // 费用交 null 是「不改」：看不到费用的人（别的部门的保管人）改别的内容时用
  z.object({ action: z.literal('edit'), ...Base, fields: Fields.extend({ costCents: cents('费用').nullable() }) }),
  z.object({ action: z.literal('confirm'), ...Base }),
  z.object({ action: z.literal('return'), ...Base, reason: reason('要改什么') }),
  z.object({ action: z.literal('cancel'), ...Base }),
  z.object({ action: z.literal('renew'), ...Base, expiresOn: dateSchema('新的到期日').nullable(), costCents: cents('续费费用'), note: text(200, '说明').default('') }),
  z.object({ action: z.literal('stop'), ...Base, reason: reason('停用原因') }),
]);

async function assertFields(tx: Tx, f: FieldValues, today: string, keeperBefore: number | null) {
  if (f.boughtOn > today) throw badRequest('购买日期不能晚于今天');
  if (f.expiresOn !== null && f.expiresOn < f.boughtOn) throw badRequest('到期日不能早于购买日期');
  if (f.keeperId === keeperBefore) return;
  const [k] = await tx<{ active: boolean }[]>`SELECT active AND NOT system AS active FROM staff WHERE id = ${f.keeperId}`;
  if (!k?.active) throw unprocessable('KEEPER_INVALID', '保管人不是在职员工，请重新选择');
}

const link = (departmentId: number, id: number) => `/erp/dept-stock?dept=${departmentId}&view=virtual&va=${id}`;

/** 要确认这个部门登记的人：部门主管（在职）；没设主管就是店主 */
async function deciders(tx: Tx, departmentId: number): Promise<number[]> {
  const heads = await tx<{ id: number }[]>`SELECT s.id FROM departments d JOIN staff s ON s.id = d.head_id AND s.active WHERE d.id = ${departmentId}`;
  if (heads.length) return heads.map((h) => Number(h.id));
  return (await tx<{ id: number }[]>`SELECT id FROM staff WHERE role = 'owner' AND active AND NOT system`).map((o) => Number(o.id));
}

const askConfirm = async (tx: Tx, a: { id: number; departmentId: number; assetNo: string; name: string }, byName: string) =>
  notify(tx, await deciders(tx, a.departmentId), {
    kind: 'system',
    title: `虚拟资产待确认：${a.name}`,
    body: `${byName} 登记了 ${a.assetNo}「${a.name}」，请核对后确认或退回。`,
    link: link(a.departmentId, a.id),
    ref: { type: 'virtual_asset', id: a.id },
  });

async function addEvent(tx: Tx, assetId: number, kind: VirtualAssetEventKind, actorId: number, e: { detail?: Record<string, unknown>; costCents?: number | null; note?: string } = {}) {
  await tx`
    INSERT INTO virtual_asset_events (asset_id, kind, detail, cost_cents, note, created_by)
    VALUES (${assetId}, ${kind}, ${tx.json((e.detail ?? {}) as never)}, ${e.costCents ?? null}, ${e.note ?? ''}, ${actorId})`;
}

export async function createVirtualAsset(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(CreateInput, raw);
  const op = { key, type: 'virtual_asset', requestHash: hashRequest({ op: 'virtual_asset_create', ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await findErpOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    const v = await viewerOf(tx, actor);
    if (!isInside(v, input.departmentId)) throw forbidden('只能登记自己部门的虚拟资产');
    // 共享锁：与停用部门串行
    const [d] = await tx<{ active: boolean }[]>`SELECT active FROM departments WHERE id = ${input.departmentId} FOR SHARE`;
    if (!d?.active) throw unprocessable('DEPARTMENT_INACTIVE', '部门不存在或已停用');
    const today = todayIn(deps.config.timezone);
    await assertFields(tx, input, today, null);
    const direct = isHead(v, input.departmentId);
    const assetNo = await nextDocNo(tx, 'virtual_asset', 'XN', today);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO virtual_assets (asset_no, department_id, name, kind, platform, account, keeper_id, cost_cents, bought_on, expires_on, planned_months, remind_days, note,
                                  status, created_by, confirmed_by, confirmed_at)
      VALUES (${assetNo}, ${input.departmentId}, ${input.name}, ${input.kind}, ${input.platform}, ${input.account}, ${input.keeperId}, ${input.costCents},
              ${input.boughtOn}, ${input.expiresOn}, ${input.expiresOn === null ? input.plannedMonths : null}, ${input.remindDays}, ${input.note}, ${direct ? 'active' : 'pending'}, ${actor.id},
              ${direct ? actor.id : null}, ${direct ? tx`now()` : null})
      RETURNING id`;
    const id = Number(row!.id);
    await addEvent(tx, id, 'create', actor.id, { detail: { expiresOn: input.expiresOn }, costCents: input.costCents });
    if (direct) await addEvent(tx, id, 'confirm', actor.id);
    else await askConfirm(tx, { id, assetNo, ...input }, actor.displayName);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'virtual_asset',
      targetType: 'virtual_asset',
      targetId: id,
      detail: { op: 'create', assetNo, name: input.name, departmentId: input.departmentId },
      ip,
    });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

/** 改了哪几项：{ 字段: { from, to } } */
function diffOf(before: Row, f: FieldValues): Record<string, { from: unknown; to: unknown }> {
  const old: FieldValues = { ...before, keeperId: Number(before.keeperId), costCents: Number(before.costCents) };
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(f) as (keyof FieldValues)[]) if (old[k] !== f[k]) out[k] = { from: old[k], to: f[k] };
  return out;
}

export async function actVirtualAsset(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ActInput, raw);
  const op = { key, type: 'virtual_asset', requestHash: hashRequest({ op: 'virtual_asset_act', id, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await findErpOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    await tx`SELECT id FROM virtual_assets WHERE id = ${id} FOR UPDATE`;
    const [r] = await tx<Row[]>`${SELECT(tx)} WHERE a.id = ${id}`;
    const v = await viewerOf(tx, actor);
    if (!r || !(canView(v, Number(r.departmentId)) || Number(r.keeperId) === actor.id)) throw notFound('虚拟资产不存在');
    if (r.version !== input.expectedVersion) throw conflict('VERSION_CONFLICT', '这一条刚被别人改过，请刷新后再操作');
    const today = todayIn(deps.config.timezone);
    const asset = toAsset(v, r, today);
    const ref = { id, departmentId: asset.department.id, assetNo: r.assetNo, name: r.name };
    const deny = (what: string) => conflict('INVALID_STATE', `现在不能${what}：${asset.status === 'pending' ? '还在等主管确认' : '状态已经变了'}，或者不是你能办的`);
    const tell = (title: string, body: string) =>
      Number(r.createdBy) === actor.id ? Promise.resolve() : notify(tx, [Number(r.createdBy)], { kind: 'system', title, body, link: link(ref.departmentId, id), ref: { type: 'virtual_asset', id } });
    switch (input.action) {
      case 'edit': {
        if (!asset.can.edit) throw deny('修改');
        // 费用对他是遮住的：不收他交的数，照原来的留着（Codex 审查 afeb16b 的 P1）
        if (asset.costCents === null && input.fields.costCents !== null) throw forbidden('你看不到这一条的费用，不能改费用');
        const f: FieldValues = { ...input.fields, costCents: input.fields.costCents ?? Number(r.costCents), plannedMonths: input.fields.expiresOn === null ? input.fields.plannedMonths : null };
        await assertFields(tx, f, today, Number(r.keeperId));
        const detail = diffOf(r, f);
        const wasReturned = r.status === 'returned';
        if (Object.keys(detail).length === 0 && !wasReturned) throw conflict('NO_CHANGES', '没有要改的内容');
        await tx`
          UPDATE virtual_assets SET name = ${f.name}, kind = ${f.kind}, platform = ${f.platform}, account = ${f.account}, keeper_id = ${f.keeperId}, cost_cents = ${f.costCents},
                 bought_on = ${f.boughtOn}, expires_on = ${f.expiresOn}, planned_months = ${f.plannedMonths}, remind_days = ${f.remindDays}, note = ${f.note},
                 status = ${wasReturned ? 'pending' : r.status}, returned_reason = '', version = version + 1, updated_at = now()
          WHERE id = ${id}`;
        await addEvent(tx, id, 'edit', actor.id, { detail });
        // 退回以后改好的，重新请主管确认
        if (wasReturned) await askConfirm(tx, { ...ref, name: f.name }, actor.displayName);
        break;
      }
      case 'confirm':
        if (!asset.can.decide) throw deny('确认');
        await tx`UPDATE virtual_assets SET status = 'active', confirmed_by = ${actor.id}, confirmed_at = now(), version = version + 1, updated_at = now() WHERE id = ${id}`;
        await addEvent(tx, id, 'confirm', actor.id);
        await tell(`虚拟资产已确认：${r.name}`, `${r.assetNo}「${r.name}」主管已确认，算在用。`);
        break;
      case 'return':
        if (!asset.can.decide) throw deny('退回');
        await tx`UPDATE virtual_assets SET status = 'returned', returned_reason = ${input.reason}, version = version + 1, updated_at = now() WHERE id = ${id}`;
        await addEvent(tx, id, 'return', actor.id, { note: input.reason });
        await tell(`虚拟资产被退回：${r.name}`, `${r.assetNo}「${r.name}」要改：${input.reason}`);
        break;
      case 'cancel':
        if (!asset.can.cancel) throw deny('撤回');
        await tx`UPDATE virtual_assets SET status = 'cancelled', version = version + 1, updated_at = now() WHERE id = ${id}`;
        await addEvent(tx, id, 'cancel', actor.id);
        break;
      case 'renew':
        if (!asset.can.renew) throw deny('续费');
        if (input.expiresOn !== null && input.expiresOn < today) throw badRequest('新的到期日不能早于今天');
        if (input.expiresOn !== null && r.expiresOn !== null && input.expiresOn <= r.expiresOn) throw badRequest(`新的到期日要晚于原来的 ${r.expiresOn}`);
        await tx`UPDATE virtual_assets SET expires_on = ${input.expiresOn}, cost_cents = ${input.costCents}, version = version + 1, updated_at = now() WHERE id = ${id}`;
        await addEvent(tx, id, 'renew', actor.id, { detail: { expiresOn: { from: r.expiresOn, to: input.expiresOn } }, costCents: input.costCents, note: input.note });
        break;
      case 'stop':
        if (!asset.can.stop) throw deny('停用');
        await tx`UPDATE virtual_assets SET status = 'stopped', stopped_by = ${actor.id}, stopped_at = now(), stop_reason = ${input.reason}, version = version + 1, updated_at = now() WHERE id = ${id}`;
        await addEvent(tx, id, 'stop', actor.id, { note: input.reason });
        break;
    }
    await writeAudit(tx, { staffId: actor.id, action: 'virtual_asset', targetType: 'virtual_asset', targetId: id, detail: { op: input.action, assetNo: r.assetNo }, ip });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

// ───────────────────────── 到期提醒（每分钟任务） ─────────────────────────

/** 快到期的提醒一次、过了到期日再提醒一次（续费改了到期日重新算）；通知保管人与部门主管。返回提醒了几条 */
export async function sweepVirtualAssetExpiry(sql: Sql, today: string): Promise<number> {
  const due = (db: Db) => db`a.status = 'active' AND a.expires_on IS NOT NULL AND (
    (a.expires_on >= ${today}::date AND a.expires_on - a.remind_days <= ${today}::date AND a.reminded_for IS DISTINCT FROM a.expires_on)
    OR (a.expires_on < ${today}::date AND a.expired_notified_for IS DISTINCT FROM a.expires_on))`;
  const ids = await sql<{ id: number }[]>`SELECT a.id FROM virtual_assets a WHERE ${due(sql)} ORDER BY a.expires_on, a.id LIMIT 200`;
  let sent = 0;
  await eachIsolated(
    ids,
    ({ id }) =>
      sql.begin(async (tx) => {
        await setTxTimeouts(tx);
        const [a] = await tx<{ assetNo: string; name: string; departmentId: number; keeperId: number; headId: number | null; expiresOn: string }[]>`
          SELECT a.asset_no, a.name, a.department_id, a.keeper_id, d.head_id, a.expires_on::text AS expires_on
          FROM virtual_assets a JOIN departments d ON d.id = a.department_id WHERE a.id = ${id} AND ${due(tx)} FOR UPDATE OF a SKIP LOCKED`;
        if (!a) return;
        const left = daysUntil(a.expiresOn, today);
        await tx`UPDATE virtual_assets SET ${left < 0 ? tx`expired_notified_for = expires_on, reminded_for = expires_on` : tx`reminded_for = expires_on`} WHERE id = ${id}`;
        const people = await tx<{ id: number }[]>`SELECT id FROM staff WHERE active AND id IN ${tx([a.keeperId, ...(a.headId === null ? [] : [a.headId])].map(Number))}`;
        await notify(
          tx,
          people.map((p) => Number(p.id)),
          {
            kind: 'system',
            title: left < 0 ? `「${a.name}」已过期` : left === 0 ? `「${a.name}」今天到期` : `「${a.name}」还有 ${left} 天到期`,
            body: `${a.assetNo}，到期日 ${a.expiresOn}。还要用的选「续费」，不用了的选「停用」。`,
            link: link(Number(a.departmentId), Number(id)),
            ref: { type: 'virtual_asset_expiry', id: Number(id) },
          },
        );
        sent += 1;
      }),
    ({ id }) => `虚拟资产 ${id}`,
  );
  return sent;
}

export function registerVirtualAssetRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const today = () => todayIn(deps.config.timezone);
  /**
   * 写完以后带回最新内容。已经入账的不能因为读不到就回 404（Codex 审查 afeb16b 的 P1）：别的部门的保管人把东西转给别人保管，
   * 自己随即看不到了，页面会把成功当成被拒绝。这时只回编号
   */
  const afterWrite = async (actor: Actor, id: number): Promise<VirtualAssetDetail | { id: number }> => {
    try {
      return await getVirtualAsset(sql, actor, id, today());
    } catch (e) {
      if (e instanceof AppError && e.status === 404) return { id };
      throw e;
    }
  };
  // 谁能看、能做按部门逐条核对（登记人、保管人、主管、店主、管部门小仓的），入口只要登录
  app.get('/api/erp/virtual-assets', { preHandler: guard() }, async (req) => readSnapshot(sql, (tx) => listVirtualAssets(tx, req.actor, req.query, today())));
  app.get('/api/erp/virtual-assets/:id', { preHandler: guard() }, async (req) => readSnapshot(sql, (tx) => getVirtualAsset(tx, req.actor, parse(idParam, req.params).id, today())));
  app.post('/api/erp/virtual-assets', { preHandler: guard() }, async (req, reply) => {
    const r = await createVirtualAsset(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return { asset: await afterWrite(req.actor, r.id), replayed: r.replayed };
  });
  app.post('/api/erp/virtual-assets/:id/act', { preHandler: guard() }, async (req) => {
    const r = await actVirtualAsset(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip);
    return { asset: await afterWrite(req.actor, r.id), replayed: r.replayed };
  });
}
