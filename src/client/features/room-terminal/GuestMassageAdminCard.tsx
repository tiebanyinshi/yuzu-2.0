// 包房终端管理页（/crm/room-terminals）内嵌卡片：
// 管理「包房按摩 / 休息按摩」双 APK 的两项后台配置：
//   1) 员工固定权限卡（massage_unlock_cards）：支持 USB 读卡器直接刷卡或手输芯片号，绑定/停用，独立于 CQ4 收银快捷授权；
//   2) 系统项目分类映射（guest_massage_config）：分别勾选「包房按摩」与「休息按摩」包含的 item_room_groups 分类、解锁有效期与确认页标价显隐。

import { useCallback, useEffect, useState } from 'react';
import { CreditCard, KeyRound, Save, Trash2 } from 'lucide-react';
import { GUEST_MASSAGE_UNLOCK_TTL_MAX, GUEST_MASSAGE_UNLOCK_TTL_MIN, isRoomOnlyMassageGroup, type GuestMassageAdminView, type GuestMassageConfig } from '@shared/guest-massage';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useCardReader } from '../frontdesk/TagCardInput';
import { formatDateTime } from '../../lib/utils';
import { StaffPicker } from '../../components/StaffPicker';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle } from '../../components/ui';

export function GuestMassageAdminCard() {
  const [data, setData] = useState<GuestMassageAdminView | null>(null);
  const [draft, setDraft] = useState<GuestMassageConfig | null>(null);
  const [staffId, setStaffId] = useState<string>('');
  const [cardUid, setCardUid] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const v = await api.get<GuestMassageAdminView>('/api/guest-massage/admin');
      setData(v);
      setDraft(v.config);
      setStaffId((cur) => cur || (v.staffOptions[0] ? String(v.staffOptions[0].id) : ''));
    } catch {
      // 无权限或未就绪时静默不阻塞包房终端主列表
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 读卡器直刷芯片号到权限卡输入框
  useCardReader(Boolean(data?.canManageCards && !busy), {
    onCard: (uid) => setCardUid(uid),
    onReadError: (text) => setMsg({ tone: 'error', text }),
  });

  if (!data || !draft) return null;

  const groupList = data.groups ?? [];

  const toggleGroupId = (field: 'room' | 'lounge', id: number) => {
    setDraft((cur) => {
      if (!cur) return cur;
      const idField = field === 'room' ? 'roomGroupIds' : 'loungeGroupIds';
      const nameField = field === 'room' ? 'roomGroups' : 'loungeGroups';
      const curIds = cur[idField] ?? [];
      const nextIds = curIds.includes(id) ? curIds.filter((x) => x !== id) : [...curIds, id];
      const byId = new Map(groupList.map((g) => [g.id, g.name]));
      const nextNames = nextIds.map((x) => byId.get(x)).filter((n): n is string => Boolean(n));
      return { ...cur, [idField]: nextIds, [nameField]: nextNames };
    });
  };

  const toggleGroup = (field: 'roomGroups' | 'loungeGroups', groupName: string) => {
    setDraft((cur) => {
      if (!cur) return cur;
      const list = cur[field];
      const next = list.includes(groupName) ? list.filter((x) => x !== groupName) : [...list, groupName];
      return { ...cur, [field]: next };
    });
  };

  const saveConfig = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const v = await api.put<GuestMassageAdminView>('/api/guest-massage/admin/config', draft);
      setData(v);
      setDraft(v.config);
      setMsg({ tone: 'success', text: '对客按摩分类与解锁设置已保存，两个 APK 实时生效' });
    } catch (e) {
      setMsg({ tone: 'error', text: isRejected(e) ? errorMessage(e) : '保存失败，请刷新重试' });
    } finally {
      setBusy(false);
    }
  };

  const bindCard = async () => {
    const sid = Number(staffId);
    if (!Number.isInteger(sid) || sid <= 0 || !cardUid.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const v = await api.post<GuestMassageAdminView>('/api/guest-massage/admin/cards', {
        staffId: sid,
        cardUid: cardUid.trim(),
        label: label.trim(),
      });
      setData(v);
      setCardUid('');
      setLabel('');
      setMsg({ tone: 'success', text: '已绑定员工固定权限卡' });
    } catch (e) {
      setMsg({ tone: 'error', text: isRejected(e) ? errorMessage(e) : '绑定失败，请核对后重试' });
    } finally {
      setBusy(false);
    }
  };

  const revokeCard = async (id: number) => {
    setBusy(true);
    setMsg(null);
    try {
      const v = await api.post<GuestMassageAdminView>(`/api/guest-massage/admin/cards/${id}/revoke`, {});
      setData(v);
      setMsg({ tone: 'success', text: '已停用该权限卡' });
    } catch (e) {
      setMsg({ tone: 'error', text: isRejected(e) ? errorMessage(e) : '停用失败，请刷新重试' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-5 p-4" data-testid="gm-admin-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <SectionTitle>对客按摩双 APK（包房按摩 / 休息按摩）· 权限卡与项目分类</SectionTitle>
          <p className="text-[12.5px] text-ink-3">员工固定权限卡仅用于 APK 下单前二次确认解锁（与收银台已关闭的快捷授权隔离）；项目大类直接联动「按摩项目分类」。</p>
        </div>
        <div className="flex flex-wrap gap-2 text-[12px]">
          <Badge tone="neutral">包房按摩：/guest-massage/room</Badge>
          <Badge tone="neutral">休息按摩：/guest-massage/lounge</Badge>
        </div>
      </div>

      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      {/* 1. 员工固定权限卡 */}
      <div className="space-y-3 rounded-lg border border-line bg-paper/60 p-3.5">
        <div className="flex items-center gap-2 text-[14px] font-semibold">
          <KeyRound className="size-4 text-ink-2" aria-hidden />
          员工固定权限卡（在用 {data.cards.length} 张）
        </div>
        {data.canManageCards && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[200px_1fr_200px_auto] md:items-end">
            <Field label="绑定员工" htmlFor="gm-card-staff">
              <StaffPicker
                id="gm-card-staff"
                value={Number(staffId)}
                people={data.staffOptions.map((s) => ({ id: s.id, name: s.displayName, note: s.roleLabel }))}
                onChange={(id) => setStaffId(String(id))}
                title="选绑定员工"
                testId="gm-card-staff"
              />
            </Field>
            <Field label="权限卡芯片号（可直接刷卡）" htmlFor="gm-card-uid">
              <Input id="gm-card-uid" value={cardUid} onChange={(e) => setCardUid(e.target.value)} placeholder="贴近读卡器刷入或手输 4–32 位字母数字" data-testid="gm-card-uid" />
            </Field>
            <Field label="卡片备注（选填）" htmlFor="gm-card-label">
              <Input id="gm-card-label" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder="如：康美解锁卡1号" />
            </Field>
            <Button
              variant="primary"
              loading={busy}
              disabled={!cardUid.trim() || !staffId}
              icon={<CreditCard className="size-4" aria-hidden />}
              onClick={() => void bindCard()}
              data-testid="gm-card-bind"
            >
              绑定权限卡
            </Button>
          </div>
        )}

        {data.cards.length === 0 ? (
          <p className="text-[13px] text-ink-3">尚未绑定员工固定权限卡。请先为值班服务员绑定卡片，APK 才能解锁下单。</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.cards.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13.5px]">
                <div>
                  <span className="font-semibold text-ink">{c.staffName}</span>
                  <span className="ml-1.5 text-[12px] text-ink-3">{c.staffRoleLabel}</span>
                  <span className="ml-3 rounded bg-paper-2 px-2 py-0.5 font-mono text-[12px] text-ink-2">{c.cardHint}</span>
                  {c.label && <span className="ml-2 text-[12.5px] text-ink-2">· {c.label}</span>}
                  {!c.staffActive && (
                    <Badge tone="ember" className="ml-2">
                      员工已停用
                    </Badge>
                  )}
                  <span className="block text-[12px] text-ink-3">
                    {formatDateTime(c.createdAt)} 由 {c.createdByName} 绑定
                  </span>
                </div>
                {data.canManageCards && (
                  <Button
                    size="sm"
                    variant="dangerOutline"
                    disabled={busy}
                    icon={<Trash2 className="size-3.5" aria-hidden />}
                    onClick={() => void revokeCard(c.id)}
                    data-testid={`gm-card-revoke-${c.id}`}
                  >
                    停用卡片
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 2. 系统项目分类映射与解锁参数 */}
      <div className="space-y-3 rounded-lg border border-line bg-paper/60 p-3.5">
        <div className="text-[14px] font-semibold">系统项目分类归属（按唯一项目分类编号联动，改名不失效；留空按默认规则匹配）</div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-[13px] font-medium text-ink-2">包房按摩 APK（仅列房厅可排房分类；对客展示名可在「项目分类」中自定义）</p>
            <div className="flex flex-wrap gap-2">
              {groupList.length > 0
                ? groupList.map((g) => {
                    const on = (draft.roomGroupIds ?? []).includes(g.id);
                    return (
                      <Button
                        key={`room-${g.id}`}
                        size="sm"
                        variant={on ? 'primary' : 'secondary'}
                        disabled={!data.canEditConfig || busy}
                        onClick={() => toggleGroupId('room', g.id)}
                        data-testid={`gm-room-group-${g.id}`}
                      >
                        {g.name}
                        {g.guestDisplayName ? `（对客：${g.guestDisplayName}）` : ''}
                      </Button>
                    );
                  })
                : data.allGroups.map((g) => {
                    const on = draft.roomGroups.includes(g);
                    return (
                      <Button key={`room-${g}`} size="sm" variant={on ? 'primary' : 'secondary'} disabled={!data.canEditConfig || busy} onClick={() => toggleGroup('roomGroups', g)}>
                        {g}
                      </Button>
                    );
                  })}
            </div>
          </div>
          <div>
            <p className="mb-2 text-[13px] font-medium text-ink-2">休息按摩 APK（对应休息沙发，默认匹配：大堂按摩 / 足浴 / 采耳；包房足浴等包房分类统一归属包房按摩）</p>
            <div className="flex flex-wrap gap-2">
              {groupList.length > 0
                ? groupList
                    .filter((g) => !isRoomOnlyMassageGroup(g.name))
                    .map((g) => {
                      const on = (draft.loungeGroupIds ?? []).includes(g.id);
                      return (
                        <Button
                          key={`lounge-${g.id}`}
                          size="sm"
                          variant={on ? 'primary' : 'secondary'}
                          disabled={!data.canEditConfig || busy}
                          onClick={() => toggleGroupId('lounge', g.id)}
                          data-testid={`gm-lounge-group-${g.id}`}
                        >
                          {g.name}
                          {g.guestDisplayName ? `（对客：${g.guestDisplayName}）` : ''}
                        </Button>
                      );
                    })
                : data.allGroups
                    .filter((g) => !isRoomOnlyMassageGroup(g))
                    .map((g) => {
                      const on = draft.loungeGroups.includes(g);
                      return (
                        <Button key={`lounge-${g}`} size="sm" variant={on ? 'primary' : 'secondary'} disabled={!data.canEditConfig || busy} onClick={() => toggleGroup('loungeGroups', g)}>
                          {g}
                        </Button>
                      );
                    })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-4">
            <Field label={`单次解锁有效时间（${GUEST_MASSAGE_UNLOCK_TTL_MIN}–${GUEST_MASSAGE_UNLOCK_TTL_MAX} 秒）`} htmlFor="gm-unlock-ttl">
              <Input
                id="gm-unlock-ttl"
                type="number"
                min={GUEST_MASSAGE_UNLOCK_TTL_MIN}
                max={GUEST_MASSAGE_UNLOCK_TTL_MAX}
                value={draft.unlockTtlSeconds}
                disabled={!data.canEditConfig || busy}
                onChange={(e) => setDraft({ ...draft, unlockTtlSeconds: Number(e.target.value) || 60 })}
                className="w-32"
              />
            </Field>
            <label className="mt-5 flex cursor-pointer items-center gap-2 text-[13.5px] text-ink-2">
              <input type="checkbox" checked={draft.showPriceOnConfirm} disabled={!data.canEditConfig || busy} onChange={(e) => setDraft({ ...draft, showPriceOnConfirm: e.target.checked })} />
              确认下单页显示参考标价
            </label>
          </div>
          {data.canEditConfig && (
            <Button variant="primary" loading={busy} icon={<Save className="size-4" aria-hidden />} onClick={() => void saveConfig()} data-testid="gm-config-save">
              保存配置
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
