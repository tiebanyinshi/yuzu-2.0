// 选一位员工（店主 2026-12-06「WCP 关于选人员的都需要支持可按部门找人和直接搜索名字，而不是一个一个选」）：
// 一个像下拉框的按钮，点开是一个弹窗：顶上搜姓名（也认部门、岗位），下面一排部门可以只看某个部门，名单按部门分组；
// 点一个人就选上、弹窗关掉。搜出来只剩一个人时按回车直接选（输入法选字的回车不算）。
// 用在审批模板的指定审批人与抄送、自建流程的指定人、发起时自选审批人、转交、排班授权、学堂指派给员工。

import { useMemo, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { composing } from '../lib/keymap';
import { cn } from '../lib/utils';
import { Dialog } from './Overlay';
import { Button, Input } from './ui';

export interface PickablePerson {
  id: number;
  name: string;
  /** 部门名（空 = 未分部门） */
  department: string;
  /** 名字后面的小字（岗位、职位）；也参与搜索 */
  note?: string;
}

const NO_DEPT = '未分部门';

/** 按部门分组（部门名排序，未分部门放最后）；q 不为空时只留姓名、部门、小字里含 q 的（纯函数，用例里核对） */
export function groupPeople(people: PickablePerson[], q: string, dept: string): { department: string; people: PickablePerson[] }[] {
  const k = q.trim();
  const by = new Map<string, PickablePerson[]>();
  for (const p of people) {
    const d = p.department || NO_DEPT;
    if (dept && d !== dept) continue;
    if (k && !p.name.includes(k) && !d.includes(k) && !(p.note ?? '').includes(k)) continue;
    by.set(d, [...(by.get(d) ?? []), p]);
  }
  return [...by.entries()].sort(([a], [b]) => (a === NO_DEPT ? 1 : b === NO_DEPT ? -1 : a.localeCompare(b, 'zh'))).map(([department, list]) => ({ department, people: list }));
}

export function StaffPicker({
  value,
  people,
  onChange,
  placeholder = '选一位员工',
  title = '选员工',
  testId,
  className,
  disabled,
  loading,
}: {
  /** 选中的员工编号；0 或空为没选 */
  value: number | null | undefined;
  people: PickablePerson[];
  onChange: (id: number) => void;
  placeholder?: string;
  /** 弹窗标题 */
  title?: string;
  testId?: string;
  className?: string;
  disabled?: boolean;
  /** 名单还在取：按钮上写「正在取员工…」 */
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const chosen = value ? people.find((p) => p.id === value) : undefined;
  const departments = useMemo(() => groupPeople(people, '', '').map((g) => ({ name: g.department, count: g.people.length })), [people]);
  const groups = groupPeople(people, q, dept);
  const hits = groups.flatMap((g) => g.people);
  const close = () => {
    setOpen(false);
    setQ('');
    setDept('');
  };
  const pick = (id: number) => {
    onChange(id);
    close();
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled || loading}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={cn(
          'tap relative flex h-10 min-w-0 items-center gap-2 rounded-md border border-line-strong bg-card px-3.5 text-left text-ink transition-[border-color] hover:border-ink-4 disabled:bg-paper-2 disabled:text-ink-3',
          className,
        )}
        data-testid={testId}
        data-value={value || ''}
      >
        <span className={cn('min-w-0 flex-1 truncate text-[14px]', !chosen && 'text-ink-4')}>
          {loading ? '正在取员工…' : chosen ? chosen.name : value ? `员工 #${value}（已不在名单里）` : placeholder}
          {chosen && <span className="ml-1 text-[12.5px] text-ink-3">{chosen.department || NO_DEPT}</span>}
        </span>
        <ChevronDown className="size-4 shrink-0 text-ink-3" aria-hidden />
      </button>

      <Dialog open={open} onClose={close} title={title} description="搜姓名，或点部门只看那个部门的人" width="max-w-xl">
        <div className="space-y-3" data-testid={testId ? `${testId}-dialog` : undefined}>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value.slice(0, 20))}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || composing(e)) return;
                e.preventDefault();
                if (hits.length === 1) pick(hits[0]!.id);
              }}
              placeholder="搜姓名、部门或岗位"
              aria-label="搜员工"
              enterKeyHint="search"
              className="pl-9"
              data-autofocus
              data-testid={testId ? `${testId}-search` : undefined}
            />
          </div>
          {departments.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="按部门找">
              {[{ name: '', count: people.length }, ...departments].map((d) => (
                <button
                  key={d.name || '全部'}
                  type="button"
                  onClick={() => setDept(d.name)}
                  aria-pressed={dept === d.name}
                  className={cn(
                    'tap relative h-8 rounded-full border px-3 text-[13px]',
                    dept === d.name ? 'border-yuzu bg-yuzu font-semibold text-on-bright' : 'border-line-strong text-ink-2 hover:border-ink-4',
                  )}
                  data-testid={testId ? `${testId}-dept-${d.name || '全部'}` : undefined}
                >
                  {d.name || '全部'}
                  <span className="num ml-1 text-[12px] opacity-80">{d.count}</span>
                </button>
              ))}
            </div>
          )}
          <div className="max-h-[50dvh] overflow-y-auto overscroll-contain rounded-lg border border-line">
            {groups.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-ink-3">
                没有找到{q.trim() ? `「${q.trim()}」` : '员工'}
                {(q || dept) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-2"
                    onClick={() => {
                      setQ('');
                      setDept('');
                    }}
                  >
                    清除筛选
                  </Button>
                )}
              </p>
            ) : (
              groups.map((g) => (
                <section key={g.department} className="border-b border-line last:border-b-0">
                  <p className="sticky top-0 z-[1] bg-paper-2 px-4 py-1.5 text-[12.5px] font-bold text-ink-2">
                    {g.department}
                    <span className="num ml-1.5 font-normal text-ink-3">{g.people.length}</span>
                  </p>
                  <ul>
                    {g.people.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => pick(p.id)}
                          aria-current={p.id === value ? 'true' : undefined}
                          className={cn('tap relative flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-paper-2', p.id === value && 'bg-yuzu/15')}
                          data-testid={testId ? `${testId}-opt-${p.id}` : undefined}
                        >
                          <span className="text-[14px] font-semibold text-ink">{p.name}</span>
                          {p.note && <span className="min-w-0 truncate text-[12.5px] text-ink-3">{p.note}</span>}
                          {p.id === value && <Check className="ml-auto size-4 shrink-0 text-pine" aria-label="已选" />}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>
        </div>
      </Dialog>
    </>
  );
}
