// 工作台预览（/emenu?studio=<码>）顶上的那一条与「预览条件」（设计师 2026-12-17，docs/EMENU_STUDIO_1217.md）。
// 第一步：这一条写着选的门店几点、菜怎么显示。第二步：点这一条打开预览条件，在预览里直接换菜单、门店的几点、
// 菜怎么显示、语言与字号，不用回工作台。改了马上生效，条件写回地址栏（刷新不丢，真平板上一样）。
// 坐标是设计稿 1024×768 上的；颜色只用平板的 CSS 变量。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MealPeriodKey } from '@shared/dining-meals';
import { parseStudioClock, studioClockText, studioPreviewAutoMenu, studioPreviewTimeOf, type StudioMenuList, type StudioPreviewTime, type StudioPreviewView } from '@shared/studio';
import { api } from '../../lib/api';
import { storeMinuteOfDay } from '../../lib/storeTime';
import { formatTime } from '../../lib/utils';
import { useLang } from './i18n';
import { box, useBig, useBleed } from './stage';
import type { EmenuLayout } from './studio';

const MEAL_EN: Record<MealPeriodKey, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', supper: 'Late night' };

/**
 * 预览码打开的草稿：顶上一条提示（不能下单）。给了 onChange 的点这一条打开预览条件。
 * menuId：现在画的是哪份菜单（写出名字）
 */
export function StudioPreviewBand({
  preview,
  error,
  view,
  menuId = null,
  onChange,
}: {
  preview: EmenuLayout['preview'];
  error: string | null;
  view?: StudioPreviewView | null;
  menuId?: number | null;
  onChange?: (next: StudioPreviewView) => void;
}): ReactNode {
  const en = useLang() === 'en';
  const bleed = useBleed();
  const [open, setOpen] = useState(false);
  const bandRef = useRef<HTMLButtonElement>(null);
  const editable = !!preview && !!view && !!onChange;
  const listQ = useQuery({
    queryKey: ['studio', 'preview-menus', preview?.code],
    queryFn: () => api.get<StudioMenuList>(`/api/studio/preview/${encodeURIComponent(preview!.code)}/menus`),
    enabled: editable,
    retry: false,
    staleTime: 60_000,
  });
  if (!preview && !error) return null;
  const list = listQ.data ?? null;
  const until = preview ? formatTime(preview.expiresAt) : '';
  // 预览条件（设计师 2026-12-17）：画的哪份菜单、选了门店的几点、菜怎么显示，写在这一条里
  const menuName = list?.menus.find((m) => m.id === menuId)?.name ?? null;
  const at = view && view.at !== null ? studioClockText(view.at) : null;
  const how = !view
    ? ''
    : en
      ? ` · ${menuName ? `${menuName} · ` : ''}${at ? `store time ${at} · ` : ''}${view.dishes === 'all' ? 'every dish orderable' : 'dishes as at this time'}`
      : ` · ${menuName ? `${menuName} · ` : ''}${at ? `门店 ${at} · ` : ''}${view.dishes === 'all' ? '全部能点' : '照这个时间灰显'}`;
  // 切到英文时这一条也是英文（8.4.x EE4：预览里看到的就是平板上的样子，不留中文）
  const text = error
    ? en
      ? 'This preview code is wrong or has expired (valid for 30 minutes) — make a new one in the studio'
      : error
    : en
      ? `Studio preview (code ${preview!.code}) · draft, ordering is off${how} · valid until ${until}`
      : `工作台预览（码 ${preview!.code}）· 这是草稿，不能下单${how} · ${until} 前有效`;
  const style = {
    ...box(-bleed.left, 0, 1024 + bleed.left + bleed.right, 22),
    zIndex: 50,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 0,
    border: 0,
    background: error ? 'var(--em-error)' : 'var(--em-tan)',
    color: 'var(--em-light)',
    fontSize: 11,
  } as const;
  if (!editable) {
    return (
      <div style={{ ...style, pointerEvents: 'none' }} data-testid="emenu-studio-preview">
        {text}
      </div>
    );
  }
  const close = () => {
    setOpen(false);
    bandRef.current?.focus();
  };
  return (
    <>
      <button
        ref={bandRef}
        type="button"
        className="em-tap-soft"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={en ? 'Preview settings' : '预览条件'}
        style={style}
        data-testid="emenu-studio-preview"
      >
        <span>{text}</span>
        <span style={{ fontWeight: 600 }}>{en ? 'Change ▾' : '改条件 ▾'}</span>
      </button>
      {open && <PreviewPanel view={view!} list={list} en={en} onChange={onChange!} onClose={close} />}
    </>
  );
}

/** 一个可选项（按下的那个深棕底） */
function Chip({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: ReactNode; testId: string }) {
  return (
    <button
      type="button"
      className="em-tap-soft"
      aria-pressed={on}
      onClick={onClick}
      style={{
        minHeight: 36,
        padding: '0 12px',
        border: `0.5px solid ${on ? 'var(--em-ink)' : 'var(--em-tan)'}`,
        borderRadius: 1.5,
        // 按下的那一项深棕底、浅字（卡其底配浅字太淡，看不清选了哪个）
        background: on ? 'var(--em-ink)' : 'transparent',
        color: on ? 'var(--em-light)' : 'var(--em-ink)',
        fontSize: 13,
        lineHeight: '15px',
      }}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '64px 1fr', alignItems: 'start', gap: 8 }}>
      <span style={{ paddingTop: 10, fontSize: 12, color: 'var(--em-ink)', opacity: 0.72 }}>{label}</span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>{children}</div>
    </div>
  );
}

/** 预览条件：哪份菜单、门店的几点、菜怎么显示、语言与字号。点了马上生效（选了时间、菜单这一类就收起来看结果） */
function PreviewPanel({ view, list, en, onChange, onClose }: { view: StudioPreviewView; list: StudioMenuList | null; en: boolean; onChange: (next: StudioPreviewView) => void; onClose: () => void }) {
  const meals = list?.meals ?? [];
  // 字号档：链接上没写的跟后台设置，按下的是现在实际画的那一档
  const big = useBig();
  const [custom, setCustom] = useState(() => studioPreviewTimeOf(view.at, meals) === 'custom');
  const now = storeMinuteOfDay();
  const minute = view.at ?? now;
  const mode: StudioPreviewTime = custom ? 'custom' : studioPreviewTimeOf(view.at, meals);
  const auto = studioPreviewAutoMenu(list, minute);
  const set = (patch: Partial<StudioPreviewView>, keepOpen = false) => {
    onChange({ ...view, ...patch });
    if (!keepOpen) onClose();
  };
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 打开时把焦点放到按下的那一项上（键盘能直接换；都是按钮，iPad 不弹键盘）
    panel.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true });
  }, []);
  const t = en
    ? {
        title: 'Preview settings',
        menu: 'Menu',
        time: 'Time',
        dishes: 'Dishes',
        display: 'Display',
        auto: 'By time',
        now: 'Now',
        custom: 'Custom',
        all: 'Every dish orderable',
        live: 'As at this time',
        design: 'Original',
        big: 'Larger',
        off: ' (inactive)',
        close: 'Close',
      }
    : {
        title: '预览条件',
        menu: '菜单',
        time: '时间',
        dishes: '菜品',
        display: '显示',
        auto: '按时间自动',
        now: '现在',
        custom: '自定义',
        all: '全部能点',
        live: '照这个时间',
        design: '原样',
        big: '放大',
        off: '（停用）',
        close: '关闭',
      };
  const hint =
    view.dishes === 'all'
      ? en
        ? 'Every dish is drawn as orderable — go all the way to the order drawer (ordering is off).'
        : '每道菜都按能点画，可以一路点到订单抽屉看完成稿（不能下单）。'
      : en
        ? `As at ${studioClockText(minute)}: dishes outside serving hours are greyed with their start time; bars follow their hours; sold-out and off-menu are as now.`
        : `按 ${studioClockText(minute)} 算：不在出餐时间的灰掉、写几点开卖，水吧果吧按供应时间；沽清、下架照现在的。`;
  return (
    <>
      {/* 点外面收起；不压暗，看得见下面的页 */}
      <div onClick={onClose} style={{ ...box(0, 0, 1024, 768), zIndex: 60 }} data-testid="emenu-preview-outside" />
      <div
        ref={panel}
        role="group"
        aria-label={t.title}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
        className="em-pop"
        style={{
          ...box(232, 30, 560),
          zIndex: 61,
          maxHeight: 700,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          touchAction: 'pan-y',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: '14px 18px 16px',
          background: 'var(--em-modal)',
          borderRadius: 10,
          boxShadow: '0 10px 30px rgb(0 0 0 / 0.25)',
          color: 'var(--em-ink)',
          pointerEvents: 'auto',
        }}
        data-testid="emenu-preview-panel"
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>{t.title}</span>
          <Chip on={false} onClick={onClose} testId="emenu-preview-close">
            {t.close}
          </Chip>
        </div>
        <Row label={t.menu}>
          <Chip on={view.menu === null} onClick={() => set({ menu: null })} testId="emenu-preview-menu-auto">
            {t.auto}
            {auto ? (en ? ` (uses "${auto.name}")` : `（用「${auto.name}」）`) : ''}
          </Chip>
          {(list?.menus ?? []).map((m) => (
            <Chip key={m.id} on={view.menu === m.id} onClick={() => set({ menu: m.id })} testId={`emenu-preview-menu-${m.id}`}>
              {m.name}
              {m.active ? '' : t.off}
            </Chip>
          ))}
        </Row>
        <Row label={t.time}>
          <Chip
            on={mode === 'now'}
            onClick={() => {
              setCustom(false);
              set({ at: null });
            }}
            testId="emenu-preview-time-now"
          >
            {t.now} {studioClockText(now)}
          </Chip>
          {meals.map((p) => (
            <Chip
              key={p.key}
              on={mode === `meal:${p.key}`}
              onClick={() => {
                setCustom(false);
                set({ at: p.start });
              }}
              testId={`emenu-preview-time-${p.key}`}
            >
              {en ? MEAL_EN[p.key] : p.name} {studioClockText(p.start)}
            </Chip>
          ))}
          <Chip
            on={mode === 'custom'}
            onClick={() => {
              setCustom(true);
              set({ at: minute }, true);
            }}
            testId="emenu-preview-time-custom"
          >
            {t.custom}
          </Chip>
          {mode === 'custom' && (
            <input
              type="time"
              step={60}
              value={studioClockText(minute)}
              onChange={(e) => {
                const at = parseStudioClock(e.target.value);
                if (at !== null) set({ at }, true);
              }}
              aria-label={en ? 'Store time' : '门店的几点'}
              // 系统字：品牌字没有钟点里「上午 / PM」前后那个窄空格，会画成一个方块
              style={{
                height: 36,
                padding: '0 8px',
                border: '0.5px solid var(--em-tan)',
                borderRadius: 1.5,
                background: 'transparent',
                color: 'var(--em-ink)',
                fontSize: 16,
                fontFamily: 'system-ui, sans-serif',
              }}
              data-testid="emenu-preview-clock"
            />
          )}
        </Row>
        <Row label={t.dishes}>
          <Chip on={view.dishes === 'all'} onClick={() => set({ dishes: 'all' })} testId="emenu-preview-dishes-all">
            {t.all}
          </Chip>
          <Chip on={view.dishes === 'live'} onClick={() => set({ dishes: 'live' })} testId="emenu-preview-dishes-live">
            {t.live}
          </Chip>
          <span style={{ flexBasis: '100%', fontSize: 12, lineHeight: '17px', color: 'var(--em-ink)', opacity: 0.72 }} data-testid="emenu-preview-hint">
            {hint}
          </span>
        </Row>
        <Row label={t.display}>
          <Chip on={view.lang !== 'en'} onClick={() => set({ lang: null })} testId="emenu-preview-lang-zh">
            中
          </Chip>
          <Chip on={view.lang === 'en'} onClick={() => set({ lang: 'en' })} testId="emenu-preview-lang-en">
            EN
          </Chip>
          <span style={{ width: 10 }} />
          <Chip on={!big} onClick={() => set({ size: 'design' })} testId="emenu-preview-size-design">
            {t.design}
          </Chip>
          <Chip on={big} onClick={() => set({ size: 'big' })} testId="emenu-preview-size-big">
            {t.big}
          </Chip>
        </Row>
        <p style={{ margin: 0, fontSize: 12, lineHeight: '17px', color: 'var(--em-ink)', opacity: 0.72 }}>
          {en
            ? 'Switching to another menu goes back to the welcome page and clears the unsent dishes; other changes refresh in place. The settings are kept in the address, so a refresh keeps them.'
            : '换了一份菜单会回到欢迎页、清空没下单的菜；别的原地刷新。条件写在地址上，刷新不丢。'}
        </p>
      </div>
    </>
  );
}
