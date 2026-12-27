// 管家部工作区的小部件与格式化（8.1.3 从 Workspace.tsx 拆出来，内容没改）
import { calendarDateOf } from '@shared/business-date';
import { clock, dayStamp, shortStamp } from './format';
import type { TeamUser } from './types';
import { StaffPicker } from '../../components/StaffPicker';
import { parseStoreWall, storeWallValue } from '../../lib/storeTime';
import { displayTimeZone, downloadBlob, uuid } from '../../lib/utils';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { FileText, Plus, X } from 'lucide-react';

export const uid = (): string => uuid();
/** 这一刻在门店是哪天（YYYY-MM-DD）；时刻不对的是空 */
export function dayKey(value: string) {
  return Number.isNaN(Date.parse(value)) ? '' : calendarDateOf(value, displayTimeZone());
}
/** 输入框的初值：门店时区的「YYYY-MM-DDTHH:MM」；没有时刻的是门店系统的现在，时刻不对的是空 */
export function localTime(value?: string) {
  if (!value) return storeWallValue();
  return Number.isNaN(Date.parse(value)) ? '' : storeWallValue(value);
}
/** 输入框里门店时区的「YYYY-MM-DDTHH:MM」→ ISO 时刻（不写死 +08:00，docs/CONVENTIONS.md 第 7 节） */
export function iso(value: string) {
  if (!value) return '';
  return parseStoreWall(value)?.toISOString() ?? '';
}
// 显示用的金额、时间都走 ./format（全店同一套，8.0.18）
export function date(value?: string, time = true) {
  if (!value) return '尚未记录';
  return time ? shortStamp(value, '时间待核') : dayStamp(value, '时间待核');
}
export function time(value?: string) {
  return clock(value);
}
export function amount(n: number | null | undefined) {
  return n == null ? '' : (n / 100).toFixed(2);
}
export function initial(s: string) {
  return s.trim().slice(0, 1) || '会';
}
export function download(content: string, name: string, type = 'text/csv;charset=utf-8;') {
  downloadBlob(new Blob([content], { type }), name);
}
export function csv(rows: unknown[][]) {
  const safe = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[\s\u0000-\u001f]*[=+@-]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return '\uFEFF' + rows.map((r) => r.map(safe).join(',')).join('\r\n');
}
export function Field({ label, children, wide = false, hint }: { label: string; children: ReactNode; wide?: boolean; hint?: string }) {
  return (
    <label className={`field ${wide ? 'field-wide' : ''}`}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
/** 管家部页面的样式把按钮的边框、底色都去掉了，选人的按钮要加回来 */
export const TEAM_PICKER = 'border! border-solid! border-line-strong! bg-card! text-[13px]!';
/** 表单里选管家：选了谁写进同名的表单项，提交时照旧按 name 取；停用了的只在原来就是他时列出来 */
export function TeamPicker({ team, name, selected, required }: { team: TeamUser[]; name: string; selected: string; required: boolean }) {
  const options = team.filter((t) => t.active || t.id === selected);
  const [id, setId] = useState(options.some((t) => t.id === selected) ? Number(selected) : 0);
  return (
    <StaffPicker
      name={name}
      required={required}
      value={id}
      people={options.map((t) => ({ id: Number(t.id), name: t.name, extra: t.active ? undefined : '已停用' }))}
      onChange={setId}
      emptyText={required ? undefined : '待分配'}
      title="选管家"
      className={`w-full ${TEAM_PICKER}`}
      testId={`concierge-${name}`}
    />
  );
}
export function Status({ value }: { value: string }) {
  const tone = ['已确认', '已到店', '已接收', '已完成'].includes(value) ? 'green' : ['待确认', '待核对', '待补全', '待复核', '待接收', '接待中', '处理中'].includes(value) ? 'orange' : 'gray';
  return (
    <span className={`status status-${tone}`}>
      <i />
      {value}
    </span>
  );
}
export function Empty({
  title = '暂无记录',
  text = '相关记录会显示在这里。',
  icon: Icon = FileText,
  action,
  onAction,
}: {
  title?: string;
  text?: string;
  icon?: typeof FileText;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={27} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      {action && (
        <button className="btn btn-primary" onClick={onAction}>
          <Plus size={15} />
          {action}
        </button>
      )}
    </div>
  );
}
/** Tab 只在弹窗里转：到最后一个再按回到第一个，反过来也一样 */
export function keepTabInside(e: KeyboardEvent, box: HTMLElement | null) {
  if (e.key !== 'Tab') return;
  const list = [...(box?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]') || [])];
  const first = list[0],
    last = list.at(-1);
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first?.focus();
  }
}
export function Dialog({ title, subtitle, children, onClose, wide = false }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea,button');
    first?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
      }
      keepTabInside(e, el);
    };
    document.addEventListener('keydown', handler);
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener('keydown', handler);
    };
  }, []);
  return (
    <div className="modal-layer">
      <div className="modal-scrim" onClick={onClose} />
      <section ref={ref} className={`modal-box ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-heading">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="form-subtitle">{subtitle}</p>}
          </div>
          <button className="icon-btn" aria-label="关闭" onClick={onClose}>
            <X size={21} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
