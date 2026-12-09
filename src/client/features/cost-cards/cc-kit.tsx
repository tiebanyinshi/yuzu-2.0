// 成本卡系统（店主 2026-12-09 的样稿，docs/COST_CARDS.md 第 10 节）的页面小部件：图标、弹窗、提示条、时间与金额的写法、
// 导出表格、打印、转交。样式都在 cost-cards.css（限定在 .cc-app 下），照样稿原样；弹窗与表格是样稿自己的（不用公共的 Dialog / DataTable）。

import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { describeDate } from '@shared/labels';
import { COST_BOARD_LABELS, milliText, yuanText, type CostBoard, type CostCard, type CostCardLine } from '@shared/cost-cards';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useSession } from '../../lib/session';
import { cn, downloadBlob, uuid } from '../../lib/utils';

// ───────────────────────── 图标（照样稿的线条图标） ─────────────────────────

const ICONS = {
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m4 12.5 5.5 5.5L20 6" />,
  trash: <path d="M4 7h16M9 7V4.5h6V7M6.5 7l.9 13h9.2l.9-13" />,
  edit: (
    <>
      <path d="M4 20h4L20 8l-4-4L4 16Z" />
      <path d="m14.5 5.5 4 4" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="m3.5 7 8.5 6 8.5-6" />
    </>
  ),
  wechat: (
    <>
      <path d="M9.2 4.5c-3.4 0-6.2 2.3-6.2 5.1 0 1.6.9 3 2.3 4l-.6 2 2.2-1.1c.7.2 1.5.3 2.3.3" />
      <path d="M21 13.4c0-2.4-2.3-4.3-5.2-4.3s-5.2 1.9-5.2 4.3 2.3 4.3 5.2 4.3c.7 0 1.3-.1 1.9-.3l1.9.9-.5-1.7c1.2-.8 1.9-2 1.9-3.2Z" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="m7.5 11.5 4.5 4.5 4.5-4.5" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  print: (
    <>
      <path d="M7 9V4h10v5" />
      <rect x="4" y="9" width="16" height="7" rx="2" />
      <path d="M7 16h10v4H7Z" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  arrow: <path d="m9 6 6 6-6 6" />,
  send: (
    <>
      <path d="M21 3 10.5 13.5" />
      <path d="M21 3 14 21l-3.5-7.5L3 10Z" />
    </>
  ),
  tag: (
    <>
      <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0l-7.2-7.2a2 2 0 0 1-.6-1.4V4.6a1.6 1.6 0 0 1 1.6-1.6h7.4a2 2 0 0 1 1.4.6l7.2 7.2a2 2 0 0 1 0 2.8Z" />
      <circle cx="7.8" cy="7.8" r="1.3" />
    </>
  ),
  trend: (
    <>
      <path d="M3 17l6-6 4 4 8-8" />
      <path d="M15 7h6v6" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.6v.1" />
    </>
  ),
  list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />,
  card: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M3 9h18M8 4v5" />
    </>
  ),
  warn: (
    <>
      <path d="M12 4.5 21 19H3Z" />
      <path d="M12 10v4M12 16.6v.1" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.6" />
      <path d="M4.5 20c1.2-3.6 4-5.2 7.5-5.2s6.3 1.6 7.5 5.2" />
    </>
  ),
  logout: (
    <>
      <path d="M9 4.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5H9" />
      <path d="M14 8l4 4-4 4" />
      <path d="M18 12H9" />
    </>
  ),
  chart: (
    <>
      <path d="M4 20V4" />
      <path d="M4 20h16" />
      <path d="m7 15 4-5 3 3 5-7" />
    </>
  ),
  bill: (
    <>
      <path d="M4 5h16v14H4z" />
      <path d="M8 9h8M8 13h5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  home: (
    <>
      <path d="M4 11.5 12 5l8 6.5" />
      <path d="M6 10v9h12v-9" />
    </>
  ),
  brand: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="3" />
      <path d="M8 7.5h8" />
      <path d="M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01" />
    </>
  ),
} as const;
export type IconName = keyof typeof ICONS;

/** 样稿的线条图标；装饰用，读屏跳过 */
export function Ic({ n, w = 1.8, className }: { n: IconName; w?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {ICONS[n]}
    </svg>
  );
}

/** 四个板块的图标（样稿的 DICON） */
const BOARD_ICONS: Record<CostBoard, ReactNode> = {
  dining: (
    <>
      <path d="M3 11h18c0 4.4-4 8-9 8s-9-3.6-9-8Z" />
      <path d="M8 7.5c0-1.2.9-1.6.9-2.8M12 7.5c0-1.2.9-1.6.9-2.8M16 7.5c0-1.2.9-1.6.9-2.8" />
    </>
  ),
  ent: (
    <>
      <path d="M4 8h12v5.5A5.5 5.5 0 0 1 10.5 19h-1A5.5 5.5 0 0 1 4 13.5Z" />
      <path d="M16 9.5h2.2a2.5 2.5 0 0 1 0 5H16" />
    </>
  ),
  kangmei: (
    <>
      <path d="M12 3.2s6.2 6.6 6.2 10.6A6.2 6.2 0 0 1 5.8 13.8C5.8 9.8 12 3.2 12 3.2Z" />
      <path d="M9.5 14.2a2.4 2.4 0 0 0 2.4 2.4" />
    </>
  ),
  daily: (
    <>
      <path d="M9.5 3h5v3.2l1.8 3a3 3 0 0 1 .4 1.5v7.7a2 2 0 0 1-2 2h-5.4a2 2 0 0 1-2-2v-7.7a3 3 0 0 1 .4-1.5l1.8-3Z" />
      <path d="M8.5 12.5h7" />
    </>
  ),
};

export function BoardIc({ board }: { board: CostBoard }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {BOARD_ICONS[board]}
    </svg>
  );
}

/** 板块的颜色（cost-cards.css 的 bc-*：--c / --c-soft / --dc / --dc-soft / 头像底色）；全公司是 all，只管换价的是 price */
export const boardCls = (board: CostBoard | 'all' | 'price') => `bc-${board}`;

/** 板块的标签（样稿的 cat-pill） */
export function BoardPill({ board }: { board: CostBoard }) {
  return <span className={cn('cat-pill', boardCls(board))}>{COST_BOARD_LABELS[board]}</span>;
}

// ───────────────────────── 时间与日期（门店时区） ─────────────────────────

export interface CcFmt {
  /** 09:05 */
  time: (iso: string) => string;
  /** 12-09 09:05 */
  short: (iso: string) => string;
  /** 2026-12-09 09:05 */
  full: (iso: string) => string;
}

export function useFmt(): CcFmt {
  const timeZone = useSession().timezone;
  return useMemo(() => {
    const f = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
    const parts = (iso: string) => {
      const o: Record<string, string> = {};
      for (const p of f.formatToParts(new Date(iso))) o[p.type] = p.value;
      return o;
    };
    return {
      time: (iso) => {
        const p = parts(iso);
        return `${p.hour}:${p.minute}`;
      },
      short: (iso) => {
        const p = parts(iso);
        return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
      },
      full: (iso) => {
        const p = parts(iso);
        return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
      },
    };
  }, [timeZone]);
}

/** 营业日 "2026-12-09" → 12/09（曲线的横轴） */
export const dayLabel = (date: string) => `${date.slice(5, 7)}/${date.slice(8, 10)}`;
/** 营业日 → { md: 12月9日, weekday: 周三, full: 2026年12月9日 } */
export const dayText = describeDate;

/** 金额（分）→ ¥60.00 */
export const yuan = (cents: number) => `¥${yuanText(cents)}`;

/** 一行的用量：500克 */
export const lineQty = (l: CostCardLine) => `${milliText(l.qtyMilli)}${l.qtyUnit}`;

// ───────────────────────── 导出表格（CSV） ─────────────────────────

type Cell = string | number;

/** 一格：逗号、引号、换行按 CSV 规则包起来；= + - @ 开头的文字前面加 '，免得表格软件当成公式（数字照原样） */
function csvCell(v: Cell): string {
  if (typeof v === 'number') return String(v);
  const safe = /^[=+\-@]/.test(v) && !/^-?\d+(?:\.\d+)?%?$/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** 存一份 CSV（带 BOM，Excel 打开中文不乱码）；文件名里不能用的字符换成 _ */
export function downloadCsv(name: string, rows: Cell[][]) {
  const text = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  downloadBlob(new Blob([text], { type: 'text/csv;charset=utf-8' }), name.replace(/[\\/:*?"<>|]/g, '_'));
}

// ───────────────────────── 弹窗、提示条、打印（整页一份） ─────────────────────────

export type ToastTone = 'ok' | 'info';

interface Host {
  toast: (msg: string, tone?: ToastTone) => void;
  open: (node: ReactNode) => void;
  close: () => void;
  print: (node: ReactNode) => void;
}

const HostContext = createContext<Host | null>(null);

export function useHost(): Host {
  const host = useContext(HostContext);
  if (!host) throw new Error('useHost 要在 CcHost 里用');
  return host;
}

interface ToastItem {
  id: number;
  msg: string;
  tone: ToastTone;
  out: boolean;
}

/** 整页的弹窗、提示条与打印区（样稿的 #modalRoot / #toastRoot / #printArea） */
export function CcHost({ children }: { children: ReactNode }) {
  const [modal, setModal] = useState<{ node: ReactNode; n: number } | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [printing, setPrinting] = useState<{ node: ReactNode; n: number } | null>(null);
  const seq = useRef(0);
  const back = useRef<HTMLElement | null>(null);

  const host = useMemo<Host>(
    () => ({
      toast: (msg, tone = 'info') => {
        const id = ++seq.current;
        setToasts((list) => [...list, { id, msg, tone, out: false }]);
        window.setTimeout(() => {
          setToasts((list) => list.map((t) => (t.id === id ? { ...t, out: true } : t)));
          window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), 240);
        }, 2800);
      },
      open: (node) => {
        if (!back.current && document.activeElement instanceof HTMLElement) back.current = document.activeElement;
        setModal({ node, n: ++seq.current });
      },
      close: () => {
        setModal(null);
        back.current?.focus({ preventScroll: true });
        back.current = null;
      },
      print: (node) => setPrinting({ node, n: ++seq.current }),
    }),
    [],
  );

  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') host.close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [modal, host]);

  useEffect(() => {
    if (!printing) return;
    const t = window.setTimeout(() => window.print(), 60);
    return () => window.clearTimeout(t);
  }, [printing]);

  return (
    <HostContext.Provider value={host}>
      {children}
      {/* 样稿的 #modalRoot 本身也是一层遮罩，弹窗再带一层（照原样） */}
      <div className={cn('modal-backdrop cc-modal-root', modal && 'on')}>{modal ? <Fragment key={modal.n}>{modal.node}</Fragment> : null}</div>
      <div className="cc-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={cn('toast', t.tone, t.out && 'out')}>
            {t.tone === 'ok' ? <Ic n="check" w={2.6} /> : <Ic n="info" w={1.9} />}
            <span>{t.msg}</span>
          </div>
        ))}
      </div>
      <div className="cc-print">{printing?.node}</div>
    </HostContext.Provider>
  );
}

/** 样稿的弹窗：遮罩、头（图标、标题、副标题、关闭）、内容；点遮罩或按 Esc 关 */
export function Modal({
  size,
  width,
  badge,
  title,
  sub,
  children,
  testId,
}: {
  size?: 'wide' | 'xwide';
  width?: number;
  badge: IconName;
  title: string;
  sub?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  const host = useHost();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <div
      className="modal-backdrop on"
      onClick={(e) => {
        if (e.target === e.currentTarget) host.close();
      }}
    >
      <div ref={ref} tabIndex={-1} className={cn('modal', size)} style={width ? { width: `min(${width}px, 100%)` } : undefined} role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
        <div className="modal-head">
          <div className="modal-badge">
            <Ic n={badge} w={badge === 'check' ? 2.4 : 1.8} />
          </div>
          <div>
            <h2>{title}</h2>
            {sub ? <p>{sub}</p> : null}
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={host.close}>
            <Ic n="close" w={2.2} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

/** 样稿的确认框（删除、清空、切换板块） */
export function ConfirmModal({ title, text, okText, onOk }: { title: string; text: string; okText: string; onOk: () => void }) {
  const host = useHost();
  return (
    <Modal width={420} badge="info" title={title} testId="cc-confirm">
      <p className="cc-confirm-text">{text}</p>
      <div className="confirm-actions">
        <button type="button" className="btn ghost" onClick={host.close}>
          取消
        </button>
        <button
          type="button"
          className="btn primary"
          data-testid="cc-confirm-ok"
          onClick={() => {
            host.close();
            onOk();
          }}
        >
          {okText}
        </button>
      </div>
    </Modal>
  );
}

/** 样稿的「成本明细」表：原料 / 用量 / 折算单价 / 小计 */
export function LinesTable({ lines }: { lines: readonly CostCardLine[] }) {
  return (
    <table className="dtable">
      <thead>
        <tr>
          <th>原料</th>
          <th className="r">用量</th>
          <th className="r">折算单价</th>
          <th className="r">小计</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => (
          <tr key={i}>
            <td className="nm">
              {l.name}
              {l.deleted ? <span className="cc-gone">已删除</span> : null}
            </td>
            <td className="r num">{lineQty(l)}</td>
            <td className="r num cc-ink3">{yuanText(l.refCents)}</td>
            <td className="r num cc-strong">{yuan(l.subCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 样稿的「明细」折叠块；asDetails 是「成本卡已生成」里那一种（折叠块本身带框，展开时箭头转向），其余的外面多包一层 */
export function DetailBox({
  title,
  count,
  children,
  maxHeight,
  asDetails,
  className,
}: {
  title: string;
  count: string;
  children: ReactNode;
  maxHeight?: number;
  asDetails?: boolean;
  className?: string;
}) {
  const inner = (
    <>
      <summary>
        {title}
        <span className="cnt">{count}</span>
        <span className="arw">
          <Ic n="arrow" w={2.2} />
        </span>
      </summary>
      <div className="detail-scroll" style={maxHeight ? { maxHeight } : undefined}>
        {children}
      </div>
    </>
  );
  if (asDetails)
    return (
      <details className={cn('detail-box', className)} open>
        {inner}
      </details>
    );
  return (
    <div className={cn('detail-box', className)}>
      <details open>{inner}</details>
    </div>
  );
}

// ───────────────────────── 打印（样稿的 print-doc） ─────────────────────────

/** 成本卡的打印纸样 */
export function CardPrint({ card, fmt }: { card: CostCard; fmt: CcFmt }) {
  return (
    <div className="print-doc">
      <h1>成本卡</h1>
      <div className="pm">
        品名：{card.name} ｜ 板块：{COST_BOARD_LABELS[card.board]} ｜ 经办人：{card.createdBy} ｜ 建单：{fmt.full(card.createdAt)} ｜ 共 {card.lines.length} 项
      </div>
      <table>
        <thead>
          <tr>
            <th className="cc-print-no">#</th>
            <th>原料</th>
            <th className="r">用量</th>
            <th className="r">折算单价</th>
            <th className="r">小计</th>
          </tr>
        </thead>
        <tbody>
          {card.lines.map((l, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{l.name}</td>
              <td className="r">{lineQty(l)}</td>
              <td className="r">
                {yuanText(l.refCents)} 元/{l.refUnit}
              </td>
              <td className="r">{yuanText(l.subCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="pt">
        <span>成本合计</span>
        <span>{yuan(card.totalCents)}</span>
      </div>
      <div className="pf">本表由「成本卡系统」生成 · 价格由供应链统一维护，改价后自动重算</div>
    </div>
  );
}

/** 一张成本卡导出成表格（样稿的 exportCSV） */
export function exportCardCsv(card: CostCard, fmt: CcFmt) {
  const rows: Cell[][] = [
    ['成本卡'],
    ['品名', card.name],
    ['板块', COST_BOARD_LABELS[card.board]],
    ['经办人', card.createdBy],
    ['建单时间', fmt.full(card.createdAt)],
    ['成本合计', `${yuanText(card.totalCents)} 元`],
    [],
    ['序号', '原料', '用量', '单位', '折算单价(元)', '单价口径', '小计(元)'],
    ...card.lines.map((l, i) => [i + 1, l.name, milliText(l.qtyMilli), l.qtyUnit, yuanText(l.refCents), `元/${l.refUnit}`, yuanText(l.subCents)]),
    [],
    ['', '', '', '', '', '合计', yuanText(card.totalCents)],
  ];
  downloadCsv(`成本卡_${card.name}_${card.businessDate}.csv`, rows);
}

// ───────────────────────── 转交（发到邮箱 / 转发到微信） ─────────────────────────

export type SendChannel = 'mail' | 'wx';
export const CHANNEL_LABELS: Record<SendChannel, string> = { mail: '邮箱', wx: '微信' };

/** 一张成本卡写成一段文字（邮件正文、微信粘贴） */
export function cardText(card: CostCard, fmt: CcFmt): { subject: string; body: string } {
  const lines = card.lines.map((l, i) => `${i + 1}. ${l.name} ${lineQty(l)} ${yuan(l.subCents)}`);
  return {
    subject: `成本卡｜${card.name}`,
    body: [`成本卡｜${card.name}`, `板块：${COST_BOARD_LABELS[card.board]} ｜ 经办人：${card.createdBy} ｜ 建单：${fmt.full(card.createdAt)}`, ...lines, `成本合计：${yuan(card.totalCents)}`].join(
      '\n',
    ),
  };
}

/** 复制一段文字：先用剪贴板接口，不行（局域网 http 打开时没有）再用旧办法 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/**
 * 转交：系统不直接发邮件、发微信（没有接邮件与企业微信，PENDING_DECISIONS CC20）。
 * 发到邮箱 = 打开邮件、内容填好（收件人写的是邮箱时直接填上）；转发到微信 = 复制内容，到微信里粘贴。做完记一条转交（谁、发给谁、哪种方式）。
 */
export async function deliver(channel: SendChannel, recipient: string, text: { subject: string; body: string }): Promise<boolean> {
  if (channel === 'mail') {
    const to = /^[^\s@]+@[^\s@]+$/.test(recipient) ? encodeURIComponent(recipient) : '';
    const a = document.createElement('a');
    a.href = `mailto:${to}?subject=${encodeURIComponent(text.subject)}&body=${encodeURIComponent(text.body)}`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  }
  return copyText(text.body);
}

/** 记一条转交（带操作编号，同一编号重发不会多记）；记不上只提示，不影响已经打开的邮件或复制好的内容 */
export async function recordSend(target: { cardId: number } | { issueId: number }, channel: SendChannel, recipient: string): Promise<string | null> {
  try {
    await api.post('/api/erp/cost-cards/sends', { clientKey: uuid(), ...target, channel, recipient });
    return null;
  } catch (e) {
    return e instanceof UncertainError ? '转交记录还不确定记上没有，可以稍后在历史记录里看「已发送」' : `转交记录没记上：${errorMessage(e)}`;
  }
}

/** 样稿的「转交」块：收件人、发送到邮箱、转发到微信 */
export function SendBlock({
  title,
  hint,
  initial,
  busy,
  onSend,
}: {
  title: string;
  hint: string;
  initial: string;
  busy: SendChannel | null;
  onSend: (channel: SendChannel, recipient: string) => void;
}) {
  const [to, setTo] = useState(initial);
  return (
    <div className="send-block">
      <h4>
        <Ic n="send" />
        {title}
      </h4>
      <p className="hint">{hint}</p>
      <SendButtons to={to} setTo={setTo} busy={busy} onSend={onSend} />
    </div>
  );
}

/** 收件人与两个发送按钮（转交块与「转交成本卡」弹窗共用） */
export function SendButtons({
  to,
  setTo,
  busy,
  onSend,
  first,
}: {
  to: string;
  setTo: (v: string) => void;
  busy: SendChannel | null;
  onSend: (channel: SendChannel, recipient: string) => void;
  first?: boolean;
}) {
  return (
    <>
      <div className={cn('send-row', first && 'cc-first')}>
        <label htmlFor="cc-send-to">收件人</label>
        <input id="cc-send-to" value={to} maxLength={40} placeholder="姓名或邮箱" onChange={(e) => setTo(e.target.value)} data-testid="cc-send-to" />
      </div>
      <div className="send-actions">
        {(['mail', 'wx'] as const).map((c) => (
          <button key={c} type="button" className={cn('btn send', c)} disabled={busy !== null} onClick={() => onSend(c, to.trim())} data-testid={`cc-send-${c}`}>
            <span className="ico">
              <Ic n={c === 'mail' ? 'mail' : 'wechat'} />
            </span>
            <span className="tx">
              <b>{busy === c ? (c === 'mail' ? '发送中…' : '转发中…') : c === 'mail' ? '发送到邮箱' : '转发到微信'}</b>
              <i>{c === 'mail' ? '打开邮件，内容已填好' : '复制内容，到微信粘贴'}</i>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

/** 发完以后的成功面板（样稿的 send-success） */
export function SendSuccess({ channel, to, lead, meta, children }: { channel: SendChannel; to: string; lead: ReactNode; meta?: { k: string; v: string }[]; children: ReactNode }) {
  return (
    <div className="send-success" data-testid="cc-send-success">
      <div className="tick-circle">
        <Ic n="check" w={2.6} />
      </div>
      <h3>
        {channel === 'mail' ? '已打开邮件' : '已复制内容'} · 发给 {to}
      </h3>
      <p>{lead}</p>
      {meta ? (
        <div className="success-meta">
          {meta.map((m) => (
            <div key={m.k}>
              <div className="k">{m.k}</div>
              <div className="v">{m.v}</div>
            </div>
          ))}
        </div>
      ) : null}
      <div className={cn('success-actions', !meta && 'cc-gap')}>{children}</div>
    </div>
  );
}
