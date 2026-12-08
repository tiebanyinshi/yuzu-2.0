// 技师等级两档（技师项目与提成 12.08，TK1，docs/TECH_COMMISSION_1208.md 第 3 节）：名册顶上列出还是旧等级「标准」的技师，
// 门店勾选后一次改成专业或资深。服务端按编号升序锁行、核对原等级没被别人改过（TECH_GRADE_STALE），逐位记审计；
// 已经是目标等级的不动，原样重提结果一样。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RosterTechnician } from '@shared/technician-admin';
import { isTechGrade, TECH_GRADE_LABELS, TECH_GRADES, type TechGrade } from '@shared/technicians';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useToast } from '../../components/Toast';
import { Button, Notice } from '../../components/ui';
import { techViewKey, useTechAdminRefresh } from './queries';

export function GradeMigration({ technicians }: { technicians: RosterTechnician[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = useTechAdminRefresh();
  const old = technicians.filter((t) => !isTechGrade(t.grade));
  const [off, setOff] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState<TechGrade | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (old.length === 0) return null;
  const picked = old.filter((t) => !off.has(t.id));

  const save = async (grade: TechGrade) => {
    setSaving(grade);
    setError(null);
    try {
      await api.put('/api/admin/technicians/grades', { grade, technicians: picked.map((t) => ({ id: t.id, from: t.grade })) });
      await qc.invalidateQueries({ queryKey: techViewKey });
      refresh();
      setOff(new Set());
      toast({ tone: 'success', title: `${picked.length} 位技师改成了${TECH_GRADE_LABELS[grade]}` });
    } catch (e) {
      // 超时、断网、服务器出错：结果不确定；原样再点一次不会改错（已经是这一档的不动），刷新以后看名册
      setError(isRejected(e) ? errorMessage(e) : `结果待确认：${errorMessage(e)}。原样再点一次，或刷新名册核对`);
    } finally {
      setSaving(null);
    }
  };

  return (
    <Notice tone="warning" className="mt-3" title={`还有 ${old.length} 位是旧等级「标准」：等级只留专业、资深两档，勾选后批量改`} data-testid="tech-grade-migration">
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="要改等级的技师">
        {old.map((t) => {
          const on = !off.has(t.id);
          return (
            <label key={t.id} className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-paper px-3 text-[13px]">
              <input
                type="checkbox"
                checked={on}
                onChange={() => {
                  const next = new Set(off);
                  if (on) next.add(t.id);
                  else next.delete(t.id);
                  setOff(next);
                }}
                data-testid={`tech-grade-pick-${t.techNo}`}
              />
              <span className="num">{t.techNo}</span> {t.name}
            </label>
          );
        })}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {TECH_GRADES.map((g) => (
          <Button
            key={g}
            size="sm"
            variant={g === 'professional' ? 'secondary' : 'primary'}
            disabled={picked.length === 0 || saving !== null}
            loading={saving === g}
            onClick={() => void save(g)}
            data-testid={`tech-grade-to-${g}`}
          >
            勾选的 {picked.length} 位改成{TECH_GRADE_LABELS[g]}
          </Button>
        ))}
        {error && <span className="text-[13px] text-ember-deep">{error}</span>}
      </div>
    </Notice>
  );
}
