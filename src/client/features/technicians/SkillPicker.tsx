// 编辑技师「能做的项目」（1206-04，店主 2026-12-06）：只列要技师的项目（按摩及助浴板块），按分类分组；
// 一类可以整类勾，也可以只勾里面的几个项目。等级做不了的项目（只有专业 / 优选价、他是标准技师……）灰掉并写明原因。
// 勾选的状态是一组项目编号；保存时一类全勾的记整类、其余逐个记（@shared/technicians 的 skillsFromPicked）。

import { Check } from 'lucide-react';
import { PRICE_TIER_LABELS, type PriceTier } from '@shared/catalog';
import { gradeCantDo, type TechSkillGroup } from '@shared/technicians';
import { cn } from '../../lib/utils';

export function SkillPicker({
  groups,
  picked,
  onChange,
  grade,
  tierByGrade,
}: {
  groups: readonly TechSkillGroup[];
  picked: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
  grade: PriceTier;
  /** 价格跟技师等级：开着时，等级对不上档位的项目派不到 */
  tierByGrade: boolean;
}) {
  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onChange(next);
  };
  if (groups.length === 0) {
    return (
      <p className="rounded-lg border border-line-strong px-3 py-3 text-[12.5px] text-ink-3" data-testid="technician-skills">
        价目表里还没有需要技师的项目：先在「价目与套餐」里把按摩及助浴的项目设成需要技师
      </p>
    );
  }
  return (
    <div className="max-h-[340px] divide-y divide-line overflow-y-auto overscroll-contain rounded-lg border border-line-strong" data-testid="technician-skills">
      {groups.map((g) => {
        const ids = g.items.map((i) => i.id);
        const on = ids.filter((id) => picked.has(id)).length;
        const whole = on === ids.length;
        return (
          <section key={g.category} className="px-3 py-2" data-testid={`skill-group-${g.category}`}>
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-ink">{g.category}</span>
              <span className={cn('num text-[12px]', on ? 'font-semibold text-pine' : 'text-ink-3')}>{whole ? '整类都做' : on ? `勾了 ${on} / ${ids.length}` : `${ids.length} 项`}</span>
              <button
                type="button"
                className="tap relative ml-auto rounded px-1 text-[12.5px] font-semibold text-pine hover:underline"
                onClick={() => toggle(ids, !whole)}
                data-testid={`skill-whole-${g.category}`}
              >
                {whole ? '取消整类' : '整类都做'}
              </button>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {g.items.map((i) => {
                const checked = picked.has(i.id);
                const cant = gradeCantDo(grade, i.tiers, tierByGrade);
                return (
                  <button
                    key={i.id}
                    type="button"
                    aria-pressed={checked}
                    disabled={cant}
                    title={cant ? `没有${PRICE_TIER_LABELS[grade]}档价格，${PRICE_TIER_LABELS[grade]}技师派不到` : undefined}
                    onClick={() => toggle([i.id], !checked)}
                    data-testid={`skill-item-${i.id}`}
                    className={cn(
                      'flex min-h-11 items-center gap-1 rounded-lg border px-2.5 text-left text-[12.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                      checked ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong text-ink-2 hover:border-ink-4 disabled:hover:border-line-strong',
                    )}
                  >
                    {checked && <Check className="size-3.5 shrink-0" aria-hidden />}
                    <span>{i.name}</span>
                    {cant && <span className="font-normal text-ink-3">（{i.tiers.map((t) => PRICE_TIER_LABELS[t]).join(' / ')}档）</span>}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
