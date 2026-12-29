import { money, stamp } from './format';
import { offsetTextOf, zonedText } from '@shared/business-date';
import { displayTimeZone } from '../../lib/utils';

import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { keepTabInside } from './WorkspaceParts';
import type { ReceiptDetailsInput } from './receipt-input';

export const DETAILS_LABELS: Record<keyof ReceiptDetailsInput, string> = {
  cashier: '收银员',
  shift: '班次',
  wristbands: '手牌 / 手牌号',
  partySize: '票面人数',
  printCount: '打印次数',
  printedAt: '打印时间（中国时间）',
  printedBy: '打印人',
  coupons: '券号 / 优惠券',
};

export function displayMoney(n: number | null | undefined) {
  return n == null ? '票面未明确' : `¥ ${money(n)}`;
}

/** 票上的时刻写成输入框认的「YYYY-MM-DDTHH:MM:SS」（门店时区）；没有、认不出的是空 */
export function localTime(s?: string) {
  return s && !Number.isNaN(Date.parse(s)) ? zonedText(s, displayTimeZone(), 'YYYY-MM-DD HH:mm:ss').replace(' ', 'T') : '';
}
export function date(s?: string) {
  if (!s) return '未记录';
  return stamp(s, s);
}
export function detailTime(value: string) {
  return /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? localTime(value) + offsetTextOf(Date.parse(value), displayTimeZone()) : value;
}

export function Notice({ children, warm = false }: { children: ReactNode; warm?: boolean }) {
  return (
    <div className={`detail-notice ${warm ? 'notice-warm' : ''}`}>
      <ShieldCheck size={15} />
      <span>{children}</span>
    </div>
  );
}
export function Status({ value }: { value: string }) {
  return (
    <span className={`status status-${value === '已确认' ? 'green' : value.includes('待') ? 'orange' : 'gray'}`}>
      <i />
      {value}
    </span>
  );
}
export function Dialog({
  title,
  subtitle,
  children,
  onClose,
  wide = false,
  locked = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  locked?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const element = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.preventDefault();
        close.current();
      }
      keepTabInside(e, element);
    };
    element?.querySelector<HTMLElement>('button')?.focus();
    document.addEventListener('keydown', handler, true);
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener('keydown', handler, true);
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return (
    <div className="modal-layer receipt-experience-layer">
      <div className="modal-scrim" onClick={locked ? undefined : onClose} />
      <section ref={ref} className={`modal-box ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-heading">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="form-subtitle">{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" disabled={locked} onClick={onClose}>
            <X size={21} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
