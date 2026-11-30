// 网页 WCP 的入口（8.2.42，店主 2026-11-30「柚子系统的 WCP 点开来就应该直接是后台」，docs/V8242_APP_WORKBENCH.md）：
// /oa 打开直接进 WCP 后台（员工账号、组织架构……应用工作台里第一个能进的分区）；
// 员工个人的 WCP（打卡、排班、审批、工资条……）只在员工小程序里用——没有后台权限的账号在网页上看到这句提示。

import { Navigate } from 'react-router';
import { Smartphone } from 'lucide-react';
import { ADMIN_SECTIONS, visibleBoardSections } from '@shared/admin';
import { useCan, useSession } from '../../lib/session';
import { Card } from '../../components/ui';

export function WcpEntry() {
  const can = useCan();
  const session = useSession();
  const sections = visibleBoardSections('wcp', can, session.erpModules);
  if (sections.length) return <Navigate to={ADMIN_SECTIONS[sections[0]!].path} replace />;
  return (
    <div className="flex min-h-dvh items-center justify-center bg-paper p-4">
      <Card className="max-w-md space-y-3 p-6 text-center" data-testid="wcp-use-miniprogram">
        <span className="mx-auto inline-flex size-12 items-center justify-center rounded-full bg-pine-soft text-pine">
          <Smartphone className="size-6" />
        </span>
        <p className="text-[18px] font-bold text-ink">请在员工小程序里使用 WCP</p>
        <p className="text-[14px] text-ink-2">打卡、排班、审批、工资条、学堂、柚子饭堂、巡场都在微信里的「汤崎 WCP」员工小程序。网页上的 WCP 是管理后台，需要人事开通权限。</p>
      </Card>
    </div>
  );
}
