// 「开票」按钮放不放（试营业前排查，2026-12-31）：已反结账、整单免单的 ¥0 单原来也放着，点开只有「不能申请开票」。
// 没有能开的、也没申请过的不放；申请过、开过的照旧能看；列表没带开票状态的照旧放。
import { expect, it } from 'vitest';
import { markOf, type InvoiceSourceLine } from '../src/server/modules/sales-invoice-sources';
import { canOpenInvoice } from '../src/shared/sales-invoices';

const line = (more: Partial<InvoiceSourceLine>): InvoiceSourceLine => ({
  type: 'checkout',
  id: 1,
  no: 'JZ-1',
  date: '2026-12-31',
  voided: false,
  receivedCents: 29_900,
  refundedCents: 0,
  invoiceableCents: 29_900,
  active: null,
  ...more,
});
const active = (status: 'requested' | 'issued'): InvoiceSourceLine['active'] => ({
  requestNo: 'KP-1',
  status,
  sending: false,
  reversing: false,
  amountCents: 29_900,
  invoiceNo: null,
  invoiceDate: null,
  title: '王先生',
});
const shows = (more: Partial<InvoiceSourceLine>) => canOpenInvoice(markOf(line(more)));

it('没有能开的不放「开票」：反结账、¥0 单、退完了的；能开的、申请过开过的都放', () => {
  expect(shows({})).toBe(true);
  expect(shows({ voided: true, invoiceableCents: 0 })).toBe(false);
  expect(shows({ receivedCents: 0, invoiceableCents: 0 })).toBe(false);
  expect(shows({ refundedCents: 29_900, invoiceableCents: 0 })).toBe(false);
  for (const status of ['requested', 'issued'] as const) {
    expect(shows({ active: active(status) }), status).toBe(true);
    expect(shows({ voided: true, invoiceableCents: 0, active: active(status) }), `${status} 后反结账`).toBe(true);
  }
  expect(canOpenInvoice(undefined)).toBe(true);
});
