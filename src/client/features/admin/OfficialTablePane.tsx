// 价目与套餐 · 技师项目正式表（技师项目与提成 12.08 第 3 批，docs/TECH_COMMISSION_1208.md 第 6 节）：
//   · 按正式表核对项目：正式表一行对系统里的一个项目，列出要改的分类、时长、钟型与要新建的；点「套用」才改，已有项目的价格不动（TK15），
//     缺时长、价格的列为待补（TK16）。套用带核对时的摘要与操作编号：核对后有人改过项目就拒绝；
//     发出以前把编号与原请求存进本机并读回核对（lib/localOps.ts，存不了就不发），没收到回话的列在卡片上、刷新页面也在，按原内容重提（同一个编号不会重复建）；
//   · 分类的数字快捷键：选项目时按数字（房态问一句里敲「/数字」）只列那一类；没设过的按分类先后 1–9。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CATEGORY_HOTKEYS, CLOCK_KIND_LABELS, categoryTabName, itemCategoryTabs, type CategoryHotkeys } from '@shared/catalog';
import { TANGQI_CATEGORIES, type OfficialApplyResult, type OfficialPlan, type OfficialPlanRow } from '@shared/tangqi-items';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { useCatalog } from '../../lib/queries';
import { formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Segmented, Select } from '../../components/ui';

const PLAN_KEY = ['admin', 'catalog-official'] as const;
const ACTION_LABELS: Record<OfficialPlanRow['action'], string> = { same: '已一致', update: '要改', create: '要新建', skip: '不处理' };
const ACTION_TONES: Record<OfficialPlanRow['action'], 'moss' | 'ember' | 'lake' | 'neutral'> = { same: 'moss', update: 'ember', create: 'lake', skip: 'neutral' };

const OFFICIAL_URL = '/api/admin/catalog/official';
type ApplyBody = { clientKey: string; planHash: string };
const isApplyBody = (b: unknown): b is ApplyBody =>
  typeof b === 'object' &&
  b !== null &&
  !Array.isArray(b) &&
  Object.keys(b).sort().join(',') === 'clientKey,planHash' &&
  typeof (b as ApplyBody).clientKey === 'string' &&
  typeof (b as ApplyBody).planHash === 'string' &&
  /^[0-9a-f]{64}$/.test((b as ApplyBody).planHash);
/** 只认「按正式表套用」这一种请求（本机存储谁都能改，见 lib/localOps.ts）；列出来的说明照内容写，不用存着的 summary */
const officialOps = createLocalOps('yuzu.catalogOfficial.v1', {
  accept: (op) => op.method === 'POST' && op.url === OFFICIAL_URL && isApplyBody(op.body) && op.body.clientKey === op.key,
});
const APPLY_SUMMARY = '按正式表套用技师项目';

function OfficialTableCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: PLAN_KEY, queryFn: () => api.get<OfficialPlan>('/api/admin/catalog/official') });
  const [show, setShow] = useState<'todo' | 'all'>('todo');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const me = useSession().staff.id;
  // 本人没收到结果的套用（同一台电脑换人登录的不列）
  const pending = officialOps.useOps().filter((op) => op.staffId === me);
  const plan = q.data;
  const rows = useMemo(() => (plan ? (show === 'all' ? plan.rows : plan.rows.filter((r) => r.action !== 'same')) : undefined), [plan, show]);
  const todo = plan ? plan.counts.update + plan.counts.create : 0;

  const done = (r: OfficialApplyResult) => {
    qc.setQueryData(PLAN_KEY, r.plan);
    void qc.invalidateQueries({ queryKey: ['catalog'] });
    toast({ tone: 'success', title: `${r.replayed ? '这一次之前已经套用过：' : '已按正式表套用：'}改了 ${r.updated} 个、新建 ${r.created} 个` });
  };

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    const clientKey = uuid();
    const body: ApplyBody = { clientKey, planHash: plan.planHash };
    try {
      // 先把编号与原请求存进本机并读回核对，存不了就不发（lib/localOps.ts）
      done(await officialOps.send<OfficialApplyResult>({ key: clientKey, method: 'POST', url: OFFICIAL_URL, body, summary: APPLY_SUMMARY, staffId: me }));
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '这次套用还不确定生效没有', body: '已记在这台电脑上：在卡片上按原内容重提核对，不会重复建。' });
        return;
      }
      // 服务端明确拒绝的（核对后有改动等）重新核对；本机存不了记录的没有发出去，照原话写
      setError(errorMessage(e));
      if (isRejected(e)) void q.refetch();
    } finally {
      setBusy(false);
    }
  };

  /** 按原内容重提：同一个编号、同一份摘要（不拿现在页面上的核对结果换掉），服务端按编号拿回那一次的结果 */
  const resend = async (op: LocalOp) => {
    setResending(op.key);
    setError(null);
    try {
      done(await officialOps.send<OfficialApplyResult>(op));
    } catch (e) {
      const unsure = e instanceof UncertainError;
      toast({ tone: unsure ? 'info' : 'error', title: unsure ? '还是没收到结果，稍后再重提' : '那一次没有套用', body: errorMessage(e) });
      if (!unsure) void q.refetch();
    } finally {
      setResending(null);
    }
  };

  const columns: DataColumn<OfficialPlanRow>[] = [
    { key: 'name', header: '正式表项目', className: 'pl-4', cell: (r) => <span className="font-semibold">{r.name}</span> },
    { key: 'cat', header: '分类', cellClassName: 'text-ink-2', cell: (r) => r.category },
    { key: 'min', header: '时长', cellClassName: 'num text-ink-2', cell: (r) => (r.minutes ? `${r.minutes} 分钟${r.clockKind ? ` · ${CLOCK_KIND_LABELS[r.clockKind]}` : ''}` : '待补') },
    {
      key: 'price',
      header: '正式表价格（专业 / 资深）',
      cellClassName: 'text-ink-2',
      cell: (r) =>
        r.professional === null ? (
          '—'
        ) : (
          <span className="flex gap-1.5">
            <Money cents={r.professional} />
            {r.premium !== null && (
              <>
                / <Money cents={r.premium} />
              </>
            )}
          </span>
        ),
    },
    { key: 'action', header: '核对', cell: (r) => <Badge tone={ACTION_TONES[r.action]}>{ACTION_LABELS[r.action]}</Badge> },
    {
      key: 'changes',
      header: '要改的 / 说明',
      cellClassName: 'text-[12.5px] text-ink-2',
      cell: (r) => (
        <>
          {r.changes.join('；')}
          {r.note && <span className="block text-ink-4">{r.note}</span>}
        </>
      ),
    },
  ];

  return (
    <Card className="p-5" data-testid="official-table">
      <SectionTitle
        aside={
          <Button variant="primary" size="sm" loading={busy} disabled={!plan || todo === 0 || pending.length > 0 || resending !== null} onClick={() => void apply()} data-testid="official-apply">
            {`套用（改 ${plan?.counts.update ?? 0} 个、新建 ${plan?.counts.create ?? 0} 个）`}
          </Button>
        }
      >
        按正式表核对技师项目
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        门店正式表《汤崎技师项目1.xlsx》（2026-12-08）共 {plan?.rows.length ?? '…'} 项。名称不管空格对系统里的项目：已有的改分类、时长、钟型并标「需要技师」，<b>价格一律不动</b>
        （价格待定）；系统里没有的按正式表的价格新建；缺时长、价格的列为待补。由全品类价目表管的项目只改钟型。
      </p>
      {plan && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[13px] text-ink-2">
          <span>
            已一致 <b className="num">{plan.counts.same}</b> · 要改 <b className="num">{plan.counts.update}</b> · 要新建 <b className="num">{plan.counts.create}</b> · 不处理{' '}
            <b className="num">{plan.counts.skip}</b>
          </span>
          <Segmented
            ariaLabel="显示哪些"
            value={show}
            onChange={setShow}
            options={[
              { value: 'todo', label: '只看要处理的' },
              { value: 'all', label: '全部' },
            ]}
          />
          {plan.lastApplied && (
            <span className="text-ink-4">
              上次套用：{plan.lastApplied.staffName}，{formatDateTime(plan.lastApplied.at)}（改 {plan.lastApplied.updated} 个、新建 {plan.lastApplied.created} 个）
            </span>
          )}
        </div>
      )}
      {pending.length > 0 && (
        <Notice tone="warning" title="上次套用没收到结果" className="mt-3" data-testid="official-pending">
          <p>网络断了或超时，不知道套用上没有：点「按原内容重提」核对（同一个编号，套用过的拿回那一次的结果，不会重复建）；核对完以前不能另外再套用。</p>
          <ul className="mt-1.5 space-y-1.5">
            {pending.map((op) => (
              <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1">
                  {APPLY_SUMMARY}（{formatDateTime(op.createdAt)} 提交）
                </span>
                <Button size="sm" variant="secondary" loading={resending === op.key} disabled={resending !== null} onClick={() => void resend(op)} data-testid="official-resend">
                  按原内容重提
                </Button>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <DataTable
        className="mt-3"
        testId="official-rows"
        caption="按正式表核对"
        tableClassName="min-w-[860px]"
        rows={q.isError ? [] : rows}
        failed={q.isError}
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
        failedTitle="核对结果没取回来"
        empty="和正式表都一致了"
        rowKey={(r) => r.name}
        rowTestId={(r) => `official-row-${r.name}`}
        columns={columns}
      />
    </Card>
  );
}

/** 分类的数字快捷键：分类名 → 1–9（一个数字一个分类）；都不设 = 按分类先后 1–9 */
function CategoryKeysCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const catalog = useCatalog(true);
  const saved = catalog.data?.categoryKeys;
  const names = useMemo(() => itemCategoryTabs((catalog.data?.items ?? []).filter((i) => i.active && i.technicianRequired)).map(categoryTabName), [catalog.data]);
  const [draft, setDraft] = useState<CategoryHotkeys | null>(null);
  const cur = draft ?? saved ?? {};
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const used = new Set(Object.values(cur));
  const setKey = (name: string, k: string) => {
    const next = Object.fromEntries(Object.entries(cur).filter(([n, v]) => n !== name && v !== k));
    setDraft(k ? { ...next, [name]: k } : next);
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // 设置是整份覆盖（同一份原样再存结果一样），没收到回话的再点一次即可
      await api.put('/api/admin/catalog/category-keys', cur);
      setDraft(null);
      await qc.invalidateQueries({ queryKey: ['catalog'] });
      toast({ tone: 'success', title: '分类快捷键已保存' });
    } catch (e) {
      // 没收到回话的（断网、超时、服务器出错）可能已经存上了：草稿留着，原样再点一次结果一样
      setError(isRejected(e) ? errorMessage(e) : `${errorMessage(e)}：没收到结果，可能已经存上了。再点一次「保存」（整份覆盖，重复保存结果一样）`);
    } finally {
      setBusy(false);
    }
  };
  const official = () => setDraft(Object.fromEntries(TANGQI_CATEGORIES.slice(0, CATEGORY_HOTKEYS.length).map((n, i) => [n, CATEGORY_HOTKEYS[i]!])));

  return (
    <Card className="mt-4 p-5" data-testid="category-keys">
      <SectionTitle
        aside={
          <span className="flex gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={official} data-testid="category-keys-official">
              按正式表的顺序
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft({})}>
              都不设（按先后）
            </Button>
            <Button size="sm" variant="primary" loading={busy} disabled={draft === null} onClick={() => void save()} data-testid="category-keys-save">
              保存
            </Button>
          </span>
        }
      >
        分类的数字快捷键
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        收银台「新增项目」：按数字（或 Alt + 数字）只看这一类，0 是全部；房态加钟、加项目问项目时敲「/数字」（数字键在那里是选第几个，加「/」隔开）。都不设时按分类先后给 1–9。
      </p>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      {/* 保存在路上时选择框一起锁住（R37）：回来以后不拿旧回应盖掉新改的 */}
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {names.map((n) => (
          <label key={n} className="flex items-center gap-2 text-[13px]">
            <span className="min-w-0 flex-1 truncate font-semibold">{n}</span>
            <Select value={cur[n] ?? ''} disabled={busy} onChange={(e) => setKey(n, e.target.value)} aria-label={`${n} 的快捷键`} className="h-9 w-24" data-testid={`category-key-${n}`}>
              <option value="">不设</option>
              {CATEGORY_HOTKEYS.map((k) => (
                <option key={k} value={k}>
                  {k}
                  {used.has(k) && cur[n] !== k ? '（换过来）' : ''}
                </option>
              ))}
            </Select>
          </label>
        ))}
      </div>
    </Card>
  );
}

export function OfficialTablePane() {
  return (
    <>
      <OfficialTableCard />
      <CategoryKeysCard />
    </>
  );
}
