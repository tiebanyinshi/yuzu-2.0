// 断网后只有发牌会自动重提。先查回，只有原记录仍在、结构与接待台一致才允许再发。
// 对不上的旧记录继续保留，可由员工核对。权限、牌状态、授权与票价仍交给服务端最终判断。
import { MAX_CHECKIN_GUESTS, MAX_KIDS_PER_VISIT, TAG_CODE_PATTERN, ZONES } from '@shared/frontdesk';
import { MAX_BOOKED_TECH } from '@shared/frontdesk-v8223';
import type { FrontdeskPendingOp } from './pending';

const CHECKIN_URL = '/api/frontdesk/checkins';
const MAX_AGE_MS = 30 * 60_000;
const guestFields = ['tagCode', 'zone', 'memberId', 'guestLabel', 'ticketTypeId', 'category', 'bookedTechnician', 'boys', 'girls'];
const bookings = ['joinVisitId', 'groupBookingId', 'leaderReturnBookingId'];
const grants = ['vipGrantId', 'ticketGrantId', 'riskGrantId'];
const fields = ['clientKey', 'guests', ...bookings, ...grants];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const kids = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_KIDS_PER_VISIT);
const text = (v: unknown, n: number) => v === undefined || (typeof v === 'string' && v.trim().length <= n);

function knownFields(v: unknown, allowed: string[]): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => allowed.includes(k));
}

export function checkinRetry(op: FrontdeskPendingOp) {
  const { key, body, tagCodes } = op;
  const age = Date.now() - Date.parse(op.createdAt);
  if (op.type !== 'checkin' || op.autoRejected || op.url !== CHECKIN_URL || op.visitId !== null || !Number.isFinite(age) || age < 0 || age > MAX_AGE_MS) return null;
  if (!uuid.test(key) || !knownFields(body, fields) || body.clientKey !== key || !Array.isArray(body.guests) || !Array.isArray(tagCodes)) return null;
  if (!tagCodes.length || tagCodes.length > MAX_CHECKIN_GUESTS || tagCodes.length !== body.guests.length) return null;
  if (bookings.some((k) => body[k] != null && !id(body[k]))) return null;
  if (grants.some((k) => body[k] != null && (typeof body[k] !== 'string' || !uuid.test(body[k])))) return null;
  for (const [i, guest] of body.guests.entries()) {
    if (!knownFields(guest, guestFields)) return null;
    if (typeof guest.tagCode !== 'string' || guest.tagCode !== tagCodes[i] || !TAG_CODE_PATTERN.test(guest.tagCode) || !ZONES.some((z) => z === guest.zone)) return null;
    if ((guest.memberId != null && !id(guest.memberId)) || (guest.ticketTypeId !== undefined && !id(guest.ticketTypeId))) return null;
    if (!text(guest.guestLabel, 16) || !text(guest.category, 8) || !text(guest.bookedTechnician, MAX_BOOKED_TECH) || !kids(guest.boys) || !kids(guest.girls)) return null;
  }
  return { url: CHECKIN_URL, body };
}
