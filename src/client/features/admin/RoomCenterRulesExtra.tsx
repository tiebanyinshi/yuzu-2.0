// 后台「房间 → 规则」里 2026-12-11 房态优化加的几块（docs/CRM_ROOM_FLOW.md 第 34、35、37 节），一块一个组件，分到两张卡里：
//   「排房与清扫」：VIP 队列（需求 6）——开不开、同是 VIP 按不按等级、候排多久标红；待查（店主 2026-12-14，第 50 节，RF65）；
//   「开房与计费」：按导入的房间价格结房费（店主追加第 2、3 条）——开不开、超时宽限几分钟；今日过夜标准（店主 2026-12-15 需求 2，第 56 节，RF91）。
// 默认值店主 2026-12-18 已照默认定（PENDING_DECISIONS RF42、RF43、RF45）。
// 「不加入自动排房的房间」（需求 10）原来在这里敲房号，店主 2026-12-15 改成树上每间房自己的开关（FJ22，RoomTreePanels 的 AutoArrangeSwitch）。

import type { RoomCenterRules } from '@shared/room-center-rules';
import { MAX_OVERNIGHT_STANDARD } from '@shared/room-center-rules';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { ConfirmCheck, Field, Input, MoneyInput, Notice } from '../../components/ui';

/** 「开房与计费」里的两块：按导入的房间价格结房费、今日过夜标准 */
export interface PriceDraft {
  priceEnabled: boolean;
  priceGrace: string;
  /** 今日过夜标准（元；空 = 不设、不能免房费） */
  overnight: string;
}

/** 「排房与清扫」里的两块：VIP 队列、待查 */
export interface QueueDraft {
  vipEnabled: boolean;
  vipByGrade: boolean;
  vipAlert: string;
  /** 清洁完成以后要查房（待查） */
  inspectStep: boolean;
}

export const toPriceDraft = (r: RoomCenterRules): PriceDraft => ({
  priceEnabled: r.roomPrice.enabled,
  priceGrace: String(r.roomPrice.graceMinutes),
  overnight: r.overnightStandard ? centsToInput(r.overnightStandard) : '',
});

export const toQueueDraft = (r: RoomCenterRules): QueueDraft => ({
  vipEnabled: r.vipQueue.enabled,
  vipByGrade: r.vipQueue.byGrade,
  vipAlert: String(r.vipQueue.alertMinutes),
  inspectStep: r.inspectStep,
});

/** 写错的抛出来让页面提示 */
export function fromPriceDraft(d: PriceDraft, minutes: (v: string, label: string) => number): Pick<RoomCenterRules, 'roomPrice' | 'overnightStandard'> {
  const overnight = d.overnight.trim() ? parseYuan(d.overnight) : 0;
  if (overnight === null || overnight < 0 || overnight > MAX_OVERNIGHT_STANDARD) throw new Error(`今日过夜标准填 0–${formatYuan(MAX_OVERNIGHT_STANDARD)} 的金额，空着就是不设`);
  return { roomPrice: { enabled: d.priceEnabled, graceMinutes: minutes(d.priceGrace, '房费超时宽限') }, overnightStandard: overnight };
}

export const fromQueueDraft = (d: QueueDraft, minutes: (v: string, label: string) => number): Pick<RoomCenterRules, 'vipQueue' | 'inspectStep'> => ({
  vipQueue: { enabled: d.vipEnabled, byGrade: d.vipByGrade, alertMinutes: minutes(d.vipAlert, 'VIP 候排提醒') },
  inspectStep: d.inspectStep,
});

const digits = (v: string) => v.replace(/[^\d]/g, '');

/** VIP 队列（需求 6）——「排房与清扫」卡 */
export function VipQueueRules({ draft, onChange }: { draft: QueueDraft; onChange: (d: QueueDraft) => void }) {
  const set = (patch: Partial<QueueDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="space-y-3 border-t border-line pt-4" data-testid="rc-rule-vip">
      <h3 className="text-[14px] font-bold text-ink">VIP 队列（房态优化需求 6）</h3>
      <ConfirmCheck checked={draft.vipEnabled} onChange={(v) => set({ vipEnabled: v })}>
        开单时可以勾「加入 VIP 队列」：先开房、等技师的客人里 VIP 先排；VIP 也能点钟（指定技师）。关掉以后开单不再给勾（默认开）
      </ConfirmCheck>
      <ConfirmCheck checked={draft.vipByGrade} onChange={(v) => set({ vipByGrade: v })}>
        同是 VIP 的，会员等级高的先排，等级一样再按登记先后；不勾就只按登记先后（默认勾）
      </ConfirmCheck>
      <Field label="VIP 候排提醒（分钟）" htmlFor="rc-rule-vip-alert" hint="VIP 开了房、超过这么久还没排到技师，房态中心标红提醒；填 0 不提醒（默认 10）" className="max-w-xs">
        <Input id="rc-rule-vip-alert" inputMode="numeric" className="num" value={draft.vipAlert} onChange={(e) => set({ vipAlert: digits(e.target.value) })} data-testid="rc-rule-vip-alert" />
      </Field>
    </div>
  );
}

/** 待查（店主 2026-12-14）——「排房与清扫」卡 */
export function InspectRules({ draft, onChange }: { draft: QueueDraft; onChange: (d: QueueDraft) => void }) {
  const set = (patch: Partial<QueueDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="space-y-3 border-t border-line pt-4" data-testid="rc-rule-inspect">
      <h3 className="text-[14px] font-bold text-ink">待查</h3>
      <ConfirmCheck checked={draft.inspectStep} onChange={(v) => set({ inspectStep: v })}>
        清洁完成以后要查房：待清 → 清洁完成 → 待查 → 查房完成 → 空闲。待清的派给清房员、待查的派给查房员（房态页上各有名单、一键分配）；查房完成以前不能开房。关掉以后清洁完成直接空闲（默认开）
      </ConfirmCheck>
    </div>
  );
}

/** 按导入的房间价格结房费（店主 2026-12-11）——「开房与计费」卡；第 3 批换成房型收费后去掉（FJ15） */
export function RoomPriceRules({ draft, onChange }: { draft: PriceDraft; onChange: (d: PriceDraft) => void }) {
  const set = (patch: Partial<PriceDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="space-y-3 border-t border-line pt-4" data-testid="rc-rule-room-price">
      <h3 className="text-[14px] font-bold text-ink">按导入的房间价格结房费</h3>
      <ConfirmCheck checked={draft.priceEnabled} onChange={(v) => set({ priceEnabled: v })}>
        「新房费计价」打开以前开的房，结束（退房、自动转待清）时按以前导入的「房间价格」结房费：从开房到结束算时间，起步价含的时间以内收起步价，超时按超时价一段一段加、有封顶的不超封顶；
        退房时先把房费给前台看、确认了才退，房费记进先登记的那位客人的消费里。以前没导入过这类房的价的，照下面「房间按时间计费」的规则（默认开）。「新房费计价」打开以后开的房照价格表，不看这一项
      </ConfirmCheck>
      <p className="text-[12.5px] text-ink-3" data-testid="rc-rule-party-price">
        开单即占用的轰趴房、派对房，价格表里设了收法的照价格表、不看这一项；没设的才看：房号写在以前导入的「轰趴房」里的，结束使用时按那几档（6 小时、12
        小时、包天）收一条房费——盖得住用的时间的几档里收最便宜的一档，包天算 24 小时，超出最长一档的一档一档收，宽限用下面这个分钟数
      </p>
      <Field label="超时宽限（分钟）" htmlFor="rc-rule-price-grace" hint="超出起步价含的时间不到这么多分钟不加收；超了的从起步时间满了开始算（默认 10）" className="max-w-xs">
        <Input id="rc-rule-price-grace" inputMode="numeric" className="num" value={draft.priceGrace} onChange={(e) => set({ priceGrace: digits(e.target.value) })} data-testid="rc-rule-price-grace" />
      </Field>
    </div>
  );
}

/** 今日过夜标准（店主 2026-12-15 需求 2）——「开房与计费」卡 */
export function OvernightRules({ draft, onChange }: { draft: PriceDraft; onChange: (d: PriceDraft) => void }) {
  const set = (patch: Partial<PriceDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="space-y-2 border-t border-line pt-4" data-testid="rc-rule-overnight">
      <h3 className="text-[14px] font-bold text-ink">今日过夜标准</h3>
      <p className="text-[12.5px] text-ink-3">
        房费照上面的价照常算。退房、收银台结账时，系统把这间房客人的按摩（价目表按摩那几个板块，打折、改价以后的）加起来：到了这个数，前厅可以点「免房费（已达过夜标准）」把这间房的房费免掉；
        没到不能免，房费那一行也不能赠送、打折、改价。空着就是不设，一律不能免。
      </p>
      <Field label="按摩满多少（元）" htmlFor="rc-rule-overnight" hint="改了马上按新的算；已经免了的不变" className="max-w-xs">
        <MoneyInput id="rc-rule-overnight" value={draft.overnight} onChange={(e) => set({ overnight: e.target.value })} placeholder="不设" data-testid="rc-rule-overnight" />
      </Field>
      <UnpricedRooms />
    </div>
  );
}

/** 需求 2：技师房里定不出房费的，提醒店主到价格表设收法（旧「房间价格」已停用，不能再往那里补） */
function UnpricedRooms() {
  const q = useQuery({
    queryKey: ['admin', 'room-center-rules', 'unpriced-rooms'],
    queryFn: () => api.get<{ spaceId: number; code: string; category: string; tabled: boolean }[]>('/api/admin/room-center-rules/unpriced-rooms'),
  });
  if (!q.data?.length) return null;
  const list = (tabled: boolean) =>
    q.data
      .filter((r) => r.tabled === tabled)
      .map((r) => `${r.code}（${r.category}）`)
      .join('、');
  const [waiting, missing] = [list(true), list(false)];
  return (
    <Notice tone="warning" title={`${q.data.length} 间技师房定不出房费`} data-testid="rc-rule-unpriced">
      {waiting && <p>{waiting}：价格表里定了价，打开「新房费计价」以后开的房才照它收；现在照「房间按时间计费」的规则收，没设的不收房费。</p>}
      {missing && <p>{missing}：价格表里还没设收法，房费可能收不到，请到「房间 → 价格表」设好。</p>}
    </Notice>
  );
}
