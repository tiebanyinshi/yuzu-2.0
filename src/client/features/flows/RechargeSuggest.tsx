/**
 * 收银台现场办卡、余额不足去充值时的「至少充多少」（8.3.37 I13，docs/CASHIER_V8326.md 第 27 节）：
 * 按后台「充值当日的储值消费比例」与「当天充值按什么算」、充值后所在档的赠金比例，反推充多少今天的储值够付这一单；
 * 推荐的套餐是充完够付的最便宜那个。只是推荐，可以不采纳、改金额；改了金额照样算出赠多少、今天能用多少、还差多少。
 * 算法在 @shared/spend-quota（minRechargeFor、recommendPlan、tryRecharge），与服务端的额度同一个。
 */
import { formatYuan } from '@shared/money';
import { minRechargeFor, recommendPlan, tryRecharge, type RechargeContext } from '@shared/spend-quota';
import { Button } from '../../components/ui';

export function RechargeSuggest<P extends { id: number; name: string; payAmount: number }>({
  ctx,
  label,
  plans,
  paid,
  limit,
  onAdoptAmount,
  onAdoptPlan,
}: {
  ctx: RechargeContext;
  /** 这一单是什么：「手牌 A8060 这一单」 */
  label: string;
  plans: readonly P[];
  /** 现在填的实收（没填为 null） */
  paid: number | null;
  /** 单笔充值上限（超过要授权，推荐不超过它） */
  limit: number;
  onAdoptAmount: (cents: number) => void;
  onAdoptPlan: (id: number) => void;
}) {
  const min = minRechargeFor(ctx, limit);
  const plan = recommendPlan(ctx, plans);
  const minTry = min ? tryRecharge(ctx, min) : null;
  const now = paid && paid > 0 ? tryRecharge(ctx, paid) : null;
  return (
    <div className="mb-4 rounded-lg border border-pine/30 bg-pine-tint px-4 py-3" data-testid="recharge-suggest">
      <p className="text-[13px] font-bold text-pine">
        {label} <span className="num">{formatYuan(ctx.dueCents)}</span>
      </p>
      {min === 0 ? (
        <p className="mt-1 text-[13px] text-ink-2" data-testid="recharge-suggest-min">
          不用充值：今天的储值已经够付。
        </p>
      ) : min === null ? (
        <p className="mt-1 text-[13px] text-ink-2" data-testid="recharge-suggest-min">
          充到单笔上限 {formatYuan(limit)} 今天的储值也不够付，差的请用别的方式付。
        </p>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <p className="text-[13px] text-ink-2" data-testid="recharge-suggest-min">
            至少充 <b className="num text-ink">{formatYuan(min)}</b>
            {minTry && minTry.bonus > 0 ? `（赠 ${formatYuan(minTry.bonus)}）` : ''}，今天的储值就够付
          </p>
          <Button size="sm" variant="secondary" onClick={() => onAdoptAmount(min)} data-testid="recharge-suggest-adopt">
            按这个金额充
          </Button>
          {plan && (
            <Button size="sm" variant="secondary" onClick={() => onAdoptPlan(plan.id)} data-testid="recharge-suggest-plan">
              选套餐「{plan.name}」{formatYuan(plan.payAmount)}
            </Button>
          )}
        </div>
      )}
      {now && (
        <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="recharge-suggest-now">
          按现在填的 {formatYuan(now.paid)}：赠 {formatYuan(now.bonus)}（{now.bonusBp / 100}%），今天储值最多能用 {formatYuan(now.usable)}
          {now.shortfall > 0 ? `，付这一单还差 ${formatYuan(now.shortfall)}（用别的方式补）` : '，够付这一单'}
        </p>
      )}
      <p className="mt-1 text-[12px] text-ink-4">只是推荐，不采纳也能充；按后台的储值消费比例与「当天充值按什么算」算。</p>
    </div>
  );
}
