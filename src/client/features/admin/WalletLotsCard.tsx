// 后台「门店基本规则」里的新扣款与退款规则启用日期（docs/WALLET_LOTS.md 第 3 节，CZT12）：只有店主能改，填明天或以后；
// 到了那一天就不能再改、不能停用，所以单独一张卡、单独保存，填日期前要勾选确认。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { addDays } from '@shared/dept-cost';
import { api, errorMessage } from '../../lib/api';
import { qk, useSettings } from '../../lib/queries';
import { useSession } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, Notice, SectionTitle, Skeleton } from '../../components/ui';

export function WalletLotsCard() {
  const settings = useSettings();
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!settings.data) return <Skeleton className="h-40" />;
  const saved = settings.data.walletLotsFrom;
  const started = saved !== null && saved <= session.calendarToday;
  const isOwner = session.staff.role === 'owner';
  const value = draft ?? saved ?? '';
  const tomorrow = addDays(session.calendarToday, 1);
  const tooEarly = value !== '' && value < tomorrow;
  const dirty = value !== (saved ?? '');

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.put('/api/settings', { walletLotsFrom: value || null });
      await qc.invalidateQueries({ queryKey: qk.settings });
      setDraft(null);
      setSure(false);
      toast({ tone: 'success', title: value ? `新规则从 ${value} 起启用` : '启用日期已清空', body: value ? '到那一天以前还能改日期或清空。' : '扣款、退款照现在的规则。' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="p-5" data-testid="wallet-lots-card">
      <SectionTitle aside={started ? <Badge tone="pine">已启用</Badge> : saved ? <Badge tone="yuzu">{saved} 起</Badge> : <Badge tone="neutral">没启用</Badge>}>
        储值按每笔充值分开扣、分开退
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">启用以后，每笔充值的本金和赠金单独记：先充的先花，一笔连本带赠花完再花下一笔；同一笔里怎么扣照上面的扣款顺序。会员的余额不变，只是分开记。</p>
      {started ? (
        <Notice tone="info" title={`${saved} 起已按新规则扣款`}>
          启用以后不能改日期，也不能停用。
        </Notice>
      ) : !isOwner ? (
        <p className="mt-3 text-[13px] text-ink-3">启用日期只有店主能改。</p>
      ) : (
        <div className="mt-4 space-y-3">
          <Notice tone="warning" title="启用以后不能改回，请和财务对好再填">
            原来按比例扣回赠金的退储值不能再用，改成按每笔充值退；超过界限的要财务核对、店主批准。
          </Notice>
          <Field label="启用日期（营业日）" htmlFor="wallet-lots-from" hint="只能填明天或以后；留空就是不启用。到了那一天就不能再改、不能停用">
            <Input
              id="wallet-lots-from"
              type="date"
              fullWidth={false}
              className="num w-44"
              min={tomorrow}
              disabled={saving}
              value={value}
              onChange={(e) => {
                setDraft(e.target.value);
                setSure(false);
              }}
              data-testid="wallet-lots-from"
            />
          </Field>
          {tooEarly && <Notice tone="error" title="启用日期只能填明天或以后" />}
          {dirty && value && !tooEarly && (
            <ConfirmCheck checked={sure} onChange={setSure}>
              我知道 {value} 起新规则生效，到那一天以后不能改回
            </ConfirmCheck>
          )}
          {error && <Notice tone="error" title={error} />}
          <Button variant="primary" loading={saving} disabled={!dirty || tooEarly || (value !== '' && !sure)} onClick={save} data-testid="wallet-lots-save">
            {value ? '保存启用日期' : '清空启用日期'}
          </Button>
        </div>
      )}
    </Card>
  );
}
