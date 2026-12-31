// 沈阳泰格锁具系统 V4.0 衣柜柜锁桥（店主 2026-12-27，docs/LOCKERS_V8149.md 第 9 节）：
//   按《泰格锁具系统对接文件 V4.0》实现门店局域网柜锁桥，只对接衣柜（含 VIP 柜，不碰鞋柜与消费模式）：
//   · 上游（柚子门店系统，带 Authorization: Bearer <LOCKER_BRIDGE_TOKEN>）：
//       POST /open          { code, zone?, kind?, vipLevel?, cardUid? }         → 泰格 /clothes/setCabinetOpen
//       POST /clothes/mode  { code, mode: 'in' | 'free', zone?, kind?, ... }    → 泰格 /clothes/setCabinetIn | /clothes/setCabinetFree
//       POST /clothes/status { items: LockerClothesMeta[] }                     → 泰格 /clothes/getCabinetStatus
//       POST /clothes/cards  { items: LockerClothesMeta[] }                     → 泰格 /clothes/getCardNumber
//       POST /health        {}                                                  → 泰格 /lidoId 心跳校验
//   · 下游回调（泰格锁具服务器主动推送，仅允许白名单局域网 IP + 校验 lidoId）：
//       POST /sendCabinetStatus                                                 → 筛选衣柜（cabinetSort=1）转发给柚子 /api/lockers/bridge/cabinet-status
//   宽容解析：泰格 Word 文档示例用数字（status: 1），官方 C# DEMO / V6.2.4 实机用字符串（"1"），本桥一律双兼容；
//   所有现场差异项（无分区编号 omitSpaceCode、忽略性别筛选 omitSex、VIP 默认分区号、四位补零长度、自弹锁 qrCode、单柜例外映射表、联调测试柜白名单）均可外部配置。

import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { z } from 'zod';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import type {
  LockerClothesMeta,
  LockerClothesMode,
  LockerModeResult,
  LockerOpenResult,
  LockerRemoteHandStatus,
  LockerRemoteMode,
  LockerRemoteRunStatus,
  LockerRemoteSellStatus,
  LockerRemoteStatus,
} from '@shared/lockers';
import { baseServerOptions, installErrorHandler, installRequestId, sharedKeyMatcher } from '../lib/http-kit';
import { parse } from '../lib/validate';

export interface TaigeCabinetOverride {
  spaceCode?: string;
  serialNumber?: string;
  sex?: '0' | '1';
  cabinetTypeId?: string;
  cabinetTypeName?: string;
}

export interface TaigeMappingConfig {
  /** 纯数字 VIP 柜（如 9058）默认传给泰格的分区号（默认空串 ""，现场如配了 "VIP" 可改配置） */
  vipSpaceCode: string;
  /** 现场泰格数据库全店未填分区编号（c_HandplateSpaceCode=""）时开启：自动剥离 A8060 / D6750 字母前缀，统一传 cabinetSpaceCode="" + 纯数字编号 */
  omitSpaceCode: boolean;
  /** 现场泰格存在个别柜性别录入误差且全店数字柜号全局唯一时开启：传 cabinetSex=""，避免泰格 SQL 按 i_Sex 过滤漏查（单柜 overrides.sex 仍优先） */
  omitSex: boolean;
  /** 柜号数字部分左侧补零位数（泰格 DEMO 用 PadLeft(4, '0')，默认 4） */
  serialPadLength: number;
  /** 自弹锁 / 二维码锁模式：调用 setCabinetIn / setCabinetFree 时把芯片号写入 qrCode 字段（默认 false） */
  passCardUidAsQrCode: boolean;
  /** 远程开锁（setCabinetOpen）时 qrCode 传值（文档用法2："0" 指静脉 / "1" 腕带 / "" 默认） */
  openQrCode: string;
  /** 单柜例外映射表（键为柚子手牌号，如 { "9058": { spaceCode: "VIP", serialNumber: "9058", sex: "1" } }） */
  overrides: Record<string, TaigeCabinetOverride>;
  /** 联调白名单：非空时只允许对白名单内的柜号下发控制命令（防上线前误触其他营业柜） */
  allowedCodes: string[];
}

export const DEFAULT_TAIGE_MAPPING: TaigeMappingConfig = {
  vipSpaceCode: '',
  omitSpaceCode: false,
  omitSex: false,
  serialPadLength: 4,
  passCardUidAsQrCode: false,
  openQrCode: '',
  overrides: {},
  allowedCodes: [],
};

export interface TaigeClothesPayloadItem {
  cabinetTypeName: string;
  cabinetTypeId: string;
  cabinetSpaceCode: string;
  cabinetSerialNumber: string;
  cabinetSex: '' | '0' | '1';
  qrCode: string;
}

export interface TaigeStatusQueryItem {
  cabinetSpaceCode: string;
  cabinetSerialNumber: string;
  cabinetSex: '' | '0' | '1';
  cardNumber: string;
  runStatus: string;
  sellStatus: string;
}

const TAIGE_ERROR_TEXT: Record<string, string> = {
  '1': '泰格商户ID（lidoId）错误',
  '2': '泰格锁具服务器更新数据库失败',
  '3': '泰格控制锁具运行状态失败',
  '4': '泰格获得柜号失败',
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

export function normalizeTaigeCardUid(raw: unknown): string | null {
  const s = str(raw);
  if (!s) return null;
  const cleaned = normalizeCardUid(s);
  if (/^0+$/.test(cleaned)) return null;
  return CARD_UID_PATTERN.test(cleaned) ? cleaned : null;
}

export function parseTaigeRunMode(v: unknown): LockerRemoteMode | null {
  switch (str(v)) {
    case '0':
      return 'free';
    case '1':
      return 'in';
    case '2':
      return 'consumption';
    case '3':
      return 'out';
    default:
      return null;
  }
}

export function parseTaigeRunStatus(v: unknown): LockerRemoteRunStatus | null {
  const s = str(v);
  switch (s) {
    case '0':
      return 'ok';
    case '1':
      return 'comm_fault';
    case '2':
      return 'lock_fault';
    default:
      // 泰格 V6.2.4 CAN 衣柜实机 /clothes/getCabinetStatus 直接透传 i_CommStatus（如 "21" 表示锁具异常），
      // 与其 SendLockStatusToSI 归口口径一致：除 0（正常）、1（通讯故障）外其余正整数故障码均归为 lock_fault
      return /^[1-9]\d*$/.test(s) ? 'lock_fault' : null;
  }
}

export function parseTaigeSellStatus(v: unknown): LockerRemoteSellStatus | null {
  switch (str(v)) {
    case '1':
      return 'unsold';
    case '2':
      return 'sold';
    case '3':
      return 'forbidden';
    default:
      return null;
  }
}

export function parseTaigeHandStatus(v: unknown): LockerRemoteHandStatus | null {
  switch (str(v)) {
    case '0':
      return 'absent';
    case '1':
      return 'present';
    default:
      return null;
  }
}

/**
 * 把柚子手牌/衣柜号映射为泰格 V4.0 接口字段：
 *   · A8060（男普通） → spaceCode="A", serialNumber="8060", sex="1", cabinetTypeId="5"
 *   · 9058（男 VIP）  → spaceCode=vipSpaceCode, serialNumber="9058", sex="1", cabinetTypeId="6"
 *   · D6750（女普通） → spaceCode="D", serialNumber="6750", sex="0", cabinetTypeId="15"
 */
export function resolveTaigeClothesRef(meta: LockerClothesMeta, cfg: Partial<TaigeMappingConfig> = {}, purpose: 'mode' | 'open' | 'query' = 'mode'): TaigeClothesPayloadItem {
  const mapping: TaigeMappingConfig = { ...DEFAULT_TAIGE_MAPPING, ...cfg, overrides: { ...DEFAULT_TAIGE_MAPPING.overrides, ...cfg.overrides } };
  const code = meta.code.trim().toUpperCase();
  const ov = mapping.overrides[code];
  const m = /^([A-Z]{1,2})(\d+)$/.exec(code);
  const defaultSpace = mapping.omitSpaceCode ? '' : m ? m[1]! : meta.kind === 'vip' ? mapping.vipSpaceCode : '';
  const digits = m ? m[2]! : /^\d+$/.test(code) ? code : code;
  const defaultSerial = /^\d+$/.test(digits) && mapping.serialPadLength > 0 ? digits.padStart(mapping.serialPadLength, '0') : digits;
  const logicalSex: '0' | '1' = ov?.sex ?? (meta.zone === 'female' ? '0' : '1');
  const sex: '' | '0' | '1' = ov?.sex ?? (mapping.omitSex ? '' : logicalSex);
  const isVip = meta.kind === 'vip';
  const defaultTypeId = logicalSex === '0' ? (isVip ? '16' : '15') : isVip ? '6' : '5';
  const defaultTypeName = logicalSex === '0' ? (isVip ? '女VIP衣柜' : '女常规衣柜') : isVip ? '男VIP衣柜' : '男常规衣柜';
  const qrCode = purpose === 'open' ? mapping.openQrCode : purpose === 'mode' && mapping.passCardUidAsQrCode ? (meta.cardUid ?? '') : '';
  return {
    cabinetTypeName: ov?.cabinetTypeName ?? defaultTypeName,
    cabinetTypeId: ov?.cabinetTypeId ?? defaultTypeId,
    cabinetSpaceCode: ov?.spaceCode ?? defaultSpace,
    cabinetSerialNumber: ov?.serialNumber ?? defaultSerial,
    cabinetSex: sex,
    qrCode,
  };
}

/** 把泰格回调或查询返回的（分区号 + 四位编号 + 性别）还原成柚子手牌号 */
export function resolveYuzuCodeFromTaige(item: { cabinetSpaceCode?: unknown; cabinetSerialNumber?: unknown; cabinetSex?: unknown }, cfg: Partial<TaigeMappingConfig> = {}): string | null {
  const mapping: TaigeMappingConfig = { ...DEFAULT_TAIGE_MAPPING, ...cfg, overrides: { ...DEFAULT_TAIGE_MAPPING.overrides, ...cfg.overrides } };
  const space = str(item.cabinetSpaceCode).toUpperCase();
  const serial = str(item.cabinetSerialNumber).toUpperCase();
  const sex = str(item.cabinetSex);
  if (!serial) return null;
  for (const [yuzuCode, ov] of Object.entries(mapping.overrides)) {
    const ovSpace = (ov.spaceCode ?? '').toUpperCase();
    const ovSerial = (ov.serialNumber ?? '').toUpperCase();
    if (ovSerial === serial && ovSpace === space && (!ov.sex || !sex || ov.sex === sex)) return yuzuCode.toUpperCase();
  }
  if (!space || (mapping.vipSpaceCode && space === mapping.vipSpaceCode.toUpperCase())) return serial;
  if (serial.startsWith(space)) return serial;
  return `${space}${serial}`;
}

export interface TaigeRawAnswer {
  lidoId?: unknown;
  status?: unknown;
  errorId?: unknown;
  data?: unknown;
}

/** 宽容解析泰格 V4.0 返回体：status 兼容 1 与 "1"，提取标准错误说明与 data 数组 */
export function parseTaigeAnswer(raw: unknown): { ok: boolean; errorId: string; message: string; data: Record<string, unknown>[] } {
  if (typeof raw !== 'object' || raw === null) return { ok: false, errorId: 'INVALID', message: '泰格返回不是 JSON 对象', data: [] };
  const body = raw as TaigeRawAnswer;
  const status = str(body.status);
  const errorId = str(body.errorId);
  const data = Array.isArray(body.data) ? (body.data.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) as Record<string, unknown>[]) : [];
  if (status === '1') return { ok: true, errorId: errorId || '0', message: '泰格已执行', data };
  const msg = TAIGE_ERROR_TEXT[errorId] ?? (errorId ? `泰格返回失败（错误码 ${errorId}）` : `泰格返回失败（status=${status || '空'}）`);
  return { ok: false, errorId: errorId || 'UNKNOWN', message: msg, data };
}

export interface TaigeV4ClientOptions {
  baseUrl: string;
  lidoId: string;
  /** 多网卡或带 VPN/TUN 代理的通用服务器上，可指定绑定门店局域网网卡的本机源 IP 直连泰格服务器 */
  localAddress?: string;
  mapping?: Partial<TaigeMappingConfig>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** 对泰格上游地址中的 URL 用户口令或路径长十六进制中继令牌脱敏，避免启动或错误日志泄露凭据 */
export function redactTaigeUrl(rawUrl: string): string {
  return rawUrl.replace(/\/\/([^/@\s]+)@/g, '//[REDACTED]@').replace(/\/[0-9a-f]{32,128}(?=[/?#\s]|$)/gi, '/[REDACTED]');
}

/**
 * 泰格 V6.2.4 实机（SICommunication.dll 内嵌简易 HTTP/1.0 服务端）用区分大小写的 Hashtable 查找 `"Content-Length"`：
 * Node 原生 fetch（undici）会将请求头全部转为小写 `content-length`，导致泰格读取 0 字节请求体并回空串。
 * 默认直连使用 node:http / node:https 保留 PascalCase 请求头，显式 `Connection: close` 适配 HTTP/1.0，并开启 TCP_NODELAY 消除小包 Nagle 等待。
 */
const TAIGE_BATCH_SIZE = 50;

function postJsonPascalCase(url: string, body: string, timeoutMs: number, localAddress?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const fn = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const ipFamily = localAddress ? isIP(localAddress) : 0;
    let settled = false;
    const finish = (err: Error | null, res?: { status: number; text: string }) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(res!);
    };
    const req = fn(
      parsed,
      {
        method: 'POST',
        ...(localAddress ? { localAddress, ...(ipFamily ? { family: ipFamily } : {}) } : {}),
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(body, 'utf8')),
          Connection: 'close',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => finish(null, { status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', (err) => finish(err));
      },
    );
    req.on('socket', (socket) => {
      socket.setNoDelay(true);
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`泰格接口请求超时（${timeoutMs}ms）`));
    });
    req.on('error', (err) => finish(err));
    req.end(body, 'utf8');
  });
}

/** 泰格 V4.0 衣柜 HTTP 客户端（纯协议封装，只调用 /lidoId 与 /clothes/*） */
export class TaigeV4Client {
  private readonly baseUrl: string;
  private readonly lidoId: string;
  private readonly localAddress: string | undefined;
  private readonly mapping: TaigeMappingConfig;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch | null;
  private readonly allowSet: Set<string> | null;

  constructor(opts: TaigeV4ClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.lidoId = opts.lidoId.trim();
    const cleanedLocal = opts.localAddress?.trim() || undefined;
    if (cleanedLocal && isIP(cleanedLocal) === 0) {
      throw new Error(`localAddress 不是合法的本机 IP 地址：${cleanedLocal}`);
    }
    this.localAddress = cleanedLocal;
    this.mapping = {
      ...DEFAULT_TAIGE_MAPPING,
      ...opts.mapping,
      overrides: { ...DEFAULT_TAIGE_MAPPING.overrides, ...opts.mapping?.overrides },
      allowedCodes: (opts.mapping?.allowedCodes ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean),
    };
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.fetchImpl = opts.fetchImpl ?? null;
    this.allowSet = this.mapping.allowedCodes.length ? new Set(this.mapping.allowedCodes) : null;
  }

  private assertAllowed(code: string): string | null {
    if (!this.allowSet) return null;
    const upper = code.trim().toUpperCase();
    return this.allowSet.has(upper) ? null : `柜 ${upper} 不在本次联调白名单内，已拦截`;
  }

  private async postJson(path: string, payload: unknown): Promise<{ ok: boolean; errorId: string; message: string; data: Record<string, unknown>[] }> {
    const body = JSON.stringify(payload);
    let rawText: string;
    if (this.fetchImpl) {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) throw new Error(`泰格接口 HTTP ${res.status}`);
      rawText = await res.text();
    } else {
      const res = await postJsonPascalCase(`${this.baseUrl}${path}`, body, this.timeoutMs, this.localAddress);
      if (res.status < 200 || res.status >= 300) throw new Error(`泰格接口 HTTP ${res.status}`);
      rawText = res.text;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText.replace(/^\uFEFF/, '').trim());
    } catch {
      throw new Error('泰格接口返回的不是合法 JSON');
    }
    return parseTaigeAnswer(parsed);
  }

  private qs(): string {
    return `?lidoId=${encodeURIComponent(this.lidoId)}`;
  }

  async heartbeat(): Promise<{ ok: boolean; message: string }> {
    const r = await this.postJson('/lidoId', { lidoId: this.lidoId });
    return { ok: r.ok, message: r.ok ? '泰格锁具服务器在线且商户号校验通过' : r.message };
  }

  async setClothesMode(meta: LockerClothesMeta, mode: LockerClothesMode): Promise<LockerModeResult> {
    const blocked = this.assertAllowed(meta.code);
    if (blocked) return { code: meta.code, mode, ok: false, uncertain: false, message: blocked };
    const item = resolveTaigeClothesRef(meta, this.mapping, 'mode');
    const path = mode === 'in' ? `/clothes/setCabinetIn${this.qs()}` : mode === 'consumption' ? `/clothes/setCabinetConsumption${this.qs()}` : `/clothes/setCabinetFree${this.qs()}`;
    const r = await this.postJson(path, { data: [item] });
    const label = mode === 'in' ? '进场解锁' : mode === 'consumption' ? '消费禁开' : '空闲关锁';
    return {
      code: meta.code,
      mode,
      ok: r.ok,
      uncertain: false,
      message: r.ok ? `泰格已设${label}（${item.cabinetSpaceCode}${item.cabinetSerialNumber}）` : r.message,
    };
  }

  async openClothes(meta: LockerClothesMeta): Promise<LockerOpenResult> {
    const blocked = this.assertAllowed(meta.code);
    if (blocked) return { code: meta.code, opened: false, uncertain: false, message: blocked };
    const item = resolveTaigeClothesRef(meta, this.mapping, 'open');
    const r = await this.postJson(`/clothes/setCabinetOpen${this.qs()}`, { data: [item] });
    return {
      code: meta.code,
      opened: r.ok,
      uncertain: false,
      message: r.ok ? `泰格已远程开锁（${item.cabinetSpaceCode}${item.cabinetSerialNumber}）` : r.message,
    };
  }

  private buildBatchMatchers(slice: readonly LockerClothesMeta[]): {
    reqItems: TaigeStatusQueryItem[];
    resolveRowCode: (row: Record<string, unknown>) => string | null;
  } {
    const exactMap = new Map<string, string>();
    const serialMap = new Map<string, string | null>();
    const reqItems: TaigeStatusQueryItem[] = slice.map((m) => {
      const ref = resolveTaigeClothesRef(m, this.mapping, 'query');
      const code = m.code.trim().toUpperCase();
      const sp = ref.cabinetSpaceCode.toUpperCase();
      const sn = ref.cabinetSerialNumber.toUpperCase();
      const sx = ref.cabinetSex;
      exactMap.set(`${sp}|${sn}|${sx}`, code);
      const sk = `${sp}|${sn}`;
      if (!serialMap.has(sk)) serialMap.set(sk, code);
      else if (serialMap.get(sk) !== code) serialMap.set(sk, null);
      return { cabinetSpaceCode: ref.cabinetSpaceCode, cabinetSerialNumber: ref.cabinetSerialNumber, cabinetSex: ref.cabinetSex, cardNumber: '', runStatus: '', sellStatus: '' };
    });
    const resolveRowCode = (row: Record<string, unknown>): string | null => {
      const sp = str(row.cabinetSpaceCode).toUpperCase();
      const sn = str(row.cabinetSerialNumber).toUpperCase();
      const sx = str(row.cabinetSex);
      if (sn) {
        const exact = exactMap.get(`${sp}|${sn}|${sx}`);
        if (exact) return exact;
        const bySerial = serialMap.get(`${sp}|${sn}`);
        if (bySerial) return bySerial;
      }
      return resolveYuzuCodeFromTaige(row, this.mapping);
    };
    return { reqItems, resolveRowCode };
  }

  async getClothesStatus(items: readonly LockerClothesMeta[]): Promise<LockerRemoteStatus[]> {
    if (!items.length) return [];
    const byCode = new Map<string, LockerRemoteStatus>();
    for (let i = 0; i < items.length; i += TAIGE_BATCH_SIZE) {
      const slice = items.slice(i, i + TAIGE_BATCH_SIZE);
      const { reqItems, resolveRowCode } = this.buildBatchMatchers(slice);
      const r = await this.postJson(`/clothes/getCabinetStatus${this.qs()}`, { data: reqItems });
      if (!r.ok) throw new Error(r.message);
      for (const row of r.data) {
        const code = resolveRowCode(row);
        if (!code) continue;
        // 某些泰格固件会在 getCabinetStatus 的 cardNumber 返回两字节编码（第 1 字节运行模式 0-3，第 2 字节手牌状态 0-1）；
        // 长度 >= 4 且符合芯片号格式的才当芯片号，长度 = 2 且纯数字按两字节状态拆解
        const rawCard = str(row.cardNumber);
        let runMode = parseTaigeRunMode(row.runMode);
        let handStatus = parseTaigeHandStatus(row.handStatus);
        let cardUid: string | null = null;
        if (rawCard.length === 2 && /^[0-3][0-1]$/.test(rawCard)) {
          runMode = runMode ?? parseTaigeRunMode(rawCard[0]);
          handStatus = handStatus ?? parseTaigeHandStatus(rawCard[1]);
        } else if (rawCard.length >= 4) {
          cardUid = normalizeTaigeCardUid(rawCard);
        }
        const runStatus = parseTaigeRunStatus(row.runStatus);
        const sellStatus = parseTaigeSellStatus(row.sellStatus);
        // 泰格查无此柜时仍会回 status=1、但 runStatus/sellStatus/runMode 全为空：必须判 known=false，防把未登记柜当正常
        if (runMode === null && runStatus === null && sellStatus === null && handStatus === null && cardUid === null) continue;
        byCode.set(code, {
          code,
          known: true,
          runMode,
          runStatus,
          sellStatus,
          handStatus,
          cardUid,
        });
      }
    }
    return items.map(
      (m) =>
        byCode.get(m.code.toUpperCase()) ?? {
          code: m.code.toUpperCase(),
          known: false,
          runMode: null,
          runStatus: null,
          sellStatus: null,
          handStatus: null,
          cardUid: null,
        },
    );
  }

  async getClothesCardNumbers(items: readonly LockerClothesMeta[]): Promise<Array<{ code: string; cardUid: string | null; known: boolean }>> {
    if (!items.length) return [];
    const byCode = new Map<string, string | null>();
    for (let i = 0; i < items.length; i += TAIGE_BATCH_SIZE) {
      const slice = items.slice(i, i + TAIGE_BATCH_SIZE);
      const { reqItems, resolveRowCode } = this.buildBatchMatchers(slice);
      const r = await this.postJson(`/clothes/getCardNumber${this.qs()}`, { data: reqItems });
      if (!r.ok) throw new Error(r.message);
      for (const row of r.data) {
        const code = resolveRowCode(row);
        if (!code) continue;
        const cardUid = normalizeTaigeCardUid(row.cardNumber);
        const hasStatus = parseTaigeRunStatus(row.runStatus) !== null || parseTaigeSellStatus(row.sellStatus) !== null;
        if (cardUid === null && !hasStatus) continue;
        byCode.set(code, cardUid);
      }
    }
    return items.map((m) => {
      const key = m.code.toUpperCase();
      return { code: key, cardUid: byCode.get(key) ?? null, known: byCode.has(key) };
    });
  }
}

export interface TaigeLockerBridgeOptions {
  host?: string;
  port?: number;
  /** 与柚子服务端 .env LOCKER_BRIDGE_TOKEN 一致的共享密钥（至少 32 位） */
  token: string;
  /** 泰格锁具服务器地址，如 http://192.168.1.50:9001 */
  taigeUrl: string;
  /** 泰格商户编号 lidoId */
  lidoId: string;
  /** 可选：多网卡通用服务器上绑定出站网卡源 IP（如门店局域网网卡 IP，绕过主机 VPN/TUN 默认路由） */
  localAddress?: string;
  /** 可选：柚子服务端地址（如 https://yuzu.example.com），配置后收到泰格 /sendCabinetStatus 推送时实时转发 */
  yuzuUrl?: string;
  /** 可选：允许向本桥推送 /sendCabinetStatus 的泰格服务器来源 IP（默认 127.0.0.1 / ::1 与 taigeUrl 主机） */
  callbackAllowIps?: string[];
  mapping?: Partial<TaigeMappingConfig>;
  timeoutMs?: number;
  logLevel?: string;
  fetchImpl?: typeof fetch;
}

export interface TaigeLockerBridge {
  url: string;
  client: TaigeV4Client;
  close(): Promise<void>;
}

const ClothesMetaBody = z.object({
  code: z.string().trim().min(1).max(32),
  zone: z.enum(['male', 'female', 'child']).default('male'),
  kind: z.enum(['normal', 'vip']).default('normal'),
  vipLevel: z.number().int().nullable().optional(),
  cardUid: z.string().trim().max(64).nullable().optional(),
});
const ModeBody = ClothesMetaBody.extend({ mode: z.enum(['in', 'free', 'consumption']) });
const BatchItemsBody = z.object({ items: z.array(ClothesMetaBody).max(2000).default([]) });

/** 从 JSON 文件读取泰格柜号映射配置（CLI --mapping <file.json> 用） */
export function loadTaigeMappingFile(path: string): Partial<TaigeMappingConfig> {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const schema = z.object({
    vipSpaceCode: z.string().max(16).optional(),
    omitSpaceCode: z.boolean().optional(),
    omitSex: z.boolean().optional(),
    serialPadLength: z.number().int().min(0).max(8).optional(),
    passCardUidAsQrCode: z.boolean().optional(),
    openQrCode: z.string().max(32).optional(),
    allowedCodes: z.array(z.string().trim().min(1).max(32)).max(2000).optional(),
    overrides: z
      .record(
        z.string(),
        z.object({
          spaceCode: z.string().max(16).optional(),
          serialNumber: z.string().max(16).optional(),
          sex: z.enum(['0', '1']).optional(),
          cabinetTypeId: z.string().max(16).optional(),
          cabinetTypeName: z.string().max(32).optional(),
        }),
      )
      .optional(),
  });
  return parse(schema, raw);
}

function normalizeIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/**
 * 启动泰格 V4.0 衣柜柜锁桥（运行在门店 Mac mini 或局域网主机上）。
 * 对柚子开放 /open、/clothes/mode、/clothes/status、/clothes/cards、/health（Bearer 鉴权）；
 * 对门店局域网泰格服务器开放 /sendCabinetStatus（校验 IP 白名单 + lidoId），收到衣柜状态变化时立即转发给柚子。
 */
export async function startTaigeLockerBridge(opts: TaigeLockerBridgeOptions): Promise<TaigeLockerBridge> {
  if (opts.token.length < 32) throw new Error('柜锁桥密钥至少 32 个字符');
  const callbackFetch = opts.fetchImpl ?? fetch;
  const mapping: TaigeMappingConfig = {
    ...DEFAULT_TAIGE_MAPPING,
    ...opts.mapping,
    overrides: { ...DEFAULT_TAIGE_MAPPING.overrides, ...opts.mapping?.overrides },
    allowedCodes: (opts.mapping?.allowedCodes ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean),
  };
  const client = new TaigeV4Client({
    baseUrl: opts.taigeUrl,
    lidoId: opts.lidoId,
    localAddress: opts.localAddress,
    mapping,
    timeoutMs: opts.timeoutMs,
    fetchImpl: opts.fetchImpl,
  });
  const taigeHost = (() => {
    try {
      return new URL(opts.taigeUrl).hostname;
    } catch {
      return '';
    }
  })();
  const allowedCallbackIps = new Set(['127.0.0.1', '::1', ...(taigeHost ? [taigeHost] : []), ...(opts.callbackAllowIps ?? [])].map(normalizeIp));
  const yuzuUrl = opts.yuzuUrl?.replace(/\/+$/, '') ?? null;
  const host = opts.host ?? '127.0.0.1';
  const app = Fastify({ ...baseServerOptions(opts.logLevel ?? 'warn'), bodyLimit: 512 * 1024 });
  installRequestId(app);
  installErrorHandler(app, { busy: () => '泰格柜锁桥忙，请再试一次', internal: '泰格柜锁桥出错了', details: false, dbGuards: false, logLabel: '泰格柜锁桥未处理的错误' });
  const keyOk = sharedKeyMatcher(opts.token);

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    // 容器与通用进程守护（Docker HEALTHCHECK / systemd）只读存活探针：不访问泰格硬件、不返回业务信息，避免无密钥探活刷 401 日志
    if (req.method === 'GET' && path === '/ping') return;
    // 泰格锁服务器主动推送 /sendCabinetStatus 不带 Bearer：单独校验来源 IP（后续 handler 再验 lidoId）
    if (path === '/sendCabinetStatus') {
      const ip = normalizeIp(req.ip);
      if (!allowedCallbackIps.has(ip)) return reply.code(403).send({ lidoId: opts.lidoId, status: 0, errorId: 1, data: [] });
      return;
    }
    const auth = req.headers.authorization;
    if (!keyOk(typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null)) return reply.code(401).send({ ok: false, message: '密钥不对' });
  });

  app.get('/ping', async () => ({ ok: true }));

  app.post('/health', async () => client.heartbeat());

  app.post('/open', async (req) => {
    const meta = parse(ClothesMetaBody, req.body ?? {});
    const r = await client.openClothes(meta);
    return { ok: r.opened, message: r.message };
  });

  app.post('/clothes/mode', async (req) => {
    const body = parse(ModeBody, req.body ?? {});
    return client.setClothesMode(body, body.mode);
  });

  app.post('/clothes/status', async (req) => {
    const { items } = parse(BatchItemsBody, req.body ?? {});
    return { items: await client.getClothesStatus(items) };
  });

  app.post('/clothes/cards', async (req) => {
    const { items } = parse(BatchItemsBody, req.body ?? {});
    return { items: await client.getClothesCardNumbers(items) };
  });

  // 泰格主动推送协议（文档第四节：/sendCabinetStatus）：只处理衣柜（cabinetSort = 1），并转发给柚子
  app.post('/sendCabinetStatus', async (req) => {
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const lidoId = str(body.lidoId);
    const command = str(body.command) || 'A2';
    if (lidoId !== opts.lidoId.trim()) return { lidoId: opts.lidoId, command, status: 0, errorId: 1, data: [] };
    const rawList = Array.isArray(body.data) ? (body.data.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) as Record<string, unknown>[]) : [];
    const items: Array<LockerRemoteStatus & { zone?: 'male' | 'female' }> = [];
    for (const row of rawList) {
      // 0 = 鞋柜，1 = 衣柜；本次只对接衣柜（店主 2026-12-27）
      const sort = str(row.cabinetSort);
      if (sort && sort !== '1') continue;
      const code = resolveYuzuCodeFromTaige(row, mapping);
      if (!code) continue;
      const rawSex = str(row.cabinetSex);
      const zoneHint = mapping.omitSpaceCode && !mapping.omitSex ? (rawSex === '0' ? ('female' as const) : rawSex === '1' ? ('male' as const) : undefined) : undefined;
      items.push({
        code,
        ...(zoneHint ? { zone: zoneHint } : {}),
        known: true,
        runMode: parseTaigeRunMode(row.runMode),
        runStatus: parseTaigeRunStatus(row.runStatus),
        sellStatus: parseTaigeSellStatus(row.sellStatus),
        handStatus: parseTaigeHandStatus(row.handStatus),
        cardUid: null,
      });
    }
    if (yuzuUrl && items.length) {
      try {
        const forwardRes = await callbackFetch(`${yuzuUrl}/api/lockers/bridge/cabinet-status`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.token}` },
          body: JSON.stringify({ command, items }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
        });
        if (!forwardRes.ok) req.log.warn({ status: forwardRes.status }, '泰格状态推送转发柚子返回非 2xx');
      } catch (err) {
        req.log.warn({ err }, '泰格状态推送转发柚子失败');
      }
    }
    return { lidoId: opts.lidoId, command, status: 1, errorId: 0, data: [] };
  });

  await app.listen({ host, port: opts.port ?? 0 });
  const { port } = app.server.address() as AddressInfo;
  return { url: `http://${host}:${port}`, client, close: () => app.close() };
}

export interface MockTaigeCabinetState {
  spaceCode: string;
  serialNumber: string;
  sex: '0' | '1';
  runMode: '0' | '1' | '2' | '3';
  runStatus: '0' | '1' | '2' | '21';
  sellStatus: '1' | '2' | '3';
  handStatus: '0' | '1';
  cardNumber: string;
  openCount: number;
  lastQrCode: string;
}

export interface MockTaigeServer {
  url: string;
  cabinets: Map<string, MockTaigeCabinetState>;
  requests: Array<{ path: string; lidoId: string; body: unknown }>;
  /** 设成非 null 时模拟泰格锁服务器返回错误码（1/2/3/4）或 HTTP 500 */
  failWith: { httpStatus?: number; errorId?: string } | null;
  /** 使用数字还是字符串格式返回 status/errorId（测试双兼容） */
  numericResponse: boolean;
  setCabinet(key: string, patch: Partial<MockTaigeCabinetState>): void;
  close(): Promise<void>;
}

/**
 * 泰格 V4.0 模拟服务端（仅开发与测试使用）：按《锁接口标准 V4.0》监听 /lidoId 与 /clothes/*，
 * 支持验证数字/字符串双格式回包、错误码与实时状态变化。
 */
export async function startMockTaigeServer(opts: { lidoId?: string; host?: string; port?: number; numericResponse?: boolean; strictQuery?: boolean } = {}): Promise<MockTaigeServer> {
  const expectedLido = (opts.lidoId ?? '16').trim();
  const strictQuery = opts.strictQuery ?? false;
  const cabinets = new Map<string, MockTaigeCabinetState>();
  const requests: Array<{ path: string; lidoId: string; body: unknown }> = [];
  const state: { failWith: { httpStatus?: number; errorId?: string } | null; numericResponse: boolean } = {
    failWith: null,
    numericResponse: opts.numericResponse ?? false,
  };
  const keyOf = (space: string, serial: string, sex: string) => `${space.toUpperCase()}|${serial.toUpperCase()}|${sex}`;
  const findExisting = (space: string, serial: string, rawSex: string): MockTaigeCabinetState | undefined => {
    if (rawSex === '0' || rawSex === '1') return cabinets.get(keyOf(space, serial, rawSex));
    const matches = [...cabinets.values()].filter((c) => c.spaceCode === space && c.serialNumber === serial);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const ensure = (row: Record<string, unknown>): MockTaigeCabinetState => {
    const space = str(row.cabinetSpaceCode).toUpperCase();
    const serial = str(row.cabinetSerialNumber).toUpperCase();
    const rawSex = str(row.cabinetSex);
    const hit = findExisting(space, serial, rawSex);
    if (hit) return hit;
    const sex = (rawSex === '0' ? '0' : '1') as '0' | '1';
    const k = keyOf(space, serial, sex);
    const c: MockTaigeCabinetState = { spaceCode: space, serialNumber: serial, sex, runMode: '0', runStatus: '0', sellStatus: '1', handStatus: '0', cardNumber: '', openCount: 0, lastQrCode: '' };
    cabinets.set(k, c);
    return c;
  };
  const answer = (ok: boolean, errorId: string, data: unknown[] = []) =>
    state.numericResponse ? { lidoId: Number(expectedLido) || expectedLido, status: ok ? 1 : 0, errorId: Number(errorId) || 0, data } : { lidoId: expectedLido, status: ok ? '1' : '0', errorId, data };

  const app = Fastify({ ...baseServerOptions('silent'), bodyLimit: 512 * 1024 });
  app.post('/lidoId', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const got = str(body.lidoId);
    requests.push({ path: '/lidoId', lidoId: got, body });
    if (state.failWith?.httpStatus) return reply.code(state.failWith.httpStatus).send({ error: 'mock fail' });
    if (state.failWith?.errorId) return answer(false, state.failWith.errorId);
    return got === expectedLido ? answer(true, '0') : answer(false, '1');
  });

  const handleClothes = async (req: { url: string; query: unknown; body: unknown }, reply: { code: (n: number) => { send: (v: unknown) => unknown } }, action: string) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const got = str(q.lidoId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    requests.push({ path: action, lidoId: got, body });
    if (state.failWith?.httpStatus) return reply.code(state.failWith.httpStatus).send({ error: 'mock fail' });
    if (state.failWith?.errorId) return answer(false, state.failWith.errorId);
    if (got !== expectedLido) return answer(false, '1');
    const list = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
    const out: Record<string, unknown>[] = [];
    for (const row of list) {
      if (action === '/clothes/getCabinetStatus') {
        const space = str(row.cabinetSpaceCode).toUpperCase();
        const serial = str(row.cabinetSerialNumber).toUpperCase();
        const rawSex = str(row.cabinetSex);
        const existing = strictQuery ? findExisting(space, serial, rawSex) : ensure(row);
        if (!existing) {
          out.push({ cabinetSpaceCode: space, cabinetSerialNumber: serial, cabinetSex: rawSex, cardNumber: null, runStatus: '', sellStatus: '' });
          continue;
        }
        out.push({
          cabinetSpaceCode: existing.spaceCode,
          cabinetSerialNumber: existing.serialNumber,
          cabinetSex: rawSex === '' ? '' : existing.sex,
          cardNumber: `${existing.runMode}${existing.handStatus}`,
          runMode: existing.runMode,
          runStatus: existing.runStatus,
          sellStatus: existing.sellStatus,
          handStatus: existing.handStatus,
        });
        continue;
      }
      if (action === '/clothes/getCardNumber') {
        const space = str(row.cabinetSpaceCode).toUpperCase();
        const serial = str(row.cabinetSerialNumber).toUpperCase();
        const rawSex = str(row.cabinetSex);
        const existing = strictQuery ? findExisting(space, serial, rawSex) : ensure(row);
        if (!existing) {
          out.push({ cabinetSpaceCode: space, cabinetSerialNumber: serial, cabinetSex: rawSex, cardNumber: '', runStatus: null, sellStatus: null });
          continue;
        }
        out.push({
          cabinetSpaceCode: existing.spaceCode,
          cabinetSerialNumber: existing.serialNumber,
          cabinetSex: rawSex === '' ? '' : existing.sex,
          cardNumber: existing.cardNumber,
          runStatus: existing.runStatus,
          sellStatus: existing.sellStatus,
        });
        continue;
      }
      const c = ensure(row);
      if (action === '/clothes/setCabinetIn') {
        c.runMode = '1';
        c.sellStatus = '2';
        c.lastQrCode = str(row.qrCode);
        out.push(row);
      } else if (action === '/clothes/setCabinetFree') {
        c.runMode = '0';
        c.sellStatus = '1';
        c.lastQrCode = str(row.qrCode);
        out.push(row);
      } else if (action === '/clothes/setCabinetConsumption') {
        c.runMode = '2';
        c.sellStatus = '2';
        c.lastQrCode = str(row.qrCode);
        out.push(row);
      } else if (action === '/clothes/setCabinetOpen') {
        c.openCount += 1;
        c.lastQrCode = str(row.qrCode);
        out.push(row);
      }
    }
    return answer(true, '0', out);
  };

  for (const path of ['/clothes/setCabinetIn', '/clothes/setCabinetFree', '/clothes/setCabinetConsumption', '/clothes/setCabinetOpen', '/clothes/getCabinetStatus', '/clothes/getCardNumber']) {
    app.post(path, (req, reply) => handleClothes(req, reply, path));
  }

  await app.listen({ host: opts.host ?? '127.0.0.1', port: opts.port ?? 0 });
  const { port } = app.server.address() as AddressInfo;
  return {
    url: `http://${opts.host ?? '127.0.0.1'}:${port}`,
    cabinets,
    requests,
    get failWith() {
      return state.failWith;
    },
    set failWith(v) {
      state.failWith = v;
    },
    get numericResponse() {
      return state.numericResponse;
    },
    set numericResponse(v) {
      state.numericResponse = v;
    },
    setCabinet(key, patch) {
      const m = /^([A-Z]{0,2})(\d+)$/i.exec(key.trim().toUpperCase());
      const space = (patch.spaceCode ?? (m ? m[1]! : '')).toUpperCase();
      const serial = (patch.serialNumber ?? (m ? m[2]!.padStart(4, '0') : key.trim().toUpperCase())).toUpperCase();
      const sex = patch.sex ?? '1';
      const k = keyOf(space, serial, sex);
      const prev = cabinets.get(k) ?? { spaceCode: space, serialNumber: serial, sex, runMode: '0', runStatus: '0', sellStatus: '1', handStatus: '0', cardNumber: '', openCount: 0, lastQrCode: '' };
      cabinets.set(k, { ...prev, ...patch, spaceCode: space, serialNumber: serial, sex });
    },
    close: () => app.close(),
  };
}
