// 运行配置全部来自环境变量；本地开发可放在 .env（不进入 Git）。

import { resolve as resolvePath } from 'node:path';
// 版本号只写在 package.json 一处（工程治理一期，docs/GOVERNANCE.md）：打包时带进来，发版只改 package.json 与锁文件
import { version as PACKAGE_VERSION } from '../../package.json';
import { SETTABLE_INSTANCES, type InstanceKind } from '@shared/instance';
import { FEATURES, type Feature } from '@shared/netcafe-services';
import { LOCKER_CAPABILITIES, LOCKER_DRIVERS, type LockerCapability, type LockerDriverKind } from '@shared/lockers';
import { loadIntegrationsConfig, type IntegrationsConfig } from './integrations/config';
import { loadTimeZone } from './lib/dates';
import { loadProtectionConfig, type ProtectionConfig } from './lib/protect';

export function netcafeConfig(env: NodeJS.ProcessEnv, instance: InstanceKind): AppConfig['netcafe'] {
  if (!['dev', 'test', 'demo'].includes(instance)) return undefined;
  // 演示库默认开放本店看板。没有场地摘要时，电脑仍须等店主完成首次配对。
  const demo = instance === 'demo' && env.NETCAFE_DEMO_DEFAULTS !== 'off';
  const siteHash = env.NETCAFE_SITE_SHA256 || null;
  if (!demo && !siteHash) return undefined;
  const storeId = Number(env.NETCAFE_STORE_ID || (demo && !siteHash ? '1' : ''));
  const operatorId = env.NETCAFE_OPERATOR_ID ? Number(env.NETCAFE_OPERATOR_ID) : null;
  if ((siteHash !== null && !/^[a-f0-9]{64}$/.test(siteHash)) || !Number.isSafeInteger(storeId) || storeId <= 0 || (operatorId !== null && (!Number.isSafeInteger(operatorId) || operatorId <= 0)))
    throw new Error('请核对网吧场地钥匙摘要、门店编号与下机经办账号编号');
  const list = (value?: string) => [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  const features = list(env.NETCAFE_EXTENSIONS?.trim() || (demo ? FEATURES.join(',') : ''));
  const remindMinutes = Number(env.NETCAFE_REMIND_MINUTES || 5);
  if (!Number.isInteger(remindMinutes) || remindMinutes < 1 || remindMinutes > 1440 || features.some((name) => !FEATURES.some((f) => f === name)))
    throw new Error('请核对网吧联测扩展项目和超时分钟数');
  return { storeId, siteHash, operatorId, ...(features.length ? { features: features as Feature[], remindMinutes } : {}) };
}

export type AppEnv = 'development' | 'trial' | 'production' | 'test';

export interface AppConfig {
  env: AppEnv;
  /** 按店配置，只在明确配置的隔离开发、测试或演示实例启用。 */
  netcafe?: { storeId: number; siteHash: string | null; operatorId: number | null; features?: Feature[]; remindMinutes?: number };
  host: string;
  port: number;
  databaseUrl: string;
  timezone: string;
  sessionTtlHours: number;
  cookieSecure: boolean;
  /** 前面的反向代理（Caddy）的地址（TRUST_PROXY，逗号分隔、可写网段）：认它转来的真实来源 IP 与 https；空为不信任转发头 */
  trustProxy: string[];
  logLevel: string;
  /** 页面显示的版本号（不带开头的 v） */
  version: string;
  /** 构建时写入的提交 SHA；直接构建、没有传入时为空 */
  commit: string;
  /** 实例标识（YUZU_INSTANCE） */
  instance: InstanceKind;
  initOwner: { username: string; password: string; displayName: string } | null;
  /** 微信小程序（小程序线，docs/MINIPROGRAM.md 第 12 节）：单开的小程序端口，只挂给网关的 /api/mp/*；没设 MP_PORT 就不开 */
  mp: MpConfig;
  /** 员工食堂（docs/CANTEEN.md）：饭卡码的密钥；staff 域名的员工端口（柚子饭堂网页停用后只挂提示页与校验文件），没设 CANTEEN_PORT 就不开 */
  canteen: CanteenConfig;
  /** 员工小程序「汤崎 WCP」（员工小程序线，docs/STAFF_MP.md 第 5 节）：单开的员工小程序端口，只挂 /api/staffmp/*；没设 STAFFMP_PORT 就不开 */
  staffmp: StaffMpConfig;
  /** 短信通道（8.0.4 批量发券的短信通知，docs/MEMBERSHIP_V804.md 第 6 节）：没配时短信留在待发箱，页面导出手动发 */
  sms: SmsConfig;
  /** 企业微信群机器人（8.0.7 ERP 每周一推，docs/ERP_V807.md 第 4 节）：没配时不推 */
  wecom: WecomConfig;
  /** 对外接口的模式（8.0.21，docs/INTEGRATIONS_V8021.md）：模拟只在开发、测试；正式的看密钥在不在 */
  integrations: IntegrationsConfig;
  /** 过载保护、频率限制、访问网段（8.1.3，docs/RESILIENCE_V813.md 第 3.5 节） */
  protection: ProtectionConfig;
  /**
   * 授权的品牌字体放在哪个目录（8.1.5，docs/EMENU.md 第 14.2 节，PP4）：英文 ABC Arizona Flare 的网页授权文件改名 en.woff2 放进去，
   * 平板菜单就换上；没放照旧用 Average Sans。字体文件不进 Git、不进镜像（Docker 部署挂 compose.yaml 旁边的 ./brand-fonts，只读）
   */
  brandFontPath: string;
  /**
   * 工资表原件的加密密钥（PAYROLL_FILE_KEY，OA-17，docs/OA.md 第 20 节）：至少 32 个字符；没配为空——正式、试用环境不能上传工资表 Excel，
   * 开发、测试用固定的开发密钥
   */
  payrollFileKey: string | null;
  /**
   * 人脸 2.0（docs/FACE_V2.md 第 5 节）：人脸特征的加密密钥（FACE_DATA_KEY）：至少 32 个字符；没配为空——不起人脸模型、不算特征
   * （刷脸照常打卡、记「人脸待人工核对」）；模拟模式（INTEGRATIONS_MOCK）的用例用固定的模拟密钥
   */
  faceDataKey: string | null;
  /** 人脸模型进程闲置多久停掉（FACE_ENGINE_IDLE_MINUTES，默认 10 分钟；店主 2026-12-05「用到才加载、闲一段时间再放掉」） */
  faceEngineIdleMinutes: number;
  /** 打卡点「搜索地址选点」与地图（考勤排班优化第 1 条）：用哪家的地址搜索与地图底图 */
  geo: GeoConfig;
  /**
   * 采购商城后端的服务密钥（MALL_API_KEY，docs/MALL_V8131.md 第 2 节）：商城后端调 /api/erp/mall/* 时放在 x-mall-key 里。
   * 至少 32 个字符；没配为空——商城接口一律回 503 MALL_NOT_CONFIGURED。只写在 .env，不进 Git
   */
  mallApiKey: string | null;
  /** 热表归档的保留天数（数据库评估，docs/DB_REVIEW_V8147.md 第 5 节）：超过的由每小时的归档任务挪进 archived_* 表 */
  archive: ArchiveConfig;
  /**
   * 附件存到库外（QM14 S1，docs/BLOB_OFFLOAD.md 第 4 节）：专用卷的挂载点 YUZU_BLOB_DIR；没设为空——照旧全部存在库里，
   * 库外的内容读不了（回「附件存储不可用」）。开关 blob_offload 默认关
   */
  blobDir: string | null;
  /** 智能柜锁（docs/LOCKERS_V8149.md）：控制器到货前是 none */
  lockers: LockerConfig;
  /**
   * 换密钥时还认的旧密钥（后端评估 docs/BACKEND_REVIEW_V8148.md 第 6 节，照 Supabase 的「新的签、新旧都认、过期再撤」）：
   * 环境变量 <名字>_PREVIOUS，逗号分隔，每把至少 32 个字符。新签发、新加密一律用当前那把；旧的只用来核对、解密，过了有效期从这里删掉。
   */
  previousKeys: PreviousKeys;
}

export interface PreviousKeys {
  /** CANTEEN_CODE_SECRET_PREVIOUS：员工手机上还没刷新的饭卡码钥匙照样认 */
  canteenCode: string[];
  /** PAYROLL_FILE_KEY_PREVIOUS：用旧密钥加密的工资表原件照样能下载 */
  payrollFile: string[];
  /** MALL_API_KEY_PREVIOUS：商城后端换密钥期间旧的照样认 */
  mallApi: string[];
}

export function loadPreviousKeys(env: NodeJS.ProcessEnv): PreviousKeys {
  const list = (name: string) => {
    const keys = (env[name] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (keys.some((k) => k.length < 32)) throw new Error(`${name} 里每把旧密钥都至少 32 个字符（逗号分隔）`);
    return keys;
  };
  return { canteenCode: list('CANTEEN_CODE_SECRET_PREVIOUS'), payrollFile: list('PAYROLL_FILE_KEY_PREVIOUS'), mallApi: list('MALL_API_KEY_PREVIOUS') };
}

/** 智能柜锁控制器（LOCKER_DRIVER / LOCKER_BRIDGE_URL / LOCKER_BRIDGE_TOKEN / LOCKER_CAPABILITIES / LOCKER_AUTO_RELEASE） */
export interface LockerConfig {
  driver: LockerDriverKind;
  /** http：本机柜锁桥的地址（只认 http(s)） */
  bridgeUrl: string | null;
  /** http：调柜锁桥时带的密钥（至少 32 个字符；只放 .env） */
  bridgeToken: string | null;
  /** 控制器能做的事（docs/LOCKERS_V8149.md 第 6、7 节）：none 为空；mock 四样都有；http 按 LOCKER_CAPABILITIES，默认 open,doors */
  capabilities: LockerCapability[];
  /** 退牌后自动释放手机柜（docs/LOCKERS_V8149.md 第 7.4 节，GK3）：默认开，LOCKER_AUTO_RELEASE=off 关掉；接了自选柜（select）才起作用 */
  autoRelease: boolean;
  /** 泰格衣柜离场后自动标「待清洁（蓝光脏柜）」并下发 out（docs/LOCKERS_V8149.md 第 9.5 节）：默认开，LOCKER_CLEANING_ON_LEAVE=off 改为离场直接空闲关锁；接了 sync 才起作用 */
  cleaningOnLeave?: boolean;
  /** 柜锁桥接的是哪家店的柜子（LOCKER_STORE_ID，默认本店 1）：别的店登录看不到、用不了（Codex 审查 d0ecdcb，docs/LOCKERS_V8149.md 第 7.5 节） */
  storeId: number;
}

/** LOCKER_STORE_ID：不写为本店（1）；要正整数 */
function lockerStoreId(env: NodeJS.ProcessEnv): number {
  const raw = env.LOCKER_STORE_ID?.trim() ?? '';
  if (raw === '') return 1;
  if (!/^[1-9]\d{0,9}$/.test(raw)) throw new Error('LOCKER_STORE_ID 要写门店编号（正整数），不写为本店 1');
  return Number(raw);
}

/** 通用柜锁布尔开关：不写为开；off / false / 0 / no 关，别的写法拒绝启动 */
function lockerBoolFlag(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = env[name]?.trim().toLowerCase() ?? '';
  if (raw === '' || ['on', 'true', '1', 'yes'].includes(raw)) return true;
  if (['off', 'false', '0', 'no'].includes(raw)) return false;
  throw new Error(`${name} 只能写 on 或 off`);
}

export function loadLockerConfig(env: NodeJS.ProcessEnv): LockerConfig {
  const driver = (env.LOCKER_DRIVER?.trim().toLowerCase() || 'none') as LockerDriverKind;
  if (!(LOCKER_DRIVERS as readonly string[]).includes(driver)) throw new Error(`LOCKER_DRIVER 只能是 ${LOCKER_DRIVERS.join(' / ')}`);
  const autoRelease = lockerBoolFlag(env, 'LOCKER_AUTO_RELEASE');
  const cleaningOnLeave = lockerBoolFlag(env, 'LOCKER_CLEANING_ON_LEAVE');
  const storeId = lockerStoreId(env);
  if (driver === 'none') return { driver, bridgeUrl: null, bridgeToken: null, capabilities: [], autoRelease, cleaningOnLeave, storeId };
  if (driver === 'mock') return { driver, bridgeUrl: null, bridgeToken: null, capabilities: [...LOCKER_CAPABILITIES], autoRelease, cleaningOnLeave, storeId };
  const url = env.LOCKER_BRIDGE_URL?.trim() ?? '';
  if (!/^https?:\/\/[^\s]+$/.test(url)) throw new Error('LOCKER_DRIVER=http 时要设 LOCKER_BRIDGE_URL（柜锁桥的 http 地址）');
  const token = env.LOCKER_BRIDGE_TOKEN?.trim() ?? '';
  if (token.length < 32) throw new Error('LOCKER_BRIDGE_TOKEN 至少 32 个字符（可以用 openssl rand -hex 32 生成）');
  // 能力：不写为 open,doors（8.1.49 的柜锁板）；泰格这类单机锁只有发卡器，写 card
  const raw = env.LOCKER_CAPABILITIES?.trim();
  const caps =
    raw === undefined || raw === ''
      ? ['open', 'doors']
      : raw
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean);
  const unknown = caps.filter((c) => !(LOCKER_CAPABILITIES as readonly string[]).includes(c));
  if (unknown.length) throw new Error(`LOCKER_CAPABILITIES 只能写 ${LOCKER_CAPABILITIES.join(' / ')}（逗号分隔），不认识：${unknown.join('、')}`);
  if (!caps.length) throw new Error(`LOCKER_CAPABILITIES 至少写一样（${LOCKER_CAPABILITIES.join(' / ')}）`);
  return { driver, bridgeUrl: url.replace(/\/+$/, ''), bridgeToken: token, capabilities: LOCKER_CAPABILITIES.filter((c) => caps.includes(c)), autoRelease, cleaningOnLeave, storeId };
}

/** 保留天数：0 = 不归档这一类 */
export interface ArchiveConfig {
  /** 位置事件与轨迹段（ARCHIVE_LOCATION_DAYS，默认 180） */
  locationDays: number;
  /** 对外调用记录（ARCHIVE_INTEGRATION_CALL_DAYS，默认 180） */
  integrationCallDays: number;
  /** 企业微信推送记录，只挪已发完、已失败的（ARCHIVE_WECOM_PUSH_DAYS，默认 365） */
  wecomPushDays: number;
}

export function loadArchiveConfig(env: NodeJS.ProcessEnv): ArchiveConfig {
  const days = (raw: string | undefined, fallback: number, name: string) => {
    const v = raw?.trim();
    if (!v) return fallback;
    if (!/^\d+$/.test(v)) throw new Error(`${name} 要写整数天数（0 = 不归档）`);
    const n = Number(v);
    // 太短会把还在用的挪走：位置轨迹、调用记录页面看的都是近期，至少留 30 天
    if (n !== 0 && n < 30) throw new Error(`${name} 至少 30 天（0 = 不归档）`);
    return n;
  };
  return {
    locationDays: days(env.ARCHIVE_LOCATION_DAYS, 180, 'ARCHIVE_LOCATION_DAYS'),
    integrationCallDays: days(env.ARCHIVE_INTEGRATION_CALL_DAYS, 180, 'ARCHIVE_INTEGRATION_CALL_DAYS'),
    wecomPushDays: days(env.ARCHIVE_WECOM_PUSH_DAYS, 365, 'ARCHIVE_WECOM_PUSH_DAYS'),
  };
}

/**
 * 企业微信群机器人（ERP_WECOM_WEBHOOK）：每周一把本周应付、待审批、快到期的、逾期应收推到群里（开关在「门店基本规则 → 可调的数值」）。
 * 地址里带着机器人的 key，相当于密码：只放 .env，不进 Git、不进库、不写日志。https 的地址才认；开发、测试另认 http（本机模拟）。
 * 和看门狗的告警群（WECOM_WEBHOOK_URL）分开配：告警群里的人不一定该看到应付的金额。
 */
export interface WecomConfig {
  webhook: string | null;
  /** 配了但格式不对（不是 https 地址）：当作没配，页面上提示 */
  invalid: boolean;
}

export function loadWecomConfig(env: NodeJS.ProcessEnv, appEnv: AppEnv): WecomConfig {
  const raw = env.ERP_WECOM_WEBHOOK?.trim() ?? '';
  if (!raw) return { webhook: null, invalid: false };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { webhook: null, invalid: true };
  }
  const ok = url.protocol === 'https:' || (url.protocol === 'http:' && (appEnv === 'development' || appEnv === 'test'));
  return ok ? { webhook: raw, invalid: false } : { webhook: null, invalid: true };
}

/**
 * 短信通道（SMS_PROVIDER）：
 *   · aliyun：阿里云短信（SMS_ACCESS_KEY_ID、SMS_ACCESS_KEY_SECRET、SMS_SIGN_NAME、SMS_TEMPLATE_COUPON 都要配；模板要先在阿里云申请）；
 *   · mock：不真发、直接记「已发」，只给开发、测试用（APP_ENV=production 时不认，免得正式服以为发出去了）；
 *   · 不配：不发，留在待发箱。
 * 密钥只放 .env，不进 Git、不写日志。
 */
export interface SmsConfig {
  provider: 'aliyun' | 'mock' | null;
  accessKeyId: string;
  accessKeySecret: string;
  signName: string;
  /** 「券到账」的模板编号（模板变量 count、coupon、validTo） */
  templateCoupon: string;
  endpoint: string;
}

export function loadSmsConfig(env: NodeJS.ProcessEnv, appEnv: AppEnv): SmsConfig {
  const raw = env.SMS_PROVIDER?.trim().toLowerCase() || '';
  const cfg: SmsConfig = {
    provider: null,
    accessKeyId: env.SMS_ACCESS_KEY_ID?.trim() ?? '',
    accessKeySecret: env.SMS_ACCESS_KEY_SECRET?.trim() ?? '',
    signName: env.SMS_SIGN_NAME?.trim() ?? '',
    templateCoupon: env.SMS_TEMPLATE_COUPON?.trim() ?? '',
    endpoint: env.SMS_ENDPOINT?.trim() || 'https://dysmsapi.aliyuncs.com/',
  };
  if (raw === 'aliyun' && cfg.accessKeyId && cfg.accessKeySecret && cfg.signName && cfg.templateCoupon) cfg.provider = 'aliyun';
  else if (raw === 'mock' && appEnv !== 'production') cfg.provider = 'mock';
  return cfg;
}

export interface CanteenConfig {
  /** staff 域名的员工端口（CANTEEN_PORT）：柚子饭堂网页停用后只挂提示页与扫码打开小程序的校验文件；没设不开 */
  port: number | null;
  host: string;
  /**
   * 饭卡码的密钥（CANTEEN_CODE_SECRET）：员工的码钥匙由它算出，只在 yuzu。员工小程序的饭卡码、门口终端核餐要用；
   * 没配时员工小程序里的柚子饭堂不开（与员工端口开不开无关）
   */
  codeSecret: string | null;
  /** 前面的转发服务器（Caddy）的地址：日志里记真实来源 IP；空为不信任转发头 */
  trustProxy: string[];
  /**
   * 微信「扫普通链接二维码打开小程序」的校验文件（员工小程序线 2026-12-01，docs/V8246_GF_FENCES_QR.md）：staff 域名根目录下的一个 .txt，
   * 文件名与内容照微信后台给的配（STAFF_QR_VERIFY_FILE、STAFF_QR_VERIFY_CONTENT）；两个都没配就不挂
   */
  qrVerify?: { file: string; content: string } | null;
}

/** 员工端口：没设 CANTEEN_PORT 不开；端口不能与员工后台、小程序端口相同。柚子饭堂网页停用后只是提示页，开端口不再要求配饭卡码密钥（配了照旧要够长） */
export function loadCanteenConfig(env: NodeJS.ProcessEnv, mainPort: number, mpPort: number | null): CanteenConfig {
  const host = env.CANTEEN_HOST?.trim() || env.HOST || '0.0.0.0';
  const codeSecret = env.CANTEEN_CODE_SECRET?.trim() || null;
  // 饭卡码的签名都由它算出（员工小程序的饭卡码、门口终端核餐）：不配可以（员工小程序亮不出饭卡码），配了就要够长，短了猜得出、能伪造饭卡码（Codex 审查 #108）
  if (codeSecret && codeSecret.length < 32) throw new Error('CANTEEN_CODE_SECRET 至少 32 个字符（可以用 openssl rand -hex 32 生成）；不用饭卡码就不配');
  const trustProxy = (env.CANTEEN_TRUST_PROXY ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const qrVerify = loadQrVerify(env);
  const raw = env.CANTEEN_PORT?.trim();
  if (!raw) return { port: null, host, codeSecret, trustProxy, qrVerify };
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`CANTEEN_PORT 应为 1–65535 的端口号，当前是「${raw}」`);
  if (port === mainPort || port === mpPort) throw new Error('CANTEEN_PORT 不能与 PORT、MP_PORT 相同：员工端口只挂 staff 域名的提示页');
  return { port, host, codeSecret, trustProxy, qrVerify };
}

/** 扫码打开小程序的校验文件：文件名只认根目录下的 .txt（字母、数字、_ -），内容只认一行可见字符；要么都配、要么都不配 */
export function loadQrVerify(env: NodeJS.ProcessEnv): { file: string; content: string } | null {
  const file = env.STAFF_QR_VERIFY_FILE?.trim() ?? '';
  const content = env.STAFF_QR_VERIFY_CONTENT?.trim() ?? '';
  if (!file && !content) return null;
  if (!file || !content) throw new Error('STAFF_QR_VERIFY_FILE 与 STAFF_QR_VERIFY_CONTENT 要一起配（微信后台「扫普通链接二维码打开小程序」给的校验文件名与内容）');
  if (!/^[A-Za-z0-9_-]{1,64}\.txt$/.test(file)) throw new Error(`STAFF_QR_VERIFY_FILE 应是根目录下的 .txt 文件名（不带斜杠），当前是「${file}」`);
  if (!/^[\x21-\x7e]{1,256}$/.test(content)) throw new Error('STAFF_QR_VERIFY_CONTENT 应是微信给的一行校验内容（不含空格、换行，最多 256 个字符）');
  return { file, content };
}

export interface StaffMpConfig {
  port: number | null;
  host: string;
  /** 员工小程序的 AppID（STAFFMP_APPID）与 AppSecret（STAFFMP_APP_SECRET）：微信一键登录要用；没配只能账号密码登录 */
  appId: string | null;
  appSecret: string | null;
  /** 模拟微信（STAFFMP_MOCK_WECHAT=true，只在开发、测试环境认）：不问微信，code 写 mock-<名字> */
  mockWechat: boolean;
  /** 前面的转发服务器（STAFFMP_TRUST_PROXY，逗号分隔、可写网段）：认它转来的真实来源 IP（登录限次按它算） */
  trustProxy: string[];
}

/** 员工小程序端口：没设 STAFFMP_PORT 不开；端口不能与别的端口相同；AppID 与 AppSecret 要么都配、要么都不配 */
export function loadStaffMpConfig(env: NodeJS.ProcessEnv, appEnv: AppEnv, taken: { main: number; mp: number | null; canteen: number | null }): StaffMpConfig {
  const host = env.STAFFMP_HOST?.trim() || env.HOST || '0.0.0.0';
  const appId = env.STAFFMP_APPID?.trim() || null;
  const appSecret = env.STAFFMP_APP_SECRET?.trim() || null;
  if (appId && !/^wx[0-9a-zA-Z]{16}$/.test(appId)) throw new Error('STAFFMP_APPID 应是 wx 开头的 18 位小程序 AppID（小程序后台「开发管理 → 开发设置」）');
  if (!!appId !== !!appSecret) throw new Error('STAFFMP_APPID 与 STAFFMP_APP_SECRET 要一起配（只配一个，微信一键登录用不了）');
  if (appSecret && !/^[0-9a-zA-Z]{32}$/.test(appSecret)) throw new Error('STAFFMP_APP_SECRET 应是 32 位的小程序 AppSecret');
  // 模拟微信只在开发、测试环境认；正式、试用环境设了也不认（与柚子饭堂的本机推送同一个做法）
  const mockWechat = env.STAFFMP_MOCK_WECHAT === 'true' && (appEnv === 'development' || appEnv === 'test');
  const trustProxy = (env.STAFFMP_TRUST_PROXY ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const raw = env.STAFFMP_PORT?.trim();
  if (!raw) return { port: null, host, appId, appSecret, mockWechat, trustProxy };
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`STAFFMP_PORT 应为 1–65535 的端口号，当前是「${raw}」`);
  if (port === taken.main || port === taken.mp || port === taken.canteen) throw new Error('STAFFMP_PORT 不能与 PORT、MP_PORT、CANTEEN_PORT 相同：员工小程序端口只挂员工小程序的接口');
  return { port, host, appId, appSecret, mockWechat, trustProxy };
}

export interface MpConfig {
  port: number | null;
  host: string;
  /** 网关的服务密钥（MP_GATEWAY_KEY）：小程序端口只认它 */
  gatewayKey: string | null;
  /** 会员码的签名密钥（MP_CODE_SECRET）：只在 yuzu，网关不存 */
  codeSecret: string | null;
}

/** 小程序端口只有配了足够长的网关密钥才开；端口不能与员工用的 PORT 相同 */
export function loadMpConfig(env: NodeJS.ProcessEnv, mainPort: number): MpConfig {
  const host = env.MP_HOST?.trim() || env.HOST || '0.0.0.0';
  const gatewayKey = env.MP_GATEWAY_KEY?.trim() || null;
  const codeSecret = env.MP_CODE_SECRET?.trim() || null;
  if (codeSecret && codeSecret.length < 32) throw new Error('MP_CODE_SECRET 至少 32 个字符（可以用 openssl rand -hex 32 生成）');
  const raw = env.MP_PORT?.trim();
  if (!raw) return { port: null, host, gatewayKey, codeSecret };
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`MP_PORT 应为 1–65535 的端口号，当前是「${raw}」`);
  if (port === mainPort) throw new Error('MP_PORT 不能与 PORT 相同：小程序端口只挂给网关的接口');
  if (!gatewayKey || gatewayKey.length < 32) throw new Error('开了 MP_PORT 就要配 MP_GATEWAY_KEY（至少 32 个字符，可以用 openssl rand -hex 32 生成）');
  return { port, host, gatewayKey, codeSecret };
}

function readEnvFile() {
  // 仅在开发时读取 .env；容器内由 docker compose 注入环境变量。
  try {
    process.loadEnvFile?.('.env');
  } catch {
    /* 没有 .env 时忽略 */
  }
}

/** YUZU_INSTANCE 没设置时按 APP_ENV 推出；正式环境不推断，页面显示「未设置实例标识」，提醒在 .env 里设置 */
export function resolveInstance(env: AppEnv, raw: string | undefined): InstanceKind {
  const value = raw?.trim();
  if (!value) return env === 'production' ? 'unset' : env === 'trial' ? 'trial' : 'dev';
  if (!(SETTABLE_INSTANCES as readonly string[]).includes(value)) {
    throw new Error(`YUZU_INSTANCE 只能是 ${SETTABLE_INSTANCES.join(' / ')}，当前是「${value}」`);
  }
  if (value === 'prod' && env !== 'production') {
    throw new Error('YUZU_INSTANCE=prod（正式服）只能用于 APP_ENV=production');
  }
  return value as InstanceKind;
}

/** 人脸特征的加密密钥：设了就要够长；闲置时长 1–1440 分钟 */
export function loadFaceConfig(env: NodeJS.ProcessEnv): { faceDataKey: string | null; faceEngineIdleMinutes: number } {
  const key = env.FACE_DATA_KEY?.trim() || null;
  if (key && key.length < 32) throw new Error('FACE_DATA_KEY 至少 32 个字符（可以用 openssl rand -hex 32 生成）');
  const raw = env.FACE_ENGINE_IDLE_MINUTES?.trim();
  const idle = raw ? Number(raw) : 10;
  if (!Number.isInteger(idle) || idle < 1 || idle > 1440) throw new Error('FACE_ENGINE_IDLE_MINUTES 要是 1–1440 的整数（分钟）');
  return { faceDataKey: key, faceEngineIdleMinutes: idle };
}

/** 工资表原件的加密密钥：设了就要够长（短了宁可起不来，也不用弱密钥加密工资表） */
export function loadPayrollFileKey(env: NodeJS.ProcessEnv): string | null {
  const key = env.PAYROLL_FILE_KEY?.trim() || null;
  if (key && key.length < 32) throw new Error('PAYROLL_FILE_KEY 至少 32 个字符（可以用 openssl rand -hex 32 生成）');
  return key;
}

/**
 * 打卡点选点用的地图（店主 2026-11-24《考勤排班功能优化需求说明》第 1 条）：
 *   amap：高德（配了 AMAP_WEB_KEY 就用它；国内地址搜得准，坐标是 GCJ-02，进出都换成手机定位用的 WGS-84）；
 *   osm：OpenStreetMap（不用 key，国内地址少一些，坐标就是 WGS-84）；
 *   mock：开发、测试环境的假数据（不出网）；off：不能搜（只能定位当前位置或手输经纬度）。
 * GEO_PROVIDER 可以指定；没指定时有 key 用高德，测试环境关掉，别的用 OpenStreetMap。
 */
export type GeoProvider = 'amap' | 'osm' | 'mock' | 'off';
export interface GeoConfig {
  provider: GeoProvider;
  amapKey: string | null;
}
export function loadGeoConfig(env: NodeJS.ProcessEnv, appEnv: AppEnv): GeoConfig {
  const amapKey = env.AMAP_WEB_KEY?.trim() || null;
  const want = env.GEO_PROVIDER?.trim().toLowerCase();
  if (want === 'mock' && appEnv !== 'development' && appEnv !== 'test') throw new Error('GEO_PROVIDER=mock 只能在开发、测试环境用');
  if (want === 'amap' && !amapKey) throw new Error('GEO_PROVIDER=amap 要配 AMAP_WEB_KEY（高德 Web 服务的 key）');
  const provider: GeoProvider = want === 'amap' || want === 'osm' || want === 'mock' || want === 'off' ? want : amapKey ? 'amap' : appEnv === 'test' ? 'off' : 'osm';
  return { provider, amapKey };
}

/** 采购商城的服务密钥：没配为空；配了但不到 32 个字符不启动（太短的密钥等于没有） */
export function loadMallApiKey(env: NodeJS.ProcessEnv): string | null {
  const key = env.MALL_API_KEY?.trim() ?? '';
  if (!key) return null;
  if (key.length < 32) throw new Error('MALL_API_KEY 至少 32 个字符（可以用 openssl rand -hex 32 生成）；不对接采购商城就不要设');
  return key;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  if (!overrides.databaseUrl) readEnvFile();
  const env = overrides.env ?? ((process.env.APP_ENV ?? 'development') as AppEnv);
  const databaseUrl = overrides.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('缺少 DATABASE_URL 环境变量，请参考 .env.example 配置数据库连接。');
  }
  const ownerUser = process.env.INIT_OWNER_USERNAME?.trim();
  const ownerPass = process.env.INIT_OWNER_PASSWORD;
  const mainPort = Number(process.env.PORT ?? 8080);
  const mp = overrides.mp ?? loadMpConfig(process.env, mainPort);
  const instance = overrides.instance ?? resolveInstance(env, process.env.YUZU_INSTANCE);
  const canteen = overrides.canteen ?? loadCanteenConfig(process.env, mainPort, mp.port);
  return {
    env,
    netcafe: overrides.netcafe ?? (env === 'test' ? undefined : netcafeConfig(process.env, instance)),
    host: process.env.HOST ?? '0.0.0.0',
    port: mainPort,
    databaseUrl,
    timezone: loadTimeZone(process.env.APP_TIMEZONE),
    sessionTtlHours: Number(process.env.SESSION_TTL_HOURS ?? 12),
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    trustProxy: (process.env.TRUST_PROXY ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    logLevel: process.env.LOG_LEVEL ?? (env === 'test' ? 'silent' : 'info'),
    // update.sh 用 git describe 写入的版本带 v 前缀，页面统一加 v，这里去掉；没传（直接构建、本地开发）时用 package.json 的版本号
    version: (process.env.APP_VERSION || PACKAGE_VERSION).replace(/^v/, ''),
    commit: /^[0-9a-f]{7,40}$/.test(process.env.APP_COMMIT ?? '') ? process.env.APP_COMMIT! : '',
    instance,
    initOwner: ownerUser && ownerPass ? { username: ownerUser, password: ownerPass, displayName: process.env.INIT_OWNER_NAME?.trim() || '店主' } : null,
    mp,
    canteen,
    staffmp: overrides.staffmp ?? loadStaffMpConfig(process.env, env, { main: mainPort, mp: mp.port, canteen: canteen.port }),
    sms: overrides.sms ?? loadSmsConfig(process.env, env),
    wecom: overrides.wecom ?? loadWecomConfig(process.env, env),
    integrations: overrides.integrations ?? loadIntegrationsConfig(process.env, env, instance),
    protection: overrides.protection ?? loadProtectionConfig(process.env, env),
    brandFontPath: resolvePath(process.env.BRAND_FONT_PATH?.trim() || 'brand-fonts'),
    payrollFileKey: loadPayrollFileKey(process.env),
    ...loadFaceConfig(process.env),
    geo: overrides.geo ?? loadGeoConfig(process.env, env),
    mallApiKey: loadMallApiKey(process.env),
    archive: overrides.archive ?? loadArchiveConfig(process.env),
    blobDir: process.env.YUZU_BLOB_DIR?.trim() ? resolvePath(process.env.YUZU_BLOB_DIR.trim()) : null,
    lockers: overrides.lockers ?? loadLockerConfig(process.env),
    previousKeys: overrides.previousKeys ?? loadPreviousKeys(process.env),
    ...overrides,
  };
}
