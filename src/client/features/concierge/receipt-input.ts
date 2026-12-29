import type { ReceiptItem, CatalogItem } from './types';
import { applyCatalogMatches } from './receipt-review';

export type ReceiptItemInput = {
  name: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  rawText: string;
  ocrName?: string;
  catalogItemId?: string;
  packageIncluded?: boolean;
};
export type ReceiptTotalsInput = {
  subtotal: string;
  due: string;
  rounding: string;
  paid: string;
};
export type ReceiptDetailsInput = {
  cashier: string;
  shift: string;
  wristbands: string;
  partySize: string;
  printCount: string;
  printedAt: string;
  printedBy: string;
  coupons: string;
};
export type PaymentInput = {
  method: string;
  amount: string;
  memberId: string;
  originalMethod?: string;
};
export type ReceiptDraft = {
  receiptId?: string;
  version?: number;
  memberId?: string;
  number?: string;
  store?: string;
  occurredAt?: string;
  amount?: string;
  rawText?: string;
  itemsText?: string;
  uploadIds?: string[];
  payments?: Array<Omit<PaymentInput, 'memberId'> & { memberId?: string }>;
  items?: Array<{
    name: string;
    quantity: string;
    unitPrice?: string;
    amount?: string;
    rawText?: string;
    ocrName?: string;
    catalogItemId?: string;
    packageIncluded?: boolean;
  }>;
  totals?: Partial<ReceiptTotalsInput>;
  details?: Partial<ReceiptDetailsInput>;
  warnings?: string[];
  itemsReviewed?: boolean;
  review?: {
    mode: 'exceptions';
    checkedIssueKeys: string[];
    summaryConfirmed: boolean;
  };
};

export function moneyCents(s: string, signed = false): number | null {
  if (!(signed ? /^-?\d+(?:\.\d{1,2})?$/ : /^\d+(?:\.\d{1,2})?$/).test(s.trim())) return null;
  const negative = s.trim().startsWith('-');
  const [whole, decimal = ''] = s.replace(/^-/, '').trim().split('.');
  const n = Number(whole) * 100 + Number((decimal + '00').slice(0, 2));
  return Number.isSafeInteger(n) ? (negative ? -n : n) : null;
}

export function inputReceiptItems(items: readonly ReceiptItemInput[]): ReceiptItem[] {
  return items.map((i) => ({
    name: i.name,
    quantity: i.quantity,
    unitPriceCents: moneyCents(i.unitPrice),
    amountCents: moneyCents(i.amount),
    rawText: i.rawText,
    ocrName: i.ocrName ?? i.name,
    catalogItemId: i.catalogItemId || '',
    packageIncluded: !!i.packageIncluded,
  }));
}
export function applyDraftCatalog(items: NonNullable<ReceiptDraft['items']>, catalog: readonly CatalogItem[]): ReceiptItemInput[] {
  const normalized: ReceiptItemInput[] = items.map((i) => ({
    name: i.name,
    quantity: i.quantity,
    unitPrice: i.unitPrice ?? '',
    amount: i.amount ?? '',
    rawText: i.rawText ?? '',
    ocrName: i.ocrName ?? i.name,
    catalogItemId: i.catalogItemId || '',
    packageIncluded: !!i.packageIncluded,
  }));
  const matched = applyCatalogMatches(inputReceiptItems(normalized), catalog);
  return normalized.map((original, index) => ({
    ...original,
    name: matched[index]?.name ?? original.name,
    ocrName: matched[index]?.ocrName ?? original.ocrName,
    catalogItemId: matched[index]?.catalogItemId || '',
    packageIncluded: !!matched[index]?.packageIncluded,
  }));
}
