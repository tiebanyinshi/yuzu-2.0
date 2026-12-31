/**
 * 前端线第二波：新钟房的「待派钟」页签（需求方 2026-12-01 第 8 条）。
 * 先放柚子现成的「待派钟」：前台点了要技师的项目、还没选技师的明细（钟房看板的 pending），就地选技师补派——
 * 不另收费（前台点的时候已经挂过账），接口同旧版钟房的补派（POST /api/clockroom/lines/:id/assign，走「结果待确认」）。
 * demo 的等候名单（房态登记了、还没有技师或房间的客人）要主线加接口，做好以后要不要和这里并成一个，由主线和店主定。
 * 8.3.23（换到原地址之前补的，docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）：预约到店带入派钟也在这里——前台点了的补派那一条，没点的按预约派钟。
 */
import type { PriceTier } from '@shared/catalog';
import type { BoardTechnician, ClockroomBoard, PendingLine } from '@shared/clockroom';
import type { FrontdeskBoard } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { bookingCallType } from '@shared/tech-bookings';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { cn, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import type { useToast } from '../../components/Toast';
import type { useFrontdeskOp } from '../frontdesk/pending';
import type { useAsk } from './deskKit';
import type { BookingCarry } from './clockDeskModel';
import type { TechHolds, TechPick } from './techHolds';
import { canDo, cantServe, dispatchable, dualTierFor, priceFor, rotationQueue, techChoices, techLabel, techNowText, techPick } from './roomDeskModel';

type Ctx = {
  board: ClockroomBoard | undefined;
  items: ServiceItem[];
  kit: ReturnType<typeof useAsk>;
  toast: ReturnType<typeof useToast>;
  op: ReturnType<typeof useFrontdeskOp<ClockroomBoard | true>>;
  /** 技师先占住（防并发 BK25） */
  holds: TechHolds;
  onDone: (line: Pick<PendingLine, 'tagCode' | 'itemName'>, tech: BoardTechnician, call: CallType) => void;
};

/**
 * 就地问派给谁：第一项轮钟（轮到谁），下面列能派的技师；选了排第一以外的，问点钟还是轮钟改派（照柚子：改派写原因）。
 * 预约到店（carry，8.3.23 照旧版钟房）：预约的技师排在最前面，派给他记扩钟；派给别人时也能选扩钟
 */
async function pickTech(c: Ctx, item: ServiceItem, tier: PriceTier | null, head: { title: string; prompt: string }, carry: BookingCarry | null): Promise<TechPick | null> {
  const { kit, toast } = c;
  const rules = c.board?.techRules;
  const techs = c.board?.technicians ?? [];
  const queue = rotationQueue(techs, item, rules, tier);
  const booked = carry?.technicianId ? (techs.find((t) => t.id === carry.technicianId) ?? null) : null;
  const list = techs.filter((t) => dispatchable(t) && t.id !== booked?.id && canDo(item, rules, tier)(t));
  const { shown, more } = techChoices(list, item, booked ? 7 : 8);
  const stateText = (t: BoardTechnician) => c.holds.text(t.id) ?? cantServe(t, item, rules, tier) ?? (!dispatchable(t) ? '现在不能派（不在牌上）' : techNowText(t, '，点钟要等钟'));
  const bookedCall = booked && carry ? bookingCallType(carry.bookingType, carry.technicianId, booked.id) : null;
  const v = await kit.askFor({
    ...head,
    prompt: `${head.prompt}${more}`,
    options: [
      ...(booked && bookedCall ? [{ label: `预约的 ${techPick(booked)}`, sub: `记${CALL_TYPE_LABELS[bookedCall]} · ${stateText(booked)}`, value: 'booked' }] : []),
      { label: '轮钟', sub: queue[0] ? `轮到 ${techPick(queue[0])}` : '现在没有空闲、会做的', value: 'rotation' },
      ...shown.map((t) => ({ label: techPick(t), sub: stateText(t), value: String(t.id) })),
    ],
    placeholder: '#工号',
  });
  if (v === null) return null;
  if (v === 'rotation') {
    if (queue[0]) return { tech: queue[0], call: 'rotation' };
    toast({ tone: 'info', title: `${item.name}现在没有空闲、会做的技师`, body: '客人点名的话敲 #工号（在钟上的要等钟）' });
    return null;
  }
  const typed = /^[#＃jJ]/.test(v);
  const tech = v === 'booked' ? booked : (list.find((x) => String(x.id) === v) ?? techs.find((x) => x.techNo.toUpperCase() === v.replace(/^[#＃jJ]/, '').toUpperCase()));
  if (!tech) {
    toast({ tone: 'error', title: `没有 ${v.replace(/^[#＃jJ]/, '')} 号技师` });
    return null;
  }
  const why = cantServe(tech, item, rules, tier) ?? (dispatchable(tech) ? null : '现在不能派（不在牌上）');
  if (why) {
    toast({ tone: 'error', title: `${tech.techNo} 号${why}` });
    return null;
  }
  // 店主 2026-12-16：只有「技师邀约」且派给原预约固定技师才默认记扩钟；换人或到店/店外预约默认点钟（钟房弹窗仍可手选扩钟）
  const named: CallType = carry ? bookingCallType(carry.bookingType, carry.technicianId, tech.id) : 'designated';
  if (tech.busy && named === 'designated' && !(await c.holds.waitOk(tech))) return pickTech(c, item, tier, head, carry);
  if (v === 'booked' || typed || !queue[0] || tech.busy) return { tech, call: named };
  if (queue[0].id === tech.id) return { tech, call: 'rotation' };
  const how = await kit.askFor({
    title: `${techLabel(tech)} · 算点钟、扩钟还是轮钟`,
    prompt: `轮钟现在轮到 ${techLabel(queue[0])}。客人点名要他、记扩钟，还是轮钟改派给他？`,
    options: [
      { label: '客人点名（点钟）', sub: '记点钟', value: 'designated' },
      { label: '扩钟', sub: '记扩钟（结账后到「扩钟提成」页确认金额）', value: 'call' },
      { label: '轮钟改派', sub: c.board?.rules.skipNeedsReason ? '记轮钟，要写改派原因' : '记轮钟', value: 'rotation' },
    ],
  });
  if (how === 'designated' || how === 'call') return { tech, call: how };
  if (how !== 'rotation') return null;
  const r = await kit.askFor({ title: `轮钟改派 · ${techLabel(tech)}`, prompt: `为什么不派 ${techLabel(queue[0])}？至少 2 个字`, placeholder: '改派原因', tooShort: '改派原因至少写 2 个字' });
  if (r === null) return null;
  if (c.board?.rules.skipNeedsReason && r.trim().length < 2) {
    toast({ tone: 'error', title: '写一下原因，至少 2 个字' });
    return null;
  }
  return { tech, call: 'rotation', skipReason: r.trim() || undefined };
}

/** 补派一条待派钟（前台已经点了、挂过账，不另收费）；预约到店带进来的同时把这张预约记成已派钟 */
export async function dispatchPending(line: PendingLine, c: Ctx, carry: BookingCarry | null = null): Promise<unknown> {
  const item = c.items.find((i) => i.id === line.itemId) ?? null;
  if (!item) return c.toast({ tone: 'error', title: `「${line.itemName}」在价目表里找不到了`, body: '项目在后台停用了，补派不了：请后台恢复这个项目，或到收银台把这一项退掉（前台已挂账）' });
  const what = `手牌 ${line.tagCode} · ${line.itemName}${line.quantity > 1 ? ` × ${line.quantity}` : ''}`;
  const tip = '前台已经点了、挂过账，补派不另收费。按数字键选，或敲 #工号；「轮钟」是按排位自动定';
  const p = await pickTech(c, item, line.tier, carry ? { title: `按预约派钟 · ${what}`, prompt: `${carry.note}。${tip}` } : { title: `补派 · ${what}`, prompt: tip }, carry);
  if (!p) return;
  const went = await c.holds.run(p, async () => {
    const done = await c.op.submit((key) => ({
      url: `/api/clockroom/lines/${line.lineId}/assign`,
      body: { clientKey: key, technicianId: p.tech.id, callType: p.call, startNow: !p.tech.busy, skipReason: p.skipReason, bookingId: carry?.id },
      tagCodes: [line.tagCode],
      summary: `补派 ${line.itemName} × ${line.quantity}（${techLabel(p.tech)} · ${CALL_TYPE_LABELS[p.call]}，前台已点、不另收费${carry ? ` · 按预约 ${carry.no}` : ''}）`,
      amount: 0,
      visitIds: [line.visitId],
    }));
    if (done) c.onDone(line, p.tech, p.call);
  });
  if (went === 'swap') return dispatchPending(line, c, carry);
}

/**
 * 预约到店、前台还没点这个项目（同旧版钟房的「派钟」带好手牌、项目、技师）：按预约派一钟、挂到客人的手牌上，
 * 接口同旧版（POST /api/clockroom/dispatch，带预约编号；价钱按技师等级，后端再核一遍），走「结果待确认」
 */
export async function dispatchBooking(plan: { tagCode: string; itemId: number; carry: BookingCarry }, c: Ctx): Promise<unknown> {
  const { toast } = c;
  const item = c.items.find((i) => i.id === plan.itemId) ?? null;
  if (!item) return toast({ tone: 'error', title: `预约 ${plan.carry.no} 的项目在价目表里找不到了` });
  let visitId: number | null = null;
  try {
    const fb = await api.get<FrontdeskBoard>('/api/frontdesk/board');
    visitId = fb.tags.find((t) => t.code.toLowerCase() === plan.tagCode.toLowerCase())?.visit?.id ?? null;
  } catch (e) {
    return toast({ tone: 'error', title: '在店客人没取到', body: errorMessage(e) });
  }
  if (!visitId) return toast({ tone: 'error', title: `手牌 ${plan.tagCode} 现在没有在店的客人`, body: `预约 ${plan.carry.no} 到店时记的是这张牌；换过牌的到房态派钟` });
  const p = await pickTech(
    c,
    item,
    null,
    { title: `按预约派钟 · 手牌 ${plan.tagCode} · ${item.name}`, prompt: `${plan.carry.note}。派钟挂到手牌上，结账时一起结；按数字键选，或敲 #工号` },
    plan.carry,
  );
  if (!p) return;
  // 双价项目按派给的这位的等级取价（价格跟技师等级时）：以前一律按专业价提交，派给资深技师必拒（TECHNICIAN_TIER，试营业前排查，2026-12-31）
  const rules = c.board?.techRules;
  const price = priceFor(item, p.tech, rules, rules?.tierByGrade ? dualTierFor(item, p.tech) : null);
  if (price.unit === null) return toast({ tone: 'error', title: `${item.name}没有${p.tech.techNo} 号这一档的价格` });
  const unit = price.unit;
  const vid = visitId;
  const went = await c.holds.run(p, async () => {
    const done = await c.op.submit((key) => ({
      url: '/api/clockroom/dispatch',
      body: {
        clientKey: key,
        visitId: vid,
        itemId: item.id,
        tier: price.sendTier,
        quantity: 1,
        technicianId: p.tech.id,
        callType: p.call,
        startNow: !p.tech.busy,
        skipReason: p.skipReason,
        bookingId: plan.carry.id,
        expectedTotal: unit,
      },
      tagCodes: [plan.tagCode],
      summary: `派钟 ${item.name} × 1（${techLabel(p.tech)} · ${CALL_TYPE_LABELS[p.call]} · 按预约 ${plan.carry.no}）`,
      amount: unit,
      visitIds: [vid],
    }));
    if (done) c.onDone({ tagCode: plan.tagCode, itemName: item.name }, p.tech, p.call);
  });
  if (went === 'swap') return dispatchBooking(plan, c);
}

/** 「待派钟」页签：按点单先后列出来；选中的那一行回车或按 F9 补派 */
export function ClockPendingTable({ lines, cur, onPick, onDispatch }: { lines: PendingLine[]; cur: number; onPick: (i: number) => void; onDispatch: (line: PendingLine) => void }) {
  const columns: DataColumn<PendingLine>[] = [
    { key: 'tag', header: '手牌', className: 'pl-4', cellClassName: 'num font-bold', cell: (l) => l.tagCode },
    { key: 'guest', header: '客人', cell: (l) => l.guest },
    { key: 'item', header: '项目', cell: (l) => `${l.itemName}${l.quantity > 1 ? ` × ${l.quantity}` : ''}` },
    { key: 'amount', header: '金额', numeric: true, cell: (l) => <Money cents={l.amount} /> },
    { key: 'at', header: '点单', cellClassName: 'text-ink-2', cell: (l) => `${formatTime(l.postedAt)} · ${l.postedByName}` },
    {
      key: 'go',
      header: '',
      cell: (l) => (
        <button
          type="button"
          onClick={() => onDispatch(l)}
          className="tap relative h-8 rounded-full border border-line px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
          data-testid={`pending-go-${l.lineId}`}
        >
          补派
        </button>
      ),
    },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-pending">
      <p className="border-b border-line px-4 py-2 text-[12.5px] text-ink-3">
        前台点了要技师的项目、还没选技师的（已经挂过账，补派不另收费）。↑ ↓ 选，回车或 F9 补派。
        {lines.length ? `共 ${lines.length} 条，合计 ${formatYuan(lines.reduce((a, l) => a + l.amount, 0))}` : ''}
      </p>
      <DataTable
        columns={columns}
        rows={lines}
        rowKey={(l) => l.lineId}
        variant="plain"
        stickyHeader
        onRowClick={(l) => onPick(lines.indexOf(l))}
        rowLabel={(l) => `手牌 ${l.tagCode} ${l.itemName}`}
        rowClassName={(l) => cn(lines.indexOf(l) === cur && 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu')}
        rowTestId={(l) => `pending-${l.lineId}`}
        empty="没有待派的钟：前台点的要技师的项目都派出去了"
        caption="待派钟"
        tableClassName="w-full min-w-[640px]"
      />
    </div>
  );
}
