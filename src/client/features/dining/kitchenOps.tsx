// 后厨损耗、备菜的「结果待确认」（8.4.3，Codex 审查 #249 第 1 轮，AGENTS.md 开发约定）：
// 记录与重提的做法在 lib/localOps.ts（团队接待、员工培训、汤崎学堂共用）：发以前把原编号与原请求存进本机并读回核对，存不了就不发；
// 没收到结果（超时、断网、5xx）的留着，在后厨总览上方与记损耗的弹窗里列出来，只能原样重提——三种请求都带操作编号，
// 服务端同编号同内容返回原来的结果、内容不同拒绝，所以原样重提不会多记一笔、多扣一次料。
// 后厨的平板多人轮流用：记录带经办人，只列、只重提本人的。本机存储谁都能改（同 groupOps.ts）：只认下面三种请求的封闭格式，
// 列表上的说明按请求内容重新生成。

import { useCallback, useMemo, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { WASTE_REASON_LABELS, WASTE_REASONS, type WasteReason } from '@shared/kitchen-waste';
import { errorMessage, UncertainError } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { Button, Notice } from '../../components/ui';
import { useToast } from '../../components/Toast';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAKE_URL = /^\/api\/kitchen\/prep\/([1-9]\d{0,17})\/batches$/;
const CLOSE_URL = /^\/api\/kitchen\/prep\/batches\/([1-9]\d{0,17})\/close$/;
const WASTE_FIELDS = new Set(['clientKey', 'reason', 'subject', 'subjectId', 'qtyMilli', 'warehouseId', 'name']);

type Body = Record<string, unknown>;
const isBody = (x: unknown): x is Body => typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (b: Body, fields: readonly string[] | Set<string>) => Object.keys(b).every((k) => (fields instanceof Set ? fields.has(k) : fields.includes(k)));
const posInt = (x: unknown) => Number.isInteger(x) && (x as number) > 0;

/** 认得的后厨请求，返回列表上显示的说明（按内容生成）；认不得的返回 null */
export function kitchenOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = op.body;
  if (op.method !== 'POST' || !UUID.test(op.key) || !isBody(b) || b.clientKey !== op.key) return null;
  if (op.url === '/api/kitchen/waste') {
    if (!only(b, WASTE_FIELDS) || !WASTE_REASONS.includes(b.reason as WasteReason) || !['item', 'material', 'tray'].includes(String(b.subject))) return null;
    if (!posInt(b.subjectId) || !posInt(b.qtyMilli) || typeof b.name !== 'string' || b.name.length > 100) return null;
    return `记损耗「${b.name}」（${WASTE_REASON_LABELS[b.reason as WasteReason]}）`;
  }
  if (MAKE_URL.test(op.url)) return only(b, ['clientKey']) ? '备菜做好一批' : null;
  if (CLOSE_URL.test(op.url)) {
    if (!only(b, ['clientKey', 'kind']) || (b.kind !== 'used' && b.kind !== 'discarded')) return null;
    return b.kind === 'used' ? '备菜这一批用完了' : '备菜这一批倒掉了';
  }
  return null;
}

const ops = createLocalOps('yuzu.kitchenOps.v1', { accept: (op) => kitchenOpLabel(op) !== null });

/** 本人没确认的后厨操作 */
export function useKitchenOps(): LocalOp[] {
  const me = useSession().staff.id;
  const all = ops.useOps();
  return useMemo(() => all.filter((op) => op.staffId === me), [all, me]);
}

/** 发一次后厨的写操作（先存本机再发）；没收到结果时同一个编号自动原样再发一次，还不确定就留在本机等原样重提 */
export function useKitchenOp() {
  const me = useSession().staff.id;
  return useCallback(
    async <T,>(url: string, body: Body & { clientKey: string }): Promise<T> => {
      const op = { key: body.clientKey, method: 'POST' as const, url, body, summary: kitchenOpLabel({ key: body.clientKey, method: 'POST', url, body }) ?? '', staffId: me };
      try {
        return await ops.send<T>(op);
      } catch (e) {
        // ops.send 没收到结果时记录留着；原样再发一次（这一次算重提）
        if (!(e instanceof UncertainError)) throw e;
        return ops.send<T>(op);
      }
    },
    [me],
  );
}

/** 没收到结果的后厨操作（本人的）：只能原样重提，生效过的返回原来的结果，不会多记 */
export function KitchenOpsPanel({ onSettled, className }: { onSettled?: () => void; className?: string }) {
  const me = useSession().staff.id;
  const list = useKitchenOps();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (!list.length) return null;
  const resend = async (op: LocalOp) => {
    const label = kitchenOpLabel(op) ?? '这一笔';
    setBusy(op.key);
    try {
      await ops.send({ ...op, staffId: me });
      toast({ tone: 'success', title: `已确认：${label}` });
    } catch (e) {
      toast({ tone: 'error', title: `${label}：没确认`, body: errorMessage(e) });
    } finally {
      setBusy(null);
      onSettled?.();
    }
  };
  return (
    <Notice tone="warning" title={`有 ${list.length} 笔后厨的操作没收到结果`} className={className} data-testid="kitchen-pending-ops">
      <p>网络断了或超时，不知道记上没有：点「原样重提」核对，记过的会返回原来的结果，不会多记、多扣料；确认以前别另外再记同一笔。</p>
      <ul className="mt-1.5 space-y-1.5">
        {list.map((op) => (
          <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]" data-testid="kitchen-pending-op">
            <span className="min-w-0 flex-1">{kitchenOpLabel(op)}</span>
            <Button size="sm" loading={busy === op.key} icon={<RotateCw className="size-3.5" />} onClick={() => void resend(op)} data-testid="kitchen-pending-resend">
              原样重提
            </Button>
          </li>
        ))}
      </ul>
    </Notice>
  );
}
