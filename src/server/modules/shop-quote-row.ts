// 表格里一行供应商报价的几项（供应商、未税单价、税率、起订量、交期、运费、价格有效期、适用门店）：读出来并核对。
// 商城 SKU 批量导入（shop-sku-import.ts）与 SKU 物料信息导入（店主 2026-12-11「从同一张表格导入商品和报价」，ES28，
// inventory/material-import.ts）共用一套规矩与说法，免得两处写的不一样。只做读与核对，不写库。

import { parseYuan } from '@shared/money';
import { parseQty } from '@shared/quantity';
import { grossCents, SHOP_TAX_RATES } from '@shared/shop';
import type { Db } from '../db';

/** 税率：13、13%、0.13 都认，只能是商城的几档；空着按 13% */
export function taxOf(text: string): number | null {
  if (text === '') return 1300;
  const t = text.replace(/[%％\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  const bp = n < 1 && n > 0 ? Math.round(n * 10_000) : Math.round(n * 100);
  return (SHOP_TAX_RATES as readonly number[]).includes(bp) ? bp : null;
}

/** 日期：2026-12-31、2026/12/31、2026.12.31 都认 */
export function dateOf(text: string): string | null {
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text);
  if (!m) return null;
  const s = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

export interface QuoteSupplier {
  id: number;
  code: string;
  name: string;
  active: boolean;
  admission: string;
}

/** 核对报价要用的档案：供应商（编码、名称）、在用门店（编码、名称都认） */
export interface QuoteRefs {
  suppliers: QuoteSupplier[];
  supplierByCode: Map<string, QuoteSupplier>;
  storeOf: Map<string, number>;
}

export async function loadQuoteRefs(db: Db): Promise<QuoteRefs> {
  const suppliers = (await db<QuoteSupplier[]>`SELECT id, code, name, active, admission FROM suppliers`).map((s) => ({ ...s, id: Number(s.id) }));
  const stores = await db<{ id: number; code: string; name: string }[]>`SELECT id, code, name FROM stores WHERE active`;
  const storeOf = new Map<string, number>();
  for (const s of stores) {
    storeOf.set(s.code, Number(s.id));
    storeOf.set(s.name, Number(s.id));
  }
  return { suppliers, supplierByCode: new Map(suppliers.map((s) => [s.code, s])), storeOf };
}

export interface QuoteFields {
  supplier: QuoteSupplier;
  priceCents: number;
  taxRateBp: number;
  moqMilli: number;
  leadDays: number;
  freightCents: number;
  validUntil: string;
  storeIds: number[];
}

/**
 * 读一行报价：cell(规范名) 取这一行的格子（列名照 SKU 导入模板：供应商编码、供应商名称、未税单价（元）、税率（%）、起订量、交期（天）、运费（元）、价格有效期至、适用门店）。
 * problems 有内容的这一行不能建报价；warnings 照常建、只提醒（有效期已过、供应商还没准入）
 */
export function readQuote(cell: (name: string) => string, refs: QuoteRefs, today: string): { problems: string[]; warnings: string[]; quote: QuoteFields | null } {
  const p: string[] = [];
  const sCode = cell('供应商编码');
  const sName = cell('供应商名称');
  const sHits = sCode ? [refs.supplierByCode.get(sCode)].filter((x) => !!x) : sName ? refs.suppliers.filter((x) => x.name === sName) : [];
  const supplier = sHits.length === 1 ? sHits[0]! : null;
  if (!sCode && !sName) p.push('供应商编码空着');
  else if (sHits.length > 1) p.push(`叫「${sName}」的供应商有 ${sHits.length} 家，请写供应商编码`);
  else if (!supplier) p.push(sCode ? `没有编码为 ${sCode} 的供应商` : `没有叫「${sName}」的供应商`);
  else if (!supplier.active) p.push(`供应商 ${supplier.code}「${supplier.name}」已停用`);

  const priceText = cell('未税单价（元）').replace(/[¥￥元]/g, '');
  const price = parseYuan(priceText);
  if (price === null || price <= 0) p.push(`未税单价「${priceText}」要大于 0（写元，最多 2 位小数）`);
  const taxText = cell('税率（%）');
  const tax = taxOf(taxText);
  if (tax === null) p.push(`税率「${taxText}」只能是 ${SHOP_TAX_RATES.map((b) => `${b / 100}%`).join('、')}（空着按 13%）`);
  if (price !== null && price > 0 && tax !== null && grossCents(price, tax) > 100_000_000) p.push('含税单价不能超过 100 万元');
  const moqText = cell('起订量');
  const moq = moqText === '' ? 1000 : parseQty(moqText, 3);
  if (moq === null || moq <= 0 || moq > 1_000_000_000) p.push(`起订量「${moqText}」要大于 0`);
  const leadText = cell('交期（天）');
  const lead = leadText === '' ? 3 : /^\d+$/.test(leadText) ? Number(leadText) : NaN;
  if (Number.isNaN(lead) || lead > 365) p.push(`交期「${leadText}」写 0–365 的整天数`);
  const freightText = cell('运费（元）').replace(/[¥￥元]/g, '');
  const freight = freightText === '' ? 0 : parseYuan(freightText);
  if (freight === null || freight < 0 || freight > 100_000_000) p.push(`运费「${freightText}」不对（写元，空着按包邮）`);
  const dateText = cell('价格有效期至');
  const validUntil = dateOf(dateText);
  if (!validUntil) p.push(dateText ? `价格有效期「${dateText}」写成 2026-12-31 这样的日期` : '价格有效期至空着');
  const storeIds: number[] = [];
  for (const part of cell('适用门店')
    .split(/[、,，;；]+/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const id = refs.storeOf.get(part);
    if (id === undefined) p.push(`没有叫「${part}」的在用门店`);
    else if (!storeIds.includes(id)) storeIds.push(id);
  }
  if (p.length || !supplier || price === null || tax === null || moq === null || freight === null || !validUntil) return { problems: p, warnings: [], quote: null };
  const warnings: string[] = [];
  if (validUntil < today) warnings.push(`价格有效期 ${validUntil} 已过，上架后也不能采购`);
  if (supplier.admission !== 'approved') warnings.push(`供应商「${supplier.name}」还没准入，准入以前这条 SKU 不能采购`);
  return { problems: [], warnings, quote: { supplier, priceCents: price, taxRateBp: tax, moqMilli: moq, leadDays: lead, freightCents: freight, validUntil, storeIds } };
}
