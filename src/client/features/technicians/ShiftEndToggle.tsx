// 技师管理 · 技师班次里的「班次结束自动下牌」开关（店主 2026-12-13 第一份技师需求第 6 条，docs/TECH_1213.md 第 7 节）。
// 店主在后台「技师 → 钟房规则」改；这里给有「技师提成绩效」的（保健部负责人〔高级管理员〕、店总，TO12）开关，别人只看得到开没开。

import { useQueryClient } from '@tanstack/react-query';
import { TimerOff } from 'lucide-react';
import type { TechnicianAdminView } from '@shared/technician-admin';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { useCan } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { Card, OnOff } from '../../components/ui';
import { techViewKey } from './queries';

export function ShiftEndToggle({ view }: { view: TechnicianAdminView }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const { busy: saving, submit } = useSubmit((e) => toast({ tone: 'error', title: '没改成', body: errorMessage(e) }));
  const editable = can('technician.performance') || can('settings.manage');
  const save = (on: boolean) =>
    submit(async () => {
      const r = await api.put<{ shiftEndAutoOff: boolean }>('/api/technician-admin/shift-end-auto-off', { enabled: on });
      qc.setQueryData<TechnicianAdminView>(techViewKey, (v) => (v ? { ...v, shiftEndAutoOff: r.shiftEndAutoOff } : v));
      toast({ tone: 'success', title: r.shiftEndAutoOff ? '班次结束自动下牌已打开' : '班次结束自动下牌已关闭，下牌全靠人工' });
    });
  return (
    <Card className="flex flex-wrap items-start gap-x-4 gap-y-2 p-5" data-testid="tech-auto-off">
      <TimerOff className="mt-0.5 size-5 shrink-0 text-ink-3" aria-hidden />
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-[15px] font-bold">班次结束自动下牌</p>
        <p className="mt-1 text-[12.5px] text-ink-3">
          班次结束时空闲的马上下牌；还在钟上的仍在服务中、不再接新的派钟和轮钟，下钟结账后自动下牌。下钟时已进了下一个班次（例如晚班1 跨 00:00）的留在牌上，由人工下牌。
          人工已经下牌、请假、加班的为准，钟房日志记「班次结束·自动下牌」不重复记。关掉时下牌全靠人工。
        </p>
      </div>
      <OnOff value={view.shiftEndAutoOff} onChange={(on) => void save(on)} on="自动下牌" off="人工下牌" disabled={!editable || saving} ariaLabel="班次结束自动下牌" />
    </Card>
  );
}
