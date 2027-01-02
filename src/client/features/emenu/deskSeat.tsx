// 选桌页：填客人的手牌和人数（店主 2027-01-02 MX2、MX3）。只核对、不开台、不写库：填错了改、没回话了再按一次都没有后果，
// 台是下单那一刻才开的。

import { useState } from 'react';
import { EMENU_MAX_GUESTS } from '@shared/emenu';
import type { TabletTable } from '@shared/emenu-menus';
import { ApiError } from '../../lib/api';
import { errorPlace, fixedGuests } from './deskModel';
import { candidatesText, GUESTS_SLOT, GuestsInput, PadDialog, PadInput, PadSubmit, TAG_SLOT, TagCandidates, useAlive, usePad } from './deskPad';
import type { TableSession } from './store';
import { parseGuests, reasonOf, sessionOf, verifySeat } from './tableInfo';

export const guestsText = `请选人数，1 到 ${EMENU_MAX_GUESTS} 位。`;

export function SeatDialog({
  table,
  zone,
  note,
  onSeat,
  onTableGone,
  onClose,
}: {
  table: TabletTable;
  zone: string;
  /** 为什么还要填（员工密码直进时这张桌还没记过手牌） */
  note?: string;
  onSeat: (session: TableSession) => void;
  /** 桌用不了了（别的手牌开的、待清台、停用……）：关掉、刷新、写在选桌页上 */
  onTableGone: (text: string) => void;
  onClose: () => void;
}) {
  const fixed = fixedGuests(table);
  const [error, setError] = useState<{ at: 'tag' | 'guests'; text: string } | null>(null);
  const [candidates, setCandidates] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useAlive();
  const pad = usePad({ tag: TAG_SLOT, guests: { ...GUESTS_SLOT, init: table.guests ? String(table.guests) : '' } }, 'tag', () => {
    setError(null);
    setCandidates(null);
  });
  const fail = (at: 'tag' | 'guests', text: string) => {
    setError({ at, text });
    pad.go(at);
  };
  const submit = async (picked?: string) => {
    if (busy) return;
    const tag = (picked ?? pad.values.tag).trim();
    const guests = fixed ?? parseGuests(pad.values.guests);
    if (!tag) return fail('tag', '请填客人的手牌号，只输数字也行。');
    if (guests === null) return fail('guests', guestsText);
    if (picked) pad.set('tag', picked);
    setBusy(true);
    setError(null);
    setCandidates(null);
    try {
      const r = await verifySeat(tag, table.id);
      if (!alive.current) return;
      if ('seat' in r) return onSeat(sessionOf(r.seat, guests, zone));
      setCandidates(r.candidates);
      fail('tag', candidatesText(r.candidates));
    } catch (e) {
      if (!alive.current) return;
      if (!(e instanceof ApiError)) return setError({ at: 'tag', text: '没连上门店系统。还没开台、没记账，再按一次「进菜单」就行。' });
      const text = reasonOf(e).zh;
      // 点的就是用餐中的桌、填的却不是它的手牌：多半是填错了，留在这里重填，不把框关掉
      if (e.code === 'TABLE_TAG_CHANGED' && table.tags.length > 0) return fail('tag', `这张桌是手牌 ${table.tags.join('、')} 在用，不是 ${tag}。请填这张桌自己的手牌。`);
      if (errorPlace(e.code) === 'table') return onTableGone(text);
      fail('tag', text);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  // 手牌那格按了回车（读卡器读完自己带一个）：人数还没填就去填人数，不先报错
  const afterTag = () => (fixed === null && !pad.values.guests && pad.values.tag.trim() ? pad.go('guests') : void submit());

  return (
    <PadDialog
      title={`桌 ${table.name}：手牌和人数`}
      description={table.buffet ? '自助菜品 ¥0，酒水另收费，记到这张手牌。' : '菜和酒水按菜单价记到这张手牌。'}
      press={pad.press}
      onClose={onClose}
      testId="emenu-desk-seat"
      footer={
        <PadSubmit busy={busy} onClick={() => void submit()} testId="emenu-desk-seat-ok">
          进菜单
        </PadSubmit>
      }
    >
      {note && <p className="rounded-md bg-ember-soft px-3 py-2 text-[14px] text-ink">{note}</p>}
      <PadInput
        bound={pad.bind('tag')}
        label={!table.buffet && table.tags.length > 0 ? `客人手牌号（要填这张桌自己的 ${table.tags.join('、')}）` : '客人手牌号'}
        placeholder="只输数字也行"
        error={error?.at === 'tag' ? error.text : null}
        errorTestId="emenu-desk-seat-error"
        onEnter={afterTag}
        testId="emenu-desk-seat-tag"
        autoFocus
      />
      {candidates && <TagCandidates codes={candidates} busy={busy} onPick={(c) => void submit(c)} testId="emenu-desk-seat-tag" />}
      {fixed === null ? (
        <GuestsInput
          bound={pad.bind('guests')}
          onQuick={(v) => pad.quick('guests', v)}
          error={error?.at === 'guests' ? error.text : null}
          errorTestId="emenu-desk-seat-error"
          onEnter={() => void submit()}
          testId="emenu-desk-seat-guests"
          quickTestId="emenu-desk-seat-guests"
        />
      ) : (
        <p className="text-[15px] text-ink-2" data-testid="emenu-desk-seat-guests">
          这张桌已经开着，<b className="num text-ink">{fixed} 位</b>。要改人数，回到选桌页点这张桌的「改人数」。
        </p>
      )}
    </PadDialog>
  );
}
