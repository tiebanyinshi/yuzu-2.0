// 钟房挂账建钟单的参数类型（从 clockroom.ts 搬出来：那个文件超过 1500 行；clockroom.ts 照旧重新导出，调用方不用改）。

import type { PriceTier } from '@shared/catalog';
import type { CallType } from '@shared/technicians';

export interface SessionPostOptions {
  /** 加钟：明细挂到这张上钟中的钟单 */
  extendId?: number;
  /** 加钟时另选一个项目（房态中心加钟＝再选一个项目，店主 2026-11-23，PC27）：项目可以与钟单的不同，计划时长按新项目的时长累加 */
  extendAnyItem?: boolean;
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
    /** 计划时长（分钟）照给的算，不按项目 × 钟数：转钟时原钟单挂了不同项目（房态中心加钟另选项目，PC27），照原来各项目的时长合计 */
    minutes?: number;
    /** 8.2.37 第五项：要技师到房核对手牌才开始计时——钟单先是待上钟，不立即上钟（startNow 不管用） */
    tagCheck?: boolean;
    /** 12.08 第 2 批：泡池派的钟，门店开着准备期时先进「准备中」 */
    prep?: boolean;
  };
  /** 按实际时间补录的纸质单：钟单直接记为已下钟，不动排位 */
  backfill?: boolean;
  /** 换项目（8.2.2，clockroom-change.ts）：同一位技师的这张钟单改成新挂的项目（原来的明细已作废），不另建钟单、不动排位 */
  changeId?: number;
}

export interface SessionLine {
  itemId: number;
  quantity: number;
  technicianId: number;
  callType: CallType;
}
