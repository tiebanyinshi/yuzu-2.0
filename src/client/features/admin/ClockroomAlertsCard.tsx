// 后台「技师 → 规则 → 钟房提醒」（技师板块第 3 批，docs/TECH_1216.md 第 7 节，JF3–JF5）：接单、起钟时限与提前提醒，
// 轮钟单接单超时自动改派 / 只提醒，打白板、即将上班、暂离标橙的界线，候钟室播报开关。只有能改设置的（店主）能改；默认值同改之前。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CLOCKROOM_ALERT_LIMITS,
  CLOCKROOM_ANNOUNCE_KEYS,
  CLOCKROOM_ANNOUNCE_LABELS,
  DEFAULT_CLOCKROOM_ALERTS,
  DESIGNATED_ACCEPT_TIMEOUT_TEXT,
  ROTATION_ACCEPT_TIMEOUT_LABELS,
  ROTATION_ACCEPT_TIMEOUT_MODES,
  type ClockroomAlertNumberKey,
  type ClockroomAlerts,
} from '@shared/clockroom-alerts';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice, PendingBadge, SectionTitle, Segmented, Skeleton } from '../../components/ui';
import { OnOffSwitch, RuleRow } from './formParts';
import { useSaving } from './useSaving';

const alertsKey = ['clockroom', 'alert-settings'] as const;

export function ClockroomAlertsCard() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: alertsKey, queryFn: () => api.get<ClockroomAlerts>('/api/clockroom/alert-settings') });
  const [draft, setDraft] = useState<ClockroomAlerts | null>(null);
  const { busy, error, run } = useSaving();
  if (q.data && !draft) setDraft(q.data);
  if (!draft || !q.data) return q.error ? <Notice tone="error" title={errorMessage(q.error)} /> : <Skeleton className="h-56" />;
  const editable = can('settings.manage');
  const dirty = JSON.stringify(draft) !== JSON.stringify(q.data);
  const set = (patch: Partial<ClockroomAlerts>) => editable && setDraft({ ...draft, ...patch });
  const clamp = (k: ClockroomAlertNumberKey, v: string) => {
    const [min, max] = CLOCKROOM_ALERT_LIMITS[k];
    return Math.min(max, Math.max(min, Number.parseInt(v || '0', 10) || 0));
  };

  const save = () =>
    run(async () => {
      const next = await api.put<ClockroomAlerts>('/api/admin/technicians/clockroom-alerts', draft);
      qc.setQueryData(alertsKey, next);
      setDraft(next);
      await qc.invalidateQueries({ queryKey: ['clockroom'] });
      toast({ tone: 'success', title: '钟房提醒已保存', body: '之后派的单按新时限算；已经在倒计时的照派单时的时限。' });
    });

  const num = (k: ClockroomAlertNumberKey, unit: string, label: string) => (
    <span className="inline-flex items-center gap-1.5">
      <Input
        value={String(draft[k])}
        inputMode="numeric"
        disabled={!editable || busy}
        onChange={(e) => set({ [k]: clamp(k, e.target.value) } as Partial<ClockroomAlerts>)}
        fullWidth={false}
        className="num h-9 w-16"
        aria-label={label}
      />
      <span className="text-[13px] text-ink-3">{unit}</span>
    </span>
  );

  const row = (label: string, hint: string, control: React.ReactNode) => (
    <RuleRow
      label={label}
      hint={hint}
      badge={
        <>
          {' '}
          <PendingBadge title="技师板块方案的默认做法（JF3–JF5），待店主确认" />
        </>
      }
    >
      {control}
    </RuleRow>
  );

  return (
    <Card className="p-5" data-testid="clockroom-alerts-card">
      <SectionTitle aside={!editable && <Badge>只有店主能改</Badge>}>钟房提醒</SectionTitle>
      <div className="mt-1 divide-y divide-line/70">
        {row(
          '接单时限',
          '派单后技师要在手机端接单的时间；剩几分钟时卡片标橙、再念一次。要在「技师手机端」设置里打开「开房派单占屏接钟」才起作用，下面起钟时限、轮钟单接单超时也一样。',
          <div className="flex flex-wrap items-center gap-3">
            {num('acceptMinutes', '分钟内接单', '接单时限')}
            <span className="text-[13px] text-ink-3">剩</span>
            {num('acceptWarnMinutes', '分钟提醒', '接单提前提醒')}
          </div>,
        )}
        {row(
          '起钟时限',
          '接单后到包房终端起钟的时间；没开手机端的技师按叫号到房算。超时后每隔几分钟再提醒，最多几次。',
          <div className="flex flex-wrap items-center gap-3">
            {num('startMinutes', '分钟内起钟', '起钟时限')}
            <span className="text-[13px] text-ink-3">剩</span>
            {num('startWarnMinutes', '分钟提醒', '起钟提前提醒')}
            <span className="text-[13px] text-ink-3">超时每</span>
            {num('startRepeatMinutes', '分钟', '起钟超时再提醒间隔')}
            <span className="text-[13px] text-ink-3">最多</span>
            {num('startRepeatTimes', '次', '起钟超时再提醒次数')}
          </div>,
        )}
        {row(
          '轮钟单接单超时',
          '自动改派：同一笔里改派给同工种排第一的空闲技师并叫号，原技师排到队尾；没人可派的留在原技师名下、提醒钟房缺技师。只提醒：原技师排到队尾，钟房自己处理。',
          <Segmented
            ariaLabel="轮钟单接单超时"
            value={draft.rotationAcceptTimeout}
            onChange={(v) => set({ rotationAcceptTimeout: v })}
            options={ROTATION_ACCEPT_TIMEOUT_MODES.map((v) => ({ value: v, label: ROTATION_ACCEPT_TIMEOUT_LABELS[v], disabled: !editable || busy }))}
          />,
        )}
        {row('点钟、扩钟接单超时', '客人指定的技师，不自动改派，只提醒钟房（固定）。', <Badge>{DESIGNATED_ACCEPT_TIMEOUT_TEXT}</Badge>)}
        {row('打白板', '上牌满这么久还没做一轮的，看板上标「白板」。', num('whiteboardHours', '小时 0 轮', '打白板小时数'))}
        {row('即将上班', '排班表里下一班开工前这么久以内的，列进「即将上班」。', num('upcomingShiftMinutes', '分钟内', '即将上班分钟数'))}
        {row('暂离标橙', '暂离超过这么久，卡片变橙。', num('awayWarnMinutes', '分钟', '暂离标橙分钟数'))}
        {row(
          '播报',
          '候钟室与钟房念哪几类。',
          <div className="flex flex-wrap gap-2">
            {CLOCKROOM_ANNOUNCE_KEYS.map((k) => (
              <OnOffSwitch
                key={k}
                ariaLabel={`播报${CLOCKROOM_ANNOUNCE_LABELS[k]}`}
                value={draft.announce[k]}
                onChange={(on) => set({ announce: { ...draft.announce, [k]: on } })}
                on={`${CLOCKROOM_ANNOUNCE_LABELS[k]}：念`}
                off="不念"
                disabled={!editable || busy}
              />
            ))}
          </div>,
        )}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      {editable && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => setDraft({ ...DEFAULT_CLOCKROOM_ALERTS, announce: { ...DEFAULT_CLOCKROOM_ALERTS.announce } })}>
            恢复默认
          </Button>
          <Button variant="ghost" disabled={!dirty || busy} onClick={() => setDraft(q.data)}>
            还原
          </Button>
          <Button disabled={!dirty || busy} onClick={save} data-testid="clockroom-alerts-save">
            {busy ? '保存中…' : '保存'}
          </Button>
        </div>
      )}
    </Card>
  );
}
