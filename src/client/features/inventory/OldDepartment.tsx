// 部门档案里不在组织架构里的旧部门（店主 2026-12-26「其他的小仓需要你帮我删除，比如其实SPA就是康美部的，之前命名不对」，docs/DEPT_ORG.md 第 7 节）：
// 名字起错的选它其实是哪个部门，归过去，库存、单据、人都跟着；从来没用过的直接删。两样都不能撤回，先确认一次。

import { useState } from 'react';
import type { Department } from '@shared/inventory';
import { Dialog, DialogActions } from '../../components/Overlay';
import { Button, Notice, Select } from '../../components/ui';
import { api } from '../../lib/api';
import { RowOptions } from './formParts';
import { useInvalidateInventory } from './queries';
import { useRun } from './useRun';

export function OldDepartment({ department: d, targets }: { department: Department; targets: Department[] }) {
  const invalidate = useInvalidateInventory();
  const { run, busy, error, setError } = useRun();
  const [intoId, setIntoId] = useState('');
  const [asking, setAsking] = useState<'take' | 'drop' | null>(null);
  const into = targets.find((t) => String(t.id) === intoId);
  const close = () => {
    setAsking(null);
    setError(null);
  };
  const submit = () =>
    run(async () => {
      if (asking === 'take') await api.post(`/api/inventory/departments/${d.id}/take`, { intoId: Number(intoId) });
      else await api.post(`/api/inventory/departments/${d.id}/delete`, {});
      close();
      await invalidate();
    });
  return (
    <div className="col-span-full flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
      <span className="font-semibold">其实是</span>
      <Select
        value={intoId}
        onChange={(e) => setIntoId(e.target.value)}
        fullWidth={false}
        className="h-9 w-40 text-[13px]"
        aria-label={`${d.name}其实是哪个部门`}
        data-testid={`department-into-${d.id}`}
      >
        <option value="">选部门</option>
        <RowOptions rows={targets} />
      </Select>
      <Button size="sm" disabled={!into} onClick={() => setAsking('take')} data-testid={`department-take-${d.id}`}>
        归过去
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking('drop')} data-testid={`department-drop-${d.id}`}>
        没用过，删掉
      </Button>
      <Dialog
        open={asking !== null}
        onClose={close}
        dismissible={!busy}
        width="max-w-md"
        title={asking === 'take' ? `「${d.name}」归到「${into?.name}」` : `删掉「${d.name}」`}
        footer={
          <DialogActions onCancel={close} cancelDisabled={busy} loading={busy} variant={asking === 'take' ? 'primary' : 'danger'} onClick={() => void submit()} data-testid="department-old-confirm">
            {asking === 'take' ? '归过去' : '删掉'}
          </DialogActions>
        }
      >
        <p className="text-[14px] leading-relaxed text-ink-2">
          {asking === 'take'
            ? `「${d.name}」小仓里的货、以前的单据、用着它的人，都变成「${into?.name}」的，以后不再有「${d.name}」。归过去以后不能撤回。`
            : `连同它的小仓一起删，不能撤回。用过的删不掉，会告诉你。`}
        </p>
        {error && (
          <div className="mt-3">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
      </Dialog>
    </div>
  );
}
