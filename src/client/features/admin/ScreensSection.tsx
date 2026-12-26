// 后台「对客屏 → 技师榜单」（技师板块第 5 批，店主 2026-12-16，docs/TECH_1216.md 第 6、7 节；JF11–JF14、JF18、JF22）：
// 统计周期、新人天数与置顶、人气值三样的权重、综合榜算不算加钟、上榜条件、每榜几位、对客显示什么；对客照片（缺照片、没开对客展示的名单）。
// 改口径要「修改门店规则」（店主、店总），维护名册的只能看、去补照片。旧座位屏已废除，对客展示统一由包房按摩 / 休息按摩双 APK 承接。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ImagePlus, Pin, X } from 'lucide-react';
import {
  CUSTOMER_BOARD_LABELS,
  CUSTOMER_BOARDS,
  CUSTOMER_STATUS_LABELS,
  MAX_PINNED_NEWCOMERS,
  MAX_RANKING_WEIGHT,
  RANKING_BOARD_SIZE_RANGE,
  RANKING_MIN_CLOCKS_MAX,
  RANKING_NEWCOMER_DAYS_RANGE,
  RANKING_WINDOW_CHOICES,
  type RankingAdminTech,
  type RankingDisplay,
  type RankingWeights,
  type TechnicianRankingAdmin,
  type TechnicianRankingRules,
} from '@shared/technician-ranking';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, Notice, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { AdminPage } from './AdminShell';
import { DataTable } from '../../components/DataTable';
import { rankingKey, useTechRanking } from '../technicians/queries';
import { OnOffSwitch, optionList } from './formParts';
import { useSaving } from './useSaving';

const adminKey = ['admin', 'technician-ranking'] as const;

/** 一位技师为什么上不了对客屏（JF14、JF22）；能上的为 null */
export function offScreenReason(t: Pick<RankingAdminTech, 'listed' | 'suspended' | 'customerVisible' | 'photoCount'>): string | null {
  const why = [!t.photoCount && '没照片', !t.customerVisible && '没开对客展示', !t.listed && '未挂牌', t.suspended && '今天停牌'].filter(Boolean);
  return why.length ? why.join('、') : null;
}

const intOf = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);

export function ScreensSection() {
  const query = useQuery({ queryKey: adminKey, queryFn: () => api.get<TechnicianRankingAdmin>('/api/admin/technician-ranking') });
  const v = query.data;
  return (
    <AdminPage section="screens" description="客人看的屏上的技师榜单：怎么算、谁能上、显示什么。名次按今天之前的整营业日算，一天之内不跳；空闲、在忙是实时的。">
      {query.isPending ? (
        <Skeleton className="h-64" />
      ) : !v ? (
        <Notice tone="error" title="技师榜单的设置没取回来">
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => void query.refetch()}>
            重试
          </Button>
        </Notice>
      ) : (
        <div className="flex flex-col gap-5" data-testid="screens-ranking">
          <RulesCard key={JSON.stringify(v.rules)} view={v} />
          <PreviewCard view={v} />
          <PhotosCard view={v} />
        </div>
      )}
    </AdminPage>
  );
}

function RulesCard({ view }: { view: TechnicianRankingAdmin }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<TechnicianRankingRules>(view.rules);
  // 数字先按字符串编辑，保存时再核对
  const [text, setText] = useState({
    newcomerDays: String(view.rules.newcomerDays),
    minClocks: String(view.rules.minClocks),
    boardSize: String(view.rules.boardSize),
    designated: String(view.rules.weights.designated),
    call: String(view.rules.weights.call),
    extension: String(view.rules.weights.extension),
  });
  const { busy: saving, error, run } = useSaving();
  // 保存在路上时整张表锁住（回来以后按服务端的口径重画，不让中途改的被盖掉）
  const editable = view.canEdit && !saving;
  const set = (patch: Partial<TechnicianRankingRules>) => setDraft((d) => ({ ...d, ...patch }));
  const setDisplay = (patch: Partial<RankingDisplay>) => setDraft((d) => ({ ...d, display: { ...d.display, ...patch } }));
  const byId = new Map(view.technicians.map((t) => [t.id, t]));
  const newcomerDays = intOf(text.newcomerDays);
  const weights: RankingWeights = { designated: intOf(text.designated), call: intOf(text.call), extension: intOf(text.extension) };
  const next: TechnicianRankingRules = { ...draft, newcomerDays, minClocks: intOf(text.minClocks), boardSize: intOf(text.boardSize), weights };
  const inRange = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
  const problem = !inRange(newcomerDays, ...RANKING_NEWCOMER_DAYS_RANGE)
    ? `新人天数写 ${RANKING_NEWCOMER_DAYS_RANGE[0]}–${RANKING_NEWCOMER_DAYS_RANGE[1]}`
    : !Object.values(weights).every((w) => inRange(w, 0, MAX_RANKING_WEIGHT))
      ? `权重写 0–${MAX_RANKING_WEIGHT} 的整数`
      : !inRange(next.minClocks, 0, RANKING_MIN_CLOCKS_MAX)
        ? `上榜钟数写 0–${RANKING_MIN_CLOCKS_MAX}`
        : !inRange(next.boardSize, ...RANKING_BOARD_SIZE_RANGE)
          ? `每榜显示 ${RANKING_BOARD_SIZE_RANGE[0]}–${RANKING_BOARD_SIZE_RANGE[1]} 位`
          : null;
  const dirty = JSON.stringify(next) !== JSON.stringify(view.rules);
  // 能置顶的：在职的新人（按现在填的新人天数），已经置顶的不再列
  const pinnable = view.technicians.filter(
    (t) => t.hiredDays !== null && t.hiredDays >= 1 && t.hiredDays <= (Number.isInteger(newcomerDays) ? newcomerDays : 0) && !draft.pinnedNewcomers.includes(t.id),
  );

  const save = () =>
    run(async () => {
      const r = await api.put<TechnicianRankingAdmin>('/api/admin/technician-ranking', next);
      qc.setQueryData(adminKey, r);
      void qc.invalidateQueries({ queryKey: rankingKey });
      toast({ tone: 'success', title: '技师榜单的设置已保存', body: '对客屏下次取数时按新口径排' });
    });
  const numInput = (key: keyof typeof text, label: string, max: number) => (
    <Input
      aria-label={label}
      value={text[key]}
      inputMode="numeric"
      maxLength={String(max).length}
      disabled={!editable}
      onChange={(e) => setText((t) => ({ ...t, [key]: e.target.value }))}
      className="num w-24"
      fullWidth={false}
      data-testid={`ranking-${key}`}
    />
  );

  return (
    <Card className="p-5" data-testid="ranking-rules">
      <SectionTitle aside={!view.canEdit && <Badge tone="neutral">只能看：改口径要「修改门店规则」</Badge>}>技师榜单</SectionTitle>
      <div className="mt-3 grid grid-cols-1 gap-5 md:grid-cols-2">
        <Field label="统计周期" hint={`近 ${draft.windowDays} 个营业日（不含今天）已下钟的钟单；现在是 ${view.window.from} 至 ${view.window.to}`}>
          <Segmented
            ariaLabel="统计周期"
            value={String(draft.windowDays)}
            onChange={(v) => editable && set({ windowDays: Number(v) as TechnicianRankingRules['windowDays'] })}
            options={RANKING_WINDOW_CHOICES.map((n) => ({ value: String(n), label: `${n} 天`, disabled: !editable }))}
          />
        </Field>
        <Field label="新人" hint="入职多少天以内算新人（入职当天是第 1 天），按出单量排，同分入职晚的在前；屏上写「入职 n 天」">
          <div className="flex items-center gap-2 text-[13.5px]">入职 {numInput('newcomerDays', '新人天数', RANKING_NEWCOMER_DAYS_RANGE[1])} 天以内</div>
        </Field>
        <Field label={`新人榜置顶（最多 ${MAX_PINNED_NEWCOMERS} 位，写「店长推荐」）`} hint="置顶的排在最前，不受「至少几钟」限制；过了新人期、上不了对客屏的自动不显示" className="md:col-span-2">
          <div className="flex flex-wrap items-center gap-2" data-testid="ranking-pinned">
            {draft.pinnedNewcomers.map((id, i) => {
              const t = byId.get(id);
              return (
                <span key={id} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card pr-1 pl-2.5 text-[13px] font-semibold">
                  <Pin className="size-3.5 text-pine" aria-hidden />
                  {i + 1}. {t ? `${t.techNo} 号 ${t.name}` : `已离职（#${id}）`}
                  {t && !t.newcomer && <span className="text-[12px] font-normal text-clay">已过新人期</span>}
                  {editable && (
                    <button
                      type="button"
                      className="tap relative flex size-7 items-center justify-center rounded text-ink-3 hover:text-ink"
                      aria-label={`取消置顶 ${t?.techNo ?? id}`}
                      onClick={() => set({ pinnedNewcomers: draft.pinnedNewcomers.filter((x) => x !== id) })}
                    >
                      <X className="size-4" />
                    </button>
                  )}
                </span>
              );
            })}
            {editable && draft.pinnedNewcomers.length < MAX_PINNED_NEWCOMERS && (
              <Select
                aria-label="加一位置顶的新人"
                value=""
                fullWidth={false}
                className="w-56"
                onChange={(e) => e.target.value && set({ pinnedNewcomers: [...draft.pinnedNewcomers, Number(e.target.value)] })}
                data-testid="ranking-pin-add"
              >
                <option value="">{pinnable.length ? '加一位置顶…' : '没有可置顶的新人'}</option>
                {optionList(pinnable, (t) => [t.id, `${t.techNo} 号 ${t.name} · 入职 ${t.hiredDays ?? ''} 天${offScreenReason(t) ? `（${offScreenReason(t)}）` : ''}`])}
              </Select>
            )}
            {!editable && draft.pinnedNewcomers.length === 0 && <span className="text-[13px] text-ink-3">没有置顶</span>}
          </div>
        </Field>
        <Field label="人气值的权重" hint="人气值 = 点钟 × 权重 + call 钟（扩钟）× 权重 + 加钟 × 权重；同分点钟多的在前，人气值为 0 的不上人气榜">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
            <span className="flex items-center gap-1.5">点钟 × {numInput('designated', '点钟的权重', MAX_RANKING_WEIGHT)}</span>
            <span className="flex items-center gap-1.5">call 钟 × {numInput('call', 'call 钟的权重', MAX_RANKING_WEIGHT)}</span>
            <span className="flex items-center gap-1.5">加钟 × {numInput('extension', '加钟的权重', MAX_RANKING_WEIGHT)}</span>
          </div>
        </Field>
        <Field label="综合榜（出单量）" hint="轮钟、点钟、call 钟都算；同分人气值高的在前">
          <OnOffSwitch
            ariaLabel="综合榜算不算加钟"
            value={draft.overallIncludesExtension}
            onChange={(on) => editable && set({ overallIncludesExtension: on })}
            on="算加钟"
            off="不算加钟"
            disabled={!editable}
          />
        </Field>
        <Field label="谁能上榜" hint="只列在职、挂牌、今天没停牌、有照片且开了对客展示的；「全部技师」不看钟数">
          <div className="flex items-center gap-2 text-[13.5px]">统计周期内至少 {numInput('minClocks', '上榜至少几钟', RANKING_MIN_CLOCKS_MAX)} 钟</div>
        </Field>
        <Field label="每榜显示几位" hint="「全部技师」不限人数，空闲的在前">
          <div className="flex items-center gap-2 text-[13.5px]">前 {numInput('boardSize', '每榜显示几位', RANKING_BOARD_SIZE_RANGE[1])} 位</div>
        </Field>
        <Field label="对客显示什么" hint="前三名都标名次；今天休息的照片变灰、写「今天休息」" className="md:col-span-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(
              [
                ['star', '星级'],
                ['status', '空闲 / 服务中'],
                ['popularity', '人气值（人气榜写「人气 n」）'],
                ['overallClocks', '综合榜写钟数（默认只写名次和星级）'],
              ] as const
            ).map(([k, label]) => (
              <ConfirmCheck key={k} checked={draft.display[k]} onChange={(c) => editable && setDisplay({ [k]: c })}>
                <span data-testid={`ranking-display-${k}`}>{label}</span>
              </ConfirmCheck>
            ))}
          </div>
        </Field>
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
        <span className="mr-auto text-[12px] text-ink-4">{view.updatedAt ? `最近由${view.updatedBy ?? '系统'}于 ${formatDateTime(view.updatedAt)} 修改` : '一直按默认'}</span>
        {problem && <span className="text-[13px] text-clay">{problem}</span>}
        {editable && JSON.stringify(next) !== JSON.stringify(view.defaults) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const d = view.defaults;
              setDraft(d);
              setText({
                newcomerDays: String(d.newcomerDays),
                minClocks: String(d.minClocks),
                boardSize: String(d.boardSize),
                designated: String(d.weights.designated),
                call: String(d.weights.call),
                extension: String(d.weights.extension),
              });
            }}
          >
            恢复默认
          </Button>
        )}
        {view.canEdit && (
          <Button variant="primary" loading={saving} disabled={!!problem || !dirty} onClick={() => void save()} data-testid="ranking-save">
            保存
          </Button>
        )}
      </div>
    </Card>
  );
}

/** 现在榜上的人（与对客按摩双 APK 同源口径） */
function PreviewCard({ view }: { view: TechnicianRankingAdmin }) {
  const ranking = useTechRanking();
  const r = ranking.data;
  const byId = new Map((r?.techs ?? []).map((t) => [t.id, t]));
  return (
    <Card className="p-5" data-testid="ranking-preview">
      <SectionTitle aside={<span className="text-[12px] text-ink-4">按保存过的口径；改了先保存</span>}>现在的榜</SectionTitle>
      {!r ? (
        <Skeleton className="mt-3 h-32" />
      ) : (
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-4">
          {[...CUSTOMER_BOARDS, 'all' as const].map((board) => {
            const list = board === 'all' ? r.all.map((id) => ({ techId: id, rank: null, pinned: false, value: null })) : r.boards[board];
            return (
              <div key={board} data-testid={`ranking-preview-${board}`}>
                <p className="text-[13px] font-bold text-ink-2">
                  {CUSTOMER_BOARD_LABELS[board]} <span className="font-normal text-ink-4">{list.length} 位</span>
                </p>
                {list.length === 0 ? (
                  <p className="mt-1 text-[12.5px] text-ink-4">没人上榜</p>
                ) : (
                  <ol className="mt-1 flex flex-col gap-0.5 text-[13px]">
                    {list.map((e) => {
                      const t = byId.get(e.techId);
                      return (
                        <li key={e.techId} className="flex items-baseline gap-1.5">
                          <span className="num w-10 shrink-0 text-ink-4">{e.pinned ? '推荐' : (e.rank ?? '·')}</span>
                          <span className={t?.status === 'rest' ? 'text-ink-4' : 'text-ink'}>
                            {t ? `${t.techNo} ${t.name}` : `#${e.techId}`}
                            {t?.status === 'rest' ? ` · ${CUSTOMER_STATUS_LABELS.rest}` : ''}
                          </span>
                          {e.value !== null && <span className="num ml-auto text-ink-3">{e.value}</span>}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-3 text-[12px] text-ink-4">
        统计 {view.window.from} 至 {view.window.to}；营业日切换时重算。
      </p>
    </Card>
  );
}

/** 对客照片（JF14、JF22）：上不了对客屏的名单与原因，去名册补照片、开对客展示 */
function PhotosCard({ view }: { view: TechnicianRankingAdmin }) {
  const off = view.technicians.map((t) => ({ t, why: offScreenReason(t) })).filter((x) => x.why);
  const shown = view.technicians.length - off.length;
  return (
    <Card className="p-5" data-testid="ranking-photos">
      <SectionTitle
        aside={
          view.canEditRoster && (
            <Link
              to="/crm/technicians/roster"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3"
              data-testid="ranking-photos-roster"
            >
              <ImagePlus className="size-4" />
              去补照片
            </Link>
          )
        }
      >
        对客照片
      </SectionTitle>
      <p className="mt-1 text-[13px] text-ink-3">
        每位最多 3 张：3:4 竖拍半身、米白背景、工服、自然光，第 1 张当封面。在职 {view.technicians.length} 位，能上对客屏 {shown} 位{off.length ? `，还有 ${off.length} 位上不了` : ''}
        。照片与「对客展示」开关在技师名册的编辑框里改（本人同意后再开）。
      </p>
      {off.length > 0 && (
        <div className="mt-3">
          <DataTable
            testId="ranking-photos-missing"
            rows={off}
            rowKey={(x) => x.t.id}
            rowTestId={(x) => `ranking-photos-missing-${x.t.techNo}`}
            columns={[
              { key: 'no', header: '工号', numeric: true, cell: (x) => x.t.techNo },
              { key: 'name', header: '名字', cell: (x) => x.t.name },
              { key: 'photos', header: '照片', numeric: true, cell: (x) => `${x.t.photoCount} / 3` },
              { key: 'why', header: '上不了的原因', cellClassName: 'text-clay', cell: (x) => x.why },
            ]}
          />
        </div>
      )}
    </Card>
  );
}
