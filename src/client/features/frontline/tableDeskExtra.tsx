/**
 * 8.3.25 桌台新版照旧版补的右栏几块（docs/FRONTLINE_TABLES.md 第 7 节）：挂账中的单、点菜单小票、拼台的几张单。
 * 只管显示；点一下等于选它（动作都在 TableDeskPage、tableDeskMore 里，按键做）。不弹窗：小票放在右栏，Esc 关掉。
 */
import { useState } from 'react';
import { formatYuan } from '@shared/money';
import { cn, formatDateTime } from '../../lib/utils';
import { ReceiptBody, useDiningReceipt } from '../dining/ReceiptDialog';
import type { ParkedBill, sameTableBills } from './tableDeskBills';

const box = 'rounded-[14px] border border-line bg-card px-4 py-3';
const chip = 'tap relative h-8 rounded-full border px-2.5 text-[12.5px] font-semibold';

/** 挂账中：转了挂账、包房结了单、还没结账的单（桌台已经空出来）；点一张看明细，F8 结账、返台；结单的标「已结单」（餐厅第 4 批） */
export function ParkedBox({ list, cur, onPick }: { list: readonly ParkedBill[]; cur: number | null; onPick: (id: number) => void }) {
  if (!list.length) return null;
  return (
    <div className={box} data-testid="tables-parked">
      <h2 className="text-[13px] font-bold">
        挂账中 · {list.length} 张 <span className="font-normal text-ink-3">桌台已空出来；点一张看明细，F8 结账</span>
      </h2>
      <ul className="mt-1 grid grid-cols-1 gap-0.5">
        {list.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onPick(p.id)}
              className={cn('tap relative flex w-full items-baseline gap-2 rounded-[8px] px-1.5 py-1 text-left text-[12.5px]', p.id === cur ? 'bg-yuzu-soft/40' : 'hover:bg-paper-2')}
              data-testid={`tables-parked-${p.sessionNo}`}
            >
              <b className="num shrink-0">桌 {p.tableName}</b>
              {p.parkKind === 'close' && (
                <span className="shrink-0 rounded-full bg-ember-soft px-1.5 text-[12px] font-semibold text-ember-deep" data-testid={`tables-parked-closed-${p.sessionNo}`}>
                  已结单
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-ink-3">
                {p.memberName ?? (p.guestLabel || '散客')} · {formatDateTime(p.parkedAt)} {p.parkedByName}
                {p.parkKind === 'close' ? '结单' : `：${p.reason}`}
              </span>
              <b className="num shrink-0">{formatYuan(p.amount)}</b>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 点菜单小票（柚子的那一张：抬头、上菜进度、按每次下单分段、单价 × 份数、出品章），10 秒刷新一次 */
export function ReceiptBox({ sessionId, title, onClose }: { sessionId: number; title: string; onClose: () => void }) {
  const q = useDiningReceipt({ session: sessionId });
  const [onlyWaiting, setOnlyWaiting] = useState(false);
  return (
    <div className={box} data-testid="tables-receipt">
      <div className="flex flex-wrap items-center gap-1.5">
        <h2 className="min-w-0 flex-1 text-[13px] font-bold">点菜单 · {title}</h2>
        <button type="button" onClick={() => setOnlyWaiting((v) => !v)} className={cn(chip, onlyWaiting ? 'border-pine bg-pine-tint' : 'border-line')} aria-pressed={onlyWaiting}>
          只看没上的
        </button>
        <button type="button" onClick={onClose} className={cn(chip, 'border-line text-ink-2')}>
          Esc 关掉
        </button>
      </div>
      <div className="mt-2">
        <ReceiptBody q={q} onlyWaiting={onlyWaiting} />
      </div>
    </div>
  );
}

/** 拼台：同一张桌上的几张单，点一张换过去（各点各的、各结各的） */
export function BillChips({ bills, cur, onPick }: { bills: ReturnType<typeof sameTableBills>; cur: number | null; onPick: (b: ReturnType<typeof sameTableBills>[number]) => void }) {
  if (bills.length < 2) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="tables-bills">
      <span className="text-[12px] text-ink-3">拼台 {bills.length} 张单：</span>
      {bills.map((b) => (
        <button
          key={b.id}
          type="button"
          onClick={() => onPick(b)}
          aria-pressed={b.id === cur}
          className={cn(chip, b.id === cur ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2')}
          data-testid={`tables-bill-${b.sessionNo}`}
        >
          {b.label} · {formatYuan(b.amount)}
        </button>
      ))}
    </div>
  );
}
