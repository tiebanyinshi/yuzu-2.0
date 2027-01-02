// 平板下单的两个弹窗：确认下单、结果待确认。没下成时人留在哪由 landing.ts 定，发出去与查回在 orderFlow.ts。

import { useRef, useState, type ReactNode } from 'react';
import type { BuffetTotals } from '@shared/buffet-drinks';
import { EMENU_PIN_LENGTH } from '@shared/emenu';
import { maskTag } from '@shared/emenu-menus';
import { formatYuan } from '@shared/money';
import { ApiError } from '../../lib/api';
import { both, bothText, useLang, useM, type Both, type Messages } from './i18n';
import type { Landing } from './landing';
import { Backdrop, BiText, Frame, InfoModal, ModalButton, ModalNote, type InfoField } from './modals';
import { yuan } from './pages';
import { SplitLines } from './paid';
import { box } from './stage';
import type { PendingOrder, TableSession } from './store';
import { checkTableInput, fieldLabel, reasonOf, sessionOf, tableFields, verifySeat } from './tableInfo';

/**
 * 服务员那一步的弹窗切到英文时往下多长的一截（8.1.6，QZ6）：提示是英文在上、中文在下的两三行；中文时是 0（与设计稿一样）。
 * 确认下单的提示最多两行英文 + 一两行中文；结果待确认的说明长一些
 */
export const STAFF_EXTRA = { confirm: 22, pending: 44, dialog: 36 };

/** 按「下单」那一刻未下单上写的数：确认框里写的、交给门店系统核对的都是它，输密码这会儿菜单又取了一次也不变 */
export interface ConfirmTotals extends BuffetTotals {
  /** 自助桌：两行（自助 ¥0、另收费记手牌）；收费区的桌一行合计 */
  split: boolean;
}

/** 候选手牌那一排占的高：弹窗往下长，不压到按钮 */
const PICK_H = 42;

/**
 * 确认下单（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2.1 节 ⑤）：服务员核对区域、桌、手牌、人数和钱，输点单密码。
 *   · 桌不能改（换桌回选桌页）；
 *   · 手牌：自助桌能改（几位客人同桌各记各的），收费区的桌还没开台时能改，开着的只认那一张。改过的先向门店系统核对；
 *   · 人数：桌还没开台时能改（下单那一刻按它开台），开着的在选桌页改。
 * 后台关了「点单密码」时没有密码那一项。断网点餐没有手牌、不要密码，单存在平板上。
 */
export function ConfirmOrder({
  session,
  totals,
  requirePin,
  offlineTables,
  busy,
  note,
  onCancel,
  onResolved,
  onTableGone,
  onSubmit,
}: {
  session: TableSession;
  totals: ConfirmTotals;
  requirePin: boolean;
  /** 断网点餐（餐厅第 3b 批）：自助餐区的桌（核对桌号用）；这一单存在平板上，补发时不核对密码（ZB20）。不是断网点餐为 null */
  offlineTables: { name: string; area: string }[] | null;
  busy: boolean;
  note: { error?: string; hint?: string } | null;
  onCancel: () => void;
  /** 手牌、人数改过并且核对上了：这一次点餐跟着改 */
  onResolved: (next: TableSession) => void;
  /** 核对改过的手牌时门店系统说这张桌用不了了（清过台、别的手牌开了……）：回选桌页 */
  onTableGone: (reason: Both) => void;
  /** 发出去。没下成、留在这里的，答复该改哪一项（landing.ts） */
  onSubmit: (session: TableSession, pin: string) => Promise<Landing | null>;
}) {
  const m = useM();
  const lang = useLang();
  const en = lang === 'en';
  // 服务员那一步（QZ6）：两种语言都备好，按现在的语言显示
  const staff = (pick: (t: Messages) => string) => bothText(both(pick), lang);
  const offline = offlineTables !== null;
  const askPin = requirePin && !offline;
  const tagFixed = offline || session.tableId === undefined || (!session.buffet && !!session.tableOpen);
  const guestsFixed = !offline && !!session.tableOpen;
  const [values, setValues] = useState({ tag: session.tagCode, table: session.tableName, guests: String(session.guests), pin: '' });
  // 不要密码时一开始哪一项都不接收键盘：手牌、人数是带出来的，免得碰到键盘改掉
  const [active, setActive] = useState(askPin ? 'pin' : '');
  const [checking, setChecking] = useState(false);
  const [local, setLocal] = useState<{ error?: string; hint?: string; candidates?: string[] } | null>(null);
  /** 门店系统刚说这张手牌不对（结了账、换了牌……）：号码没改也要重新核对一次，可能是同一张牌的新客人 */
  const recheck = useRef(false);
  const off = busy || checking;
  const [tag, table, guests] = tableFields(values, offline, true) as [InfoField, InfoField, InfoField];
  const fields: InfoField[] = [
    table,
    { ...tag, readOnly: tagFixed },
    { ...guests, readOnly: guestsFixed },
    ...(askPin ? [{ key: 'pin', ...fieldLabel('fieldPin'), value: values.pin, kind: 'digits' as const, maxLength: EMENU_PIN_LENGTH, mask: true }] : []),
  ];
  const go = async (v = values) => {
    if (off) return;
    const result = checkTableInput(v, { offlineTables, requirePin });
    if ('field' in result) {
      setActive(result.field);
      setLocal({ error: staff((t) => t[result.reason]) });
      return;
    }
    setLocal(null);
    let next: TableSession = 'session' in result ? result.session : { ...session, guests: result.guests };
    // 手牌改过：先向门店系统核对，认得出、在店、这张桌能用才发（只读，不开台）
    if (!offline && (v.tag !== session.tagCode || recheck.current) && session.tableId !== undefined) {
      setChecking(true);
      try {
        const r = await verifySeat(v.tag, session.tableId);
        if ('candidates' in r) {
          setActive('tag');
          setLocal({ hint: staff((t) => t.pickTag), candidates: r.candidates });
          return;
        }
        recheck.current = false;
        next = { ...session, ...sessionOf(r.seat, next.guests, session.zone) };
        setValues((cur) => ({ ...cur, tag: next.tagCode, guests: String(next.guests) }));
      } catch (error) {
        const reason = error instanceof ApiError ? reasonOf(error) : both((t) => t.network);
        if (error instanceof ApiError && error.code.startsWith('TABLE_')) return onTableGone(reason);
        setActive('tag');
        setLocal({ error: bothText(reason, lang) });
        return;
      } finally {
        setChecking(false);
      }
    }
    // 断网的这一单不带手牌，这一次点餐的手牌不动：存不下、网又通了照样接着用
    if (!offline) onResolved(next);
    const landing = await onSubmit(next, askPin ? v.pin : '');
    // 没下成（密码不对、手牌不对等）：密码清掉重输，光标落在要改的那一项
    setValues((cur) => ({ ...cur, pin: '' }));
    recheck.current = landing === 'tag';
    setActive(landing === 'tag' && !tagFixed ? 'tag' : askPin ? 'pin' : '');
  };
  const shown = local ?? note;
  const picking = !!local?.candidates?.length;
  // 两行数比一行多占的高：按钮与提示跟着往下
  const down = totals.split ? 14 : 0;
  const noteH = 34 + (en ? STAFF_EXTRA.confirm : 0) + (picking ? PICK_H : 0);
  const small = (x: number, y: number, w: number, text: string, testId: string) => (
    <div className={`em-clip${en ? ' em-en' : ''}`} style={{ ...box(x, y, w), fontSize: 11, lineHeight: '13px', color: 'var(--em-mute)' }} data-testid={testId}>
      {text}
    </div>
  );
  return (
    <Backdrop>
      <InfoModal
        title="确认信息"
        subtitle="CONFIRM INFORMATION"
        extra={noteH - 34 + down}
        fields={fields}
        active={active}
        onActive={setActive}
        onChange={(key, value) => {
          setValues((v) => ({ ...v, [key]: value }));
          setLocal(null);
        }}
        onEnter={() => void go()}
        disabled={off}
        testId="emenu-confirm"
        footer={
          <>
            {session.zone && small(21.4, 180, 122, session.zone, 'emenu-confirm-zone')}
            {guestsFixed && small(21.4, 180 + 2 * 65.8, 122, m.guestsFixed, 'emenu-confirm-guests-fixed')}
            {totals.split ? (
              <SplitLines totals={totals} tagCode={offline ? '' : values.tag} style={{ ...box(10, 392.5, 409.1), fontSize: 14, lineHeight: '19px' }} />
            ) : (
              <div
                className={en ? 'em-en' : undefined}
                style={{ ...box(10, 396, 409.1), textAlign: 'center', fontSize: 14, lineHeight: '18px', whiteSpace: 'nowrap' }}
                data-testid="emenu-confirm-total"
              >
                {m.confirmTotal(formatYuan(totals.listTotal), values.tag)}
              </div>
            )}
            <ModalButton x={21.4} y={423.8 + down} w={119} onClick={onCancel} disabled={off} testId="emenu-confirm-cancel">
              {m.cancel}
            </ModalButton>
            <ModalButton x={150.7} y={423.8 + down} w={256.9} primary onClick={() => void go()} disabled={off} testId="emenu-confirm-go">
              {off ? m.placing : m.placeOrder}
            </ModalButton>
            <ModalNote
              y={460 + down}
              h={noteH}
              error={shown?.error}
              hint={shown?.hint ?? (offline && !shown?.error ? staff((t) => t.offlineHint) : undefined)}
              candidates={local?.candidates}
              onPick={(c) => {
                const next = { ...values, tag: c };
                setValues(next);
                void go(next);
              }}
            />
          </>
        }
      />
    </Backdrop>
  );
}

/**
 * 设计稿之外补的「下单结果待确认」：查回、原样重新提交、作废重填。
 * 开着「点单密码」时后两样要服务员输密码（左边一项密码、右边数字键盘）；没开时就是三个按钮，不要键盘。
 * 选桌页上谁拿着平板都点得开这一屏：手牌只露末两位（店主 2027-01-02 MX5）。
 */
export function PendingOrderModal({
  pending,
  requirePin,
  busy,
  note,
  onClose,
  onCheck,
  onRetry,
  onAbandon,
}: {
  pending: PendingOrder;
  requirePin: boolean;
  busy: boolean;
  note: { error?: string; hint?: string } | null;
  onClose: () => void;
  onCheck: () => void;
  onRetry: (pin: string) => void;
  onAbandon: (pin: string) => void;
}) {
  const m = useM();
  const lang = useLang();
  // 给服务员看的（QZ6）：切到英文时英文在上、中文在下
  const staff = (pick: (t: Messages) => string) => bothText(both(pick), lang);
  const [pin, setPin] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const needPin = (then: (pin: string) => void) => () => {
    if (!requirePin) return then('');
    if (pin.length !== EMENU_PIN_LENGTH) return setLocal(staff((t) => t.pinStep));
    setLocal(null);
    then(pin);
    setPin('');
  };
  const info = (label: string, value: ReactNode, i: number) =>
    requirePin ? (
      <div style={{ ...box(21.4, 151.6 + i * 34, 120), fontSize: 13, lineHeight: '16px', whiteSpace: 'nowrap' }}>
        <span style={{ color: 'var(--em-mute)' }}>{label}</span> <span className="em-en">{value}</span>
      </div>
    ) : (
      <div style={{ ...box(0, 122 + i * 32, 429.1), textAlign: 'center', fontSize: 16, lineHeight: '18px', whiteSpace: 'nowrap' }}>
        <span style={{ color: 'var(--em-mute)' }}>{label}</span> <span className="em-en">{value}</span>
      </div>
    );
  const body = (
    <>
      {info(m.fieldTag, pending.body.tagCode ? maskTag(pending.body.tagCode) : '—', 0)}
      {info(m.fieldTable, pending.body.tableName, 1)}
      {info(m.thisOrder, m.pendingAmount(pending.quantity, yuan(pending.body.expectedTotal)), 2)}
      <ModalButton x={21.4} y={423.8} w={119} onClick={onCheck} disabled={busy} testId="emenu-pending-check">
        {m.checkResult}
      </ModalButton>
      <ModalButton x={150.7} y={423.8} w={124} primary onClick={needPin(onRetry)} disabled={busy} testId="emenu-pending-retry">
        {m.resubmit}
      </ModalButton>
      <ModalButton x={283.6} y={423.8} w={124} onClick={needPin(onAbandon)} disabled={busy} testId="emenu-pending-abandon">
        {m.abandon}
      </ModalButton>
      {requirePin ? (
        <ModalNote h={34 + (lang === 'en' ? STAFF_EXTRA.pending : 0)} error={local ?? note?.error} hint={local || note?.error ? null : (note?.hint ?? staff((t) => t.pendingHintPin))} />
      ) : (
        <div
          style={{
            ...box(40, 232, 349.1, 178),
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            textAlign: 'center',
            fontSize: 14,
            lineHeight: '22px',
          }}
        >
          {note?.error && (
            <span role="alert" style={{ color: 'var(--em-error)' }} data-testid="emenu-error">
              <BiText text={note.error} />
            </span>
          )}
          <span style={{ color: 'var(--em-mute)' }} data-testid="emenu-hint">
            <BiText text={note?.hint ?? staff((t) => t.pendingHint)} />
          </span>
        </div>
      )}
      <button
        type="button"
        onClick={onClose}
        disabled={busy}
        style={{ ...box(388, 8, 30, 30), padding: 0, border: 0, background: 'none', fontSize: 18, color: 'var(--em-mute)' }}
        aria-label={m.notNow}
        data-testid="emenu-pending-close"
      >
        <span style={{ position: 'absolute', inset: -8 }} />×
      </button>
    </>
  );
  return (
    <Backdrop>
      {requirePin ? (
        <InfoModal
          title="结果待确认"
          subtitle="ORDER NOT CONFIRMED YET"
          extra={lang === 'en' ? STAFF_EXTRA.pending : 0}
          fields={[{ key: 'pin', ...fieldLabel('fieldPin'), value: pin, kind: 'digits', maxLength: EMENU_PIN_LENGTH, mask: true, row: 3 }]}
          active="pin"
          onActive={() => {}}
          onChange={(_, value) => {
            setPin(value);
            setLocal(null);
          }}
          disabled={busy}
          testId="emenu-pending"
          footer={body}
        />
      ) : (
        <Frame title="结果待确认" subtitle="ORDER NOT CONFIRMED YET" testId="emenu-pending">
          {body}
        </Frame>
      )}
    </Backdrop>
  );
}
