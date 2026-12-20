/**
 * 前端线第二波：房态新版里的包房（柚子叫派对房）与客房——需求方 2026-11-30 定「完全按 demo」：
 * 空闲的选中回车、刷手牌就开单 / 入住，F6 再确认一次就结束计费 / 退房。客房的押金、续住、夜审、钟点房、改登记不做
 * （店主 2026-12-03 定的不补，FRONTLINE_MERGE.md 第 3 节「房态」；8.3.23 旧版房态删了，以前收的押金在收银台退房时原路退）。计费、房价、预订占用的规矩照柚子。
 * 写操作照柚子的「结果待确认」：开单 usage_open（按空间）、结束 usage_end（按使用单）、入住 room_checkin（按客房）、退房 room_close（按入住单）。
 * 8.3.23 补（照柚子旧版派对房开单、撤单）：开单问人数、备注；开错了的输 cf 撤单（写原因，usage_cancel 按使用单）。
 * 第三批（照柚子旧版客房的改房态框、按预约入住）：客房改房态（ft、右键、F10、F11、待打扫的回车）与撤回上一次（ch），
 * 提交时带上看到的房态（expectedFrom，刚被别人改过柚子拒绝；同一下提交两次第二次也被拒），没有操作编号（柚子这两个接口不收）；
 * 预约页「去开房」带来的预约：回车入住时手牌、人数、称呼照预约带上，入住记到这张预约（bookingId）。
 */
import { formatYuan } from '@shared/money';
import type { RoomCard as Room } from '@shared/room-center';
import type { BookingDetail } from '@shared/bookings';
import { HOUSEKEEPING_LABELS, HOUSEKEEPING_SOURCE_LABELS, MAX_HOUSEKEEPING_NOTE, type Housekeeping, type RoomQuote, type StayCheckoutPreview, type StayDetail } from '@shared/rooms';
import { MAX_USAGE_GUESTS, MAX_USAGE_NOTE, type UsageDetail } from '@shared/usages';
import { normalizeTagCode } from '@shared/frontdesk';
import { api, ApiError, UncertainError } from '../../lib/api';
import { formatDateTime, formatTime } from '../../lib/utils';
import { useFrontdeskOp } from '../frontdesk/pending';
import { roomUrl } from './roomQueries';
import type { useAsk } from './deskKit';
import { bookingCheckin, hotelStateTargets, hotelStateText, parseGuests } from './roomDeskMerge';
import { askNote, askTag as askTagFor, isPartyHost, roomName, tagLike } from './roomDeskModel';

export interface HotelCtx {
  kit: ReturnType<typeof useAsk>;
  staffName: string;
  canOperate: boolean;
  /** 客房改房态、撤回要「客房打扫、维修」 */
  canHousekeep: boolean;
  now: number;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  refresh: () => void;
  /** 按预约入住成功了（收起预约的提示、预约页跟着刷新） */
  bookingDone: () => void;
}

/** 客房改房态怎么问说明：ask 问一句选填的备注；menu 右键（照旧版写「右键设置房态」）；quick 待打扫的回车（同技师房的清洁完成，不问） */
export type HotelStateHow = 'ask' | 'menu' | 'quick';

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
  const people = useFrontdeskOp<UsageDetail>({ type: 'usage_guest', visitId: null, usageId: usage?.id ?? null, staffName: c.staffName, pick: (f) => (f.type === 'usage_guest' ? f.usage : null) });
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

  /**
   * 空闲的包房回车：刷手牌，再问人数（回车 = 1 人）、备注（回车 = 不写），开单计时；一小时内有预订的先确认占用。
   * 跟台位一样开的（table，店主 2026-12-16：电竞房「开台的流程还是跟台位那边的流程是一样的操作」）：不问人数（照台位记 1 位），只问备注；
   * 已经刷了手牌的（tag）不再问手牌
   */
  const openUsage = async (r: Room, preset: { tag?: string; table?: boolean } = {}) => {
    if (!guard()) return;
    const verb = preset.table ? '开台' : '开单';
    const tag = preset.tag ?? (await askTag(`${verb} · ${roomName(r)}`));
    if (!tag) return;
    // 房间价格表 5e-3a（FJ10）：按价格表收的轰趴房开单先选一档（超了自动升档、只升不降）
    let tierHours: number | undefined;
    if (r.partyTiers?.length) {
      const tiers = [...r.partyTiers].sort((a, b) => a.hours - b.hours);
      const v = await c.kit.askFor({
        title: `${verb} · ${roomName(r)} · 手牌 ${tag}`,
        prompt: '选一档（超了自动升到能盖住的档，只升不降）',
        options: tiers.map((t) => ({ label: `${t.hours} 小时`, sub: formatYuan(t.price), value: String(t.hours) })),
        placeholder: '小时',
      });
      if (!v) return;
      const picked = tiers.find((t) => String(t.hours) === v.trim());
      if (!picked) return c.no(`没有「${v}」这一档`, `能选：${tiers.map((t) => `${t.hours} 小时`).join('、')}`);
      tierHours = picked.hours;
    }
    let guests = 1;
    if (!preset.table) {
      const n = await c.kit.askFor({ title: `开单 · ${roomName(r)} · 手牌 ${tag}`, prompt: `几位？空着回车 = 1 位（最多 ${MAX_USAGE_GUESTS}）`, placeholder: '人数', fallback: '1' });
      if (n === null) return;
      const parsed = parseGuests(n);
      if (parsed === null) return c.no('人数没看懂', `输 1 到 ${MAX_USAGE_GUESTS} 的数字`);
      guests = parsed;
    }
    const nv = await c.kit.askFor({
      title: preset.table ? `开台 · ${roomName(r)} · 手牌 ${tag}` : `开单 · ${roomName(r)} · ${guests} 位`,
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
        prompt: `${r.booking!.guest} · ${formatTime(r.booking!.startsAt)}。现在给手牌 ${tag} 开单，注意别和预约的时间撞上`,
        options: [{ label: '仍要现场开单', sub: '记进审计', value: 'yes' }],
      });
      if (v !== 'yes') return;
      useReserved = true;
    }
    const u = await open.submit((key) => ({
      url: roomUrl(r.spaceId!, 'usage'),
      body: { clientKey: key, spaceId: r.spaceId, tagCode: tag, guests, note, ...(useReserved ? { useReserved: true } : {}), ...(tierHours ? { tierHours } : {}) },
      tagCodes: [`房 ${r.code}`],
      summary: preset.table ? `开台（手牌 ${tag}）` : `开单 ${guests} 人（手牌 ${tag}）`,
      amount: null,
    }));
    if (!u) return;
    c.refresh();
    if (preset.table)
      return c.say(
        `${roomName(r)}开台计时，手牌 ${u.tagCode}`,
        `${r.usagePriced ? '按店里的计费规则算，' : '这一类没设计费，结束时不收房费，'}结束再刷这张手牌或按 F6，开错了输 cf 撤单；账在手牌上，离店时在收银台结`,
        r.key,
      );
    c.say(
      `${roomName(r)}开单计时，手牌 ${u.tagCode} · ${u.guests} 位`,
      `${r.usagePriced ? '按店里的计费规则算，' : ''}结束按 F6，开错了输 cf 撤单；${isPartyHost(r) ? '房里的客人要做康美项目，选中这间按 F8 刷他的手牌；' : ''}账在手牌上，离店时在收银台结`,
      r.key,
    );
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
  /** 包房 F6：结束计费（再确认一次）；费用按柚子的规则算，挂到手牌。轰趴房里还有没做完的钟的，提醒一句（钟照做，做完房间才空） */
  /**
   * 在计时的单回车：按人按小时的（电竞房、拼豆房，房间价格表 5e-3b）问加人、移出、换付费人；别的照旧提示结束、撤单怎么做
   */
  const usageEnter = async (r: Room, hint: string) => {
    const u = r.usage;
    if (!u) return;
    if (!u.people) return c.no(`${roomName(r)}在开单计时`, hint);
    if (!guard()) return;
    const here = u.people.filter((p) => p.leftAt === null);
    const v = await c.kit.askFor({
      title: `${roomName(r)} · 按人按小时 · ${here.length} 位`,
      prompt: `付费人 ${here.find((p) => p.payer)?.tagCode ?? '—'}；房费每人一段，记在各自手牌上（手牌没门票的挂付费人）。${hint}`,
      options: [
        { label: '加人', sub: '刷手牌，从现在起算', value: 'join' },
        ...here.filter((p) => !p.payer).map((p) => ({ label: `移出 ${p.tagCode}`, sub: '这一位从现在起停；带门票的那份挂到他的手牌', value: `leave:${p.visitId}` })),
        ...here.filter((p) => !p.payer).map((p) => ({ label: `改由 ${p.tagCode} 付`, sub: '没门票的那几份挂到这张手牌', value: `payer:${p.visitId}` })),
      ],
    });
    if (!v) return;
    let url = `/api/usages/${u.id}/guests`;
    let body: Record<string, unknown> = {};
    let summary = '';
    if (v === 'join') {
      const tag = await askTag(`加人 · ${roomName(r)}`);
      if (!tag) return;
      body = { tagCode: tag };
      summary = `加人（手牌 ${tag}）`;
    } else {
      const [act, id] = v.split(':');
      const who = here.find((p) => String(p.visitId) === id);
      if (!who) return;
      url = act === 'leave' ? `/api/usages/${u.id}/guests/leave` : `/api/usages/${u.id}/payer`;
      body = { visitId: who.visitId };
      summary = act === 'leave' ? `移出手牌 ${who.tagCode}` : `改由手牌 ${who.tagCode} 付`;
    }
    const done = await people.submit((key) => ({ url, body: { clientKey: key, ...body }, tagCodes: [`房 ${r.code}`], summary, amount: null }));
    if (!done) return;
    c.refresh();
    c.say(`${roomName(r)}：${summary}`, `现在 ${(done.people ?? []).filter((p) => p.leftAt === null).length} 位；带门票的移出时那份挂他的手牌，其余结束计费时按人算`, r.key);
  };
  const endUsage = async (r: Room) => {
    if (!guard()) return;
    if (!r.usage) return c.no(`${roomName(r)}没有在计时的单`);
    const running = r.guests.flatMap((g) => g.sessions).filter((s) => s.status !== 'done').length;
    const v = await c.kit.askFor({
      title: `结束计费 · ${roomName(r)}`,
      prompt: `手牌 ${r.usage.tagCode} · ${r.guestText ?? ''}：费用按店里的规则算，挂到手牌；房间转待清${running ? `。房里还有 ${running} 个钟没做完：钟照做，做完房间才空` : ''}`,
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
  /**
   * 空闲的客房回车：刷手牌就入住（1 人、房价照柚子的报价、不收押金、不填预离）；押金、续住、预离新版不做（店主定的不补）。
   * 按预约（bk）的：不问手牌，确认一下就入住，手牌、人数、称呼照预约（bookingCheckin），入住记到这张预约；别的房型的空房也能入住（照旧版，提示一句）
   */
  const checkIn = async (r: Room, bk: BookingDetail | null = null) => {
    if (!guard()) return;
    if (!r.hotel) return;
    const b = bk ? bookingCheckin(bk) : null;
    if (bk && b) {
      if (!tagLike(b.tagCode)) return c.no(`预约 ${bk.bookingNo} 上没有到店的手牌`, '先在预约页点到店、填手牌，再来开房');
      const other = bk.roomTypeName && r.hotel.typeName !== bk.roomTypeName ? `。这间是「${r.hotel.typeName}」，预约的是「${bk.roomTypeName}」` : '';
      const v = await c.kit.askFor({
        title: `按预约入住 · ${roomName(r)}`,
        prompt: `预约 ${bk.bookingNo}：手牌 ${b.tagCode} · ${b.guests} 人${b.guestLabel ? ` · ${b.guestLabel}` : ''}${other}；入住记到这张预约，同一张预约不会重复开房`,
        options: [{ label: '确认入住', value: 'ok' }],
      });
      if (v !== 'ok') return;
    }
    const tag = b ? b.tagCode : await askTag(`入住 · ${roomName(r)}`);
    if (!tag) return;
    let q: RoomQuote;
    try {
      q = await api.get<RoomQuote>(`/api/rooms/quote?roomId=${r.hotel.id}&tag=${encodeURIComponent(tag)}`);
    } catch (e) {
      return c.fail('房价没取到', e);
    }
    const room = r.hotel;
    // 房间价格表 5e-3c：按价格表收的客房入住先选钟点或过夜（不打会员价）
    let rate = q.rate;
    let stay: 'clock' | 'night' | undefined;
    if (q.stays?.length) {
      const v = await c.kit.askFor({
        title: `入住 · ${roomName(r)} · 手牌 ${tag}`,
        prompt: '钟点还是过夜？钟点超时宽限后按小时加收，加到过夜价改按过夜',
        options: q.stays.map((o) => ({ label: o.stay === 'clock' ? `钟点 ${o.hours} 小时` : '过夜', sub: formatYuan(o.rate), value: o.stay })),
      });
      const picked = q.stays.find((o) => o.stay === v);
      if (!picked) return;
      stay = picked.stay;
      rate = picked.rate;
    }
    const d = await checkin.submit((key) => ({
      url: '/api/rooms/checkin',
      body: {
        clientKey: key,
        roomId: room.id,
        tagCode: tag,
        guestLabel: b?.guestLabel ?? '',
        guests: b?.guests ?? 1,
        expectedCheckoutDate: null,
        expectedRate: rate,
        ...(stay ? { stay } : {}),
        deposit: null,
        ...(bk ? { bookingId: bk.id } : {}),
      },
      tagCodes: [`房 ${room.roomNo}`],
      summary: `入住 ${b?.guests ?? 1} 人（手牌 ${tag}）${bk ? `，预约 ${bk.bookingNo}` : ''}`,
      amount: null,
    }));
    if (!d) return;
    c.refresh();
    if (bk) c.bookingDone();
    c.say(
      `${roomName(r)}入住${stay ? (stay === 'clock' ? '（钟点）' : '（过夜）') : ''}，${formatYuan(rate)} 挂到手牌 ${tag}`,
      `${bk ? `记到预约 ${bk.bookingNo}；` : ''}续住、收押金、预离新版不做；退房按 F6`,
      r.key,
    );
  };

  /** 客房改房态、撤回出错：房态刚被别人改过的照柚子的话说；结果不确定的刷新以后看房态（改上了再提交柚子会拒绝，不会改两次） */
  const hkFail = (title: string, e: unknown) => {
    c.refresh();
    if (e instanceof UncertainError) return c.no(`${title}：没确认改上没有`, '看一下这间房现在的房态；还要改的再改一次（已经改上的话柚子会说房态刚被改过）');
    c.fail(e instanceof ApiError && e.code === 'HOUSEKEEPING_CHANGED' ? `${title}：房态刚变过` : title, e);
  };
  /**
   * 客房改房态（照柚子旧版客房的改房态框）：to 没给就问改成什么（已打扫、待打扫、维修，不是现在的；有人住的不能设维修；能撤回的多一项「撤回上一次」）；
   * 维修要写原因（至少 2 个字），别的问一句选填的备注（how）
   */
  const housekeep = async (r: Room, to?: Housekeeping, how: HotelStateHow = 'ask') => {
    const h = r.hotel;
    if (!h) return;
    if (!c.canHousekeep) return c.no(`改${roomName(r)}的房态要「客房打扫、维修」权限`);
    const occupied = !!h.stay;
    let v: string | null = to ?? null;
    if (!v) {
      const last = h.lastChange;
      v = await c.kit.askFor({
        title: `改房态 · ${roomName(r)}`,
        prompt: `现在：${occupied ? '在住，' : ''}${hotelStateText(h.housekeeping, occupied)}${h.maintenanceNote ? `（${h.maintenanceNote}）` : ''}${how === 'menu' ? '；选了马上生效' : ''}。退房、换房后自动变为待打扫`,
        options: [
          ...hotelStateTargets(h).map((t) => ({ label: t.label, value: t.key })),
          ...(last?.canRevert ? [{ label: '撤回上一次', sub: `${HOUSEKEEPING_LABELS[last.from]} → ${HOUSEKEEPING_LABELS[last.to]} · ${last.staffName}`, value: 'revert' }] : []),
        ],
      });
      if (v === null) return;
      if (v === 'revert') return revertState(r);
    }
    const status = v as Housekeeping;
    if (status === h.housekeeping) return c.no(`${roomName(r)}已经是${hotelStateText(status, occupied)}`);
    if (status === 'maintenance' && occupied) return c.no(`${roomName(r)}有人住`, '换房或退房后再设为维修');
    let note: string | null;
    if (status === 'maintenance') {
      const why = await c.kit.askFor({ title: `维修 · ${roomName(r)}`, prompt: `哪里坏了？至少 2 个字，最多 ${MAX_HOUSEKEEPING_NOTE} 个字。维修期间不能入住`, placeholder: '例如 空调不制冷' });
      if (why === null) return;
      if (why.trim().length < 2) return c.no('写一下维修原因，至少 2 个字');
      if (why.trim().length > MAX_HOUSEKEEPING_NOTE) return c.no(`维修原因最多 ${MAX_HOUSEKEEPING_NOTE} 个字`);
      note = why.trim();
    } else note = how === 'menu' ? '右键设置房态' : how === 'quick' ? '' : await askNote(c.kit, `${hotelStateText(status, occupied)} · ${roomName(r)}`, '备注，例如 已检查、换了床品');
    if (note === null) return;
    try {
      await api.put(`/api/rooms/${h.id}/housekeeping`, { status, note: note || null, expectedFrom: h.housekeeping });
    } catch (e) {
      return hkFail('房态没改上', e);
    }
    c.refresh();
    c.say(`${roomName(r)}改为${hotelStateText(status, occupied)}`, `${note ? `${note}；` : ''}改错了输 ch 撤回（之后房态没再变过时）`, r.key);
  };
  /** 撤回上一次（输 ch，照柚子旧版）：只有最近一次是手动改的、之后房态没再变过的能撤回一次；撤回也记一条房态记录 */
  const revertState = async (r: Room) => {
    const h = r.hotel;
    if (!h) return c.no('撤回房态只有客房有', '技师房、派对房的房态改错了直接再改回来（ft）');
    if (!c.canHousekeep) return c.no(`撤回${roomName(r)}的房态要「客房打扫、维修」权限`);
    const last = h.lastChange;
    if (!last) return c.no(`${roomName(r)}还没有房态记录`, '升级以前改的没有记录');
    const what = `${HOUSEKEEPING_LABELS[last.from]} → ${HOUSEKEEPING_LABELS[last.to]}${last.note ? `（${last.note}）` : ''}`;
    if (!last.canRevert) return c.no(`${roomName(r)}上一次不能撤回`, `${HOUSEKEEPING_SOURCE_LABELS[last.source]}：${what}；只有手动改的、之后房态没再变过的能撤回一次`);
    const v = await c.kit.askFor({
      title: `撤回房态 · ${roomName(r)}`,
      prompt: `撤回到「${hotelStateText(last.from, !!h.stay)}」：撤回的是 ${last.staffName} ${formatDateTime(last.at)} 的修改 ${what}。撤回也会记一条房态记录`,
      options: [{ label: '确认撤回', value: 'ok' }],
    });
    if (v !== 'ok') return;
    try {
      await api.post(`/api/rooms/${h.id}/housekeeping/revert`, { eventId: last.id });
    } catch (e) {
      return hkFail('没撤回', e);
    }
    c.refresh();
    c.say(`${roomName(r)}撤回到「${hotelStateText(last.from, !!h.stay)}」`, '撤回也记了一条房态记录', r.key);
  };
  /** 客房 F6：退房（再确认一次）。有押金要退的到收银台退房（要开班、原路退；frontline/CloseStayDialog.tsx），这里不收不退押金 */
  const checkOut = async (r: Room) => {
    if (!guard()) return;
    if (!stay) return c.no(`${roomName(r)}没有在住的客人`);
    let p: StayCheckoutPreview;
    try {
      p = await api.get<StayCheckoutPreview>(`/api/rooms/stays/${stay.id}/checkout-preview`);
    } catch (e) {
      return c.fail('退房预览没取到', e);
    }
    if (p.depositBalance > 0) return c.no(`${roomName(r)}有押金 ${formatYuan(p.depositBalance)} 要退`, '押金要开班、原路退：到收银台刷这张手牌，在「结账前提醒」里按「退房」');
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

  return { openUsage, usageEnter, endUsage, cancelUsage, checkIn, checkOut, housekeep, revertState, ops: { open, end, cancel, checkin, close, people } };
}
