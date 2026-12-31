/**
 * 收银台、发卡台共用的会员几件事（收银台改版 ⑦，店主 2026-12-07 CX60–CX66；docs/CASHIER_REVAMP.md 第 13 节）。两个台规矩一样：
 *   · 挂会员（CX60）：只认刷会员卡、扫小程序会员码；敲手机号的走「值班经理授权按手机号挂」（CX62，核对手机后 4 位）；敲名字的不认；
 *   · 撤下会员（CX66）：写原因；挂的人 15 分钟内自己撤，过了或不是挂的人先请值班经理授权（服务端再核对一次）；
 *   · 消费密码（CX61、CX63）：设、改（客人输两次；有密码的先输旧的），储值付款、储值押金之前问密码（掩码输入）；
 *     密码只随这一次请求发出，不存进「结果待确认」记录（useFrontdeskOp 的 transient）。
 *   · 当场凭证（亮会员码结账 LM1–LM3）：后台打开「储值付款要当场凭证」以后，问密码之前先请客人亮会员码、刷卡（walletProof.tsx）；
 *     扫会员码的不再问密码。凭证编号与密码一样只随这一次请求发出。
 * 各台只管「问一句」与刷新：ask 是那个台自己的就地问一句，onChanged 刷新那几张手牌。
 */
import { useState, type ReactNode } from 'react';
import { detachNeedsGrant, PAY_PIN_LENGTH, weakPayPin, type PayPinState, type VisitMemberAttach } from '@shared/member-pin';
import type { CashierMemberHit } from '@shared/cashier-member';
import type { MemberAttachGrantRequest, MemberDetachGrantRequest } from '@shared/grants';
import type { WalletAuth } from '@shared/wallet-proof';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Dialog } from '../../components/Overlay';
import type { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice } from '../../components/ui';
import { api, ApiError, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { serverNowMs } from '../../lib/serverClock';
import { useSession } from '../../lib/session';
import { formatTime, uuid } from '../../lib/utils';
import { memberProofOf } from './memberProof';
import { useVisitOp } from './visitOps';
import { useWalletProof } from './walletProof';

export { memberProofOf };

/** 两个台「就地问一句」的共同部分 */
export type DeskAsk = (a: {
  title: string;
  prompt: string;
  options?: { label: string; sub?: string; value: string }[];
  placeholder?: string;
  fallback?: string;
  swipe?: 'off';
  /** 敲的字不够 2 个时留在这一问、写这一句（deskKit.tsx 的 Ask.tooShort） */
  tooShort?: string;
}) => Promise<string | null>;

/** 储值那几笔收款并进消费密码、当场凭证编号（只在发的时候并，不存进待确认记录） */
export function withPins(pins: ReadonlyMap<number, WalletAuth>) {
  return (body: unknown): unknown => {
    if (!pins.size || !body || typeof body !== 'object') return body;
    const b = body as { payments?: unknown[] };
    if (!Array.isArray(b.payments)) return body;
    return {
      ...b,
      payments: b.payments.map((p) => {
        const w = p as { method?: string; memberId?: number; depositNo?: string };
        return w.method === 'wallet' && w.memberId !== undefined && !w.depositNo && pins.has(w.memberId) ? { ...w, ...pins.get(w.memberId) } : p;
      }),
    };
  };
}

type PinAsk = { memberId: number; name: string; remaining: number; resolve: (pin: string | null) => void };
type PinSet = { memberId: number; name: string; hasPin: boolean };

/** 问消费密码的框：掩码输入，6 位数字（CX61）；回车确定 */
function PayPinAskDialog({ ask, onClose }: { ask: PinAsk | null; onClose: (pin: string | null) => void }) {
  const [pin, setPin] = useState('');
  const done = (v: string | null) => {
    setPin('');
    onClose(v);
  };
  return (
    <Dialog
      open={ask !== null}
      onClose={() => done(null)}
      title={`消费密码 · ${ask?.name ?? ''}`}
      description={`请客人自己输 ${PAY_PIN_LENGTH} 位消费密码（今天还能错 ${ask?.remaining ?? 0} 次，错满 5 次今天不能再用储值）`}
      footer={
        <>
          <Button variant="ghost" onClick={() => done(null)}>
            不用储值
          </Button>
          <Button variant="primary" disabled={pin.length !== PAY_PIN_LENGTH} onClick={() => done(pin)} data-testid="pay-pin-ok">
            确定
          </Button>
        </>
      }
    >
      <form
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (pin.length === PAY_PIN_LENGTH) done(pin);
        }}
      >
        <Field label="消费密码" htmlFor="pay-pin">
          <Input
            id="pay-pin"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={PAY_PIN_LENGTH}
            data-autofocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, PAY_PIN_LENGTH))}
            className="num tracking-[0.4em]"
            data-testid="pay-pin"
          />
        </Field>
      </form>
    </Dialog>
  );
}

/** 设、改消费密码的框（CX63）：客人输两次；已有密码的先输旧密码；忘了的去小程序重置 */
function PayPinSetDialog({ target, onClose }: { target: PinSet | null; onClose: (ok: boolean) => void }) {
  const session = useSession();
  const [oldPin, setOldPin] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 结果待确认（Codex #334 第 1 轮）：编号与原请求先存本机（存不了不发），密码只在发的那一下并进请求、不存本机；
  // 超时、断网、5xx 在框里查回或作废（刷新以后不能原样重提，作废后请客人重新输）；有一笔没结论时不能再设
  const url = target ? `/api/frontdesk/members/${target.memberId}/pay-pin` : '';
  const pending = useErpPending(['member_pay_pin']).filter((op) => op.url === url);
  const reset = () => {
    setOldPin('');
    setPin('');
    setAgain('');
    setError(null);
  };
  const close = (ok: boolean) => {
    reset();
    onClose(ok);
  };
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, PAY_PIN_LENGTH);
  const ready = pending.length === 0 && pin.length === PAY_PIN_LENGTH && again.length === PAY_PIN_LENGTH && (!target?.hasPin || oldPin.length === PAY_PIN_LENGTH);
  const submit = async () => {
    if (!target || !ready || busy) return;
    if (pin !== again) return setError('两次输的不一样，请客人重新输');
    const weak = weakPayPin(pin);
    if (weak) return setError(weak);
    setBusy(true);
    setError(null);
    const key = uuid();
    const secret = { pin, pinAgain: again, ...(target.hasPin ? { oldPin } : {}) };
    try {
      await sendErpOp<PayPinState>(
        {
          key,
          type: 'member_pay_pin',
          url,
          body: { clientKey: key },
          summary: `${target.hasPin ? '改' : '设'}会员「${target.name}」的消费密码`,
          staffName: session.staff.displayName,
        },
        (body) => ({ ...(body as object), ...secret }),
      );
      close(true);
    } catch (e) {
      setOldPin('');
      setError(e instanceof ErpPendingStoreError || isRejected(e) ? errorMessage(e) : `${errorMessage(e)}；结果待确认，先在上面查回`);
    } finally {
      setBusy(false);
    }
  };
  const field = (id: string, label: string, value: string, set: (v: string) => void, autoFocus = false) => (
    <Field label={label} htmlFor={id}>
      <Input
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="new-password"
        maxLength={PAY_PIN_LENGTH}
        {...(autoFocus ? { 'data-autofocus': true } : {})}
        value={value}
        onChange={(e) => set(digits(e.target.value))}
        className="num tracking-[0.4em]"
        data-testid={id}
      />
    </Field>
  );
  return (
    <Dialog
      open={target !== null}
      onClose={busy ? () => {} : () => close(false)}
      title={`${target?.hasPin ? '改' : '设'}消费密码 · ${target?.name ?? ''}`}
      description={`请客人自己输 ${PAY_PIN_LENGTH} 位数字，输两次；储值付款、储值押金都要输。${target?.hasPin ? '改密码要先输旧密码；忘了请客人在小程序里重置。' : ''}`}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(false)} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void submit()} data-testid="pay-pin-set-ok">
            {target?.hasPin ? '改密码' : '设密码'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {target && <ErpPendingPanel types={['member_pay_pin']} filter={(op) => op.url === url} className="space-y-2" onFound={() => close(true)} />}
        {target?.hasPin && field('pay-pin-old', '旧密码', oldPin, setOldPin, true)}
        {field('pay-pin-new', '新密码', pin, setPin, !target?.hasPin)}
        {field('pay-pin-again', '再输一次', again, setAgain)}
        {error && <Notice tone="error" title={error} />}
      </form>
    </Dialog>
  );
}

/**
 * 用储值之前问的两样：当场凭证（亮会员码结账，开关开着才问）、消费密码（CX61，掩码输入）。桌台结账、收银台、发卡台共用。
 * askPin：什么都不用带的返回 undefined；客人不亮码、不输密码、密码锁着的返回 null（不用储值）；askPins：收款里储值那几笔逐位问
 */
export function usePinPrompt(toast: ReturnType<typeof useToast>) {
  const [pinAsk, setPinAsk] = useState<PinAsk | null>(null);
  const proof = useWalletProof(toast);
  const fail = (e: unknown, title: string) => toast({ tone: 'error', title, body: errorMessage(e) });
  /** 问消费密码（CX61）：没设的返回 undefined；锁着的、不输的返回 null（不用储值） */
  const askPinOnly = async (memberId: number): Promise<string | null | undefined> => {
    let s: PayPinState;
    try {
      s = await api.get<PayPinState>(`/api/frontdesk/members/${memberId}/pay-pin`);
    } catch (e) {
      fail(e, '消费密码的状态没查到');
      return null;
    }
    if (!s.set) return undefined;
    if (s.locked) {
      toast({ tone: 'error', title: `「${s.memberName}」今天消费密码错满 5 次了`, body: '今天不能再用储值，请换别的方式付；明天自动解开' });
      return null;
    }
    return new Promise((resolve) => setPinAsk({ memberId, name: s.memberName, remaining: s.remaining, resolve }));
  };
  /** 用储值之前：先要当场凭证（开关开着时），扫会员码的到此为止；刷卡、经理授权的和开关关着的，设了密码再问密码 */
  const askPin = async (memberId: number): Promise<WalletAuth | null | undefined> => {
    const p = await proof.askProof(memberId);
    if (p === null) return null;
    if (p && !p.pinRequired) return { proofId: p.id };
    const pin = await askPinOnly(memberId);
    if (pin === null) return null;
    if (!p && pin === undefined) return undefined;
    return { ...(pin ? { pin } : {}), ...(p ? { proofId: p.id } : {}) };
  };

  /** 收款里储值那几笔逐位问：返回会员 → 密码、凭证；有一位不亮码、不输（或锁着）返回 null。团员离场时已经扣过、转过来的（带押金编号，CX103）不问 */
  const askPins = async (payments: readonly unknown[]): Promise<Map<number, WalletAuth> | null> => {
    const pins = new Map<number, WalletAuth>();
    for (const p of payments) {
      const w = p as { method?: string; memberId?: number; depositNo?: string };
      if (w.method !== 'wallet' || w.memberId === undefined || w.depositNo || pins.has(w.memberId)) continue;
      const pin = await askPin(w.memberId);
      if (pin === null) return null;
      if (pin !== undefined) pins.set(w.memberId, pin);
    }
    return pins;
  };

  const node: ReactNode = (
    <>
      {proof.node}
      <PayPinAskDialog
        ask={pinAsk}
        onClose={(pin) => {
          pinAsk?.resolve(pin);
          setPinAsk(null);
        }}
      />
    </>
  );
  return { askPin, askPins, askProof: proof.askProof, offerProof: proof.offer, node };
}

/** 当场授权的两种（按手机号挂、撤下会员）：授权以后接着办 */
type GrantFor =
  | { kind: 'attach'; request: MemberAttachGrantRequest; lines: string[]; next: (grantId: string) => void }
  | { kind: 'detach'; request: MemberDetachGrantRequest; lines: string[]; next: (grantId: string) => void };

/** 手牌上要用到的几样（收银台、发卡台的手牌详情都有） */
export type MemberVisit = { id: number; tag: { code: string }; member: { id: number; name: string; payPin?: { set: boolean } } | null; memberAttach?: VisitMemberAttach | null };

export function useDeskMember(o: {
  /** 当前那张手牌（撤下会员的「结果待确认」按它） */
  visitId: number | null;
  ask: DeskAsk;
  toast: ReturnType<typeof useToast>;
  actorId: number;
  staffName: string;
  canCreate: boolean;
  onChanged: (visitIds: number[]) => void;
  /** 刷了不认识的卡、敲的手机号没档：当场办卡（只有收银台有），不给就只提示 */
  newCard?: (x: MemberVisit, term: string) => void;
}) {
  const { ask, toast } = o;
  const prompt = usePinPrompt(toast);
  const [pinSet, setPinSet] = useState<PinSet | null>(null);
  const [grant, setGrant] = useState<GrantFor | null>(null);
  const detachOp = useVisitOp('member_detach', o.visitId, o.staffName);
  const fail = (e: unknown, title: string) => toast({ tone: 'error', title, body: errorMessage(e) });

  /**
   * 挂会员的请求：服务端幂等（同一位再挂原样返回），结果不确定时原样再发一次。
   * pay（第二批 LM12）：选了会员卡付款才来挂的——扫的码、刷的卡顺手换一张储值付款的当场凭证，接着收时不用客人再亮一次
   */
  const post = async (x: MemberVisit, body: Record<string, unknown>, what: string, pay?: string) => {
    const send = () => api.post<{ member: { id: number; name: string } | null }>(`/api/frontdesk/visits/${x.id}/member`, body);
    try {
      const r = await send().catch((e: unknown) => (e instanceof UncertainError ? send() : Promise.reject(e)));
      if (pay && r.member) await prompt.offerProof(r.member.id, pay);
      o.onChanged([x.id]);
      toast({
        tone: 'success',
        title: `会员「${r.member?.name ?? ''}」${what}挂到手牌 ${x.tag.code}`,
        body: pay ? '储值、会员折扣、券按会员重新算；算好以后再按回车用储值收' : '储值、会员折扣、券按会员重新算',
      });
      return true;
    } catch (e) {
      if (!isRejected(e)) toast({ tone: 'error', title: `不确定挂到手牌 ${x.tag.code} 上没有`, body: `${errorMessage(e)}；看一下手牌抬头有没有会员名，没有就再刷一次（重复挂不会出错）` });
      else fail(e, '会员没挂上');
      return e instanceof ApiError ? e : false;
    }
  };

  /** 按手机号挂（CX62）：查到这一位 → 值班经理授权 → 挂（核对手机后 4 位） */
  const byPhone = async (x: MemberVisit, phone: string) => {
    let hits: CashierMemberHit[];
    try {
      hits = (await api.get<CashierMemberHit[]>(`/api/frontdesk/member-lookup?q=${encodeURIComponent(phone)}`)).filter((m) => !m.merged && m.phone === phone);
    } catch (e) {
      return fail(e, '会员没查到');
    }
    const m = hits[0];
    if (!m) {
      if (o.newCard && o.canCreate) {
        const r = await ask({ title: '会员', prompt: `没有手机号 ${phone} 的会员`, options: [{ label: '新客办卡', sub: '建档后挂到这张手牌上', value: 'new' }] });
        if (r === 'new') o.newCard(x, phone);
        return;
      }
      return toast({ tone: 'error', title: `没有手机号 ${phone} 的会员` });
    }
    if (m.openTagCode) return toast({ tone: 'error', title: `「${m.name}」已经挂在手牌 ${m.openTagCode} 上`, body: '同一位会员同时只能在一张手牌上' });
    const ok = await ask({
      title: '按手机号挂会员',
      prompt: `客人没带会员卡、也没带手机：按手机号挂「${m.name}」（${m.memberNo}）要值班经理当场核对客人身份后授权`,
      options: [{ label: '请值班经理授权', sub: `手牌 ${x.tag.code} · 手机尾号 ${phone.slice(-4)}`, value: 'grant' }],
    });
    if (ok !== 'grant') return;
    setGrant({
      kind: 'attach',
      request: { purpose: 'member_attach', scope: { visitId: x.id, memberId: m.id } },
      lines: [`手牌 ${x.tag.code} 挂会员「${m.name}」（${m.memberNo}）`, `手机尾号 ${phone.slice(-4)}：请核对客人报的号码`],
      next: (grantId) => void post(x, { via: 'phone_grant', memberId: m.id, grantId, phoneLast4: phone.slice(-4) }, '按手机号'),
    });
  };

  /**
   * 挂会员（CX60）：刷卡、扫码；敲手机号的走授权（CX62）。
   * pay（第二批 LM12）：选了会员卡付款、手牌上还没会员时来挂的；scanned 是结账区已经扫到的会员码（不用再问）
   */
  const attach = async (x: MemberVisit, pay?: { scanned?: string }) => {
    const term =
      pay?.scanned ??
      (await ask({
        title: pay ? '用会员卡付款：先挂会员' : '挂会员',
        prompt: pay
          ? `手牌 ${x.tag.code} 上还没有会员：请客人亮小程序会员码扫一下，或刷会员卡；都没带的敲手机号（要值班经理授权）`
          : `手牌 ${x.tag.code}：请客人刷会员卡，或扫小程序会员码；都没带的敲手机号（要值班经理授权）`,
        placeholder: '刷卡 / 扫会员码 / 手机号',
        swipe: 'off',
      }));
    if (!term?.trim()) return;
    const proof = memberProofOf(term.trim());
    if (proof.kind === 'mp_code') return void (await post(x, { via: 'mp_code', code: proof.code }, '扫码', pay && proof.code));
    if (proof.kind === 'other') return toast({ tone: 'error', title: '挂会员只能刷会员卡或扫小程序会员码', body: '按名字查到的不能直接挂；没带卡也没手机的敲手机号，请值班经理授权' });
    if (proof.kind === 'phone') {
      // 11 位以 1 开头的也可能是卡号：先只读地当卡号认一下，认不出再按手机号走授权（不先报一句「卡号不对」）
      const asCard = await api.get<CashierMemberHit>(`/api/frontdesk/member-proof?card=${proof.phone}`).catch(() => null);
      if (asCard) return void (await post(x, { via: 'card', cardNo: proof.phone }, '刷卡', pay && proof.phone));
      return void byPhone(x, proof.phone);
    }
    const r = await post(x, { via: 'card', cardNo: proof.cardNo }, '刷卡', pay && proof.cardNo);
    if (r instanceof ApiError && r.status === 404 && o.newCard && o.canCreate) {
      const n = await ask({ title: '会员', prompt: `卡号 ${proof.cardNo} 不是在用的会员卡`, options: [{ label: '新客办卡', sub: '建档后挂到这张手牌上', value: 'new' }] });
      if (n === 'new') o.newCard(x, '');
    }
  };

  /** 撤下会员（CX66）：写原因；要授权的先请值班经理 */
  const detach = async (x: MemberVisit) => {
    if (!x.member) return toast({ tone: 'info', title: `手牌 ${x.tag.code} 上没有会员` });
    const reason = (
      await ask({ title: '撤下会员', prompt: `手牌 ${x.tag.code} 撤下会员「${x.member.name}」：为什么撤？（至少 2 个字）`, placeholder: '例如 刷错卡了', tooShort: '原因至少写 2 个字' })
    )?.trim();
    if (!reason) return;
    if (reason.length < 2) return toast({ tone: 'error', title: '原因至少写 2 个字' });
    const submit = async (grantId?: string) => {
      const done = await detachOp.submit((key) => ({
        url: `/api/frontdesk/visits/${x.id}/member/detach`,
        body: { clientKey: key, reason, ...(grantId ? { grantId } : {}) },
        tagCodes: [x.tag.code],
        summary: `撤下会员「${x.member!.name}」（${reason}）`,
        amount: null,
      }));
      if (done) {
        o.onChanged([x.id]);
        toast({ tone: 'success', title: `手牌 ${x.tag.code} 撤下了会员「${x.member!.name}」`, body: '结账按散客算' });
      }
    };
    const needGrant = !x.memberAttach || detachNeedsGrant(x.memberAttach, o.actorId, serverNowMs());
    if (!needGrant) return void submit();
    setGrant({
      kind: 'detach',
      request: { purpose: 'member_detach', scope: { visitId: x.id, reason } },
      lines: [`手牌 ${x.tag.code} 撤下会员「${x.member.name}」`, x.memberAttach ? `${x.memberAttach.byName} ${formatTime(x.memberAttach.at)} 挂的` : '', `原因：${reason}`].filter(Boolean),
      next: (grantId) => void submit(grantId),
    });
  };

  /** 设、改消费密码（CX63） */
  const setPin = async (m: { id: number; name: string }) => {
    try {
      const s = await api.get<PayPinState>(`/api/frontdesk/members/${m.id}/pay-pin`);
      if (s.set && s.locked) return toast({ tone: 'error', title: `「${m.name}」今天消费密码错满 5 次了`, body: '今天改不了，明天再改；忘了请客人在小程序里重置' });
      setPinSet({ memberId: m.id, name: m.name, hasPin: s.set });
    } catch (e) {
      fail(e, '消费密码的状态没查到');
    }
  };

  const node: ReactNode = (
    <>
      {prompt.node}
      <PayPinSetDialog
        target={pinSet}
        onClose={(ok) => {
          if (ok && pinSet) toast({ tone: 'success', title: `「${pinSet.name}」的消费密码${pinSet.hasPin ? '改好了' : '设好了'}`, body: '储值付款、储值押金都要输' });
          setPinSet(null);
        }}
      />
      {grant && (
        <AuthorizeDialog
          open
          request={grant.request}
          lines={grant.lines}
          onClose={() => setGrant(null)}
          onGranted={(g) => {
            const next = grant.next;
            setGrant(null);
            next(g.grantId);
          }}
        />
      )}
    </>
  );
  const pending = [{ name: '撤下会员', op: detachOp }];
  return { attach, detach, setPin, askPin: prompt.askPin, askPins: prompt.askPins, askProof: prompt.askProof, node, pending, detachOp };
}

/** 押金、预付的请求并进消费密码（CX61）、当场凭证编号（亮会员码结账）；都没有时不并 */
export function pinInto(auth: WalletAuth | undefined): ((body: unknown) => unknown) | undefined {
  if (!auth?.pin && !auth?.proofId) return undefined;
  return (body) => {
    if (!body || typeof body !== 'object') return body;
    const b = body as Record<string, unknown>;
    return { ...b, ...auth };
  };
}
