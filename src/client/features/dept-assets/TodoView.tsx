// 部门资产 → 待处理：待签收的领料、退回来要改的单、快到期和待确认的虚拟资产、本月盘点

import type { VirtualAsset } from '@shared/dept-items';
import { Badge, Card, SectionTitle } from '../../components/ui';
import { EmptyState } from '../../components/EmptyState';
import { DocList } from './DocList';

/** 要办的虚拟资产：等我确认的、退回来要我改的、快到期和已过期我能续的 */
export const virtualDue = (items: readonly VirtualAsset[]) =>
  items.filter((a) => a.can.decide || (a.status === 'returned' && a.can.edit) || (a.status === 'active' && (a.expiry === 'soon' || a.expiry === 'expired')));

const why = (a: VirtualAsset) =>
  a.status === 'pending' ? '等主管确认' : a.status === 'returned' ? '退回修改' : a.expiry === 'expired' ? `已过期 ${-a.daysLeft!} 天` : a.daysLeft === 0 ? '今天到期' : `还有 ${a.daysLeft} 天到期`;

export function TodoView({
  deptId,
  unsigned,
  returned,
  virtual,
  onDoc,
  onVirtual,
}: {
  deptId: number;
  unsigned: number;
  returned: number;
  virtual: VirtualAsset[];
  onDoc: (id: number) => void;
  onVirtual: (id: number) => void;
}) {
  if (unsigned + returned + virtual.length === 0) return <EmptyState art="calm" title="没有要处理的" description="仓库发来东西、单据被退回、软件快到期时会列在这里。" />;
  return (
    <div className="space-y-5">
      {unsigned > 0 && (
        <section>
          <SectionTitle>待签收</SectionTitle>
          <DocList deptId={deptId} filter={{ unsigned: '1' }} empty="没有待签收的领料" onOpen={onDoc} />
        </section>
      )}
      {returned > 0 && (
        <section>
          <SectionTitle>退回来要改的单</SectionTitle>
          <DocList deptId={deptId} filter={{ status: 'returned' }} empty="没有退回来的单" onOpen={onDoc} />
        </section>
      )}
      {virtual.length > 0 && (
        <section>
          <SectionTitle>虚拟资产</SectionTitle>
          <Card className="overflow-hidden">
            <ul className="divide-y divide-line/70">
              {virtual.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => onVirtual(a.id)} className="flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-paper-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-bold">{a.name}</span>
                      <span className="block truncate text-[12px] text-ink-3">保管人 {a.keeper.name}</span>
                    </span>
                    <Badge tone={a.status === 'returned' || a.expiry === 'expired' ? 'clay' : 'yuzu'}>{why(a)}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </div>
  );
}
