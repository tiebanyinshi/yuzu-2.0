// 按表更新（店主 2026-12-27，docs/ERP_V11.md 第 4.7 节）：表里一行和系统里那一样比，改了哪几项、从什么改成什么。
// 一项都没改的那一行不写；预览里照这份逐样列出来，导入的人看得到自己到底改了什么。只做纯函数，不碰数据库。

import { MANAGE_MODE_LABELS, type ManageMode } from '@shared/material-categories';
import { formatAmount } from '@shared/money';
import { conversionText, formatQty } from '@shared/quantity';
import type { ImportPatch } from '../../spreadsheets/inventory/material-import-format';

/** 比的时候要的已有物料 */
export interface CurrentSku {
  code: string;
  name: string;
  category: string;
  categoryId: number | null;
  manageMode: ManageMode | null;
  brand: string;
  specification: string;
  inventoryUnit: string;
  decimals: number;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  issueUnit: string;
  issueFactorMilli: number;
  refPriceCents: number | null;
  defaultSupplierId: number | null;
  lowStockMilli: number | null;
  expiryTracked: boolean;
  shelfLifeDays: number | null;
  location: string;
  barcode: string | null;
  note: string;
  active: boolean;
}

export interface ChangeNames {
  category: (id: number) => string;
  supplier: (id: number) => string;
  /** 看得到单价：看不到的只写改了，不写原来多少 */
  prices: boolean;
}

/** 参考价按采购单位记；SCM 表的单价是每个库存单位的，照写入时的算法折成每个采购单位的价 */
const priceOf = (cents: number, factor: number, perInventoryUnit: boolean) => (perInventoryUnit ? Math.floor((cents * factor + 500) / 1000) : cents);

export function changesOf(m: CurrentSku, next: { code: string; name: string; patch: ImportPatch; perInventoryUnit: boolean }, names: ChangeNames): string[] {
  const { patch: p } = next;
  const out: string[] = [];
  const set = <T>(label: string, from: T, to: T | null | undefined, show: (v: T) => string = (v) => String(v ?? '')) => {
    if (to === null || to === undefined || to === from) return;
    out.push(`${label} ${show(from) || '空着'} → ${show(to) || '空着'}`);
  };
  const yes = (v: boolean) => (v ? '是' : '否');
  set('编码', m.code, next.code);
  set('名称', m.name, next.name);
  set('规格', m.specification, p.specification);
  set('品牌', m.brand, p.brand);
  if (p.categoryId !== null) set('小类', m.categoryId, p.categoryId, (id) => (id === null ? m.category : names.category(id)));
  // 归了小类的，文字分类由小类决定，表里那段字不改它
  else if (m.categoryId === null) set('分类', m.category, p.category);
  if (p.manageMode !== undefined && p.manageMode !== m.manageMode) {
    const mode = (v: ManageMode | null) => (v ? MANAGE_MODE_LABELS[v] : '照小类');
    out.push(`管法 ${mode(m.manageMode)} → ${mode(p.manageMode)}`);
  }
  set('库存单位', m.inventoryUnit, p.inventoryUnit);
  set('小数位', m.decimals, p.decimals);
  const stock = p.inventoryUnit ?? m.inventoryUnit;
  const buy = { unit: p.purchaseUnit ?? m.purchaseUnit, factor: p.purchaseFactorMilli ?? m.purchaseFactorMilli };
  if (buy.unit !== m.purchaseUnit || buy.factor !== m.purchaseFactorMilli) {
    out.push(`采购换算 ${conversionText(m.purchaseUnit, m.purchaseFactorMilli, m.inventoryUnit)} → ${conversionText(buy.unit, buy.factor, stock)}`);
  }
  const issue = { unit: p.issueUnit ?? m.issueUnit, factor: p.issueFactorMilli ?? m.issueFactorMilli };
  if (issue.unit !== m.issueUnit || issue.factor !== m.issueFactorMilli) {
    out.push(`领用换算 ${m.issueUnit ? conversionText(m.issueUnit, m.issueFactorMilli, m.inventoryUnit) : '空着'} → ${conversionText(issue.unit || stock, issue.factor, stock)}`);
  }
  if (p.refPriceCents !== null) {
    const to = priceOf(p.refPriceCents, buy.factor, next.perInventoryUnit);
    if (to !== m.refPriceCents) out.push(names.prices ? `参考价 ${m.refPriceCents === null ? '空着' : `¥${formatAmount(m.refPriceCents)}`} → ¥${formatAmount(to)}` : '参考价改成表里的');
  }
  set('默认供应商', m.defaultSupplierId, p.defaultSupplierId, (id) => (id === null ? '' : names.supplier(id)));
  set('低库存提醒', m.lowStockMilli, p.lowStockMilli, (v) => (v === null ? '' : `${formatQty(v)} ${stock}`));
  set('管效期', m.expiryTracked, p.expiryTracked, yes);
  set('保质期天数', m.shelfLifeDays, p.shelfLifeDays);
  set('库位', m.location, p.location);
  set('条形码', m.barcode, p.barcode);
  set('备注', m.note, p.note);
  if (p.active !== null && p.active !== m.active) out.push(p.active ? '重新启用' : '停用');
  return out;
}
