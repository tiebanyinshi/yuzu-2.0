// 前厅万能卡手牌分类、全锁柜权限与独立实时操作日志（店主 2026-12-21 上传《前厅手牌需求》）：
//   · master_hand_tags：独立于普通客人手牌 hand_tags，不参与接待发牌与计费，芯片号与手牌/技师工牌/权限卡/按摩解锁卡全局互斥；
//   · master_tag_logs：只追加（触发器禁止改删），记录刷开全部锁柜、远程开柜、发卡器写卡同步与卡片维护；
//   · 实时记录：前台/后台刷开与硬件柜锁桥回调（/api/lockers/bridge/master-swipe）写入后 0.5 秒内唤醒长轮询。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import type { TagKind, TagZone } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import { toHalfWidth } from '@shared/halfwidth';
import { ROLE_LABELS } from '@shared/labels';
import { LOCKER_LOCK_KIND_LABELS, LOCKER_LOCK_KINDS, type LockerLockKind } from '@shared/lockers';
import {
  maskMasterCardUid,
  MASTER_TAG_CODE_PATTERN,
  MASTER_TAG_LOG_EVENT_LABELS,
  MASTER_TAG_LOG_RESULT_LABELS,
  MASTER_TAG_LOG_RESULTS,
  MASTER_TAG_LOG_SOURCE_LABELS,
  masterTagLabel,
  normalizeMasterTagCode,
  type MasterHandTag,
  type MasterTagListView,
  type MasterTagLogEventType,
  type MasterTagLogItem,
  type MasterTagLogResult,
  type MasterTagLogSource,
  type MasterTagLogsPage,
  type MasterTagOpLookupResult,
  type MasterTagSwipeResult,
} from '@shared/master-tags';
import { can } from '@shared/permissions';
import { guard, guardAny } from '../../auth/guard';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { lockCardBindings } from '../../lib/card-bindings';
import { ctxOf, type Actor, type Deps, type OpContext } from '../../lib/context';
import { csvReply, toCsv } from '../../lib/csv';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId, DEFAULT_STORE_ID, runInStore } from '../../lib/store-context';
import { longPoll } from '../../lib/long-poll';
import { idParam, parse } from '../../lib/validate';
import { lockerControllerFor } from '../lockers';
import { businessDate, setTxTimeouts } from './common';
import { MASTER_TAG_LIVE_RECHECK_MS, waitForMasterTagLogChange, wakeMasterTagLogWatchers } from './master-tags-live';
import { assertMasterCardNotSyncingTx, isMasterOpenInFlight, withMasterOpenFlightLock } from './master-tags-lock';

const LOCKER_CODE_PATTERN = /^[A-Z0-9_-]{1,32}$/;
const LOG_EXPORT_MAX = 10_000;

const normalizeLockerCode = (v: string) => toHalfWidth(v).trim().toUpperCase();

const CardUidValue = z.string('请刷卡或填写芯片号').transform(normalizeCardUid).pipe(z.string().regex(CARD_UID_PATTERN, '芯片号应为 4–32 位数字或字母（刷卡带出来的原样填）'));

const MasterCodeValue = z
  .string('请填写万能卡编号')
  .transform(normalizeMasterTagCode)
  .pipe(z.string().regex(MASTER_TAG_CODE_PATTERN, '万能卡编号应为 1–16 位大写字母、数字、短横线或下划线，例如 M01'));

const CreateInput = z.object({
  code: MasterCodeValue,
  name: z.string().trim().max(40, '名称最多 40 个字').default(''),
  cardUid: CardUidValue.nullable().optional(),
  holderStaffId: z.number('保管人编号不正确').int().positive().nullable().optional(),
});

const UpdateInput = z.object({
  code: MasterCodeValue.optional(),
  name: z.string().trim().max(40, '名称最多 40 个字'),
  holderStaffId: z.number('保管人编号不正确').int().positive().nullable().optional(),
  active: z.boolean(),
});

const CardInput = z.object({
  cardUid: CardUidValue.nullable(),
});

const SwipeOpenInput = z
  .object({
    cardUid: CardUidValue.optional(),
    masterTagId: z.number('万能卡编号不正确').int().positive().optional(),
    lockerCode: z.string('请填写要开启的锁柜号').transform(normalizeLockerCode).pipe(z.string().regex(LOCKER_CODE_PATTERN, '锁柜号应为 1–32 位字母、数字、短横线或下划线')),
    lockerKind: z.enum(LOCKER_LOCK_KINDS, '锁柜类型不正确').optional(),
    source: z.enum(['reader', 'web']).default('reader'),
    reason: z.string().trim().max(200, '原因最多 200 个字').default(''),
    eventKey: z.uuid('事件编号格式不正确').optional(),
  })
  .refine((v) => v.cardUid !== undefined || v.masterTagId !== undefined, '请刷万能卡或选择一张万能卡');

const BridgeSwipeInput = z.object({
  cardUid: CardUidValue,
  lockerCode: z.string('缺少锁柜号').transform(normalizeLockerCode).pipe(z.string().regex(LOCKER_CODE_PATTERN, '锁柜号格式不正确')),
  lockerKind: z.enum(LOCKER_LOCK_KINDS, '锁柜类型不正确').optional(),
  result: z.enum(MASTER_TAG_LOG_RESULTS, '结果状态不正确').default('ok'),
  reason: z.string().trim().max(200, '说明最多 200 个字').default(''),
  happenedAt: z.iso.datetime({ offset: true, message: '发生时间格式不正确' }).optional(),
  eventKey: z.uuid('事件编号格式不正确').optional(),
  deviceId: z.string().trim().max(64, '设备号最多 64 字').optional(),
});

const LogsQuery = z.object({
  masterTagId: z.coerce.number().int().positive().optional(),
  category: z.enum(['all', 'open', 'manage']).default('all'),
  date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional(),
  lockerCode: z.string().trim().max(32).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const LiveQuery = z.object({
  sinceId: z.coerce.number().int().min(0).default(0),
  timeoutMs: z.coerce.number().int().min(1000).max(25_000).default(20_000),
});

const EventKeyParam = z.object({
  eventKey: z.uuid('事件编号格式不正确'),
});

const staffInStore = (db: Db, store: number) => db`(
  EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND x.store_id = ${store})
  OR (NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) AND ${store}::bigint = ${DEFAULT_STORE_ID}::bigint)
)`;

/** 在已持有本店 lockCardBindings 锁的前提下，核对芯片号未被手牌、技师工牌、权限卡、按摩解锁卡或其他万能卡占用 */
async function assertCardUidFreeForMaster(tx: Tx, uid: string, excludeMasterId?: number): Promise<void> {
  const store = currentStoreId();
  const [tag] = await tx<{ code: string }[]>`
    SELECT code FROM hand_tags WHERE store_id = ${store} AND card_uid = ${uid} AND deleted_at IS NULL`;
  if (tag) throw conflict('CARD_IS_TAG', `这张卡已绑定在手牌 ${tag.code} 上，请先在手牌池解绑`);
  const [tech] = await tx<{ techNo: string; name: string }[]>`
    SELECT tech_no, name FROM technicians WHERE store_id = ${store} AND card_uid = ${uid}`;
  if (tech) throw conflict('CARD_IS_TECH', `这张卡是技师 ${tech.techNo} 号 ${tech.name} 的工牌，不能录为万能卡`);
  const [auth] = await tx<{ displayName: string }[]>`SELECT display_name FROM staff WHERE auth_card_uid = ${uid}`;
  if (auth) throw conflict('CARD_IS_AUTH', `这张卡是 ${auth.displayName} 的权限卡，不能录为万能卡`);
  const [unlock] = await tx<{ displayName: string }[]>`
    SELECT s.display_name FROM massage_unlock_cards c JOIN staff s ON s.id = c.staff_id
    WHERE c.store_id = ${store} AND c.card_uid = ${uid} AND c.active`;
  if (unlock) throw conflict('CARD_IS_AUTH', `这张卡是 ${unlock.displayName} 的按摩下单权限卡，不能录为万能卡`);
  const [master] = await tx<{ code: string; name: string }[]>`
    SELECT code, name FROM master_hand_tags
    WHERE store_id = ${store} AND card_uid = ${uid} AND deleted_at IS NULL
      ${excludeMasterId !== undefined ? tx`AND id <> ${excludeMasterId}` : tx``}`;
  if (master) throw conflict('MASTER_CARD_BOUND', `这张卡已录入到万能卡 ${masterTagLabel(master)}，请先在那张万能卡上解绑`);
}

async function resolveHolder(tx: Tx, holderStaffId: number | null): Promise<{ id: number | null; name: string }> {
  if (holderStaffId === null) return { id: null, name: '' };
  const store = currentStoreId();
  const [s] = await tx<{ id: number; displayName: string; active: boolean; system: boolean; role: string }[]>`
    SELECT s.id::int AS id, s.display_name, s.active, s.system, s.role
    FROM staff s
    WHERE s.id = ${holderStaffId} AND ${staffInStore(tx, store)}`;
  if (!s || s.system || !s.active) throw badRequest('所选保管人不存在、不属于本店或已停用');
  if (s.role === 'tablet' || s.role === 'room_terminal') throw badRequest('设备账号不能作为万能卡保管人');
  return { id: s.id, name: s.displayName };
}

interface RawLogRow {
  id: number;
  masterTagId: number;
  masterCode: string;
  masterName: string;
  cardUid: string | null;
  eventType: MasterTagLogEventType;
  lockerKind: LockerLockKind | null;
  lockerCode: string | null;
  lockerZone: TagZone | null;
  lockerTagId: number | null;
  visitId: number | null;
  visitNo: string | null;
  source: MasterTagLogSource;
  result: MasterTagLogResult;
  reason: string;
  operatorName: string | null;
  holderName: string;
  happenedAt: Date | string;
  createdAt: Date | string;
  businessDate: string;
  detail: Record<string, unknown>;
}

const mapLogRow = (r: RawLogRow): MasterTagLogItem => ({
  id: Number(r.id),
  masterTagId: Number(r.masterTagId),
  masterCode: r.masterCode,
  masterName: r.masterName,
  cardUid: r.cardUid,
  eventType: r.eventType,
  lockerKind: r.lockerKind,
  lockerCode: r.lockerCode,
  lockerZone: r.lockerZone,
  lockerTagId: r.lockerTagId !== null ? Number(r.lockerTagId) : null,
  visitId: r.visitId !== null ? Number(r.visitId) : null,
  visitNo: r.visitNo,
  source: r.source,
  result: r.result,
  reason: r.reason,
  operatorName: r.operatorName,
  holderName: r.holderName,
  happenedAt: new Date(r.happenedAt).toISOString(),
  createdAt: new Date(r.createdAt).toISOString(),
  businessDate: r.businessDate,
  detail: r.detail ?? {},
});

const UID_DETAIL_KEYS = ['before', 'after', 'releasedCardUid', 'bridgeUid'] as const;

/** 非「维护手牌池」角色查看万能卡日志时脱敏芯片号与说明中的明文 UID，防仅凭只读权限窃取万能卡芯片号 */
export function sanitizeMasterTagLog(item: MasterTagLogItem, canManage: boolean): MasterTagLogItem {
  if (canManage) return item;
  const rawUids = new Set<string>();
  const collect = (v: unknown) => {
    if (typeof v === 'string' && CARD_UID_PATTERN.test(v)) rawUids.add(v);
  };
  collect(item.cardUid);
  const nextDetail: Record<string, unknown> = { ...item.detail };
  for (const k of UID_DETAIL_KEYS) {
    const v = nextDetail[k];
    if (typeof v === 'string' && CARD_UID_PATTERN.test(v)) {
      rawUids.add(v);
      nextDetail[k] = maskMasterCardUid(v);
    }
  }
  let reason = item.reason;
  for (const uid of [...rawUids].sort((a, b) => b.length - a.length)) {
    const masked = maskMasterCardUid(uid);
    if (masked && reason.includes(uid)) reason = reason.split(uid).join(masked);
  }
  return {
    ...item,
    cardUid: maskMasterCardUid(item.cardUid),
    reason,
    detail: nextDetail,
  };
}

/** 隐藏已被对应 settled 日志替代的 Phase 1 占位行；若 Phase 2 失败或进程中断，占位行自动保留展示为「结果待确认」 */
const visibleLogCond = (db: Db) => db`NOT (
  l.detail->>'phase' = 'pending'
  AND l.event_key IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM master_tag_logs s
    WHERE s.store_id = l.store_id AND s.master_tag_id = l.master_tag_id
      AND s.id > l.id AND s.detail->>'settledEventKey' = l.event_key::text
  )
)`;

async function findSettledLog(db: Db, store: number, claim: MasterTagLogItem, eventKey: string): Promise<MasterTagLogItem | null> {
  const [row] = await db<RawLogRow[]>`
    SELECT l.id, l.master_tag_id, l.master_code, l.master_name, l.card_uid, l.event_type,
           l.locker_kind, l.locker_code, l.locker_zone, l.locker_tag_id, l.visit_id, l.visit_no,
           l.source, l.result, l.reason, s.display_name AS operator_name, l.holder_name,
           l.happened_at, l.created_at, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, l.detail
    FROM master_tag_logs l LEFT JOIN staff s ON s.id = l.operator_id
    WHERE l.store_id = ${store} AND l.master_tag_id = ${claim.masterTagId}
      AND l.id > ${claim.id} AND l.detail->>'settledEventKey' = ${eventKey}
    ORDER BY l.id DESC LIMIT 1`;
  return row ? mapLogRow(row) : null;
}

function swipeResultFromLog(log: MasterTagLogItem, replayed: boolean, canManage: boolean, customMessage?: string): MasterTagSwipeResult {
  const safeLog = sanitizeMasterTagLog(log, canManage);
  const denied = log.detail?.denied === true;
  if (denied) {
    return {
      allowed: false,
      opened: false,
      uncertain: false,
      replayed,
      message: customMessage ?? `万能卡 ${masterTagLabel({ code: log.masterCode, name: log.masterName })} 已停用，拒绝开启锁柜 ${log.lockerCode ?? ''}`,
      log: safeLog,
    };
  }
  if (log.detail?.phase === 'pending') {
    return {
      allowed: true,
      opened: false,
      uncertain: true,
      replayed,
      message: customMessage ?? '上次开柜已向柜锁下发但未记录完成结果（结果待确认），为防止重复开柜不会再次下发，请到柜前确认',
      log: safeLog,
    };
  }
  const opened = log.result === 'ok';
  const uncertain = log.result === 'uncertain';
  const hwMessage = typeof log.detail?.hwMessage === 'string' ? log.detail.hwMessage : '';
  const defaultMsg = replayed
    ? opened
      ? `该次刷卡开锁已实时记录（${log.lockerCode ?? ''} 已开启）`
      : uncertain
        ? `该次刷卡开锁结果待确认（${hwMessage || '请到柜前确认'}）`
        : hwMessage || '该次刷卡开锁未成功'
    : opened
      ? `万能卡 ${masterTagLabel({ code: log.masterCode, name: log.masterName })} 已开启${log.lockerKind ? LOCKER_LOCK_KIND_LABELS[log.lockerKind] : '锁柜'} ${log.lockerCode ?? ''}${hwMessage ? `（${hwMessage}）` : ''}`
      : hwMessage || '未能开启锁柜';
  return {
    allowed: true,
    opened,
    uncertain,
    replayed,
    message: customMessage ?? defaultMsg,
    log: safeLog,
  };
}

async function loadLogById(db: Db, id: number): Promise<MasterTagLogItem> {
  const [row] = await db<RawLogRow[]>`
    SELECT l.id, l.master_tag_id, l.master_code, l.master_name, l.card_uid, l.event_type,
           l.locker_kind, l.locker_code, l.locker_zone, l.locker_tag_id, l.visit_id, l.visit_no,
           l.source, l.result, l.reason, s.display_name AS operator_name, l.holder_name,
           l.happened_at, l.created_at, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, l.detail
    FROM master_tag_logs l LEFT JOIN staff s ON s.id = l.operator_id
    WHERE l.id = ${id}`;
  return mapLogRow(row!);
}

interface LogInsertParams {
  masterTagId: number;
  masterCode: string;
  masterName: string;
  cardUid: string | null;
  eventType: MasterTagLogEventType;
  lockerKind?: LockerLockKind | null;
  lockerCode?: string | null;
  lockerZone?: TagZone | null;
  lockerTagId?: number | null;
  visitId?: number | null;
  visitNo?: string | null;
  source: MasterTagLogSource;
  result: MasterTagLogResult;
  reason: string;
  operatorId: number | null;
  holderName: string;
  eventKey?: string | null;
  happenedAt?: Date;
  detail?: Record<string, unknown>;
}

/** 在事务内追加一条万能卡独立日志；带 eventKey 且已存在时原样返回既有日志（幂等防重） */
async function appendLogTx(tx: Tx, deps: Deps, p: LogInsertParams): Promise<{ log: MasterTagLogItem; replayed: boolean }> {
  const store = currentStoreId();
  const happenedAt = p.happenedAt ?? new Date();
  const bDate = await businessDate(tx, deps, happenedAt);
  const [inserted] = await tx<{ id: number }[]>`
    INSERT INTO master_tag_logs (
      store_id, master_tag_id, master_code, master_name, card_uid, event_type,
      locker_kind, locker_code, locker_zone, locker_tag_id, visit_id, visit_no,
      source, result, reason, operator_id, holder_name, event_key, happened_at, business_date, detail
    ) VALUES (
      ${store}, ${p.masterTagId}, ${p.masterCode}, ${p.masterName}, ${p.cardUid}, ${p.eventType},
      ${p.lockerKind ?? null}, ${p.lockerCode ?? null}, ${p.lockerZone ?? null}, ${p.lockerTagId ?? null}, ${p.visitId ?? null}, ${p.visitNo ?? null},
      ${p.source}, ${p.result}, ${p.reason.slice(0, 200)}, ${p.operatorId}, ${p.holderName}, ${p.eventKey ?? null}, ${happenedAt}, ${bDate}, ${tx.json((p.detail ?? {}) as never)}
    )
    ON CONFLICT (store_id, event_key) WHERE event_key IS NOT NULL DO NOTHING
    RETURNING id`;
  if (inserted) return { log: await loadLogById(tx, Number(inserted.id)), replayed: false };
  const [existing] = await tx<{ id: number }[]>`
    SELECT id FROM master_tag_logs WHERE store_id = ${store} AND event_key = ${p.eventKey!}`;
  return { log: await loadLogById(tx, Number(existing!.id)), replayed: true };
}

interface LockerTargetSnapshot {
  lockerCode: string;
  lockerKind: LockerLockKind;
  lockerZone: TagZone | null;
  tagKind: TagKind | null;
  vipLevel: number | null;
  tagCardUid: string | null;
  lockerTagId: number | null;
  visitId: number | null;
  visitNo: string | null;
}

async function resolveLockerSnapshot(db: Db, lockerCode: string, explicitKind?: LockerLockKind): Promise<LockerTargetSnapshot> {
  const store = currentStoreId();
  const [t] = await db<{ id: number; zone: TagZone; kind: TagKind; vipLevel: number | null; cardUid: string | null; visitId: number | null; visitNo: string | null }[]>`
    SELECT t.id, t.zone, t.kind, t.vip_level, t.card_uid, v.id AS visit_id, v.visit_no
    FROM hand_tags t LEFT JOIN visits v ON v.tag_id = t.id AND v.status = 'open'
    WHERE t.store_id = ${store} AND t.code = ${lockerCode} AND t.deleted_at IS NULL`;
  const inferred: LockerLockKind = explicitKind ?? (t ? 'clothes' : /^P\d+$/i.test(lockerCode) ? 'phone' : 'other');
  return {
    lockerCode,
    lockerKind: inferred,
    lockerZone: t?.zone ?? null,
    tagKind: t?.kind ?? null,
    vipLevel: t?.vipLevel ?? null,
    tagCardUid: t?.cardUid ?? null,
    lockerTagId: t ? Number(t.id) : null,
    visitId: t?.visitId ? Number(t.visitId) : null,
    visitNo: t?.visitNo ?? null,
  };
}

// ───────────────────────── 万能卡主档 CRUD ─────────────────────────

async function listMasterTags(db: Db, actor: Actor): Promise<MasterTagListView> {
  const store = currentStoreId();
  const [rows, stats, staffRows] = await Promise.all([
    db<
      {
        id: number;
        code: string;
        name: string;
        cardUid: string | null;
        holderStaffId: number | null;
        holderName: string | null;
        active: boolean;
        deletedAt: Date | null;
        deletedByName: string | null;
        createdByName: string;
        createdAt: Date;
        updatedByName: string;
        updatedAt: Date;
      }[]
    >`
      SELECT m.id, m.code, m.name, m.card_uid, m.holder_staff_id, hs.display_name AS holder_name,
             m.active, m.deleted_at, ds.display_name AS deleted_by_name,
             cs.display_name AS created_by_name, m.created_at,
             us.display_name AS updated_by_name, m.updated_at
      FROM master_hand_tags m
      LEFT JOIN staff hs ON hs.id = m.holder_staff_id
      LEFT JOIN staff ds ON ds.id = m.deleted_by
      JOIN staff cs ON cs.id = m.created_by
      JOIN staff us ON us.id = m.updated_by
      WHERE m.store_id = ${store}
      ORDER BY m.deleted_at IS NOT NULL, m.active DESC, m.code, m.id`,
    db<{ masterTagId: number; openCount: number; lastOpenedAt: Date | null }[]>`
      SELECT master_tag_id, count(*)::int AS open_count, max(happened_at) AS last_opened_at
      FROM master_tag_logs
      WHERE store_id = ${store} AND event_type IN ('locker_swipe_open', 'locker_remote_open') AND result = 'ok'
      GROUP BY master_tag_id`,
    db<{ id: number; displayName: string; role: string }[]>`
      SELECT s.id::int AS id, s.display_name, s.role
      FROM staff s
      WHERE s.active AND NOT s.system AND s.role NOT IN ('tablet', 'room_terminal') AND ${staffInStore(db, store)}
      ORDER BY (s.role = 'owner') DESC, s.display_name, s.id`,
  ]);
  const canManage = can(actor, 'frontdesk.tags');
  const statMap = new Map(stats.map((s) => [Number(s.masterTagId), { openCount: s.openCount, lastOpenedAt: s.lastOpenedAt ? new Date(s.lastOpenedAt).toISOString() : null }]));
  const mapRow = (r: (typeof rows)[number]): MasterHandTag => {
    const id = Number(r.id);
    const st = statMap.get(id);
    return {
      id,
      code: r.code,
      name: r.name,
      // 非「维护手牌池」角色仅返回脱敏芯片号，避免低权限账号读取完整 UID 冒充实体刷卡（PR #938 安全 P1）
      cardUid: canManage ? r.cardUid : maskMasterCardUid(r.cardUid),
      holderStaffId: r.holderStaffId !== null ? Number(r.holderStaffId) : null,
      holderName: r.holderName,
      active: r.active,
      deletedAt: r.deletedAt ? new Date(r.deletedAt).toISOString() : null,
      deletedByName: r.deletedByName,
      createdByName: r.createdByName,
      createdAt: new Date(r.createdAt).toISOString(),
      updatedByName: r.updatedByName,
      updatedAt: new Date(r.updatedAt).toISOString(),
      openCount: st?.openCount ?? 0,
      lastOpenedAt: st?.lastOpenedAt ?? null,
    };
  };
  const all = rows.map(mapRow);
  return {
    tags: all.filter((x) => !x.deletedAt),
    deleted: all.filter((x) => !!x.deletedAt),
    staffOptions: staffRows.map((s) => ({
      id: s.id,
      displayName: s.displayName,
      roleLabel: ROLE_LABELS[s.role as keyof typeof ROLE_LABELS] ?? s.role,
    })),
    canManage,
  };
}

async function createMasterTag(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ id: number; code: string; cardUid: string | null }> {
  const input = parse(CreateInput, raw);
  const store = currentStoreId();
  const uid = input.cardUid ?? null;
  let created: { id: number; code: string; cardUid: string | null };
  try {
    created = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      if (uid) {
        await lockCardBindings(tx);
        await assertCardUidFreeForMaster(tx, uid);
      }
      const holder = await resolveHolder(tx, input.holderStaffId ?? null);
      const [dup] = await tx<{ id: number }[]>`
        SELECT id FROM master_hand_tags WHERE store_id = ${store} AND code = ${input.code} AND deleted_at IS NULL`;
      if (dup) throw conflict('MASTER_TAG_CODE_TAKEN', `万能卡编号 ${input.code} 已经存在，请换一个编号`);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO master_hand_tags (store_id, code, name, card_uid, holder_staff_id, active, created_by, updated_by)
        VALUES (${store}, ${input.code}, ${input.name}, ${uid}, ${holder.id}, true, ${ctx.actor.id}, ${ctx.actor.id})
        RETURNING id`;
      const id = Number(row!.id);
      await appendLogTx(tx, deps, {
        masterTagId: id,
        masterCode: input.code,
        masterName: input.name,
        cardUid: uid,
        eventType: 'card_created',
        source: 'web',
        result: 'ok',
        reason: uid ? `新增万能卡并录入芯片号 ${uid}` : '新增万能卡（待录芯片号）',
        operatorId: ctx.actor.id,
        holderName: holder.name,
        detail: { holderStaffId: holder.id },
      });
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'master_tag_created',
        targetType: 'master_hand_tag',
        targetId: id,
        detail: { code: input.code, name: input.name, cardUid: uid, holderStaffId: holder.id, holderName: holder.name },
        ip: ctx.ip,
      });
      return { id, code: input.code, cardUid: uid };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'master_hand_tags_store_code_uq')) throw conflict('MASTER_TAG_CODE_TAKEN', `万能卡编号 ${input.code} 刚被别人建了，请换一个`);
    if (isUniqueViolation(error, 'master_hand_tags_store_uid_uq')) throw conflict('MASTER_CARD_BOUND', '这张芯片号刚刚被录到了另一张万能卡上，请刷新核对');
    throw error;
  }
  wakeMasterTagLogWatchers(store);
  return created;
}

async function updateMasterTag(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; code: string; active: boolean }> {
  const input = parse(UpdateInput, raw);
  const store = currentStoreId();
  let updated: { id: number; code: string; active: boolean };
  try {
    updated = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [cur] = await tx<{ id: number; code: string; name: string; cardUid: string | null; holderStaffId: number | null; active: boolean }[]>`
        SELECT id, code, name, card_uid, holder_staff_id, active FROM master_hand_tags
        WHERE id = ${id} AND store_id = ${store} AND deleted_at IS NULL FOR UPDATE`;
      if (!cur) throw notFound('万能卡不存在（可能刚被删除），请刷新');
      const nextCode = input.code ?? cur.code;
      if (!input.active || nextCode !== cur.code) await assertMasterCardNotSyncingTx(tx, store, id);
      const nextHolderId = input.holderStaffId === undefined ? cur.holderStaffId : input.holderStaffId;
      const holder = await resolveHolder(tx, nextHolderId);
      if (nextCode !== cur.code) {
        const [used] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM master_tag_logs
          WHERE master_tag_id = ${id} AND event_type IN ('locker_swipe_open', 'locker_remote_open')`;
        if ((used?.n ?? 0) > 0) throw conflict('MASTER_TAG_HAS_HISTORY', `万能卡 ${cur.code} 已有开柜日志，不能改编号；如需换号请新增一张`);
        const [dup] = await tx<{ id: number }[]>`
          SELECT id FROM master_hand_tags WHERE store_id = ${store} AND code = ${nextCode} AND deleted_at IS NULL AND id <> ${id}`;
        if (dup) throw conflict('MASTER_TAG_CODE_TAKEN', `万能卡编号 ${nextCode} 已经存在，请换一个`);
      }
      await tx`
        UPDATE master_hand_tags
        SET code = ${nextCode}, name = ${input.name}, holder_staff_id = ${holder.id}, active = ${input.active}, updated_by = ${ctx.actor.id}, updated_at = now()
        WHERE id = ${id}`;
      const changes: string[] = [];
      if (nextCode !== cur.code) changes.push(`编号 ${cur.code} → ${nextCode}`);
      if (input.name !== cur.name) changes.push(`名称「${input.name || '空'}」`);
      if (holder.id !== cur.holderStaffId) changes.push(`保管人「${holder.name || '未指定'}」`);
      if (input.active !== cur.active) changes.push(input.active ? '恢复启用' : '停用万能卡');
      await appendLogTx(tx, deps, {
        masterTagId: id,
        masterCode: nextCode,
        masterName: input.name,
        cardUid: cur.cardUid,
        eventType: 'card_updated',
        source: 'web',
        result: 'ok',
        reason: changes.length ? changes.join('；') : '保存万能卡信息',
        operatorId: ctx.actor.id,
        holderName: holder.name,
        detail: {
          before: { code: cur.code, name: cur.name, holderStaffId: cur.holderStaffId, active: cur.active },
          after: { code: nextCode, name: input.name, holderStaffId: holder.id, active: input.active },
        },
      });
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'master_tag_updated',
        targetType: 'master_hand_tag',
        targetId: id,
        detail: {
          summary: `修改万能卡 ${cur.code}${changes.length ? `（${changes.join('；')}）` : ''}`,
          before: { code: cur.code, name: cur.name, holderStaffId: cur.holderStaffId, active: cur.active },
          after: { code: nextCode, name: input.name, holderStaffId: holder.id, active: input.active },
        },
        ip: ctx.ip,
      });
      return { id, code: nextCode, active: input.active };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'master_hand_tags_store_code_uq')) throw conflict('MASTER_TAG_CODE_TAKEN', `万能卡编号刚被别人占用，请换一个`);
    throw error;
  }
  wakeMasterTagLogWatchers(store);
  return updated;
}

async function setMasterTagCard(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; code: string; cardUid: string | null }> {
  const input = parse(CardInput, raw);
  const store = currentStoreId();
  let changed = false;
  let result: { id: number; code: string; cardUid: string | null };
  try {
    result = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockCardBindings(tx);
      const [cur] = await tx<{ id: number; code: string; name: string; cardUid: string | null; holderName: string | null }[]>`
        SELECT m.id, m.code, m.name, m.card_uid, s.display_name AS holder_name
        FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
        WHERE m.id = ${id} AND m.store_id = ${store} AND m.deleted_at IS NULL FOR UPDATE OF m`;
      if (!cur) throw notFound('万能卡不存在（可能刚被删除），请刷新');
      if (cur.cardUid === input.cardUid) return { id, code: cur.code, cardUid: cur.cardUid };
      await assertMasterCardNotSyncingTx(tx, store, id);
      if (input.cardUid !== null) await assertCardUidFreeForMaster(tx, input.cardUid, id);
      await tx`UPDATE master_hand_tags SET card_uid = ${input.cardUid}, updated_by = ${ctx.actor.id}, updated_at = now() WHERE id = ${id}`;
      changed = true;
      const reason = input.cardUid === null ? `解绑原芯片号 ${cur.cardUid}` : cur.cardUid ? `更换芯片号：${cur.cardUid} → ${input.cardUid}` : `录入芯片号 ${input.cardUid}`;
      await appendLogTx(tx, deps, {
        masterTagId: id,
        masterCode: cur.code,
        masterName: cur.name,
        cardUid: input.cardUid ?? cur.cardUid,
        eventType: 'card_uid_changed',
        source: 'web',
        result: 'ok',
        reason,
        operatorId: ctx.actor.id,
        holderName: cur.holderName ?? '',
        detail: { before: cur.cardUid, after: input.cardUid },
      });
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'master_tag_card',
        targetType: 'master_hand_tag',
        targetId: id,
        detail: { code: cur.code, before: cur.cardUid, after: input.cardUid },
        ip: ctx.ip,
      });
      return { id, code: cur.code, cardUid: input.cardUid };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'master_hand_tags_store_uid_uq')) throw conflict('MASTER_CARD_BOUND', '这张芯片号刚刚被录入到了另一张万能卡上，请刷新核对');
    throw error;
  }
  if (changed) wakeMasterTagLogWatchers(store);
  return result;
}

async function deleteMasterTag(deps: Deps, id: number, ctx: OpContext): Promise<{ id: number; code: string }> {
  const store = currentStoreId();
  const res = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [cur] = await tx<{ id: number; code: string; name: string; cardUid: string | null; holderName: string | null }[]>`
      SELECT m.id, m.code, m.name, m.card_uid, s.display_name AS holder_name
      FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
      WHERE m.id = ${id} AND m.store_id = ${store} AND m.deleted_at IS NULL FOR UPDATE OF m`;
    if (!cur) throw notFound('万能卡不存在（可能刚被删除），请刷新');
    await assertMasterCardNotSyncingTx(tx, store, id);
    await tx`
      UPDATE master_hand_tags
      SET active = false, card_uid = NULL, deleted_at = now(), deleted_by = ${ctx.actor.id}, updated_by = ${ctx.actor.id}, updated_at = now()
      WHERE id = ${id}`;
    await appendLogTx(tx, deps, {
      masterTagId: id,
      masterCode: cur.code,
      masterName: cur.name,
      cardUid: cur.cardUid,
      eventType: 'card_deleted',
      source: 'web',
      result: 'ok',
      reason: cur.cardUid ? `删除万能卡并释放芯片号 ${cur.cardUid}` : '删除万能卡',
      operatorId: ctx.actor.id,
      holderName: cur.holderName ?? '',
      detail: { releasedCardUid: cur.cardUid },
    });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'master_tag_deleted',
      targetType: 'master_hand_tag',
      targetId: id,
      detail: { code: cur.code, name: cur.name, releasedCardUid: cur.cardUid },
      ip: ctx.ip,
    });
    return { id, code: cur.code };
  });
  wakeMasterTagLogWatchers(store);
  return res;
}

// ───────────────────────── 万能卡刷开全部锁柜（前台 / 后台 / 柜锁桥实时回调） ─────────────────────────

async function swipeOpenWithMasterTag(deps: Deps, raw: unknown, ctx: OpContext): Promise<MasterTagSwipeResult> {
  const input = parse(SwipeOpenInput, raw);
  const store = currentStoreId();
  const canManage = can(ctx.actor, 'frontdesk.tags');
  // ① 按列表编号远程代开需要「维护手牌池」权限
  if (!input.cardUid && !canManage) {
    throw forbidden('按万能卡编号远程代开需要「维护手牌池」权限；前台请直接刷实体万能卡芯片');
  }

  const snap = await resolveLockerSnapshot(deps.sql, input.lockerCode, input.lockerKind);
  const controller = lockerControllerFor(deps.config.lockers);
  const sameStore = store === deps.config.lockers.storeId;
  const willActuate = sameStore && ((snap.lockerKind === 'clothes' && controller.info.canOpen) || (snap.lockerKind === 'phone' && controller.info.canSelect));

  // ② 联网柜锁实际触发硬件开柜时，浏览器请求无法作为物理卡片在场证明，须具备「维护手牌池」权限（店长/值班经理），
  // 否则须直接在柜锁终端刷实体万能卡走柜锁桥回调（/api/lockers/bridge/master-swipe，PR #938 安全 P1）
  if (willActuate && !canManage) {
    throw forbidden('触发联网柜锁控制器开柜需要「维护手牌池」权限（店长、值班经理），或在柜锁终端现场刷实体万能卡');
  }

  const [master] = await deps.sql<{ id: number; code: string; name: string; cardUid: string | null; active: boolean; holderName: string | null }[]>`
    SELECT m.id, m.code, m.name, m.card_uid, m.active, s.display_name AS holder_name
    FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
    WHERE m.store_id = ${store} AND m.deleted_at IS NULL
      AND ${input.cardUid ? deps.sql`m.card_uid = ${input.cardUid}` : deps.sql`m.id = ${input.masterTagId!}`}`;
  if (!master) {
    // 若万能卡在首次开柜后被换芯片或删除，带同一 eventKey 的原样重提仍应查回既有结果而非误报 404（R33）
    if (input.eventKey) {
      const [seen] = await deps.sql<{ id: number }[]>`SELECT id FROM master_tag_logs WHERE store_id = ${store} AND event_key = ${input.eventKey}`;
      if (seen) {
        const existing = await loadLogById(deps.sql, Number(seen.id));
        const sameTarget = (input.masterTagId !== undefined && existing.masterTagId === input.masterTagId) || (input.cardUid !== undefined && existing.cardUid === input.cardUid);
        const reasonForReplay = input.reason || (snap.visitNo ? `万能卡应急开启在用锁柜（来访 ${snap.visitNo}）` : '万能卡刷开锁柜');
        const replayHash = hashRequest({
          masterTagId: existing.masterTagId,
          lockerCode: snap.lockerCode,
          lockerKind: snap.lockerKind,
          reason: reasonForReplay,
        });
        const saved = existing.detail?.requestHash;
        if (!sameTarget || (typeof saved === 'string' && saved !== replayHash)) {
          throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔万能卡开柜请求，请刷新页面后重新操作');
        }
        const settled = await findSettledLog(deps.sql, store, existing, input.eventKey);
        return swipeResultFromLog(settled ?? existing, true, canManage);
      }
    }
    throw notFound(input.cardUid ? `芯片号 ${input.cardUid} 未录入到万能卡手牌分类` : '万能卡不存在（可能已删除）');
  }

  const eventType: MasterTagLogEventType = input.cardUid ? 'locker_swipe_open' : 'locker_remote_open';
  const reason = input.reason || (snap.visitNo ? `万能卡应急开启在用锁柜（来访 ${snap.visitNo}）` : '万能卡刷开锁柜');
  const requestHash = hashRequest({
    masterTagId: Number(master.id),
    lockerCode: snap.lockerCode,
    lockerKind: snap.lockerKind,
    reason,
  });

  const assertHashMatch = (log: MasterTagLogItem) => {
    const saved = log.detail?.requestHash;
    if (typeof saved === 'string' && saved !== requestHash) {
      throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔万能卡开柜请求，请刷新页面后重新操作');
    }
  };

  // ③ 未接联网柜锁控制器（或「其他柜」无需硬件驱动）：单笔原子事务幂等登记即可
  if (!willActuate) {
    const hwMessage = '已实时登记万能卡刷开锁柜（未接联网柜锁控制器，按现场刷开记录）';
    const out = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      if (input.eventKey) {
        await lockOpKey(tx, `master_open:${store}:${input.eventKey}`);
        const [seen] = await tx<{ id: number }[]>`SELECT id FROM master_tag_logs WHERE store_id = ${store} AND event_key = ${input.eventKey}`;
        if (seen) {
          const existing = await loadLogById(tx, Number(seen.id));
          assertHashMatch(existing);
          const settled = await findSettledLog(tx, store, existing, input.eventKey);
          return swipeResultFromLog(settled ?? existing, true, canManage);
        }
      }
      const [live] = await tx<{ id: number; code: string; name: string; cardUid: string | null; active: boolean; holderName: string | null }[]>`
        SELECT m.id, m.code, m.name, m.card_uid, m.active, s.display_name AS holder_name
        FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
        WHERE m.id = ${Number(master.id)} AND m.store_id = ${store} AND m.deleted_at IS NULL FOR SHARE OF m`;
      if (!live) throw notFound('万能卡不存在（可能已删除）');
      if (!live.active) {
        const r = await appendLogTx(tx, deps, {
          masterTagId: Number(live.id),
          masterCode: live.code,
          masterName: live.name,
          cardUid: input.cardUid ?? live.cardUid,
          eventType,
          lockerKind: snap.lockerKind,
          lockerCode: snap.lockerCode,
          lockerZone: snap.lockerZone,
          lockerTagId: snap.lockerTagId,
          visitId: snap.visitId,
          visitNo: snap.visitNo,
          source: input.source,
          result: 'failed',
          reason: `万能卡已停用，拒绝开锁${input.reason ? `（原原因：${input.reason}）` : ''}`,
          operatorId: ctx.actor.id,
          holderName: live.holderName ?? '',
          eventKey: input.eventKey ?? null,
          detail: { denied: true, denyReason: 'inactive', requestHash },
        });
        if (!r.replayed) {
          await writeAudit(tx, {
            staffId: ctx.actor.id,
            action: 'master_tag_locker_opened',
            targetType: 'master_hand_tag',
            targetId: Number(live.id),
            detail: { masterCode: live.code, lockerCode: snap.lockerCode, lockerKind: snap.lockerKind, allowed: false, reason: '万能卡已停用' },
            ip: ctx.ip,
          });
        }
        return swipeResultFromLog(r.log, r.replayed, canManage);
      }
      const r = await appendLogTx(tx, deps, {
        masterTagId: Number(live.id),
        masterCode: live.code,
        masterName: live.name,
        cardUid: input.cardUid ?? live.cardUid,
        eventType,
        lockerKind: snap.lockerKind,
        lockerCode: snap.lockerCode,
        lockerZone: snap.lockerZone,
        lockerTagId: snap.lockerTagId,
        visitId: snap.visitId,
        visitNo: snap.visitNo,
        source: input.source,
        result: 'ok',
        reason,
        operatorId: ctx.actor.id,
        holderName: live.holderName ?? '',
        eventKey: input.eventKey ?? null,
        detail: { driver: sameStore ? controller.info.driver : 'none', hwMessage, allLockerAccess: true, requestHash },
      });
      if (!r.replayed) {
        await writeAudit(tx, {
          staffId: ctx.actor.id,
          action: 'master_tag_locker_opened',
          targetType: 'master_hand_tag',
          targetId: Number(live.id),
          detail: {
            masterCode: live.code,
            masterName: live.name,
            lockerCode: snap.lockerCode,
            lockerKind: snap.lockerKind,
            visitNo: snap.visitNo,
            result: 'ok',
            source: input.source,
            reason,
            hwMessage,
          },
          ip: ctx.ip,
        });
      }
      return swipeResultFromLog(r.log, r.replayed, canManage);
    });
    if (!out.replayed) wakeMasterTagLogWatchers(store);
    return out;
  }

  // ④ 联网柜锁实际触发硬件开柜（PR #938 审查 P1）：
  // 会话级非阻塞锁防同编号并发重叠双开 + Phase 1 事务预占 event_key（result='uncertain', phase='pending'）并提交 →
  // 事务外调用硬件控制器 → Phase 2 短事务追加最终结果（phase='settled', settledEventKey=opKey）。
  // 若硬件调用后进程崩溃或 Phase 2 写库失败，Phase 1 的 uncertain 占位行永久落库可见且阻断重复开柜。
  const opKey = input.eventKey ?? randomUUID();
  const baseSource: MasterTagLogSource = controller.info.driver === 'mock' ? 'mock' : input.source;

  return withMasterOpenFlightLock(deps.sql, store, opKey, async (conn) => {
    const phase1 = await conn.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [seen] = await tx<{ id: number }[]>`SELECT id FROM master_tag_logs WHERE store_id = ${store} AND event_key = ${opKey}`;
      if (seen) {
        const existing = await loadLogById(tx, Number(seen.id));
        assertHashMatch(existing);
        const settled = await findSettledLog(tx, store, existing, opKey);
        return { kind: 'existing' as const, log: settled ?? existing };
      }
      const [live] = await tx<{ id: number; code: string; name: string; cardUid: string | null; active: boolean; holderName: string | null }[]>`
        SELECT m.id, m.code, m.name, m.card_uid, m.active, s.display_name AS holder_name
        FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
        WHERE m.id = ${Number(master.id)} AND m.store_id = ${store} AND m.deleted_at IS NULL FOR SHARE OF m`;
      if (!live) throw notFound('万能卡不存在（可能已删除）');
      if (!live.active) {
        const r = await appendLogTx(tx, deps, {
          masterTagId: Number(live.id),
          masterCode: live.code,
          masterName: live.name,
          cardUid: input.cardUid ?? live.cardUid,
          eventType,
          lockerKind: snap.lockerKind,
          lockerCode: snap.lockerCode,
          lockerZone: snap.lockerZone,
          lockerTagId: snap.lockerTagId,
          visitId: snap.visitId,
          visitNo: snap.visitNo,
          source: input.source,
          result: 'failed',
          reason: `万能卡已停用，拒绝开锁${input.reason ? `（原原因：${input.reason}）` : ''}`,
          operatorId: ctx.actor.id,
          holderName: live.holderName ?? '',
          eventKey: opKey,
          detail: { denied: true, denyReason: 'inactive', requestHash },
        });
        if (!r.replayed) {
          await writeAudit(tx, {
            staffId: ctx.actor.id,
            action: 'master_tag_locker_opened',
            targetType: 'master_hand_tag',
            targetId: Number(live.id),
            detail: { masterCode: live.code, lockerCode: snap.lockerCode, lockerKind: snap.lockerKind, allowed: false, reason: '万能卡已停用' },
            ip: ctx.ip,
          });
        }
        return { kind: 'denied' as const, log: r.log, replayed: r.replayed };
      }
      // 原子占位（UNIQUE (store_id, event_key) 兜底）
      const claimed = await appendLogTx(tx, deps, {
        masterTagId: Number(live.id),
        masterCode: live.code,
        masterName: live.name,
        cardUid: input.cardUid ?? live.cardUid,
        eventType,
        lockerKind: snap.lockerKind,
        lockerCode: snap.lockerCode,
        lockerZone: snap.lockerZone,
        lockerTagId: snap.lockerTagId,
        visitId: snap.visitId,
        visitNo: snap.visitNo,
        source: baseSource,
        result: 'uncertain',
        reason,
        operatorId: ctx.actor.id,
        holderName: live.holderName ?? '',
        eventKey: opKey,
        detail: { phase: 'pending', requestHash, driver: controller.info.driver, hwMessage: '已向柜锁下发开锁指令，结果待确认', allLockerAccess: true },
      });
      if (claimed.replayed) {
        assertHashMatch(claimed.log);
        const settled = await findSettledLog(tx, store, claimed.log, opKey);
        return { kind: 'existing' as const, log: settled ?? claimed.log };
      }
      return { kind: 'claimed' as const, claimLog: claimed.log, live };
    });

    if (phase1.kind === 'existing') {
      return swipeResultFromLog(phase1.log, true, canManage);
    }
    if (phase1.kind === 'denied') {
      if (!phase1.replayed) wakeMasterTagLogWatchers(store);
      return swipeResultFromLog(phase1.log, phase1.replayed, canManage);
    }

    // 在数据库事务外调柜锁控制器（绝不拿着数据库连接等硬件 5 秒）
    let opened = false;
    let result: MasterTagLogResult = 'failed';
    let hwMessage = '';
    try {
      if (snap.lockerKind === 'clothes' && controller.info.canOpen) {
        const meta = snap.lockerZone && snap.tagKind ? { zone: snap.lockerZone, kind: snap.tagKind, vipLevel: snap.vipLevel, cardUid: snap.tagCardUid } : undefined;
        const r = await controller.open(snap.lockerCode, meta);
        opened = r.opened;
        result = r.opened ? 'ok' : r.uncertain ? 'uncertain' : 'failed';
        hwMessage = r.message;
      } else if (snap.lockerKind === 'phone' && controller.info.canSelect) {
        const r = await controller.selectOpen(snap.lockerCode);
        opened = r.ok;
        result = r.ok ? 'ok' : r.uncertain ? 'uncertain' : 'failed';
        hwMessage = r.message;
      }
    } catch (error) {
      opened = false;
      result = 'uncertain';
      hwMessage = `调用柜锁控制器异常（${error instanceof Error ? error.message : String(error)}），结果待确认，请到柜前确认`.slice(0, 200);
    }

    let settledLog: MasterTagLogItem;
    try {
      settledLog = await conn.begin(async (tx) => {
        await setTxTimeouts(tx);
        const r = await appendLogTx(tx, deps, {
          masterTagId: Number(phase1.live.id),
          masterCode: phase1.live.code,
          masterName: phase1.live.name,
          cardUid: input.cardUid ?? phase1.live.cardUid,
          eventType,
          lockerKind: snap.lockerKind,
          lockerCode: snap.lockerCode,
          lockerZone: snap.lockerZone,
          lockerTagId: snap.lockerTagId,
          visitId: snap.visitId,
          visitNo: snap.visitNo,
          source: baseSource,
          result,
          reason,
          operatorId: ctx.actor.id,
          holderName: phase1.live.holderName ?? '',
          eventKey: null,
          detail: {
            phase: 'settled',
            settledEventKey: opKey,
            claimLogId: phase1.claimLog.id,
            requestHash,
            driver: controller.info.driver,
            hwMessage,
            allLockerAccess: true,
          },
        });
        await writeAudit(tx, {
          staffId: ctx.actor.id,
          action: 'master_tag_locker_opened',
          targetType: 'master_hand_tag',
          targetId: Number(phase1.live.id),
          detail: {
            masterCode: phase1.live.code,
            masterName: phase1.live.name,
            lockerCode: snap.lockerCode,
            lockerKind: snap.lockerKind,
            visitNo: snap.visitNo,
            result,
            source: baseSource,
            reason,
            hwMessage,
          },
          ip: ctx.ip,
        });
        return r.log;
      });
    } catch (error) {
      // Phase 2 失败时 Phase 1 的 uncertain 占位行已在库中，立即唤醒实时日志提示人工核对
      wakeMasterTagLogWatchers(store);
      throw error;
    }

    wakeMasterTagLogWatchers(store);
    return swipeResultFromLog(
      settledLog,
      false,
      canManage,
      opened ? `万能卡 ${masterTagLabel(phase1.live)} 已开启${LOCKER_LOCK_KIND_LABELS[snap.lockerKind]} ${snap.lockerCode}（${hwMessage}）` : hwMessage,
    );
  });
}

/** 按 eventKey 查回万能卡刷开结果（前端「结果待确认」恢复，只读且绝不再次触发柜锁） */
async function lookupMasterSwipeOp(deps: Deps, eventKey: string, actor: Actor): Promise<MasterTagOpLookupResult> {
  const store = currentStoreId();
  const canManage = can(actor, 'frontdesk.tags');
  const [seen] = await deps.sql<{ id: number }[]>`
    SELECT id FROM master_tag_logs WHERE store_id = ${store} AND event_key = ${eventKey}`;
  if (!seen) return { found: false };
  const claim = await loadLogById(deps.sql, Number(seen.id));
  const settled = await findSettledLog(deps.sql, store, claim, eventKey);
  if (settled) {
    return { found: true, state: 'settled', result: swipeResultFromLog(settled, true, canManage) };
  }
  if (claim.detail?.phase === 'pending') {
    const inFlight = await isMasterOpenInFlight(deps.sql, store, eventKey);
    return {
      found: true,
      state: inFlight ? 'in_progress' : 'uncertain',
      result: swipeResultFromLog(
        claim,
        true,
        canManage,
        inFlight ? '该笔万能卡开柜请求仍在向柜锁下发中，请稍候再次查回' : '上次开柜已向柜锁下发但未能记录结果（结果待确认），请到柜前确认，系统不会重复开柜',
      ),
    };
  }
  return { found: true, state: 'settled', result: swipeResultFromLog(claim, true, canManage) };
}

async function listBridgeMasterCards(deps: Deps) {
  const store = deps.config.lockers.storeId;
  return runInStore(store, async () => {
    const rows = await deps.sql<{ id: number; code: string; name: string; cardUid: string; holderName: string | null; updatedAt: Date }[]>`
      SELECT m.id, m.code, m.name, m.card_uid, s.display_name AS holder_name, m.updated_at
      FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
      WHERE m.store_id = ${store} AND m.deleted_at IS NULL AND m.active AND m.card_uid IS NOT NULL
      ORDER BY m.code, m.id`;
    return {
      storeId: store,
      cards: rows.map((r) => ({
        id: Number(r.id),
        code: r.code,
        name: r.name,
        cardUid: r.cardUid,
        holderName: r.holderName,
        updatedAt: new Date(r.updatedAt).toISOString(),
      })),
    };
  });
}

async function recordBridgeMasterSwipe(deps: Deps, raw: unknown, ip: string): Promise<MasterTagSwipeResult> {
  const input = parse(BridgeSwipeInput, raw);
  const store = deps.config.lockers.storeId;
  const out = await runInStore(store, async () => {
    const [master] = await deps.sql<{ id: number; code: string; name: string; active: boolean; holderName: string | null }[]>`
      SELECT m.id, m.code, m.name, m.active, s.display_name AS holder_name
      FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
      WHERE m.store_id = ${store} AND m.card_uid = ${input.cardUid} AND m.deleted_at IS NULL`;
    if (!master) throw notFound(`芯片号 ${input.cardUid} 未登记为本店万能卡`);

    const snap = await resolveLockerSnapshot(deps.sql, input.lockerCode, input.lockerKind);
    const allowed = master.active;
    const finalResult: MasterTagLogResult = allowed ? input.result : 'failed';
    const reason = allowed ? input.reason || '柜前刷万能卡开启锁柜' : `万能卡已停用，拒绝开锁${input.reason ? `（${input.reason}）` : ''}`;
    const happenedAt = input.happenedAt ? new Date(input.happenedAt) : new Date();

    const { log, replayed } = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const r = await appendLogTx(tx, deps, {
        masterTagId: Number(master.id),
        masterCode: master.code,
        masterName: master.name,
        cardUid: input.cardUid,
        eventType: 'locker_swipe_open',
        lockerKind: snap.lockerKind,
        lockerCode: snap.lockerCode,
        lockerZone: snap.lockerZone,
        lockerTagId: snap.lockerTagId,
        visitId: snap.visitId,
        visitNo: snap.visitNo,
        source: 'bridge',
        result: finalResult,
        reason,
        operatorId: null,
        holderName: master.holderName ?? '',
        eventKey: input.eventKey ?? null,
        happenedAt,
        detail: { via: 'bridge', deviceId: input.deviceId ?? null, denied: !allowed, allLockerAccess: true },
      });
      if (!r.replayed) {
        await writeAudit(tx, {
          staffId: null,
          action: 'master_tag_locker_opened',
          targetType: 'master_hand_tag',
          targetId: Number(master.id),
          detail: {
            masterCode: master.code,
            masterName: master.name,
            lockerCode: snap.lockerCode,
            lockerKind: snap.lockerKind,
            visitNo: snap.visitNo,
            allowed,
            result: finalResult,
            source: 'bridge',
            deviceId: input.deviceId ?? null,
            reason,
          },
          ip,
        });
      }
      return r;
    });

    return {
      allowed,
      opened: allowed && finalResult === 'ok',
      uncertain: allowed && finalResult === 'uncertain',
      replayed,
      message: allowed ? `万能卡 ${masterTagLabel(master)} 刷开 ${snap.lockerCode} 已实时记录` : `万能卡 ${masterTagLabel(master)} 已停用，拒绝开锁`,
      log,
    };
  });
  wakeMasterTagLogWatchers(store);
  return out;
}

// ───────────────────────── 独立操作日志查询、实时长轮询与导出 ─────────────────────────

const OPEN_EVENTS: MasterTagLogEventType[] = ['locker_swipe_open', 'locker_remote_open'];
const MANAGE_EVENTS: MasterTagLogEventType[] = ['card_sync', 'card_created', 'card_updated', 'card_uid_changed', 'card_deleted'];

async function queryLogs(
  db: Db,
  deps: Deps,
  q: { masterTagId?: number; category: 'all' | 'open' | 'manage'; date?: string; lockerCode?: string; before?: number; limit: number },
  canManage: boolean,
): Promise<MasterTagLogsPage> {
  const store = currentStoreId();
  const codeFilter = q.lockerCode ? normalizeLockerCode(q.lockerCode) : null;
  const events = q.category === 'open' ? OPEN_EVENTS : q.category === 'manage' ? MANAGE_EVENTS : null;
  const today = await businessDate(db, deps, new Date());

  const [rows, metaRows] = await Promise.all([
    db<RawLogRow[]>`
      SELECT l.id, l.master_tag_id, l.master_code, l.master_name, l.card_uid, l.event_type,
             l.locker_kind, l.locker_code, l.locker_zone, l.locker_tag_id, l.visit_id, l.visit_no,
             l.source, l.result, l.reason, s.display_name AS operator_name, l.holder_name,
             l.happened_at, l.created_at, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, l.detail
      FROM master_tag_logs l LEFT JOIN staff s ON s.id = l.operator_id
      WHERE l.store_id = ${store}
        AND ${visibleLogCond(db)}
        ${q.masterTagId ? db`AND l.master_tag_id = ${q.masterTagId}` : db``}
        ${events ? db`AND l.event_type = ANY(${events}::text[])` : db``}
        ${q.date ? db`AND l.business_date = ${q.date}::date` : db``}
        ${codeFilter ? db`AND l.locker_code ILIKE ${`%${codeFilter}%`}` : db``}
        ${q.before ? db`AND l.id < ${q.before}` : db``}
      ORDER BY l.id DESC
      LIMIT ${q.limit + 1}`,
    db<{ latestId: number; todayOpenCount: number }[]>`
      SELECT coalesce(max(l.id), 0)::bigint AS latest_id,
             count(*) FILTER (WHERE l.business_date = ${today}::date AND l.event_type IN ('locker_swipe_open', 'locker_remote_open') AND ${visibleLogCond(db)})::int AS today_open_count
      FROM master_tag_logs l WHERE l.store_id = ${store}`,
  ]);

  const hasMore = rows.length > q.limit;
  const pageRows = hasMore ? rows.slice(0, q.limit) : rows;
  const items = pageRows.map((r) => sanitizeMasterTagLog(mapLogRow(r), canManage));
  const meta = metaRows[0];
  return {
    items,
    nextCursor: hasMore && items.length ? items.at(-1)!.id : null,
    latestId: Number(meta?.latestId ?? 0),
    todayOpenCount: meta?.todayOpenCount ?? 0,
  };
}

async function latestLogIdOf(db: Db, store: number): Promise<number> {
  const [row] = await db<{ latestId: number }[]>`SELECT coalesce(max(id), 0)::bigint AS latest_id FROM master_tag_logs WHERE store_id = ${store}`;
  return Number(row?.latestId ?? 0);
}

function formatStoreTimestamp(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

// ───────────────────────── 路由注册 ─────────────────────────

export function registerMasterTagRoutes(app: FastifyInstance, deps: Deps): void {
  const { sql } = deps;

  app.get('/api/frontdesk/master-tags', { preHandler: guard('frontdesk.read') }, async (req) => listMasterTags(sql, req.actor));

  app.post('/api/frontdesk/master-tags', { preHandler: guard('frontdesk.tags') }, async (req, reply) => {
    const created = await createMasterTag(deps, req.body, ctxOf(req));
    reply.status(201);
    return created;
  });

  app.put('/api/frontdesk/master-tags/:id', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return updateMasterTag(deps, id, req.body, ctxOf(req));
  });

  app.put('/api/frontdesk/master-tags/:id/card', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return setMasterTagCard(deps, id, req.body, ctxOf(req));
  });

  app.post('/api/frontdesk/master-tags/:id/delete', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return deleteMasterTag(deps, id, ctxOf(req));
  });

  app.post('/api/frontdesk/master-tags/swipe-open', { preHandler: guardAny('frontdesk.tags', 'frontdesk.operate') }, async (req) => swipeOpenWithMasterTag(deps, req.body, ctxOf(req)));

  app.get('/api/frontdesk/master-tags/ops/:eventKey', { preHandler: guardAny('frontdesk.tags', 'frontdesk.operate') }, async (req) => {
    const { eventKey } = parse(EventKeyParam, req.params);
    return lookupMasterSwipeOp(deps, eventKey, req.actor);
  });

  app.get('/api/frontdesk/master-tags/logs', { preHandler: guard('frontdesk.read') }, async (req) => {
    const q = parse(LogsQuery, req.query ?? {});
    return queryLogs(sql, deps, q, can(req.actor, 'frontdesk.tags'));
  });

  app.get('/api/frontdesk/master-tags/logs/live', { preHandler: guard('frontdesk.read') }, async (req, reply) => {
    const { sinceId, timeoutMs } = parse(LiveQuery, req.query ?? {});
    const store = currentStoreId();
    const latestId = await longPoll(req, reply, {
      waitMs: timeoutMs,
      read: () => latestLogIdOf(sql, store),
      changed: (id) => id > sinceId,
      sleep: (ms) => waitForMasterTagLogChange(store, ms),
      recheckMs: MASTER_TAG_LIVE_RECHECK_MS,
    });
    return { changed: latestId > sinceId, latestId };
  });

  app.get('/api/frontdesk/master-tags/logs.csv', { preHandler: guard('frontdesk.tags') }, async (req, reply) => {
    const q = parse(LogsQuery, req.query ?? {});
    const page = await queryLogs(sql, deps, { ...q, before: undefined, limit: LOG_EXPORT_MAX }, true);
    await writeAudit(sql, {
      staffId: req.actor.id,
      action: 'export',
      targetType: 'master_tag_logs',
      detail: { kind: 'master_tag_logs', masterTagId: q.masterTagId ?? null, category: q.category, date: q.date ?? null, rows: page.items.length },
      ip: req.ip,
    });
    const csv = toCsv([
      ['时间', '营业日', '万能卡编号', '万能卡名称', '芯片号', '事件类型', '锁柜类型', '锁柜号', '在店来访单', '来源', '结果', '保管人', '经办人', '原因说明'],
      ...page.items.map((item) => [
        formatStoreTimestamp(item.happenedAt, deps.config.timezone),
        item.businessDate,
        item.masterCode,
        item.masterName,
        item.cardUid ?? '',
        MASTER_TAG_LOG_EVENT_LABELS[item.eventType] ?? item.eventType,
        item.lockerKind ? LOCKER_LOCK_KIND_LABELS[item.lockerKind] : '',
        item.lockerCode ?? '',
        item.visitNo ?? '',
        MASTER_TAG_LOG_SOURCE_LABELS[item.source] ?? item.source,
        MASTER_TAG_LOG_RESULT_LABELS[item.result] ?? item.result,
        item.holderName,
        item.operatorName ?? (item.source === 'bridge' ? '柜锁桥自动' : ''),
        item.reason,
      ]),
    ]);
    return csvReply(reply, `万能卡操作日志-${q.date ?? '全部'}.csv`, csv);
  });

  // ── 硬件柜锁桥实时回调与白名单同步（app.ts onRequest 已按 LOCKER_BRIDGE_TOKEN 鉴权并限流） ──
  app.get('/api/lockers/bridge/master-cards', async () => listBridgeMasterCards(deps));

  app.post('/api/lockers/bridge/master-swipe', async (req) => recordBridgeMasterSwipe(deps, req.body, req.ip));
}
