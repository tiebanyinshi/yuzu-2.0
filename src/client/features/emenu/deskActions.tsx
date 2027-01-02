// 选桌页：点了用餐中的桌能做的事（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 2.2 节）——继续点餐、员工密码直进、改人数、换手牌、清台。
// 除了继续点餐，样样都要当场输点单密码，输一次用一次（平板在客人手上，MX5、MX17）。

import { useState } from 'react';
import { EMENU_PIN_LENGTH } from '@shared/emenu';
import type { TabletResume, TabletTable } from '@shared/emenu-menus';
import { Dialog } from '../../components/Overlay';
import { Button } from '../../components/ui';
import { api, ApiError, isRejected } from '../../lib/api';
import { cn } from '../../lib/utils';
import { errorPlace, tableActions } from './deskModel';
import { findTag, runDeskOp, type DeskOpResult } from './deskOps';
import { candidatesText, GUESTS_SLOT, GuestsInput, needPinText, PadDialog, PadInput, PadSubmit, PIN_SLOT, PinInput, TAG_SLOT, TagCandidates, useAlive, usePad } from './deskPad';
import { guestsText } from './deskSeat';
import { LEAVE_HOLD_MS, useHoldPress } from './exit';
import { parseGuests, reasonOf } from './tableInfo';

export type DeskAction = 'continue' | 'direct' | 'guests' | 'tag' | 'clear';

/** 用餐中的桌：问做哪一样 */
export function ActionSheet({ table, onPick, onClose }: { table: TabletTable; onPick: (a: DeskAction) => void; onClose: () => void }) {
  const can = tableActions(table);
  const rows: { key: DeskAction; label: string; sub: string; show: boolean }[] = [
    { key: 'continue', label: '继续点餐', sub: '填客人的手牌进菜单', show: true },
    { key: 'direct', label: '员工密码直进', sub: '不用再问手牌，能看已下单', show: true },
    { key: 'guests', label: '改人数', sub: table.guests ? `现在 ${table.guests} 位` : '', show: can.guests },
    { key: 'tag', label: '换手牌', sub: '还没下过单才能换', show: can.tag },
    { key: 'clear', label: '清台', sub: '', show: can.clear },
  ];
  return (
    <Dialog open onClose={onClose} title={`桌 ${table.name}`} width="max-w-sm">
      <div className="space-y-2.5">
        {rows
          .filter((r) => r.show)
          .map((r) => (
            <button
              key={r.key}
              type="button"
              className={cn(
                'flex min-h-14 w-full flex-wrap items-baseline justify-between gap-x-3 rounded-md border px-4 py-3.5 text-left active:bg-paper-2',
                r.key === 'clear' ? 'border-clay/60 text-clay' : 'border-line-strong text-ink',
              )}
              onClick={() => onPick(r.key)}
              data-testid={`emenu-desk-act-${r.key}`}
            >
              <span className="text-[17px] font-semibold">{r.label}</span>
              {r.sub && <span className="text-[13px] text-ink-3">{r.sub}</span>}
            </button>
          ))}
      </div>
      {can.clear && <p className="mt-3 text-[13px] text-ink-3">另收费的酒水记在客人手牌上，清台不影响。</p>}
      {table.tablet && !table.buffet && table.orders > 0 && <p className="mt-1 text-[13px] text-ink-3">下过单的桌不能换手牌，要改请到前台转单。</p>}
    </Dialog>
  );
}

/** 员工密码直进：输对了门店系统才给这张桌的手牌、人数、已下单 */
export function DirectDialog({ table, onResume, onTableGone, onClose }: { table: TabletTable; onResume: (info: TabletResume) => void; onTableGone: (text: string) => void; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useAlive();
  const pad = usePad({ pin: PIN_SLOT }, 'pin', () => setError(null));
  const submit = async () => {
    if (busy) return;
    const pin = pad.values.pin;
    if (pin.length !== EMENU_PIN_LENGTH) return setError(needPinText);
    setBusy(true);
    setError(null);
    pad.set('pin', '');
    try {
      const info = await api.post<TabletResume>(`/api/emenu/tables/${table.id}/resume`, { pin });
      if (alive.current) onResume(info);
    } catch (e) {
      if (!alive.current) return;
      const text = reasonOf(e).zh;
      if (e instanceof ApiError && errorPlace(e.code) === 'table') return onTableGone(text);
      setError(isRejected(e) ? text : '没连上门店系统，没取到这张桌的手牌。请再输密码按一次。');
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <PadDialog
      title={`桌 ${table.name}：员工密码直进`}
      press={pad.press}
      onClose={onClose}
      footer={
        <PadSubmit busy={busy} onClick={() => void submit()} testId="emenu-desk-pin-ok">
          进菜单
        </PadSubmit>
      }
    >
      <p className="text-[15px] text-ink-2">输对以后直接带出这张桌的手牌、人数和已下单。</p>
      <PinInput bound={pad.bind('pin')} error={error} onEnter={() => void submit()} autoFocus />
    </PadDialog>
  );
}

/** 直进以后桌上记了几张手牌：先点给哪一位接着点 */
export function TagChoice({ table, info, onPick, onClose }: { table: TabletTable; info: TabletResume; onPick: (tag: TabletResume['tags'][number]) => void; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={`桌 ${table.name}：给哪张手牌点？`} description="酒水记到点的这张手牌。" width="max-w-sm">
      <div className="grid grid-cols-2 gap-2.5">
        {info.tags.map((tag) => (
          <Button key={tag.visitId} size="lg" className="num w-full" onClick={() => onPick(tag)} data-testid={`emenu-desk-tag-${tag.code}`}>
            {tag.code}
          </Button>
        ))}
      </div>
    </Dialog>
  );
}

interface WriteProps {
  table: TabletTable;
  /** 做完了、桌变了：关掉弹窗、刷新；有话写在选桌页上。弹窗已经关了的只刷新、写话 */
  onDone: (text?: string) => void;
  onLate: (text?: string) => void;
  /** 没做成、弹窗还开着：桌台也重新取一次 */
  onRefresh: () => void;
  onClose: () => void;
}

/**
 * 要密码的写操作共用的一段：发一次就清掉密码，结果写到该写的地方。
 * 发出去以后弹窗被关掉（一分钟没人动、点了关闭）的，结果照样记下、写在选桌页上
 */
function useDeskWrite({ onDone, onLate, onRefresh }: WriteProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ at: 'pin' | 'tag' | 'guests' | 'form'; text: string } | null>(null);
  const alive = useAlive();
  const settle = (r: DeskOpResult) => {
    const text = r.ok ? undefined : r.text;
    if (!alive.current) return onLate(text);
    const at = r.ok ? 'table' : errorPlace(r.code);
    if (at === 'table') return onDone(text);
    setError({ at, text: text! });
    onRefresh();
  };
  /** 同一时刻只跑一个；job 返回 null 是还没发（手牌没对上） */
  const run = async (job: () => Promise<DeskOpResult | null>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await job();
      if (r) settle(r);
    } catch (e) {
      // 查手牌那一步没成：还没发修改
      if (alive.current) setError({ at: e instanceof ApiError ? 'tag' : 'form', text: e instanceof ApiError ? reasonOf(e).zh : '没连上门店系统，还没改。请再按一次。' });
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return { busy, error, setError, alive, run, at: (k: 'pin' | 'tag' | 'guests' | 'form') => (error?.at === k ? error.text : null) };
}

const FormError = ({ text }: { text: string | null }) =>
  text && (
    <p className="text-[14px] text-clay" role="alert" data-testid="emenu-desk-edit-error">
      {text}
    </p>
  );

/** 改人数 */
export function GuestsDialog(props: WriteProps) {
  const { table, onClose } = props;
  const w = useDeskWrite(props);
  const pad = usePad({ guests: { ...GUESTS_SLOT, init: String(table.guests ?? '') }, pin: PIN_SLOT }, 'guests', () => w.setError(null));
  const submit = () => {
    if (w.busy) return;
    const guests = parseGuests(pad.values.guests);
    const pin = pad.values.pin;
    if (guests === null) {
      w.setError({ at: 'guests', text: guestsText });
      return pad.go('guests');
    }
    if (pin.length !== EMENU_PIN_LENGTH) {
      w.setError({ at: 'pin', text: needPinText });
      return pad.go('pin');
    }
    pad.set('pin', '');
    void w.run(() => runDeskOp('edit', table.id, { sessionId: table.sessionId, guests }, pin));
  };
  return (
    <PadDialog
      title={`桌 ${table.name}：改人数`}
      press={pad.press}
      onClose={onClose}
      footer={
        <PadSubmit busy={w.busy} onClick={submit} testId="emenu-desk-edit-ok">
          改人数
        </PadSubmit>
      }
    >
      <GuestsInput
        bound={pad.bind('guests')}
        onQuick={(v) => {
          pad.quick('guests', v);
          pad.go('pin');
        }}
        error={w.at('guests')}
        onEnter={() => pad.go('pin')}
        testId="emenu-desk-edit-value"
        quickTestId="emenu-desk-edit-guests"
        autoFocus
      />
      <PinInput bound={pad.bind('pin')} error={w.at('pin')} onEnter={submit} />
      <FormError text={w.at('form')} />
    </PadDialog>
  );
}

/** 换手牌：只有平板开的收费桌、这次开台还没下过单（tableActions） */
export function SwapTagDialog(props: WriteProps) {
  const { table, onClose } = props;
  const w = useDeskWrite(props);
  const [candidates, setCandidates] = useState<string[] | null>(null);
  const pad = usePad({ tag: TAG_SLOT, pin: PIN_SLOT }, 'tag', () => {
    w.setError(null);
    setCandidates(null);
  });
  const submit = (picked?: string) => {
    if (w.busy) return;
    const typed = (picked ?? pad.values.tag).trim();
    const pin = pad.values.pin;
    if (!typed) {
      w.setError({ at: 'tag', text: '请填新手牌号，只输数字也行。' });
      return pad.go('tag');
    }
    if (picked) pad.set('tag', picked);
    setCandidates(null);
    if (pin.length !== EMENU_PIN_LENGTH) {
      w.setError({ at: 'pin', text: needPinText });
      return pad.go('pin');
    }
    void w.run(async () => {
      const found = await findTag(typed);
      if (!w.alive.current) return null;
      if ('candidates' in found) {
        setCandidates(found.candidates);
        w.setError({ at: 'tag', text: candidatesText(found.candidates) });
        return null;
      }
      pad.set('pin', '');
      return runDeskOp('edit', table.id, { sessionId: table.sessionId, visitId: found.visitId, tagCode: found.tagCode }, pin);
    });
  };
  return (
    <PadDialog
      title={`桌 ${table.name}：换手牌`}
      description={`现在是 ${table.tags.join('、')}，换了以后菜和酒水记到新手牌。`}
      press={pad.press}
      onClose={onClose}
      footer={
        <PadSubmit busy={w.busy} onClick={() => submit()} testId="emenu-desk-edit-ok">
          换手牌
        </PadSubmit>
      }
    >
      <PadInput
        bound={pad.bind('tag')}
        label="新手牌号"
        placeholder="只输数字也行"
        error={w.at('tag')}
        errorTestId="emenu-desk-edit-tag-error"
        onEnter={() => pad.go('pin')}
        testId="emenu-desk-edit-value"
        autoFocus
      />
      {candidates && <TagCandidates codes={candidates} busy={w.busy} onPick={(c) => submit(c)} testId="emenu-desk-edit-tag" />}
      <PinInput bound={pad.bind('pin')} error={w.at('pin')} onEnter={() => submit()} />
      <FormError text={w.at('form')} />
    </PadDialog>
  );
}

/** 清台：输密码，再按住约 1.5 秒（店主 2026-12-16 MU42「清台怕误触」） */
export function ClearDialog(props: WriteProps) {
  const { table, onClose } = props;
  const w = useDeskWrite(props);
  const [tapped, setTapped] = useState(false);
  const pad = usePad({ pin: PIN_SLOT }, 'pin', () => w.setError(null));
  const pin = pad.values.pin;
  const ready = pin.length === EMENU_PIN_LENGTH;
  const clear = () => {
    if (w.busy || !ready) return;
    pad.set('pin', '');
    setTapped(false);
    void w.run(() => runDeskOp('clear', table.id, { sessionId: table.sessionId }, pin));
  };
  return (
    <PadDialog title={`桌 ${table.name}：清台`} press={pad.press} onClose={onClose} footer={<HoldClearButton disabled={w.busy || !ready} onDone={clear} onTap={() => setTapped(true)} />}>
      <p className="text-[15px] text-ink-2">
        {table.state === 'dirty'
          ? '客人已经结账离店，清了就能给下一拨用。'
          : table.buffet
            ? '客人吃完了再清。还有没上的菜清不了，先上菜，或到收银桌台页退掉。'
            : '客人还在店：清了以后这张桌空出来，手牌照旧能用，点过的菜还记在手牌上。'}
      </p>
      <p className="text-[14px] text-ink-3">另收费的酒水记在客人手牌上，清台不影响。</p>
      <PinInput bound={pad.bind('pin')} error={w.at('pin')} onEnter={() => setTapped(true)} autoFocus />
      <FormError text={w.at('form')} />
      <p className={cn('text-[14px]', tapped ? 'text-clay' : 'text-ink-3')} role={tapped ? 'alert' : undefined} data-testid="emenu-desk-clear-hint">
        {!ready ? '先输密码，再按住下面的「清台」约 1.5 秒。' : tapped ? '要按住「清台」约 1.5 秒才清，点一下不算。' : '按住下面的「清台」约 1.5 秒，松手就不清。'}
      </p>
    </PadDialog>
  );
}

/** 按住才清的键：键上一条进度跟着走，松手、移开就取消；点一下只提示按住。与电子菜单退出界面的员工键同一套（useHoldPress） */
function HoldClearButton({ disabled, onDone, onTap }: { disabled: boolean; onDone: () => void; onTap: () => void }) {
  const { progress, bind } = useHoldPress({ disabled, onDone, onTap });
  const active = progress > 0;
  return (
    <button
      type="button"
      disabled={disabled}
      {...bind}
      className="relative h-12 w-full touch-none overflow-hidden rounded-md bg-clay text-[16px] font-semibold text-paper select-none disabled:bg-ink-4"
      data-testid="emenu-desk-clear-ok"
      data-holding={active ? '' : undefined}
    >
      {/* 进度：每帧都改宽度，不带过渡（带着时浏览器里进度条一直停在 0，e2e/emenu-desk.spec.ts 量着） */}
      <span aria-hidden className="bg-ink/30" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${progress * 100}%`, transition: 'none' }} />
      <span className="relative">{active ? `继续按住… ${Math.max(0.1, ((1 - progress) * LEAVE_HOLD_MS) / 1000).toFixed(1)} 秒` : '按住清台'}</span>
    </button>
  );
}
