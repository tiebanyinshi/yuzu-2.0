// 下单人看不看得到价格（店主 2026-12-13「物料价格暂时不让下单人（即部门提需人）和库管能看到」，规则见 shared/request-prices.ts）：
//   · 卡片放在 ERP 设置「采购规则」里：规则开着（默认）时，只能提需求的部门同事、只核库的库管在采购商城与采购需求单上看不到单价、金额；
//     关掉就恢复成所有人都看得到。改要「维护采购规则」（默认只有店主），别人只能看。
//   · 登记收货、库存里的单价保密是另一条（库存的「查看成本」等权限），不归这张卡片管。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PRICE_HIDDEN_TEXT, type RequesterPriceRule } from '@shared/request-prices';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Card, Notice, PendingBadge, Segmented, Skeleton } from '../../components/ui';
import { useRun } from '../inventory/useRun';

const RULE_KEY = ['inv', 'requester-prices'] as const;
const RULE_URL = '/api/inventory/requester-prices';

type Choice = 'hidden' | 'shown';

/** ERP 设置「采购规则」里的卡片：下单人看不看得到价格 */
export function RequesterPriceCard() {
  const can = useCan();
  const editable = can('purchase.rules');
  const qc = useQueryClient();
  const toast = useToast();
  const rule = useQuery({ queryKey: RULE_KEY, queryFn: () => api.get<RequesterPriceRule>(RULE_URL) });
  // 改过还没保存的选择；null = 没改过，照服务端的显示
  const [draft, setDraft] = useState<Choice | null>(null);
  const { run, busy, error, setError } = useRun();

  const data = rule.data;
  if (!data) {
    if (!rule.isError) return <Skeleton className="h-36" />;
    return <LoadFailed title="下单人看不看得到价格的设置没有取回来" onRetry={() => void rule.refetch()} retrying={rule.isFetching} testId="requester-prices-failed" />;
  }

  const saved: Choice = data.hidden ? 'hidden' : 'shown';
  const choice = draft ?? saved;
  const dirty = choice !== saved;
  const save = () =>
    run(async () => {
      const next = await api.put<RequesterPriceRule>(RULE_URL, { hidden: choice === 'hidden' });
      qc.setQueryData(RULE_KEY, next);
      setDraft(null);
      // 商城目录、需求单按新规则重新取（自己这边开着的页面马上跟上；别人下次打开就是新的）
      void qc.invalidateQueries({ queryKey: ['shop'] });
      void qc.invalidateQueries({ queryKey: ['inv'] });
      toast({ tone: 'success', title: next.hidden ? '已保存：下单人看不到价格' : '已保存：下单人看得到价格' });
    });

  return (
    <Card className="space-y-4 p-5" data-testid="requester-prices-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[15px] font-bold">下单人看不看得到价格</h2>
        <PendingBadge title="部门主管看不看得到价、商城报价要不要按便宜到贵排是按推荐先做的，待确认（docs/PENDING_DECISIONS.md ES50）" />
        <span className="text-[12.5px] text-ink-3">{editable ? '改了之后马上生效' : '只能看：改这一条要「维护采购规则」（默认只有店主）'}</span>
        {editable && (
          <Button variant="primary" size="sm" className="ml-auto" loading={busy} disabled={!dirty} onClick={() => void save()} data-testid="requester-prices-save">
            保存
          </Button>
        )}
      </div>
      <p className="text-[13px] leading-relaxed text-ink-2">
        管的是采购商城和采购需求单这两处。选「看不到」时，只能提需求的部门同事、只核库的库管在这两处看不到单价、金额、运费和合计，页面上写「{PRICE_HIDDEN_TEXT}
        」；导出的表里也没有价格列。各家报价仍然按从便宜到贵排好，起订量、主管确认、部门日额度照常按真实价格算。
      </p>
      <p className="text-[13px] leading-relaxed text-ink-2">
        店主，以及有「看成本」「编制与提交采购单」「查看供应商货款与对账」「审核需求单、转采购单」「维护采购规则」「审批中心：审批」其中一项权限的人，一直看得到。想恢复成所有人都看得到，选「看得到」再保存。
      </p>
      {editable ? (
        <Segmented<Choice>
          ariaLabel="下单人看不看得到价格"
          value={choice}
          onChange={(v) => {
            setError(null);
            setDraft(v);
          }}
          options={[
            { value: 'hidden', label: '看不到', disabled: busy },
            { value: 'shown', label: '看得到', disabled: busy },
          ]}
        />
      ) : (
        <p className="text-[13.5px] font-semibold" data-testid="requester-prices-state">
          现在：{data.hidden ? '下单人看不到价格' : '下单人看得到价格'}
        </p>
      )}
      {dirty && <p className="text-[12.5px] text-ink-3">选完记得点「保存」。</p>}
      {error && <Notice tone="error" title={error} />}
    </Card>
  );
}
