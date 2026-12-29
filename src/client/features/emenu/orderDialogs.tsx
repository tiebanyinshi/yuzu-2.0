import { useState, type ReactNode } from 'react';
import { EMENU_PIN_LENGTH } from '@shared/emenu';
import { ApiError } from '../../lib/api';
import { both, bothText, useLang, useM, type Messages } from './i18n';
import { Backdrop, BiText, Frame, InfoModal, ModalButton, ModalNote, type InfoField } from './modals';
import { yuan } from './pages';
import { box } from './stage';
import type { PendingOrder, TableSession } from './store';
import { checkTableInput, fieldLabel, reasonOf, resolveInfo, tableFields } from './tableInfo';

/**
 * 服务员那一步的弹窗切到英文时往下多长的一截（8.1.6，QZ6）：提示是英文在上、中文在下的两三行；中文时是 0（与设计稿一样）。
 * 确认下单的提示最多两行英文 + 一两行中文；结果待确认的说明长一些
 */
export const STAFF_EXTRA = { confirm: 22, pending: 44, dialog: 36 };

/**
 * 设计稿「确认下单」：带出起始页填的手牌、桌号、人数（都还能改），服务员输点单密码。
 * 后台没开「点单密码」（8.0.15 起默认不开）时没有密码那一项：核对一下手牌、桌号、人数，点「下单」。
 */
export function ConfirmOrder({
  session,
  requirePin,
  tagOptional,
  offlineTables,
  busy,
  note,
  onCancel,
  onResolved,
  onSubmit,
}: {
  session: TableSession;
  requirePin: boolean;
  /** 店里有自助餐区（餐厅第 3 批）：手牌没填时拿桌号去问门店系统，自助餐区的桌只填桌号也行 */
  tagOptional: boolean;
  /**
   * 断网了（餐厅第 3b 批）：自助餐区的桌（核对桌号用）。这时手牌灰掉、不要点单密码（补发时不核对，ZB20），只填桌号，
   * 这一单存在平板上；没断网为 null
   */
  offlineTables: { name: string; area: string }[] | null;
  busy: boolean;
  note: { error?: string; hint?: string } | null;
  onCancel: () => void;
  /** 手牌、桌号改过并且核对上了：这一次点餐跟着改 */
  onResolved: (next: TableSession) => void;
  onSubmit: (session: TableSession, pin: string) => Promise<void>;
}) {
  const m = useM();
  const lang = useLang();
  // 服务员那一步（QZ6）：切到英文时提示英文在上、中文在下
  const staff = (pick: (t: Messages) => string) => bothText(both(pick), lang);
  const offline = offlineTables !== null;
  const askPin = requirePin && !offline;
  const [values, setValues] = useState({ tag: session.tagCode, table: session.tableName, guests: String(session.guests), pin: '' });
  // 不要密码时一开始哪一项都不接收键盘：手牌、桌号、人数是带出来的，免得碰到键盘改掉
  const [active, setActive] = useState(askPin ? 'pin' : '');
  const [checking, setChecking] = useState(false);
  const [local, setLocal] = useState<{ error?: string; hint?: string; pick?: 'tag' | 'table'; candidates?: string[] } | null>(null);
  const off = busy || checking;
  // 服务员在选桌页选的桌（第 E4 批）：确认下单时桌号不改——换桌在收银桌台页做
  const tableFixed = session.menuId !== undefined && !offline;
  const fields: InfoField[] = [
    ...tableFields(values, offline, tableFixed),
    ...(askPin ? [{ key: 'pin', ...fieldLabel('fieldPin'), value: values.pin, kind: 'digits' as const, maxLength: EMENU_PIN_LENGTH, mask: true }] : []),
  ];
  const go = async (v = values) => {
    if (off) return;

    const result = checkTableInput(v, { tagOptional, offlineTables, requirePin });
    if ('field' in result) {
      setActive(result.field);
      setLocal({ error: staff((t) => t[result.reason]) });
      return;
    }
    if ('session' in result) {
      setLocal(null);
      onResolved(result.session);
      await onSubmit(result.session, '');
      return;
    }
    const { guests } = result;
    let next: TableSession = { ...session, guests };
    setLocal(null);
    // 手牌、桌号改过：先向门店系统核对。只填桌号的每次下单前都再核对一次：带上门店系统答的时刻（seenAt），
    // 这一单要是晚到、这张桌那时已经清过台换了一拨客人，门店系统不记（#332 buffet-order-stale-session）
    if (v.tag !== session.tagCode || v.table !== session.tableName || (session.visitId === 0 && !v.tag)) {
      setChecking(true);
      try {
        const r = await resolveInfo(v.tag, v.table, m);
        if ('needTag' in r) {
          setActive('tag');
          setLocal({ error: staff((t) => t.needTagHere) });
          return;
        }
        if ('pick' in r) {
          setActive(r.pick);
          setLocal({ hint: staff((t) => (r.pick === 'tag' ? t.pickTag : t.pickTable)), pick: r.pick, candidates: r.candidates });
          return;
        }
        next = {
          visitId: r.guest.visitId,
          tagCode: r.guest.tagCode,
          tableName: r.tableName,
          guests,
          ...(r.guest.visitId === 0 && r.checkedAt ? { seenAt: r.checkedAt, tableRevision: r.tableRevision } : {}),
        };
        setValues((cur) => ({ ...cur, tag: next.tagCode, table: next.tableName }));
      } catch (error) {
        setLocal({ error: bothText(error instanceof ApiError ? reasonOf(error) : both((t) => t.network), lang) });
        if (error instanceof ApiError) setActive(error.code.startsWith('TABLE') ? 'table' : 'tag');
        return;
      } finally {
        setChecking(false);
      }
    }
    onResolved(next);
    await onSubmit(next, requirePin ? v.pin : '');
    // 没下成（密码不对等）：密码清掉重输
    setValues((cur) => ({ ...cur, pin: '' }));
    setActive(requirePin ? 'pin' : '');
  };
  const shown = local ?? note;
  return (
    <Backdrop>
      <InfoModal
        title="确认信息"
        subtitle="CONFIRM INFORMATION"
        extra={lang === 'en' ? STAFF_EXTRA.confirm : 0}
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
            <ModalButton x={21.4} y={423.8} w={119} onClick={onCancel} disabled={off} testId="emenu-confirm-cancel">
              {m.cancel}
            </ModalButton>
            <ModalButton x={150.7} y={423.8} w={256.9} primary onClick={() => void go()} disabled={off} testId="emenu-confirm-go">
              {off ? m.placing : m.placeOrder}
            </ModalButton>
            <ModalNote
              h={34 + (lang === 'en' ? STAFF_EXTRA.confirm : 0)}
              error={shown?.error}
              hint={shown?.hint ?? (offline && !shown?.error ? staff((t) => t.offlineHint) : undefined)}
              candidates={local?.candidates}
              onPick={(c) => {
                const next = { ...values, [local!.pick!]: c };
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
      {info(m.fieldTag, pending.body.tagCode || '—', 0)}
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
        ×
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
