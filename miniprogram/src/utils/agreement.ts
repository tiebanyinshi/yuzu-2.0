// 《会员储值服务协议》全文配置与订单确认记录存储（模块四）：
// - 正式法务条款下周上线前先展示完整条款框架并标明版本号
// - 每笔充值订单保存确认时间、协议版本号及当时确认的全文，支持在订单详情/流水中随时回看

export interface AgreementClause {
  title: string;
  body: string;
}

export interface AgreementDoc {
  version: string;
  title: string;
  subtitle: string;
  effectiveNote: string;
  clauses: AgreementClause[];
}

export interface OrderAgreementRecord {
  orderNo: string;
  amountCents: number;
  bonusCents: number;
  confirmedAt: string;
  version: string;
  doc: AgreementDoc;
}

export const CURRENT_AGREEMENT: AgreementDoc = {
  version: 'v1.0-draft',
  title: '《会员储值服务协议》',
  subtitle: '池里宝安店 · 会员储值业务条款',
  effectiveNote: '注：当前为体验版条款框架（具体条款内容以法务下周正式上线版本为准），每笔充值订单均会留存您付款当时确认的版本与确认时间。',
  clauses: [
    {
      title: '一、服务主体与适用门店',
      body: '本协议由深圳市池里健康管理有限公司（池里宝安店）与办理会员储值业务的客人共同订立。您本次充值的储值本金、对应赠金及享有的会员权益适用于池里宝安店；后续如拓展适用门店，将以门店官方公告为准。',
    },
    {
      title: '二、本金与赠金使用顺序及扣款比例',
      body: '储值赠金按门店当前公示的会员体系规则及充值后所在档级自动核算，以到账时为准。店内消费结账时，按门店当前公示的扣款规则（默认「先本金、后赠金」或系统公示的本金/赠金扣款比例）执行；每笔消费明细及余额变动均可在小程序「余额与流水」随时核对。',
    },
    {
      title: '三、使用限制说明',
      body: '储值余额仅限用于适用门店公示可核销的浴票、餐饮、理疗、SPA、客房等项目消费，不可兑换现金、不可跨主体转让；部分特惠套餐、活动专享价或第三方代收项目不参与赠金抵扣，以点单/预约前门店提示为准。',
    },
    {
      title: '四、消费退款与退还储值余额的不同办理方式',
      body: '1. 消费退款：因服务争议或计费差错产生的单笔消费退款，经门店核实后原路退回至会员储值账户对应本金及赠金余额。\n2. 退还储值余额：会员申请退还剩余储值余额（退卡）的，需由会员本人持有效身份证件前往池里宝安店前厅，或通过「联系会员客服」登记并核验身份后办理。',
    },
    {
      title: '五、退款金额计算及到账时间',
      body: '申请退还储值余额时，按实付本金扣除已消费本金及已实际使用的赠金/对应赠送礼遇折算金额后的剩余本金进行结算（详细折算规则以法务正式上线全文为准）。审核确认后，退款款项将在 7 个工作日内原路退回至您的原支付账户。',
    },
    {
      title: '六、双方违约责任',
      body: '若会员存在恶意套现、伪造消费凭证、违规倒卖会员券码或损害门店正常经营秩序的行为，门店有权暂停或冻结该会员账户并保留追责权利；若门店无正当理由拒绝提供已约定且在有效期内的会员服务，应承担相应补救及退费责任。',
    },
    {
      title: '七、权益调整与门店停业保障及联系渠道',
      body: '如门店需对会员权益进行调整，将提前 30 日在小程序及前厅显著位置公示，调整前已购储值及已发放的有效券码不受减损影响。如遇不可抗力或门店停业，门店将提前公告并开设专属余额退还与转店保障通道，保障渠道请联系前厅或拨打客服热线。',
    },
  ],
};

const RECORDS_KEY = 'tq_recharge_agreement_records_v1';
const MAX_RECORDS = 50;

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

export function formatConfirmTime(d: Date = new Date()): string {
  return (
    d.getFullYear() +
    '-' +
    pad2(d.getMonth() + 1) +
    '-' +
    pad2(d.getDate()) +
    ' ' +
    pad2(d.getHours()) +
    ':' +
    pad2(d.getMinutes()) +
    ':' +
    pad2(d.getSeconds())
  );
}

export function listAgreementRecords(): OrderAgreementRecord[] {
  try {
    const raw = wx.getStorageSync(RECORDS_KEY);
    return Array.isArray(raw) ? (raw as OrderAgreementRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveOrderAgreementRecord(
  record: Omit<OrderAgreementRecord, 'version' | 'doc'>,
  opts: { overwrite?: boolean; doc?: AgreementDoc } = {},
): OrderAgreementRecord {
  const existing = findOrderAgreementRecord(record.orderNo);
  if (existing && opts.overwrite !== true) {
    return existing;
  }
  const doc = opts.doc || CURRENT_AGREEMENT;
  const full: OrderAgreementRecord = {
    ...record,
    version: doc.version,
    doc,
  };
  try {
    const list = listAgreementRecords().filter((r) => r.orderNo !== record.orderNo);
    list.unshift(full);
    wx.setStorageSync(RECORDS_KEY, list.slice(0, MAX_RECORDS));
  } catch {
    // 本机存储写失败不阻断正常充值流程
  }
  return full;
}

export function findOrderAgreementRecord(orderNo: string): OrderAgreementRecord | null {
  if (!orderNo) return null;
  const list = listAgreementRecords();
  return list.find((r) => r.orderNo === orderNo) || null;
}

export function latestAgreementRecord(): OrderAgreementRecord | null {
  const list = listAgreementRecords();
  return list[0] ?? null;
}
