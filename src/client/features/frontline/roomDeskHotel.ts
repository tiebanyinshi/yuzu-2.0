/**
 * 前端线第二波：房态新版里的包房（柚子叫派对房）与客房——需求方 2026-11-30 定「完全按 demo」：
 * 空闲的选中回车、刷手牌就开单 / 入住，F6 再确认一次就结束计费 / 退房。押金、续住、夜审、钟点房、撤单、改登记
 * 不放进新房态页（柚子的客房、派对房页面和旧版房态里还在）。计费、房价、预订占用的规矩照柚子。
 * 写操作照柚子的「结果待确认」：开单 usage_open（按空间）、结束 usage_end（按使用单）、入住 room_checkin（按客房）、退房 room_close（按入住单）。
 * 8.3.22 补（照柚子旧版派对房开单、撤单）：开单问人数、备注；开错了的输 cf 撤单（写原因，usage_cancel 按使用单）。
 */
import { formatYuan } from '@shared/money';
import type { RoomCard as Room } from '@shared/room-center';
import type { RoomQuote, StayCheckoutPreview, StayDetail } from '@shared/rooms';
import { MAX_USAGE_GUESTS, MAX_USAGE_NOTE, type UsageDetail } from '@shared/usages';
import { normalizeTagCode } from '@shared/frontdesk';
import { api } from '../../lib/api';
import { useFrontdeskOp } from '../frontdesk/pending';
import { roomUrl } from '../room-center/queries';
import type { useAsk } from './deskKit';
import { parseGuests } from './roomDeskMerge';
import { askTag as askTagFor, roomName, tagLike } from './roomDeskModel';

export interface HotelCtx {
  kit: ReturnType<typeof useAsk>;
  staffName: string;
  canOperate: boolean;
  now: number;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  refresh: () => void;
}

/** 预订在一小时以内（柚子：这时现场开单要确认占用，记进审计） */
const bookedSoon = (r: Room, now: number) => !!r.booking && new Date(r.booking.startsAt).getTime() - now < 60 * 60_000 && new Date(r.booking.endsAt).getTime() > now;

export function useHotelOps(sel: Room | null, c: HotelCtx) {
  const usage = sel?.usage ?? null;
  const stay = sel?.hotel?.stay ?? null;
  const open = useFrontdeskOp<UsageDetail>({
    type: 'usage_open',
    visitId: null,
    spaceId: sel?.usage ? null : (sel?.spaceId ?? null),
    staffName: c.staffName,
    pick: (f) => (f.type === 'usage_open' ? f.usage : null),
  });
  const end = useFrontdeskOp<UsageDetail>({ type: 'usage_end', visitId: null, usageId: usage?.id ?? null, staffName: c.staffName, pick: (f) => (f.type === 'usage_end' ? f.usage : null) });
  const cancel = useFrontdeskOp<UsageDetail>({
    type: 'usage_cancel',
    visitId: null,
    usageId: usage?.id ?? null,
    staffName: c.staffName,
    pick: (f) => (f.type === 'usage_cancel' ? f.usage : null),
  });
  const checkin = useFrontdeskOp<StayDetail>({ type: 'room_checkin', visitId: null, roomId: sel?.hotel?.id ?? null, staffName: c.staffName, pick: (f) => (f.type === 'room_checkin' ? f.stay : null) });
  const close = useFrontdeskOp<StayDetail>({ type: 'room_close', visitId: null, stayId: stay?.id ?? null, staffName: c.staffName, pick: (f) => (f.type === 'room_close' ? f.stay : null) });

  const askTag = async (title: string): Promise<string | null> => {
    const v = await askTagFor(c.kit, { title, prompt: '刷客人的手牌，或输牌号', placeholder: '手牌号' });
    if (!v?.trim()) return null;
    const tag = normalizeTagCode(v);
    if (!tagLike(tag)) {
      c.no('牌号格式不对', '例如 A023、1088');
      return null;
    }
    return tag;
  };
  const guard = () => {
    if (!c.canOperate) c.no('开单、入住要「客房入住、退房」权限');
    return c.canOperate;
  };

  /** 空闲的包房回车：刷手牌，再问人数（回车 = 1 人）、备注（回车 = 不写），开单计时；一小时内有预订的先确认占用 */
  const openUsage = async (r: Room) => {
    if (!guard()) return;
    const tag = await askTag(`开单 · ${roomName(r)}`);
    if (!tag) return;
    const n = await c.kit.askFor({ title: `开单 · ${roomName(r)} · 手牌 ${tag}`, prompt: `几位？空着回车 = 1 位（最多 ${MAX_USAGE_GUESTS}）`, placeholder: '人数', fallback: '1' });
    if (n === null) return;
    const guests = parseGuests(n);
    if (guests === null) return c.no('人数没看懂', `输 1 到 ${MAX_USAGE_GUESTS} 的数字`);
    const nv = await c.kit.askFor({
      title: `开单 · ${roomName(r)} · ${guests} 位`,
      prompt: `备注（选填，例如 生日会、带 2 只狗），最多 ${MAX_USAGE_NOTE} 个字；空着回车 = 不写`,
      placeholder: '备注',
      fallback: '',
    });
    if (nv === null) return;
    const note = nv.trim();
    if (note.length > MAX_USAGE_NOTE) return c.no(`备注最多 ${MAX_USAGE_NOTE} 个字`, '写短一点再开单');
    let useReserved = false;
    if (bookedSoon(r, c.now)) {
      const v = await c.kit.askFor({
        title: `${roomName(r)}一小时内有预订`,
        prompt: `${r.booking!.guest} · ${new Date(r.booking!.startsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}。现在给手牌 ${tag} 开单，注意别和预约的时间撞上`,
        options: [{ label: '仍要现场开单', sub: '记进审计', value: 'yes' }],
      });
      if (v !== 'yes') return;
      useReserved = true;
    }
    const u = await open.submit((key) => ({
      url: roomUrl(r.spaceId!, 'usage'),
      body: { clientKey: key, spaceId: r.spaceId, tagCode: tag, guests, note, ...(useReserved ? { useReserved: true } : {}) },
      tagCodes: [`房 ${r.code}`],
      summary: `开单 ${guests} 人（手牌 ${tag}）`,
      amount: null,
    }));
    if (!u) return;
    c.refresh();
    c.say(`${roomName(r)}开单计时，手牌 ${u.tagCode} · ${u.guests} 位`, `${r.usagePriced ? '按店里的计费规则算，' : ''}结束按 F6，开错了输 cf 撤单；账在手牌上，离店时在收银台结`, r.key);
  };
  /** 派对房撤单（输 cf）：只用于开错了——写原因，房间变空闲，使用单留档；已经挂到手牌上的费用不会自动作废（照柚子） */
  const cancelUsage = async (r: Room) => {
    if (!guard()) return;
    const u0 = r.usage;
    if (!u0) return c.no(`${roomName(r)}没有在计时的单`);
    const reason = await c.kit.askFor({
      title: `撤单 · ${roomName(r)} · ${u0.usageNo}`,
      prompt: `只用于开错了：房间变空闲，使用单留档；手牌 ${u0.tagCode} 上已经挂的费用不会自动作废，要到收银台按明细作废。写原因（至少 2 个字）`,
      placeholder: '例如 开错了房间',
    });
    if (reason === null) return;
    if (reason.trim().length < 2) return c.no('写一下原因，至少 2 个字');
    const why = reason.trim().slice(0, 200);
    const u = await cancel.submit((key) => ({
      url: `/api/usages/${u0.id}/cancel`,
      body: { clientKey: key, reason: why },
      tagCodes: [`房 ${r.code}`],
      summary: `撤单（${why}）${u0.usageNo}`,
      amount: null,
    }));
    if (!u) return;
    c.refresh();
    c.say(`${roomName(r)}撤单了，回到空闲`, `${u.usageNo} · 手牌 ${u.tagCode}；已经挂的费用要到收银台按明细作废`, r.key);
  };
  /** 包房 F6：结束计费（再确认一次）；费用按柚子的规则算，挂到手牌 */
  const endUsage = async (r: Room) => {
    if (!guard()) return;
    if (!r.usage) return c.no(`${roomName(r)}没有在计时的单`);
    const v = await c.kit.askFor({
      title: `结束计费 · ${roomName(r)}`,
      prompt: `手牌 ${r.usage.tagCode} · ${r.guestText ?? ''}：费用按店里的规则算，挂到手牌；房间转待清`,
      options: [{ label: '确认结束', value: 'ok' }],
    });
    if (v !== 'ok') return;
    const u = await end.submit((key) => ({ url: `/api/usages/${r.usage!.id}/end`, body: { clientKey: key }, tagCodes: [`房 ${r.code}`], summary: `结束使用 ${r.usage!.usageNo}`, amount: null }));
    if (!u) return;
    c.refresh();
    c.say(
      `${roomName(r)}结束计费，转待清`,
      `${u.fee ? `房费 ${formatYuan(u.fee.amount)}${u.fee.openFee > 0 ? `、开台费 ${formatYuan(u.fee.openFee)}` : ''} 挂到手牌 ${u.tagCode}；` : ''}账在手牌上，离店时在收银台结`,
      r.key,
    );
  };
  /** 空闲的客房回车：刷手牌就入住（1 人、房价照柚子的报价、不收押金、不填预离）；押金、续住在客房页 */
  const checkIn = async (r: Room) => {
    if (!guard()) return;
    if (!r.hotel) return;
    const tag = await askTag(`入住 · ${roomName(r)}`);
    if (!tag) return;
    let q: RoomQuote;
    try {
      q = await api.get<RoomQuote>(`/api/rooms/quote?roomId=${r.hotel.id}&tag=${encodeURIComponent(tag)}`);
    } catch (e) {
      return c.fail('房价没取到', e);
    }
    const room = r.hotel;
    const d = await checkin.submit((key) => ({
      url: '/api/rooms/checkin',
      body: { clientKey: key, roomId: room.id, tagCode: tag, guestLabel: '', guests: 1, expectedCheckoutDate: null, expectedRate: q.rate, deposit: null },
      tagCodes: [`房 ${room.roomNo}`],
      summary: `入住 1 人（手牌 ${tag}）`,
      amount: null,
    }));
    if (!d) return;
    c.refresh();
    c.say(`${roomName(r)}入住，${formatYuan(q.rate)} 挂到手牌 ${tag}`, '押金、续住、预离在客房页；退房按 F6', r.key);
  };
  /** 客房 F6：退房（再确认一次）。有押金要退的到客房页退（要开班、原路退），这里不收不退押金 */
  const checkOut = async (r: Room) => {
    if (!guard()) return;
    if (!stay) return c.no(`${roomName(r)}没有在住的客人`);
    let p: StayCheckoutPreview;
    try {
      p = await api.get<StayCheckoutPreview>(`/api/rooms/stays/${stay.id}/checkout-preview`);
    } catch (e) {
      return c.fail('退房预览没取到', e);
    }
    if (p.depositBalance > 0) return c.no(`${roomName(r)}有押金 ${formatYuan(p.depositBalance)} 要退`, '押金要开班、原路退：到旧版房态（或客房页）退房');
    const v = await c.kit.askFor({
      title: `退房 · ${roomName(r)}`,
      prompt: `手牌 ${stay.tagCode}${p.dueAmount > 0 ? `：要补房费 ${formatYuan(p.dueAmount)}，挂到手牌` : ''}；房间转待清，账离店时在收银台结`,
      options: [{ label: '确认退房', value: 'ok' }],
    });
    if (v !== 'ok') return;
    const d = await close.submit((key) => ({
      url: `/api/rooms/stays/${stay.id}/close`,
      body: { clientKey: key, expectedDue: p.dueAmount, expectedDeposits: p.depositByMethod.map(({ method, balance }) => ({ method, balance })) },
      tagCodes: [`房 ${r.code}`],
      summary: `退房（手牌 ${stay.tagCode}）${p.dueAmount > 0 ? '，补房费' : ''}`,
      amount: p.dueAmount || null,
    }));
    if (!d) return;
    c.refresh();
    c.say(`${roomName(r)}退房，转待清`, p.dueAmount > 0 ? `补的房费 ${formatYuan(p.dueAmount)} 挂到手牌 ${stay.tagCode}` : undefined, r.key);
  };

  return { openUsage, endUsage, cancelUsage, checkIn, checkOut, ops: { open, end, cancel, checkin, close } };
}
