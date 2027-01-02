/**
 * 轰趴房「安排康美项目」先选给谁做（店主 2026-12-21，docs/CRM_ROOM_FLOW.md 第 76 节）：点按钮或按 F8，右栏直接列出房里登记的客人，
 * 主手牌在第一行；按数字键或点一下选人，不用再刷一次卡。正在做项目的那位灰着（加钟、加项目在他那一单里）；
 * 不在名单里的客人刷手牌或输牌号也能选（不用先登记进这间）。选好了进康美那一单（房间就是这间，第 59 节），项目挂做项目那位自己的手牌，
 * 不挂主手牌、不影响房费。棋牌房没有这一步（不安排康美项目）
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject } from 'react';
import { normalizeTagCode } from '@shared/frontdesk';
import type { RoomCard as Room, RoomGuestLookup } from '@shared/room-center';
import { Badge, Button, Kbd } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { autoFocusField, keyed, noKeys } from '../../lib/keysMode';
import { cn } from '../../lib/utils';
import { useRowPick } from './deskRowPick';
import type { SideHandle } from './roomDeskOpenReg';
import { roomName, tagLike } from './roomDeskModel';
import { rosterOf } from './roomDeskRoster';

export function ArrangePickBox({
  room,
  handle,
  onPick,
  onClose,
}: {
  room: Room;
  handle: MutableRefObject<SideHandle | null>;
  /** 进康美那一单（房间就是这间）；进了返回 true */
  onPick: (g: RoomGuestLookup) => boolean;
  onClose: (why?: string) => void;
}) {
  const list = rosterOf(room);
  // 记的是哪一位：别处换了主手牌、移出了人，名单会重排；选中的移出了就谁也不选（回车直接就开这一单）
  const {
    row: cur,
    pick: setCur,
    move,
  } = useRowPick(
    list.map((e) => e.visitId),
    { gone: 'none' },
  );
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [looking, setLooking] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    autoFocusField(rootRef.current);
    // 起始那一行是第一位不忙的；只在打开时
    setCur(
      Math.max(
        0,
        list.findIndex((e) => !e.busy),
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = async (raw: string): Promise<{ ok: boolean; text: string }> => {
    const code = normalizeTagCode(raw);
    const fail = (t: string) => (setProblem(t), { ok: false, text: t });
    if (!tagLike(code)) return fail(`「${raw.trim()}」不像牌号：例如 A023、1088`);
    const busy = list.find((e) => e.tagCode === code && e.busy);
    if (busy) return fail(`手牌 ${code} 在做${busy.doing[0] ? `「${busy.doing[0].itemName}」` : '项目'}：加钟、加项目在他那一单里做`);
    setProblem(null);
    setLooking(code);
    try {
      const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(code)}`);
      if (onPick(g)) onClose();
      return { ok: true, text: `给手牌 ${g.tagCode} 安排康美项目` };
    } catch (e) {
      return fail(`手牌 ${code}：${errorMessage(e)}`);
    } finally {
      setLooking(null);
    }
  };
  const pickAt = (i: number) => {
    const e = list[i];
    if (!e) return setProblem(`没有第 ${i + 1} 位：按 1 到 ${list.length} 选，或刷手牌`);
    setCur(i);
    void choose(e.tagCode);
  };
  /** 空着回车：选中的那一位 */
  const pickCur = () => (cur < 0 ? setProblem('刚才选中的那位已经不在名单里了，按 ↑ ↓ 选好再按一次') : pickAt(cur));
  /** 光标不在输入框里（这一栏、页面上、底部输入框）按的键：数字选人、上下挪、回车选、Esc 不安排了、敲字进输入框 */
  const outside = (e: KeyboardEvent | ReactKeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      return onClose('不安排康美项目了');
    }
    if (/^[1-9]$/.test(e.key)) {
      e.preventDefault();
      return pickAt(Number(e.key) - 1);
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      return move(e.key === 'ArrowDown' ? 1 : -1);
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      return list.length ? pickCur() : autoFocusField(inputRef.current);
    }
    if (e.key.length === 1) {
      e.preventDefault();
      inputRef.current?.focus();
      setText((t) => (t + e.key).slice(0, 20));
    }
  };
  const onRootKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // 输入框自己管回车、Esc，别的键照常打字；客人那一行上的回车、空格是点它
    if (e.target === inputRef.current) return;
    if (e.target instanceof HTMLButtonElement && (e.key === 'Enter' || e.key === ' ')) return;
    e.stopPropagation();
    outside(e);
  };
  const submitTyped = () => {
    const v = text.trim();
    if (!v) return list.length ? pickCur() : setProblem('先刷手牌或输牌号');
    setText('');
    if (/^[1-9]$/.test(v)) return pickAt(Number(v) - 1);
    void choose(v);
  };
  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      submitTyped();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (text) setText('');
      else onClose('不安排康美项目了');
    }
  };
  handle.current = {
    swipe: (code) => choose(code),
    key: (e) => {
      // 落在这一栏里的键这一栏自己管（客人那一行上的回车是点它）
      if (rootRef.current?.contains(e.target as Node)) return;
      outside(e);
    },
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={onRootKey}
      className="rounded-[14px] border border-pine bg-card px-4 py-3 outline-none focus-visible:shadow-[0_0_0_3px_rgb(36_73_58/0.12)]"
      data-testid="arrange-pick"
    >
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-[15px] font-bold break-words">安排康美项目 · {roomName(room)}</h2>
        <Button size="sm" variant="quiet" onClick={() => onClose('不安排康美项目了')} data-testid="arrange-pick-cancel">
          返回{!noKeys() && <Kbd className="ml-1">Esc</Kbd>}
        </Button>
      </div>
      <p className="mt-1 rounded-md bg-lake-soft px-2.5 py-1.5 text-[12.5px] text-ink-2">项目挂做项目那位自己的手牌，跟康美房间一样；不挂主手牌，不影响房费</p>
      <h3 className="mt-2.5 text-[13px] font-bold text-ink">房里登记的客人 {list.length} 位</h3>
      {list.length === 0 ? (
        <p className="mt-1 text-[12.5px] text-ink-3">看不到这间的登记：刷要做项目那位客人的手牌</p>
      ) : (
        <ul className="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1" role="listbox" aria-label="选给哪位客人安排">
          {list.map((e, i) => (
            <li key={e.visitId} role="option" aria-selected={i === cur} aria-disabled={e.busy}>
              <button
                type="button"
                onClick={() => pickAt(i)}
                disabled={!!looking}
                className={cn(
                  'tap relative flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-[13px] transition-colors',
                  e.busy ? 'border-line bg-paper-2 text-ink-3' : i === cur ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-card text-ink hover:border-ink-3',
                )}
                data-testid={`arrange-pick-${e.tagCode}`}
              >
                {i < 9 && <Kbd className="shrink-0">{i + 1}</Kbd>}
                <span className="shrink-0 font-bold whitespace-nowrap">手牌 {e.tagCode}</span>
                {e.primary && <Badge tone="pine">主手牌</Badge>}
                {/* 窄栏里在做项目那一行折成两行，不把说法挤没 */}
                <span className={cn('min-w-0 flex-1 text-[12px]', !e.busy && 'truncate')}>
                  {e.busy ? `在做 ${e.doing.map((d) => d.itemName).join('、') || '项目'}；加钟、加项目在他那一单` : '还没有项目'}
                </span>
                {!e.busy && <span className="shrink-0 text-[12px] font-semibold text-pine max-[400px]:hidden">{i === cur ? keyed('回车选他', '选他') : '选他'}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="mt-2.5 grid gap-1 text-[12.5px] font-semibold text-ink-2">
        不在名单里的客人
        <div className="flex gap-1.5">
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value.slice(0, 20))}
            onKeyDown={onInputKey}
            placeholder={keyed('刷手牌，或输牌号回车', '刷手牌，或输牌号点「选他」')}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            className="h-10 min-w-0 flex-1 rounded-md border border-dashed border-line-strong bg-card px-3 text-[15px] font-bold outline-none placeholder:text-[13px] placeholder:font-normal placeholder:text-ink-4 focus:border-pine"
            data-testid="arrange-pick-tag"
          />
          <Button type="button" variant="secondary" size="sm" disabled={!!looking} onClick={submitTyped} className="h-10 shrink-0 px-3.5" data-testid="arrange-pick-tag-go">
            选他
          </Button>
        </div>
      </label>
      {looking && <p className="mt-1 text-[12.5px] text-ink-3">正在查手牌 {looking}…</p>}
      {problem && (
        <p role="alert" className="mt-1 text-[12.5px] font-semibold text-clay" data-testid="arrange-pick-problem">
          {problem}
        </p>
      )}
      <p className="mt-2 text-[12px] text-ink-3">{keyed(`按 1–${Math.min(9, Math.max(1, list.length))} 选人，或 ↑ ↓ 再回车；直接刷卡 = 选这位`, '点一位客人；直接刷卡 = 选这位')}</p>
    </div>
  );
}
