/**
 * 收银台（CashierDeskPage）消费明细上面的几条结账前提醒（8.3.21 换到原地址之前补的，同旧版结账框里的那几块）：
 * ① 钟房还没结束的钟：列出哪位技师、哪个项目，还没上钟的可以就地勾「确实做完了」（和收款时「再按一次回车」共用一个确认）；
 * ② 点的菜还没上齐（不拦结账）；
 * ③ 还住着客房：有客房权限的就地退房（柚子的退房框：补挂房费、押金原路退）；
 * ④ 开着的房间使用单：按时长收费的就地「结束使用并挂房费」，不计费的结账后自动结束；
 * ⑤ 团队套餐按成交价收（店主 2026-12-11 TD7–TD10）：实到、保底、这次收几人保底差额，结完不能再发牌；不能结的原因；
 * ⑥ 这几张牌当「主牌」的桌上还有餐费没结（2026-12-31 试营业前排查）：餐费记在桌上、不在手牌账单里，写桌号、金额，一键到那张桌去收。
 * 退房、结束使用的接口、操作编号与「结果待确认」都在柚子原来的两个框里（CloseStayById、EndUsageById），这里只负责打开、完了重新核对。
 * 有两类以上时合成一条「提醒（N）」，默认收起、只写每类一个短名，点开再看（CX59 G3：提醒一多，中栏明细被挤没）；展开时限高、自己滚。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ChevronDown } from 'lucide-react';
import { LogOut, UtensilsCrossed } from 'lucide-react';
import { minutesText } from '@shared/benefits';
import type { CheckoutPreview } from '@shared/checkout';
import { KITCHEN_STATUS_LABELS } from '@shared/dining';
import { formatYuan } from '@shared/money';
import { useCan } from '../../lib/session';
import { Button, Notice } from '../../components/ui';
import { cn } from '../../lib/utils';
import { tableBillText } from './cashierDeskPreSettle';
import { CloseStayById } from './CloseStayDialog';
import { EndUsageById } from './CloseUsageDialog';
import { FRONTLINE_PATHS } from './frontlinePaths';

type Item = { key: string | number; text: ReactNode; action?: ReactNode };

/** 一条提醒：标题 + 逐行列出（行尾可以带一个按钮） */
function NoticeList({ testId, tone, title, items, children }: { testId: string; tone: 'warning' | 'info'; title: string; items: Item[]; children?: ReactNode }) {
  return (
    <div data-testid={testId}>
      <Notice tone={tone} title={title}>
        <ul className="mt-1 space-y-1">
          {items.map((it) => (
            <li key={it.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{it.text}</span>
              {it.action}
            </li>
          ))}
        </ul>
        {children}
      </Notice>
    </div>
  );
}

const Code = ({ children }: { children: ReactNode }) => <span className="num font-semibold">{children}</span>;

/** 5e-4a（JG52 待确认）：轰趴房一步「结束并结账」的房费不打会员折扣、不进券和团购券的抵扣 */
export const PARTY_ONE_STEP_HINT = '用团购券、会员折扣请先结束使用再结账';

export function CashierDeskNotices({
  p,
  unstartedOk,
  setUnstartedOk,
  locked,
  onRoomDone,
  onDialog,
  leaving = false,
  paying = false,
}: {
  p: CheckoutPreview;
  /** 已确认的「没上钟的钟单」（钟单号用逗号连起来）；和收款时再按一次回车是同一个确认 */
  unstartedOk: string;
  setUnstartedOk: (x: string) => void;
  locked: boolean;
  /** 退完房、结束使用以后：重新核对、刷新手牌 */
  onRoomDone: () => void;
  /** 退房、结束使用的框开着没有：开着时页面不认刷卡（同别的框，免得滴卡换掉框后面的客人、卡号敲不进框里） */
  onDialog: (open: boolean) => void;
  /** CX82：只勾了团员、走团员离场：套餐的拦截不适用（团员离场只收套餐外的，套餐由主手牌最后一起结），不写「现在还不能结」 */
  leaving?: boolean;
  /** 收款中：不给「去这张桌」（离开这一页，收到一半的就没了） */
  paying?: boolean;
}) {
  const can = useCan();
  const navigate = useNavigate();
  const roomOk = can('room.operate');
  const [stayId, setStayId] = useState<number | null>(null);
  const [usageId, setUsageId] = useState<number | null>(null);
  const [unfold, setUnfold] = useState(false);
  const dialogOpen = stayId !== null || usageId !== null;
  useEffect(() => {
    onDialog(dialogOpen);
    return () => onDialog(false);
  }, [dialogOpen, onDialog]);
  const sessions = p.sessions ?? [];
  const waitingKey = sessions
    .filter((s) => s.status === 'waiting')
    .map((s) => s.sessionNo)
    .join(',');
  const rooms = p.rooms ?? [];
  const priced = (p.usages ?? []).filter((u) => u.priced);
  const plain = (p.usages ?? []).filter((u) => !u.priced);
  const dishes = p.dishes ?? [];
  const tables = p.tables ?? [];
  const deals = (p.groupDeals ?? []).map((g) => (leaving ? { ...g, blockers: [] } : g)).filter((g) => g.note || g.blockers.length > 0);
  // 5e-4a（JG45）：能在收银台一步「退房并结账」的（门店打开了「新房费计价」、没押金、有客房权限）
  const oneStep = (r: (typeof rooms)[number]) => roomOk && r.due != null;
  // 5e-4a：能在收银台一步「结束并结账」的（按价格表开的轰趴房、门店打开了「新房费计价」、有客房权限）
  const usageOneStep = (u: (typeof priced)[number]) => roomOk && !u.guest && u.due != null;
  const noRoomRight = <span className="text-[12px] text-ink-3">请有客房权限的同事处理</span>;
  const done = () => {
    setStayId(null);
    setUsageId(null);
    onRoomDone();
  };
  const kinds = [
    deals.length > 0 && '团队套餐',
    tables.length > 0 && '桌上还有餐费没结',
    sessions.length > 0 && (waitingKey ? '技师没上钟' : '技师在钟上'),
    dishes.length > 0 && '菜没上齐',
    rooms.length > 0 && '客房没退',
    priced.length > 0 && '计时房间没结束',
    plain.length > 0 && '派对房开着',
  ].filter((k): k is string => !!k);
  if (!kinds.length) return null;
  const folded = kinds.length > 1 && !unfold;
  return (
    <div className={cn('space-y-2 border-b border-line px-5 py-3', !folded && kinds.length > 1 && 'max-h-[45dvh] overflow-y-auto')} data-testid="bill-notices" data-no-swipe>
      {kinds.length > 1 && (
        <button
          type="button"
          onClick={() => setUnfold((x) => !x)}
          aria-expanded={!folded}
          className="flex min-h-9 w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-[10px] border border-ember bg-ember-soft px-3 py-1.5 text-left text-[13px]"
          data-testid="bill-notices-toggle"
        >
          <span className="font-bold text-ember-deep">提醒（{kinds.length}）</span>
          <span className="text-ink-2">{kinds.join(' · ')}</span>
          <span className="ml-auto flex items-center gap-1 font-semibold text-ink-3">
            {folded ? '展开' : '收起'}
            <ChevronDown className={cn('size-4 transition-transform', !folded && 'rotate-180')} />
          </span>
        </button>
      )}
      {!folded && (
        <>
          {deals.length > 0 && (
            <NoticeList
              testId="checkout-group-deal"
              tone={deals.some((g) => g.blockers.length > 0) ? 'warning' : 'info'}
              title={deals.some((g) => g.blockers.length > 0) ? '团队套餐：现在还不能结' : '团队套餐按成交价收（主手牌最后一起结）'}
              items={deals.flatMap((g) => [
                ...(g.note
                  ? [
                      {
                        key: `${g.groupId}-note`,
                        text: (
                          <>
                            团队「{g.teamName}」：{g.note}
                          </>
                        ),
                      },
                    ]
                  : []),
                ...g.blockers.map((b, i) => ({ key: `${g.groupId}-b${i}`, text: <span className="font-semibold text-clay">{b}</span> })),
              ])}
            />
          )}
          {tables.length > 0 && (
            <NoticeList
              testId="checkout-tables"
              tone="warning"
              title="桌上还有餐费没结：不在这张手牌的账里，先到「桌台」收"
              items={tables.map((t) => ({
                key: t.sessionId,
                text: (
                  <>
                    <Code>{t.tagCode}</Code> · {tableBillText(t)}
                  </>
                ),
                action: paying ? undefined : (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<UtensilsCrossed className="size-3.5" />}
                    onClick={() => navigate(`${FRONTLINE_PATHS.tables}?bill=${t.sessionId}`)}
                    data-testid={`checkout-table-go-${t.tableName}`}
                  >
                    去 {t.mergedInto ?? t.tableName} 收餐费
                  </Button>
                ),
              }))}
            />
          )}
          {sessions.length > 0 && (
            <NoticeList
              testId="checkout-sessions"
              tone="warning"
              title={waitingKey ? '有技师还没上钟：客人没做的项目先退项（选中那一行按 Del，派钟随着取消）再结账' : '有技师还在钟上：结账时自动下钟'}
              items={sessions.map((s) => ({
                key: s.sessionNo,
                text: (
                  <>
                    <Code>{s.tagCode}</Code> · {s.techNo} 号 {s.techName} · {s.itemName} × {s.clocks} · {s.status === 'waiting' ? '还没上钟' : '在钟上（结账时下钟）'}
                  </>
                ),
              }))}
            >
              {waitingKey && (
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    className="size-4 accent-pine"
                    checked={unstartedOk === waitingKey}
                    disabled={locked}
                    onChange={(e) => setUnstartedOk(e.target.checked ? waitingKey : '')}
                    data-testid="checkout-sessions-confirm"
                  />
                  没上钟的这几钟客人确实做完了：按已做完收费、记技师钟数
                </label>
              )}
            </NoticeList>
          )}
          {dishes.length > 0 && (
            <NoticeList
              testId="checkout-dishes"
              tone="warning"
              title="客人点的菜还没上齐：先问客人还要不要，不要的先退菜再结账"
              items={dishes.map((d, i) => ({
                key: i,
                text: (
                  <>
                    <Code>{d.tagCode}</Code> · {d.name} × {d.quantity} · {KITCHEN_STATUS_LABELS[d.status]}
                  </>
                ),
              }))}
            />
          )}
          {rooms.length > 0 && (
            <NoticeList
              testId="checkout-rooms"
              tone={rooms.every((r) => oneStep(r)) ? 'info' : 'warning'}
              title={rooms.every((r) => oneStep(r)) ? '有客人还住着客房：结账时一起退房，要补的房费已算进应收（与前台退房同一个算法）' : '有客人还住着客房：先退房，房费挂到手牌账单上再一起结账'}
              items={rooms.map((r) => ({
                key: r.stayId,
                text: (
                  <>
                    <Code>{r.tagCode}</Code> · 客房 <Code>{r.roomNo}</Code>（{r.stayNo}）
                    {oneStep(r) ? <span data-testid={`checkout-room-due-${r.roomNo}`}>，退房补房费 {formatYuan(r.due!)}</span> : r.blocked ? <span className="text-ink-3">（{r.blocked}）</span> : null}
                  </>
                ),
                action: roomOk ? (
                  <Button size="sm" variant="secondary" icon={<LogOut className="size-3.5" />} onClick={() => setStayId(r.stayId)} data-testid={`checkout-room-close-${r.roomNo}`}>
                    {oneStep(r) ? '先单独退房' : '退房'}
                  </Button>
                ) : (
                  noRoomRight
                ),
              }))}
            >
              {rooms.some((r) => oneStep(r)) && (p.storeCoupons ?? []).some((c) => c.stayHint) && (
                <p className="mt-1 text-[13px] font-semibold text-ember-deep" data-testid="checkout-room-coupon-hint">
                  {(p.storeCoupons ?? []).find((c) => c.stayHint)!.stayHint}
                </p>
              )}
            </NoticeList>
          )}
          {priced.length > 0 && (
            <NoticeList
              testId="checkout-usages"
              tone={priced.every((u) => usageOneStep(u)) ? 'info' : 'warning'}
              title={
                priced.every((u) => usageOneStep(u))
                  ? '有客人还在用按价格表收费的房间：结账时一起结束，房费已算进应收（与「结束使用」同一个算法）'
                  : '有客人还在用按时长收费的房间：先结束使用（按人计时的同伴先移出），房费挂到手牌账单上再一起结账；棋牌房、轰趴房别的客人接着用的，在「结束使用」里把主手牌换成他们'
              }
              items={priced.map((u) => ({
                key: u.usageId,
                text: (
                  <>
                    <Code>{u.tagCode}</Code> · <Code>{u.spaceCode}</Code> {u.spaceName}
                    {u.minutes !== undefined ? `，已用 ${minutesText(u.minutes)}` : ''}
                    {usageOneStep(u) ? (
                      <>
                        <span data-testid={`checkout-usage-due-${u.spaceCode}`}>，结束收房费 {formatYuan(u.due!)}</span>
                        {/* 5e-4a（JG52 待确认）：一步结束的房费不打会员折扣、不进券和团购券的抵扣 */}
                        <span className="ml-1 font-semibold text-ember-deep" data-testid={`checkout-usage-coupon-hint-${u.spaceCode}`}>
                          （{PARTY_ONE_STEP_HINT}
                          {(p.storeCoupons ?? []).some((c) => c.usable) ? '；会员有能用的券' : ''}）
                        </span>
                      </>
                    ) : u.estimate != null ? (
                      `，房费约 ${formatYuan(u.estimate)}`
                    ) : (
                      ''
                    )}
                  </>
                ),
                // 5e-3b-2（JG44）：带门票的同伴那一段记在他自己手牌上——在房态这间房回车「移出」挂上，不结束整间
                action: u.guest ? (
                  <span className="text-[12px] text-ink-3" data-testid={`checkout-usage-guest-${u.spaceCode}`}>
                    到房态这间房回车「移出 {u.tagCode}」
                  </span>
                ) : roomOk ? (
                  <Button size="sm" variant="secondary" icon={<LogOut className="size-3.5" />} onClick={() => setUsageId(u.usageId)} data-testid={`checkout-usage-end-${u.spaceCode}`}>
                    {usageOneStep(u) ? '先单独结束' : '结束使用并挂房费'}
                  </Button>
                ) : (
                  noRoomRight
                ),
              }))}
            />
          )}
          {plain.length > 0 && (
            <NoticeList
              testId="checkout-usages-plain"
              tone="info"
              title="有客人开着派对房等的使用单：结账后自动结束；场次费请先挂到手牌账单上"
              items={plain.map((u) => ({
                key: u.usageId,
                text: (
                  <>
                    <Code>{u.tagCode}</Code> · <Code>{u.spaceCode}</Code> {u.spaceName}（{u.usageNo}）
                  </>
                ),
              }))}
            />
          )}
        </>
      )}
      {stayId !== null && <CloseStayById stayId={stayId} onClose={() => setStayId(null)} onDone={done} />}
      {usageId !== null && <EndUsageById usageId={usageId} onClose={() => setUsageId(null)} onDone={done} />}
    </div>
  );
}
