// 选物料、选供应商的主体（店主 2026-12-27「支持分大小类去选中或手动输入搜索」「可按大类到小类一级一级选，不用全部分类都显示」）：
// 一次只出一级——先是大类，点进去只有这个大类的小类，再点才是名单；上面一行写着现在在哪，点它退回去。
// 不想一级一级点的直接搜：编码、名称、规格、条形码、旧编码、拼音首字母，搜到的直接列出来。
// 大类小类由 lib/pickGroups 统一取，各处的名单只要给编号与名称。装在弹窗里的按钮见 ItemPicker。
// 物料有几千种：一次只画一百样，往下看再加。

import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronRight, Search } from 'lucide-react';
import type { PickGroup } from '@shared/pick-groups';
import { useImeSearch } from '../lib/imeSearch';
import { composing } from '../lib/keymap';
import { exactPick, pickMajors, pickNote, pickSections, toPickList, usePickGroups, type PickableItem, type PickAt, type PickKind } from '../lib/pickGroups';
import { cn } from '../lib/utils';
import { Button, Input } from './ui';

const PAGE = 100;
const WORDS = {
  materials: { what: '物料', unit: '样', hint: '搜编码、名称、规格、条形码（拼音首字母也行）' },
  suppliers: { what: '供应商', unit: '家', hint: '搜名称、编码、供货品类（拼音首字母也行）' },
} as const;

const majorName = (g: { major: string }) => g.major || '未分类';
const minorName = (minor: string) => minor || '没分小类';

/** 走到哪一级：at 是选了的大类（和小类）；list 是名单已经出来了（选到小类，或者要看整个大类） */
interface Spot {
  at: PickAt;
  list: boolean;
}
const ROOT: Spot = { at: null, list: false };

export interface ItemBrowserProps<T extends PickableItem> {
  kind: PickKind;
  /** undefined = 名单还没取到 */
  items: readonly T[] | undefined;
  /** 现在选的是哪一样 */
  value?: number | null;
  onPick: (item: T) => void;
  /** 打开时直接停在哪一个小类；那一类在名单里没有就从大类选起 */
  start?: PickGroup | null;
  /** 名单的编号不是物料、供应商档案的编号（业财的集团物料）：照名单自己带的分类 */
  own?: boolean;
  /** 看得到、不能选的写原因（「已在单据中」）；能选的给空 */
  reasonOf?: (item: T) => string | null | undefined;
  /** 靠右的一小段（现有多少） */
  extraOf?: (item: T) => ReactNode;
  testId?: string;
}

export function ItemBrowser<T extends PickableItem>({ kind, items, value, onPick, start: wanted, own, reasonOf, extraOf, testId }: ItemBrowserProps<T>) {
  const words = WORDS[kind];
  const brief = usePickGroups(kind, !own);
  const list = useMemo(() => toPickList(items ?? [], own ? undefined : brief.data), [items, brief.data, own]);
  const majors = useMemo(() => pickMajors(list), [list]);
  const search = useImeSearch();
  const q = search.query;
  const [limit, setLimit] = useState(PAGE);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // 没动过的停在 wanted，或者现在选着的那一样所在的小类（分类晚一点取到也照样停过去）
  const [moved, setMoved] = useState<Spot | null>(null);
  const start = useMemo<Spot>(() => {
    const mine = value ? list.rows.find((r) => r.item.id === value) : undefined;
    const g = wanted ?? (mine && list.groups[mine.at[0]!]);
    const at = g && list.groups.find((x) => x.major === g.major && x.minor === g.minor);
    return at ? { at, list: true } : ROOT;
  }, [list, value, wanted]);
  // 停着的那个大类在名单里没有了（名单重取过）就退回大类；只有一个大类的不用先点它，直接出小类
  const last = moved ?? start;
  const spot = last.at && !majors.some((m) => m.major === last.at!.major) ? ROOT : last;
  const { at, list: listed } = !spot.at && !q && majors.length === 1 ? { at: { major: majors[0]!.major }, list: false } : spot;
  const go = (next: Spot) => {
    setMoved(next);
    setLimit(PAGE);
    // 点过的那个按钮换掉了：光标留在这一块里（不进搜索框，免得手机、平板每点一级都弹键盘）
    panel.current?.focus({ preventScroll: true });
    if (panel.current) panel.current.scrollTop = 0;
  };
  const enterMajor = (m: (typeof majors)[number]) => go({ at: { major: m.major }, list: m.minors.length < 2 });

  const major = at ? majors.find((m) => m.major === at.major) : undefined;
  const leveled = majors.length > 1 || (majors[0]?.minors.length ?? 0) > 1;
  /** 现在这一块里出什么：大类、小类，还是名单（搜着的时候总是名单） */
  const level = q || !leveled || listed ? 'items' : at ? 'minor' : 'major';
  const loading = !items || (!own && brief.isPending && !q);
  const sections = useMemo(() => (level === 'items' ? pickSections(list, q, at) : []), [level, list, q, at]);
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  const elsewhere = useMemo(() => (q && at ? pickSections(list, q, null).reduce((n, s) => n + s.items.length, 0) - total : 0), [list, q, at, total]);
  const tid = (suffix: string) => (testId ? `${testId}-${suffix}` : undefined);

  const enter = () => {
    const only = exactPick(list, q) ?? (total === 1 ? sections[0]!.items[0] : undefined);
    if (only && !reasonOf?.(only)) onPick(only);
  };
  /** 光标不在搜索框里就敲字、扫码的：挪进去接着打 */
  const typed = (e: KeyboardEvent) => {
    if (e.target !== input.current && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) input.current?.focus();
  };

  const tile = (key: string, text: string, count: number, onClick: () => void, id: string, look?: string) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      className={cn('flex min-h-12 min-w-0 items-center gap-2 rounded-md border border-line bg-card px-3 py-2 text-left hover:border-ink-4 hover:bg-paper-2', look)}
      data-testid={tid(id)}
    >
      <span className="min-w-0 flex-1 text-[14px] font-semibold [overflow-wrap:anywhere] text-ink">{text}</span>
      <span className="num shrink-0 text-[12px] text-ink-3">{count}</span>
      <ChevronRight className="size-4 shrink-0 text-ink-4 max-sm:hidden" aria-hidden />
    </button>
  );
  const crumb = (text: string, to: Spot | null, id?: string) =>
    to ? (
      <button type="button" onClick={() => go(to)} className="tap relative h-8 shrink-0 rounded-md px-2 font-semibold text-pine hover:bg-paper-2" data-testid={id && tid(id)}>
        {text}
      </button>
    ) : (
      <span className="min-w-0 truncate px-2 font-semibold text-ink" aria-current="true">
        {text}
      </span>
    );

  const row = (i: T) => {
    const on = i.id === value;
    const reason = reasonOf?.(i);
    const note = pickNote(i);
    const extra = reason || extraOf?.(i);
    return (
      <button
        type="button"
        disabled={!!reason}
        onClick={() => onPick(i)}
        aria-current={on ? 'true' : undefined}
        // 一行自己就够 44 高，不用 .tap 往外扩：上下挨着的行外扩会盖住隔壁那行
        className={cn('flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left', reason ? 'cursor-not-allowed opacity-55' : 'hover:bg-paper-2', on && 'bg-yuzu/15')}
        data-testid={tid(`opt-${i.id}`)}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold [overflow-wrap:anywhere] text-ink">{i.name}</span>
          {(i.code || note) && (
            <span className="block text-[12px] [overflow-wrap:anywhere] text-ink-3">
              {i.code && <span className="num">{i.code}</span>}
              {i.code && note && ' · '}
              {note}
            </span>
          )}
        </span>
        {extra && <span className="num shrink-0 text-[12.5px] text-ink-3">{extra}</span>}
        {on && <Check className="size-4 shrink-0 text-pine" aria-label="已选" />}
      </button>
    );
  };

  let left = limit;
  return (
    // data-scan-search：焦点在这一块里时扫码由这里接，后面的单子不抢（inventory/InboundPicker 的 useScanCapture）
    <div className="space-y-3" onKeyDown={typed} data-scan-search>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
        <Input
          ref={input}
          {...search.bind}
          onChange={(e) => {
            // 停在某一类是替人先选的：一开始搜就在全部里找，免得搜别的类搜不到
            if (e.target.value.trim() && !search.bind.value.trim() && !moved) setMoved(ROOT);
            search.bind.onChange(e);
            setLimit(PAGE);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || composing(e)) return;
            e.preventDefault();
            enter();
          }}
          maxLength={60}
          placeholder={words.hint}
          aria-label={`搜${words.what}`}
          enterKeyHint="search"
          autoComplete="off"
          className="pl-9"
          data-autofocus
          data-testid={tid('search')}
        />
      </div>
      {leveled && (
        <nav className="flex h-8 min-w-0 items-center text-[13px]" aria-label="现在在哪一类">
          {at ? (
            <>
              {majors.length > 1 && (
                <>
                  {crumb('全部大类', ROOT, 'root')}
                  <ChevronRight className="size-3.5 shrink-0 text-ink-4" aria-hidden />
                </>
              )}
              {crumb(majorName(at), listed && (major?.minors.length ?? 0) > 1 ? { at: { major: at.major }, list: false } : null, 'back')}
              {at.minor !== undefined && (at.minor || (major?.minors.length ?? 0) > 1) && (
                <>
                  <ChevronRight className="size-3.5 shrink-0 text-ink-4" aria-hidden />
                  {crumb(minorName(at.minor), null)}
                </>
              )}
            </>
          ) : (
            <span className="px-2 text-ink-3">{q ? `在全部${words.what}里找` : '先点大类，再点小类'}</span>
          )}
        </nav>
      )}
      <div ref={panel} tabIndex={-1} className={cn('overflow-y-auto overscroll-contain rounded-lg border border-line', leveled || loading ? 'h-[50dvh]' : 'max-h-[50dvh]')} data-testid={tid('list')}>
        {loading ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-3">{items ? '正在取分类…' : `${words.what}名单还没取到`}</p>
        ) : level === 'major' ? (
          <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3" role="group" aria-label="大类">
            {majors.map((m) => tile(m.major, majorName(m), m.count, () => enterMajor(m), `cat-${majorName(m)}`))}
          </div>
        ) : level === 'minor' && major ? (
          <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3" role="group" aria-label={`${majorName(major)}的小类`}>
            {major.minors.map((m) => tile(m.minor, minorName(m.minor), m.count, () => go({ at: { major: major.major, minor: m.minor }, list: true }), `cat-${majorName(major)}/${minorName(m.minor)}`))}
            {tile('*', '不分小类，全部列出来', major.count, () => go({ at: { major: major.major }, list: true }), 'whole', 'border-dashed')}
          </div>
        ) : (
          <>
            {sections.map((s) => {
              const shown = s.items.slice(0, Math.max(0, left));
              left -= s.items.length;
              if (shown.length === 0) return null;
              return (
                <section key={`${s.group.major}/${s.group.minor}`} className="border-b border-line last:border-b-0">
                  {leveled && at?.minor === undefined && (
                    <div className="sticky top-0 z-[1] flex items-center gap-3 bg-paper-2 px-4 py-1.5 text-[12.5px]">
                      <span className="min-w-0 truncate font-bold text-ink-2">{s.group.minor ? `${majorName(s.group)} / ${s.group.minor}` : majorName(s.group)}</span>
                      <span className="num shrink-0 text-ink-3">{s.items.length}</span>
                    </div>
                  )}
                  <ul>
                    {shown.map((i) => (
                      <li key={i.id}>{row(i)}</li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {total > limit && (
              <div className="flex flex-wrap items-center justify-center gap-2 px-4 py-3 text-[12.5px] text-ink-3">
                还有 {total - limit} {words.unit}，多打几个字更快
                <Button size="sm" variant="secondary" onClick={() => setLimit(limit + PAGE)} data-testid={tid('more')}>
                  再列 {Math.min(PAGE, total - limit)} {words.unit}
                </Button>
              </div>
            )}
            {total === 0 && <p className="px-4 pt-6 pb-3 text-center text-[13px] text-ink-3">{!items?.length ? `这里还没有能选的${words.what}` : `没有找到${q ? `「${q}」` : words.what}`}</p>}
            {elsewhere > 0 && (
              <div className="px-4 py-3 text-center">
                <Button size="sm" variant="secondary" onClick={() => go(ROOT)} data-testid={tid('elsewhere')}>
                  别的分类里还有 {elsewhere} {words.unit}，一起看
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
