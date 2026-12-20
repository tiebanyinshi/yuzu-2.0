// 菜单：一周一张表，管菜单的同事在员工小程序「柚子饭堂 → 厨房」里编辑、发布；这里看得到草稿、发布状态和赞数，
// 也能导入厨房发的一周菜单表（店主 2026-12-12，MenuImportDialog，docs/CANTEEN.md 第 7.1 节）。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, FileUp } from 'lucide-react';
import { DISH_TAG_EMOJI, DISH_TAG_LABELS, MEAL_EMOJI, MEAL_LABELS, type CanteenMenu, type MealWindow, type MenuImportResult } from '@shared/canteen';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { useToast } from '../../components/Toast';
import { Badge, Button } from '../../components/ui';
import { MenuImportDialog } from './MenuImportDialog';

const add = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

export function MenusTab() {
  const session = useSession();
  // 从昨天起看一周：过了零点还在开的那一餐记在前一天，昨天的菜收到几个赞也看得到
  const start = add(session.calendarToday, -1);
  const [from, setFrom] = useState(start);
  const [importing, setImporting] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const to = add(from, 6);
  const imported = (r: MenuImportResult) => {
    setImporting(false);
    // 翻到导入的那一周，菜单重新取
    setFrom(r.firstDate);
    void qc.invalidateQueries({ queryKey: ['canteen', 'menus'] });
    void qc.invalidateQueries({ queryKey: ['canteen', 'overview'] });
    toast(
      r.nothingToDo
        ? { tone: 'success', title: '菜单已经是表里的样子', body: '之前那一次已经导进去了，这次没有要改的' }
        : { tone: 'success', title: `导入好了：新建 ${r.counts.create} 份、换成表里的 ${r.counts.update} 份`, body: r.counts.skip ? `${r.counts.skip} 份超出能改的日子，没有导入` : undefined },
    );
  };
  const mealsQuery = useQuery({ queryKey: ['canteen', 'meals'], queryFn: () => api.get<MealWindow[]>('/api/erp/canteen/meals') });
  const q = useQuery({ queryKey: ['canteen', 'menus', from], queryFn: () => api.get<CanteenMenu[]>(`/api/erp/canteen/menus?from=${from}&to=${to}`) });
  const meals = (mealsQuery.data ?? []).filter((m) => m.enabled).map((m) => m.meal);
  const days = Array.from({ length: 7 }, (_, i) => add(from, i));
  return (
    <div className="space-y-4" data-testid="canteen-menus">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" icon={<ChevronLeft className="size-4" />} onClick={() => setFrom(add(from, -7))}>
          上一周
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setFrom(start)}>
          这一周
        </Button>
        <Button variant="secondary" size="sm" icon={<ChevronRight className="size-4" />} onClick={() => setFrom(add(from, 7))}>
          下一周
        </Button>
        <p className="ml-auto text-[12.5px] text-ink-3">
          菜单由管菜单的同事（岗位有「柚子饭堂：改菜单、导入一周菜单与调整开饭时间」，默认出品部负责人）在员工小程序里编辑和发布，也可在这里导入一周菜单表。
        </p>
        <Button variant="primary" size="sm" icon={<FileUp className="size-4" />} onClick={() => setImporting(true)} data-testid="canteen-menu-import">
          导入一周菜单
        </Button>
      </div>
      <MenuImportDialog open={importing} onClose={() => setImporting(false)} onDone={imported} />
      <DataTable
        onPage
        tableClassName="min-w-[720px]"
        rows={q.isLoading ? undefined : days}
        rowKey={(d) => d}
        rowClassName={(d) => cn('align-top', d === session.calendarToday && 'bg-yuzu-tint/50')}
        columns={[
          {
            key: 'day',
            header: '日子',
            headerClassName: 'w-24',
            cell: (d) => (
              <>
                <p className="font-semibold">{d.slice(5)}</p>
                <p className="text-[12px] text-ink-3">周{WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()]}</p>
              </>
            ),
          },
          ...meals.map(
            (m): DataColumn<string> => ({
              key: m,
              header: (
                <>
                  {MEAL_EMOJI[m]} {MEAL_LABELS[m]}
                </>
              ),
              cellTestId: (d) => `canteen-menu-${d}-${m}`,
              cell: (d) => {
                const menu = q.data?.find((x) => x.date === d && x.meal === m);
                return !menu ? (
                  <span className="text-ink-4">还没写</span>
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      {menu.published ? <Badge tone="pine">已发布</Badge> : <Badge tone="neutral">草稿</Badge>}
                      <span className="truncate text-[12px] text-ink-3" title={formatDateTime(menu.updatedAt)}>
                        {menu.updatedByName}
                      </span>
                    </div>
                    <ul className="space-y-0.5">
                      {menu.dishes.map((dish) => (
                        <li key={dish.id} className="flex items-center gap-1">
                          <span>{dish.emoji}</span>
                          <span className="truncate">{dish.name}</span>
                          {dish.tags.map((t) => (
                            <span key={t} className="shrink-0 text-[12px]" title={DISH_TAG_LABELS[t]} aria-label={DISH_TAG_LABELS[t]}>
                              {DISH_TAG_EMOJI[t]}
                            </span>
                          ))}
                          {(menu.likes[dish.id] ?? 0) > 0 && <span className="ml-auto shrink-0 text-[12px] text-clay">❤️{menu.likes[dish.id]}</span>}
                        </li>
                      ))}
                    </ul>
                    {menu.note && <p className="text-[12px] text-ink-3">📝 {menu.note}</p>}
                  </div>
                );
              },
            }),
          ),
        ]}
      />
    </div>
  );
}
