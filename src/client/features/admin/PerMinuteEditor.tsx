// 技师提成「按分钟」（技师项目与提成 12.08，MC3 按唯一项目分类 ID 关联，改名不断链）：
// 几个板块（专业 / 资深每分钟单价），项目按唯一项目分类整类归板块、个别项目单独归；
// 「按正式表填好」一键带出三个板块与归法，店里核对后保存。

import { Trash2 } from 'lucide-react';
import { tangqiMinutePreset, unboardedItems, type PerMinuteRules } from '@shared/clockroom';
import type { ItemRoomGroupOption } from '@shared/item-room-groups';
import { parseYuan } from '@shared/money';
import type { ServiceItem } from '@shared/types';
import { Button, Field, Input, Notice } from '../../components/ui';
import { AddButton, optionList } from './formParts';

export interface PerMinuteDraft {
  boards: { key: string; name: string; professional: string; premium: string }[];
  /** MC3：唯一项目分类 ID（String(id)）→ 板块 key（优先） */
  categoryIds: Record<string, string>;
  /** 分类名称 → 板块 key（兼容历史规则与未归类项目） */
  categories: Record<string, string>;
  items: { itemId: number; board: string }[];
}

const yuanText = (cents: number) => (cents / 100).toFixed(2);

export const toMinuteDraft = (r: PerMinuteRules): PerMinuteDraft => ({
  boards: r.boards.map((b) => ({ key: b.key, name: b.name, professional: yuanText(b.professional), premium: yuanText(b.premium) })),
  categoryIds: { ...r.categoryIds },
  categories: { ...r.categories },
  items: Object.entries(r.items).map(([id, board]) => ({ itemId: Number(id), board })),
});

/** 草稿 → 规则；写错的返回原因 */
export function fromMinuteDraft(d: PerMinuteDraft): PerMinuteRules | string {
  if (d.boards.length === 0) return '按分钟至少要一个板块';
  const boards: PerMinuteRules['boards'] = [];
  for (const b of d.boards) {
    if (!b.name.trim()) return '板块请写名称';
    const pro = parseYuan(b.professional);
    const pre = parseYuan(b.premium);
    if (pro === null) return `${b.name}：专业每分钟金额不正确`;
    if (pre === null) return `${b.name}：资深每分钟金额不正确`;
    boards.push({ key: b.key, name: b.name.trim(), professional: pro, premium: pre });
  }
  if (new Set(boards.map((b) => b.name)).size !== boards.length) return '板块名称重复';
  const keys = new Set(boards.map((b) => b.key));
  const categoryIds = Object.fromEntries(Object.entries(d.categoryIds).filter(([, k]) => keys.has(k)));
  const categories = Object.fromEntries(Object.entries(d.categories).filter(([, k]) => keys.has(k)));
  const items = Object.fromEntries(d.items.filter((x) => keys.has(x.board)).map((x) => [String(x.itemId), x.board]));
  return { boards, categoryIds, categories, items };
}

const nextKey = (boards: PerMinuteDraft['boards']) => {
  for (let i = 1; ; i += 1) if (!boards.some((b) => b.key === `b${i}`)) return `b${i}`;
};

const selectClass = 'h-9 rounded-md border border-line-strong bg-card px-2 text-[13px]';

export function PerMinuteEditor({
  value,
  onChange,
  techItems,
  itemRoomGroups = [],
  disabled,
}: {
  value: PerMinuteDraft;
  onChange: (v: PerMinuteDraft) => void;
  techItems: ServiceItem[];
  itemRoomGroups?: readonly ItemRoomGroupOption[];
  disabled: boolean;
}) {
  const groupNames = new Set(itemRoomGroups.map((g) => g.name));
  const extraCategories = [...new Set(techItems.filter((i) => !i.roomGroupId && !groupNames.has(i.category)).map((i) => i.category))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const legacyCategories = itemRoomGroups.length === 0 ? [...new Set(techItems.map((i) => i.category))].sort((a, b) => a.localeCompare(b, 'zh-CN')) : extraCategories;
  const parsed = fromMinuteDraft(value);
  const missing = typeof parsed === 'string' ? [] : unboardedItems(parsed, techItems);
  const boardOptions = optionList(value.boards, (b) => [b.key, b.name || '（未命名）']);
  const setBoard = (i: number, patch: Partial<PerMinuteDraft['boards'][number]>) => onChange({ ...value, boards: value.boards.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  const removeBoard = (i: number) => {
    const key = value.boards[i]!.key;
    onChange({
      boards: value.boards.filter((_, j) => j !== i),
      categoryIds: Object.fromEntries(Object.entries(value.categoryIds).filter(([, k]) => k !== key)),
      categories: Object.fromEntries(Object.entries(value.categories).filter(([, k]) => k !== key)),
      items: value.items.filter((x) => x.board !== key),
    });
  };
  const preset = () => onChange(toMinuteDraft(tangqiMinutePreset(techItems, itemRoomGroups)));

  return (
    <div className="space-y-4" data-testid="per-minute-editor">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[12.5px] text-ink-3">
          提成 = 实际分钟 × 板块单价（资深档用资深价，专业档与单价项目用专业价）；点钟不另加钱，如有扩钟再额外加上下方「扩钟提成」并到「扩钟提成」页签确认金额。
        </p>
        {!disabled && (
          <Button size="sm" variant="secondary" onClick={preset} data-testid="per-minute-preset">
            按正式表填好
          </Button>
        )}
      </div>
      <Field label="板块与每分钟单价（元）">
        <div className="space-y-2">
          {value.boards.map((b, i) => (
            <div key={b.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2" data-testid={`minute-board-${b.key}`}>
              <Input value={b.name} disabled={disabled} maxLength={20} onChange={(e) => setBoard(i, { name: e.target.value })} fullWidth={false} className="h-9 w-40" aria-label="板块名称" />
              <span className="flex items-center gap-1 text-[13px] text-ink-3">
                专业 ¥
                <Input
                  value={b.professional}
                  inputMode="decimal"
                  disabled={disabled}
                  onChange={(e) => setBoard(i, { professional: e.target.value })}
                  fullWidth={false}
                  className="num h-9 w-20"
                  aria-label={`${b.name}专业每分钟`}
                />
                /分钟
              </span>
              <span className="flex items-center gap-1 text-[13px] text-ink-3">
                资深 ¥
                <Input
                  value={b.premium}
                  inputMode="decimal"
                  disabled={disabled}
                  onChange={(e) => setBoard(i, { premium: e.target.value })}
                  fullWidth={false}
                  className="num h-9 w-20"
                  aria-label={`${b.name}资深每分钟`}
                />
                /分钟
              </span>
              {!disabled && (
                <button
                  type="button"
                  aria-label={`移除板块${b.name}`}
                  className="ml-auto flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-clay-soft hover:text-clay"
                  onClick={() => removeBoard(i)}
                >
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
          ))}
          {!disabled && <AddButton label="加一个板块" onClick={() => onChange({ ...value, boards: [...value.boards, { key: nextKey(value.boards), name: '', professional: '', premium: '' }] })} />}
        </div>
      </Field>
      <Field label="项目分类归哪个板块" hint="按唯一项目分类编号整类归板块（改分类名不失效）；下面可以给个别项目单独归">
        <div className="grid gap-2 sm:grid-cols-2">
          {itemRoomGroups.map((g) => {
            const cur = value.categoryIds[String(g.id)] ?? value.categories[g.name] ?? '';
            return (
              <label key={g.id} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-1.5 text-[13px]">
                <span className="font-semibold">{g.name}</span>
                <select
                  className={selectClass}
                  value={cur}
                  disabled={disabled}
                  aria-label={`${g.name}归哪个板块`}
                  data-testid={`minute-group-${g.id}`}
                  onChange={(e) => {
                    const nextIds = { ...value.categoryIds };
                    const nextNames = { ...value.categories };
                    if (e.target.value) {
                      nextIds[String(g.id)] = e.target.value;
                      nextNames[g.name] = e.target.value;
                    } else {
                      delete nextIds[String(g.id)];
                      delete nextNames[g.name];
                    }
                    onChange({ ...value, categoryIds: nextIds, categories: nextNames });
                  }}
                >
                  <option value="">不归板块</option>
                  {boardOptions}
                </select>
              </label>
            );
          })}
          {legacyCategories.map((c) => (
            <label key={c} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-1.5 text-[13px]">
              <span className="font-semibold">{c}</span>
              <select
                className={selectClass}
                value={value.categories[c] ?? ''}
                disabled={disabled}
                aria-label={`${c}归哪个板块`}
                onChange={(e) => {
                  const next = { ...value.categories };
                  if (e.target.value) next[c] = e.target.value;
                  else delete next[c];
                  onChange({ ...value, categories: next });
                }}
              >
                <option value="">不归板块</option>
                {boardOptions}
              </select>
            </label>
          ))}
        </div>
      </Field>
      <Field label="单独归的项目">
        <div className="space-y-2">
          {value.items.length === 0 && <p className="text-[12.5px] text-ink-3">都按分类</p>}
          {value.items.map((it, i) => {
            const item = techItems.find((x) => x.id === it.itemId);
            return (
              <div key={it.itemId} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[13px]">
                <span className="min-w-[140px] font-semibold">{item ? `${item.name}（${item.category}）` : `项目 ${it.itemId}`}</span>
                <select
                  className={selectClass}
                  value={it.board}
                  disabled={disabled}
                  aria-label={`${item?.name ?? ''}归哪个板块`}
                  onChange={(e) => onChange({ ...value, items: value.items.map((x, j) => (j === i ? { ...x, board: e.target.value } : x)) })}
                >
                  {boardOptions}
                </select>
                {!disabled && (
                  <button
                    type="button"
                    aria-label="移除"
                    className="ml-auto flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-clay-soft hover:text-clay"
                    onClick={() => onChange({ ...value, items: value.items.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="size-4" />
                  </button>
                )}
              </div>
            );
          })}
          {!disabled && value.boards.length > 0 && (
            <select
              className={selectClass}
              value=""
              aria-label="单独归一个项目"
              onChange={(e) => {
                const id = Number(e.target.value);
                if (id) onChange({ ...value, items: [...value.items, { itemId: id, board: value.boards[0]!.key }] });
              }}
            >
              <option value="">选一个项目单独归…</option>
              {optionList(
                techItems.filter((i) => !value.items.some((x) => x.itemId === i.id)),
                (i) => [i.id, `${i.name}（${i.category}）`],
              )}
            </select>
          )}
        </div>
      </Field>
      {missing.length > 0 && (
        <Notice tone="warning" title={`${missing.length} 个需要技师的项目没归板块`} data-testid="per-minute-missing">
          这些项目照上面「默认 / 单独设置」的原规则算，不加点钟奖励：{missing.map((i) => i.name).join('、')}
        </Notice>
      )}
    </div>
  );
}
