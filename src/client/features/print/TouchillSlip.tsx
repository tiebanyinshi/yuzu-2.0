// 汤崎极简高定风（TOUCHILL Style A）全店共用打印票据组件库：
// 100% 纯黑白热敏/激光打印友好，内置 print-color-adjust: exact 确保黑底反白胶囊、全宽黑顶横幅与 45° 斜纹在浏览器的打印输出中完整保留。

import type { ReactNode } from 'react';
import { INSTANCE_LABELS } from '@shared/instance';
import { useSession } from '../../lib/session';
import { cn } from '../../lib/utils';

const EXACT = '[print-color-adjust:exact] [-webkit-print-color-adjust:exact]';

/** 按门店时区取 HH:mm（显式传 timeZone，不依赖设备本地时区） */
export function slipTimeOnly(iso: string, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${parts.hour}:${parts.minute}`;
}

/** 45° 建筑感细斜纹提醒带（用于排队凭条、预结单、预付确认单、留夜确认单等非最终结算凭证） */
export function TouchillStripeBanner({ left, right }: { left: string; right?: string }) {
  return (
    <div className="mb-2.5">
      <div
        className={cn('mb-1.5 h-[5px] rounded-[2px]', EXACT)}
        style={{ background: 'repeating-linear-gradient(-45deg, currentColor 0, currentColor 3.5px, transparent 3.5px, transparent 7px)' }}
        aria-hidden
      />
      <div className="flex items-center justify-between gap-2 border-b border-dashed border-black pb-1.5 text-[10.5px] font-bold tracking-[0.02em]">
        <span className="min-w-0 truncate">{left}</span>
        {right && <span className="shrink-0 font-mono text-[10px] tracking-[0.08em]">{right}</span>}
      </div>
    </div>
  );
}

/** 全宽圆角黑顶横幅（用于排房到号领位单、退款单等强视觉提醒联，与厨房退菜/加急单家族一致） */
export function TouchillDarkBanner({ title, code, testId }: { title: string; code?: string; testId?: string }) {
  return (
    <div className={cn('mb-2.5 flex items-center justify-between gap-2 rounded-[6px] bg-black px-3 py-2 text-white', EXACT)} data-testid={testId}>
      <span className="text-[14px] font-extrabold tracking-[0.12em]">{title}</span>
      {code && <span className="font-mono text-[10px] font-bold tracking-[0.14em] opacity-90">{code}</span>}
    </div>
  );
}

/** 品牌页眉：左侧 TOUCHILL + 门店名，右侧黑底或白底细框圆角胶囊；非正式服显眼标出实例 */
export function TouchillBrandHead({ pill, pillVariant = 'dark', subtitle }: { pill: string; pillVariant?: 'dark' | 'outline'; subtitle?: string }) {
  const session = useSession();
  return (
    <header className="mb-2.5">
      <div className="flex items-center justify-between gap-2 border-b-[1.5px] border-black pb-2.5">
        <div className="min-w-0">
          <p className="text-[12.5px] leading-[1.1] font-extrabold tracking-[0.22em]">TOUCHILL</p>
          <p className="mt-0.5 truncate text-[10px] font-semibold tracking-[0.1em]">{subtitle ?? session.storeName}</p>
        </div>
        <span
          className={cn(
            'shrink-0 rounded-[5px] text-[11px] font-bold tracking-[0.08em] whitespace-nowrap',
            EXACT,
            pillVariant === 'dark' ? 'bg-black px-2.5 py-1 text-white' : 'border-[1.5px] border-black px-2 py-0.5 text-black',
          )}
        >
          {pill}
        </span>
      </div>
      {session.instance !== 'prod' && (
        <p className="mt-1.5 border-2 border-black py-0.5 text-center text-[12px] font-bold" data-testid="print-instance">
          {INSTANCE_LABELS[session.instance] ?? INSTANCE_LABELS.unset}
        </p>
      )}
    </header>
  );
}

/** 黄金核心主角区：左侧超大编号/房号/排位，右侧次核心信息（如手牌号/开房时刻） */
export function TouchillHero({
  leftKicker,
  leftMain,
  leftSub,
  rightKicker,
  rightMain,
  rightSub,
  compact,
}: {
  leftKicker?: string;
  leftMain: ReactNode;
  leftSub?: ReactNode;
  rightKicker?: string;
  rightMain?: ReactNode;
  rightSub?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cn('flex items-end justify-between gap-2 border-b border-black', compact ? 'pt-1 pb-2.5' : 'py-2.5')}>
      <div className="min-w-0">
        {leftKicker && <p className="mb-1 text-[10px] font-bold tracking-[0.1em] uppercase">{leftKicker}</p>}
        <p className="num text-[28px] leading-none font-extrabold tracking-[-0.02em]">{leftMain}</p>
        {leftSub && <div className="mt-1.5 text-[10.5px] font-semibold">{leftSub}</div>}
      </div>
      {(rightMain !== undefined || rightSub !== undefined) && (
        <div className="shrink-0 text-right">
          {rightKicker && <p className="mb-1 text-[10px] font-bold tracking-[0.1em] uppercase">{rightKicker}</p>}
          {rightMain !== undefined && <p className="num text-[16px] leading-[1.15] font-extrabold">{rightMain}</p>}
          {rightSub && <div className="mt-1 text-[10.5px] font-semibold">{rightSub}</div>}
        </div>
      )}
    </div>
  );
}

/** 居中超大数字主角块（用于结账单实付、退款合计等） */
export function TouchillCenterHero({ kicker, main, sub }: { kicker: string; main: ReactNode; sub?: ReactNode }) {
  return (
    <div className="border-b border-black py-3 text-center">
      <p className="mb-1 text-[10px] font-bold tracking-[0.12em] uppercase">{kicker}</p>
      <p className="num text-[32px] leading-[1.05] font-extrabold tracking-[-0.02em]">{main}</p>
      {sub && <div className="mt-1.5 text-[11px] font-semibold">{sub}</div>}
    </div>
  );
}

/** A4 极简高定双线页眉（用于财务日结、客服差评/客诉台账、收银快捷键卡等） */
export function TouchillA4Head({ title, pill, subtitle, rightMeta }: { title: string; pill: string; subtitle?: ReactNode; rightMeta?: ReactNode }) {
  const session = useSession();
  return (
    <header className="mb-4">
      <div className="flex items-end justify-between gap-4 border-b-2 border-black pb-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-extrabold tracking-[0.22em]">TOUCHILL</span>
            <span className="text-[11px] font-semibold text-black/70">· {session.storeName}</span>
          </div>
          <h1 className="mt-1 text-[20px] leading-tight font-extrabold tracking-[0.04em]">{title}</h1>
          {subtitle && <div className="mt-1 text-[11px] text-black/75">{subtitle}</div>}
        </div>
        <div className="shrink-0 text-right">
          <span className={cn('inline-block rounded-[5px] bg-black px-3 py-1 text-[11px] font-bold tracking-[0.1em] text-white', EXACT)}>{pill}</span>
          {rightMeta && <div className="mt-1.5 text-[11px] text-black/75">{rightMeta}</div>}
        </div>
      </div>
      {session.instance !== 'prod' && (
        <p className="mt-2 border-2 border-black py-0.5 text-center text-[12px] font-bold" data-testid="print-instance">
          {INSTANCE_LABELS[session.instance] ?? INSTANCE_LABELS.unset}
        </p>
      )}
    </header>
  );
}

/** 微标签胶囊：黑底反白（点钟 / VIP 优先 / 赠 / 过夜）或白底细框（轮钟 / 候排待派） */
export function TouchillChip({ children, variant = 'dark', className }: { children: ReactNode; variant?: 'dark' | 'outline'; className?: string }) {
  return (
    <span
      className={cn(
        'mr-1 inline-block rounded-[3px] align-[1px] text-[10px] leading-[1.25] font-bold whitespace-nowrap',
        EXACT,
        variant === 'dark' ? 'bg-black px-1.5 py-[1px] text-white' : 'border border-black px-1.5 py-0 text-black',
        className,
      )}
    >
      {children}
    </span>
  );
}

/** 瑞士信息行（单行左右两端对齐，杜绝长项目名折成孤字） */
export function TouchillMetaList({ rows }: { rows: { left: ReactNode; right?: ReactNode }[] }) {
  return (
    <div className="space-y-1 border-b border-black py-2 text-[11px] leading-[1.45]">
      {rows.map((r, idx) => (
        <div key={idx} className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 break-all">{r.left}</span>
          {r.right !== undefined && <span className="num shrink-0 text-right">{r.right}</span>}
        </div>
      ))}
    </div>
  );
}

/** 信息行里的一格「名字 值」（值加粗）；mono 是单号，num 是时间、日期、金额。名字以「：」结尾的后面不空格 */
export const pair = (label: string, value: ReactNode, kind?: 'mono' | 'num') => (
  <>
    {label.endsWith('：') ? label : `${label} `}
    <b className={kind === 'mono' ? 'font-mono' : kind}>{value}</b>
  </>
);

/** 小节标题行 */
export function TouchillSectionTitle({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <div className="mt-2.5 mb-1 flex items-center justify-between gap-2 text-[10px] font-extrabold tracking-[0.1em] uppercase">
      <span>{left}</span>
      {right !== undefined && <span className="num font-bold">{right}</span>}
    </div>
  );
}

/** 左竖线高定备注 / 须知 / 会员卡 */
export function TouchillCallout({ title, children, testId }: { title?: string; children: ReactNode; testId?: string }) {
  return (
    <div className={cn('my-2.5 border-l-[3.5px] border-black py-1 pl-2.5 text-[11px] leading-[1.5]', EXACT)} data-testid={testId}>
      {title && <p className="mb-0.5 text-[10px] font-extrabold tracking-[0.08em] uppercase">{title}</p>}
      <div>{children}</div>
    </div>
  );
}

/** 紧凑单行签字栏（省热敏纸） */
export function TouchillSignRow({ label, name }: { label: string; name?: string | null }) {
  return (
    <div className="mt-2.5 flex items-end gap-2">
      <span className="shrink-0 text-[11px] font-bold">
        {label}
        {name ? `（${name}）` : ''}
      </span>
      <div className="h-5 flex-1 border-b border-black" />
    </div>
  );
}

/** 票据底栏（单号 + 出单时刻） */
export function TouchillFoot({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <footer className="mt-2.5 flex items-baseline justify-between gap-2 border-t border-black pt-1.5 text-[10px]">
      <span className="min-w-0 truncate font-mono">{left}</span>
      <span className="num shrink-0 text-right">{right}</span>
    </footer>
  );
}
