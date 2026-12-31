/**
 * CRM 房态流程优化 P03 需求 4（店主 2026-12-08）：刷了手牌，安排这一单的框里多一块客人信息（只读）——
 * ① 手牌、姓名、性别、联系方式（会员手机号打码）；② 这次在店的消费分「餐饮娱乐」「按摩项目」两类（金额、件数、最近一笔的时刻）；
 * ③ 前台登记的备注原样。数据只是这一次来访的（服务端 lookupGuest 的 profile）。
 * 第二份文档需求 7（店主 2026-12-09）：①手牌、姓名、性别、联系方式只在「这一单」最上面的手牌一行写一次，这一块不再重复，只留消费与备注。
 * 店主 2026-12-10：手牌、入场与这几行合成一块放在「这一单」最上面（OrderBox 的客人信息块，另一个底色）；
 * 没有消费的照样两行写「¥0.00 0 件」「¥0.00 0 项」，没有备注写「无」（不再写「暂无消费」「无备注」）。
 * 店主 2026-12-16：再加「上次备注」——这次在店早先安排项目时写的备注（服务端 lookupGuest 的 itemNotes），到另一间房再安排时看得到。
 */
import { formatYuan } from '@shared/money';
import type { RoomGuestItemNote, RoomGuestLookup, RoomGuestSpend } from '@shared/room-center';
import { formatTime } from '../../lib/utils';

/** 客人信息块里每一行左边的名目（「餐饮娱乐」四个字放得下） */
export const GUEST_LABEL = 'w-16 shrink-0 text-ink-3';

function SpendLine({ label, unit, s, showMoney }: { label: string; unit: string; s: RoomGuestSpend; showMoney: boolean }) {
  return (
    <p className="flex items-baseline gap-2" data-testid={`room-guest-spend-${label}`}>
      <span className={GUEST_LABEL}>{label}</span>
      <span className="num flex min-w-0 flex-1 flex-wrap gap-x-4 text-ink">
        {showMoney && <b>{formatYuan(s.amount)}</b>}
        <span>
          {s.count} {unit}
        </span>
        {s.lastAt && <span className="text-ink-3">最近 {formatTime(s.lastAt)}</span>}
      </span>
    </p>
  );
}

/** 一条上次备注写在哪：房间 · 项目（康美部的账户不给项目）· 登记的时刻 */
const itemNoteWhere = (n: RoomGuestItemNote) => [n.room, n.item, formatTime(n.at)].filter(Boolean).join(' · ');

/**
 * 上次备注（店主 2026-12-16）：新的在前，一条一行，写的什么在前、写在哪间房几点在后（浅色）。
 * 旧版服务端回的没有 itemNotes，当没有
 */
export function GuestItemNotes({ guest, testId }: { guest: RoomGuestLookup; testId: string }) {
  const notes = guest.itemNotes ?? [];
  if (!notes.length) return null;
  return (
    <ul className="grid gap-0.5" data-testid={testId}>
      {notes.map((n, i) => (
        <li key={`${n.at}-${i}`} className="break-words whitespace-pre-wrap">
          <span className="text-ink">{n.note}</span>
          <span className="num ml-1.5 text-ink-3">{itemNoteWhere(n)}</span>
        </li>
      ))}
    </ul>
  );
}

/** 这次的消费与前台备注、上次备注（放进「这一单」最上面的客人信息块里） */
export function GuestProfileBox({ guest, showMoney }: { guest: RoomGuestLookup; showMoney: boolean }) {
  const p = guest.profile;
  return (
    <div className="contents" data-testid="room-guest-profile">
      {p.hidden ? (
        // 康美部不看客人的消费与前台备注（FT-13）：写明看不到。原来写「按摩项目 0 项」「备注 无」，会当成客人没做过、前台没交代（kang4-1）
        <p className="flex items-baseline gap-2" data-testid="room-guest-hidden">
          <span className={GUEST_LABEL}>备注</span>
          <span className="min-w-0 flex-1 text-ink-3">前台写的备注、这次的消费，这个账号看不到，要看请问前厅</span>
        </p>
      ) : (
        <>
          <SpendLine label="餐饮娱乐" unit="件" s={p.dining} showMoney={showMoney} />
          <SpendLine label="按摩项目" unit="项" s={p.massage} showMoney={showMoney} />
          <p className="flex items-baseline gap-2">
            <span className={GUEST_LABEL}>备注</span>
            <span className="min-w-0 flex-1 break-words whitespace-pre-wrap text-ink" data-testid="room-guest-remark">
              {p.remark || '无'}
            </span>
          </p>
        </>
      )}
      <div className="flex items-baseline gap-2">
        <span className={GUEST_LABEL}>上次备注</span>
        <div className="min-w-0 flex-1 text-ink">{guest.itemNotes?.length ? <GuestItemNotes guest={guest} testId="room-guest-item-notes" /> : <span data-testid="room-guest-item-notes">无</span>}</div>
      </div>
    </div>
  );
}
