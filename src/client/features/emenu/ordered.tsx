// 订单抽屉「已下单」那一页（店主 2027-01-02 MX5，docs/EMENU_BUFFET_DRINKS.md 第 5 节）：平板在客人手上，别人点过什么不能随便看，
// 输点单密码才取一次。看到的是门店系统那一刻的样子，写「截至几点」，不自己刷新；再看再输。离开这张桌就丢掉。
// 自助桌分两组：本桌自助已点（都是 ¥0）、记在这张手牌上的；收费区的桌只有手牌那一组。

import { useEffect, useRef, useState } from 'react';
import { EMENU_PIN_LENGTH, type EmenuOrderedLine } from '@shared/emenu';
import type { TabletOrdered } from '@shared/emenu-menus';
import { formatYuan } from '@shared/money';
import { formatTime } from '../../lib/utils';
import { EnName, bothText, namePair, useLang, useM } from './i18n';
import { BackspaceIcon } from './icons';
import { BiText } from './modals';
import { ScrollArea } from './motion';
import { DX, LINE, MUTE, useDrawerDrop } from './overlays';
import { yuan } from './pages';
import { box, Hairline } from './stage';
import { reasonOf } from './tableInfo';

/** 抽屉里的点单密码键盘：输满位数自动核对，密码不留 */
function PinPad({ onSubmit }: { onSubmit: (pin: string) => Promise<void> }) {
  const lang = useLang();
  const m = useM();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 连着按得快也一位不丢、不多发：按的是 ref 里最新的
  const typed = useRef('');
  const press = (key: string) => {
    if (busy) return;
    const next = key === 'clear' ? '' : key === 'back' ? typed.current.slice(0, -1) : (typed.current + key).slice(0, EMENU_PIN_LENGTH);
    if (next === typed.current) return;
    typed.current = next;
    setPin(next);
    setError(null);
    if (next.length < EMENU_PIN_LENGTH) return;
    setBusy(true);
    onSubmit(next)
      .catch((e: unknown) => setError(bothText(reasonOf(e), lang)))
      .finally(() => {
        typed.current = '';
        setPin('');
        setBusy(false);
      });
  };
  const live = useRef(press);
  live.current = press;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) live.current(e.key);
      if (e.key === 'Backspace') live.current('back');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div style={{ ...box(DX, 164, 343.3, 310) }} data-testid="emenu-ordered-pin" data-filled={pin.length}>
      <div
        role={error ? 'alert' : undefined}
        className={lang === 'en' ? 'em-en' : undefined}
        style={{
          ...box(0, 0, 343.3, 34),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          fontSize: 13,
          lineHeight: '17px',
          color: error ? 'var(--em-error)' : MUTE,
        }}
        data-testid={error ? 'emenu-error' : undefined}
      >
        <span>{busy ? m.orderedChecking : error ? <BiText text={error} /> : m.orderedAsk}</span>
      </div>
      <div aria-hidden style={{ ...box(0, 46, 343.3, 12), display: 'flex', justifyContent: 'center', gap: 14 }}>
        {Array.from({ length: EMENU_PIN_LENGTH }, (_, i) => (
          <span
            key={i}
            style={{ width: 11, height: 11, borderRadius: '50%', boxSizing: 'border-box', border: '0.8px solid var(--em-ink)', background: i < pin.length ? 'var(--em-ink)' : 'transparent' }}
          />
        ))}
      </div>
      {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'].map((k, i) => (
        <button
          key={k}
          type="button"
          disabled={busy}
          onClick={() => press(k)}
          aria-label={k === 'clear' ? m.keyClear : k === 'back' ? m.keyBack : k}
          className="em-tap-soft"
          style={{
            ...box((i % 3) * 117.2, 74 + Math.floor(i / 3) * 59, 109, 52),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 0,
            border: 0,
            borderRadius: 2,
            background: k === 'clear' || k === 'back' ? 'var(--em-key-2)' : 'var(--em-key)',
          }}
          data-testid={`emenu-key-${k}`}
        >
          <Hairline radius={2} />
          {k === 'back' ? (
            <BackspaceIcon />
          ) : (
            <span className={k === 'clear' && lang !== 'en' ? undefined : 'em-en'} style={{ fontSize: k === 'clear' ? 14 : 20, lineHeight: '20px' }}>
              {k === 'clear' ? m.keyClear : k}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** 一组：标题 + 每样几份、多少钱 */
function Group({ title, lines, free, testId }: { title: string; lines: EmenuOrderedLine[]; /** 自助菜品：都写 ¥0 */ free?: boolean; testId: string }) {
  const lang = useLang();
  const en = lang === 'en';
  const m = useM();
  return (
    <div data-testid={testId}>
      <div className={en ? 'em-en' : undefined} style={{ padding: '10px 0 6px', borderBottom: LINE, fontSize: 12, lineHeight: '15px', color: MUTE }}>
        {title}
      </div>
      {lines.length === 0 && (
        <div className={en ? 'em-en' : undefined} style={{ padding: '10px 0', fontSize: 12, lineHeight: '15px', color: MUTE }}>
          {m.orderedNone}
        </div>
      )}
      {lines.map((l) => {
        const name = namePair(l.name, l.nameEn, lang);
        return (
          <div key={l.lineId} style={{ position: 'relative', height: 46 }} data-testid={`emenu-ordered-${l.lineId}`}>
            <div className={`em-clip${name.mainEn ? ' em-en' : ''}`} style={{ ...box(0.5, name.mainEn ? 16.9 : 15.9, 250), fontSize: name.mainEn ? 13 : 14, lineHeight: '14px' }}>
              {name.mainEn ? <EnName>{name.main}</EnName> : name.main}
              {l.quantity > 1 && (
                <span className="em-en" style={{ fontSize: 11, lineHeight: 0, color: MUTE, marginLeft: 4 }}>
                  × {l.quantity}
                </span>
              )}
            </div>
            {name.sub && (
              <div className="em-en-display em-clip" style={{ ...box(0.5, 30.6, 250), fontSize: 8, lineHeight: '8px', color: MUTE }}>
                {name.sub}
              </div>
            )}
            <div className="em-en" style={{ position: 'absolute', right: 0, top: 14.9, fontSize: 16, lineHeight: '16px' }}>
              ¥{free ? 0 : yuan(l.amount)}
            </div>
            {/* 照价与要付的不一样（水吧赠饮这类折过的）：下面写实际要付的 */}
            {!free && l.due !== l.amount && (
              <div className={en ? 'em-en' : undefined} style={{ position: 'absolute', right: 0, top: 32, fontSize: 10, lineHeight: '10px', whiteSpace: 'nowrap' }}>
                {m.orderedDue(formatYuan(l.due))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function OrderedTab({
  ordered,
  offline,
  onUnlock,
  onRefresh,
}: {
  /** 已经输过密码取到的；没有就先出键盘 */
  ordered: TabletOrdered | null;
  /** 断网点餐（没有手牌）：查不了 */
  offline: boolean;
  onUnlock: (pin: string) => Promise<void>;
  /** 点「刷新」：丢掉现在这一份，再输一次密码 */
  onRefresh: () => void;
}) {
  const en = useLang() === 'en';
  const m = useM();
  const drop = useDrawerDrop();
  if (!ordered) {
    if (!offline) return <PinPad onSubmit={onUnlock} />;
    return <div style={{ ...box(DX, 250, 343.3), textAlign: 'center', fontSize: 13, lineHeight: '20px', color: MUTE }}>{m.orderedOffline}</div>;
  }
  const { table, tag } = ordered;
  const money = yuan(tag.due);
  return (
    <>
      <ScrollArea style={{ ...box(DX, 156, 343.3, 472 - drop) }} testId="emenu-ordered">
        {!table && tag.lines.length === 0 ? (
          <div className={en ? 'em-en' : undefined} style={{ paddingTop: 90, textAlign: 'center', fontSize: 13, color: MUTE }}>
            {m.orderedEmpty}
          </div>
        ) : (
          <>
            {table && <Group title={m.orderedTable(table.name)} lines={table.lines} free testId="emenu-ordered-table" />}
            <Group title={m.orderedTag(tag.tagCode)} lines={tag.lines} testId="emenu-ordered-tag" />
          </>
        )}
      </ScrollArea>
      <div style={{ ...box(DX, 634 - drop, 343.3, 0), borderTop: LINE }} />
      <div className={en ? 'em-en' : undefined} style={{ ...box(DX, 642 - drop, 100), fontSize: 12, lineHeight: '13px', color: MUTE, whiteSpace: 'nowrap' }} data-testid="emenu-ordered-at">
        {m.orderedAt(formatTime(ordered.at))}
      </div>
      <button
        type="button"
        onClick={onRefresh}
        className={`em-tap-soft${en ? ' em-en' : ''}`}
        style={{ ...box(DX, 662 - drop, 72, 26), padding: 0, border: 0, borderRadius: 1.5, background: 'none', fontSize: 13, lineHeight: '26px' }}
        data-testid="emenu-ordered-refresh"
      >
        <span style={{ position: 'absolute', inset: '-9px 0' }} />
        <Hairline color="var(--em-tan)" />
        {m.orderedRefresh}
      </button>
      <div style={{ position: 'absolute', right: 42.1, top: 650.6 - drop, display: 'flex', alignItems: 'baseline', whiteSpace: 'nowrap' }} data-testid="emenu-ordered-total">
        {en ? (
          <span className="em-en" style={{ fontSize: 13, marginRight: 8 }}>
            {m.orderedTotal}
          </span>
        ) : (
          <span style={{ fontSize: 14 }}>{m.orderedTotal}</span>
        )}
        {/* 设计稿里 ¥ 往回压在全角冒号的空白上 */}
        <span className="em-en" style={{ fontSize: 16, marginLeft: en ? 0 : -4.6, marginRight: 1.9 }}>
          ¥
        </span>
        {/* 五位数以上收一号，不压到左边的「刷新」 */}
        <span className="em-en" style={{ fontSize: money.length > 6 ? 24 : 34, lineHeight: '34px' }}>
          {money}
        </span>
      </div>
    </>
  );
}
