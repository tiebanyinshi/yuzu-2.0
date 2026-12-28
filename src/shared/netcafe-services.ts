// 机位扩展只在隔离门店按项启用。这里的传输对象不含设备钥匙、使用单或来访编号。
import { netcafeIndicator, type NetcafeReport } from './netcafe-monitor';
export const FEATURES = ['service', 'food', 'transfer', 'power'] as const;
export type Feature = (typeof FEATURES)[number];
export type Kind = Exclude<Feature, 'power'>;
export type Stage = 'waiting' | 'accepted' | 'done' | 'cancelled';
export const TITLES = { service: '呼叫服务', food: '机位点餐', transfer: '换机' };
export const STAGES = { waiting: '等候员工确认', accepted: '处理中', done: '已完成', cancelled: '已取消' };
export const SERVICES = ['服务', '设备故障', '清洁'] as const;
export type TicketInfo = { category?: string; tariff?: string; destination?: string };
export type Ticket = { id: number; kind: Kind; status: Stage; details: TicketInfo; createdAt: string };
export type StaffTicket = Ticket & { version: number; code: string; tag: string | null; mine: boolean; locked: boolean; stale: boolean };
export type Choice = { id: number; version: number; code: string };
export type RequestBody = { kind: 'service'; category: (typeof SERVICES)[number] } | { kind: 'transfer'; target: number; version: number } | { kind: 'food' };
export type Offer = { clientKey: string };
export type Selection = { features: Kind[]; targets: Choice[]; recent: Ticket[]; offer: Offer; pending?: boolean };
export type Intent = { body: RequestBody; offer: Offer };
export type Outcome = { id: number; status: Stage };
export type DeskAction = { clientKey: string; id: number; version: number; action: 'accept' | 'finish' | 'cancel' };
export type PowerAction = 'wake' | 'shutdown';
export type PowerRow = Choice & { direction: PowerAction; reason: string; eligible: boolean };
export type PowerRun = { clientKey: string; direction: PowerAction; machines: Pick<Choice, 'id' | 'version'>[] };
export type Desk = { serverTime: string; features: Feature[]; tickets: StaffTicket[]; power: PowerRow[]; history: PowerEvent[]; remindMinutes: number };
export function powerCheck(device: NetcafeReport & { bound: boolean; occupied: boolean; blocked: boolean }, direction: PowerAction, now: number) {
  if (!device.bound) return '未绑定';
  if (device.blocked) return '维护中或有未完成的交接';
  const status = netcafeIndicator(device, device.occupied, now);
  if (status === 'conflict') return '设备身份冲突';
  if (direction === 'wake') {
    if (!device.occupied) return '没有在用单';
    if (status === 'active_offline' && device.lastSeenAt && Date.parse(device.lastSeenAt) <= now && device.lastState === 'locked') return '';
    return '已在线或上次状态不能确认';
  }
  if (device.occupied) return '仍在计时';
  if (status !== 'online' || device.lastState !== 'locked') return '未确认在线且锁屏';
  return '';
}

export type PowerEvent = { id: number; code: string; direction: PowerAction; reason: string; eligible: boolean; createdAt: string };
