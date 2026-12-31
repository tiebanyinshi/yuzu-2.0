// 价目表切换生效以后跟着做的事的结果：台位的计费跟着「娱乐价格」改（店主 2026-12-13，TZ12：不再建台位；
// 房型、房间、桌台与台位在空间台账导入，TZ2）。写在切换生效按钮下面，关掉或下一次操作才消失；什么都不用做的不显示。

import type { ReactNode } from 'react';
import type { LeisureSyncResult } from '@shared/leisure';
import { Button, Notice } from '../../components/ui';

function SyncNotice({
  testId,
  warn,
  title,
  onClose,
  blocked,
  children,
}: {
  testId: string;
  warn: boolean;
  title: string;
  onClose: () => void;
  blocked: { name: string; reason: string }[];
  children?: ReactNode;
}) {
  return (
    <div className="mt-3 space-y-2" data-testid={testId}>
      <Notice
        tone={warn ? 'warning' : 'success'}
        title={title}
        action={
          <Button variant="ghost" size="sm" onClick={onClose}>
            知道了
          </Button>
        }
      >
        {children}
        {blocked.length > 0 && (
          <ul className="mt-1 space-y-0.5">
            {blocked.map((b) => (
              <li key={b.name}>
                {b.name}：{b.reason}
              </li>
            ))}
          </ul>
        )}
      </Notice>
    </div>
  );
}

/** 「娱乐价格」设台位与计费：设了哪几种、建了哪几台（一键建）、哪几种没设成与原因 */
export function LeisureSyncNotice({ r, onClose }: { r: LeisureSyncResult; onClose: () => void }) {
  const done = r.created.length > 0 || r.types.length > 0;
  if (!done && !r.blocked.length && !r.skippedAll) return null;
  if (r.skippedAll) return <SyncNotice testId="price-catalog-leisure" warn title={r.skippedAll} onClose={onClose} blocked={[]} />;
  return (
    <SyncNotice
      testId="price-catalog-leisure"
      warn={r.blocked.length > 0}
      title={done ? `休闲娱乐的台位计费跟着「娱乐价格」设好了${r.created.length ? `：新建 ${r.created.length} 台` : ''}` : '「娱乐价格」里有几种台位计费没跟着改'}
      onClose={onClose}
      blocked={r.blocked}
    >
      {r.types.length > 0 && <p>设成台位、计费跟着价目表：{r.types.join('、')}</p>}
      {r.created.length > 0 && <p className="num">新建的台位：{r.created.join('、')}（房态「休闲娱乐 → 台位」里开台；楼层、显示名在空间台账「房态房型 → 台位」里改）</p>}
    </SyncNotice>
  );
}
