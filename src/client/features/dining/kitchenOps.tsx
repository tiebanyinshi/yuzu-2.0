// 后厨损耗、备菜的「结果待确认」（8.4.3，Codex 审查 #249 第 1 轮，AGENTS.md 开发约定）：
// 记录与重提的做法在 lib/localOps.ts（团队接待、员工培训、汤崎学堂共用）：发以前把原编号与原请求存进本机并读回核对，存不了就不发；
// 没收到结果（超时、断网、5xx）的留着，在后厨总览上方与记损耗的弹窗里列出来，只能原样重提——三种请求都带操作编号，
// 服务端同编号同内容返回原来的结果、内容不同拒绝，所以原样重提不会多记一笔、多扣一次料。
// 后厨的平板多人轮流用：记录带经办人，只列、只重提本人的。本机存储谁都能改（同 groupOps.ts）：只认下面三种请求的封闭格式。
// Codex 安全审查 #249（19ab0cb）：经办人编号写在本机、谁都能伪造，所以请求里不带名字之类的说明，列表与「原样重提」前的确认
// 只用服务端取回的数据现查——原因、托盘 / 菜品 / 原料、名字、数量与单位，备菜是哪一样、哪一批——本人看清是自己记的才发。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { formatQty } from '@shared/quantity';
import { WASTE_REASON_LABELS, WASTE_REASONS, WASTE_SUBJECT_LABELS, type PrepItem, type WasteOptions, type WasteReason } from '@shared/kitchen-waste';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { Dialog } from '../../components/Overlay';
import { Button, Notice } from '../../components/ui';
import { useToast } from '../../components/Toast';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAKE_URL = /^\/api\/kitchen\/prep\/([1-9]\d{0,17})\/batches$/;
const CLOSE_URL = /^\/api\/kitchen\/prep\/batches\/([1-9]\d{0,17})\/close$/;
const WASTE_FIELDS = new Set(['clientKey', 'reason', 'subject', 'subjectId', 'qtyMilli', 'warehouseId']);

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
    if (!posInt(b.subjectId) || !posInt(b.qtyMilli) || (b.warehouseId !== null && b.warehouseId !== undefined && !posInt(b.warehouseId))) return null;
    return `记损耗（${WASTE_REASON_LABELS[b.reason as WasteReason]}）`;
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

/** 一笔待重提操作的明细：全部按服务端取回的数据现查（不信本机存着的说明） */
function useOpDetails(enabled: boolean) {
  const [opts, setOpts] = useState<WasteOptions | null>(null);
  const [prep, setPrep] = useState<PrepItem[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void api.get<WasteOptions>('/api/kitchen/waste/options').then(
      (o) => live && setOpts(o),
      () => undefined,
    );
    void api.get<PrepItem[]>('/api/kitchen/prep').then(
      (p) => live && setPrep(p),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return (op: LocalOp): string | null => {
    const b = op.body as Body;
    if (op.url === '/api/kitchen/waste') {
      if (!opts) return null;
      const id = Number(b.subjectId);
      const subject = String(b.subject) as 'item' | 'material' | 'tray';
      const hit =
        subject === 'tray'
          ? opts.trays.find((t) => t.id === id) && { name: opts.trays.find((t) => t.id === id)!.name, unit: '份' }
          : subject === 'item'
            ? opts.items.find((t) => t.id === id) && { name: opts.items.find((t) => t.id === id)!.name, unit: '份' }
            : opts.materials.find((t) => t.id === id) && { name: opts.materials.find((t) => t.id === id)!.name, unit: opts.materials.find((t) => t.id === id)!.unit };
      if (!hit) return `${WASTE_SUBJECT_LABELS[subject]} #${id}（已经不在了）`;
      return `${WASTE_REASON_LABELS[b.reason as WasteReason]} · ${WASTE_SUBJECT_LABELS[subject]}「${hit.name}」${formatQty(Number(b.qtyMilli))} ${hit.unit}`;
    }
    if (!prep) return null;
    const make = MAKE_URL.exec(op.url);
    if (make) {
      const item = prep.find((p) => p.id === Number(make[1]));
      return `备菜「${item?.name ?? `#${make[1]}`}」做好一批`;
    }
    const close = CLOSE_URL.exec(op.url);
    if (close) {
      const id = Number(close[1]);
      const item = prep.find((p) => p.open.some((x) => x.id === id));
      const batch = item?.open.find((x) => x.id === id);
      const what = item && batch ? `「${item.name}」${new Date(batch.madeAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 做的那一批` : `第 ${id} 批（已经记过了）`;
      return `备菜${what}${b.kind === 'used' ? '用完了' : '倒掉了'}`;
    }
    return null;
  };
}

/** 没收到结果的后厨操作（本人的）：只能原样重提，生效过的返回原来的结果，不会多记 */
export function KitchenOpsPanel({ onSettled, className }: { onSettled?: () => void; className?: string }) {
  const me = useSession().staff.id;
  const list = useKitchenOps();
  const toast = useToast();
  const detail = useOpDetails(list.length > 0);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<LocalOp | null>(null);
  if (!list.length) return null;
  const resend = async (op: LocalOp) => {
    const label = detail(op) ?? kitchenOpLabel(op) ?? '这一笔';
    setConfirming(null);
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
  const shown = confirming ? detail(confirming) : null;
  return (
    <Notice tone="warning" title={`有 ${list.length} 笔后厨的操作没收到结果`} className={className} data-testid="kitchen-pending-ops">
      <p>网络断了或超时，不知道记上没有：点「原样重提」核对，记过的会返回原来的结果，不会多记、多扣料；确认以前别另外再记同一笔。</p>
      <ul className="mt-1.5 space-y-1.5">
        {list.map((op) => (
          <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]" data-testid="kitchen-pending-op">
            <span className="min-w-0 flex-1">{detail(op) ?? '正在取明细…'}</span>
            <Button size="sm" loading={busy === op.key} icon={<RotateCw className="size-3.5" />} onClick={() => setConfirming(op)} data-testid="kitchen-pending-resend">
              原样重提
            </Button>
          </li>
        ))}
      </ul>
      <Dialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title="原样重提这一笔？"
        description="看清楚是不是你刚才记的：是的话原样重提（记过的不会多记）；不是你记的不要点，告诉店长。"
        footer={
          <div className="flex w-full justify-end gap-3">
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              不是我记的
            </Button>
            <Button variant="primary" disabled={!shown} onClick={() => confirming && void resend(confirming)} data-testid="kitchen-pending-confirm">
              是我记的，原样重提
            </Button>
          </div>
        }
      >
        <p className="text-[15px] font-semibold" data-testid="kitchen-pending-detail">
          {shown ?? '正在从服务端取这一笔的明细…'}
        </p>
      </Dialog>
    </Notice>
  );
}
