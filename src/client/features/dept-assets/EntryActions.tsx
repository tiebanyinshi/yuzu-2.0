// 部门资产页上的申购、入库、盘点三个按钮，和每一行的「申购」（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4、9 节）。
// 盘点接到按位置盘点；入库接到签收、部门入库登记（features/dept-inbound）、初始库存和虚拟资产；申购接到一键申购（features/dept-request）。

import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ChevronRight, ClipboardCheck, PackagePlus, ShoppingCart } from 'lucide-react';
import { useCan, useSession } from '../../lib/session';
import { Dialog } from '../../components/Overlay';
import { Button } from '../../components/ui';

export interface EntryContext {
  dept: { id: number; name: string };
  /** 本部门的人（或店主）：能签收、补录、登记虚拟资产 */
  mine: boolean;
  /** 能盘点：本部门的人、管所有小仓的 */
  canCount: boolean;
  unsigned: number;
}

/** 能不能给这个部门申购：有「提需求」、需求单模块开着；别的部门只有店主和审核需求单的人能替 */
export function useCanRequest(mine: boolean): boolean {
  const can = useCan();
  const session = useSession();
  return can('request.create') && session.erpModules.includes('requests') && (mine || session.staff.role === 'owner' || can('request.review'));
}

/** 某一样东西去申购的地址：进去已经勾好这一样，最低数量也在那一行设 */
export const requestLinkFor = (deptId: number, item: { materialId: number }) => `/erp/dept-request?dept=${deptId}&item=${item.materialId}`;

export function EntryActions({ dept, mine, canCount, unsigned }: EntryContext) {
  const canRequest = useCanRequest(mine);
  const [inbound, setInbound] = useState(false);
  const navigate = useNavigate();
  const go = (to: string) => {
    setInbound(false);
    void navigate(to);
  };
  const here = `/erp/dept-assets?dept=${dept.id}`;
  const ways = [
    { to: `${here}&view=todo`, title: `签收仓库发来的${unsigned ? `（${unsigned} 张）` : ''}`, hint: '对着实物点好数再签收', testId: 'inbound-sign' },
    { to: `/erp/dept-inbound/new/direct?dept=${dept.id}`, title: '供应商直接送到部门的', hint: '点数拍照，库管签字后入库', testId: 'inbound-direct' },
    { to: `/erp/dept-inbound/new/self?dept=${dept.id}`, title: '自己买的', hint: '拍东西和小票，钱照旧走报销', testId: 'inbound-self' },
    { to: `/erp/dept-assets/new/opening?dept=${dept.id}`, title: '早就有、账上没有的', hint: '补录现有数量，要负责人确认', testId: 'dept-new-opening' },
    { to: `${here}&view=virtual`, title: '软件、会员、账号', hint: '登记成虚拟资产，不占库存', testId: 'inbound-virtual' },
    { to: `/erp/dept-inbound?dept=${dept.id}`, title: '看登记过的入库', hint: '等签字的、被退回的都在这里', testId: 'inbound-list-link' },
  ];
  return (
    <div className="flex w-full gap-2 sm:w-auto">
      {canRequest && (
        <Link to={`/erp/dept-request?dept=${dept.id}`} className="flex-1 sm:flex-none" data-testid="dept-request">
          <Button variant="primary" icon={<ShoppingCart className="size-4" />} className="w-full">
            申购
          </Button>
        </Link>
      )}
      {mine && (
        <Button variant="secondary" icon={<PackagePlus className="size-4" />} className="flex-1 sm:flex-none" onClick={() => setInbound(true)} data-testid="dept-inbound">
          入库
        </Button>
      )}
      {canCount && (
        <Link to={`/erp/dept-count?dept=${dept.id}`} className="flex-1 sm:flex-none" data-testid="dept-new-count">
          <Button variant="secondary" icon={<ClipboardCheck className="size-4" />} className="w-full">
            盘点
          </Button>
        </Link>
      )}
      <Dialog open={inbound} onClose={() => setInbound(false)} title="入库" description="东西是怎么来的？">
        <ul className="space-y-2">
          {ways.map((w) => (
            <li key={w.to}>
              <button
                type="button"
                onClick={() => go(w.to)}
                className="flex min-h-14 w-full items-center gap-3 rounded-lg border border-line px-4 py-2.5 text-left hover:border-pine"
                data-testid={w.testId}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-bold">{w.title}</span>
                  <span className="block text-[12.5px] text-ink-3">{w.hint}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-ink-4" />
              </button>
            </li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
