// 后台「房态中心规则」里 2026-12-11 房态优化加的三块（docs/CRM_ROOM_FLOW.md 第 34、35、37 节）：
//   VIP 队列（需求 6）——开不开、同是 VIP 按不按等级、候排多久标红；
//   不加入自动排房的房间（需求 10）——敲房号，顿号分开；
//   按导入的房间价格结房费（店主追加第 2、3 条）——开不开、超时宽限几分钟。默认值都是「待确认」（PENDING_DECISIONS RF42、RF43、RF45）。

import type { RoomCategoriesAdmin } from '@shared/room-center';
import type { RoomCenterRules } from '@shared/room-center-rules';
import { MAX_AUTO_EXCLUDED } from '@shared/room-center-rules';
import { ConfirmCheck, Field, Input } from '../../components/ui';

export interface ExtraDraft {
  vipEnabled: boolean;
  vipByGrade: boolean;
  vipAlert: string;
  /** 不加入自动排房的房号，顿号分开 */
  excluded: string;
  priceEnabled: boolean;
  priceGrace: string;
}

type Space = RoomCategoriesAdmin['spaces'][number];

/** 规则里存的是空间编号；页面上按房号写 */
export const toExtraDraft = (r: RoomCenterRules, spaces: readonly Space[] = []): ExtraDraft => ({
  vipEnabled: r.vipQueue.enabled,
  vipByGrade: r.vipQueue.byGrade,
  vipAlert: String(r.vipQueue.alertMinutes),
  excluded: r.autoExcluded.map((id) => spaces.find((s) => s.spaceId === id)?.code ?? `#${id}`).join('、'),
  priceEnabled: r.roomPrice.enabled,
  priceGrace: String(r.roomPrice.graceMinutes),
});

const splitCodes = (v: string) => [
  ...new Set(
    v
      .split(/[、,，\s]+/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];
/** 一个房号认哪间：显示的房号、台账里的空间编码；台账里找不到的旧编号写成「#编号」 */
const resolve = (c: string, spaces: readonly Space[]) => {
  const old = /^#(\d+)$/.exec(c);
  return old ? spaces.find((s) => s.spaceId === Number(old[1])) : spaces.find((s) => !s.table && (s.code === c || s.spaceCode === c));
};

/** 房号 → 空间编号；写错的抛出来让页面提示 */
export function fromExtraDraft(d: ExtraDraft, spaces: readonly Space[], minutes: (v: string, label: string) => number): Pick<RoomCenterRules, 'vipQueue' | 'autoExcluded' | 'roomPrice'> {
  const ids: number[] = [];
  const unknown: string[] = [];
  for (const c of splitCodes(d.excluded)) {
    const hit = resolve(c, spaces);
    if (hit) ids.push(hit.spaceId);
    else unknown.push(c);
  }
  if (unknown.length) throw new Error(`不加入自动排房：没有房间「${unknown.join('、')}」，看看房号写对没有`);
  if (ids.length > MAX_AUTO_EXCLUDED) throw new Error(`不加入自动排房最多 ${MAX_AUTO_EXCLUDED} 间`);
  return {
    vipQueue: { enabled: d.vipEnabled, byGrade: d.vipByGrade, alertMinutes: minutes(d.vipAlert, 'VIP 候排提醒') },
    autoExcluded: [...new Set(ids)],
    roomPrice: { enabled: d.priceEnabled, graceMinutes: minutes(d.priceGrace, '房费超时宽限') },
  };
}

export function RoomCenterRulesExtra({ draft, spaces, onChange }: { draft: ExtraDraft; spaces: readonly Space[]; onChange: (d: ExtraDraft) => void }) {
  const set = (patch: Partial<ExtraDraft>) => onChange({ ...draft, ...patch });
  const digits = (v: string) => v.replace(/[^\d]/g, '');
  // 台账里找不到的房号（写错了、停用了），保存前提示
  const stale = spaces.length ? splitCodes(draft.excluded).filter((c) => !resolve(c, spaces)) : [];
  return (
    <>
      <div className="space-y-3 border-t border-line pt-4" data-testid="rc-rule-vip">
        <h3 className="text-[14px] font-bold text-ink">VIP 队列（房态优化需求 6）</h3>
        <ConfirmCheck checked={draft.vipEnabled} onChange={(v) => set({ vipEnabled: v })}>
          开单时可以勾「加入 VIP 队列」：先开房、等技师的客人里 VIP 先排；VIP 也能点钟（指定技师）。关掉以后开单不再给勾（默认开，待确认）
        </ConfirmCheck>
        <ConfirmCheck checked={draft.vipByGrade} onChange={(v) => set({ vipByGrade: v })}>
          同是 VIP 的，会员等级高的先排，等级一样再按登记先后；不勾就只按登记先后（默认勾，待确认）
        </ConfirmCheck>
        <Field label="VIP 候排提醒（分钟）" htmlFor="rc-rule-vip-alert" hint="VIP 开了房、超过这么久还没排到技师，房态中心标红提醒；填 0 不提醒（默认 10，待确认）" className="max-w-xs">
          <Input id="rc-rule-vip-alert" inputMode="numeric" className="num" value={draft.vipAlert} onChange={(e) => set({ vipAlert: digits(e.target.value) })} data-testid="rc-rule-vip-alert" />
        </Field>
      </div>

      <div className="space-y-2 border-t border-line pt-4" data-testid="rc-rule-auto-excluded">
        <h3 className="text-[14px] font-bold text-ink">不加入自动排房的房间（房态优化需求 10）</h3>
        <p className="text-[12.5px] text-ink-3">开单不选房间时系统按房型挑一间空闲的；这里列的房间自动排房、排队等房都跳过（VIP 专用房、维修备用房之类），前台手动敲房号照样能开（待确认）。</p>
        <Field label="房号" htmlFor="rc-rule-excluded" hint="多个用顿号分开，例如 S301、S302；空 = 所有房间都参加自动排房" className="max-w-xl">
          <Input id="rc-rule-excluded" value={draft.excluded} onChange={(e) => set({ excluded: e.target.value })} placeholder="例如 S301、S302" data-testid="rc-rule-excluded" />
        </Field>
        {stale.length > 0 && <p className="text-[12.5px] text-warn">「{stale.join('、')}」在台账里找不到了（停用或改了房号），保存前删掉或改成现在的房号。</p>}
      </div>

      <div className="space-y-3 border-t border-line pt-4" data-testid="rc-rule-room-price">
        <h3 className="text-[14px] font-bold text-ink">按导入的房间价格结房费（店主 2026-12-11）</h3>
        <ConfirmCheck checked={draft.priceEnabled} onChange={(v) => set({ priceEnabled: v })}>
          房间结束（退房、自动转待清）时按价目表「房间价格」里这类房的价结房费：从开房到结束算时间，起步价含的时间以内收起步价，超时按超时价一段一段加、有封顶的不超封顶；
          退房时先把房费给前台看、确认了才退，房费记进先登记的那位客人的消费里。价目表里没有这类房间价格的，照下面「房间按时间计费」的规则（默认开，待确认）
        </ConfirmCheck>
        <p className="text-[12.5px] text-ink-3" data-testid="rc-rule-party-price">
          开单即占用的轰趴房、派对房也看这一项：房号写在价目表「轰趴房」里的，结束使用时按那几档（6 小时、12 小时、包天）收一条房费——盖得住用的时间的几档里收最便宜的一档，包天算 24
          小时，超出最长一档的一档一档收，宽限用下面这个分钟数（2026-12-11，待确认）
        </p>
        <Field label="超时宽限（分钟）" htmlFor="rc-rule-price-grace" hint="超出起步价含的时间不到这么多分钟不加收；超了的从起步时间满了开始算（默认 10，待确认）" className="max-w-xs">
          <Input
            id="rc-rule-price-grace"
            inputMode="numeric"
            className="num"
            value={draft.priceGrace}
            onChange={(e) => set({ priceGrace: digits(e.target.value) })}
            data-testid="rc-rule-price-grace"
          />
        </Field>
      </div>
    </>
  );
}
