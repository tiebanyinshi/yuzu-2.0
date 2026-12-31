/**
 * 收银台带着 resume 过来（顶部「结果待确认」的「去处理」、发卡台按买单）：规矩同旧版收银台。从 CashierDeskPage 搬出来（页面不超过 1500 行，docs/GOVERNANCE.md）。
 *   · 结账：打开手牌以后直接进收款；押金、锁牌外出、换牌、转项、加项目、单项打折：打开手牌，在上面的「结果待确认」里处理；
 *   · 退款单、收银申请：同旧版，打开「结账记录」里的原结账单（c），在那里查回、重提或作废（需求方 2026-12-01：换地址后不再转回旧版）；
 *   · 批准反结账申请回「收银申请」页（同页顶横幅）；发牌、异常登记转去发卡台
 */
import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { FRONTLINE_PATHS } from './frontlinePaths';

export function useCashierDeskResume(o: {
  selectedId: number | null;
  v: { id: number } | null;
  open: boolean;
  /** 打开的这张勾上了没有（useScannedTags 的 opened） */
  ticked: boolean;
  paying: boolean;
  startPay: () => void;
  setRecordsId: (id: number) => void;
}) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const resume = params.get('resume');
  useEffect(() => {
    if (!resume) return;
    if (resume === 'cashier_void_approve') return void navigate('/crm/cashier-requests', { replace: true });
    if (resume === 'checkout_refund' || resume === 'cashier_request') {
      // 没带结账单号的：打开结账记录的列表（0 = 不定位到哪一张）
      o.setRecordsId(Number(params.get('c')) || 0);
      const next = new URLSearchParams(params);
      next.delete('resume');
      next.delete('c');
      setParams(next, { replace: true });
      return;
    }
    if (resume === 'checkin' || resume === 'visit_incident') return void navigate(`${FRONTLINE_PATHS.frontdesk}?${params}`, { replace: true });
    if (o.selectedId && !o.v) return;
    // 账已经在手上（刚在发卡台、左栏看过这张）的，打开的这一拍还没勾上：等它勾上再进收款，不然报「一张手牌都没勾」、去处理也用掉了（同发卡台带来的外出，试营业前排查，2026-12-31）
    if (resume === 'checkout' && o.v && o.open && !o.ticked) return;
    if (resume === 'checkout' && o.v && o.open && !o.paying) o.startPay();
    const next = new URLSearchParams(params);
    next.delete('resume');
    next.delete('c');
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume, o.selectedId, o.v?.id, o.ticked]);
}
