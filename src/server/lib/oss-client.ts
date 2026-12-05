// 附件存到库外 S5（QM14，docs/BLOB_OFFLOAD.md 第 4.9 节）：异地加密副本对象存储客户端（零第三方依赖）。
//   · 只暴露 head / putImmutable / getToFile —— 接口层不提供 delete 与覆盖写，与「只写不删不覆盖」最小权限 RAM 策略一致；
//   · AliyunOssOffsiteStore：严格实现阿里云 OSS V4 签名（OSS4-HMAC-SHA256，对照 aliyun/alibabacloud-oss-go-sdk-v2/oss/signer/v4.go），
//     PUT 请求强制带 x-oss-forbid-overwrite: true 与 Content-MD5；
//     兼容「极致最小权限仅 oss:PutObject（无 oss:GetObject）」子账号：HEAD 返回 403 时返回 'unknown'，由 PUT + 409 FileAlreadyExists 保证不覆盖；
//   · SSRF / 网络白名单防护：正式/试用环境强制 https:// 且禁止重定向（redirect: 'error'）；自定义 http:// 端点仅允许开发/测试指向本机环回；
//   · SimOffsiteStore：本地目录模拟后端（支持故障注入 unavailable / forbidHead / corruptOnGet），供单元测试、集成测试与演示演练使用。

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, mkdir, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const REGION_RE = /^[a-z0-9-]{3,32}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]{1,160}$/;
const DEFAULT_TIMEOUT_MS = 120_000;
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

export type OffsiteHeadResult = { status: 'exists'; size: number; etag?: string } | { status: 'missing' } | { status: 'unknown' };

export interface OffsitePutOptions {
  size: number;
  contentMd5Base64?: string;
  contentType?: string;
}

export interface OffsiteObjectStore {
  readonly kind: 'oss' | 'sim';
  /** 脱敏后的目标描述（绝不含密钥） */
  readonly targetLabel: string;
  /** 规范化的无密钥目标唯一标识（用于按目标隔离本地上传状态标记；切换桶、地域、端点或前缀时自动失效） */
  readonly targetId: string;
  /** 查远端对象是否存在；纯 PutObject 只写子账号无 HeadObject 权限时返回 status: 'unknown' */
  head(remoteKey: string): Promise<OffsiteHeadResult>;
  /** 不可变上传（禁止覆盖）：已存在返回 'already_exists'，新上传返回 'uploaded' */
  putImmutable(remoteKey: string, filePath: string, opts: OffsitePutOptions): Promise<'uploaded' | 'already_exists'>;
  /** 流式下载远端对象到本地文件（临时文件原子改名）；不存在返回 found: false */
  getToFile(remoteKey: string, destPath: string): Promise<{ found: true; size: number } | { found: false }>;
}

/** 校验并规范化远端相对 key（防路径穿越、空段、反斜杠、控制字符） */
export function normalizeRemoteKey(raw: string): string {
  const trimmed = raw.replace(/^\/+/, '');
  if (!trimmed || trimmed.includes('\\') || trimmed.endsWith('/')) {
    throw new Error(`非法的异地对象路径：${raw}`);
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !SAFE_SEGMENT_RE.test(seg)) {
      throw new Error(`非法的异地对象路径段：${raw}`);
    }
  }
  return segments.join('/');
}

/** 规范化 OSS 前缀（空串或以 `/` 结尾的安全相对路径） */
export function normalizeOssPrefix(raw: string | undefined): string {
  const cleaned = (raw ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleaned) return '';
  return `${normalizeRemoteKey(cleaned)}/`;
}

/** 规范化阿里云 OSS 地域标识（如 oss-cn-shenzhen → cn-shenzhen） */
export function normalizeOssRegion(raw: string): string {
  const r = raw.trim().toLowerCase().replace(/^oss-/, '');
  if (!REGION_RE.test(r)) throw new Error(`OSS_REGION 格式无效：${raw}（示例：cn-shenzhen）`);
  return r;
}

/** RFC 3986 路径转义（与 aliyun oss go sdk v2 escapePath 保持一致） */
function escapeOssPath(path: string): string {
  let out = '';
  const bytes = Buffer.from(path, 'utf8');
  for (const b of bytes) {
    const unreserved = (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39) || b === 0x2d || b === 0x2e || b === 0x5f || b === 0x7e || b === 0x2f;
    out += unreserved ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

function isDefaultSignedHeader(lowName: string): boolean {
  return lowName.startsWith('x-oss-') || lowName === 'content-type' || lowName === 'content-md5';
}

function formatOssDate(now: Date): { iso8601: string; dateStamp: string; rfc1123: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = now.getUTCFullYear();
  const m = pad(now.getUTCMonth() + 1);
  const d = pad(now.getUTCDate());
  const hh = pad(now.getUTCHours());
  const mm = pad(now.getUTCMinutes());
  const ss = pad(now.getUTCSeconds());
  return {
    dateStamp: `${y}${m}${d}`,
    iso8601: `${y}${m}${d}T${hh}${mm}${ss}Z`,
    rfc1123: now.toUTCString(),
  };
}

export interface OssV4SignInput {
  method: 'HEAD' | 'PUT' | 'GET';
  bucket: string;
  objectKey: string;
  region: string;
  accessKeyId: string;
  accessKeySecret: string;
  securityToken?: string;
  headers?: Record<string, string>;
  additionalHeaders?: readonly string[];
  now?: Date;
}

export interface OssV4SignResult {
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
  authorization: string;
}

/** 计算阿里云 OSS V4 签名（OSS4-HMAC-SHA256）并返回最终请求头 */
export function signOssV4(input: OssV4SignInput): OssV4SignResult {
  const region = normalizeOssRegion(input.region);
  const key = normalizeRemoteKey(input.objectKey);
  const { iso8601, dateStamp, rfc1123 } = formatOssDate(input.now ?? new Date());

  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    merged[k.toLowerCase()] = v.trim();
  }
  merged['date'] = rfc1123;
  merged['x-oss-date'] = iso8601;
  merged['x-oss-content-sha256'] = merged['x-oss-content-sha256'] || UNSIGNED_PAYLOAD;
  if (input.securityToken) merged['x-oss-security-token'] = input.securityToken.trim();

  const extraNames = [...new Set((input.additionalHeaders ?? []).map((h) => h.toLowerCase()).filter((h) => !isDefaultSignedHeader(h) && Boolean(merged[h])))].sort();
  const extraSet = new Set(extraNames);

  const signedNames = Object.keys(merged)
    .filter((k) => isDefaultSignedHeader(k) || extraSet.has(k))
    .sort();
  const canonicalHeaders = signedNames.map((k) => `${k}:${merged[k]!}\n`).join('');
  const canonicalAdditional = extraNames.join(';');
  const canonicalUri = escapeOssPath(`/${input.bucket}/${key}`);
  const hashPayload = merged['x-oss-content-sha256']!;

  const canonicalRequest = `${input.method}\n${canonicalUri}\n\n${canonicalHeaders}\n${canonicalAdditional}\n${hashPayload}`;
  const scope = `${dateStamp}/${region}/oss/aliyun_v4_request`;
  const canonicalHash = createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');
  const stringToSign = `OSS4-HMAC-SHA256\n${iso8601}\n${scope}\n${canonicalHash}`;

  const kDate = createHmac('sha256', `aliyun_v4${input.accessKeySecret}`).update(dateStamp, 'utf8').digest();
  const kRegion = createHmac('sha256', kDate).update(region, 'utf8').digest();
  const kService = createHmac('sha256', kRegion).update('oss', 'utf8').digest();
  const kSigning = createHmac('sha256', kService).update('aliyun_v4_request', 'utf8').digest();
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    extraNames.length > 0
      ? `OSS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope},AdditionalHeaders=${canonicalAdditional},Signature=${signature}`
      : `OSS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope},Signature=${signature}`;

  merged['authorization'] = authorization;
  return { headers: merged, canonicalRequest, stringToSign, signature, authorization };
}

export interface AliyunOssOptions {
  bucket: string;
  region: string;
  prefix?: string;
  accessKeyId: string;
  accessKeySecret: string;
  securityToken?: string;
  /** 可选自定义端点：正式/试用环境强制 https:// 且禁止内网地址；http://127.0.0.1 仅允许 allowInsecureLocal=true（开发/测试） */
  endpoint?: string;
  allowInsecureLocal?: boolean;
  timeoutMs?: number;
}

const OSS_PUBLIC_HOST_RE = /^(?:[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.)?oss-[a-z0-9-]{3,32}\.aliyuncs\.com$/;

/** 校验并构造 OSS 基础 URL（网络白名单与 SSRF 守卫） */
export function resolveOssBaseUrl(opts: Pick<AliyunOssOptions, 'bucket' | 'region' | 'endpoint' | 'allowInsecureLocal'>): { baseUrl: string; pathStyle: boolean; host: string } {
  const bucket = opts.bucket.trim().toLowerCase();
  if (!BUCKET_RE.test(bucket)) throw new Error(`OSS Bucket 名称无效：${opts.bucket}`);
  const region = normalizeOssRegion(opts.region);
  const rawEp = opts.endpoint?.trim();
  if (!rawEp) {
    const host = `${bucket}.oss-${region}.aliyuncs.com`;
    return { baseUrl: `https://${host}`, pathStyle: false, host };
  }
  let u: URL;
  try {
    u = new URL(rawEp);
  } catch {
    throw new Error(`BLOB_OSS_ENDPOINT 不是合法 URL：${rawEp}`);
  }
  if (u.username || u.password || u.search || u.hash) {
    throw new Error('BLOB_OSS_ENDPOINT 不允许包含账号密码、查询参数或片段');
  }
  if (u.protocol === 'http:') {
    const isLoopback = u.hostname.toLowerCase() === '127.0.0.1' || u.hostname.toLowerCase() === 'localhost' || u.hostname.toLowerCase() === '[::1]';
    if (!opts.allowInsecureLocal || !isLoopback) {
      throw new Error('正式/试用环境只允许使用 https:// 的阿里云 OSS 地址（http:// 仅限开发/测试本机模拟）');
    }
    return { baseUrl: u.origin, pathStyle: true, host: u.host };
  }
  if (u.protocol !== 'https:') {
    throw new Error('BLOB_OSS_ENDPOINT 协议必须是 https://');
  }
  const lowHost = u.hostname.toLowerCase();
  if (lowHost.includes('-internal.')) {
    throw new Error('门店 Mac mini 走公网访问 OSS，请勿填写 -internal 内网地址');
  }
  if (!opts.allowInsecureLocal && !OSS_PUBLIC_HOST_RE.test(lowHost)) {
    throw new Error(`OSS 地址不在白名单（*.oss-<region>.aliyuncs.com）：${u.hostname}`);
  }
  const hasBucketHost = lowHost.startsWith(`${bucket}.`);
  return { baseUrl: u.origin, pathStyle: !hasBucketHost, host: u.host };
}

/** 阿里云私有 OSS 异地副本客户端（只写不删不覆盖） */
export class AliyunOssOffsiteStore implements OffsiteObjectStore {
  readonly kind = 'oss' as const;
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
  readonly targetLabel: string;
  readonly targetId: string;
  private readonly accessKeyId: string;
  private readonly accessKeySecret: string;
  private readonly securityToken?: string;
  private readonly baseUrl: string;
  private readonly pathStyle: boolean;
  private readonly timeoutMs: number;

  constructor(opts: AliyunOssOptions) {
    this.bucket = opts.bucket.trim().toLowerCase();
    this.region = normalizeOssRegion(opts.region);
    this.prefix = normalizeOssPrefix(opts.prefix);
    if (!opts.accessKeyId.trim() || !opts.accessKeySecret.trim()) {
      throw new Error('缺少 OSS 访问凭据（BLOB_OSS_ACCESS_KEY_ID / BLOB_OSS_ACCESS_KEY_SECRET）');
    }
    this.accessKeyId = opts.accessKeyId.trim();
    this.accessKeySecret = opts.accessKeySecret.trim();
    this.securityToken = opts.securityToken?.trim() || undefined;
    const ep = resolveOssBaseUrl(opts);
    this.baseUrl = ep.baseUrl;
    this.pathStyle = ep.pathStyle;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.targetLabel = `oss://${this.bucket}/${this.prefix}`;
    this.targetId = JSON.stringify({
      kind: 'oss',
      baseUrl: this.baseUrl,
      region: this.region,
      bucket: this.bucket,
      prefix: this.prefix,
    });
  }

  private fullKey(remoteKey: string): string {
    return `${this.prefix}${normalizeRemoteKey(remoteKey)}`;
  }

  private requestUrl(objectKey: string): string {
    const encoded = escapeOssPath(objectKey);
    return this.pathStyle ? `${this.baseUrl}/${this.bucket}/${encoded}` : `${this.baseUrl}/${encoded}`;
  }

  async head(remoteKey: string): Promise<OffsiteHeadResult> {
    const objectKey = this.fullKey(remoteKey);
    const signed = signOssV4({
      method: 'HEAD',
      bucket: this.bucket,
      objectKey,
      region: this.region,
      accessKeyId: this.accessKeyId,
      accessKeySecret: this.accessKeySecret,
      securityToken: this.securityToken,
    });
    const res = await fetch(this.requestUrl(objectKey), {
      method: 'HEAD',
      headers: signed.headers,
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 200) {
      const size = Number(res.headers.get('content-length') ?? '0');
      const etag = res.headers.get('etag')?.replace(/^"|"$/g, '') || undefined;
      return { status: 'exists', size: Number.isFinite(size) ? size : 0, etag };
    }
    if (res.status === 404) return { status: 'missing' };
    // 纯 PutObject 最小权限子账号无 HeadObject/GetObject 权限时会返回 403，降级交由 PUT + x-oss-forbid-overwrite 判重
    if (res.status === 403) return { status: 'unknown' };
    throw new Error(`OSS HEAD ${objectKey} 失败（HTTP ${res.status}）`);
  }

  async putImmutable(remoteKey: string, filePath: string, opts: OffsitePutOptions): Promise<'uploaded' | 'already_exists'> {
    const objectKey = this.fullKey(remoteKey);
    const extra: Record<string, string> = {
      'content-type': opts.contentType ?? 'application/octet-stream',
      'content-length': String(opts.size),
      'x-oss-forbid-overwrite': 'true',
    };
    if (opts.contentMd5Base64) extra['content-md5'] = opts.contentMd5Base64;
    const signed = signOssV4({
      method: 'PUT',
      bucket: this.bucket,
      objectKey,
      region: this.region,
      accessKeyId: this.accessKeyId,
      accessKeySecret: this.accessKeySecret,
      securityToken: this.securityToken,
      headers: extra,
    });
    const stream = createReadStream(filePath);
    const res = await fetch(this.requestUrl(objectKey), {
      method: 'PUT',
      headers: signed.headers,
      body: Readable.toWeb(stream) as unknown as BodyInit,
      // Node fetch 流式请求体必须声明 duplex: 'half'
      duplex: 'half',
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    } as RequestInit);
    const text = await res.text().catch(() => '');
    if (res.status === 200 || res.status === 201) return 'uploaded';
    if (res.status === 409 && (!text || text.includes('FileAlreadyExists'))) return 'already_exists';
    const brief = text.replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`OSS PUT ${objectKey} 失败（HTTP ${res.status}${brief ? `：${brief}` : ''}）`);
  }

  async getToFile(remoteKey: string, destPath: string): Promise<{ found: true; size: number } | { found: false }> {
    const objectKey = this.fullKey(remoteKey);
    const signed = signOssV4({
      method: 'GET',
      bucket: this.bucket,
      objectKey,
      region: this.region,
      accessKeyId: this.accessKeyId,
      accessKeySecret: this.accessKeySecret,
      securityToken: this.securityToken,
    });
    const res = await fetch(this.requestUrl(objectKey), {
      method: 'GET',
      headers: signed.headers,
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return { found: false };
    }
    if (res.status !== 200 || !res.body) {
      const brief = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      throw new Error(`OSS GET ${objectKey} 失败（HTTP ${res.status}${brief ? `：${brief}` : ''}）`);
    }
    await mkdir(dirname(destPath), { recursive: true });
    const tmp = `${destPath}.dl.${randomUUID()}`;
    try {
      const nodeReadable = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      await pipeline(nodeReadable, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
      await rename(tmp, destPath);
      const st = await stat(destPath);
      return { found: true, size: st.size };
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }
}

export interface SimOffsiteFaults {
  /** 模拟网络断开 / OSS 不可用 */
  unavailable?: boolean;
  /** 模拟纯 PutObject 最小权限子账号（HEAD 返回 unknown） */
  forbidHead?: boolean;
  /** 模拟指定 remoteKey 在 PUT 时失败 */
  failPutKey?: string;
}

/** 本地目录模拟 OSS 后端（只写不删不覆盖，用于单元测试、集成测试与演示演练） */
export class SimOffsiteStore implements OffsiteObjectStore {
  readonly kind = 'sim' as const;
  readonly dir: string;
  readonly prefix: string;
  readonly targetLabel: string;
  readonly targetId: string;
  readonly faults: SimOffsiteFaults;

  constructor(dir: string, opts: { prefix?: string; faults?: SimOffsiteFaults } = {}) {
    this.dir = resolve(dir);
    this.prefix = normalizeOssPrefix(opts.prefix);
    this.targetLabel = `sim://${this.dir}/${this.prefix}`;
    this.targetId = JSON.stringify({
      kind: 'sim',
      dir: this.dir,
      prefix: this.prefix,
    });
    this.faults = opts.faults ?? {};
  }

  /** 对象在模拟目录中的完整路径（用例用于篡改密文、检查密文不含明文） */
  pathOf(remoteKey: string): string {
    const full = `${this.prefix}${normalizeRemoteKey(remoteKey)}`;
    return join(this.dir, ...full.split('/'));
  }

  async head(remoteKey: string): Promise<OffsiteHeadResult> {
    if (this.faults.unavailable) throw new Error('模拟异地存储不可用');
    if (this.faults.forbidHead) return { status: 'unknown' };
    const p = this.pathOf(remoteKey);
    try {
      const st = await stat(p);
      return st.isFile() ? { status: 'exists', size: st.size } : { status: 'missing' };
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return { status: 'missing' };
      throw error;
    }
  }

  async putImmutable(remoteKey: string, filePath: string, opts: OffsitePutOptions): Promise<'uploaded' | 'already_exists'> {
    if (this.faults.unavailable) throw new Error('模拟异地存储不可用');
    if (this.faults.failPutKey === remoteKey) throw new Error(`模拟上传失败：${remoteKey}`);
    const dest = this.pathOf(remoteKey);
    const existsAlready = await stat(dest).then(
      (st) => st.isFile(),
      () => false,
    );
    if (existsAlready) return 'already_exists';
    if (opts.contentMd5Base64) {
      const md5 = createHash('md5');
      for await (const chunk of createReadStream(filePath)) md5.update(chunk as Buffer);
      if (md5.digest('base64') !== opts.contentMd5Base64) throw new Error('上传 Content-MD5 校验失败');
    }
    await mkdir(dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp.${randomUUID()}`;
    try {
      await copyFile(filePath, tmp);
      // 用 POSIX link 原子发布，目标已存在时返回 EEXIST，杜绝并发覆盖
      try {
        await link(tmp, dest);
      } catch (linkErr) {
        const code = (linkErr as { code?: string }).code;
        if (code === 'EEXIST') return 'already_exists';
        // 不支持硬链接的文件系统回退：再核对一次后 rename
        const raced = await stat(dest).then(
          (st) => st.isFile(),
          () => false,
        );
        if (raced) return 'already_exists';
        await rename(tmp, dest);
        return 'uploaded';
      }
      return 'uploaded';
    } finally {
      await unlink(tmp).catch(() => undefined);
    }
  }

  async getToFile(remoteKey: string, destPath: string): Promise<{ found: true; size: number } | { found: false }> {
    if (this.faults.unavailable) throw new Error('模拟异地存储不可用');
    const src = this.pathOf(remoteKey);
    const st = await stat(src).catch(() => null);
    if (!st?.isFile()) return { found: false };
    await mkdir(dirname(destPath), { recursive: true });
    const tmp = `${destPath}.dl.${randomUUID()}`;
    try {
      await copyFile(src, tmp);
      await rename(tmp, destPath);
      return { found: true, size: st.size };
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }
}
