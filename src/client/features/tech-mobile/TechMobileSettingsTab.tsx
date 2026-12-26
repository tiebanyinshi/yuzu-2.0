// WCP 应用工作台 → 技师手机端：应用设置与部门岗位权限说明页签（docs/TECH_MOBILE.md）。

import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import type { TechMobileSettings } from '@shared/tech-mobile';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle } from '../../components/ui';

interface SwitchItem {
  key: keyof TechMobileSettings;
  label: string;
  hint: string;
}

const SWITCH_ITEMS: readonly SwitchItem[] = [
  { key: 'enabled', label: '启用技师手机端', hint: '关闭后，汤崎 OA 员工小程序中的「技师手机端」模块将暂停开放' },
  { key: 'strictDeviceBind', label: '强制一人一机绑定', hint: '开启后，每个 WCP 员工账号同时只能绑定 1 台手机；更换手机必须在小程序提交换机审批' },
  { key: 'showCommission', label: '手机端展示提成明细与规则', hint: '关闭后所有技师手机端均隐藏提成金额、明细和规则（开启时仍按岗位权限控制）' },
  { key: 'allowDecline', label: '允许技师婉拒预约', hint: '开启后技师可在确认接钟前婉拒预约（必填原因并回传钟房重新指派）' },
  { key: 'allowDispute', label: '允许技师提交提成申诉', hint: '技师对结算提成有异议时提交申诉，由保健部负责人或管理员在后台复核' },
  { key: 'notifyOnBooking', label: '预约推送提醒', hint: '钟房录入预约并指定技师后，自动发送站内通知并推送到技师手机端待确认' },
  { key: 'notifyOnDispatch', label: '收派钟实时提醒', hint: '钟房派钟、上钟、下钟、加钟、退钟、叫号时自动向技师发送收派钟提醒' },
  {
    key: 'dispatchAcceptEnabled',
    label: '开房派单占屏接钟与超时改派、倒牌、标红',
    hint: '开启后，康美部开房派单将向已关联员工账号的技师手机端弹出占屏接钟提醒（时限在「技师 → 规则 → 钟房提醒」，默认 5 分钟；未接的轮钟单改派给下一位并倒牌，点钟、扩钟只提醒钟房；接单后默认 10 分钟未在对应包房终端起钟钟房标红并弹窗）。开启前请确认门店员工小程序已升级至 1.19.0 及以上',
  },
];

const PERM_MATRIX = [
  { key: 'techMobile.use', title: '技师手机端使用', defaultPositions: '保健部员工、保健部负责人、总经办、总裁、技术支持部', desc: '查看本人钟单、收派钟提醒、确认/婉拒本人预约单、发起换机审批' },
  { key: 'techMobile.commission', title: '查看本人提成明细', defaultPositions: '保健部员工、保健部负责人、总经办、总裁、技术支持部', desc: '只读查看本人已结算/待结算提成、生效规则与提交提成申诉' },
  { key: 'techMobile.manage', title: '应用工作台管理', defaultPositions: '保健部负责人、总经办、总裁、技术支持部', desc: '配置应用设置、关联技师与 WCP 员工账号、查看全店接钟回执、复核提成申诉' },
  {
    key: 'techMobile.deviceApprove',
    title: '换机审批与设备解绑',
    defaultPositions: '保健部负责人、人力行政部负责人、总经办、总裁、技术支持部',
    desc: '审批员工在小程序提交的换机申请、强制解绑异常设备并踢下线旧会话',
  },
];

export function TechMobileSettingsTab({ settings }: { settings: TechMobileSettings }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<TechMobileSettings>(settings);
  const { busy: saving, submit } = useSubmit((e) => toast({ tone: 'error', title: '保存设置失败', body: errorMessage(e) }));

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const dirty = SWITCH_ITEMS.some((it) => draft[it.key] !== settings[it.key]);

  async function save() {
    await submit(async () => {
      await api.put('/api/admin/tech-mobile/settings', draft);
      toast({ tone: 'success', title: '技师手机端设置已保存' });
      void qc.invalidateQueries({ queryKey: ['tech-mobile'] });
    });
  }

  return (
    <div className="space-y-5" data-testid="tm-settings-tab">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <SectionTitle>应用开关与业务规则</SectionTitle>
            <p className="mt-0.5 text-[12.5px] text-ink-3">保存后立即对全店汤崎 OA 员工小程序生效</p>
          </div>
          <Button variant="primary" disabled={!dirty} loading={saving} onClick={() => void save()} data-testid="tm-settings-save">
            保存设置
          </Button>
        </div>
        <div className="divide-y divide-line">
          {SWITCH_ITEMS.map((item) => (
            <label key={item.key} className="flex cursor-pointer items-start justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-ink">{item.label}</p>
                <p className="mt-0.5 text-[13px] text-ink-3">{item.hint}</p>
              </div>
              <input
                type="checkbox"
                checked={draft[item.key]}
                onChange={(e) => setDraft((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                className="mt-1 size-5 shrink-0 accent-pine"
                data-testid={`tm-switch-${item.key}`}
              />
            </label>
          ))}
        </div>
      </Card>

      <Card className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <SectionTitle>部门归属与岗位权限矩阵</SectionTitle>
            <p className="mt-0.5 text-[12.5px] text-ink-3">门店技师统一归属保健部，权限跟随部门与岗位，可在「岗位权限」中按岗位微调</p>
          </div>
          <Link to="/admin/permissions" className="inline-flex items-center gap-1 text-[13px] font-semibold text-pine hover:underline">
            前往岗位权限配置 <ArrowRight className="size-4" />
          </Link>
        </div>
        <Notice tone="info">
          在汤崎 OA
          员工小程序工作台「功能模块」中，技师手机端默认向「保健部」及高级权限部门（总裁、总经办、技术支持部）与已获授权岗位开放；技师本人只能查看和操作自己的钟单、预约与提成，不可收银、改价或跨人查看。
        </Notice>
        <div className="divide-y divide-line rounded-lg border border-line">
          {PERM_MATRIX.map((p) => (
            <div key={p.key} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-ink">
                  {p.title} <span className="ml-1.5 text-[12px] font-normal text-ink-3">{p.key}</span>
                </p>
                <p className="text-[13px] text-ink-2">{p.desc}</p>
              </div>
              <Badge tone="pine">{p.defaultPositions}</Badge>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
