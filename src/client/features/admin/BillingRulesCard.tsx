// 手牌结账的服务费与自动抹零（门店需求 1205-00「服务费 10%：全场消费加 10%」、1205-18「后台加抹零配置，开启后所有账单自动抹零」）：
// 存在前台规则里（frontdesk_rules.serviceFeeBp / roundOff），只改这两项（服务端在规则锁里合并）。默认不收、不抹，待店主确认。
// 下面接着列「不收服务费的项目」（2026-12-18，FJ56，ServiceFeeExemptPanel）：菜和别的项目都能加，另存、不跟这里的保存按钮。
import { useEffect, useState } from 'react';
import type { FrontdeskRules } from '@shared/frontdesk';
import { ROUND_OFF_LABELS, ROUND_OFF_MODES, type RoundOffMode } from '@shared/frontdesk-billing';
import { MAX_SERVICE_FEE_BP } from '@shared/table-charges';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Field, Input, Notice, PendingBadge, SectionTitle, Select } from '../../components/ui';
import { ServiceFeeExemptPanel } from './ServiceFeeExemptPanel';

/** 「10」「12.5」→ 万分之几；空着 = 0（不收）；不是 0–30 之间、最多两位小数的数为 null */
function parsePercent(text: string): number | null {
  const t = text.trim();
  if (t === '') return 0;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) return null;
  const bp = Math.round(Number(t) * 100);
  return bp <= MAX_SERVICE_FEE_BP ? bp : null;
}

export function BillingRulesCard({ rules, onSaved }: { rules: FrontdeskRules | undefined; onSaved: () => void }) {
  const [fee, setFee] = useState('');
  const [mode, setMode] = useState<RoundOffMode>('none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!rules) return;
    setFee(rules.serviceFeeBp ? String(rules.serviceFeeBp / 100) : '');
    setMode(rules.roundOff ?? 'none');
  }, [rules]);

  const bp = parsePercent(fee);
  const problem = bp === null ? `服务费填 0–${MAX_SERVICE_FEE_BP / 100} 之间的数（10 = 10%），不收就空着` : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put('/api/frontdesk/rules', { serviceFeeBp: bp, roundOff: mode });
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5" data-testid="billing-rules">
      <SectionTitle>
        <span className="flex items-center gap-1.5">
          手牌结账：服务费与自动抹零 <PendingBadge title="门店需求 1205-00、1205-18：默认不收服务费、不抹零，比例与抹到哪一档待店主确认" />
        </span>
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        服务费：每位客人结账时按这次的消费（项目、门票、房费，扣掉单项打折；丢牌赔偿和下面「不收服务费的项目」不算）加一行「服务费」，小票、预结单、结账单上都看得到；会员折扣、券、次卡不打在服务费上。桌台结账照旧用桌台自己的比例，「不收服务费的项目」一样不算。
      </p>
      <p className="mt-1 text-[12.5px] text-ink-3">
        自动抹零：扣掉会员折扣、券、团购券、优惠以后，要收的钱按选的档去掉零头，自动记成一笔优惠（自动抹零），不用授权，日结、报表算在优惠里；不到一档的小额账单不抹。
      </p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <Field label="服务费（%）" hint={bp ? `每位客人加收消费的 ${bp / 100}%，四舍五入到分` : '空着 = 不收服务费'}>
          <Input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="decimal" className="num" placeholder="不收" aria-label="服务费比例" data-testid="rules-service-fee" />
        </Field>
        <Field label="自动抹零" hint="例：应收 ¥128.56，抹掉角和分收 ¥128">
          <Select value={mode} onChange={(e) => setMode(e.target.value as RoundOffMode)} aria-label="自动抹零" data-testid="rules-round-off">
            {ROUND_OFF_MODES.map((m) => (
              <option key={m} value={m}>
                {ROUND_OFF_LABELS[m]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={!rules || !!problem} loading={busy} onClick={save} data-testid="billing-rules-save">
          保存服务费与抹零
        </Button>
        {problem && <span className="text-[13px] text-clay">{problem}</span>}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <ServiceFeeExemptPanel />
    </Card>
  );
}
