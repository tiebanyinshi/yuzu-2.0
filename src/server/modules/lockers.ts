// 柜况与智能柜锁（8.1.49，docs/LOCKERS_V8149.md）。柜况页的数据就是发卡台的手牌板（/api/frontdesk/board），这里只管柜锁控制器与泰格 V4.0 衣柜同步：
//   GET  /api/lockers/controller        接的是哪种控制器、能做哪几样（frontdesk.lockers 或 frontdesk.tags）
//   POST /api/lockers/doors             问控制器这几个柜门开着没有（frontdesk.lockers；不能查柜门时为空）
//   POST /api/lockers/:id/open          远程开柜（frontdesk.lockers：前厅部负责人与员工、总经办、技术支持部与总裁，写原因，记审计）
//   GET  /api/lockers/sync              衣柜泰格同步状态与对账总览（frontdesk.lockers）
//   POST /api/lockers/:id/sync          单柜手动同步解锁（进场）/ 关锁（空闲）（frontdesk.lockers，写原因，记审计）
//   POST /api/lockers/sync/retry        批量重试失败 / 待确认的衣柜同步（frontdesk.lockers）
//   POST /api/lockers/sync/reconcile    向泰格 V4.0 拉取衣柜实时状态与卡号对账（frontdesk.lockers）
//   POST /api/lockers/bridge/cabinet-status  柜锁桥转发泰格 sendCabinetStatus 回调（Bearer LOCKER_BRIDGE_TOKEN）
// 发卡器（第 6 节，店主 2026-11-27：泰格柜锁、M1 手牌）：
//   POST /api/lockers/card/read         读发卡器上的卡，再按芯片号找绑的手牌（frontdesk.lockers 或 frontdesk.tags；只读、不记审计）
//   POST /api/lockers/:id/card/write    把发卡器上的卡写成这张手牌的柜（维护手牌池、写原因、带先读卡看到的芯片号，记审计 locker_card_written）
//   POST /api/lockers/card/clear        清卡（维护手牌池、写原因、带先读卡看到的芯片号，记审计 locker_card_cleared）
//   没配发卡器回 503 LOCKER_CARD_NOT_CONFIGURED；读卡时桥没回应回 502 LOCKER_CONTROLLER_DOWN。
// 自选柜（第 7 节，店主 2026-11-27：手机柜是自选柜，一张手牌只能占一个）：
//   GET  /api/lockers/select               每个手机柜谁占着（芯片号 → 手牌 → 在店的来访单），标出一牌多柜、已退牌还占着、不认得的卡（查看在店手牌）
//   POST /api/lockers/select/:no/open      远程开一个手机柜（维护手牌池、写原因、记审计 locker_select_opened）
//   POST /api/lockers/select/:no/release   释放一个手机柜（维护手牌池、写原因、记审计 locker_select_released）
//   没配自选柜回 503 LOCKER_SELECT_NOT_CONFIGURED；列的时候桥没回应回 502 LOCKER_CONTROLLER_DOWN。
//   退牌后自动释放（第 7.4 节，GK3）：sweepReturnedPhoneLockers，每分钟的任务（jobs.ts）调。
// 开柜、写卡、清卡都在事务外调控制器（不拿着数据库连接等 5 秒），之后单独写审计；桥没回答、读回也没对上的记 uncertain（结果待确认），
// 页面让人读卡 / 到柜前确认，不当成没做（Codex 审查 f8b2853）。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import {
  analyzeSelectSlots,
  isOtherHolder,
  LOCKER_CARD_REASONS,
  LOCKER_CLOTHES_MODES,
  LOCKER_MANUAL_SYNC_REASONS,
  LOCKER_OPEN_REASONS,
  LOCKER_RELEASE_RESERVE_PREFIX,
  LOCKER_SELECT_REASONS,
  LOCKER_UID_UNREADABLE,
  type LockerCardReadView,
  type LockerControllerInfo,
  type LockerSelectHolder,
  type LockerSelectView,
} from '@shared/lockers';
import type { TagKind, TagZone } from '@shared/frontdesk';
import { guard, guardAny } from '../auth/guard';
import { checkLock, clearFailures, recordFailure } from '../auth/lockout';
import type { AppConfig } from '../config';
import type { Sql } from '../db';
import { lockerControllerFor, type LockerController } from '../devices/locker-controller';
import { writeAudit } from '../lib/audit';
import { lockCardBindings } from '../lib/card-bindings';
import { ctxOf, type Deps } from '../lib/context';
import { AppError, conflict, notFound } from '../lib/errors';
import { sharedKeyMatcher } from '../lib/http-kit';
import { auditOp } from '../lib/op-audit';
import { currentStoreId, runInStore } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { businessDate, wakeMasterTagLogWatchers, withMasterCardSyncLock } from './frontdesk/index';
import {
  getClothesSyncOverview,
  MANUAL_RETRY_BUDGET_MS,
  reconcileClothesLockers,
  recordBridgeCabinetStatus,
  retryFailedClothesSync,
  syncClothesManual,
  updateClothesCleaningState,
} from './locker-sync';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const CleanInput = z.object({ clientKey: z.uuid('缺少操作编号') });
const CleanBatchInput = z.object({
  clientKey: z.uuid('缺少操作编号'),
  tagIds: z.array(z.coerce.number().int().positive()).min(1, '请至少选择一个衣柜').max(1000, '一次最多刷新 1000 个衣柜'),
});
const DoorsInput = z.object({ codes: z.array(z.string().trim().min(1).max(16)).max(1000, '一次最多问 1000 个柜门') });
const OpenInput = z.object({ reason: z.string('请写开柜原因').trim().min(2, '请写开柜原因').max(100, '原因最多 100 个字') });
const SyncInput = z.object({
  mode: z.enum(LOCKER_CLOTHES_MODES, '请选同步目标（进场解锁、空闲关锁或消费禁开）'),
  reason: z.string('请写同步原因').trim().min(2, '请写同步原因').max(100, '原因最多 100 个字'),
});
const ReconcileInput = z.object({ pullCards: z.boolean().default(false) });
const CardInput = z.object({
  reason: z.string('请写原因').trim().min(2, '请写原因').max(100, '原因最多 100 个字'),
  /**
   * 只写、只清这一张卡（先读卡看到的芯片号）：发卡器上换成了别的卡就不动。必填：没收到回答时页面要按这张芯片号读卡核对，
   * 不认准是哪一张卡就核对不了（Codex 审查 307b2f4）
   */
  uid: z.string('请先读卡（要知道写、清的是哪一张卡）').transform(normalizeCardUid).pipe(z.string().regex(CARD_UID_PATTERN, '芯片号应为 4–32 位数字或字母')),
});

const noParam = z.object({ no: z.string().trim().min(1).max(16) });
const SelectOpenInput = z.object({ reason: z.string('请写原因').trim().min(2, '请写原因').max(100, '原因最多 100 个字') });
const SelectReleaseInput = SelectOpenInput.extend({
  /** 只放这张手牌占着的（点「释放」时页面看到的芯片号），换了人占着就不动；必填：认不出芯片号的不远程放（Codex 审查 38bdb98） */
  uid: z.string('请带上占着它的手牌的芯片号').transform(normalizeCardUid).pipe(z.string().regex(CARD_UID_PATTERN, '芯片号应为 4–32 位数字或字母')),
});

const LOCKER_BRIDGE_PREFIX = '/api/lockers/bridge';

export { lockerControllerFor };

/** 地址是不是柜锁桥服务端回调接口（按解码后的路径认，与采购商城 isMallPath 同写法） */
export const isLockerBridgePath = (path: string) => path === LOCKER_BRIDGE_PREFIX || path.startsWith(`${LOCKER_BRIDGE_PREFIX}/`);

/** 柜锁桥回调鉴权（在 app.ts 的 onRequest 里、来源检查与读会话之前调，并带失败次数限流保护） */
export function authenticateLockerBridge(req: FastifyRequest, config: AppConfig): void {
  const token = config.lockers.bridgeToken;
  if (!token) throw new AppError(503, 'LOCKER_BRIDGE_NOT_CONFIGURED', '未配置柜锁桥密钥（LOCKER_BRIDGE_TOKEN），拒绝回调');
  checkLock('locker-bridge', req.ip);
  const auth = req.headers.authorization;
  const presented = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!sharedKeyMatcher(token)(presented)) {
    recordFailure('locker-bridge', req.ip);
    throw new AppError(401, 'UNAUTHORIZED', '柜锁桥密钥不对');
  }
  clearFailures('locker-bridge', req.ip);
}

export function registerLockerRoutes(app: FastifyInstance, deps: Deps, controller: LockerController = lockerControllerFor(deps.config.lockers)): void {
  const { sql } = deps;
  /**
   * 柜锁桥接的是哪家店的柜子（LOCKER_STORE_ID）：别的店登录当成没接——看不到、开不了、发卡器与手机柜都用不了
   * （多门店时一个进程只有一套柜锁桥，Codex 审查 d0ecdcb）
   */
  const info = (): LockerControllerInfo =>
    currentStoreId() === deps.config.lockers.storeId ? controller.info : { driver: 'none', canOpen: false, canDoors: false, canCard: false, canSelect: false, canSync: false };

  const tagByUid = async (uid: string | null) => {
    if (!uid) return null;
    const [t] = await sql<{ id: number; code: string }[]>`
      SELECT id, code FROM hand_tags WHERE store_id = ${currentStoreId()} AND card_uid = ${uid} AND deleted_at IS NULL`;
    return t ? { id: Number(t.id), code: t.code } : null;
  };
  const masterByUid = async (uid: string | null) => {
    if (!uid) return null;
    const [m] = await sql<{ id: number; code: string; name: string; active: boolean }[]>`
      SELECT id, code, name, active FROM master_hand_tags WHERE store_id = ${currentStoreId()} AND card_uid = ${uid} AND deleted_at IS NULL`;
    return m ? { id: Number(m.id), code: m.code, name: m.name, active: m.active } : null;
  };
  /** 这几个芯片号绑的是本店哪张手牌、手牌此刻在不在店（有没有没结的来访单） */
  const holdersOf = async (uids: string[]): Promise<Map<string, LockerSelectHolder>> => {
    const list = uids.filter((u) => u !== LOCKER_UID_UNREADABLE);
    if (!list.length) return new Map();
    const rows = await sql<{ id: number; code: string; cardUid: string; visitNo: string | null }[]>`
      SELECT t.id, t.code, t.card_uid, v.visit_no
      FROM hand_tags t LEFT JOIN visits v ON v.tag_id = t.id AND v.status = 'open'
      WHERE t.store_id = ${currentStoreId()} AND t.deleted_at IS NULL AND t.card_uid = ANY(${list}::text[])`;
    return new Map(rows.map((r) => [r.cardUid, { tagId: Number(r.id), code: r.code, visitNo: r.visitNo }]));
  };
  const requireSelect = () => {
    if (!info().canSelect) throw new AppError(503, 'LOCKER_SELECT_NOT_CONFIGURED', '还没有接自选柜（柜锁桥的 select 能力），看不了手机柜（见 docs/LOCKERS_V8149.md 第 7 节）');
  };
  const requireCard = () => {
    if (!info().canCard) throw new AppError(503, 'LOCKER_CARD_NOT_CONFIGURED', '还没有接发卡器（柜锁桥的 card 能力），不能读写手牌（见 docs/LOCKERS_V8149.md 第 6 节）');
  };

  app.get('/api/lockers/controller', { preHandler: guardAny('frontdesk.lockers', 'frontdesk.tags') }, async () => ({
    ...info(),
    reasons: LOCKER_OPEN_REASONS,
    cardReasons: LOCKER_CARD_REASONS,
    selectReasons: LOCKER_SELECT_REASONS,
    syncReasons: LOCKER_MANUAL_SYNC_REASONS,
  }));

  app.post('/api/lockers/doors', { preHandler: guard('frontdesk.lockers') }, async (req) => {
    const { codes } = parse(DoorsInput, req.body);
    if (!info().canDoors || !codes.length) return [];
    try {
      return await controller.doors(codes);
    } catch (error) {
      req.log.warn({ err: error }, '柜锁控制器查柜门失败');
      throw new AppError(502, 'LOCKER_CONTROLLER_DOWN', '柜锁控制器没有回应，柜门状态暂时看不到');
    }
  });

  app.post('/api/lockers/:id/open', { preHandler: guard('frontdesk.lockers') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { reason } = parse(OpenInput, req.body);
    if (!info().canOpen)
      throw new AppError(
        503,
        'LOCKER_NOT_CONFIGURED',
        info().driver === 'none' ? '这家店还没有接柜锁控制器，不能远程开柜（见 docs/LOCKERS_V8149.md）' : '接的柜锁不能远程开柜（单机锁只有发卡器），请用手牌或管理卡开',
      );
    const [tag] = await sql<{ code: string; zone: TagZone; kind: TagKind; vipLevel: number | null; cardUid: string | null }[]>`
      SELECT code, zone, kind, vip_level, card_uid FROM hand_tags WHERE id = ${id} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
    if (!tag) throw notFound('没有这个柜子');
    const result = await controller.open(tag.code, { zone: tag.zone, kind: tag.kind, vipLevel: tag.vipLevel, cardUid: tag.cardUid });
    const ctx = ctxOf(req);
    await auditOp(sql, ctx, {
      action: 'locker_opened',
      targetType: 'hand_tag',
      targetId: id,
      detail: { code: tag.code, reason, driver: controller.info.driver, opened: result.opened, uncertain: result.uncertain, message: result.message },
    });
    return result;
  });

  // 泰格 V4.0 衣柜同步状态总览、单柜手动同步、批量重试、双向对账与柜锁桥状态推送回调（店主 2026-12-27）
  app.get('/api/lockers/sync', { preHandler: guard('frontdesk.lockers') }, async () => getClothesSyncOverview(deps, controller));

  app.post('/api/lockers/:id/sync', { preHandler: guard('frontdesk.lockers') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { mode, reason } = parse(SyncInput, req.body);
    return syncClothesManual(deps, id, mode, reason, ctxOf(req), controller);
  });

  app.post('/api/lockers/sync/retry', { preHandler: guard('frontdesk.lockers') }, async (req) =>
    retryFailedClothesSync(deps, ctxOf(req), controller, { maxDurationMs: MANUAL_RETRY_BUDGET_MS, stopOnUncertain: true }),
  );

  app.post('/api/lockers/sync/reconcile', { preHandler: guard('frontdesk.lockers') }, async (req) => {
    const { pullCards } = parse(ReconcileInput, req.body ?? {});
    return reconcileClothesLockers(deps, { pullCards, ctx: ctxOf(req) }, controller);
  });

  // 前台自主刷新清洁状态（无需泰格实体清洁卡，带操作编号幂等与确认作废）：单柜标已打扫、单柜标待打扫、本区一键已打扫（F7）
  app.post('/api/lockers/:id/clean', { preHandler: guard('frontdesk.lockers') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { clientKey } = parse(CleanInput, req.body ?? {});
    return updateClothesCleaningState(deps, [id], ctxOf(req), { clientKey, dirty: false, batch: false }, controller);
  });

  app.post('/api/lockers/:id/dirty', { preHandler: guard('frontdesk.lockers') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { clientKey } = parse(CleanInput, req.body ?? {});
    return updateClothesCleaningState(deps, [id], ctxOf(req), { clientKey, dirty: true, batch: false }, controller);
  });

  app.post('/api/lockers/clean-batch', { preHandler: guard('frontdesk.lockers') }, async (req) => {
    const { clientKey, tagIds } = parse(CleanBatchInput, req.body ?? {});
    return updateClothesCleaningState(deps, tagIds, ctxOf(req), { clientKey, dirty: false, batch: true }, controller);
  });

  app.post('/api/lockers/bridge/cabinet-status', async (req) => recordBridgeCabinetStatus(deps, req.body));

  app.post('/api/lockers/card/read', { preHandler: guardAny('frontdesk.lockers', 'frontdesk.tags') }, async (req): Promise<LockerCardReadView> => {
    requireCard();
    let card;
    try {
      card = await controller.readCard();
    } catch (error) {
      req.log.warn({ err: error }, '柜锁桥读卡失败');
      throw new AppError(502, 'LOCKER_CONTROLLER_DOWN', '柜锁桥没有回应，读不了卡');
    }
    const tag = await tagByUid(card.uid);
    const masterTag = tag ? null : await masterByUid(card.uid);
    return { ...card, tag, ...(masterTag ? { masterTag } : {}), mismatch: !!(card.code && tag && card.code !== tag.code) };
  });

  app.post('/api/lockers/master-tags/:id/card/write', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { reason, uid } = parse(CardInput, req.body);
    requireCard();
    const store = currentStoreId();
    const ctx = ctxOf(req);
    const out = await withMasterCardSyncLock(sql, store, id, async (conn) => {
      // ① 写卡前短事务锁住芯片号绑定与该万能卡行，核对仍为在用且当前绑定芯片号就是 uid；
      // 提交后会话级咨询锁仍保持，阻止写卡期间换绑/解绑/停用/删除把旧芯片号释放给客人手牌（PR #938 审查 P1）
      const master = await withTx(conn, async (tx) => {
        await lockCardBindings(tx);
        const [row] = await tx<{ id: number; code: string; name: string; cardUid: string | null; active: boolean; holderName: string | null }[]>`
          SELECT m.id, m.code, m.name, m.card_uid, m.active, s.display_name AS holder_name
          FROM master_hand_tags m LEFT JOIN staff s ON s.id = m.holder_staff_id
          WHERE m.id = ${id} AND m.store_id = ${store} AND m.deleted_at IS NULL FOR UPDATE OF m`;
        if (!row) throw notFound('没有这张万能卡');
        if (!row.active) throw conflict('MASTER_TAG_INACTIVE', `万能卡 ${row.code} 已停用，不能写入发卡器`);
        if (!row.cardUid) throw conflict('MASTER_TAG_UID_CHANGED', `万能卡 ${row.code} 尚未录入芯片号，请刷新后先录入芯片号`);
        if (row.cardUid !== uid) {
          throw conflict('MASTER_TAG_UID_CHANGED', `万能卡 ${row.code} 当前绑定的芯片号已变更为 ${row.cardUid}，拒绝向旧芯片号 ${uid} 写入全锁柜权限，请刷新页面核对`);
        }
        return row;
      });
      // ② 事务外调用发卡器写卡（绝不拿着数据库连接等硬件 5 秒）
      const result = await controller.writeMasterCard(master.code, uid);
      const logResult = result.ok ? 'ok' : result.uncertain ? 'uncertain' : 'failed';
      const logSource = controller.info.driver === 'mock' ? 'mock' : 'web';
      // ③ 写卡结束后短事务追加独立日志与审计
      await withTx(conn, async (tx) => {
        const bDate = await businessDate(tx, deps, new Date());
        await tx`
          INSERT INTO master_tag_logs (
            store_id, master_tag_id, master_code, master_name, card_uid, event_type,
            source, result, reason, operator_id, holder_name, business_date, detail
          ) VALUES (
            ${store}, ${id}, ${master.code}, ${master.name}, ${uid}, 'card_sync',
            ${logSource}, ${logResult}, ${reason}, ${ctx.actor.id}, ${master.holderName ?? ''}, ${bDate},
            ${tx.json({ driver: controller.info.driver, bridgeUid: result.uid !== uid ? result.uid : null, message: result.message } as never)}
          )`;
        await auditOp(tx, ctx, {
          action: 'master_tag_card_synced',
          targetType: 'master_hand_tag',
          targetId: id,
          detail: {
            code: master.code,
            uid,
            bridgeUid: result.uid !== uid ? result.uid : undefined,
            reason,
            driver: controller.info.driver,
            ok: result.ok,
            uncertain: result.uncertain,
            message: result.message,
          },
        });
      });
      return { ...result, code: master.code };
    });
    wakeMasterTagLogWatchers(store);
    return out;
  });

  app.post('/api/lockers/:id/card/write', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { reason, uid } = parse(CardInput, req.body);
    requireCard();
    const [tag] = await sql<{ code: string }[]>`
      SELECT code FROM hand_tags WHERE id = ${id} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
    if (!tag) throw notFound('没有这个柜子');
    const result = await controller.writeCard(tag.code, uid);
    const ctx = ctxOf(req);
    await auditOp(sql, ctx, {
      action: 'locker_card_written',
      targetType: 'hand_tag',
      targetId: id,
      // uid 记要写的那张卡；桥报上来的是另一张（发卡器上换了卡，没写）另记 bridgeUid
      detail: {
        code: tag.code,
        uid,
        bridgeUid: result.uid !== uid ? result.uid : undefined,
        reason,
        driver: controller.info.driver,
        ok: result.ok,
        uncertain: result.uncertain,
        message: result.message,
      },
    });
    // 这张卡的芯片号绑的是哪张手牌：没绑、绑在别的牌上的，页面提示去后台「手牌」绑（不自动改绑，GK6）
    return { ...result, code: tag.code, boundTag: await tagByUid(uid) };
  });

  app.post('/api/lockers/card/clear', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { reason, uid } = parse(CardInput, req.body);
    requireCard();
    const result = await controller.clearCard(uid);
    const tag = await tagByUid(uid);
    const ctx = ctxOf(req);
    await auditOp(sql, ctx, {
      action: 'locker_card_cleared',
      targetType: 'hand_tag',
      targetId: tag?.id,
      detail: {
        uid,
        bridgeUid: result.uid !== uid ? result.uid : undefined,
        code: tag?.code ?? null,
        reason,
        driver: controller.info.driver,
        ok: result.ok,
        uncertain: result.uncertain,
        message: result.message,
      },
    });
    return result;
  });

  app.get('/api/lockers/select', { preHandler: guard('frontdesk.lockers') }, async (req): Promise<{ slots: LockerSelectView[] }> => {
    requireSelect();
    let slots;
    try {
      slots = await controller.selectList();
    } catch (error) {
      req.log.warn({ err: error }, '柜锁桥列手机柜失败');
      throw new AppError(502, 'LOCKER_CONTROLLER_DOWN', '柜锁桥没有回应，手机柜暂时看不到');
    }
    const holders = await holdersOf([...new Set(slots.flatMap((x) => (x.uid ? [x.uid] : [])))]);
    return { slots: analyzeSelectSlots(slots, holders) };
  });

  app.post('/api/lockers/select/:no/open', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { no } = parse(noParam, req.params);
    const { reason } = parse(SelectOpenInput, req.body);
    requireSelect();
    const result = await controller.selectOpen(no);
    const ctx = ctxOf(req);
    await auditOp(sql, ctx, {
      action: 'locker_select_opened',
      targetType: 'locker_select',
      detail: { no, reason, driver: controller.info.driver, ok: result.ok, uncertain: result.uncertain, message: result.message },
    });
    return result;
  });

  app.post('/api/lockers/select/:no/release', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { no } = parse(noParam, req.params);
    const { reason, uid } = parse(SelectReleaseInput, req.body);
    requireSelect();
    const holder = (await holdersOf([uid])).get(uid) ?? null;
    // 放之前先预留占着它的那张手牌（不论客人在不在店，Codex 审查 6056e39）：结果待确认的预留留着、每分钟的任务核对清楚才恢复——
    // 不然放的结果还没定，客人退了牌，这张牌就可能发给新客人（第 7.4 节）。在店的客人照常用，只是退牌以后先发不出去。
    // 已经在预留着的（自动释放还没核对完）不另标
    const note = reserveNote(no);
    const reserve = holder ? await reserveTag(sql, holder.tagId, uid, note, { allowInStore: true }) : 'skip';
    const result = await controller.selectRelease(no, uid);
    if (reserve === 'reserved' && !result.uncertain) await restoreTag(sql, holder!.tagId, note);
    const ctx = ctxOf(req);
    await auditOp(sql, ctx, {
      action: 'locker_select_released',
      targetType: holder ? 'hand_tag' : 'locker_select',
      targetId: holder?.tagId,
      detail: { no, uid, code: holder?.code ?? null, reason, driver: controller.info.driver, ok: result.ok, uncertain: result.uncertain, message: result.message },
    });
    return result;
  });
}

/** 自动释放期间给手牌标的「暂停使用」说明（预留）：发牌碰到暂停的手牌会拒绝；说明里带柜号，下一轮按它认出来接着核对 */
const RESERVE_NOTE_PREFIX = LOCKER_RELEASE_RESERVE_PREFIX;
const reserveNote = (no: string) => `${RESERVE_NOTE_PREFIX} ${no}（系统：放成了或确定没放成就恢复）`;
const reservedNo = (note: string | null) => note?.match(/^正在自动释放手机柜 (\S+?)（/)?.[1] ?? null;

/**
 * 预留（docs/LOCKERS_V8149.md 第 7.4 节）：短事务锁住这张手牌（发牌也先锁手牌），核对芯片号还绑在它上面、它现在不在店、是正常（能发）的，
 * 标「暂停使用」+ 说明；发牌碰到暂停的手牌会拒绝，改芯片号、删除也会拒绝（frontdesk/tags.ts）。
 * 返回 reserved 标上了；in_store 在店；skip 芯片号换了、删了、发不出去（停用、锁定、暂停、维修）
 */
async function reserveTag(sql: Sql, tagId: number, uid: string, note: string, opts: { allowInStore?: boolean } = {}): Promise<'reserved' | 'in_store' | 'skip'> {
  return withTx(sql, async (tx) => {
    const [t] = await tx<{ active: boolean; locked: boolean; serviceStatus: string; deletedAt: Date | null; cardUid: string | null }[]>`
      SELECT active, locked, service_status, deleted_at, card_uid FROM hand_tags WHERE id = ${tagId} FOR UPDATE`;
    // 锁住以后再核对芯片号还绑在这张牌上（期间改绑过的不动，Codex 审查 a116c5f）
    if (!t || t.deletedAt || t.cardUid !== uid) return 'skip';
    const [open] = await tx`SELECT 1 FROM visits WHERE tag_id = ${tagId} AND status = 'open' LIMIT 1`;
    // 自动释放不动在店客人的；手动释放（店长决定的）在店的也预留：退牌以后先发不出去，等这次释放核对清楚
    if (open && !opts.allowInStore) return 'in_store';
    if (!t.active || t.locked || t.serviceStatus !== 'normal') return 'skip';
    await tx`
      UPDATE hand_tags SET service_status = 'paused', service_note = ${note}, service_by = NULL, service_at = now(), updated_at = now()
      WHERE id = ${tagId}`;
    return 'reserved';
  });
}

/** 恢复自己标的那一条预留（期间有人改过就不动） */
async function restoreTag(sql: Sql, tagId: number, note: string): Promise<void> {
  await withTx(sql, async (tx) => {
    await tx`SELECT id FROM hand_tags WHERE id = ${tagId} FOR UPDATE`;
    await tx`
      UPDATE hand_tags SET service_status = 'normal', service_note = NULL, service_by = NULL, service_at = now(), updated_at = now()
      WHERE id = ${tagId} AND service_status = 'paused' AND service_note = ${note}`;
  });
}

/**
 * 手机柜驱动拿掉以后（LOCKER_DRIVER 改回 none，或桥不再带 select）还预留着的手牌：没有谁再来核对，会一直停在「正在自动释放手机柜」
 * 发不出去（试营业前排查，2026-12-31）。放回「正常」，审计里写明手机柜要到柜前看。
 * 桥还配着、只是连不上的不算拿掉：预留照旧留着等核对
 */
async function dropOrphanReserves(deps: { sql: Sql; config: AppConfig }, driver: string): Promise<void> {
  const reserved = await deps.sql<{ id: number; code: string; cardUid: string | null; serviceNote: string }[]>`
    SELECT id, code, card_uid, service_note FROM hand_tags
    WHERE store_id = ${deps.config.lockers.storeId} AND deleted_at IS NULL AND service_status = 'paused' AND service_note LIKE ${`${RESERVE_NOTE_PREFIX} %`}
    ORDER BY id`;
  for (const t of reserved) {
    const tagId = Number(t.id);
    await restoreTag(deps.sql, tagId, t.serviceNote);
    await writeAudit(deps.sql, {
      staffId: null,
      action: 'locker_select_released',
      targetType: 'hand_tag',
      targetId: tagId,
      detail: {
        auto: true,
        driver,
        no: reservedNo(t.serviceNote),
        uid: t.cardUid,
        code: t.code,
        reason: '手机柜的锁不再接着门店系统，手牌放回可用；手机柜放没放开请到柜前看',
        ok: false,
        uncertain: true,
      },
    });
  }
}

/**
 * 退牌后自动释放手机柜（docs/LOCKERS_V8149.md 第 7.4 节，GK3；店主 2026-11-28「把开发全部做完」）：不释放的话，
 * 下一位拿到这张手牌的客人能开上一位的手机柜。每分钟列一次手机柜（jobs.ts 调），只看柜锁桥所在那家店（LOCKER_STORE_ID）的手牌：
 *   · 芯片号认得出、只绑了一张没删的手牌；
 *   · 这张手牌现在没有在店的来访单，而且来过（有结束了的来访单，或团队成员离场时收回了这张牌，1205-11）——就是退了牌；
 *   · 锁报柜门还关着的不放（柜里可能还有东西：柜况页标「已退牌还占着」，请人看过再放）；报不了柜门的照放；
 *   · 每次退牌、每个柜只发起一次（审计里记着「柜 + 芯片号 + 那次退牌的时刻」）：确定没放成的留给柜况页的人。
 * 和发牌错开（Codex 审查 a92ac3e / d0ecdcb）：放之前开一个短事务锁住这张手牌（发牌也先锁手牌），核对确实不在店，标「暂停使用」
 * 当预留（发牌会拒绝暂停的手牌），提交以后才在事务外调柜锁桥。放成了、确定没放成（桥明确拒绝）才恢复；结果待确认、进程中途退出的
 * 预留**一直留着**，不按时间清：之后每一轮先按柜子现在的样子核对——空了或换成认得出的别的手牌就是放成了，恢复；还是这张手牌占着就再放一次。
 * 有人在后台把这张牌改回正常，就不再管它。不拿锁的钟和数据库的钟比先后。LOCKER_AUTO_RELEASE=off 只关掉发起新的自动释放，
 * 已有的预留（包括店长手动释放留下的）照常核对；没接自选柜（select）只把还预留着的手牌放回来（dropOrphanReserves）。
 * 桥连不上照常抛出（每分钟任务记成出错，下一分钟再试）。返回这一轮确定放成了几个。
 */
export async function sweepReturnedPhoneLockers(deps: { sql: Sql; config: AppConfig }): Promise<number> {
  const cfg = deps.config.lockers;
  const controller = lockerControllerFor(cfg);
  if (!controller.info.canSelect) {
    await runInStore(cfg.storeId, () => dropOrphanReserves(deps, controller.info.driver));
    return 0;
  }
  return runInStore(cfg.storeId, async () => {
    const all = await controller.selectList();
    const audit = (tagId: number, detail: Record<string, unknown>) =>
      writeAudit(deps.sql, {
        staffId: null,
        action: 'locker_select_released',
        targetType: 'hand_tag',
        targetId: tagId,
        detail: { auto: true, driver: controller.info.driver, ...detail },
      });
    const restore = (tagId: number, note: string) => restoreTag(deps.sql, tagId, note);
    let released = 0;

    // ① 还留着的预留（上一次结果待确认，或进程中途退出）：先核对，还是这张手牌占着就再放一次
    const reserved = await deps.sql<{ id: number; code: string; cardUid: string | null; serviceNote: string }[]>`
      SELECT id, code, card_uid, service_note FROM hand_tags
      WHERE store_id = ${cfg.storeId} AND deleted_at IS NULL AND service_status = 'paused' AND service_note LIKE ${`${RESERVE_NOTE_PREFIX} %`}`;
    const reservedIds = new Set(reserved.map((t) => Number(t.id)));
    for (const t of reserved) {
      const no = reservedNo(t.serviceNote);
      const slot = no ? all.find((x) => x.no === no) : undefined;
      if (!no || !t.cardUid || !slot) continue; // 看不出来：留着（人可以在后台把手牌改回正常）
      const tagId = Number(t.id);
      if (slot.uid === null || isOtherHolder(slot.uid, t.cardUid)) {
        await restore(tagId, t.serviceNote);
        await audit(tagId, { no, uid: t.cardUid, code: t.code, reason: '退牌后自动释放（核对：柜子已经空出来了）', ok: true, uncertain: false, settled: true });
        released += 1;
        continue;
      }
      if (slot.uid !== t.cardUid) continue; // 芯片号认不出：留着
      const result = await controller.selectRelease(no, t.cardUid);
      await audit(tagId, { no, uid: t.cardUid, code: t.code, reason: '退牌后自动释放（再放一次）', ok: result.ok, uncertain: result.uncertain, message: result.message });
      if (!result.uncertain) await restore(tagId, t.serviceNote);
      if (result.ok) released += 1;
    }

    // ② 新退了牌、还占着手机柜的（LOCKER_AUTO_RELEASE=off 只关这一步：①的预留——包括手动释放留下的——照常核对，Codex 审查 6056e39）
    if (!cfg.autoRelease) return released;
    const slots = all.filter((x) => x.uid && x.uid !== LOCKER_UID_UNREADABLE && x.doorOpen !== false);
    if (!slots.length) return released;
    const uids = [...new Set(slots.map((x) => x.uid!))];
    const tags = await deps.sql<{ id: number; code: string; cardUid: string; inStore: boolean; returnedAt: Date | null }[]>`
      SELECT t.id, t.code, t.card_uid,
             EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open') AS in_store,
             -- 团队成员离场收回手牌（1205-11）也算退了牌：来访换到占位牌上的那一刻
             greatest((SELECT max(v.closed_at) FROM visits v WHERE v.tag_id = t.id AND v.status <> 'open'),
                      (SELECT max(c.created_at) FROM visit_tag_changes c JOIN hand_tags p ON p.id = c.to_tag_id
                       WHERE c.from_tag_id = t.id AND p.placeholder_of = t.id)) AS returned_at
      FROM hand_tags t
      WHERE t.store_id = ${cfg.storeId} AND t.deleted_at IS NULL AND t.card_uid = ANY(${uids}::text[])`;
    const byUid = new Map<string, (typeof tags)[number] | null>();
    for (const t of tags) byUid.set(t.cardUid, byUid.has(t.cardUid) ? null : t);
    for (const slot of slots) {
      const tag = byUid.get(slot.uid!);
      if (!tag || tag.inStore || !tag.returnedAt || reservedIds.has(Number(tag.id))) continue;
      const tagId = Number(tag.id);
      const returnedAt = new Date(tag.returnedAt).toISOString();
      const [tried] = await deps.sql`
        SELECT 1 FROM audit_logs
        WHERE action = 'locker_select_released' AND detail->>'auto' = 'true'
          AND detail->>'no' = ${slot.no} AND detail->>'uid' = ${slot.uid} AND detail->>'returnedAt' = ${returnedAt}
        LIMIT 1`;
      if (tried) continue;
      // 预留：锁住这张手牌，核对芯片号、确实不在店、现在能发（正常）的才标「暂停使用」。停用、锁定、被人暂停、维修中的不自动放：
      // 放的时候有人把它改回正常就又能发了，没有预留挡着——留给柜况页的人（「已退牌还占着」）
      const note = reserveNote(slot.no);
      const reserve = await reserveTag(deps.sql, tagId, slot.uid!, note);
      if (reserve !== 'reserved') continue;
      const result = await controller.selectRelease(slot.no, slot.uid);
      await audit(tagId, { no: slot.no, uid: slot.uid, code: tag.code, reason: '退牌后自动释放', returnedAt, ok: result.ok, uncertain: result.uncertain, message: result.message });
      // 放成了、确定没放成才恢复；结果待确认的预留留着，下一轮核对
      if (!result.uncertain) await restore(tagId, note);
      if (result.ok) released += 1;
    }
    return released;
  });
}
