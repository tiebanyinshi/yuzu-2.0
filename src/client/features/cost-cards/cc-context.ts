// 成本卡系统页面里各个页签共用的上下文：当前账号、能建单的板块、能不能填单换价、原料、营业日；写入的统一走法。

import { createContext, useContext } from 'react';
import type { CostBoard, CostItem } from '@shared/cost-cards';
import type { ErpOpType } from '@shared/erp';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import type { CcFmt } from './cc-kit';

export type CcView = 'calc' | 'today' | 'history' | 'price' | 'hist';
export type Owner = 'mine' | 'others' | 'all';

export interface CcCtx {
  me: { id: number; name: string };
  /** 「成本卡：全部」（管理者：四个板块、换价都能用） */
  all: boolean;
  /** 能建单、能看卡的板块 */
  boards: CostBoard[];
  /** 能填单换价（外联部、管理者） */
  canPrice: boolean;
  /** 顶栏的范围：全公司、某个板块、供应链 */
  scope: { cls: string; name: string };
  /** 今天的营业日 */
  today: string;
  /** 看得到的原料 */
  items: CostItem[];
  fmt: CcFmt;
  go: (view: CcView) => void;
  refresh: () => Promise<void>;
}

export const CcContext = createContext<CcCtx | null>(null);

export function useCc(): CcCtx {
  const cc = useContext(CcContext);
  if (!cc) throw new Error('useCc 要在成本卡页面里用');
  return cc;
}

export const ccKey = ['erp', 'cost-cards'] as const;

/** 建单的草稿（切页签不丢，样稿的 state.draft） */
export interface Draft {
  board: CostBoard;
  name: string;
  lines: { itemId: number; qtyMilli: number }[];
}

/** 写入：带操作编号，先存本机再发（lib/erpPending）；没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废 */
export function writeOp<T>(cc: CcCtx, op: { type: ErpOpType; url: string; method?: 'POST' | 'PUT'; body: { clientKey: string } & Record<string, unknown>; summary: string }): Promise<T> {
  return sendErpOp<T>({ key: op.body.clientKey, type: op.type, url: op.url, method: op.method, body: op.body, summary: op.summary, staffName: cc.me.name, staffId: cc.me.id });
}

/** 写入失败时给人看的一句话：结果不确定的指到「结果待确认」 */
export function failText(e: unknown, what: string): string {
  if (e instanceof UncertainError) return `${what}还不确定成功没有：请看页面上方「结果待确认」，先查回再决定要不要重做`;
  return errorMessage(e);
}

/** 我建立的 / 部门他人 / 全部 */
export function byOwner<T extends { createdById: number }>(list: readonly T[], owner: Owner, meId: number): T[] {
  if (owner === 'mine') return list.filter((c) => c.createdById === meId);
  if (owner === 'others') return list.filter((c) => c.createdById !== meId);
  return [...list];
}

export const OWNER_LABELS: Record<Owner, string> = { mine: '我建立的', others: '部门他人', all: '全部' };
