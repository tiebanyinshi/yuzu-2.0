/**
 * 收银台（CashierDeskPage）底部的两块：左边命令栏（项目 / 命令匹配、就地问一句、输入框、F 键一排、更多），右边结账区（主按钮跟着步骤走）。
 * 只管画：状态、处理函数、按键（连输入框里的按键）都在 CashierDeskPage 里，这里全靠 props。
 */
import { serviceFeeText } from '@shared/table-charges';
import type { ChangeEvent, Dispatch, KeyboardEvent as ReactKeyboardEvent, RefObject, SetStateAction } from 'react';
import { Hash } from 'lucide-react';
import type { CheckoutDetail } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import { dueWithStays, payScopeLabel, type StayLine } from './cashierDeskStay';
import { formatYuan } from '@shared/money';
import { pinyinInitials } from '@shared/pinyin-initials';
import type { ServiceItem } from '@shared/types';
import { cn } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Button, Kbd } from '../../components/ui';
import type { CashierDeskScan } from './cashierDeskActions';
import { itemDirect, rowLabel, type Ask, type Cmd, type Mate, type PayMethod, type PayMethods, type PayStep } from './cashierDeskModel';
import type { usePayRows } from '../frontdesk/payments';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { settleDeltaNote } from './cashierDeskPrepay';
import { DeskStatusRow, type DeskStatus } from './CashierDeskStatus';

/** 底部左边：命令栏（敲牌号、「/」敲命令、敲项目名加项目、就地问一句）+ F 键一排 + 更多 */
export function CashierDeskCommandBar({
  inputRef,
  onSearchChange,
  onSearchKeyDown,
  v,
  q,
  cmd,
  cmdMatches,
  cmdPick,
  runCmd,
  itemQ,
  itemMatches,
  itemPick,
  addItem,
  ask,
  askCur,
  askText,
  askDone,
  paying,
  payText,
  payStep,
  payRemain,
  payMethod,
  barCmds,
  moreCmds,
  pinned,
  savePinned,
  movePinned,
  barEdit,
  setBarEdit,
  moreOpen,
  setMoreOpen,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  onSearchChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onSearchKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  v: VisitDetail | null;
  q: string;
  cmd: string;
  cmdMatches: Cmd[];
  cmdPick: Cmd | undefined;
  runCmd: (id: string) => void;
  itemQ: string;
  itemMatches: ServiceItem[];
  itemPick: ServiceItem | undefined;
  addItem: (i: ServiceItem) => Promise<void>;
  ask: Ask | null;
  askCur: number;
  askText: string;
  askDone: (value: string | null) => void;
  paying: boolean;
  payText: string;
  payStep: PayStep | null;
  payRemain: number;
  payMethod: PayMethod;
  barCmds: Cmd[];
  moreCmds: Cmd[];
  pinned: string[];
  savePinned: (next: string[]) => void;
  movePinned: (id: string, delta: number) => void;
  barEdit: boolean;
  setBarEdit: (x: boolean) => void;
  moreOpen: boolean;
  setMoreOpen: Dispatch<SetStateAction<boolean>>;
}) {
  return (
    <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
      {itemQ && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12.5px]" data-testid="item-matches">
          {itemMatches.length ? (
            itemMatches.map((i) => (
              <button
                key={i.id}
                type="button"
                onClick={() => void addItem(i)}
                className={cn('flex h-9 items-center gap-2 rounded-full border px-3 font-semibold', i.id === itemPick?.id ? 'border-pine bg-pine text-paper' : 'border-line bg-card text-ink-2')}
              >
                {i.name} <span className="num opacity-80">{formatYuan(i.price)}</span>
                {!itemDirect(i) && <span className="opacity-70">进补单台</span>}
              </button>
            ))
          ) : (
            <span className="font-semibold text-clay">没有叫「{itemQ}」的项目</span>
          )}
          <span className="text-ink-3">
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> 选 · <Kbd>Enter</Kbd> 加到 {v?.tag.code} · <Kbd>Esc</Kbd> 取消
          </span>
        </div>
      )}
      {cmd && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12.5px]" data-testid="cmd-matches">
          {cmdMatches.length ? (
            cmdMatches.slice(0, 10).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => runCmd(c.id)}
                className={cn('h-8 rounded-full border px-3 font-semibold', c.id === cmdPick?.id ? 'border-pine bg-pine text-paper' : 'border-line bg-card text-ink-2')}
              >
                /{pinyinInitials(c.name)} {c.name} {c.key && <span className="num opacity-70">{c.key}</span>}
              </button>
            ))
          ) : (
            <span className="font-semibold text-clay">没有「{cmd}」这个命令</span>
          )}
        </div>
      )}
      {ask && (
        <div className="mb-2 rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift" role="group" aria-label={ask.title} data-testid="ask-panel">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-[14px] font-bold">{ask.title}</span>
            <span className="text-[13px] text-ink-2">{ask.prompt}</span>
            <span className="ml-auto text-[12px] text-ink-3">
              {ask.options?.length ? (
                <>
                  <Kbd>↑</Kbd> <Kbd>↓</Kbd> 或数字键选 ·{' '}
                </>
              ) : null}
              <Kbd>Enter</Kbd> 确定 · <Kbd>Esc</Kbd> 取消
            </span>
          </div>
          {!!ask.options?.length && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {ask.options.slice(0, 9).map((o, i) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => askDone(o.value)}
                  className={cn(
                    'flex min-h-9 items-center gap-2 rounded-[10px] border px-3 py-1 text-left text-[13px]',
                    i === askCur && !askText ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2',
                  )}
                >
                  <span className="num text-ink-3">{i + 1}</span>
                  <span>
                    <span className="block font-semibold">{o.label}</span>
                    {o.sub && <span className="block text-[12px] text-ink-3">{o.sub}</span>}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="relative">
        <Hash className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-3" />
        <input
          ref={inputRef}
          value={ask ? askText : paying ? payText : cmd || itemQ || q}
          onChange={onSearchChange}
          onKeyDown={onSearchKeyDown}
          placeholder={
            ask
              ? (ask.placeholder ?? (ask.options?.length ? '按数字键选，或 ↑ ↓ 再回车' : ''))
              : !paying
                ? '敲牌号回车或滴卡打开 · 敲 / 输命令'
                : payStep
                  ? payStep.kind === 'scan'
                    ? '等待扫码：扫客人的付款码'
                    : '收完照 POS 小票或支付凭证输参考号 / 单号（6–32 位，必填），回车'
                  : payRemain <= 0
                    ? '已收齐，回车结清'
                    : payMethod.id === 'cash'
                      ? '敲客人给的钱，回车自动算找零；直接回车 = 收刚好'
                      : payMethod.id === 'hkd'
                        ? '敲客人给的港元，回车'
                        : payMethod.id === 'wechat' || payMethod.id === 'alipay'
                          ? '收款机或扫码牌上到账了再回车登记；要分开收就敲这一笔的金额'
                          : '直接回车收全部；要分开收就敲这一笔的金额'
          }
          aria-label={paying ? '这一笔的金额、付款码或参考号' : '牌号或命令'}
          inputMode="text"
          autoComplete="off"
          className="num h-14 w-full rounded-[14px] border border-line-strong bg-card pr-4 pl-12 text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4 focus:border-pine"
          data-testid="cashier-search"
        />
      </div>
      <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="fkey-bar">
        {barCmds.map((c, i) => (
          <span key={c.id} className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => runCmd(c.id)}
              className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
            >
              {c.key && <Kbd>{c.key}</Kbd>} {c.name}
            </button>
            {barEdit && (
              <>
                <button type="button" onClick={() => movePinned(c.id, -1)} disabled={i === 0} aria-label={`${c.name} 往前挪`} className="h-8 w-6 text-[13px] text-ink-3 disabled:opacity-30">
                  ←
                </button>
                <button
                  type="button"
                  onClick={() => movePinned(c.id, 1)}
                  disabled={i === barCmds.length - 1}
                  aria-label={`${c.name} 往后挪`}
                  className="h-8 w-6 text-[13px] text-ink-3 disabled:opacity-30"
                >
                  →
                </button>
                <button type="button" onClick={() => savePinned(pinned.filter((x) => x !== c.id))} className="h-8 px-1 text-[12px] font-semibold text-ink-3">
                  收起
                </button>
              </>
            )}
          </span>
        ))}
        <button
          type="button"
          onClick={() => setMoreOpen((x) => !x)}
          aria-expanded={moreOpen}
          className="flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-semibold text-ink-3"
          data-testid="cmd-more"
        >
          更多 <span className="num">{moreCmds.length}</span>
        </button>
        {barEdit && (
          <button
            type="button"
            onClick={() => setBarEdit(false)}
            className="flex h-8 items-center rounded-full border border-pine px-2.5 text-[12.5px] font-semibold text-pine"
            data-testid="bar-edit-done"
          >
            完成
          </button>
        )}
      </div>
      {/* 窄屏、平板上 F 键那一排不显示：常显一个「命令」按钮，点开是全部命令（CX59 G6） */}
      <button
        type="button"
        onClick={() => setMoreOpen((x) => !x)}
        aria-expanded={moreOpen}
        className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-[12px] border border-line bg-card text-[14px] font-semibold text-ink-2 md:hidden"
        data-testid="cmd-narrow"
      >
        命令 <span className="num text-ink-3">{barCmds.length + moreCmds.length}</span>
      </button>
      {barEdit && <p className="mt-1 text-[12px] text-ink-3">用 ← → 调顺序，可以收起或放到外面；F 键跟着命令走，不跟位置。设置存在这台电脑上。</p>}
      {moreOpen && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="cmd-more-list">
          {barCmds.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => runCmd(c.id)}
              className="flex h-10 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-[13px] font-semibold text-ink-2 md:hidden"
            >
              {c.name}
            </button>
          ))}
          {moreCmds.map((c) => (
            <span key={c.id} className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => runCmd(c.id)}
                className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
              >
                {c.key && <Kbd>{c.key}</Kbd>} {c.name}
              </button>
              {barEdit && (
                <button type="button" onClick={() => savePinned([...pinned, c.id])} className="h-8 px-1 text-[12px] font-semibold text-pine">
                  放到外面
                </button>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** 底部右边：结账区，主按钮跟着步骤走（结账 → 一笔笔收 → 下一位） */
export function CashierDeskCheckout({
  v,
  open,
  mates,
  payIds,
  due,
  dueShown,
  serviceFee,
  block,
  startPay,
  result,
  doneChange,
  nextGuest,
  cmdUnreturned,
  setRecordsId,
  viewCheckout,
  paying,
  op,
  pay,
  change,
  payM,
  setPayM,
  payMs,
  payMethod,
  payRemain,
  payTyped,
  payThis,
  payStep,
  payGo,
  payEsc,
  reviewing,
  depositOffset,
  showRows,
  setShowRows,
  scanOn,
  scan,
  scanWaiting,
  scanLookup,
  scanCancel,
  walletLeft,
  status,
  stays,
  invoice,
}: {
  v: VisitDetail | null;
  open: boolean;
  mates: Mate[];
  payIds: number[];
  due: number | null;
  dueShown: number | null;
  /** 服务费（CX04：结账区常显「服务费 10%（自动）」；按优惠扣完以后算，收款中随登记的优惠变）；不收为 null */
  serviceFee: { bp: number; amount: number; base: number } | null;
  block: string | null;
  startPay: () => void;
  result: CheckoutDetail | null;
  doneChange: number;
  nextGuest: () => void;
  cmdUnreturned: (detail: CheckoutDetail) => Promise<void>;
  setRecordsId: (id: number | null) => void;
  /** 打开的手牌已结账：去历史账单里看那张结账单；没有结账单是 null */
  viewCheckout: (() => void) | null;
  paying: boolean;
  op: ReturnType<typeof useFrontdeskOp<CheckoutDetail>>;
  pay: ReturnType<typeof usePayRows>;
  change: number;
  payM: number;
  setPayM: (i: number) => void;
  payMs: PayMethods;
  payMethod: PayMethod;
  payRemain: number;
  payTyped: number | null;
  payThis: number;
  payStep: PayStep | null;
  payGo: () => void;
  payEsc: () => void;
  /** 收齐了、正在看结清汇总（CX41）：再按一次回车才结清；wait 是刚出来、回车还不算，ripe 是停够了 */
  reviewing: false | 'wait' | 'ripe';
  /** 结账时抵的押金、预付（现金类）合计 */
  depositOffset: number;
  showRows: boolean;
  setShowRows: Dispatch<SetStateAction<boolean>>;
  scanOn: boolean;
  scan: CashierDeskScan['scan'];
  scanWaiting: boolean;
  scanLookup: CashierDeskScan['scanLookup'];
  scanCancel: CashierDeskScan['scanCancel'];
  /** 会员卡这次还能扣多少（几位会员合计，已扣掉登记了的）；没会员是 null */
  walletLeft: number | null;
  /** 常驻的状态：应收变了、加入本单、锁单中、补录中、结果待确认（CX59 G2） */
  status: DeskStatus[];
  /** CX12：同组里「买单不离场」的几张此刻的全额（和离场的一起收） */
  stays: StayLine[];
  /** CX14：结清以后的发票几行 */
  invoice: string[];
}) {
  const staysTotal = stays.reduce((n, l) => n + (l.amount ?? 0), 0);
  // 收款前的大字连买单不离场的一起算（店主 2026-12-12：原来只算离场的，看着像没收那几张的钱）
  const dueAll = dueWithStays(dueShown, payIds.length, stays);
  return (
    <div className="w-full min-w-0 lg:w-[420px] lg:min-w-[320px]" data-testid="checkout-area" aria-label="结账区">
      {!result && <DeskStatusRow items={status} />}
      {result ? (
        <div data-testid="pay-done">
          <div className="mb-2 flex items-end justify-between gap-3">
            <span className="text-[12.5px] text-ink-3">已收款{doneChange > 0 ? ` · 找零 ${formatYuan(doneChange)}` : ''}</span>
            <Money cents={result.totalAmount} className="text-[26px] leading-none font-bold" />
          </div>
          {invoice.length > 0 && (
            <ul className="mb-2 space-y-0.5 text-[12.5px] text-ink-2" data-testid="pay-invoice">
              {invoice.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
          <Button variant="primary" size="lg" className="h-14 w-full text-[16px]" onClick={() => nextGuest()}>
            下一位 <Kbd>Enter</Kbd>
          </Button>
          <button
            type="button"
            onClick={() => void cmdUnreturned(result)}
            className="mt-2 mr-4 h-8 text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline"
            data-testid="pay-unreturned"
          >
            手牌没收回？按 <Kbd>R</Kbd> 登记未交回
          </button>
          <button type="button" onClick={() => setRecordsId(result.id)} className="mt-2 h-8 text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="pay-reverse">
            结账有误，反结账（需店长授权）
          </button>
        </div>
      ) : paying ? (
        <div data-testid="pay-dock">
          {payStep ? (
            <div role="status" className="rounded-[14px] border border-pine bg-pine-tint px-3.5 py-3" data-testid="pay-wait">
              <div className="flex items-end justify-between gap-3">
                <span className="text-[14px] font-bold">{payStep.kind === 'scan' ? '等待扫码' : `等待 ${payStep.label} 收款`}</span>
                <Money cents={payStep.amount} className="text-[22px] leading-none font-bold" />
              </div>
              {payStep.kind === 'pos' ? (
                <p className="mt-1.5 text-[12.5px] text-ink-2" data-testid="pay-pos-hint">
                  {payStep.method === 'wechat' || payStep.method === 'alipay'
                    ? `用收款机或扫码牌收${payStep.label}，到账后照支付凭证在左边输入框输单号（6–32 位）再按 Enter；没输单号不记这一笔、不结账`
                    : payStep.refRequired
                      ? `${payStep.label}的参考号 / 交易号必填：照 POS 小票或支付凭证在左边输入框输（6–32 位）再按 Enter；没输不记这一笔、不结账`
                      : '在 POS 机上刷卡或扫码。收完照 POS 小票在左边输入框输参考号（6–32 位，必填）再按 Enter'}
                </p>
              ) : scan.uncertain ? (
                <p className="mt-1.5 text-[12.5px] font-semibold text-clay" data-testid="scan-uncertain">
                  这一笔{scan.uncertain.amountCents !== payStep.amount ? `（${formatYuan(scan.uncertain.amountCents)}）` : ''}
                  发出去了，没收到结果，不能断定扣没扣客人的钱。先查回；查不到再撤销这次扫码（撤销以后才能换收款方式）。
                </p>
              ) : scan.busy ? (
                <p className="mt-1.5 text-[12.5px] text-ink-2">正在向支付方收款，请稍等…</p>
              ) : scan.tx ? (
                <p className="mt-1.5 text-[12.5px] text-ink-2" data-testid="scan-paying">
                  客人正在手机上输密码，每 3 秒查一次，最多等 1 分钟{Date.now() > scan.pollUntil ? '。等太久了，按 Enter 再查一次' : '…'}
                </p>
              ) : (
                <p className="mt-1.5 text-[12.5px] text-ink-2">{scanOn ? '金额已定，不用再输，请扫客人付款码' : '扫码通道没开：这一笔不能扫码收，按 Esc 换方式'}</p>
              )}
              {payStep.kind === 'scan' && scan.error && (
                <p className="mt-1.5 text-[12.5px] font-semibold text-clay" data-testid="scan-error">
                  {scan.error}
                </p>
              )}
              <div className="mt-2.5 flex gap-2">
                {payStep.kind === 'scan' && scan.uncertain ? (
                  <>
                    <Button variant="primary" className="min-w-0 flex-1" onClick={() => void scanLookup()} disabled={scan.busy} data-testid="scan-lookup">
                      查回 <Kbd>Enter</Kbd>
                    </Button>
                    <Button variant="accent" onClick={() => void scanCancel()} disabled={scan.busy} data-testid="scan-cancel">
                      撤销这次扫码
                    </Button>
                  </>
                ) : (
                  <>
                    <Button variant="primary" className="min-w-0 flex-1" onClick={payGo} disabled={payStep.kind === 'scan' && scan.busy} data-pay-confirm>
                      {payStep.kind === 'pos' ? '记下交易号' : scan.tx ? '再查一次' : '确认付款码'} <Kbd>Enter</Kbd>
                    </Button>
                    {payStep.kind === 'scan' && scan.tx ? (
                      <Button variant="accent" onClick={() => void scanCancel()} disabled={scan.busy} data-testid="scan-cancel">
                        撤销这次扫码
                      </Button>
                    ) : (
                      <Button variant="secondary" onClick={payEsc} disabled={payStep.kind === 'scan' && scanWaiting}>
                        改金额 <Kbd>Esc</Kbd>
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="mb-2 flex items-end justify-between gap-3">
                <span className="text-[12.5px] text-ink-3">
                  {payRemain <= 0 && (pay.rows.length > 0 || due === 0) ? (change > 0 ? `已收齐 · 找零 ${formatYuan(change)}` : '已收齐') : '待收'} · <Kbd>↑</Kbd> <Kbd>↓</Kbd> 或 <Kbd>⌥</Kbd>{' '}
                  数字换方式
                </span>
                <span data-testid="checkout-due">
                  <Money cents={payRemain} className="text-[26px] leading-none font-bold" />
                </span>
              </div>
              {v && open && serviceFee && <ServiceFeeNote fee={serviceFee} />}
              {/* CX12：买单不离场的几张另起一节，要收的 = 离场的应收 + 买单不离场的全额 */}
              {v && open && stays.length > 0 && (
                <div className="mb-2 rounded-[10px] border border-lake/40 bg-lake-soft px-3 py-2 text-[13px]" data-testid="stay-lines">
                  <p className="font-bold text-lake">买单不离场</p>
                  {stays.map((l) => (
                    <p key={l.visitId} className="flex justify-between gap-3">
                      <span className="num">{l.tagCode}</span>
                      <span className="num font-semibold">{l.amount === null ? '算着…' : l.amount > 0 ? formatYuan(l.amount) : '已先付够了'}</span>
                    </p>
                  ))}
                  {dueShown !== null && (
                    <p className="mt-1 flex justify-between gap-3 border-t border-lake/30 pt-1 font-bold" data-testid="stay-total">
                      <span>一共要收</span>
                      <span className="num">{formatYuan(dueShown + staysTotal)}</span>
                    </p>
                  )}
                </div>
              )}
              <div className="mb-2 flex flex-wrap gap-1.5" data-testid="pay-methods">
                {payMs.list.map((m, i) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPayM(i)}
                    disabled={!!payMs.offOf(m)}
                    title={payMs.offOf(m) ?? undefined}
                    aria-pressed={i === payM}
                    data-pay={m.id}
                    className={cn(
                      'flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold disabled:cursor-not-allowed disabled:border-dashed disabled:bg-paper-2 disabled:text-ink-4',
                      i === payM ? 'border-pine bg-pine text-paper' : 'border-line bg-card text-ink-2',
                    )}
                  >
                    <span className="num opacity-70">{i + 1}</span> {m.label}
                    {/* 会员卡上标这次还能扣多少（I14）；扣不了的淡下来，点了说原因 */}
                    {m.id === 'wallet' && walletLeft !== null && (
                      <span className={cn('num text-[12px]', walletLeft > 0 ? 'opacity-80' : 'opacity-50')} data-testid="pay-wallet-left" data-left={walletLeft}>
                        · {walletLeft > 0 ? `可扣 ${formatYuan(walletLeft)}` : '余额不足 ¥0'}
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {/* 通道没开（还在查、没查到也算）：扫码支付是灰的，写明为什么、钱怎么收（需求方 2026-12-01「修」） */}
              {payMs.scanOff && (
                <p className="mb-2 text-xs text-ink-3" data-testid="pay-scan-off">
                  {payMs.scanOff}
                </p>
              )}
              {/* 收银台改版 CX74：通道开着但出了故障，服务端自动放开了手工登记微信 / 支付宝 */}
              {payMs.faultNote && (
                <p className="mb-2 text-xs font-semibold text-clay" data-testid="pay-scan-fault">
                  {payMs.faultNote}
                </p>
              )}
              {reviewing && (
                <div role="status" className="mb-2 rounded-[14px] border border-pine bg-pine-tint px-3.5 py-3" data-testid="settle-summary" data-ripe={reviewing === 'ripe'}>
                  <p className="text-[14px] font-bold text-ink">收齐了，核对一下再结清</p>
                  <dl className="mt-1.5 space-y-0.5 text-[13px] text-ink-2">
                    <div className="flex justify-between gap-3">
                      <dt>{stays.length > 0 ? '离场的应收' : '应收'}</dt>
                      <dd className="num font-semibold text-ink">{formatYuan(dueShown ?? 0)}</dd>
                    </div>
                    {stays.map((l) => (
                      <div key={l.visitId} className="flex justify-between gap-3 text-lake" data-testid={`settle-stay-${l.tagCode}`}>
                        <dt>{l.tagCode} 买单不离场</dt>
                        <dd className="num font-semibold">{formatYuan(l.amount ?? 0)}</dd>
                      </div>
                    ))}
                    {pay.rows.map((r, i) => (
                      <div key={r.id} className="flex justify-between gap-3">
                        <dt>{rowLabel(r)}</dt>
                        <dd className="num">{formatYuan(pay.rowCents[i] ?? 0)}</dd>
                      </div>
                    ))}
                    {pay.overScan > 0 && (
                      <div className="flex justify-between gap-3 font-bold text-clay" data-testid="settle-overscan">
                        <dt>多扫，结清后自动原路退回</dt>
                        <dd className="num">{formatYuan(pay.overScan)}</dd>
                      </div>
                    )}
                    {change > 0 && (
                      <div className="flex justify-between gap-3 font-bold text-ink" data-testid="settle-change">
                        <dt>找零</dt>
                        <dd className="num">{formatYuan(change)}</dd>
                      </div>
                    )}
                  </dl>
                  <p className="mt-1.5 text-[12px] text-ink-3">
                    <Kbd>Enter</Kbd> 结清 · <Kbd>Esc</Kbd> 回去改收款
                  </p>
                </div>
              )}
              {pay.rows.length > 0 && !reviewing && (
                <p className="mb-2 flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-3" data-testid="pay-got">
                  已收：
                  {pay.rows.map((r, i) => (
                    <span key={r.id} className="font-semibold text-ink-2">
                      {rowLabel(r)} {pay.rowCents[i] !== null && pay.rowCents[i] !== undefined ? formatYuan(pay.rowCents[i]!) : '没填'}
                    </span>
                  ))}
                  <button type="button" onClick={() => setShowRows((x) => !x)} className="font-semibold text-pine underline-offset-2 hover:underline">
                    {showRows ? '收起' : '改这几笔'}
                  </button>
                </p>
              )}
              {/* 结果待确认时收款锁住，大字写清（CX47）：查回或确认作废以后才放开 */}
              {op.locked ? (
                <div role="alert" className="rounded-[14px] border border-clay bg-clay-soft px-3.5 py-3 text-center" data-testid="pay-locked">
                  <p className="text-[18px] font-bold text-clay">先查回，不要再收钱</p>
                  <p className="mt-1 text-[12.5px] text-ink-2">这一单结账结果待确认：在上面「结果待确认」里查回或确认作废以后才能再收</p>
                </div>
              ) : (
                <Button variant="primary" size="lg" className="h-14 w-full text-[16px]" onClick={payGo} disabled={op.busy} data-testid="pay-go">
                  {op.busy
                    ? '正在结账…'
                    : reviewing
                      ? `结清 ${dueShown !== null ? formatYuan(dueShown) : ''}`
                      : payRemain <= 0 && (pay.rows.length > 0 || due === 0)
                        ? `确认结账 ${dueShown !== null ? formatYuan(dueShown) : ''}`
                        : payMethod.id === 'cash' && payTyped !== null && payTyped > payRemain
                          ? `人民币现金 收 ${formatYuan(payTyped)} · 找零 ${formatYuan(payTyped - payRemain)}`
                          : payMethod.id === 'wechat' || payMethod.id === 'alipay'
                            ? `${payMethod.label} 到账登记 ${formatYuan(payThis)}`
                            : `${payMethod.label} 收 ${formatYuan(payThis)}`}{' '}
                  <Kbd>Enter</Kbd>
                </Button>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <div className="mb-2 flex items-end justify-between gap-3">
            <span className="text-[12.5px] text-ink-3">
              {v && !open && viewCheckout
                ? '这张手牌已结账'
                : !v || !open
                  ? '还没打开手牌'
                  : payScopeLabel({ mates: mates.length, leaveCodes: mates.filter((m) => payIds.includes(m.visitId)).map((m) => m.tagCode), stayCodes: stays.map((l) => l.tagCode) })}
            </span>
            {v && open && dueAll !== null && (
              <span data-testid="checkout-due" data-stays={staysTotal}>
                <Money cents={dueAll} size="key" className="text-[26px] leading-none" />
              </span>
            )}
          </div>
          {/* 有买单不离场的：大字下面拆开写，买单不离场的记成那几张的预付、离场时抵（CX12） */}
          {v && open && dueAll !== null && stays.length > 0 && (
            <p className="mb-2 text-right text-[12.5px] text-ink-3" data-testid="checkout-due-split">
              {payIds.length > 0 && `离场 ${formatYuan(dueShown ?? 0)} + `}买单不离场 {formatYuan(staysTotal)}（记成预付，离场时抵）
            </p>
          )}
          {v && open && serviceFee && <ServiceFeeNote fee={serviceFee} />}
          {/* 押着押金、预付的：写清这次还要补多少、退多少（CX08） */}
          {v && open && dueShown !== null && depositOffset > 0 && (
            <p className="mb-2 text-right text-[13px] font-bold text-lake" data-testid="checkout-delta">
              {settleDeltaNote(dueShown, depositOffset)}
            </p>
          )}
          {/* 只有买单不离场、没有离场的：F12 收那几张的全额（CX11），「一张都没勾」不写 */}
          {block && v && open && !(payIds.length === 0 && stays.length > 0) && <p className="mb-2 text-[12.5px] font-semibold text-clay">{block}</p>}
          {v && !open && viewCheckout ? (
            <Button variant="primary" size="lg" className="h-14 w-full text-[16px]" onClick={viewCheckout} data-testid="checkout-view">
              看结账单 <Kbd>Enter</Kbd>
            </Button>
          ) : (
            <Button variant="primary" size="lg" className="h-14 w-full text-[16px]" onClick={startPay} disabled={!v || !open} data-testid="checkout-start">
              {payIds.length === 0 && stays.length > 0 ? '买单不离场' : '结账'} <Kbd>F12</Kbd>
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** 结账区常显的服务费（CX04、CX05）：「服务费 10%（自动）¥x · 基数 ¥y」，基数是优惠都扣完以后的消费（CX03） */
function ServiceFeeNote({ fee }: { fee: { bp: number; amount: number; base: number } }) {
  return (
    <p className="mb-2 flex justify-between gap-2 text-[12.5px] text-ink-3" data-testid="checkout-service-fee">
      <span>
        {serviceFeeText(fee.bp)}（自动）· 基数 {formatYuan(fee.base)}
      </span>
      <Money cents={fee.amount} />
    </p>
  );
}
