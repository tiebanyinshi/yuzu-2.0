/**
 * 棋牌房、轰趴房的「开房登记」右栏（店主 2026-12-21，docs/CRM_ROOM_FLOW.md 第 76 节）：点「开房」或回车，右栏变成开房登记、不弹窗——
 *   ① 刷客人手牌（一张一行，能连刷；刷错的当场说原因）→ ② 人数（不少于登记的手牌数，待确认）→ ③ 从登记的手牌里选主手牌（回车 = 第一位登记的）
 *   →（按价格表只卖套餐的轰趴房）④ 档位；备注选填；一小时内有预订的勾一下仍要现场开。
 * 没填齐时「开房」灰着、旁边写还差什么（店主要的，界面规范第 4 节「提交按钮不先置灰」的例外）；填齐了变成主色「开房（回车）」。
 * 提交是 usage_open 同一笔（roomDeskHotel.ts 的 sendOpen，结果待确认照前台），一并登记的几张在 otherTags 里，服务端同一个事务登记：要么都登记上、要么一张不开。
 * 刷卡由页面的读卡（deskCard.ts）转进来（OpenRegHandle.swipe）；光标不在这一栏里时页面把按键转进来（OpenRegHandle.key）
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject } from 'react';
import { X } from 'lucide-react';
import { normalizeTagCode, ZONE_LABELS } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import type { RoomCard as Room, RoomGuestLookup } from '@shared/room-center';
import { MAX_USAGE_GUESTS, MAX_USAGE_NOTE } from '@shared/usages';
import { Badge, Button, ConfirmCheck, Kbd, Notice } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { autoFocusField, keyed, noKeys } from '../../lib/keysMode';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { bookedSoon, bookedWhen, type OpenUsageFields, type useHotelOps } from './roomDeskHotel';
import { bookedWho } from './roomDeskCrm';
import { isPartyHost, roomName, tagLike } from './roomDeskModel';
import { guestsNote, openRegMissing } from './roomDeskRoster';

/** 页面转进来的刷卡与按键（光标不在这一栏时） */
export interface SideHandle {
  swipe: (code: string) => Promise<{ ok: boolean; text: string }>;
  key: (e: KeyboardEvent) => void;
  /** 开房登记已经刷了的手牌（这间被接手了，换一间时带过去） */
  tags?: () => string[];
}

interface Row {
  code: string;
  /** 查到的客人（能查的账户）；查不了的为 null，开房时服务端核对 */
  info: Pick<RoomGuestLookup, 'zone' | 'guest' | 'checkedInAt'> | null;
}

const STILL_LOOKING = '手牌还在查，查完再按一次';

/** 人数框里的字：1–99 的整数，别的为 null */
const guestsOf = (s: string): number | null => {
  const t = s.trim();
  if (!/^\d{1,2}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= MAX_USAGE_GUESTS ? n : null;
};

export function OpenRegBox({
  room,
  now,
  first,
  canLookup,
  hotel,
  handle,
  onClose,
  onOpened,
}: {
  room: Room;
  now: number;
  /** 刷了手牌再选的这间（休闲娱乐页、底部输入框）先登记这一张；原来那间被别处接手了、换到这间的，带着已经刷过的几张 */
  first: readonly string[];
  /** 能查手牌（钟房派钟、项目安排）：登记时就查是不是在店客人；不能查的开房时服务端核对 */
  canLookup: boolean;
  hotel: ReturnType<typeof useHotelOps>;
  handle: MutableRefObject<SideHandle | null>;
  onClose: (why?: string) => void;
  onOpened: () => void;
}) {
  const op = hotel.ops.open;
  const [rows, setRows] = useState<Row[]>(() => first.map((code) => ({ code, info: null })));
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  /** 还在查的几张（连着刷，先后不一定）：没查完不能开房，不然那几张没登记进去 */
  const [looking, setLooking] = useState<string[]>([]);
  const [guestsText, setGuestsText] = useState('');
  const [primary, setPrimary] = useState<string | null>(null);
  const tiers = [...(room.partyTiers ?? [])].sort((a, b) => a.hours - b.hours);
  const [tier, setTier] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [useReserved, setUseReserved] = useState(false);
  // 选的那一档里有预订的也要勾；门店系统说有预订、页面上还看不到的（刚约的、跨营业日的）照样给出这一格
  const booking = bookedSoon(room, now, tier) || useReserved || (op.state.phase === 'error' && op.state.code === 'SPACE_BOOKED');
  const rootRef = useRef<HTMLDivElement>(null);
  const tagRef = useRef<HTMLInputElement>(null);
  const guestsRef = useRef<HTMLInputElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const tiersRef = useRef<HTMLDivElement>(null);
  const goRef = useRef<HTMLButtonElement>(null);
  const party = isPartyHost(room);
  const guests = guestsOf(guestsText);
  const guestNote = guestsNote(guests, rows.length, room.capacity);
  const missing = openRegMissing({
    tags: rows.length,
    guests,
    primary: primary !== null,
    tierNeeded: tiers.length > 0,
    tier: tier !== null,
    bookingNeeded: booking,
    booking: useReserved,
  });
  const ready = missing.length === 0;
  const busy = op.state.phase === 'busy';

  // 刷了手牌再选的这间：查一下那一张（能查的账户）；iPad 默认第一张为主手牌
  useEffect(() => {
    autoFocusField(tagRef.current);
    if (noKeys() && first.length > 0) setPrimary((p) => p ?? first[0]!);
    if (canLookup)
      for (const code of first)
        void lookup(code).then((info) =>
          setRows((rs) => {
            const next = info === 'bad' ? rs.filter((r) => r.code !== code) : rs.map((r) => (r.code === code ? { ...r, info } : r));
            if (info === 'bad' && noKeys()) setPrimary((p) => (p === code ? (next[0]?.code ?? null) : p));
            return next;
          }),
        );
    // 只在打开时
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 这间开单的结果待确认：收起这一栏，右栏的房间详情里查回、重提或作废（与回车开单同一处）
  useEffect(() => {
    if (op.pending) onClose();
  }, [op.pending, onClose]);

  const lookup = async (code: string): Promise<Row['info'] | 'bad'> => {
    try {
      const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(code)}`);
      return { zone: g.zone, guest: g.guest, checkedInAt: g.checkedInAt };
    } catch (e) {
      setProblem(`手牌 ${code}：${errorMessage(e)}`);
      return 'bad';
    }
  };
  /** 登记一张：格式、重复当场拦；能查的查一下在不在店。返回登记上没有与读卡那一行的话 */
  const add = async (raw: string): Promise<{ ok: boolean; text: string }> => {
    const code = normalizeTagCode(raw);
    const fail = (t: string) => (setProblem(t), { ok: false, text: t });
    if (!code) return fail('先刷手牌或输牌号');
    if (!tagLike(code)) return fail(`「${raw.trim()}」不像牌号：例如 A023、1088`);
    if (rows.some((r) => r.code === code)) return fail(`手牌 ${code} 已经登记了`);
    if (rows.length >= MAX_USAGE_GUESTS) return fail(`一间最多登记 ${MAX_USAGE_GUESTS} 张手牌`);
    setProblem(null);
    let info: Row['info'] = null;
    if (canLookup) {
      setLooking((l) => [...l, code]);
      const got = await lookup(code);
      setLooking((l) => l.filter((x) => x !== code));
      setProblem((p) => (p === STILL_LOOKING ? null : p));
      if (got === 'bad') return { ok: false, text: `手牌 ${code} 没登记上` };
      info = got;
    }
    setRows((rs) => (rs.some((r) => r.code === code) ? rs : [...rs, { code, info }]));
    // iPad 无回车键：登记第一张手牌时默认选为主手牌（可点选切换其他手牌）；桌面键盘照旧回车往下走
    if (noKeys()) setPrimary((p) => p ?? code);
    return { ok: true, text: `登记了手牌 ${code}` };
  };
  const addTyped = () => {
    const v = text;
    if (!v.trim()) return setProblem('先刷手牌或输牌号');
    setText('');
    void add(v);
  };
  const remove = (code: string) => {
    const next = rows.filter((r) => r.code !== code);
    setRows(next);
    if (primary === code) setPrimary(noKeys() ? (next[0]?.code ?? null) : null);
  };

  /** 回车：往下一步走；都填齐了就开房 */
  const advance = () => {
    if (rows.length === 0) return autoFocusField(tagRef.current);
    if (guests === null || guests < rows.length) {
      // 少于手牌数的说法已经写在人数框旁边（guestsNote），这里只把光标放回去
      if (guestsText && guests === null) setProblem('人数至少 1 位');
      return autoFocusField(guestsRef.current, { select: true });
    }
    if (primary === null) return autoFocusField(chipsRef.current?.querySelector('button'));
    if (tiers.length && tier === null) return autoFocusField(tiersRef.current?.querySelector('button'));
    if (booking && !useReserved) return autoFocusField(rootRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]'));
    void submit();
  };
  /** 选了主手牌、档位以后光标挪到下一步（画完再挪：开房按钮要先变成能按的） */
  const [focusNext, setFocusNext] = useState(0);
  useEffect(() => {
    if (focusNext) autoFocusField(tiers.length && tier === null ? tiersRef.current?.querySelector('button') : goRef.current);
    // 只跟着「选了一项」走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNext]);
  const pickPrimary = (code: string) => {
    setPrimary(code);
    setProblem(null);
    setFocusNext((n) => n + 1);
  };
  const submit = async () => {
    if (looking.length) return setProblem(STILL_LOOKING);
    if (!ready || busy || primary === null || guests === null) return;
    const x: OpenUsageFields = {
      tagCode: primary,
      otherTags: rows.map((r) => r.code).filter((c) => c !== primary),
      guests,
      note: note.trim(),
      ...(useReserved ? { useReserved: true } : {}),
      ...(tier !== null ? { tierHours: tier } : {}),
    };
    const u = await hotel.sendOpen(room, x);
    if (u) onOpened();
  };

  const onTagKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (text.trim()) {
        const v = text;
        setText('');
        void add(v);
      } else advance();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (text) setText('');
      else onClose('不开房了');
    }
  };
  const onFieldKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      advance();
    }
  };
  /** 整栏：Esc 不开了；光标在选项上按左右在几项之间挪 */
  const onRootKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      return onClose('不开房了');
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target instanceof HTMLButtonElement && e.target.dataset.chip) {
      e.preventDefault();
      e.stopPropagation();
      const list = [...(e.target.parentElement?.querySelectorAll<HTMLButtonElement>('button[data-chip]') ?? [])];
      const i = list.indexOf(e.target);
      list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowLeft' ? -1 : 1)))]?.focus();
    }
    // 回车落在选项、按钮上照按钮自己的；落在别处（没有焦点的地方）往下走
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement) && !isTypingTarget(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      advance();
    }
  };
  handle.current = {
    tags: () => rows.map((r) => r.code),
    swipe: async (code) => {
      autoFocusField(tagRef.current);
      return add(code);
    },
    // 光标不在这一栏（底部输入框、页面上）：敲字进手牌框，回车往下走，Esc 不开了
    key: (e) => {
      // 落在这一栏里的键这一栏自己管（选项上的回车是点它）
      if (rootRef.current?.contains(e.target as Node)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        return onClose('不开房了');
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        return advance();
      }
      if (e.key.length === 1) {
        e.preventDefault();
        tagRef.current?.focus();
        setText((t) => (t + e.key).slice(0, 20));
      }
    },
  };

  const label = (n: string, t: string, done: boolean) => (
    <h3 className="flex items-center gap-2 text-[13px] font-bold text-ink">
      <span className={cn('inline-flex size-5 items-center justify-center rounded-full text-[12px]', done ? 'bg-pine text-paper' : 'bg-paper-3 text-ink-2')}>{n}</span>
      {t}
    </h3>
  );
  return (
    <div ref={rootRef} onKeyDown={onRootKey} className="flex shrink-0 flex-col rounded-[14px] border border-pine bg-card" data-testid="open-reg">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 px-4 pt-3 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="min-w-0 flex-1 text-[15px] font-bold break-words">开房登记 · {roomName(room)}</h2>
            <span className="text-[12px] text-ink-3">{room.businessType}</span>
          </div>
          <p className="mt-0.5 text-[12.5px] text-ink-3" data-testid="open-reg-kind">
            {party ? '开房后能给房里的客人安排康美项目、点单；房费只挂主手牌' : `${room.businessType}只开房计时，不能做康美项目；房费只挂主手牌`}
          </p>
        </div>

        <section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
          <div className="flex items-center justify-between">
            {label('1', '客人手牌', rows.length > 0)}
            <span className="text-[12px] text-ink-3">已登记 {rows.length} 张</span>
          </div>
          <div className="flex gap-1.5">
            <input
              ref={tagRef}
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, 20))}
              onKeyDown={onTagKey}
              placeholder={keyed('刷手牌，或输牌号回车加入；能连着刷', '刷手牌，或输牌号点「加入」')}
              aria-label="客人手牌"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              className="h-11 min-w-0 flex-1 rounded-md border border-line-strong bg-card px-3 text-[16px] font-bold outline-none placeholder:text-[13px] placeholder:font-normal placeholder:text-ink-4 focus:border-pine"
              data-testid="open-reg-tag"
            />
            <Button type="button" variant="secondary" size="md" disabled={looking.length > 0} onClick={addTyped} className="h-11 shrink-0 px-4" data-testid="open-reg-tag-add">
              加入
            </Button>
          </div>
          {looking.length > 0 && <p className="text-[12.5px] text-ink-3">正在查手牌 {looking.join('、')}…</p>}
          {problem && (
            <p role="alert" className="text-[12.5px] font-semibold text-clay" data-testid="open-reg-problem">
              {problem}
            </p>
          )}
          {rows.length > 0 && (
            <ol className="grid grid-cols-[minmax(0,1fr)] gap-1" data-testid="open-reg-rows">
              {rows.map((r, i) => (
                <li key={r.code} className="flex items-center gap-2 rounded-md bg-paper-2 px-2.5 py-1.5 text-[13px]" data-testid={`open-reg-row-${r.code}`}>
                  <span className="num w-5 text-ink-3">{i + 1}</span>
                  <span className="shrink-0 font-bold whitespace-nowrap text-ink">手牌 {r.code}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">{r.info ? `${ZONE_LABELS[r.info.zone]?.title ?? ''} · ${formatTime(r.info.checkedInAt)} 入场` : ''}</span>
                  {primary === r.code && <Badge tone="pine">主手牌</Badge>}
                  <button
                    type="button"
                    onClick={() => remove(r.code)}
                    className="tap relative inline-flex size-7 items-center justify-center rounded-md text-ink-3 hover:bg-paper-3 hover:text-ink"
                    aria-label={`去掉手牌 ${r.code}`}
                    data-testid={`open-reg-remove-${r.code}`}
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {label('2', '人数', guests !== null && guests >= Math.max(1, rows.length))}
            <input
              ref={guestsRef}
              value={guestsText}
              onChange={(e) => {
                setGuestsText(e.target.value.replace(/\D/g, '').slice(0, 2));
                setProblem(null);
              }}
              onKeyDown={onFieldKey}
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder="几位"
              aria-label="人数"
              autoComplete="off"
              enterKeyHint="next"
              className="num h-10 w-20 rounded-md border border-line-strong bg-card px-3 text-center text-[16px] font-bold outline-none placeholder:text-[13px] placeholder:font-normal placeholder:text-ink-4 focus:border-pine"
              data-testid="open-reg-guests"
            />
            <div className="flex flex-wrap gap-1" role="group" aria-label="快捷人数">
              {[2, 4, 6, 8].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => {
                    setGuestsText(String(n));
                    setProblem(null);
                  }}
                  className={cn(
                    'tap relative h-9 touch-manipulation rounded-md border px-2.5 text-[13px] font-semibold transition-colors',
                    guests === n ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-paper-2 text-ink-2 hover:border-ink-3',
                  )}
                  data-testid={`open-reg-guests-quick-${n}`}
                >
                  {n}人
                </button>
              ))}
            </div>
            {guestNote && (
              <span className={cn('text-[12px]', guestNote.tone === 'bad' ? 'text-ember-deep' : 'text-yuzu-deep')} data-testid="open-reg-guests-note">
                {guestNote.text}
              </span>
            )}
          </div>
        </section>

        <section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
          {label('3', '主手牌', primary !== null)}
          {rows.length === 0 ? (
            <p className="text-[12.5px] text-ink-3">先登记手牌，再从登记的手牌里选一张</p>
          ) : (
            <>
              <div ref={chipsRef} className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="主手牌" data-testid="open-reg-primary">
                {rows.map((r, i) => (
                  <button
                    key={r.code}
                    type="button"
                    role="radio"
                    aria-checked={primary === r.code}
                    data-chip="primary"
                    onClick={() => pickPrimary(r.code)}
                    className={cn(
                      'tap relative inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold transition-colors',
                      primary === r.code ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink hover:border-ink-3',
                    )}
                    data-testid={`open-reg-primary-${r.code}`}
                  >
                    手牌 {r.code}
                    {i === 0 && <span className={cn('text-[12px]', primary === r.code ? 'text-paper/80' : 'text-ink-3')}>第一位</span>}
                  </button>
                ))}
              </div>
              <p className="text-[12px] text-ink-3">{keyed(`回车 = 第一位登记的 ${rows[0]!.code}`, `已默认首位 ${rows[0]!.code}，点别的牌可切换`)} · 房费只挂主手牌，别的客人登记了不挂</p>
            </>
          )}
        </section>

        {tiers.length > 0 && (
          <section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            {label('4', '档位', tier !== null)}
            <div ref={tiersRef} className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="档位" data-testid="open-reg-tiers">
              {tiers.map((t) => (
                <button
                  key={t.hours}
                  type="button"
                  role="radio"
                  aria-checked={tier === t.hours}
                  data-chip="tier"
                  onClick={() => {
                    setTier(t.hours);
                    setFocusNext((n) => n + 1);
                  }}
                  className={cn(
                    'tap relative inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold transition-colors',
                    tier === t.hours ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink hover:border-ink-3',
                  )}
                  data-testid={`open-reg-tier-${t.hours}`}
                >
                  {t.hours} 小时 <span className="num">{formatYuan(t.price)}</span>
                </button>
              ))}
            </div>
            <p className="text-[12px] text-ink-3">按价格表收 · 超了自动升到能盖住的档，只升不降</p>
          </section>
        )}

        <label className="grid grid-cols-[minmax(0,1fr)] gap-1 text-[13px] font-bold text-ink">
          备注（选填）
          <input
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, MAX_USAGE_NOTE))}
            onKeyDown={onFieldKey}
            placeholder="例如 生日会"
            autoComplete="off"
            enterKeyHint="done"
            className="h-10 rounded-md border border-line-strong bg-card px-3 text-[14px] font-normal outline-none placeholder:text-ink-4 focus:border-pine"
            data-testid="open-reg-note"
          />
        </label>

        {booking && (
          <ConfirmCheck checked={useReserved} onChange={setUseReserved} tone="clay">
            {bookedWhen(room, now, tier)}
            {room.booking && `（${bookedWho(room.booking)} · ${formatTime(room.booking.startsAt)}）`}：仍要现场开房，记进审计
          </ConfirmCheck>
        )}
        {op.state.phase === 'error' && <Notice tone="error" title={`没开上：${op.state.message}`} />}
      </div>

      {/* 开房按钮贴在这一栏最下面：登记的手牌再多也不用往下滚找它 */}
      <div className="sticky bottom-0 mt-auto rounded-b-[14px] border-t border-line bg-card px-4 py-3" data-testid="open-reg-bar">
        <p className={cn('mb-2 text-[12.5px]', ready ? 'text-ink-2' : 'font-semibold text-ember-deep')} data-testid="open-reg-missing">
          {ready
            ? `主手牌 ${primary}${rows.length > 1 ? ` · 另登记 ${rows.length - 1} 位` : ''} · ${guests} 人${tier !== null ? ` · ${tier} 小时档` : ''}`
            : `还差：${missing.join('、')}，填完才能开房`}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="quiet" size="lg" className="shrink-0" onClick={() => onClose('不开房了')} data-testid="open-reg-cancel">
            取消{!noKeys() && <Kbd className="ml-1 max-[400px]:hidden">Esc</Kbd>}
          </Button>
          <Button
            ref={goRef}
            variant="primary"
            size="lg"
            className="h-12 min-w-0 flex-1 gap-2 px-3 disabled:cursor-not-allowed"
            disabled={!ready || busy || looking.length > 0}
            onClick={() => void submit()}
            data-testid="open-reg-go"
          >
            <span className="truncate">{busy ? '正在开房…' : ready ? keyed('开房（回车）', '开房') : '开房'}</span>
            {ready && !busy && !noKeys() && <Kbd className="shrink-0 max-[1100px]:hidden">Enter</Kbd>}
          </Button>
        </div>
      </div>
    </div>
  );
}
