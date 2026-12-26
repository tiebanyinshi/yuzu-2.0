// 对客按摩双 APK（包房按摩 / 休息按摩）技师上钟 / 下钟服务（店主 2026-12-21 需求）：
//   · 上钟：技师输入自己的工号 + 刷客人手牌（cardUid）或手动输入客人手牌号（tagCode）核对起钟；
//     复用 arriveCore（来访 → 技师队列 → 钟单），核对不符记 room_tag_checks 异常并拒起钟；
//   · 下钟：技师输入自己的工号结束当前房间/床位上钟中的钟单（技师队列 → 钟单，与 terminalFinish 同序）；
//     距离项目计划结束时间严格超过 5 分钟（含暂停顺延）时必须填写备注，写入钟房日志、审计日志、同步流水并推送钟房提醒（OA 通知 + 钟房页右上角实时弹窗）。

import { z } from 'zod';
import { EARLY_FINISH_REASON_MAX, EARLY_FINISH_REASON_MIN, EARLY_FINISH_THRESHOLD_MINUTES, earlyFinishCheckOf } from '@shared/clockroom';
import { normalizeTagCode } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import type { GuestMassageClockFinishResult, GuestMassageClockStartResult } from '@shared/guest-massage';
import { isLobbyBusinessType } from '@shared/room-center';
import { maskTag } from '@shared/room-terminal';
import { spaceLabel } from '@shared/spaces';
import type { Db } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { finishLocked, lockQueue, lockSession } from './clockroom';
import { arriveCore } from './clockroom-arrive';
import { notifyEarlyFinishClockroomTx } from './clockroom-early-finish';
import { businessDate } from './frontdesk';
import type { BoundSpaceInfo } from './guest-massage-catalog';
import { wakeGuestMassageCatalogWatchers } from './guest-massage-live';
import { releaseQueued } from './room-center-queue';
import { settleQuietly } from './room-waits';

const TechNoSchema = z.string('请输入技师工号').trim().min(1, '请输入技师工号').max(24, '技师工号格式不正确');

const StartClockInput = z
  .object({
    techNo: TechNoSchema,
    tagCode: z.string().trim().max(32, '手牌号格式不正确').optional(),
    cardUid: z.string().trim().max(64, '手牌芯片号格式不正确').optional(),
  })
  .refine((v) => Boolean((v.tagCode && v.tagCode.length > 0) || (v.cardUid && v.cardUid.length > 0)), {
    message: '请刷客人手牌或手动输入客人手牌号',
  });

const FinishClockInput = z.object({
  techNo: TechNoSchema,
  reason: z.string().trim().max(EARLY_FINISH_REASON_MAX, `备注最多 ${EARLY_FINISH_REASON_MAX} 字`).optional().default(''),
});

async function findActiveTechByNo(db: Db, techNo: string): Promise<{ id: number; techNo: string; name: string }> {
  const store = currentStoreId();
  const [t] = await db<{ id: number; techNo: string; name: string }[]>`
    SELECT id::int AS id, tech_no, name FROM technicians
    WHERE store_id = ${store} AND active AND lower(btrim(tech_no)) = lower(${techNo})
    LIMIT 1`;
  if (!t) throw notFound(`未找到工号为「${techNo}」的在职技师，请核对工号后重试`);
  return t;
}

/** 双 APK 技师核对工号 + 刷/填客人手牌起钟 */
export async function startGuestMassageSession(deps: Deps, bound: BoundSpaceInfo, sessionId: number, raw: unknown, ctx: OpContext): Promise<GuestMassageClockStartResult> {
  const input = parse(StartClockInput, raw);
  const store = currentStoreId();
  const tech = await findActiveTechByNo(deps.sql, input.techNo);

  let resolvedTagCode: string;
  let byCardSwipe = false;
  if (input.cardUid) {
    const uid = normalizeCardUid(input.cardUid);
    if (!CARD_UID_PATTERN.test(uid)) {
      throw unprocessable('INVALID_CARD_UID', '没读清这张手牌：请贴近读卡器感应区再刷一次，或改为手动输入客人手牌号');
    }
    const [tag] = await deps.sql<{ code: string; active: boolean }[]>`
      SELECT code, active FROM hand_tags WHERE store_id = ${store} AND card_uid = ${uid} AND deleted_at IS NULL`;
    if (!tag || !tag.active) {
      throw unprocessable('SEAT_TAG_UNKNOWN', '没认出这张客人手牌：请贴近感应区再刷一次，或改为手动输入客人手牌号');
    }
    resolvedTagCode = tag.code;
    byCardSwipe = true;
  } else {
    resolvedTagCode = normalizeTagCode(input.tagCode!);
  }

  const res = await arriveCore(deps, sessionId, { tagCode: resolvedTagCode }, ctx, {
    spaceId: bound.spaceId,
    technicianId: tech.id,
    via: 'guest_massage',
    byCardSwipe,
    afterStartTx: async (tx, info) => {
      const [item] = await tx<{ name: string }[]>`SELECT i.name FROM technician_sessions s JOIN service_items i ON i.id = s.item_id WHERE s.id = ${info.sessionId}`;
      const itemName = item?.name ?? '';
      await tx`
        INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
        VALUES (${store}, ${tech.id}, 'dispatch', 'system', 'clockroom', ${info.sessionNo.slice(0, 40)},
                ${`${tech.techNo} 号 ${tech.name} 在对客终端核对手牌${byCardSwipe ? '（刷手牌）' : ''}起钟（${bound.label} · ${itemName}）`.slice(0, 300)}, ${ctx.actor.id})`;
      await auditOp(tx, ctx, {
        action: 'guest_massage_session_start',
        targetType: 'technician_session',
        targetId: info.sessionId,
        detail: {
          sessionNo: info.sessionNo,
          techNo: tech.techNo,
          techName: tech.name,
          spaceId: bound.spaceId,
          spaceLabel: bound.label,
          tagCode: info.tagCode,
          byCardSwipe,
        },
        businessDate: info.today,
      });
    },
  });

  wakeGuestMassageCatalogWatchers();

  return {
    sessionId: res.sessionId,
    sessionNo: res.sessionNo,
    status: 'serving',
    techNo: res.techNo,
    techName: res.techName,
    itemName: res.itemName,
    spaceLabel: res.spaceLabel ?? bound.label,
    tagHint: maskTag(res.tagCode),
    startedAt: res.startedAt,
    plannedEnd: res.plannedEnd,
    byCardSwipe,
  };
}

/** 双 APK 技师输入工号结束服务下钟（距结束 > 5 分钟须填备注、推送钟房提醒并记入日志） */
export async function finishGuestMassageSession(deps: Deps, bound: BoundSpaceInfo, sessionId: number, raw: unknown, ctx: OpContext): Promise<GuestMassageClockFinishResult> {
  const input = parse(FinishClockInput, raw);
  const store = currentStoreId();
  const tech = await findActiveTechByNo(deps.sql, input.techNo);
  const at = ctx.at ?? new Date();

  const out = await withTx(deps.sql, async (tx) => {
    await lockQueue(tx);
    const s = await lockSession(tx, sessionId);
    if (!s) throw notFound('钟单不存在');
    if (s.spaceId === null || Number(s.spaceId) !== bound.spaceId) {
      throw conflict('SESSION_NOT_IN_ROOM', `钟单 ${s.sessionNo} 不在当前房间/床位（可能刚换房），请刷新`);
    }
    if (Number(s.technicianId) !== tech.id) {
      throw conflict('TECHNICIAN_MISMATCH', `输入的工号与钟单 ${s.sessionNo} 的指派技师不一致，请核对工号后重试`);
    }

    const [meta] = await tx<
      {
        itemName: string;
        tagCode: string;
        pausedAt: Date | string | null;
        pausedSeconds: number;
        endedAt: Date | string | null;
        spaceCode: string | null;
        spaceDisplayName: string | null;
        spaceBusinessType: string | null;
      }[]
    >`
      SELECT i.name AS item_name, h.code AS tag_code, s.paused_at, s.paused_seconds::int AS paused_seconds, s.ended_at,
             coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_display_name, sp.business_type AS space_business_type
      FROM technician_sessions s
      JOIN service_items i ON i.id = s.item_id
      JOIN visits v ON v.id = s.visit_id
      JOIN hand_tags h ON h.id = v.tag_id
      LEFT JOIN spaces sp ON sp.id = s.space_id
      WHERE s.id = ${s.id}`;
    const spLabel = meta?.spaceCode ? (isLobbyBusinessType(meta.spaceBusinessType ?? '') ? meta.spaceCode : spaceLabel(meta.spaceCode, meta.spaceDisplayName ?? '')) : bound.label;
    const itemName = meta?.itemName ?? '';
    const tagCode = meta?.tagCode ?? '';
    const done = { sessionId: s.id, sessionNo: s.sessionNo, status: 'done' as const, techNo: tech.techNo, techName: tech.name, itemName, spaceLabel: spLabel };

    // 已下钟幂等返回（与 terminalFinish 保持一致）
    if (s.status === 'done') {
      const [ev] = await tx<{ detail: Record<string, unknown> }[]>`
        SELECT detail FROM technician_events WHERE session_id = ${s.id} AND kind = 'finish' ORDER BY id DESC LIMIT 1`;
      const d = ev?.detail ?? {};
      const earlyFinish = d.earlyFinish === true;
      return {
        transitioned: false,
        visitId: Number(s.visitId),
        result: {
          ...done,
          endedAt: meta?.endedAt ? new Date(meta.endedAt).toISOString() : at.toISOString(),
          earlyFinish,
          earlyRemainingMinutes: typeof d.earlyRemainingMinutes === 'number' ? d.earlyRemainingMinutes : 0,
          earlyReason: typeof d.earlyReason === 'string' && d.earlyReason ? d.earlyReason : null,
          notifiedClockroom: earlyFinish,
        },
      };
    }

    if (s.status !== 'serving') {
      throw conflict('SESSION_NOT_SERVING', `钟单 ${s.sessionNo} 不在上钟中（${s.status === 'waiting' ? '尚未上钟' : '已取消或退钟'}），请刷新`);
    }

    const check = earlyFinishCheckOf({ startedAt: s.startedAt, minutes: s.minutes, pausedSeconds: meta?.pausedSeconds ?? 0, pausedAt: meta?.pausedAt ?? null }, at.getTime());
    if (check.requiresReason && input.reason.length < EARLY_FINISH_REASON_MIN) {
      throw unprocessable(
        'EARLY_FINISH_REASON_REQUIRED',
        `距离项目结束还剩约 ${check.remainingMinutes} 分钟（超过 ${EARLY_FINISH_THRESHOLD_MINUTES} 分钟），请填写提前下钟备注（至少 ${EARLY_FINISH_REASON_MIN} 个字）`,
      );
    }

    const earlyFinish = check.requiresReason;
    const earlyReason = earlyFinish ? input.reason : null;
    await finishLocked(tx, deps, s, ctx.actor, at, undefined, true, {
      via: 'guest_massage',
      earlyFinish,
      ...(earlyFinish ? { earlyRemainingMinutes: check.remainingMinutes, earlyReason: input.reason } : {}),
    });

    let notifiedCount = 0;
    if (earlyFinish) {
      notifiedCount = await notifyEarlyFinishClockroomTx(tx, {
        storeId: store,
        sessionId: s.id,
        sessionNo: s.sessionNo,
        techNo: tech.techNo,
        techName: tech.name,
        roomLabel: spLabel,
        tagCode,
        itemName,
        remainingMinutes: check.remainingMinutes,
        reason: input.reason,
        via: 'guest_massage',
      });
    }

    const summary = earlyFinish
      ? `${tech.techNo} 号 ${tech.name} 在对客终端提前下钟（${spLabel} · ${itemName}，距结束剩约 ${check.remainingMinutes} 分钟，备注：${input.reason}）`
      : `${tech.techNo} 号 ${tech.name} 在对客终端结束服务下钟（${spLabel} · ${itemName}）`;
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${store}, ${tech.id}, 'dispatch', 'system', 'clockroom', ${s.sessionNo.slice(0, 40)}, ${summary.slice(0, 300)}, ${ctx.actor.id})`;

    const today = await businessDate(tx, deps, at);
    await auditOp(tx, ctx, {
      action: 'guest_massage_session_finish',
      targetType: 'technician_session',
      targetId: s.id,
      detail: {
        sessionNo: s.sessionNo,
        techNo: tech.techNo,
        techName: tech.name,
        spaceId: bound.spaceId,
        spaceLabel: spLabel,
        earlyFinish,
        earlyRemainingMinutes: earlyFinish ? check.remainingMinutes : 0,
        earlyReason,
        notifiedCount,
      },
      businessDate: today,
    });

    return {
      transitioned: true,
      visitId: Number(s.visitId),
      result: {
        ...done,
        endedAt: at.toISOString(),
        earlyFinish,
        earlyRemainingMinutes: earlyFinish ? check.remainingMinutes : 0,
        earlyReason,
        notifiedClockroom: earlyFinish,
      },
    };
  });

  if (out.transitioned) {
    await releaseQueued(deps, { visitId: out.visitId, actor: ctx.actor });
    await settleQuietly(deps);
    wakeGuestMassageCatalogWatchers();
  }

  return out.result;
}
