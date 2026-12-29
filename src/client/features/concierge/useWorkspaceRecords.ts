import { balanceGroupOf, uniqueMembers } from './NativeIntegration';
import { storeToday } from '../../lib/storeTime';
import { displayTimeZone } from '../../lib/utils';

import { useMemo } from 'react';
import type { WorkspaceData, Member, Balance } from './types';
import { dayKey } from './WorkspaceParts';

export function useWorkspaceRecords(data: WorkspaceData) {
  const manager = data.user.role === 'manager';
  const today = storeToday();
  const visits = data.visits || [];
  const tasks = data.tasks || [];
  const receipts = data.receipts || [];
  const audits = data.audits || [];
  const memberMap = useMemo(() => new Map(data.members.map((m) => [m.id, m])), [data.members]);
  const balances = useMemo(() => {
    const m = new Map<string, Balance>();
    for (const b of data.balances) if (!m.has(b.memberId)) m.set(b.memberId, b);
    return m;
  }, [data.balances]);

  const staffNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const t of data.team) if (!names.has(t.id)) names.set(t.id, t.name);
    return names;
  }, [data.team]);
  const staff = (id: string) => staffNames.get(id) || '待分配';
  const memberName = (id: string) => memberMap.get(id)?.name || '待匹配会员';
  const balanceGroup = (m: Member) => balanceGroupOf(m, balances.get(m.id));

  const servedMembers = useMemo(() => uniqueMembers(data.members), [data.members]);
  const lowMembers = useMemo(() => servedMembers.filter((m) => balanceGroupOf(m, balances.get(m.id)) === 'low'), [servedMembers, balances]);
  const zone = displayTimeZone(); // dayKey 由会话中的门店时区决定。
  const todayAppointments = useMemo(
    () => data.appointments.filter((a) => dayKey(a.startAt) === today && a.status !== '已取消').sort((a, b) => a.startAt.localeCompare(b.startAt)),
    [data.appointments, today, zone],
  );
  const openTasks = useMemo(() => tasks.filter((t) => t.status !== '已完成'), [tasks]);
  const mine = openTasks.filter((t) => t.assigneeId === data.user.id);
  const overdue = openTasks.filter((t) => t.dueAt && new Date(t.dueAt).getTime() < Date.now());

  const teamPeople = useMemo(() => data.team.map((t) => ({ id: Number(t.id), name: t.name })), [data.team]);
  return {
    data,
    manager,
    today,
    visits,
    tasks,
    receipts,
    audits,
    memberMap,
    balances,
    staff,
    memberName,
    balanceGroup,
    servedMembers,
    lowMembers,
    todayAppointments,
    openTasks,
    mine,
    overdue,
    teamPeople,
  };
}
export type WorkspaceRecords = ReturnType<typeof useWorkspaceRecords>;
