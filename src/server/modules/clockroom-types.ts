// 钟房挂账建钟单的参数类型与路由输入校验（从 clockroom.ts 搬出来：那个文件接近 1500 行；clockroom.ts 照旧重新导出，调用方不用改）。

import { z } from 'zod';
import type { PriceTier } from '@shared/catalog';
import { EXTEND_MODES, type ExtendMode } from '@shared/clockroom';
import { CALL_TYPES, type CallType } from '@shared/technicians';
import { positiveCents } from '../lib/validate';

const optId = () =>
  z
    .number()
    .int()
    .positive()
    .nullish()
    .transform((v) => v ?? undefined);

export const DispatchInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number().int().positive(),
  itemId: z.number().int().positive(),
  tier: z.enum(['standard', 'professional', 'premium']).optional(),
  quantity: z.number().int().min(1, '钟数至少为 1').max(9, '一次最多派 9 个钟'),
  technicianId: z.number().int().positive(),
  callType: z.enum(CALL_TYPES),
  startNow: z.boolean().default(true),
  /** 12.08 第 2 批：泡池派的（门店开着准备期时先进「准备中」，确认到岗才上钟） */
  prep: z.boolean().optional(),
  skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
  /** 服务的房间（v0.7.16，可不选）；不带时与升级前的请求完全相同（幂等摘要不变） */
  spaceId: optId(),
  /** 预约到店派钟（8.0.8，A04）；不带时与升级前的请求完全相同（幂等摘要不变） */
  bookingId: optId(),
  expectedTotal: positiveCents('本次合计'),
});

export const ExtendInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  quantity: z.number().int().min(1, '加钟至少 1 个').max(9, '一次最多加 9 个钟'),
  extendMode: z.enum(EXTEND_MODES, '加钟方式应为加单钟或加双钟').optional(),
  expectedTotal: positiveCents('本次合计'),
});

export interface SessionPostOptions {
  /** 加钟：明细挂到这张上钟中的钟单 */
  extendId?: number;
  /**
   * 钟房派钟：立即上钟；轮钟不派给第一位时的原因；服务的房间（v0.7.16，可不选）；
   * 预约到店派钟（8.0.8，A04）记预约编号；assign 为给前台已点、交给钟房派钟的明细补派（8.0.8，A01：不另挂一笔）；
   * fixedTier：补派、转钟时价格档已经定了（不改金额），轮钟「该派给谁」只算这一档能做的技师；
   * excludeId：转钟时原技师（刚按退钟回到原位）不算在轮钟「该派给谁」里，与转钟对话框一致（Codex 审查 9470097）
   */
  dispatch?: {
    startNow: boolean;
    skipReason?: string;
    spaceId?: number;
    bookingId?: number;
    assign?: boolean;
    fixedTier?: PriceTier;
    excludeId?: number;
    /** 计划时长（分钟）照给的算，不按项目 × 钟数：转钟时原钟单挂了不同项目（2026-12-15 以前房态中心加钟能另选项目，PC27），照原来各项目的时长合计 */
    minutes?: number;
    /** 8.2.37 第五项：要技师到房核对手牌才开始计时——钟单先是待上钟，不立即上钟（startNow 不管用） */
    tagCheck?: boolean;
    /** 12.08 第 2 批：泡池派的钟，门店开着准备期时先进「准备中」 */
    prep?: boolean;
    /**
     * 店主 2026-12-15 需求 4：派进房间的项目要是这间房能做的（项目的可用房型、房间，房型能做的项目分类）。
     * 项目在选的时候已经对这间房核对过的不再核对：转钟（同一个项目换技师）、排队的钟到点派、候排补排技师
     */
    itemChecked?: boolean;
    /** 座位屏刷手牌下的点钟（技师板块第 6 批）：钟房日志的「来源」记座位屏 */
    via?: 'seat';
  };
  /** 按实际时间补录的纸质单：钟单直接记为已下钟，不动排位 */
  backfill?: boolean;
  /**
   * 收银台补单（店主 2026-12-16）：客人做完了、准备买单时才补挂的，钟单同样直接记为已下钟、不进钟房、不动排位。
   * 没有纸质单上的时刻：上钟时刻按挂账这一刻倒推计划时长，实际分钟 = 计划分钟（按分钟的提成照计划算）
   */
  supplement?: boolean;
  /** 换项目（8.2.2，clockroom-change.ts）：同一位技师的这张钟单改成新挂的项目（原来的明细已作废），不另建钟单、不动排位 */
  changeId?: number;
}

export interface SessionLine {
  itemId: number;
  quantity: number;
  technicianId: number;
  callType: CallType;
  /**
   * 客人点的是哪一档（双价项目的专业价、资深价）：请求里带了档才有。价格跟技师等级时别的档的技师做不了这一档，
   * 轮钟「该派给谁」只和做得了这一档的比（试营业前排查，2026-12-31：资深的排在最前，点了专业价的客人就派不出去）。
   * 没带的由技师定档，谁来都行，和队里所有做得了这个项目的比；明细上已经定好档的（补派、转钟、排队的钟）走 dispatch.fixedTier
   */
  tier?: PriceTier;
  /** 加钟明细的计划总时长（分钟，如双钟加单钟为半时长）；缺省时按项目时长 × 数量 */
  plannedMinutes?: number;
  /** 单双钟加钟选择（记录日志用） */
  extendMode?: ExtendMode;
}
