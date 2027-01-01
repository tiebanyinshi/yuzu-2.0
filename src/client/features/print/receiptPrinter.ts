import type { CheckoutPrint } from '@shared/print';
import type { SessionInfo } from '@shared/types';
import { INSTANCE_LABELS } from '@shared/instance';
import { serverNowMs } from '../../lib/serverClock';
import { boundPrinter, sendWebUsb } from './webUsb';

export type Receipt = { template: 'checkout'; data: CheckoutPrint } | { template: 'test' };

// 传输选择集中在这里。各部门只给 PrintFrame 传模板和数据，不决定如何连接打印机。
function transport() {
  const binding = boundPrinter();
  if (!binding) return null;
  return { columns: binding.columns, send: (bytes: Uint8Array) => sendWebUsb(binding, bytes) };
}

export function hasReceiptPrinter() {
  return !!transport();
}

export async function printReceipt(receipt: Receipt, session: SessionInfo) {
  const printer = transport();
  if (!printer) throw new Error('本机已解除绑定，请改用系统打印');
  const { checkoutReceipt, ReceiptSlip } = await import('@shared/checkout-receipt');
  const { EscPosWriter } = await import('@shared/escpos');
  const writer = new EscPosWriter(true);
  const meta = {
    storeName: session.storeName,
    instanceLabel: INSTANCE_LABELS[session.instance],
    production: session.instance === 'prod',
    timeZone: session.timezone,
    issuedAt: new Date(serverNowMs()),
    issuedBy: session.staff.displayName,
    touchill: true,
  };
  const commands =
    receipt.template === 'checkout'
      ? checkoutReceipt(receipt.data, meta, { columns: printer.columns, writer })
      : new ReceiptSlip(meta, printer.columns, writer)
          .header('测试小票')
          .rule()
          .pair('左边', '右边')
          .p.align(1)
          .bold(true)
          .size(2, 2)
          .line('中文打印测试')
          .size(1, 1)
          .bold(false)
          .line('汤崎 · 柚子收银 ￥12.34')
          .newline()
          .barcode('12345678')
          .newline()
          .qr('YUZU-USB-TEST')
          .newline();
  await printer.send(commands.feed(4).cut().data());
}
