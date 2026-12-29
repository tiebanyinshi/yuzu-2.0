// 官方会员管家联系配置：
// 所有储值会员统一由官方会员管家团队接待。官方企微二维码由门店后台统一配置下发；
// 后台未配置正式企微二维码图片时，严禁渲染占位数字码，应明确提示暂未配置并提供在线客服与门店电话替代渠道。

export interface OfficialButlerConfig {
  /** 官方接待名称 */
  name: string;
  /** 英文眉标 */
  eyebrow: string;
  /** 团队接待说明 */
  role: string;
  /** 已配置正式企微二维码图片时的提示文案 */
  hint: string;
  /** 未配置正式企微二维码时的诚实提示标题与说明 */
  unavailableTitle: string;
  unavailableHint: string;
  /** 官方企业微信二维码图片 URL（对接 yuzu 后台统一上传/更换接口后动态注入；空字符串表示暂未配置） */
  wecomQrUrl: string;
}

/** 全等级统一的官方会员管家配置（默认未配置企微图，等待后台下发真实图片） */
export const OFFICIAL_BUTLER: OfficialButlerConfig = {
  name: '会员管家团队',
  eyebrow: 'OFFICIAL CONCIERGE',
  role: '池里宝安店 · 官方会员管家团队统一接待',
  hint: '长按识别二维码，添加会员管家。如需预约服务或咨询会员权益，欢迎联系我们。',
  unavailableTitle: '官方企微二维码暂未配置',
  unavailableHint: '门店暂未在后台上传官方会员管家企业微信二维码，请先通过在线客服或致电前厅联系会员管家团队。',
  wecomQrUrl: '',
};

/** 获取官方会员管家配置（仅接受有效的 http/https 图片地址，空值时不生成假二维码） */
export function resolveOfficialButler(remoteQrUrl?: string | null): OfficialButlerConfig {
  const raw = typeof remoteQrUrl === 'string' ? remoteQrUrl.trim() : '';
  const validUrl = /^https?:\/\/.+/.test(raw) ? raw : '';
  return {
    ...OFFICIAL_BUTLER,
    wecomQrUrl: validUrl || OFFICIAL_BUTLER.wecomQrUrl,
  };
}
