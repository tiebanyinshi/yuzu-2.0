// 收货「一起验收的采购」（#17；8.2.32 R8，docs/V8232_PROCUREMENT.md 第 8 节）：
// 默认只列采购 / 仓库的验收角色（职责有采购经办或物资经办、或外联部岗位；店主账号不算），选项写「姓名（岗位）」；
// 勾「显示全部」列原来的全部名单（在职的采购经办与店主）。
// 已经选了的人即使不在默认名单里也照样列出来（草稿、改单时不丢）。

import { useState } from 'react';
import { useSession } from '../../lib/session';
import { Field, Select } from '../../components/ui';
import { useCoAcceptors } from './queries';

export function CoAcceptorSelect({ value, disabled, enabled, onChange }: { value: number | null; disabled: boolean; enabled: boolean; onChange: (id: number | null) => void }) {
  const session = useSession();
  const list = useCoAcceptors(enabled);
  const [all, setAll] = useState(false);
  const shown = (list.data ?? []).filter((c) => c.id !== session.staff.id && (all || c.receiving || c.id === value));
  return (
    <Field
      label="一起验收的采购（选填）"
      htmlFor="coAcceptor"
      hint="采购不参与库管收货（店主 2026-11-10），仓库自己验收即可；要一起验收的照旧选上"
      aside={
        <label className="flex shrink-0 items-center gap-1 text-[12px] font-semibold whitespace-nowrap text-ink-3">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="co-acceptor-all" />
          显示全部
        </label>
      }
    >
      <Select id="coAcceptor" value={value ?? ''} disabled={disabled} onChange={(e) => onChange(Number(e.target.value) || null)} data-testid="co-acceptor">
        <option value="">不选（仓库自己验收）</option>
        {shown.map((c) => (
          <option key={c.id} value={c.id}>
            {c.displayName}（{c.positionLabel}）
          </option>
        ))}
      </Select>
    </Field>
  );
}
