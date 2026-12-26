// 信息管理 → 部门档案 → 成员（店主 2026-12-23，docs/DEPT_ITEMS.md 第 1 节）：谁能用这个部门的小仓，组织架构里这个部门谁的领料小仓设成了别的。

import { errorMessage } from '../../lib/api';
import { Badge, Notice, Skeleton } from '../../components/ui';
import { useDepartmentMembers } from './queries';

export function DepartmentMemberList({ id, name }: { id: number; name: string }) {
  const q = useDepartmentMembers(id);
  if (q.isPending) return <Skeleton className="h-20" />;
  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} />;
  const { members, orgMatched } = q.data;
  const missing = members.filter((m) => !m.usesWarehouse).length;
  return (
    <div className="space-y-2" data-testid={`department-members-${id}`}>
      {members.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有成员。到「管理后台 → 员工账号」把「领料小仓」选成{name}，人就会出现在这里。</p>
      ) : (
        <ul className="divide-y divide-line/70 rounded-md border border-line bg-card">
          {members.map((m) => (
            <li key={m.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <span className="text-[13.5px] font-semibold">{m.name}</span>
              {m.positionLabel && <span className="text-[12px] text-ink-3">{m.positionLabel}</span>}
              <span className="ml-auto flex flex-wrap gap-1.5">
                {m.isHead && <Badge tone="pine">主管</Badge>}
                {!m.usesWarehouse && <Badge tone="yuzu">{m.otherWarehouse ? `领料小仓是${m.otherWarehouse}` : '没设领料小仓'}</Badge>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {missing > 0 && (
        <p className="text-[12.5px] text-ink-3">
          标黄的 {missing} 人还不能用{name}小仓：到「管理后台 → 员工账号」里改「领料小仓」。
        </p>
      )}
      {!orgMatched && <p className="text-[12.5px] text-ink-3">「{name}」不在组织架构里，这里只列出领料小仓设成它的人和主管。</p>}
    </div>
  );
}
