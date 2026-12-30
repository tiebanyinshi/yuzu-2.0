/**
 * 储值付款的当场凭证（亮会员码结账，店主 2026-12-30 LM1–LM15；docs/CASHIER_REVAMP.md 第 22 节）。
 * 后台打开「储值付款要当场凭证」以后，用储值收款之前请客人亮小程序会员码（扫码盒扫一下，免输消费密码）或刷会员卡；
 * 都没带的敲手机号后 4 位，请值班经理当场授权。换到的凭证编号只随这一次请求发出，不进请求摘要。
 *   · 收之前先问服务端一句：开关关着的什么都不问，一切照旧；上一笔被拒（应收变了、密码输错）留下的凭证还能用就接着用，
 *     不再请客人亮一次；
 *   · 换凭证的结果不明（超时、断网、5xx）：同一个编号、同样的内容再发，服务端原样返回同一张，不用请客人重新亮码；
 *   · 手机后 4 位对不上时授权没有用掉：改对了接着用，不用再请值班经理来一次。
 * 桌台结账、收银台、发卡台、会员工作台的「消费」共用（deskMember 的 usePinPrompt 在问消费密码之前先走这里）。
 */
import { useRef, useState, type ReactNode } from 'react';
import type { WalletPayGrantRequest } from '@shared/grants';
import { phoneLast4Of, type WalletProof, type WalletProofRequest, type WalletProofState } from '@shared/wallet-proof';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { Dialog } from '../../components/Overlay';
import type { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice } from '../../components/ui';
import { api, ApiError, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { uuid } from '../../lib/utils';
import { memberProofOf } from './memberProof';

type ProofAsk = { memberId: number; name: string; resolve: (proof: WalletProof | null) => void };

/** 请客人亮会员码的框：一个输入框收三样——扫到的会员码、刷到的卡号、敲的手机后 4 位；回车核对 */
function WalletProofDialog({ ask, onClose }: { ask: ProofAsk | null; onClose: (proof: WalletProof | null) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 结果不明的那一次：原样再发 */
  const [unsure, setUnsure] = useState<WalletProofRequest | null>(null);
  /** 正在请值班经理授权（客人报的手机后 4 位） */
  const [grantFor, setGrantFor] = useState<string | null>(null);
  /** 拿到手、还没用掉的授权（后 4 位对不上时留着） */
  const grantId = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const done = (proof: WalletProof | null) => {
    setText('');
    setError(null);
    setUnsure(null);
    setGrantFor(null);
    grantId.current = null;
    onClose(proof);
  };

  const send = async (req: WalletProofRequest) => {
    setBusy(true);
    setError(null);
    setUnsure(null);
    const post = () => api.post<WalletProof>('/api/frontdesk/wallet-proofs', req);
    try {
      // 结果不明先原样再发一次：同一个编号服务端原样返回同一张
      done(await post().catch((e: unknown) => (e instanceof UncertainError ? post() : Promise.reject(e))));
    } catch (e) {
      if (isRejected(e)) {
        // 后 4 位对不上的，授权还在；别的拒绝（授权过期、用过、不是这位会员的）要重新授权
        if (req.via === 'grant' && !(e instanceof ApiError && e.code === 'PHONE_LAST4_MISMATCH')) grantId.current = null;
        setError(errorMessage(e));
        setText('');
        input.current?.focus();
      } else {
        setUnsure(req);
        setError(`${errorMessage(e)}。没收到结果：点「再试一次」，不用请客人重新亮码`);
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!ask || busy) return;
    const raw = text.trim();
    if (unsure && !raw) return void send(unsure);
    const last4 = phoneLast4Of(raw);
    if (last4) {
      if (grantId.current) return void send({ id: uuid(), via: 'grant', memberId: ask.memberId, grantId: grantId.current, phoneLast4: last4 });
      setError(null);
      return setGrantFor(last4);
    }
    const hit = memberProofOf(raw);
    if (hit.kind === 'mp_code') return void send({ id: uuid(), via: 'mp_code', code: hit.code, memberId: ask.memberId });
    if (hit.kind === 'card') return void send({ id: uuid(), via: 'card', cardNo: hit.cardNo, memberId: ask.memberId });
    setError(raw ? '没认出来：请扫小程序会员码、刷会员卡；都没带的敲手机号后 4 位' : '请客人亮小程序会员码扫一下，或刷会员卡');
    input.current?.focus();
  };

  const request: WalletPayGrantRequest | null = ask ? { purpose: 'wallet_pay', scope: { memberId: ask.memberId } } : null;
  return (
    <>
      <Dialog
        open={ask !== null}
        onClose={busy ? () => {} : () => done(null)}
        title={`请客人亮会员码 · ${ask?.name ?? ''}`}
        description={`用「${ask?.name ?? ''}」的储值付款：请客人打开小程序亮会员码，用扫码盒扫一下（不用输消费密码）；没带手机的刷会员卡；都没带的敲手机号后 4 位，请值班经理授权`}
        footer={
          <>
            <Button variant="ghost" onClick={() => done(null)} disabled={busy}>
              不用储值
            </Button>
            <Button variant="primary" loading={busy} onClick={submit} data-testid="wallet-proof-ok">
              核对
            </Button>
          </>
        }
      >
        <form
          className="space-y-3"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label="会员码 / 会员卡 / 手机后 4 位" htmlFor="wallet-proof">
            <Input
              id="wallet-proof"
              ref={input}
              autoComplete="off"
              enterKeyHint="done"
              data-autofocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="扫会员码 / 刷卡 / 手机后 4 位"
              className="num"
              aria-describedby={error ? 'wallet-proof-error' : undefined}
              invalid={error !== null && !unsure}
              data-testid="wallet-proof-input"
            />
          </Field>
          {error && (
            <div id="wallet-proof-error" data-testid="wallet-proof-error">
              <Notice tone="error" title={error} />
            </div>
          )}
          {unsure && (
            <Button variant="secondary" loading={busy} onClick={() => void send(unsure)} data-testid="wallet-proof-retry">
              再试一次
            </Button>
          )}
        </form>
      </Dialog>
      {ask && request && grantFor && (
        <AuthorizeDialog
          open
          request={request}
          lines={[`会员「${ask.name}」用储值付款`, `客人没带手机、也没带会员卡，报的手机尾号 ${grantFor}：请向客人核对身份`]}
          onClose={() => setGrantFor(null)}
          onGranted={(g) => {
            const last4 = grantFor;
            grantId.current = g.grantId;
            setGrantFor(null);
            void send({ id: uuid(), via: 'grant', memberId: ask.memberId, grantId: g.grantId, phoneLast4: last4 });
          }}
        />
      )}
    </>
  );
}

/**
 * 用储值之前要当场凭证：开关关着的返回 undefined（什么都不用带）；客人不亮、没问到的返回 null（不用储值）；
 * 换到的（或手里那张还能用的）返回凭证——pinRequired 说还要不要问消费密码
 */
export function useWalletProof(toast: ReturnType<typeof useToast>) {
  const [ask, setAsk] = useState<ProofAsk | null>(null);
  /** 会员 → 手里那张凭证的编号（上一笔被拒时留下的；能不能接着用由服务端说） */
  const held = useRef(new Map<number, string>());
  const askProof = async (memberId: number): Promise<WalletProof | null | undefined> => {
    let s: WalletProofState;
    try {
      const had = held.current.get(memberId);
      s = await api.get<WalletProofState>(`/api/frontdesk/wallet-proofs/state?memberId=${memberId}${had ? `&proofId=${had}` : ''}`);
    } catch (e) {
      toast({ tone: 'error', title: '没查到用储值要不要亮会员码', body: `${errorMessage(e)}；先换别的方式收，或稍后再试` });
      return null;
    }
    if (!s.required) return undefined;
    if (s.proof) return s.proof;
    held.current.delete(memberId);
    const got = await new Promise<WalletProof | null>((resolve) => setAsk({ memberId, name: s.memberName, resolve }));
    if (got) held.current.set(memberId, got.id);
    return got;
  };
  const node: ReactNode = (
    <WalletProofDialog
      ask={ask}
      onClose={(proof) => {
        ask?.resolve(proof);
        setAsk(null);
      }}
    />
  );
  return { askProof, node };
}
