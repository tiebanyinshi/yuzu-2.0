/**
 * 第二份文档 P03 需求 1（店主 2026-12-09，docs/CRM_ROOM_FLOW.md 第 15 节）：「项目安排」的一列 = 一位客人。
 * 从上到下：手牌（带出姓名）、房间、项目（选档）、技师、开单员、过夜；核对不过的这一列描红、写原因。
 * 店主 2026-12-14（docs/CRM_ROOM_FLOW.md 第 51 节）：一列就是一位，不再写「人数」；每一位能填自己的开单员，空着照最下面那一个。
 * 鼠标移上去、焦点在这一列里时边框加深（看得出正在填哪一位）。
 * 店主 2026-12-10：技师不填就轮排（没人空的先开房候排，钟房补排），点钟在框里敲工号回车或点下面列出来的；过夜是两个按钮。
 * 店主 2026-12-11：选了过夜可以拍「留夜确认单」（选填，NightSlip.tsx），出单成功以后挂到这一位的登记单上。
 * 店主 2026-12-16：手牌下面写「上次备注」（这次在店早先安排项目写的，没有不写）。
 */
import { useState } from 'react';
import { Copy, Trash2, X } from 'lucide-react';
import type { PriceTier } from '@shared/catalog';
import type { ImageRef } from '@shared/requests';
import type { BoardTechnician } from '@shared/clockroom';
import { asksOvernight, MAX_SELLER_NO, NIGHT_SLIP, NIGHT_SLIP_HOURS, type RoomCard, type RoomGuestBooking } from '@shared/room-center';
import { TECH_BOOKING_TYPE_LABELS } from '@shared/tech-bookings';
import { CALL_TYPE_LABELS, type TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { Badge, Button, IconButton, Input, Segmented } from '../../components/ui';
import { composing } from '../../lib/keymap';
import { cn, formatTime } from '../../lib/utils';
import { DeskPresenceNote } from '../frontdesk/DeskPresence';
import { GuestNoteStrip } from '../frontdesk/guest';
import { NightPick } from './NightPick';
import { NightSlipDraft } from './NightSlip';
import { GuestItemNotes } from './roomDeskGuest';
import { techByText, techHits, type ArrangeRow } from './roomArrangeModel';
import { pickedText } from './roomArrangePickers';
import { canDo, isDual, roomName, techLabel, techPick, tierAsked, tierLabel } from './roomDeskModel';
import { capacityText, notIdleText } from './roomDeskCrm';

export interface ArrangeColumnProps {
  n: number;
  /**
   * column：电脑上一列一位（272 宽、横着排，店主 2026-12-16 照旧）；card：iPad 上一张卡一位，卡够宽时里面左右两列（#601 预览）。
   * 不给按 column
   */
  layout?: 'column' | 'card';
  row: ArrangeRow;
  item: ServiceItem | null;
  room: RoomCard | null;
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
  /** 别处正在安排的技师（防并发 BK25），按编号 */
  techHeld: ReadonlyMap<string, string>;
  /** 选好的这位正忙：前面还有几位、大约几点轮到 */
  techAhead: string | null;
  /** 技师框里敲的字（没选定的也记在这一列上，出单前核对） */
  onTechText: (text: string) => void;
  /** 无预约时能不能手选扩钟（仅钟房派钟权限） */
  canManualCall: boolean;
  onCallType: (callType: 'designated' | 'call') => void;
  /** 一键套用 / 取消关联这位客人的待派钟技师预约 */
  onApplyBooking: (bk: RoomGuestBooking) => void;
  onClearBooking: () => void;
  /** 这一位的开单员工号（选填） */
  onSeller: (seller: string) => void;
  /** 这一位不填开单员时记谁：最下面填的工号，那个也没填是登录账号（框里的提示照它写） */
  sellerFallback: string;
  onNight: (on: boolean) => void;
  /** 康美养生 VIP 优先服务（迁移 1027）：可选加入 VIP 队列 */
  vipEnabled?: boolean;
  onVip?: (on: boolean) => void;
  /**
   * 能不能在这里拍留夜确认单：康美部的账户（FT-13，店主 2026-12-15 能用项目安排）看板上没有登记单、也传不了，
   * 选了过夜只写一句由前台或钟房在康美养生房间详情里补传（72 小时内）
   */
  canSlip: boolean;
  /** 留夜确认单拍好、删掉了几张；busy：还有没有在上传的（传完才出单） */
  onPhotos: (photos: ImageRef[]) => void;
  onSlipBusy: (busy: boolean) => void;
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
  const techQ = r.techText;
  const setTechQ = p.onTechText;
  const [techMiss, setTechMiss] = useState<string | null>(null);
  const picked = r.techId !== null ? (p.techs.find((t) => t.id === r.techId) ?? null) : null;
  const hits = techQ.trim() ? techHits(options, techQ).slice(0, 6) : [];
  const chooseTech = (t: BoardTechnician) => {
    const busy = notIdleText(t);
    if (busy && p.designatedIdleOnly) return setTechMiss(`${techLabel(t)}现在${busy}：点钟只能选当班、空闲的，或不填按轮排`);
    setTechQ('');
    setTechMiss(null);
    p.onTech(t.id);
  };
  const enterTech = () => {
    if (!techQ.trim()) return;
    const t = techByText(p.techs, techQ);
    if (!t) return setTechMiss(`没有「${techQ.trim()}」这位技师：敲工号，如 08`);
    if (!options.includes(t)) return setTechMiss(`${techLabel(t)}做不了「${item?.name ?? ''}」，请换一位或不填按轮排`);
    chooseTech(t);
  };
  return (
    <section
      aria-label={`第 ${n} 位客人`}
      className={cn(
        '@container flex flex-col gap-3 rounded-xl border bg-card p-3 shadow-[0_1px_2px_rgb(28_35_31/0.06)] transition-[border-color,box-shadow] duration-150',
        p.layout === 'card' ? 'min-w-0' : 'w-[272px] shrink-0',
        p.problem ? 'border-clay ring-2 ring-clay/20' : 'border-line hover:border-line-strong focus-within:border-pine focus-within:ring-2 focus-within:ring-pine/20',
      )}
      data-testid={`arrange-col-${n}`}
      // 刷手牌填进光标所在的那一位（店主 2026-12-16，DV8）：页面按它认这一位
      data-arrange-row={r.id}
    >
      <header className="flex items-center gap-1">
        <h2 className="mr-auto min-w-0 truncate text-[14px] font-semibold text-ink">
          第 {n} 位{r.guest && <span className="ml-2 font-normal text-ink-3">{r.guest.guest}</span>}
        </h2>
        <IconButton label={`复制第 ${n} 位：同项目、同房间再加一位`} onClick={p.onCopy} disabled={!p.canCopy} data-testid={`arrange-copy-${n}`}>
          <Copy className="size-4" aria-hidden />
        </IconButton>
        <IconButton label={`删除第 ${n} 位`} onClick={p.onDelete} data-testid={`arrange-del-${n}`}>
          <Trash2 className="size-4" aria-hidden />
        </IconButton>
      </header>

      {/* 卡里左右两列（够宽时）：左边客人在哪做什么（手牌、房间、项目），右边谁来做、谁开单、过不过夜 */}
      <div className="grid gap-x-4 gap-y-3 @[28rem]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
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
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-ink">{r.guest.guest}</span>
                  {r.guest.profile.gender && <span>{r.guest.profile.gender}</span>}
                  {r.guest.memberGradeLabel && <Badge tone="yuzu">{r.guest.memberGradeLabel}</Badge>}
                </span>
              ) : (
                (r.lookupError ?? '刷手牌带出姓名')
              )}
            </p>
            {r.guest && <GuestNoteStrip visitId={r.guest.visitId} remarks={false} className="mt-1.5" />}
            {r.guest && <DeskPresenceNote visitIds={[r.guest.visitId]} className="mt-1" />}
            {r.booking ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-md border border-pine/40 bg-pine-soft/40 px-2 py-1.5 text-[12px]" data-testid={`arrange-booking-active-${n}`}>
                <Badge tone={r.callType === 'call' ? 'yuzu' : 'pine'}>
                  {TECH_BOOKING_TYPE_LABELS[r.booking.bookingType]} · {CALL_TYPE_LABELS[r.callType ?? 'designated']}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-ink">预约 {r.booking.bookingNo}</span>
                <button type="button" onClick={p.onClearBooking} className="tap relative font-semibold text-ink-3 hover:text-ink" data-testid={`arrange-booking-clear-${n}`}>
                  取消
                </button>
              </div>
            ) : (
              !!r.guest?.pendingBookings?.length && (
                <div className="mt-1.5 grid gap-1 rounded-md border border-yuzu bg-yuzu-soft/35 px-2 py-1.5 text-[12px]" data-testid={`arrange-bookings-${n}`}>
                  {r.guest.pendingBookings.map((bk) => (
                    <div key={bk.id} className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-ink">
                        {TECH_BOOKING_TYPE_LABELS[bk.bookingType]} {formatTime(bk.startsAt)}
                        {bk.techNo ? ` · ${bk.techNo}号` : ''}
                        {bk.itemName ? ` · ${bk.itemName}` : ''}
                      </span>
                      <Button size="sm" variant="primary" onClick={() => p.onApplyBooking(bk)} data-testid={`arrange-booking-apply-${n}-${bk.bookingNo}`}>
                        {bk.defaultCallType === 'call' ? '套用（扩钟）' : '套用'}
                      </Button>
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
          {/* 2027-01-02 店主确认：康美部全员安排项目时清晰看到前台备注与上次项目备注 */}
          {r.guest && !!r.guest.profile.remark && (
            <div className="rounded-md border border-yuzu/70 bg-yuzu-soft/50 px-2.5 py-1.5 text-[12px]" data-testid={`arrange-front-remark-${n}`}>
              <span className="font-bold text-yuzu-deep">前台备注</span>
              <p className="mt-0.5 break-words whitespace-pre-wrap text-ink">{r.guest.profile.remark}</p>
            </div>
          )}
          {/* 店主 2026-12-16：这次在店早先安排项目写的备注，再安排时看得到（没有不写） */}
          {r.guest && !!r.guest.itemNotes?.length && (
            <div className="rounded-md bg-paper-2 px-2 py-1.5 text-[12px]">
              <span className="text-ink-3">上次备注</span>
              <GuestItemNotes guest={r.guest} testId={`arrange-notes-${n}`} />
            </div>
          )}

          <div>
            <span className={label}>房间</span>
            <div className="flex items-center gap-1">
              <button type="button" onClick={p.onRoom} className={pickBox(!room)} aria-label={`第 ${n} 位房间${room ? `：${roomName(room)}` : ''}`} data-testid={`arrange-room-${n}`}>
                {room ? (
                  <span className="min-w-0">
                    <span className="num block truncate font-semibold">{roomName(room)}</span>
                    <span className="block truncate text-[12px] text-ink-3">
                      {room.businessType}
                      {capacityText(room) ? ` · ${capacityText(room)}` : ''}
                      {r.join ? ' · 同房加人' : ''}
                    </span>
                    {r.overrideRoomFit && (
                      <span className="block truncate text-[12px] font-medium text-yuzu-deep" data-testid={`arrange-room-override-badge-${n}`}>
                        特殊跨房型（已确认）
                      </span>
                    )}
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
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <label className={label} htmlFor={`arrange-tech-${r.id}`}>
              技师
            </label>
            {picked ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1">
                  <p className="flex min-h-11 w-full min-w-0 flex-col justify-center rounded-md border border-line bg-card px-3 py-1.5 text-[13.5px]" data-testid={`arrange-tech-picked-${n}`}>
                    <span className="truncate font-semibold text-ink">
                      {CALL_TYPE_LABELS[r.callType ?? 'designated']} · {techPick(picked)}
                    </span>
                    <span className={cn('text-[12px]', p.techAhead ? 'font-medium text-ember-deep' : 'truncate text-ink-3')} data-testid={`arrange-tech-state-${n}`}>
                      {p.techAhead ?? notIdleText(picked) ?? '空闲'}
                    </span>
                    {p.techHeld.has(String(picked.id)) && <span className="text-[12px] font-medium text-yuzu-deep">{p.techHeld.get(String(picked.id))}</span>}
                  </p>
                  <IconButton label={`第 ${n} 位改回轮排`} onClick={() => p.onTech(null)} data-testid={`arrange-tech-clear-${n}`}>
                    <X className="size-4" aria-hidden />
                  </IconButton>
                </div>
                {p.canManualCall && (
                  <Segmented
                    size="sm"
                    className="w-full"
                    ariaLabel={`第 ${n} 位上钟方式`}
                    value={r.callType ?? 'designated'}
                    onChange={p.onCallType}
                    options={[
                      { value: 'designated', label: '点钟' },
                      { value: 'call', label: '扩钟' },
                    ]}
                  />
                )}
              </div>
            ) : (
              <>
                <Input
                  id={`arrange-tech-${r.id}`}
                  value={techQ}
                  invalid={!!techMiss}
                  placeholder="轮排；点钟敲工号回车"
                  enterKeyHint="done"
                  autoComplete="off"
                  onChange={(e) => {
                    setTechQ(e.target.value);
                    setTechMiss(null);
                  }}
                  onKeyDown={(e) => {
                    if (composing(e)) return;
                    if (e.key === 'Escape' && techQ) {
                      e.preventDefault();
                      setTechQ('');
                      setTechMiss(null);
                      return;
                    }
                    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
                    e.preventDefault();
                    enterTech();
                  }}
                  data-testid={`arrange-tech-${n}`}
                />
                {hits.length > 0 && (
                  <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label={`第 ${n} 位可以点的技师`}>
                    {hits.map((t) => {
                      const busy = notIdleText(t);
                      const held = p.techHeld.get(String(t.id));
                      return (
                        <li key={t.id}>
                          <button
                            type="button"
                            disabled={!!busy && p.designatedIdleOnly}
                            onClick={() => chooseTech(t)}
                            title={busy ?? '空闲'}
                            className="tap relative h-8 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 transition-colors hover:border-pine hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                            data-testid={`arrange-tech-opt-${n}-${t.techNo}`}
                          >
                            {techPick(t)}
                            {busy ? `（${busy}）` : ''}
                            {held && <span className="ml-1 font-medium text-yuzu-deep">{held}</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className={cn('mt-1 text-[12.5px]', techMiss ? 'font-medium text-clay' : 'text-ink-3')} data-testid={`arrange-tech-hint-${n}`}>
                  {techMiss ?? '不填就轮排：没人空先开房候排，钟房补排'}
                </p>
              </>
            )}
          </div>

          {/* 店主 2026-12-14：每一位可以有自己的开单员（选填），空着的照最下面那一个 */}
          <div>
            <label className={label} htmlFor={`arrange-seller-${r.id}`}>
              开单员（选填）
            </label>
            <Input
              id={`arrange-seller-${r.id}`}
              value={r.seller}
              onChange={(e) => p.onSeller(e.target.value)}
              maxLength={MAX_SELLER_NO}
              placeholder={`工号；不填记 ${p.sellerFallback}`}
              autoComplete="off"
              enterKeyHint="done"
              data-testid={`arrange-seller-${n}`}
            />
          </div>

          {/* 店主 2026-12-10：两个按钮本身写着「不过夜 / 过夜」，左边不再另写「过夜」，按钮靠左与上面几项对齐 */}
          <div className="flex flex-wrap items-center gap-2">
            <NightPick
              value={night && r.overnight}
              onChange={p.onNight}
              disabled={!night}
              label={`第 ${n} 位过夜`}
              title={night ? undefined : room ? '休息大厅的床位不过夜' : '选了房间再定'}
              testId={`arrange-overnight-${n}`}
            />
            {p.vipEnabled && p.onVip && (
              <button
                type="button"
                role="switch"
                aria-checked={!!r.vip}
                onClick={() => p.onVip!(!r.vip)}
                className={cn(
                  'tap relative inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] font-semibold transition-colors',
                  r.vip ? 'border-ember bg-ember-soft text-ember-deep' : 'border-line bg-paper text-ink-3 hover:border-line-strong hover:text-ink',
                )}
                data-testid={`arrange-vip-${n}`}
              >
                VIP 队列{r.vip ? ' · 已加入' : ''}
              </button>
            )}
          </div>
          {night && r.overnight && p.canSlip && <NightSlipDraft photos={r.photos} onChange={p.onPhotos} onBusyChange={p.onSlipBusy} testId={`arrange-slip-${n}`} />}
          {night && r.overnight && !p.canSlip && (
            <p className="text-[12.5px] text-ink-3" data-testid={`arrange-slip-${n}`}>
              {NIGHT_SLIP}请前台或钟房在康美养生这间房的详情里补传（{NIGHT_SLIP_HOURS} 小时内）
            </p>
          )}
        </div>
      </div>

      {p.problem && (
        <p className="rounded-md bg-clay-soft px-2.5 py-1.5 text-[12.5px] font-medium text-clay" role="alert" data-testid={`arrange-problem-${n}`}>
          {p.problem}
        </p>
      )}
    </section>
  );
}
