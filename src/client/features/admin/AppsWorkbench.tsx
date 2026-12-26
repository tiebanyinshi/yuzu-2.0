// 应用工作台（8.2.42，店主 2026-11-30，docs/V8242_APP_WORKBENCH.md）：WCP 后台里专门放应用的地方，像钉钉、飞书的应用工作台。
// 现在两个应用：柚子饭堂、安保巡场；每个应用一张卡片，「打开」进应用、「设置」直接到它的设置页签。
// 员工在员工小程序的工作台里用这些应用（看菜单、亮饭卡码、巡场扫码）；这里是管理与设置。

import { Link } from 'react-router';
import { ArrowRight, MessagesSquare, Settings2, ShieldCheck, Smartphone, UtensilsCrossed, type LucideIcon } from 'lucide-react';
import { ADMIN_SECTIONS, type AdminSection } from '@shared/admin';
import type { Permission } from '@shared/permissions';
import { useCan } from '../../lib/session';
import { Card } from '../../components/ui';
import { AdminPage, useAdminSections } from './AdminShell';

interface AppCard {
  section: AdminSection;
  icon: LucideIcon;
  tone: string;
  hint: string;
  /** 改设置要的权限：没有的不出「设置」（只能看的进去也只看得到能看的页签，Codex 审查 #89） */
  settingsPerm: Permission;
}

const APPS: readonly AppCard[] = [
  {
    section: 'canteen',
    icon: UtensilsCrossed,
    tone: 'bg-yuzu-soft text-yuzu-deep',
    hint: '今天的用餐、菜单、用餐记录、柚子信箱、饭点提醒',
    settingsPerm: 'canteen.manage',
  },
  {
    section: 'patrol',
    icon: ShieldCheck,
    tone: 'bg-lake-soft text-lake',
    hint: '每天的巡场清单与记录、场所与二维码、巡场间隔',
    settingsPerm: 'patrol.manage',
  },
  {
    section: 'techMobile',
    icon: Smartphone,
    tone: 'bg-pine-soft text-pine',
    hint: '技师账号关联、一人一机与换机审批、预约接钟回执、提成申诉',
    settingsPerm: 'techMobile.manage',
  },
  {
    section: 'csReviews',
    icon: MessagesSquare,
    tone: 'bg-ember-soft text-ember-deep',
    hint: '多部门差评登记联动、实时评查多选责任人与附图、负责人整改回执与应用开关',
    settingsPerm: 'csReview.manage',
  },
];

export function AppsWorkbench() {
  const visible = new Set(useAdminSections());
  const can = useCan();
  return (
    <AdminPage section="apps" description="WCP 的应用都放在这里：打开应用管理日常，点「设置」改这个应用的规则。员工在员工小程序的工作台里使用这些应用。">
      <div className="grid gap-3 sm:grid-cols-2" data-testid="apps-workbench">
        {APPS.map((app) => {
          const s = ADMIN_SECTIONS[app.section];
          const open = visible.has(app.section);
          const Icon = app.icon;
          return (
            <Card key={app.section} className="flex flex-col gap-3 p-4" data-testid={`apps-card-${app.section}`}>
              <div className="flex items-start gap-3">
                <span className={`inline-flex size-11 shrink-0 items-center justify-center rounded-xl ${app.tone}`}>
                  <Icon className="size-6" />
                </span>
                <div className="min-w-0">
                  <p className="text-[16px] font-bold text-ink">{s.label}</p>
                  <p className="mt-0.5 text-[13px] text-ink-3">{app.hint}</p>
                </div>
              </div>
              {open ? (
                <div className="mt-auto flex gap-2">
                  <Link
                    to={s.path}
                    className="tap relative inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-pine px-4 text-[14px] font-semibold text-paper"
                    data-testid={`apps-open-${app.section}`}
                  >
                    打开 <ArrowRight className="size-4" />
                  </Link>
                  {can(app.settingsPerm) && (
                    <Link
                      to={`${s.path}?tab=settings`}
                      className="tap relative inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-line px-4 text-[14px] font-semibold text-ink-2"
                      data-testid={`apps-settings-${app.section}`}
                    >
                      <Settings2 className="size-4" /> 设置
                    </Link>
                  )}
                </div>
              ) : (
                <p className="mt-auto text-[13px] text-ink-3" data-testid={`apps-locked-${app.section}`}>
                  没有这个应用的权限，或应用还没在 ERP 模块里开启
                </p>
              )}
            </Card>
          );
        })}
      </div>
    </AdminPage>
  );
}
