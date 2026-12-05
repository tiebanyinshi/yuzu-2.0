// 人脸 2.0（8.3.85，docs/FACE_V2.md）：前后端共用的同意文字、规则、活体挑战与质量结果。
// 录入、审核、打卡的基本类型照旧在 oa.ts（OA-07）。

/**
 * 单独同意的文字（《个人信息保护法》第 29 条、《人脸识别技术应用安全管理办法》第 6 条）：改了内容就改版本号，员工要重新同意。
 * 2026-12-05.2（8.3.87）加了「员工食堂刷脸核餐」这个用途：食堂只认同意了这一版（或以后的版本）的人；
 * 同意过旧版的照旧能刷脸打卡，重新同意以后才能在食堂刷脸
 */
export const FACE_CONSENT_VERSION = '2026-12-05.2';
export const FACE_CONSENT_TEXT = [
  '我同意门店系统处理我的人脸信息，仅用于考勤打卡、员工食堂核餐时核对是不是本人：',
  '1. 收集什么：人脸录入时摄像头拍下的几帧画面（按提示转头，判断是真人本人，留正面、向左、向右三张给人事审核）、每次刷脸打卡时拍下的两帧画面、在饭堂门口刷脸核餐时拍下的几帧画面。',
  '2. 怎么处理：照片在门店自己的服务器上算成人脸特征（一串数字）加密保存，不交给任何第三方，不用于考勤与食堂核餐以外的用途。食堂刷脸时拿画面在同意了的同事里找是谁，画面算完就丢、不保存。',
  '3. 存多久：录入照片在审核通过 30 天后删除，之后只留加密的特征；打卡时留一张画面 90 天给人事核对；离职当天停用，30 天后删除特征与照片。',
  '4. 谁能看：本人与管考勤的人事；特征只在服务器里比对，谁都看不到。',
  '5. 可以不同意：不同意的，打卡改用定位 + 自拍、由人事核对，食堂照旧扫饭卡码，不影响考勤、工资与吃饭。',
  '6. 可以撤回：随时在「办公 → 人脸录入」撤回同意，撤回后马上停用并删除特征与照片，改用定位 + 自拍、扫饭卡码。',
].join('\n');

export type FaceConsentKind = 'agree' | 'decline' | 'revoke';
export const FACE_CONSENT_KIND_LABELS: Record<FaceConsentKind, string> = { agree: '已同意', decline: '不同意（用定位 + 自拍）', revoke: '已撤回' };

/** 本人对人脸的同意状态：none 还没表态；agree 同意（版本过期的要重新同意）；decline 不同意、revoke 撤回 → 打卡用定位 + 自拍 */
export interface FaceConsentState {
  version: string;
  text: string;
  latest: { kind: FaceConsentKind; version: string; at: string } | null;
  /** 现在能录入（同意了当前版本） */
  agreed: boolean;
  /** 选了不用人脸（不同意或撤回）：要人脸的考勤组照旧能打卡，记「人脸待人工核对」 */
  optedOut: boolean;
}

/** 规则（经营设置 oa_face_rules，管考勤的人改）：试运行期间只记录不拦（FV8） */
export interface FaceRules {
  /** 拦不拦：false = 试运行，对不上、活体没过照常打卡，记下来给人事看 */
  enforce: boolean;
  /** 比对门槛（余弦相似度），SFace 推荐 0.363 */
  threshold: number;
}
export const DEFAULT_FACE_RULES: FaceRules = { enforce: false, threshold: 0.363 };
export const FACE_THRESHOLD_MIN = 0.25;
export const FACE_THRESHOLD_MAX = 0.7;

/** 一张录入照片的质量 */
export interface FacePhotoQuality {
  /** 0 正面、1 稍向左、2 稍向右 */
  slot: number;
  ok: boolean;
  /** 问题的中文说明（空 = 没问题） */
  issues: string[];
  sharpness: number | null;
  brightness: number | null;
  /** 鼻尖横向偏离正中（正脸约 0，转头 0.1–0.45） */
  turn: number | null;
}
/** 一份录入的质量（存在 oa_face_enrollments.quality） */
export interface FaceEnrollQuality {
  photos: FacePhotoQuality[];
  /** 三张两两的相似度最低的那一对 */
  minPairSimilarity: number | null;
  model: string;
}
/** 录入前单张核对的结果（POST /api/oa/face/check） */
export interface FaceCheckResult {
  /** 比对服务不可用时为 null：照样能提交，由人事看 */
  quality: FacePhotoQuality | null;
  note: string | null;
}

export type FaceLiveness = 'pass' | 'fail' | 'none';
export const FACE_LIVENESS_LABELS: Record<FaceLiveness, string> = { pass: '活体通过', fail: '活体没通过', none: '没做活体' };

export type LivenessAction = 'left' | 'right';
export const LIVENESS_ACTION_PROMPTS: Record<LivenessAction, string> = { left: '慢慢向左转头', right: '慢慢向右转头' };
/** 每个动作抓几帧、每帧间隔（毫秒）、动作开始后多久开始抓 */
export const LIVENESS_CAPTURE = { framesPerAction: 3, intervalMs: 350, leadMs: 700, maxFrameBytes: 200_000 } as const;

export interface FaceChallenge {
  id: string;
  /** enroll 动态录入（要按提示转头）；punch 刷脸打卡（直接刷，actions 为空） */
  purpose: 'enroll' | 'punch';
  actions: LivenessAction[];
  expiresAt: string;
}
/** 帧：start 开头正脸、动作序号、end 结尾正脸；data 是 base64 的 JPEG（不超过 200KB） */
export interface FaceChallengeFrame {
  step: 'start' | 'end' | number;
  data: string;
}
/** 交帧以后的判定（打卡时带 challengeId） */
export interface FaceChallengeResult {
  id: string;
  /** pass 通过、pending 待人工核对（服务不可用、没有新流程的录入等）、mismatch 对不上 */
  faceResult: 'pass' | 'pending' | 'mismatch';
  liveness: FaceLiveness;
  /** 规则在拦、且没通过：这次挑战打不了卡，重来 */
  blocked: boolean;
  message: string;
}
