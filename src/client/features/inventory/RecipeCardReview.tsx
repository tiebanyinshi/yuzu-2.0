import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { COST_BOARD_LABELS, type CostCard, type CostCardDay } from '@shared/cost-cards';
import { formatQty } from '@shared/quantity';
import { formatYuan } from '@shared/money';
import { recipeRelation } from '@shared/recipe-review';
import { usageMilli, type ItemRecipe } from '@shared/stock-usage';
import { Dialog } from '../../components/Overlay';
import { Badge, Field, Notice, Select, Skeleton } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';

function CardDetail({ recipe, card }: { recipe: ItemRecipe; card: CostCard }) {
  const byId = new Map(recipe.lines.map((l) => [l.materialId, l]));
  return (
    <section className="space-y-2 rounded-lg border border-line p-3" data-testid="recipe-cost-detail">
      <div className="flex flex-wrap items-center gap-2">
        <b>
          {card.cardNo} · {card.name}
        </b>
        <Badge>{recipeRelation(recipe, card)}</Badge>
      </div>
      <div>
        {card.legacy ? '建卡快照' : '原料现价合计'} {formatYuan(card.totalCents)}
        {card.source?.incomplete && ' · 建卡时成本不全'}
      </div>
      <ul className="divide-y divide-line">
        {card.lines.map((line, i) => {
          const material = card.legacy && line.materialId !== undefined ? byId.get(line.materialId) : undefined;
          return (
            <li key={i} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
              <span>
                {line.name} · {formatQty(line.qtyMilli)}
                {line.qtyUnit}
              </span>
              <span className="num">{formatYuan(line.subCents)}</span>
              {line.deleted && <Badge tone="ember">原料已删除</Badge>}
              {material ? (
                <span>
                  {material.materialCode} · {material.inventoryUnit !== line.qtyUnit ? '单位不同' : material.qtyMilli !== line.qtyMilli ? '基础用量不同' : '基础用量相同'}
                </span>
              ) : (
                card.legacy && <span>本版配方未对应</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 只在主动核对时，按选中的营业日走成本卡原有的部门、板块权限。切日不沿用上一张卡。 */
export function RecipeCardReview({ recipe, onClose }: { recipe: ItemRecipe; onClose: () => void }) {
  const [chosen, setChosen] = useState('');
  const [cardId, setCardId] = useState('');
  const days = useQuery({ queryKey: ['inv', 'recipe-cards', 'days'], queryFn: () => api.get<CostCardDay[]>('/api/erp/cost-cards/days'), gcTime: 0 });
  const date = chosen || days.data?.[0]?.date || '';
  const cards = useQuery({ queryKey: ['inv', 'recipe-cards', date], queryFn: () => api.get<CostCard[]>(`/api/erp/cost-cards/cards?date=${date}`), enabled: !!date, gcTime: 0 });
  const selected = cards.data?.find((c) => String(c.id) === cardId);
  return (
    <Dialog open onClose={onClose} title={`${recipe.itemName} · 核对成本卡`} description="配方按一份计算，成本卡按整张记录。对照不会修改用料、价格或库存。" width="max-w-2xl">
      <div className="space-y-3 text-[13px]" data-testid="recipe-review">
        <section className="space-y-1 rounded-lg border border-line p-3">
          <b>
            {recipe.skuCode ?? '未发销售码'} · 第 {recipe.version} 版配方 · {recipe.unitCostCents === null ? '成本不全' : `每份 ${formatYuan(recipe.unitCostCents)}`}
          </b>
          <ul>
            {recipe.lines.map((l) => (
              <li key={l.materialId} className="flex flex-wrap gap-x-2 py-1">
                <span>
                  {l.materialCode} · {l.materialName}
                </span>
                <span>
                  基础 {formatQty(l.qtyMilli)}
                  {l.inventoryUnit} · 含损耗 {formatQty(usageMilli(l.qtyMilli, 1, l.lossBp, l.decimals))}
                  {l.inventoryUnit}
                </span>
                {!l.available && <Badge tone="ember">物料不可用</Badge>}
                {l.avgCostE4 === null ? <Badge tone="ember">缺成本</Badge> : l.estimated && <Badge>估算</Badge>}
              </li>
            ))}
          </ul>
        </section>
        {days.error ? (
          <Notice tone="error" title={errorMessage(days.error)} />
        ) : days.isPending ? (
          <Skeleton className="h-12" />
        ) : !date ? (
          <p>当前没有可查看的成本卡</p>
        ) : (
          <>
            <Field label="营业日" htmlFor="recipe-card-day">
              <Select
                id="recipe-card-day"
                value={date}
                onChange={(e) => {
                  setChosen(e.target.value);
                  setCardId('');
                }}
              >
                {days.data.map((d) => (
                  <option key={d.date} value={d.date}>
                    {d.date}
                  </option>
                ))}
              </Select>
            </Field>
            {cards.error ? (
              <Notice tone="error" title={errorMessage(cards.error)} />
            ) : cards.isPending ? (
              <Skeleton className="h-12" />
            ) : !cards.data.length ? (
              <p>这天没有可查看的成本卡</p>
            ) : (
              <>
                <Field label="选择一张卡核对" htmlFor="recipe-card-no">
                  <Select id="recipe-card-no" value={cardId} onChange={(e) => setCardId(e.target.value)}>
                    <option value="">按单号和板块选择</option>
                    {cards.data.map((c) => (
                      <option key={c.id} value={c.id}>
                        {COST_BOARD_LABELS[c.board]} · {c.cardNo} · {c.name} · {recipeRelation(recipe, c)}
                      </option>
                    ))}
                  </Select>
                </Field>
                {selected && <CardDetail recipe={recipe} card={selected} />}
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
