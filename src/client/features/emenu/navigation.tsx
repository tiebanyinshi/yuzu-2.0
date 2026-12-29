import { useCallback, useEffect, useRef, useState } from 'react';
import { messages, namePair, useLang, useM } from './i18n';
import { dotsScale } from './dots';
import { BIG, box, useBig } from './stage';
import type { StripHandle } from './strip';
import type { FlatPage } from './catalog';

/** 同步条带、分类页码和键盘翻页，弹层打开时不响应方向键。 */
export function useMenuNavigation(flat: FlatPage[], keyboardEnabled: boolean) {
  const strip = useRef<StripHandle>(null);
  const [index, setIndex] = useState(0);
  const at = flat[Math.min(index, flat.length - 1)] ?? null;
  /** 翻到第 i 页：slide 滑过去（翻页小点、键盘左右键）；jump 直接到；zoom 直接到、那一页轻微放大缓入（点分类页签） */
  const goTo = useCallback((i: number, mode: 'slide' | 'jump' | 'zoom' = 'slide') => {
    strip.current?.goTo(i, mode);
    setIndex(i);
  }, []);
  // 后台改了版面、过了供应时段：尽量留在原来那个分类的那一页
  const anchor = useRef<{ categoryId: number; pageNo: number } | null>(null);
  useEffect(() => {
    if (at) anchor.current = { categoryId: at.category.id, pageNo: at.pageNo };
  }, [at]);
  useEffect(() => {
    const a = anchor.current;
    if (!a || flat.length === 0) return;
    const same = flat.findIndex((f) => f.category.id === a.categoryId && f.pageNo === a.pageNo);
    const next =
      same >= 0
        ? same
        : Math.max(
            0,
            flat.findIndex((f) => f.category.id === a.categoryId),
          );
    if (next !== index || (strip.current && strip.current.page() !== next)) goTo(next, 'jump');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flat]);
  useEffect(() => {
    if (!keyboardEnabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' && index < flat.length - 1) goTo(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) goTo(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keyboardEnabled, index, flat.length, goTo]);

  return { strip, index, setIndex, at, goTo };
}

/** 页面底部的翻页小点（设计稿之外补的）：只画当前分类的各页 */
export function PageDots({
  flat,
  index,
  onGo,
  width = 1024,
  height = 14,
}: {
  flat: FlatPage[];
  index: number;
  onGo: (i: number, mode?: 'slide' | 'jump' | 'zoom') => void;
  width?: number;
  /** 「翻页圆点」那一块的高（8.4.x）：工作台里拉高了圆点按比例跟着大 */
  height?: number;
}) {
  const large = useBig();
  const m = useM();
  const at = flat[index];
  if (!at) return null;
  const first = index - at.pageNo;
  const n = at.category.pages.length;
  const hasMore = flat.length > 1;
  if (!hasMore) return null;
  return (
    // 画在「翻页圆点」那一块的左上角（默认在 0, 742、宽 1024：与改造前一样），圆点在块里居中
    <div
      style={{ ...box(0, 0, width, 14), display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 7, ...dotsScale(height, large ? 1.5 : 1) }}
      data-testid="emenu-dots"
      data-page={index}
      data-pages={flat.length}
    >
      {first > 0 && <Dot onClick={() => onGo(first - 1)} label={m.prevCategory} small testId="emenu-dot-prev" />}
      {Array.from({ length: n }, (_, i) => (
        <Dot key={i} on={first + i === index} onClick={() => onGo(first + i)} label={m.pageNo(i + 1)} testId={`emenu-dot-${i}`} />
      ))}
      {first + n < flat.length && <Dot onClick={() => onGo(first + n)} label={m.nextCategory} small testId="emenu-dot-next" />}
    </div>
  );
}

function Dot({ on, onClick, label, small, testId }: { on?: boolean; onClick: () => void; label: string; small?: boolean; testId: string }) {
  const size = small ? 2.4 : 4;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-current={on || undefined}
      style={{
        position: 'relative',
        width: on ? 12 : size,
        height: size,
        padding: 0,
        border: 0,
        borderRadius: 2,
        background: on ? 'var(--em-tan)' : 'var(--em-photo)',
        transition: 'width var(--em-in) var(--em-ease), background-color var(--em-in) ease',
      }}
      data-testid={testId}
    >
      <span style={{ position: 'absolute', inset: '-10px -3.5px' }} />
    </button>
  );
}

/** 这份菜单还没有可显示的分类（设计稿之外补的）：后台还在排、或这张桌一道都不卖 */
export function NoMenu() {
  const lang = useLang();
  const m = useM();
  const title = namePair(messages('zh').noMenuPreparing, messages('en').noMenuPreparing, lang);
  const large = useBig();
  return (
    <div className="em-page-in" style={{ ...box(0, 0, 1024, 768) }} data-testid="emenu-empty">
      <div style={{ ...box(0, 0, 1024, 768), transform: large ? `scale(${BIG.ui})` : undefined, transformOrigin: '512px 384px' }}>
        {title.mainEn ? (
          <>
            <div className="em-en" style={{ ...box(0, 304, 1024), textAlign: 'center', fontSize: 22, lineHeight: '22px', letterSpacing: '0.06em' }}>
              {title.main}
            </div>
            <div style={{ ...box(0, 336, 1024), textAlign: 'center', fontSize: 13, color: 'var(--em-mute)' }}>{title.sub}</div>
          </>
        ) : (
          <>
            <div style={{ ...box(0, 300, 1024), textAlign: 'center', fontSize: 28, lineHeight: '28px' }}>{title.main}</div>
            <div className="em-en" style={{ ...box(0, 336, 1024), textAlign: 'center', fontSize: 11, color: 'var(--em-mute)', letterSpacing: '0.4px' }}>
              {title.sub}
            </div>
          </>
        )}
        <div style={{ ...box(312, 384, 400), fontSize: 14, lineHeight: '28px', textAlign: 'center' }}>
          <span style={{ fontSize: 12, color: 'var(--em-mute)' }}>{m.menuNotSet}</span>
        </div>
      </div>
    </div>
  );
}
