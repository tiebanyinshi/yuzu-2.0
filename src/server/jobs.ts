// 每分钟的自动任务（应用每分钟调一次；demo-prepare 最后也调一次，准备完以后第一次启动应用不再改数据）。
// 各项互不影响：一项出错写日志、记下状态、接着跑下一项，下一分钟再试。顺序有讲究：到期处理在权益发放、生日礼之前
// （按新的档阶发，不按过期的档阶发，Codex 自动审查 43d53e9）。

import { purgeExpiredSessions } from './auth/session';
import { forEachStore } from './lib/store-context';
import { every } from './lib/throttle';
import { runHotTableArchive } from './modules/archive';
import { runContractReminders, remindPayouts, sendPettyWeekly } from './modules/govflow/index';
import { sendCcDigest } from './modules/govflow/engine';
import type { AppConfig } from './config';
import type { Sql } from './db';
import { runBenefitsDaily, runVisitChallenges } from './modules/benefits';
import { sweepExpiredBonus } from './modules/bonus';
import { sweepWalletLots } from './modules/wallet-lots';
import { sweepBookings } from './modules/bookings';
import { expireCountCards } from './modules/count-cards';
import { sweepCatalogStops } from './modules/price-catalog';
import { resumeCampaigns } from './modules/coupon-campaigns';
import { processGiftOuts } from './modules/gift-outs';
import { processStockUsage } from './modules/stock-usage';
import { runAutoReplenish } from './modules/inventory/auto-replenish';
import { sweepCountReminders, sweepStockAlerts } from './modules/inventory';
import { sweepDrafts } from './modules/request-drafts';
import { sweepStockChecks } from './modules/request-stock';
import { sweepHolds } from './modules/request-holds';
import { runDeptMinimums } from './modules/dept-request';
import { sendPendingSms } from './modules/sms';
import { issueBirthdayCoupons } from './modules/coupons';
import { runMembershipDaily } from './modules/membership';
import { runWecomDailySensitive, runWecomWeekly } from './modules/wecom';
import { runDailySensitiveNotice } from './modules/daily-sensitive-notice';
import { WECOM_MAX_ATTEMPTS } from '@shared/wecom';
import { sweepPaying, sweepRefunds } from './modules/pay-terminal';
import { sweepPos } from './modules/pay-pos';
import { sweepEinvoice } from './modules/einvoice-allinpay';
import { runPayReconcile } from './modules/pay-reconcile';
import { runVoucherReconcile, sweepVerifying } from './modules/platform-verify';
import { runAiSummaries } from './modules/ai';
import { sweepOvertimeReminders } from './modules/frontdesk/overtime';
import { flushConflicts, loadTeamLeave, sweepAwayLocks, sweepCashierRequests, sweepRiskAlerts } from './modules/frontdesk/index';
import { sweepTableRestores } from './modules/tables-v8117';
import { runAttendanceSettlement } from './modules/oa/attendance-daily';
import { runAnnualLeaveGrant } from './modules/oa/leave';
import { runApprovalTimeoutReminders, runFaceRetention } from './modules/oa';
import { purgeStaleAttachments } from './modules/oa/attachments';

import { sweepTrainingUploads } from './modules/training';
import { runBlobVerify } from './modules/blobs';
import { runBlobGcScheduled } from './modules/blob-gc';
import { sweepReturnedPhoneLockers } from './modules/lockers';
import { sweepClothesLockerSync } from './modules/locker-sync';
import { sweepLeaveReturns } from './modules/technician-leave-return';
import { sweepShiftEnds } from './modules/technician-shift-end';
import { sweepQueuedClocks } from './modules/room-center-queue';
import { sweepPrepOverdue } from './modules/clockroom-prep';
import { sweepMobileDispatchTimeouts } from './modules/clockroom-mobile-timeout';
import { remindHeldWaits, sweepRoomWaits } from './modules/room-waits';
import { sweepAutoDirty } from './modules/room-center-auto';
import { syncProductLibrary } from './modules/product-library';
import { sweepVirtualAssetExpiry } from './modules/virtual-assets';
import { todayIn } from './lib/dates';
import { sweepCleanTasks } from './modules/room-clean';
import { sweepRoomReminders } from './modules/room-reminders';

export interface JobLog {
  info: (msg: string) => void;
  error: (msg: string, err?: unknown) => void;
}

const sessionPurgeDue = every(60 * 60 * 1000);
/** 库外对象的后台核对（QM14 S1）：开关 read / write 时每 6 小时一轮 */
const blobVerifyDue = every(6 * 60 * 60 * 1000);
/** 库外对象 GC（QM14 S4）：开关 blob_gc 开启时每 6 小时一轮（默认关，不删也不挪） */
const blobGcDue = every(6 * 60 * 60 * 1000);
/** 人脸 2.0 的保留与删除（FV4、FV5）：每小时一轮 */
const faceRetentionDue = every(60 * 60 * 1000);
/** 收银台改版 CX24：负责人先离场的团挂主超过定金 + 预授权，每 5 分钟扫一遍（每个团只通知一次） */
const teamOverageDue = every(5 * 60 * 1000);

/** 每项任务最近一次的情况（8.1.53 后端评估：运行状态接口 /api/admin/runtime 给店主看哪项在出错；按进程记，重启清零） */
export interface JobStatus {
  name: string;
  lastStartedAt: string;
  lastMs: number;
  ok: boolean;
  lastError: string | null;
  /** 连着失败几次（成功一次清零） */
  failures: number;
  runs: number;
}
const statuses = new Map<string, JobStatus>();
export const jobStatuses = (): JobStatus[] => [...statuses.values()];

export async function runMinuteJobs(deps: { sql: Sql; config: AppConfig }, log: JobLog, opts: { now?: Date; birthday?: boolean } = {}): Promise<void> {
  const { sql, config } = deps;
  const now = opts.now ?? new Date();
  // 各项互不影响：一项出错写日志、记下状态，接着跑下一项（原来每项各写一段 try / catch，8.1.53 收成这一个）
  const step = async (name: string, failMessage: string, fn: () => Promise<void>) => {
    const started = Date.now();
    const prev = statuses.get(name);
    try {
      await fn();
      statuses.set(name, { name, lastStartedAt: new Date(started).toISOString(), lastMs: Date.now() - started, ok: true, lastError: null, failures: 0, runs: (prev?.runs ?? 0) + 1 });
    } catch (error) {
      log.error(failMessage, error);
      statuses.set(name, {
        name,
        lastStartedAt: new Date(started).toISOString(),
        lastMs: Date.now() - started,
        ok: false,
        lastError: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        failures: (prev?.failures ?? 0) + 1,
        runs: (prev?.runs ?? 0) + 1,
      });
    }
  };
  // 赠金到期作废（会员记账、打开会员详情时也会先处理这位会员）
  await step('赠金到期作废扫描', '赠金到期作废扫描失败，下一分钟重试', async () => {
    const n = await sweepExpiredBonus({ sql, config }, now);
    if (n > 0) log.info(`赠金到期作废：${n} 位会员`);
  });
  // 储值按每笔充值分批（docs/WALLET_LOTS.md 第 3 节）：到了启用日把还没分的会员分完（记账时遇到没分的当场分）；没启用什么都不做
  await step('储值分批', '储值分批失败，下一分钟重试', async () => {
    const n = await sweepWalletLots({ sql, config }, now);
    if (n > 0) log.info(`储值分批：${n} 位会员`);
  });
  // 会员到期处理（v0.7.23）：营业日开始后处理周期、补充期已结束的会员（今天跑过、没有到期的就什么都不做）
  await step('会员到期处理', '会员到期处理失败，下一分钟重试', async () => {
    const run = await runMembershipDaily({ sql, config }, now);
    if (run?.processed) log.info(`会员到期处理：${run.processed} 位（保级 ${run.retained}、进补充期 ${run.grace}、降档 ${run.downgraded}）`);
    if (run?.trialsExpired) log.info(`临时身份到期：${run.trialsExpired} 位`);
    if (run?.error) log.error(`会员到期处理有出错的：${run.error}`);
  });
  // 会员权益（v0.7.24）：到期处理之后按新的档阶发本期的券类、生日礼、节日关怀（今天跑过、权益清单没改过就什么都不做）；
  // 日志只写这一次新发的，当天累计的写在括号里
  await step('会员权益自动发放', '会员权益自动发放失败，下一分钟重试', async () => {
    const run = await runBenefitsDaily({ sql, config }, now);
    if (run?.thisRun.coupons) {
      log.info(`会员权益自动发放：这一次 ${run.thisRun.processed} 位会员、${run.thisRun.coupons} 张券（营业日 ${run.businessDate} 累计 ${run.processed} 位、${run.coupons} 张）`);
    }
    if (run?.error) log.error(`会员权益自动发放有出错的：${run.error}`);
  });
  // 生日礼（v0.7.20）：应用每 10 分钟查一次生日当月还没发的会员（去重键兜底，几个进程同时跑也只发一次）
  if (opts.birthday !== false) {
    await step('生日礼发券', '生日礼发券失败，10 分钟后重试', async () => {
      const n = await issueBirthdayCoupons({ sql, config }, now);
      if (n > 0) log.info(`生日礼：发给 ${n} 位会员`);
    });
  }
  // 防并发每周冲突统计（BK31）：这一分钟里记下的次数并进库
  await step('冲突统计入库', '冲突统计入库失败，下一分钟再并', async () => {
    await flushConflicts(sql);
  });
  // OA 附件（OA-03）：24 小时还没挂到单据上的清掉
  await step('清理没用上的附件', '清理没用上的附件失败，下一分钟重试', async () => {
    const n = await purgeStaleAttachments(sql);
    if (n > 0) log.info(`清掉没用上的附件：${n} 个`);
  });
  // 手机柜（自选柜，docs/LOCKERS_V8149.md 第 7.4 节）：退了牌还占着手机柜的自动释放（没接自选柜什么都不做）
  await step('退牌后释放手机柜', '退牌后释放手机柜失败（柜锁桥连不上？），下一分钟重试', async () => {
    const n = await sweepReturnedPhoneLockers({ sql, config });
    if (n > 0) log.info(`退牌后释放手机柜：${n} 个`);
  });
  // 泰格 V4.0 衣柜锁同步（docs/LOCKERS_V8149.md 第 9 节）：失败重试与 5 分钟定时对账（没接 sync 什么都不做）
  await step('泰格衣柜锁同步与对账', '泰格衣柜锁同步失败（柜锁桥连不上？），下一分钟重试', async () => {
    const n = await sweepClothesLockerSync({ sql, config }, now);
    if (n > 0) log.info(`泰格衣柜锁补同步成功：${n} 个`);
  });
  // 员工培训（8.1.36，Codex 安全审查）：每小时把 24 小时还没传完的上传作废，连带传了一半的块
  await step('清理没传完的培训上传', '清理没传完的培训上传失败，一小时后重试', async () => {
    const n = await sweepTrainingUploads(sql);
    if (n > 0) log.info(`清掉没传完的培训上传：${n} 个`);
  });
  // 附件存到库外（QM14 S1）：开关 read / write 时核对库外对象都在、摘要对（每轮最多 200 个），丢了、不对的改状态并记审计
  await step('核对库外附件', '核对库外附件失败，6 小时后重试', async () => {
    if (!blobVerifyDue(now.getTime())) return;
    const r = await runBlobVerify(deps);
    if (r?.problems.length) log.error(`库外附件有 ${r.problems.length} 个对不上：${r.problems.map((p) => `${p.key}（${p.status}）`).join('、')}`);
    if (r?.unavailable) log.error(`库外附件核对停在半路：附件存储不可用（${r.unavailable}）`);
  });
  // 附件存到库外（QM14 S4）：开关 blob_gc 开启时按四条件进隔离区与期满清理（默认关，关着时什么都不做）
  await step('清理库外附件隔离区', '清理库外附件隔离区失败，6 小时后重试', async () => {
    if (!blobGcDue(now.getTime())) return;
    const r = await runBlobGcScheduled(deps, now);
    if (!r) return;
    if (r.skippedLocked) {
      log.info('库外附件 GC：本轮有并发写入或备份在跑，跳过');
      return;
    }
    if (r.quarantined.length || r.restored.length || r.purged.length) {
      log.info(`库外附件 GC：移入隔离区 ${r.quarantined.length} 个、自动拿回 ${r.restored.length} 个、期满清理 ${r.purged.length} 个（隔离区剩余 ${r.retainedInQuarantine} 个）`);
    }
    if (r.problems.length) log.error(`库外附件 GC 有 ${r.problems.length} 项异常：${r.problems.map((p) => `${p.key}（${p.action}:${p.reason}）`).join('、')}`);
    if (r.unavailable) log.error(`库外附件 GC 停在半路：附件存储不可用（${r.unavailable}）`);
  });
  // 过期的登录（8.1.48 后端评估第 6 节）：原来只在启动时清，长期不重启的门店机 sessions 表一直长；改为每小时清一次
  await step('清理过期登录', '清理过期登录失败，一小时后重试', async () => {
    if (sessionPurgeDue(now.getTime())) await purgeExpiredSessions(sql);
  });
  // 人脸 2.0（FV4、FV5）：离职的停用录入；录入照片 30 天后删、只留特征；退回、停用、换新的 30 天后连特征一起删；打卡留的画面 90 天后删
  await step('人脸数据的保留与删除', '人脸数据的保留与删除失败，一小时后重试', async () => {
    if (!faceRetentionDue(now.getTime())) return;
    const r = await runFaceRetention(sql);
    if (r.photos + r.features + r.punchPhotos + r.revoked > 0) log.info(`人脸数据：离职停用 ${r.revoked} 份，删录入照片 ${r.photos} 张、特征 ${r.features} 条、打卡画面 ${r.punchPhotos} 张`);
  });
  // 热表归档（数据库评估，docs/DB_REVIEW_V8147.md 第 5 节）：每小时把超过保留天数的位置事件与轨迹段、对外调用记录、企业微信推送记录挪进归档表
  await step('热表归档', '热表归档失败，一小时后重试', async () => {
    const run = await runHotTableArchive(sql, config.archive);
    if (run && run.locationEvents + run.locationTracks + run.integrationCalls + run.wecomPushes > 0) {
      log.info(`热表归档：位置事件 ${run.locationEvents}、轨迹段 ${run.locationTracks}、对外调用 ${run.integrationCalls}、企业微信推送 ${run.wecomPushes} 条`);
    }
  });
  // OA 考勤结算（OA-08）：每 10 分钟看最近 3 天下班窗口结束了的排班，还没结算的、结算后又有新打卡的重新结算
  await step('考勤结算', '考勤结算失败，10 分钟后重试', async () => {
    const n = await runAttendanceSettlement({ sql, config }, now);
    if (n > 0) log.info(`考勤结算：${n} 条`);
  });
  // OA 年假自动发放（OA-09）：每小时看一次，在职、填了入职日期、满了一档的员工发今年的额度（每人每年一次）
  await step('年假发放', '年假发放失败，一小时后重试', async () => {
    const n = await runAnnualLeaveGrant({ sql, config }, now);
    if (n > 0) log.info(`年假发放：${n} 人次`);
  });
  // 办公审批超时提醒（8.3.64）：每 10 分钟看一次，待处理的一步等了超过模板的超时小时数，给审批人发一次提醒
  await step('审批超时提醒', '审批超时提醒失败，10 分钟后重试', async () => {
    const n = await runApprovalTimeoutReminders(sql, now);
    if (n > 0) log.info(`审批超时提醒：${n} 步`);
  });
  await step('微信实付补证', '微信补证提醒失败，下一分钟继续', async () => remindPayouts(sql, config.timezone, now));
  await step('后补合同催办', '后补合同催办失败，下一分钟按任务重试', async () => {
    await runContractReminders(sql, config.timezone, now);
  });
  // 业财法知会日报（P01，docs/APPROVAL_V4.md）：每天 18 点以后把普通知会按人汇总成一条站内信（发过的不再发）
  await step('业财法知会日报', '业财法知会日报没发完，下一分钟接着发', async () => {
    const n = await sendCcDigest(sql, config.timezone, now);
    if (n > 0) log.info(`业财法知会日报：${n} 条知会`);
  });
  await step('备用金额度周公示', '周公示未发完，下一分钟继续', async () => {
    const n = await sendPettyWeekly(sql, config.timezone, now);
    if (n > 0) log.info(`备用金额度周公示：${n} 个部门`);
  });
  // 技师休假到期自动上牌（8.2.2）：休完了的已批准休假单，休完后的第一个营业日给技师上牌、排到队尾（那天有人动过的不动）
  await step('技师休假到期上牌', '技师休假到期上牌失败，下一分钟重试', async () => {
    const n = await sweepLeaveReturns({ sql, config }, now);
    if (n > 0) log.info(`技师休假到期自动上牌：${n} 位`);
  });
  // 班次结束自动下牌（12.13 第 6 条，默认关）：班次刚结束的技师，空闲的下牌，还在钟上的记下钟后下牌
  await step('班次结束自动下牌', '班次结束自动下牌没做完，下一分钟重试', async () => {
    const n = await sweepShiftEnds({ sql, config }, now);
    if (n > 0) log.info(`班次结束自动下牌：${n} 位`);
  });
  // 排队的钟（8.3.57 FL3，房2）：前一个下钟时那一次没派成的、钟在别处结束的，到点了就派（派不成的记下原因）
  await step('排队的钟', '排队的钟没派完，下一分钟重试', async () => {
    const n = await sweepQueuedClocks({ sql, config });
    if (n > 0) log.info(`排队的钟：派出 ${n} 个`);
  });
  // 泡池准备期（12.08 第 2 批）：过了准备截止还没确认到岗的，按门店规则提醒、标迟到或自动上钟
  await step('泡池准备超时', '泡池准备超时没处理完，下一分钟重试', async () => {
    const n = await sweepPrepOverdue({ sql, config }, now);
    if (n > 0) log.info(`泡池准备超时：处理 ${n} 张钟单`);
  });
  // 技师派单超时（2026-12-15 需求 3；技师板块第 3 批）：接单超时轮钟单改派、点钟扩钟只提醒；起钟超时提醒并每隔几分钟再提醒（时限在后台「钟房提醒」）
  await step('技师手机端派单接钟超时', '技师手机端派单接钟超时扫检失败，下一分钟重试', async () => {
    const r = await sweepMobileDispatchTimeouts({ sql, config }, now);
    if (r.expired || r.reassigned || r.startOverdue || r.startRepeats)
      log.info(`技师派单超时：接单超时改派 ${r.reassigned} 单、倒牌 ${r.expired} 人；起钟超时 ${r.startOverdue} 单、再提醒 ${r.startRepeats} 次`);
  });
  // 排队等房（1206-05）：空出来的房间按排队先后留给项目对得上的客人；客人离店的从队里拿掉；留着的房间不空了放回排队
  await step('排队等房', '排队等房没留完，下一分钟重试', async () => {
    const n = await sweepRoomWaits({ sql, config }, now);
    if (n > 0) log.info(`排队等房：留了 ${n} 间房`);
  });
  // 留好的房满 30 分钟还没安排的，提醒负责安排的员工一次（店主 2027-01-02，JD11；不自动放）
  await step('留房提醒', '留好的房没安排的提醒没发完，下一分钟重试', async () => {
    const n = await remindHeldWaits({ sql }, now);
    if (n > 0) log.info(`留房提醒：提醒了 ${n} 间`);
  });
  // CRM 房态 P02 需求 2：下钟后房里客人的钟都做完了，过后台设的分钟数自动按退房收尾、转待清（过夜的不动；经办人「系统」）
  await step('下钟转待清', '下钟后自动转待清没做完，下一分钟重试', async () => {
    const n = await sweepAutoDirty({ sql, config }, now);
    if (n > 0) log.info(`下钟转待清：自动退了 ${n} 间房`);
  });
  // 房态功能优化需求 2（店主 2026-12-11）：到点的客人提醒推给前台、钟房与服务员（同一条只推一次）；客人已离店的记取消
  await step('客人提醒', '客人提醒没推完，下一分钟重试', async () => {
    const n = await sweepRoomReminders({ sql, config }, now);
    if (n > 0) log.info(`客人提醒：推了 ${n} 条`);
  });
  // 房态功能优化需求 7：房间已经不待清了还挂着的清扫，记「没打扫就结束」
  await step('待清指排收尾', '待清指排没收完，下一分钟重试', async () => {
    const n = await sweepCleanTasks({ sql, config }, now);
    if (n > 0) log.info(`待清指排：收掉 ${n} 条`);
  });
  // 超时提醒（8.1.17 BW-1；收银台改版 CX37 起按浴票）：每到一张新浴票开始（满 24、48……小时）记一条（每一张只记一次，经办人「系统」；页面在「客人待处理」里提醒）
  await step('超时提醒', '超时提醒没记完，下一分钟重试', async () => {
    const n = await sweepOvertimeReminders({ sql, config }, now);
    if (n > 0) log.info(`超时提醒：记了 ${n} 条`);
  });
  // 高风险提示（8.2.3，docs/V8223_FRONTDESK.md 第 5 条）：在店超过设定小时数、挂账超过设定金额的客人，按设定推给值班经理或店总（每位每样一次）
  // 锁牌外出到点（8.2.7；收银台改版 CX34 起不自动解锁）：限时外出到点还锁着的，通知值班经理一次（每把锁只通知一次）
  await step('锁牌外出到时间', '锁牌外出到点的通知没发完，下一分钟重试', async () => {
    const n = await sweepAwayLocks({ sql, config }, now);
    if (n > 0) log.info(`锁牌外出到点：通知了 ${n} 张`);
  });
  // 不限时外出不做逾期提醒（店主 2026-12-04 CQ2：时长从入场算，不用提醒；8.3.45 去掉 8.3.28 的「外出逾期提醒」）
  // 收银申请（8.2.30）：24 小时没人处理的记失效并通知申请人
  await step('收银申请到时间', '收银申请到时间的失效没记完，下一分钟重试', async () => {
    const n = await sweepCashierRequests({ sql, config }, now);
    if (n > 0) log.info(`收银申请到时间：失效 ${n} 张`);
  });
  await step('高风险提示', '高风险提示没推完，下一分钟重试', async () => {
    const n = await sweepRiskAlerts({ sql, config }, now);
    if (n > 0) log.info(`高风险提示：推了 ${n} 条`);
  });
  // 团队挂主超额预警（收银台改版 CX24）：负责人先离场的团，挂主超过定金 + 预授权的通知值班经理（每个团一次，只提醒、不拦）
  await step('团队挂主超额预警', '团队挂主超额预警没推完，下一轮重试', async () => {
    if (!teamOverageDue(now.getTime())) return;
    const n = await (await loadTeamLeave()).sweepTeamOverage({ sql, config }, now);
    if (n > 0) log.info(`团队挂主超额预警：推了 ${n} 个团`);
  });
  // 桌台到点自动恢复（8.1.17 BW-2）：餐饮规则开了「到点自动恢复」的店，维修过了预计恢复时间的桌自动恢复（经办人「系统」）
  await step('桌台到点自动恢复', '桌台到点自动恢复失败，下一分钟重试', async () => {
    const n = await sweepTableRestores({ sql, config }, now);
    if (n > 0) log.info(`桌台到点自动恢复：${n} 桌`);
  });
  // 预约（v0.7.28）：小程序预约开始前还没确认的自动取消、过了时间没到店的记爽约、客房过了保留时间释放
  await step('预约的自动处理', '预约的自动处理失败，下一分钟重试', async () => {
    const run = await sweepBookings(sql, now);
    if (run.cancelled || run.noShow) log.info(`预约：自动取消 ${run.cancelled} 张、记爽约 ${run.noShow} 张`);
  });
  // 会员挑战（v0.7.28，QY-057）：这个月到店天数满了、还没送过的会员送一次
  await step('会员挑战的发放', '会员挑战的发放失败，下一分钟重试', async () => {
    const r = await runVisitChallenges({ sql, config }, now);
    if (r.members > 0) log.info(`会员挑战：${r.members} 位会员满了，发券 ${r.coupons} 张`);
  });
  // 草稿箱（供应链二次整改 03）：30 天没再保存的草稿、关闭（已提交、已删除）满一天的清掉
  await step('草稿清理', '草稿清理失败，下一分钟重试', async () => {
    const n = await sweepDrafts(sql, now);
    if (n > 0) log.info(`草稿箱：清理 ${n} 份过期或已关闭的草稿`);
  });
  // 核库（8.1.10，CK10）：超过核库时限没核完的转采购；替代提议部门没答复的照原来买
  await step('核库超时处理', '核库超时处理失败，下一分钟重试', async () => {
    const r = await sweepStockChecks({ sql }, now);
    if (r.timedOut + r.expired > 0) log.info(`核库：${r.timedOut} 张需求单超时转采购，${r.expired} 行替代没答复、照原来买`);
  });
  // 申购留货（docs/DEPT_ASSETS.md 第 7 节）：没算成的重算；备好几天没领的提醒一次
  await step('申购留货', '申购留货没核完，下一分钟重试', async () => {
    const r = await sweepHolds({ sql }, now);
    if (r.settled + r.reminded > 0) log.info(`申购留货：重算 ${r.settled} 样物料、提醒 ${r.reminded} 张没领的申购`);
  });
  // 部门最低数量（docs/DEPT_ASSETS.md 第 7.2 节）：每天早上算一次，低了的提醒、或自动开一张申购
  await step('部门最低数量', '部门最低数量没算完，过一阵重试', () =>
    forEachStore(sql, async () => {
      const r = await runDeptMinimums({ sql, config }, now);
      if (r.notified + r.requests > 0) log.info(`部门最低数量：提醒 ${r.notified} 样、自动开了 ${r.requests} 张申购`);
    }),
  );
  // 批量发券（8.0.4）：请求断了、进程重启时没发完的发券单接着发（同一个人不会发两次）
  await step('批量发券的续发', '批量发券的续发失败，下一分钟重试', async () => {
    const n = await resumeCampaigns({ sql, config });
    if (n > 0) log.info(`批量发券：接着发了 ${n} 位会员`);
  });
  // 短信待发箱（8.0.4）：配了短信通道才发；没配的留在待发箱，后台导出手动发
  await step('短信发送', '短信发送失败，下一分钟重试', async () => {
    const r = await sendPendingSms({ sql, config });
    if (r.sent || r.failed) log.info(`短信：发出 ${r.sent} 条${r.failed ? `、${r.failed} 条没发出去（下一分钟再试，最多 3 次）` : ''}`);
  });
  // 买一赠一的赠品出库（8.0.4，HY12）：结账后记下的待出库开直接耗用单，反结账的冲销；出不了的记失败等人重试
  await step('赠品出库', '赠品出库失败，下一分钟重试', async () => {
    const r = await processGiftOuts({ sql, config });
    if (r.done || r.failed || r.voided) log.info(`赠品出库：出库 ${r.done} 条、冲销 ${r.voided} 条${r.failed ? `、${r.failed} 条失败（营销成本页重试）` : ''}`);
  });
  // 销售出库、配方耗用（8.0.20）：结账、出品时记下的「该扣多少」轧差后开耗用单；库存不够的留着，补上以后自动扣
  await step('自动扣料', '自动扣料失败，下一分钟重试', async () => {
    const r = await processStockUsage({ sql, config });
    if (r.docs || r.released || r.reconciled) {
      log.info(
        `自动扣料：开了 ${r.docs} 张耗用单（${r.lines} 样物料）${r.blocked ? `、${r.blocked} 样库存不够先留着` : ''}${r.released ? `、${r.released} 批没开成（下一分钟再试）` : ''}${r.reconciled ? `、${r.reconciled} 批对上了账` : ''}`,
      );
    }
  });
  // 自动补货（8.0.20）：每天过了设定的时间，把补货建议按供应商各建一张采购单草稿（不提交）；今天跑过就什么都不做
  await step('自动补货', '自动补货失败，下一分钟重试', async () => {
    const r = await runAutoReplenish({ sql, config }, now);
    if (r)
      log.info(
        `自动补货 ${r.date}：建了 ${r.poIds.length} 张采购单草稿（${r.lineCount} 样物料）${r.skippedNoSupplier ? `、${r.skippedNoSupplier} 样没有供应商` : ''}${r.error ? `；出错：${r.error}` : ''}`,
      );
  });
  // 库存预警（8.3.16 FR-09）：总仓结存低于物料的下限记一条预警，回到下限以上自动解除
  await step('库存预警', '库存预警没扫完，下一分钟重试', async () => {
    const r = await sweepStockAlerts(sql, config.timezone);
    if (r.raised || r.resolved) log.info(`库存预警：新记 ${r.raised} 条、解除 ${r.resolved} 条`);
  });
  // 次卡（v0.7.28）：过了有效期没用完的次数作废
  await step('次卡的过期处理', '次卡的过期处理失败，下一分钟重试', async () => {
    const n = await expireCountCards(sql, { config }, now);
    if (n > 0) log.info(`次卡：${n} 张过期作废`);
  });
  // 价目表里没有了、切换生效时还占着的技师项目（docs/PRICE_CATALOG.md 第 19 节）：空下来就停用。排在次卡过期后面：过期的卡不再占着
  await step('价目表里没有的技师项目停用', '价目表里没有的技师项目没停成，下一分钟重试', async () => {
    const n = await sweepCatalogStops(sql);
    if (n > 0) log.info(`技师项目：${n} 个不在价目表里、空下来了，已停用`);
  });
  // 企业微信每周一推（8.0.7）：周一 9:00 以后、开关打开、.env 配了机器人地址时推这一周的（同一周只推一次）
  await step('企业微信每周一推', '企业微信每周一推失败，下一分钟重试', async () => {
    const r = await runWecomWeekly({ sql, config }, now);
    if (r?.ok) log.info('企业微信：这一周的 ERP 提醒已推送');
    else if (r) log.error(`企业微信每周一推没发出去（隔 5 分钟再试，最多 ${WECOM_MAX_ATTEMPTS} 次）：${r.error}`);
  });
  // 每日敏感操作汇总（8.3.33）：营业日切换 30 分钟以后、开关打开、.env 配了机器人地址时推上一个营业日的（同一个营业日只推一次）
  await step('企业微信每日敏感操作汇总', '企业微信每日敏感操作汇总失败，下一分钟重试', async () => {
    const r = await runWecomDailySensitive({ sql, config }, now);
    if (r?.ok) log.info('企业微信：上一个营业日的敏感操作汇总已推送');
    else if (r) log.error(`企业微信每日敏感操作汇总没发出去（隔 5 分钟再试，最多 ${WECOM_MAX_ATTEMPTS} 次）：${r.error}`);
  });
  // 敏感操作日报（8.3.51，店主 2026-12-04 CQ8）：营业日切换 30 分钟以后、开关打开时，给总裁、总经办、店主每人发一条上一个营业日的站内通知（同一个营业日只发一次）
  await step('敏感操作日报', '敏感操作日报没发出去，下一分钟重试', async () => {
    const r = await runDailySensitiveNotice({ sql, config }, now);
    if (r) log.info(`敏感操作日报：${r.date} 的已发给 ${r.recipients} 人`);
  });
  // 扫码收款（8.0.21）：还在支付中的去支付方查，超过 5 分钟没结果的撤单（没配置扫码收款时什么都不做）
  await step('扫码收款的查询', '扫码收款的查询失败，下一分钟重试', async () => {
    const n = await sweepPaying({ sql, config }, now);
    if (n > 0) log.info(`扫码收款：${n} 笔支付中的出了结果`);
  });
  // POS 刷卡（通联云MIS，docs/ALLINPAY.md 第 7 节）：推出去 2 分钟还没结果的去云MIS 查；不自动作废（没配置时什么都不做）
  await step('POS 推单的查询', 'POS 推单的查询失败，下一分钟重试', async () => {
    const n = await sweepPos({ sql, config }, now);
    if (n > 0) log.info(`POS 刷卡：${n} 笔支付中的出了结果`);
  });
  // 通联全电发票（TL28，docs/ALLINPAY.md 第 13 节）：交了的、冲红中的、PDF 没下的去通联查，小票上的码按「越久查得越少」查（没接通联开票时什么都不做）
  await step('通联开票的查询', '通联开票的查询失败，下一分钟重试', async () => {
    const n = await sweepEinvoice({ sql, config }, now);
    if (n > 0) log.info(`通联开票：查了 ${n} 张`);
  });
  // 扫码收款的原路退款：停在「退款中」超过 1 分钟的再去支付方退一次（同一个退款编号）
  await step('扫码收款的原路退款重试', '扫码收款的原路退款重试失败，下一分钟再试', async () => {
    const n = await sweepRefunds({ sql, config }, now);
    if (n > 0) log.info(`扫码收款：${n} 笔退款中的又去支付方退了一次`);
  });
  // 平台验券：停在「核销中」超过 2 分钟的去平台查结果（只查，不再核销）
  await step('平台验券的核销结果查询', '平台验券的核销结果查询失败，下一分钟重试', async () => {
    const n = await sweepVerifying({ sql, config }, now);
    if (n > 0) log.info(`平台验券：${n} 张核销中的补上了结果`);
  });
  // AI 经营小结（8.0.22）：每家店的营业日切换以后生成前一天的一份（几家店时另有全公司的一份）；已生成、关着的什么都不做。
  // 没配模型服务时只生成事实包（看板上照样能看数字）
  await step('AI 经营小结', 'AI 经营小结失败，下一分钟重试', async () => {
    for (const r of await runAiSummaries({ sql, config }, now)) {
      if (r.status === 'failed') log.error(`AI 经营小结（${r.date}${r.storeId === null ? ' 全公司' : ''}）没生成出来，隔 5 分钟再试`);
      else log.info(`AI 经营小结（${r.date}${r.storeId === null ? ' 全公司' : ''}）：${r.status === 'done' ? '已生成' : '没配模型服务，只记了数字'}`);
    }
  });
  // 通联每天对账（docs/ALLINPAY.md 第 9 节）：过了 06:20 把最近 3 个营业日本店记没收成、还在支付中的正式交易去通联逐笔查，每分钟最多 20 笔（只读不改账；没配通联时什么都不做）
  await step('通联对账', '通联对账失败，下一分钟重试', async () => {
    const r = await runPayReconcile({ sql, config }, now);
    if (r.checked > 0 || r.closed.length) log.info(`通联对账：查了 ${r.checked} 笔${r.closed.length ? `，对完 ${r.closed.join('、')}` : ''}`);
  });
  // 平台验券（8.0.21）：每天过了设定的时间（默认 06:10），按平台拉前一个营业日的核销明细对账（没配置时什么都不做）
  await step('平台验券对账', '平台验券对账失败，下一分钟重试', async () => {
    const n = await runVoucherReconcile({ sql, config }, now);
    if (n > 0) log.info(`平台验券对账：对了 ${n} 个平台`);
  });
  // 部门的虚拟资产（docs/DEPT_ITEMS.md 第 2 节）：快到期、过期各提醒保管人与主管一次
  await step('虚拟资产到期提醒', '虚拟资产到期提醒失败，下一分钟重试', async () => {
    const n = await sweepVirtualAssetExpiry(sql, todayIn(config.timezone));
    if (n > 0) log.info(`虚拟资产到期提醒：${n} 条`);
  });
  // 部门盘点（docs/DEPT_ASSETS.md 第 5.2 节）：到了盘点日，没盘完的部门提醒主管一次
  await step('部门盘点提醒', '部门盘点提醒失败，下一分钟重试', async () => {
    await forEachStore(sql, async () => {
      const n = await sweepCountReminders(sql, config.timezone);
      if (n > 0) log.info(`部门盘点提醒：${n} 条`);
    });
  });
  // 商品库（docs/PRODUCT_LIBRARY.md）：各处新建、改名、删掉的商品对进商品库——新来的自动归类、发编码（没有要改的只读不写）
  await step('商品库同步建档', '商品库同步建档失败，下一分钟重试', async () => {
    await syncProductLibrary(sql, (msg) => log.info(msg));
  });
}
