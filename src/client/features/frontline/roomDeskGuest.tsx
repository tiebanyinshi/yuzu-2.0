/**
 * CRM 房态流程优化 P03 需求 4（店主 2026-12-08）：刷了手牌，安排这一单的框里多一块客人信息（只读）——
 * ① 手牌、姓名、性别、联系方式（会员手机号打码）；② 这次在店的消费分「餐饮娱乐」「按摩项目」两类（金额、件数、最近一笔的时刻），没有写「暂无消费」；
 * ③ 前台登记的备注原样，没有写「无备注」。数据只是这一次来访的（服务端 lookupGuest 的 profile）。
 */
import { formatYuan } from '@shared/money';
import type { RoomGuestLookup, RoomGuestSpend } from '@shared/room-center';
import { formatTime } from '../../lib/utils';

function SpendLine({ label, s, showMoney }: { label: string; s: RoomGuestSpend; showMoney: boolean }) {
  return (
    <p className="flex items-baseline gap-2" data-testid={`room-guest-spend-${label}`}>
      <span className="w-16 shrink-0 text-ink-3">{label}</span>
      {s.count > 0 ? (
        <span className="num">
          {showMoney ? <b className="text-ink">{formatYuan(s.amount)}</b> : null}
          {showMoney ? ' · ' : ''}
          {s.count} 件{s.lastAt ? ` · 最近 ${formatTime(s.lastAt)}` : ''}
        </span>
      ) : (
        <span className="text-ink-3">—</span>
      )}
    </p>
  );
}

export function GuestProfileBox({ guest, showMoney }: { guest: RoomGuestLookup; showMoney: boolean }) {
  const p = guest.profile;
  const none = p.dining.count === 0 && p.massage.count === 0;
  return (
    <section className="mt-2 space-y-1 rounded-lg border border-line bg-paper-2 px-3 py-2 text-[12.5px] text-ink-2" aria-label="客人信息" data-testid="room-guest-profile">
      <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
        <b className="num text-ink">手牌 {guest.tagCode}</b>
        <span className="font-semibold text-ink">{guest.guest}</span>
        <span>{p.gender}</span>
        <span className="num">{p.phone ?? '没有联系方式'}</span>
      </p>
      {none ? (
        <p className="text-ink-3" data-testid="room-guest-nospend">
          暂无消费
        </p>
      ) : (
        <>
          <SpendLine label="餐饮娱乐" s={p.dining} showMoney={showMoney} />
          <SpendLine label="按摩项目" s={p.massage} showMoney={showMoney} />
        </>
      )}
      <p className="flex items-baseline gap-2">
        <span className="w-16 shrink-0 text-ink-3">备注</span>
        <span className="min-w-0 break-words whitespace-pre-wrap" data-testid="room-guest-remark">
          {p.remark || '无备注'}
        </span>
      </p>
    </section>
  );
}
