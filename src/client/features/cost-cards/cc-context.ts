// 成本卡系统页面里各个页签共用的上下文：当前账号、能建单的板块、能不能填单换价、原料、营业日；写入的统一走法。

import { createContext, useContext } from 'react';
import type { CostBoard, CostCard, CostItem, CostQuick } from '@shared/cost-cards';
import type { ErpOpType } from '@shared/erp';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpRecorded, type ErpPendingOp } from '../../lib/erpPending';
import type { CcFmt } from './cc-kit';

export type CcView = 'calc' | 'today' | 'history' | 'price' | 'hist';
export type Owner = 'mine' | 'others' | 'all';

export interface CcCtx {
  /** 当前账号；dept 是岗位所在的部门（新建的卡记在这个部门），没有岗位为空 */
  me: { id: number; name: string; dept: string | null };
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
  /** 看得到的快捷成本卡（第三次开发） */
  quicks: CostQuick[];
  /** 只看哪个部门的卡；空 = 不限部门 */
  dept: { key: string; name: string } | null;
  fmt: CcFmt;
  go: (view: CcView) => void;
  refresh: () => Promise<void>;
  /** 「我要建单」里正在填的：空着为 null；正在修改的那张卡的 id；在填新卡为 0 */
  drafting: number | null;
  /** 历史记录里点「修改」：把这张卡带进「我要建单」改（返回带不进来的原料有几样：删掉了的） */
  edit: (card: CostCard) => number;
  /** 修改好了：新卡接替原卡（当日汇总里原卡勾着的，新卡接着勾上） */
  replaced: (oldId: number, newId: number) => void;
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
  /** 勾了「设为快捷成本卡」 */
  quick: boolean;
  /** 正在修改的那张卡（历史记录里点的「修改」）；建新卡为空 */
  editing: { id: number; name: string; cardNo: string; businessDate: string; createdBy: string; dept: string | null } | null;
}

export const emptyDraft = (board: CostBoard): Draft => ({ board, name: '', lines: [], quick: false, editing: null });

/** 写入：带操作编号，先存本机再发（lib/erpPending）；没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废 */
export function writeOp<T>(cc: CcCtx, op: { type: ErpOpType; url: string; method?: 'POST' | 'PUT'; body: { clientKey: string } & Record<string, unknown>; summary: string }): Promise<T> {
  return sendErpOp<T>({ key: op.body.clientKey, type: op.type, url: op.url, method: op.method, body: op.body, summary: op.summary, staffName: cc.me.name, staffId: cc.me.id });
}

/**
 * 本人在这台电脑上这一类写入还没结论的（含正在路上的）：查回有结论或确认作废以前，不许用新编号再提交同一件事
 * （AGENTS.md「只能原样重提，或经服务端确认作废后再重新填写」；出过单的卡还能再出单，新编号会多出一单）
 */
export function useUnsettled(cc: CcCtx, type: ErpOpType, match: (op: ErpPendingOp) => boolean = () => true): boolean {
  return useErpRecorded([type]).some((op) => (op.staffId === undefined || op.staffId === cc.me.id) && match(op));
}

/** 上一笔还没结论时点了同一件事 */
export const unsettledText = (what: string) => `上一次${what}还不确定成功没有：先在页面上方「结果待确认」里查回，或确认作废以后再${what}`;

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
