// 菜品 SKU 表第 3 批 3d（SM11，店主 2026-12-15「只留标准价」）：升级时几档价并成一个售价的菜，菜品管理顶上列一次。
// 有「定价与改价」权限的人看了点「知道了」就不再列（清单只在设置里清空；审计、改价记录照旧留着）。没有这项权限的人只看不能点。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PRICE_TIER_LABELS } from '@shared/catalog';
import type { DishOnePriceNotice as Notice } from '@shared/dishes';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { invalidateDomain } from '../../lib/queryDomains';
import { Button, Notice as Banner } from '../../components/ui';

/** 先列这么多道，多的点「全部 N 道」展开（一家店几十道两档价的菜时不把菜品表挤到下面去） */
const FIRST = 6;

export function DishOnePriceNotice({ notice, canAck }: { notice: Notice; canAck: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? notice.items : notice.items.slice(0, FIRST);
  const ack = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/dining/dishes/one-price-notice/ack');
      await invalidateDomain(qc, 'dishes');
    } catch (e) {
      // 「知道了」重点一次也没关系：服务端已经清空的照样回 ok
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Banner
      tone="info"
      title={`一道菜一个售价：升级时 ${notice.items.length} 道菜只留了一个价`}
      action={
        canAck ? (
          <Button size="sm" className="min-h-11" loading={busy} onClick={() => void ack()} data-testid="dishes-one-price-ack">
            知道了
          </Button>
        ) : undefined
      }
      data-testid="dishes-one-price"
    >
      <p>有标准价的留标准价，没有的留最便宜的一档；以前点过的贵档照当时的价留在账上，以后都按下面的售价收。要改价在这道菜上点「改价」。</p>
      <ul className="mt-1.5 space-y-0.5 text-[13px]">
        {shown.map((i) => (
          <li key={i.id} data-testid={`dishes-one-price-${i.name}`}>
            <b>{i.name}</b> 售价 <span className="num">{formatYuan(i.keptPrice)}</span>
            {i.keptTier !== 'standard' && <span className="text-ink-3">（原来没有标准价，用的是{PRICE_TIER_LABELS[i.keptTier]}价）</span>}
            {i.dropped.length > 0 && <span className="text-ink-3">；去掉了 {i.dropped.map((d) => `${PRICE_TIER_LABELS[d.tier]} ${formatYuan(d.price)}`).join('、')}</span>}
          </li>
        ))}
      </ul>
      {notice.items.length > FIRST && (
        <button type="button" className="mt-1 min-h-11 text-[13px] font-semibold text-pine underline-offset-2 hover:underline" onClick={() => setAll((x) => !x)} data-testid="dishes-one-price-more">
          {all ? '收起' : `全部 ${notice.items.length} 道`}
        </button>
      )}
      {error && <p className="mt-1 text-[13px] font-semibold text-clay">{error}</p>}
    </Banner>
  );
}
