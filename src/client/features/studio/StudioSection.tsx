// 后台「工作台」分区（8.1.1，GZ4：工作台就在后台）：有哪些界面能改、现在用的是第几版、草稿谁什么时候改的，点进去打开编辑器。
// 8.1.2 起还写着下一次定时换版、没解决的批注几条。
// 设计师（只有「工作台：编辑 / 发布」）进后台只看得到这一个分区。

import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { PenTool, Smartphone, Tablet, type LucideIcon } from 'lucide-react';
import type { StudioOverview, StudioSurface } from '@shared/studio';
import { api } from '../../lib/api';
import { formatDateTime, formatFullDateTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Card, Skeleton } from '../../components/ui';
import { AdminPage } from '../admin/AdminShell';
import { SHOWN_ON } from './shownOn';

const short = (at: string) => formatDateTime(at);

const SURFACE_LOOK: Record<StudioSurface, { icon: LucideIcon; hint: string }> = {
  emenu: { icon: Tablet, hint: '餐桌平板：起始页、菜单页、卡片版式' },
  mp: { icon: Smartphone, hint: '微信小程序：首页、活动页、会员页' },
};

export function StudioSection() {
  const q = useQuery({ queryKey: ['studio', 'overview'], queryFn: () => api.get<StudioOverview>('/api/studio') });
  return (
    <AdminPage section="studio" description="改版面、预览、发布；平板和小程序各自一份。">
      <div className="space-y-4" data-testid="studio-section">
        {!q.data ? (
          q.isError ? (
            <LoadFailed title="工作台取不回来，请检查网络" onRetry={() => void q.refetch()} retrying={q.isFetching} />
          ) : (
            <Skeleton className="h-32" />
          )
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {q.data.surfaces.map((s) => {
              const look = SURFACE_LOOK[s.surface];
              const Icon = look.icon;
              return (
                <li key={s.surface}>
                  <Card className="flex h-full flex-col gap-4 p-5">
                    <div className="flex items-start gap-3">
                      <span className="flex size-11 shrink-0 items-center justify-center rounded-[12px] bg-pine-tint text-pine">
                        <Icon className="size-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <h2 className="text-[16px] font-bold">{s.label}</h2>
                        <p className="mt-0.5 text-[12.5px] text-ink-3">{look.hint}</p>
                      </div>
                    </div>
                    <p className="text-[13px] text-ink-2">
                      {SHOWN_ON[s.surface].where}现在用：
                      {s.published ? (
                        <>
                          第 {s.published.version} 版（{s.published.publishedBy} · {formatFullDateTime(s.published.publishedAt)}）{s.inherited && '，这家店没发布过，用的是本店的'}
                        </>
                      ) : (
                        '内置的默认版面（还没发布过）'
                      )}
                    </p>
                    {s.scheduled && (
                      <p className="text-[12.5px] text-pine" data-testid={`studio-overview-scheduled-${s.surface}`}>
                        定时：第 {s.scheduled.version} 版定在 {short(s.scheduled.effectiveAt!)} 生效
                      </p>
                    )}
                    <p className="text-[12.5px] text-ink-3">
                      {s.draftUpdatedAt ? `草稿：${s.draftUpdatedBy} ${formatFullDateTime(s.draftUpdatedAt)} 改过` : '草稿：还没改过'}
                      {s.openComments > 0 && <span className="ml-2 text-clay">{s.openComments} 条批注没解决</span>}
                    </p>
                    <Link
                      to={`/studio/${s.surface}`}
                      className="tap relative mt-auto inline-flex h-10 items-center justify-center gap-2 rounded-md bg-pine px-4 text-sm text-paper hover:bg-pine-hover"
                      data-testid={`studio-open-${s.surface}`}
                    >
                      <PenTool className="size-4" /> 打开工作台
                    </Link>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
        <Card className="grid gap-3 p-5 sm:grid-cols-3" data-testid="studio-howto">
          {[
            { n: '1', t: '选界面', d: '平板或小程序，打开后在顶上换屏' },
            { n: '2', t: '在画布上改', d: '点、拖、插入；主题一处改颜色和字体' },
            { n: '3', t: '检查后发布', d: '预览、检查，红的改掉再发布；版本里能回去' },
          ].map((x) => (
            <div key={x.n} className="flex gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-pine-tint text-[13px] font-bold text-pine">{x.n}</span>
              <div>
                <div className="text-[13.5px] font-bold text-ink">{x.t}</div>
                <p className="mt-0.5 text-[12.5px] leading-snug text-ink-3">{x.d}</p>
              </div>
            </div>
          ))}
        </Card>
      </div>
    </AdminPage>
  );
}
