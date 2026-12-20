// 设置：开饭时间（不能重叠）、员工入口地址（8.2.47 起只用来印巡场场所的二维码）。

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MEAL_EMOJI, MEAL_LABELS, type CanteenSettings, type MealWindow } from '@shared/canteen';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, ConfirmCheck, Field, Input, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { useToast } from '../../components/Toast';

export function SettingsTab({ mealsOnly = false }: { mealsOnly?: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const overview = useQuery({
    queryKey: ['canteen', 'overview'],
    queryFn: () => api.get<{ settings: CanteenSettings }>('/api/erp/canteen/overview'),
    enabled: !mealsOnly,
  });
  const mealsQuery = useQuery({
    queryKey: ['canteen', 'meals'],
    queryFn: () => api.get<MealWindow[]>('/api/erp/canteen/meals'),
    enabled: mealsOnly,
  });
  const [form, setForm] = useState<CanteenSettings | null>(null);
  const [meals, setMeals] = useState<MealWindow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!mealsOnly && overview.data && !form) setForm(overview.data.settings);
  }, [mealsOnly, overview.data, form]);
  useEffect(() => {
    if (mealsOnly && mealsQuery.data && !meals) setMeals(mealsQuery.data);
  }, [mealsOnly, mealsQuery.data, meals]);

  if (mealsOnly) {
    if (!meals) return <Skeleton className="h-64" />;
    const setMeal = (meal: MealWindow['meal'], patch: Partial<MealWindow>) => setMeals(meals.map((m) => (m.meal === meal ? { ...m, ...patch } : m)));
    const saveMeals = async () => {
      setBusy(true);
      setError('');
      try {
        setMeals(await api.put<MealWindow[]>('/api/erp/canteen/meals', { meals }));
        void qc.invalidateQueries({ queryKey: ['canteen'] });
        toast({ tone: 'success', title: '开饭时间存好了' });
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className="max-w-2xl" data-testid="canteen-settings">
        <Card className="space-y-5 p-5">
          <div>
            <SectionTitle>开饭时间</SectionTitle>
            <p className="mt-1 text-[12.5px] text-ink-3">扫码核餐（员工小程序、门口终端）时按这个时间认是哪一顿；不在开饭时间扫码不记。结束时间早于开始表示到第二天（例如夜宵 22:00–01:00）。</p>
            <div className="mt-3 space-y-2.5">
              {meals.map((m) => (
                <div key={m.meal} className="flex flex-wrap items-center gap-3" data-testid={`canteen-meal-${m.meal}`}>
                  <div className="w-28">
                    <ConfirmCheck checked={m.enabled} onChange={(v) => setMeal(m.meal, { enabled: v })}>
                      {MEAL_EMOJI[m.meal]} {MEAL_LABELS[m.meal]}
                    </ConfirmCheck>
                  </div>
                  <Input
                    type="time"
                    className="w-32"
                    fullWidth={false}
                    value={m.start}
                    disabled={!m.enabled}
                    onChange={(e) => setMeal(m.meal, { start: e.target.value })}
                    aria-label={`${MEAL_LABELS[m.meal]}开始`}
                  />
                  <span className="text-ink-3">到</span>
                  <Input
                    type="time"
                    className="w-32"
                    fullWidth={false}
                    value={m.end}
                    disabled={!m.enabled}
                    onChange={(e) => setMeal(m.meal, { end: e.target.value })}
                    aria-label={`${MEAL_LABELS[m.meal]}结束`}
                  />
                </div>
              ))}
            </div>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
          <Button onClick={() => void saveMeals()} loading={busy} data-testid="canteen-save-settings">
            保存开饭时间
          </Button>
        </Card>
      </div>
    );
  }

  if (!form || !overview.data) return <Skeleton className="h-64" />;

  const setMeal = (meal: MealWindow['meal'], patch: Partial<MealWindow>) => setForm({ ...form, meals: form.meals.map((m) => (m.meal === meal ? { ...m, ...patch } : m)) });
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      setForm(await api.put<CanteenSettings>('/api/erp/canteen/settings', form));
      void qc.invalidateQueries({ queryKey: ['canteen'] });
      toast({ tone: 'success', title: '设置存好了' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]" data-testid="canteen-settings">
      <Card className="space-y-5 p-5">
        <div>
          <SectionTitle>开饭时间</SectionTitle>
          <p className="mt-1 text-[12.5px] text-ink-3">扫码核餐（员工小程序、门口终端）时按这个时间认是哪一顿；不在开饭时间扫码不记。结束时间早于开始表示到第二天（例如夜宵 22:00–01:00）。</p>
          <div className="mt-3 space-y-2.5">
            {form.meals.map((m) => (
              <div key={m.meal} className="flex flex-wrap items-center gap-3" data-testid={`canteen-meal-${m.meal}`}>
                <div className="w-28">
                  <ConfirmCheck checked={m.enabled} onChange={(v) => setMeal(m.meal, { enabled: v })}>
                    {MEAL_EMOJI[m.meal]} {MEAL_LABELS[m.meal]}
                  </ConfirmCheck>
                </div>
                <Input
                  type="time"
                  className="w-32"
                  fullWidth={false}
                  value={m.start}
                  disabled={!m.enabled}
                  onChange={(e) => setMeal(m.meal, { start: e.target.value })}
                  aria-label={`${MEAL_LABELS[m.meal]}开始`}
                />
                <span className="text-ink-3">到</span>
                <Input
                  type="time"
                  className="w-32"
                  fullWidth={false}
                  value={m.end}
                  disabled={!m.enabled}
                  onChange={(e) => setMeal(m.meal, { end: e.target.value })}
                  aria-label={`${MEAL_LABELS[m.meal]}结束`}
                />
              </div>
            ))}
          </div>
        </div>

        <div>
          <SectionTitle>员工入口地址</SectionTitle>
          <Field
            label="staff 域名的地址"
            className="mt-3"
            hint="8.2.47 起只用来印巡场场所的二维码（地址 + #patrol=场所码，员工小程序「扫一扫」认）；柚子饭堂网页已停用，这个地址打开只有一张提示页。一般填 https://staff.你的域名，已经贴出去的码不用重印。"
          >
            <Input
              value={form.portalUrl}
              onChange={(e) => setForm({ ...form, portalUrl: e.target.value })}
              placeholder="https://staff.example.com 或 http://192.168.1.20:8090"
              aria-label="员工入口地址"
            />
          </Field>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <Button onClick={() => void save()} loading={busy} data-testid="canteen-save-settings">
          保存设置
        </Button>
      </Card>

      <div className="space-y-4">
        <Card className="p-5 text-[13px] leading-relaxed text-ink-2" data-testid="canteen-who">
          <p className="font-bold text-ink">谁能做什么（8.2.47 起）</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>员工：用 WCP 账号登录员工小程序 → 工作台 → 柚子饭堂：开通饭卡、看菜单、给菜点赞、亮饭卡码、看自己吃了几顿、跟柚子说</li>
            <li>改菜单、导入一周菜单、调整开饭时间：岗位有「柚子饭堂：改菜单、导入一周菜单与调整开饭时间」权限的同事（默认出品部负责人）</li>
            <li>扫码核餐：岗位有「柚子饭堂：核餐」权限的同事（默认出品部）</li>
            <li>柚子信箱：岗位有「柚子饭堂：柚子信箱」权限的同事（默认人事），新留言有提醒</li>
            <li>这里（有「管理员工食堂」权限的）：饭卡名单、菜单、用餐记录、柚子信箱、门口终端、设置</li>
          </ul>
          <p className="mt-3">柚子饭堂网页与饭堂账号已停用：饭堂负责人、厨师的角色不再有任何职责，权限只在 WCP 的岗位里配。</p>
        </Card>
      </div>
    </div>
  );
}
