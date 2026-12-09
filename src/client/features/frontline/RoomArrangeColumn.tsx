/**
 * 第二份文档 P03 需求 1（店主 2026-12-09，docs/CRM_ROOM_FLOW.md 第 15 节）：「项目安排」的一列 = 一位客人。
 * 从上到下：手牌（带出姓名）、房间、项目（选档）、人数、技师、过夜；核对不过的这一列描红、写原因。
 * 鼠标移上去、焦点在这一列里时边框加深（看得出正在填哪一位）。
 */
import { Copy, Trash2, X } from 'lucide-react';
import type { PriceTier } from '@shared/catalog';
import type { BoardTechnician } from '@shared/clockroom';
import { asksOvernight, type RoomCard } from '@shared/room-center';
import type { TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { IconButton, Input, Segmented, Select } from '../../components/ui';
import { composing } from '../../lib/keymap';
import { cn } from '../../lib/utils';
import type { ArrangeRow } from './roomArrangeModel';
import { pickedText } from './roomArrangePickers';
import { canDo, isDual, roomName, techLabel, tierAsked, tierLabel } from './roomDeskModel';
import { notIdleText } from './roomDeskCrm';

export interface ArrangeColumnProps {
  n: number;
  row: ArrangeRow;
  item: ServiceItem | null;
  room: RoomCard | null;
  /** 这一批排在同一间房的位数（含这一位） */
  party: number;
  techs: readonly BoardTechnician[];
  rules: TechnicianRules | undefined;
  designatedIdleOnly: boolean;
  problem: string | null;
  canCopy: boolean;
  onTag: (tag: string) => void;
  onLookup: () => void;
  onRoom: () => void;
  onClearRoom: () => void;
  onItem: () => void;
  onClearItem: () => void;
  onTier: (tier: PriceTier) => void;
  onTech: (id: number | null) => void;
  onNight: (on: boolean) => void;
  onCopy: () => void;
  onDelete: () => void;
}

const label = 'mb-1 block text-[12px] font-semibold text-ink-3';
const pickBox = (empty: boolean) =>
  cn(
    'tap relative flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md border px-3 py-1.5 text-left text-[13.5px] transition-colors duration-150',
    empty ? 'border-dashed border-line-strong text-ink-3 hover:border-pine hover:text-ink' : 'border-line bg-card text-ink hover:border-pine',
  );

export function ArrangeColumn(p: ArrangeColumnProps) {
  const { n, row: r, item, room } = p;
  const night = room ? asksOvernight(room.kind, room.businessType) : false;
  const tiers = item && tierAsked(item, p.rules) ? (isDual(item) ? [...item.prices].sort((a, b) => Number(b.tier === 'professional') - Number(a.tier === 'professional')) : item.prices) : null;
  const tier = item && tiers ? (r.tier ?? (isDual(item) ? 'professional' : tiers[0]!.tier)) : null;
  const options = p.techs.filter(canDo(item, p.rules, item && isDual(item) && r.tier ? r.tier : null));
  return (
    <section
      aria-label={`第 ${n} 位客人`}
      className={cn(
        'flex w-[272px] shrink-0 flex-col gap-3 rounded-xl border bg-card p-3 shadow-[0_1px_2px_rgb(28_35_31/0.06)] transition-[border-color,box-shadow] duration-150',
        p.problem ? 'border-clay ring-2 ring-clay/20' : 'border-line hover:border-line-strong focus-within:border-pine focus-within:ring-2 focus-within:ring-pine/20',
      )}
      data-testid={`arrange-col-${n}`}
    >
      <header className="flex items-center gap-1">
        <h2 className="mr-auto text-[14px] font-semibold text-ink">第 {n} 位</h2>
        <IconButton label={`复制第 ${n} 位：同项目、同房间再加一位`} onClick={p.onCopy} disabled={!p.canCopy} data-testid={`arrange-copy-${n}`}>
          <Copy className="size-4" aria-hidden />
        </IconButton>
        <IconButton label={`删除第 ${n} 位`} onClick={p.onDelete} data-testid={`arrange-del-${n}`}>
          <Trash2 className="size-4" aria-hidden />
        </IconButton>
      </header>

      <div>
        <label className={label} htmlFor={`arrange-tag-${r.id}`}>
          手牌
        </label>
        <Input
          id={`arrange-tag-${r.id}`}
          value={r.tag}
          invalid={!!r.lookupError}
          placeholder="刷或敲手牌，回车查"
          enterKeyHint="done"
          onChange={(e) => p.onTag(e.target.value)}
          onBlur={() => r.tag.trim() && !r.guest && p.onLookup()}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || composing(e) || e.ctrlKey || e.metaKey) return;
            e.preventDefault();
            p.onLookup();
          }}
          data-testid={`arrange-tag-${n}`}
        />
        <p className={cn('mt-1 text-[12.5px]', r.lookupError ? 'font-medium text-clay' : 'text-ink-3')} data-testid={`arrange-guest-${n}`}>
          {r.guest ? (
            <>
              <span className="font-semibold text-ink">{r.guest.guest}</span>
              {r.guest.profile.gender && <span className="ml-1.5">{r.guest.profile.gender}</span>}
            </>
          ) : (
            (r.lookupError ?? '刷手牌带出姓名')
          )}
        </p>
      </div>

      <div>
        <span className={label}>房间</span>
        <div className="flex items-center gap-1">
          <button type="button" onClick={p.onRoom} className={pickBox(!room)} aria-label={`第 ${n} 位房间${room ? `：${roomName(room)}` : ''}`} data-testid={`arrange-room-${n}`}>
            {room ? (
              <span className="min-w-0">
                <span className="num block truncate font-semibold">{roomName(room)}</span>
                <span className="block truncate text-[12px] text-ink-3">
                  {room.businessType}
                  {room.capacity ? ` · ${room.capacity} 人间` : ''}
                </span>
              </span>
            ) : (
              '敲房号或按分类选'
            )}
          </button>
          {room && (
            <IconButton label={`清掉第 ${n} 位的房间`} onClick={p.onClearRoom} data-testid={`arrange-room-clear-${n}`}>
              <X className="size-4" aria-hidden />
            </IconButton>
          )}
        </div>
      </div>

      <div>
        <span className={label}>项目</span>
        <div className="flex items-center gap-1">
          <button type="button" onClick={p.onItem} className={pickBox(!item)} aria-label={`第 ${n} 位项目${item ? `：${item.name}` : ''}`} data-testid={`arrange-item-${n}`}>
            {item ? (
              <span className="min-w-0">
                <span className="block truncate font-semibold">{item.name}</span>
                <span className="block truncate text-[12px] text-ink-3">{pickedText(item, r.tier, p.rules)}</span>
              </span>
            ) : (
              '搜项目或按分类选'
            )}
          </button>
          {item && (
            <IconButton label={`移除第 ${n} 位的项目`} onClick={p.onClearItem} data-testid={`arrange-item-clear-${n}`}>
              <X className="size-4" aria-hidden />
            </IconButton>
          )}
        </div>
        {item && tiers && tier && (
          <Segmented
            size="sm"
            className="mt-1.5 w-full"
            ariaLabel={`第 ${n} 位按哪一档计费`}
            value={tier}
            onChange={p.onTier}
            options={tiers.map((x) => ({ value: x.tier, label: tierLabel(item, x.tier) }))}
          />
        )}
      </div>

      <div className="flex items-baseline justify-between text-[13px]">
        <span className={cn(label, 'mb-0')}>人数</span>
        <span className="font-semibold text-ink" data-testid={`arrange-party-${n}`}>
          {room && p.party > 1 ? `${p.party} 位同房` : '1 位'}
        </span>
      </div>

      <div>
        <label className={label} htmlFor={`arrange-tech-${r.id}`}>
          技师
        </label>
        <Select id={`arrange-tech-${r.id}`} value={r.techId ?? ''} onChange={(e) => p.onTech(e.target.value ? Number(e.target.value) : null)} data-testid={`arrange-tech-${n}`}>
          <option value="">轮钟（自动派）</option>
          {options.map((t) => {
            const busy = notIdleText(t);
            return (
              <option key={t.id} value={t.id} disabled={!!busy && p.designatedIdleOnly}>
                点钟 · {techLabel(t)}
                {busy ? `（${busy}）` : ''}
              </option>
            );
          })}
        </Select>
      </div>

      <div className="flex items-center justify-between gap-2 text-[13px]">
        <span className={cn(label, 'mb-0')}>过夜</span>
        <button
          type="button"
          role="switch"
          aria-checked={night && r.overnight}
          aria-label={`第 ${n} 位过夜`}
          disabled={!night}
          onClick={() => p.onNight(!r.overnight)}
          className={cn(
            'tap relative flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-60',
            night && r.overnight ? 'border-lake bg-lake-soft text-lake' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong',
          )}
          title={night ? '点一下切换过夜 / 不过夜' : room ? '休息大厅的床位不过夜' : '选了房间再定'}
          data-testid={`arrange-overnight-${n}`}
        >
          <span className={cn('size-2 rounded-full', night && r.overnight ? 'bg-lake' : 'bg-ink-4')} aria-hidden />
          {night && r.overnight ? '过夜' : '不过夜'}
        </button>
      </div>

      {p.problem && (
        <p className="rounded-md bg-clay-soft px-2.5 py-1.5 text-[12.5px] font-medium text-clay" role="alert" data-testid={`arrange-problem-${n}`}>
          {p.problem}
        </p>
      )}
    </section>
  );
}
