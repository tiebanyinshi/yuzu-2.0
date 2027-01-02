/**
 * 点单页：这一单送到哪张桌、餐厅的菜要不要先选桌（试营业前排查，2026-12-31）。和服务端 prepareDiningOrder 一个口径：
 *   · 平板刷手牌开的台：选了这张手牌，菜记在手牌上、送到那张桌（下单带 tagTable，服务端核对还是那次开台）；
 *   · 没开台的手牌点餐厅的菜要先选桌（SM17）：加这道菜的时候就问桌号，不等整单提交了才被拒、把饮品一起带下水；
 *   · 餐厅的酒水谁点都不用选桌，记在手牌上（店主 2027-01-02 MX14，原来只有娱乐部可以，issue #1230）；送到客房、房间点单不算。
 */
import { isRestaurantDrinkSlot, type DiningGuest, type MenuDish, type TablesBoard } from '@shared/dining';
import { ORDER_SWITCHES } from '@shared/room-orders';
import { cn } from '../../lib/utils';
import type { useToast } from '../../components/Toast';
import type { useAsk } from './deskKit';
import { closedText, guestAtTagTable, type FoundTarget, type RoomGuest } from './dishOrderKit';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { keepCartFor, type CartLine, type Target } from './orderDeskCart';

export interface SeatRules {
  tablesOn: boolean;
  /** 只能在餐厅点酒水的岗位（orderDrinksOnly） */
  drinksOnly: boolean;
  /** 住店客人选了「送到客房」 */
  toRoom: boolean;
}
/** 点给手牌、又不是送房间的：这时才论桌 */
export const inDining = (t: Target | null, c: SeatRules): DiningGuest | null => (t?.kind === 'guest' && c.tablesOn && !t.room && !t.g.deliverRoom && !(c.toRoom && t.g.roomNo) ? t.g : null);
const byTag = (t: Target | null, c: SeatRules): DiningGuest | null => (c.drinksOnly ? null : inDining(t, c));

/** 这一单送到哪张桌（这张手牌开着的台）；没开台、送房间的为 null */
export const seatOf = (t: Target | null, c: SeatRules): NonNullable<DiningGuest['table']> | null => byTag(t, c)?.table ?? null;
/** 这位客人点餐厅的菜得先选桌 */
export const lacksSeat = (t: Target | null, c: SeatRules): boolean => {
  const g = byTag(t, c);
  return !!g && !g.table;
};
type Slot = Pick<MenuDish, 'outlet'> & { group?: string };
/** 要先选桌的：餐厅的菜。餐厅的酒水不用（和服务端 dishesNeedingTable 一个口径；临时项目没有小分类，算菜） */
export const isTableDish = (d: Slot | null) => d?.outlet === 'restaurant' && !isRestaurantDrinkSlot({ outlet: d.outlet, group: d.group ?? '' });
/** 点给谁：「桌 A01」「房 301（手牌 A8062）」「手牌 A8062 · 桌 A05」（平板开着台、这一单送过去的）；还没选为空 */
export const whoText = (t: Target | null, seat: { name: string } | null): string =>
  !t ? '' : t.kind === 'table' ? `桌 ${t.name}` : t.room ? `房 ${t.room.code}（手牌 ${t.g.tagCode}）` : `手牌 ${t.g.tagCode}${seat ? ` · 桌 ${seat.name}` : ''}`;

type Table = TablesBoard['tables'][number];
/** 敲的桌号是哪张桌（忽略大小写，a5 认 A05；对得上几张的不猜） */
export function tableNamed(raw: string, tables: readonly Table[]): Table | null {
  const plain = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '');
  const loose = (s: string) => plain(s).replace(/([A-Z]*)0+(\d)/, '$1$2');
  const exact = tables.find((t) => plain(t.name) === plain(raw));
  if (exact) return exact;
  const hits = tables.filter((t) => loose(t.name) === loose(raw));
  return hits.length === 1 ? hits[0]! : null;
}

/** 去桌台页给这张桌开台：选中这张桌，问主牌时先填好这张手牌（试营业前排查，2026-12-31：原来只跳过去，桌号、手牌都要重敲） */
export const openTableHref = (tableId: number, tagCode: string) => `${FRONTLINE_PATHS.tables}?pick=${tableId}&tag=${encodeURIComponent(tagCode)}`;

/**
 * 餐厅的菜要选桌：就地问桌号，答到一张开着的桌为止。返回改点给谁；href 是去桌台页开台的地址（菜篮先记着这张桌）；按 Esc 不点了为 null。
 * 敲的是别的客人刷手牌开的台：菜会记在那张手牌上，先说清楚再换
 */
export async function askSeat(o: {
  kit: ReturnType<typeof useAsk>;
  toast: ReturnType<typeof useToast>;
  /** 现在的桌台看板（别人刚开的台也认得出） */
  tables: () => Promise<readonly Table[]>;
  target: Extract<Target, { kind: 'guest' }>;
  dish: string;
  /** 问的这一道，还没进菜篮：去开台时一起留着。null 是要选做法、称重时价的，留不下，回来再点；不带是已经在菜篮里了（下单时才问的） */
  line?: CartLine | null;
  /** 单里已经有东西了 */
  hasCart: boolean;
  staffId: number;
}): Promise<FoundTarget | { href: string } | null> {
  const { tagCode, roomNo } = o.target.g;
  const back = '开好台从那一桌点「加菜」回来';
  const cart = o.hasCart ? '这一单先留着，' : '';
  const kept = o.line ? `；「${o.dish}」${o.hasCart ? '和这一单都' : ''}先留着，${back}接着点` : o.line === null ? `；${cart}${back}，「${o.dish}」再点一次` : cart && `；${cart}${back}接着点`;
  const hints = [roomNo ? `要送到客房的，按 Esc 再点「送到客房 ${roomNo}」` : '', o.hasCart ? '单里的饮品要挂手牌的，按 Esc 先把那几样下了' : ''].filter(Boolean);
  for (;;) {
    const raw = await o.kit.askFor({
      title: '客人坐哪桌',
      prompt: `「${o.dish}」是餐厅的菜，手牌 ${tagCode} 还没有开台，厨房不知道送到哪张桌。敲桌号回车，改点给那张桌${hints.length ? `（${hints.join('；')}）` : ''}`,
      placeholder: '桌号，例如 A05',
    });
    if (!raw?.trim()) return null;
    const t = tableNamed(raw, await o.tables());
    if (!t) {
      o.toast({ tone: 'error', title: `没有桌「${raw.trim()}」`, body: '核对一下桌号再敲一次' });
      continue;
    }
    const s = t.session;
    if (!s) {
      const next = await o.kit.askFor({
        title: '这张桌还没开台',
        prompt: `桌 ${t.name} ${t.state === 'dirty' ? '还没清台' : t.state === 'maintenance' ? '在维修' : '是空的'}：先到桌台页开台，开好以后在那一桌点「加菜」`,
        options: [
          { label: '去桌台页', sub: `选中桌 ${t.name}、带上手牌 ${tagCode}${kept}`, value: 'desk' },
          { label: '换一张桌', value: 'again' },
        ],
      });
      if (next === 'desk') return (keepCartFor(o.staffId, t.name, o.line ? { target: o.target, line: o.line } : null), { href: openTableHref(t.id, tagCode) });
      if (next === null) return null;
      continue;
    }
    if (s.kind !== 'tag') return { kind: 'table', sessionId: s.id, name: t.name, guests: s.guests, label: s.memberName ?? s.guestLabel };
    const pick = await o.kit.askFor({
      title: '这张桌挂的是别的手牌',
      prompt: `桌 ${t.name} 是手牌 ${s.tagCode ?? ''} 刷平板开的台：在这张桌点的菜都记在手牌 ${s.tagCode ?? ''} 上`,
      options: [
        { label: `记到手牌 ${s.tagCode ?? ''}`, sub: `送到桌 ${t.name}`, value: 'yes' },
        { label: '换一张桌', value: 'again' },
      ],
    });
    if (pick === null) return null;
    if (pick === 'yes') return guestAtTagTable(t, o.toast);
  }
}

/** 单里有那间房没开放的几处的菜：下了会被拒，下单键上写为什么、该怎么点（试营业前排查，2026-12-31）；下得了的为 null */
export function closedProblem(t: { kind: 'guest'; g: RoomGuest } | { kind: 'table' } | null, lines: readonly { dish: Slot | null }[]): string | null {
  // 单里餐厅的都是酒水：改敲手牌就能下，不用选桌
  const food = lines.some((l) => isTableDish(l.dish));
  const c =
    t?.kind === 'guest'
      ? closedText(
          food ? t.g : { ...t.g, roomClosed: t.g.roomClosed?.map((x) => ({ ...x, byTag: true })) },
          ORDER_SWITCHES.filter((o) => lines.some((l) => l.dish?.outlet === o)),
        )
      : null;
  return c && `${c.title}：${c.how}`;
}

/** 按房号选的客人写一行：送到哪间房；那间房没开放点单的一直写着、写怎么点（选人时弹过同一句，弹完就没了；试营业前排查，2026-12-31） */
export function RoomLine({ g, spot }: { g: DiningGuest; /** 从康美养生的房间点进来的：只列这间房开着的几处，不用写 */ spot: boolean }) {
  const c = spot ? null : closedText(g, ORDER_SWITCHES);
  return (
    <>
      {g.deliverRoom && !c?.all && <p className="mt-1.5 text-[12.5px] font-semibold text-pine">送到 {g.deliverRoom} 房（出品单写房号）</p>}
      {c && (
        <p className="mt-1.5 text-[12.5px] font-semibold text-clay" data-testid="order-room-closed">
          {c.title}：{c.how}
        </p>
      )}
    </>
  );
}

/** 点给手牌时写一行：送到哪张桌（点一下改成自己来取）；没开台的写清楚点餐厅的菜会先问桌号 */
export function SeatLine(p: {
  /** 这张手牌开着的台；seat 是这一单真的送过去（没有就是客人自己来取） */
  open: NonNullable<DiningGuest['table']> | null;
  seat: NonNullable<DiningGuest['table']> | null;
  lacks: boolean;
  onToggle: () => void;
}) {
  if (p.lacks)
    return (
      <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="order-no-seat">
        这张手牌没有开台：点餐厅的菜会先问坐哪桌，酒水直接记手牌
      </p>
    );
  if (!p.open) return null;
  return (
    <button
      type="button"
      onClick={p.onToggle}
      aria-pressed={!!p.seat}
      className={cn('tap relative mt-1.5 min-h-8 rounded-full border px-3 py-1 text-left text-[12.5px] font-semibold', p.seat ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2')}
      data-testid="order-to-seat"
    >
      {p.seat ? `送到桌 ${p.open.name}（平板开的台，出品单写桌号）` : `送到桌 ${p.open.name}？点一下（现在是客人自己来取）`}
    </button>
  );
}
