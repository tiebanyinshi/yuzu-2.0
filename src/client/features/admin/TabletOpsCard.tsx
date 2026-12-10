// 后台「餐饮 → 餐饮设置」的平板点餐（菜单配置第 1 批，店主 2026-12-10 MC23、MC24，docs/MENU_CONFIG.md 第 4.1 节）：
// 平板点餐开关、点单密码、自助餐区、忌口与起菜方式从电子菜单的设置挪过来，要「餐饮设置」权限；电子菜单那边只留设计师用的。
// 和电子菜单的设置存在同一份里、同一个版本：两边谁先保存谁的算，后保存的被拒绝（照电子菜单原来的做法只交改过的项）。

import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { EMENU_MAX_AVOID_OPTIONS, EMENU_MAX_NOTE, EMENU_MAX_OPTION_LENGTH, EMENU_MAX_SERVE_OPTIONS, emenuNoteWorstCase, type DiningTabletAdmin, type EmenuOpsRules } from '@shared/emenu';
import { api, errorMessage } from '../../lib/api';
import { qk } from '../../lib/queries';
import { useCan } from '../../lib/session';
import { formatDateTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice, PendingBadge, SectionTitle, Segmented, Skeleton } from '../../components/ui';

export const tabletAdminKey = ['admin', 'dining', 'tablet'] as const;

export function TabletOpsCard() {
  const can = useCan();
  const editable = can('dining.settings');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: tabletAdminKey, queryFn: () => api.get<DiningTabletAdmin>('/api/admin/dining/tablet'), enabled: editable });
  const [draft, setDraft] = useState<EmenuOpsRules | null>(null);
  const [rev, setRev] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editable) return null;
  const data = q.data;
  const same = (a: EmenuOpsRules, b: EmenuOpsRules) => JSON.stringify(a) === JSON.stringify(b);
  const dirtyNow = !!draft && !!data && !same(draft, data.rules);
  // 别人（或电子菜单那边）刚改过、这边没有没保存的改动：照最新的来
  if (data && (!draft || (rev !== data.rulesRev && !dirtyNow))) {
    setDraft(data.rules);
    setRev(data.rulesRev);
  }
  if (!data || !draft) return <Skeleton className="h-48" />;
  const set = (patch: Partial<EmenuOpsRules>) => setDraft({ ...draft, ...patch });
  const worst = emenuNoteWorstCase(draft.avoidOptions, draft.serveOptions);
  const noteOk = worst <= EMENU_MAX_NOTE;
  const dirty = !same(draft, data.rules);
  const stale = rev !== data.rulesRev;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const patch: Partial<EmenuOpsRules> = {};
      for (const k of Object.keys(draft) as (keyof EmenuOpsRules)[]) {
        if (JSON.stringify(draft[k]) !== JSON.stringify(data.rules[k])) Object.assign(patch, { [k]: draft[k] });
      }
      const saved = await api.put<DiningTabletAdmin>('/api/admin/dining/tablet', { rev, ...patch });
      qc.setQueryData(tabletAdminKey, saved);
      setDraft(saved.rules);
      setRev(saved.rulesRev);
      await qc.invalidateQueries({ queryKey: qk.session });
      await qc.invalidateQueries({ queryKey: ['admin', 'emenu'] });
      toast({ tone: 'success', title: '平板点餐的设置已保存', body: saved.rules.enabled ? '平板点餐开着：点餐平板账号登录后直接进点餐页。' : '平板点餐已关闭，点餐页提示没有开启。' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const row = (label: string, hint: ReactNode, control: ReactNode, pending = false, top = false) => (
    <div className={`flex flex-wrap gap-x-4 gap-y-2 py-3.5 ${top ? 'items-start' : 'items-center'}`}>
      <div className="min-w-[220px] flex-1">
        <p className="flex items-center gap-2 text-[14px] font-bold">
          {label}
          {pending && <PendingBadge title="先按常见做法定的默认，待店主确认（PENDING_DECISIONS.md「8.0.10」「8.0.15」）" />}
        </p>
        <p className="text-[12.5px] leading-relaxed text-ink-3">{hint}</p>
      </div>
      {control}
    </div>
  );

  return (
    <Card className="p-5" data-testid="dining-tablet-card">
      <SectionTitle
        aside={
          data.rulesUpdatedAt ? (
            <span className="text-[12px] text-ink-3">
              上次保存：{data.rulesUpdatedBy ?? '—'} · {formatDateTime(data.rulesUpdatedAt)}
            </span>
          ) : (
            <Badge>都是默认值</Badge>
          )
        }
      >
        平板点餐
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        平板上的版面、图片、中英切换、动效、字号、早中晚时段在「后台 → 电子菜单」里由设计师改；这里是营业相关的几项。现在有 {data.tabletAccounts} 个点餐平板账号
        {draft.requirePin ? `、${data.pinHolders} 位员工有点单密码` : ''}。
      </p>
      {/* 保存的请求在路上时整块锁住：回来以后照服务器存的显示，不会把这期间改的盖掉（docs/VERIFICATION.md R37） */}
      <fieldset disabled={busy} className="m-0 mt-1 min-w-0 divide-y divide-line/70 border-0 p-0">
        {row(
          '平板点餐',
          <>
            开启后「点餐平板」账号登录直接进点餐页，客人翻菜单、加菜，核对手牌与桌号后下单（下面「点单密码」开着时还要服务员输密码确认），菜挂到手牌、进厨房屏。关闭时点餐页提示没有开启，其余与升级前一样。
            {!data.diningEnabled && <b className="text-clay"> 餐饮功能还没开（上面的规则里），开了这里也用不了。</b>}
          </>,
          <Segmented
            ariaLabel="平板点餐"
            value={draft.enabled ? 'on' : 'off'}
            onChange={(v) => set({ enabled: v === 'on' })}
            options={[
              { value: 'off', label: '关闭' },
              { value: 'on', label: '开启' },
            ]}
          />,
        )}
        {row(
          '点单密码',
          <>
            <b>不要</b>（默认）：平板上核对手牌、桌号、人数后直接下单，这一单的经办人记这台平板登录的账号。
            <b className="ml-1">要</b>：下单、重新提交、作废都要服务员输自己的 6 位点单密码，经办人记这位服务员（密码在「员工账号」里生成）。
            <span className="text-clay"> 不要密码时，拿到平板的人知道一张在店手牌的号码就能往它上面点菜，平板请交给服务员或放在看得到的地方。</span>
            {draft.requirePin && data.pinHolders === 0 && <b className="text-clay"> 还没有员工设点单密码：开着时平板下不了单。</b>}
          </>,
          <Segmented
            ariaLabel="点单密码"
            value={draft.requirePin ? 'on' : 'off'}
            onChange={(v) => set({ requirePin: v === 'on' })}
            options={[
              { value: 'off', label: '不要' },
              { value: 'on', label: '要' },
            ]}
          />,
          true,
        )}
        {row(
          '自助餐',
          <>
            勾了的区域是自助餐区：这些区域的桌开台就是<b>自助桌</b>——平板上只填桌号、手牌可以不填，餐厅的菜照价记、自动折成
            0（水吧、果吧的要收钱，请记到手牌上），吃完在桌台页点「清台」，不用到收银台。没勾的区域照旧收费结账。区域是「桌台」页签里建桌时填的。
            {draft.buffetEnabled && draft.buffetAreas.length === 0 && <b className="text-clay"> 还没勾自助餐区：现在什么都不变。</b>}
          </>,
          <div className="flex w-full max-w-[420px] flex-col gap-2.5" data-testid="dining-tablet-buffet">
            <Segmented
              ariaLabel="自助餐"
              value={draft.buffetEnabled ? 'on' : 'off'}
              onChange={(v) => set({ buffetEnabled: v === 'on' })}
              options={[
                { value: 'off', label: '关闭' },
                { value: 'on', label: '开启' },
              ]}
            />
            {draft.buffetEnabled && <BuffetAreas tables={data.tables} value={draft.buffetAreas} onChange={(buffetAreas) => set({ buffetAreas })} />}
          </div>,
          true,
          true,
        )}
        {row(
          '忌口（多选）',
          '客人下单前在「备注」里勾选，写在这一单每道菜的口味备注上，厨房屏看得到。英文在「电子菜单」的设置里填。',
          <OptionList label="忌口" value={draft.avoidOptions} max={EMENU_MAX_AVOID_OPTIONS} onChange={(v) => set({ avoidOptions: v })} testId="dining-tablet-avoid" />,
          true,
          true,
        )}
        {row(
          '起菜方式（单选）',
          '如「即起」「慢起」；可以不选。',
          <OptionList label="起菜方式" value={draft.serveOptions} max={EMENU_MAX_SERVE_OPTIONS} onChange={(v) => set({ serveOptions: v })} testId="dining-tablet-serve" />,
          true,
          true,
        )}
      </fieldset>
      {!noteOk && (
        <Notice tone="error" className="mt-3" title="忌口与起菜方式的选项加起来太长了">
          全选上再写满 30 个字的自定义备注要放进 {EMENU_MAX_NOTE} 个字里（现在最长 {worst} 个字）。请减少或缩短选项。
        </Notice>
      )}
      {stale && dirty && (
        <Notice tone="warning" className="mt-3" title="设置刚被别人改过">
          保存会被拒绝。请记下你的改动，点「放弃改动」载入最新的再改。
        </Notice>
      )}
      {error && <Notice tone="error" className="mt-3" title={error} data-testid="dining-tablet-error" />}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {dirty && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setDraft(data.rules);
              setRev(data.rulesRev);
              setError(null);
            }}
          >
            放弃改动
          </Button>
        )}
        <Button variant="primary" loading={busy} disabled={!dirty || !noteOk} onClick={save} data-testid="dining-tablet-save">
          保存平板点餐
        </Button>
      </div>
    </Card>
  );
}

function OptionList({ label, value, max, onChange, testId }: { label: string; value: string[]; max: number; onChange: (next: string[]) => void; testId: string }) {
  const [text, setText] = useState('');
  const t = text.trim();
  const canAdd = t.length > 0 && t.length <= EMENU_MAX_OPTION_LENGTH && !value.includes(t) && value.length < max;
  const add = () => {
    if (!canAdd) return;
    onChange([...value, t]);
    setText('');
  };
  return (
    <div className="w-full max-w-[520px]" data-testid={testId}>
      <div className="flex flex-wrap gap-1.5">
        {value.map((o) => (
          <span key={o} className="inline-flex h-8 items-center gap-1 rounded-full border border-line-strong bg-card pr-1 pl-3 text-[13px] font-semibold">
            {o}
            <button type="button" className="rounded-full p-1 text-ink-3 hover:bg-paper-2 hover:text-ink" aria-label={`去掉${label}「${o}」`} onClick={() => onChange(value.filter((x) => x !== o))}>
              <X className="size-3" />
            </button>
          </span>
        ))}
        {value.length === 0 && <span className="text-[13px] text-ink-3">没有选项（平板上不显示这一栏）</span>}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Input
          fullWidth={false}
          className="h-9 w-[160px]"
          placeholder={`加一个（最多 ${EMENU_MAX_OPTION_LENGTH} 个字）`}
          aria-label={`加一个${label}选项`}
          value={text}
          maxLength={EMENU_MAX_OPTION_LENGTH}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button size="sm" variant="secondary" disabled={!canAdd} onClick={add}>
          加上
        </Button>
        <span className="text-[12px] text-ink-3">
          {value.length} / {max}
        </span>
      </div>
    </div>
  );
}

/** 自助餐区（餐厅第 3 批）：勾桌台的区域；之前勾过、现在没有桌在这个区域的照列出来，标「没有桌了」，可以取消 */
function BuffetAreas({ tables, value, onChange }: { tables: { name: string; area: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  const areas = [...new Set(tables.map((t) => t.area).filter(Boolean))];
  const gone = value.filter((a) => !areas.includes(a));
  const toggle = (a: string) => onChange(value.includes(a) ? value.filter((x) => x !== a) : [...value, a]);
  if (areas.length + gone.length === 0) return <p className="text-[13px] text-ink-3">桌台都没填区域：先在「桌台」页签里给桌填区域，再回来勾。</p>;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {[...areas, ...gone].map((a) => (
        <label key={a} className="flex min-h-9 items-center gap-2 text-[13.5px] font-semibold">
          <input type="checkbox" className="size-4 accent-pine" checked={value.includes(a)} onChange={() => toggle(a)} data-testid={`dining-tablet-buffet-area-${a}`} />
          {a}
          <span className="text-[12px] font-normal text-ink-3">{gone.includes(a) ? '没有桌了' : `${tables.filter((t) => t.area === a).length} 张桌`}</span>
        </label>
      ))}
    </div>
  );
}
