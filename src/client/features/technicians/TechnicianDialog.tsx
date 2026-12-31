// 新建、编辑技师的对话框：门店「技师管理 → 名册」与后台「技师 → 技师名册」共用（8.1.15 从后台的名册卡片里搬出来，
// 补上花名、类型、入职日期）。保存走原来的名册接口（/api/admin/technicians，要「维护技师名册」权限）。
// 8.2.2：手机（只显示打码的，留空不改）、身高、体重、星级。
// 1205-10：挂牌 / 未挂牌（未挂牌的不能上牌、排班、派钟）；挂牌的选「能做的项目」。
// 1206-04：「能做的项目」只列要技师的项目（按摩及助浴），按单个项目勾（SkillPicker）；等级做不了的项目灰掉。
// 12.13 第 4 条：「离职」页签点「复职」也用它（rehire）：原来的个人信息与岗位照原样带出来、状态先放成在职，改好保存就回到名册。

import { useRef, useState } from 'react';
import { ImagePlus, Trash2, UserRound } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import type { PriceTier } from '@shared/catalog';
import type { TechnicianAdminView } from '@shared/technician-admin';
import { MAX_SKILL_TAG, MAX_SKILL_TAGS, MAX_TECH_INTRO, TECH_PHOTO_SLOT_LABELS, TECH_PHOTO_SLOTS, type TechPhotoSlot } from '@shared/technician-ranking';
import {
  gradeCantDo,
  isTechGrade,
  MAX_EXTRA_KINDS,
  MAX_TECH_NAME,
  TECH_GRADE_LABELS,
  TECH_GRADES,
  TECH_TIER_LABELS,
  MAX_TECH_STAR,
  pickedSkillIds,
  skillsFromPicked,
  TECH_NO_PATTERN,
  type TechSkillGroup,
  type Technician,
  type TechnicianAdmin,
} from '@shared/technicians';
import { cn } from '../../lib/utils';
import { api, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { imagePayload } from '../../components/Images';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice, OnOff, Options, Segmented, Select } from '../../components/ui';
import { useTechAdminRefresh } from './queries';
import { SkillPicker } from './SkillPicker';

/** photoUrl：门店「技师管理 → 名册」带着（技师榜单的照片，docs/TECH_RANKING.md）；后台的名册不带，不显示照片 */
export type EditableTechnician = Technician & { lineCount?: number; photoUrl?: string | null; photoUrls?: (string | null)[]; photoVersion?: number; phoneMasked?: string };

export function TechnicianDialog({
  target,
  skillOptions,
  tierByGrade,
  kinds,
  rehire = false,
  onClose,
}: {
  target: EditableTechnician | 'new' | null;
  /** 从「离职」页签复职：状态预先放成在职，标题、提示按复职写 */
  rehire?: boolean;
  /** 能做的项目的选项（1206-04）：在用、要技师的项目，按分类分组 */
  skillOptions: TechSkillGroup[];
  /** 价格跟技师等级（技师规则）：开着时等级对不上档位的项目派不到，勾选处灰掉 */
  tierByGrade: boolean;
  /** 技师类型的清单 */
  kinds: string[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = useTechAdminRefresh();
  const isNew = target === 'new';
  const existing = target && target !== 'new' ? target : null;
  const [techNo, setTechNo] = useState('');
  const [name, setName] = useState('');
  const [nickname, setNickname] = useState('');
  const [kind, setKind] = useState('');
  // 技师板块第 4 批（JF1）：兼做工种，可多选、不含主工种；钟房里这几个工种的队都有他，提成照主工种
  const [extraKinds, setExtraKinds] = useState<string[]>([]);
  const [gender, setGender] = useState<'male' | 'female'>('female');
  const [grade, setGrade] = useState<PriceTier>('professional');
  // MC1：显式全能开关（false = 仅勾选单品可做，空 = 0 项；true = 全店在用需技师项目都能做）
  const [allItems, setAllItems] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [hiredOn, setHiredOn] = useState('');
  const [note, setNote] = useState('');
  const [active, setActive] = useState(true);
  const [listed, setListed] = useState(true);
  const [sortOrder, setSortOrder] = useState('0');
  const [phone, setPhone] = useState('');
  const [clearPhone, setClearPhone] = useState(false);
  const [height, setHeight] = useState('');
  const [weight, setWeight] = useState('');
  const [star, setStar] = useState('');
  // 对客资料（技师板块第 5 批）：一句话简介、擅长标签（逗号或空格隔开）、对客展示（JF22）
  const [intro, setIntro] = useState('');
  const [tags, setTags] = useState('');
  const [visible, setVisible] = useState(false);
  const { busy: saving, error, setError, submit } = useSubmit();
  const [last, setLast] = useState<typeof target>(null);
  if (target !== last) {
    setLast(target);
    setTechNo(existing?.techNo ?? '');
    setName(existing?.name ?? '');
    setNickname(existing?.nickname ?? '');
    setKind(existing?.kind ?? '');
    setExtraKinds(existing?.extraKinds ?? []);
    setGender(existing?.gender ?? 'female');
    setGrade(existing?.grade ?? 'professional');
    setAllItems(existing?.allItems ?? false);
    setPicked(new Set(pickedSkillIds(existing, skillOptions)));
    setHiredOn(existing?.hiredOn ?? '');
    setNote(existing?.note ?? '');
    setActive(rehire || (existing?.active ?? true));
    setListed(existing?.listed ?? true);
    setSortOrder(String(existing?.sortOrder ?? 0));
    setPhone('');
    setClearPhone(false);
    setHeight(existing?.heightCm ? String(existing.heightCm) : '');
    setWeight(existing?.weightKg ? String(existing.weightKg) : '');
    setStar(existing?.star ? String(existing.star) : '');
    setIntro(existing?.intro ?? '');
    setTags((existing?.skillTags ?? []).join('、'));
    setVisible(existing?.customerVisible ?? false);
    setError(null);
  }
  // 勾上的里面，这个等级派不到的有几个（等级改了以后提醒一句）
  const cantDo = skillOptions.flatMap((g) => g.items).filter((i) => gradeCantDo(grade, i.tiers, tierByGrade));
  // 名册里的类型可能已不在清单里，照样列出，方便去掉
  const kindOptions = [...new Set([...kinds, ...(kind ? [kind] : [])])];
  // 兼做工种的选项：清单里的（已经兼做、清单里去掉了的照样列出，方便去掉），不含主工种
  const extraOptions = [...new Set([...kinds, ...extraKinds])].filter((k) => k !== kind);
  const extraPicked = extraKinds.filter((k) => k !== kind);
  const num = (v: string) => (v.trim() ? Number(v.trim()) : null);
  const tagList = [
    ...new Set(
      tags
        .split(/[,，、\s]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  const between = (v: string, lo: number, hi: number) => !v.trim() || (/^\d+$/.test(v.trim()) && Number(v) >= lo && Number(v) <= hi);
  const problem =
    isNew && !TECH_NO_PATTERN.test(techNo.trim())
      ? '工号为 1–6 位数字或字母，例如 08、A12'
      : !name.trim()
        ? '请填写技师名字'
        : !/^\d{1,4}$/.test(sortOrder)
          ? '排序请填 0–9999 的整数'
          : phone.trim() && !/^1\d{10}$/.test(phone.replace(/[\s-]/g, ''))
            ? '手机号应为 11 位'
            : !between(height, 100, 230)
              ? '身高写 100–230 的整数厘米'
              : !between(weight, 30, 200)
                ? '体重写 30–200 的整数公斤'
                : !between(star, 1, MAX_TECH_STAR)
                  ? `星级写 1–${MAX_TECH_STAR}`
                  : extraPicked.length && !kind
                    ? '先选主工种（类型），再选兼做工种'
                    : extraPicked.length > MAX_EXTRA_KINDS
                      ? `兼做工种最多 ${MAX_EXTRA_KINDS} 个`
                      : tagList.length > MAX_SKILL_TAGS
                        ? `擅长标签最多 ${MAX_SKILL_TAGS} 个`
                        : tagList.some((x) => x.length > MAX_SKILL_TAG)
                          ? `擅长标签每个最多 ${MAX_SKILL_TAG} 字`
                          : null;

  const save = async () => {
    const body = {
      name: name.trim(),
      nickname: nickname.trim(),
      kind,
      extraKinds: extraPicked,
      gender,
      grade,
      allItems,
      ...(allItems ? { skills: [], skillItemIds: [] } : skillsFromPicked(picked, skillOptions)),
      hiredOn: hiredOn || null,
      note: note.trim(),
      active,
      listed,
      sortOrder: Number(sortOrder),
      // 手机：没输不改（只看得到打码的）；点了清掉的清空
      ...(phone.trim() ? { phone: phone.trim() } : clearPhone ? { phone: '' } : {}),
      heightCm: num(height),
      weightKg: num(weight),
      star: num(star),
      intro: intro.trim(),
      skillTags: tagList,
      customerVisible: visible,
    };
    await submit(async () => {
      const next = isNew
        ? await api.post<TechnicianAdmin>('/api/admin/technicians', { ...body, techNo: techNo.trim() })
        : await api.put<TechnicianAdmin>(`/api/admin/technicians/${existing!.id}`, body);
      qc.setQueryData(['admin', 'technicians'], next);
      refresh();
      toast({
        tone: 'success',
        title: isNew ? `已添加技师 ${techNo.trim()} 号 ${name.trim()}` : rehire && active ? `${existing!.techNo} 号 ${name.trim()} 已复职，回到技师名册` : '已保存',
      });
      onClose();
    });
  };

  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={isNew ? '新建技师' : rehire ? `复职 · ${existing?.techNo} 号` : `编辑技师 · ${existing?.techNo} 号`}
      description={
        isNew
          ? '工号保存后不能改；离职的技师停用即可，不删除。'
          : rehire
            ? '原来的个人信息、类型、等级、组别与能做的项目都照原样带出来了；核对、改好后保存，回到技师名册（离职日期清掉，工号不变）。'
            : existing?.lineCount !== undefined
              ? `${existing.lineCount} 项明细记在这位技师名下，改名字后历史明细也显示新名字。`
              : '工号保存后不能改；改名字后历史明细也显示新名字。'
      }
      footer={
        <>
          {problem && <span className="mr-auto self-center text-[13px] text-clay">{problem}</span>}
          <DialogActions onCancel={onClose} cancelVariant="secondary" size="lg" loading={saving} disabled={!!problem} onClick={save} data-testid="technician-save">
            保存
          </DialogActions>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[120px_minmax(0,1fr)]">
          <Field label="工号" htmlFor="t-no">
            {isNew ? (
              <Input id="t-no" value={techNo} maxLength={6} onChange={(e) => setTechNo(e.target.value)} className="num" placeholder="08" data-autofocus data-testid="technician-no" />
            ) : (
              <p className="num flex h-11 items-center text-[18px] font-bold">{existing?.techNo}</p>
            )}
          </Field>
          <Field label="名字" htmlFor="t-name" hint="艺名或姓名，前台与小票上显示">
            <Input id="t-name" value={name} maxLength={MAX_TECH_NAME} onChange={(e) => setName(e.target.value)} data-testid="technician-name" />
          </Field>
        </div>
        {existing && existing.photoUrl !== undefined && <PhotoField key={existing.id} techId={existing.id} initial={existing.photoUrls ?? [existing.photoUrl]} version={existing.photoVersion ?? 0} />}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="花名" htmlFor="t-nickname" hint="选填；钟房里跟在名字后面，叫号时念花名">
            <Input id="t-nickname" value={nickname} maxLength={MAX_TECH_NAME} onChange={(e) => setNickname(e.target.value)} placeholder="例如：小雅" data-testid="technician-nickname" />
          </Field>
          <Field label="类型" htmlFor="t-kind" hint="钟房按类型筛选；清单在「技师管理 → 名册」里改">
            <Select id="t-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="h-11" data-testid="technician-kind">
              <option value="">不设</option>
              <Options of={kindOptions} />
            </Select>
          </Field>
        </div>
        {extraOptions.length > 0 && (
          <Field label="兼做工种" hint="可多选；钟房排位里他在这几个工种的队里都出现（带「兼」字），派走一次几队都排到队尾；提成照主工种">
            <div className="flex flex-wrap gap-2" role="group" aria-label="兼做工种" data-testid="technician-extra-kinds">
              {extraOptions.map((k) => {
                const on = extraPicked.includes(k);
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={on}
                    disabled={!kind}
                    onClick={() => setExtraKinds((list) => (on ? list.filter((x) => x !== k) : [...list, k]))}
                    className={cn(
                      'h-10 rounded-full border px-4 text-[13.5px] font-semibold transition-colors disabled:opacity-50',
                      on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2',
                    )}
                    data-testid={`technician-extra-kind-${k}`}
                  >
                    {on ? '✓ ' : ''}兼{k}
                  </button>
                );
              })}
            </div>
          </Field>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="性别">
            <Segmented
              ariaLabel="技师性别"
              value={gender}
              onChange={setGender}
              className="w-full"
              options={[
                { value: 'female', label: '女' },
                { value: 'male', label: '男' },
              ]}
            />
          </Field>
          <Field label="等级" hint={isTechGrade(grade) ? '价格跟技师等级时按这一档取价' : '现在是旧等级「标准」（待改）：选专业或资深改掉，不选保存时照留'}>
            <Segmented ariaLabel="技师等级" value={grade} onChange={setGrade} className="w-full" options={TECH_GRADES.map((g) => ({ value: g, label: TECH_GRADE_LABELS[g] }))} />
          </Field>
        </div>
        <Field label="挂牌" hint={listed ? '挂牌的技师上班上牌后，康美养生、钟房才能给他安排项目' : '未挂牌：不能上牌、不能排班、不能派钟'}>
          <OnOff value={listed} onChange={setListed} on="挂牌" off="未挂牌" ariaLabel="挂牌" className="w-full" />
        </Field>
        {listed && (
          <Field
            label="能做的项目"
            hint={
              allItems
                ? `全能技师：全店在用且需要技师的项目都可安排（后续新上架项目也会自动可做）${
                    cantDo.length ? `。灰掉的 ${cantDo.length} 项没有${TECH_TIER_LABELS[grade]}档价格，${TECH_TIER_LABELS[grade]}技师派不到` : ''
                  }`
                : `${
                    picked.size
                      ? `已勾选 ${picked.size} 个单品（纯单品保存，后续同分类新上架项目不会自动开通；停用中的历史项目会自动保留）`
                      : '当前未勾选任何项目（0 项可做）：未配置技能前无法被派钟，可点分类右侧「全选本类」快捷勾选'
                  }${cantDo.length ? `。灰掉的 ${cantDo.length} 项没有${TECH_TIER_LABELS[grade]}档价格，${TECH_TIER_LABELS[grade]}技师派不到（要做先改等级）` : ''}`
            }
          >
            <div className="space-y-2.5">
              <div data-testid="technician-all-items">
                <Segmented
                  ariaLabel="技能配置方式"
                  value={allItems ? 'all' : 'picked'}
                  onChange={(v) => setAllItems(v === 'all')}
                  className="w-full"
                  options={[
                    { value: 'picked', label: '按勾选单品' },
                    { value: 'all', label: '全能（全店可做）' },
                  ]}
                />
              </div>
              {!allItems && (
                <>
                  {picked.size === 0 && (
                    <Notice tone="warning" title="尚未勾选可做项目（0 项）" className="text-[12.5px]">
                      保存后该技师默认 0 项可做，不会被误派钟；请按分类勾选单品或切换上方「全能」开关。
                    </Notice>
                  )}
                  <SkillPicker groups={skillOptions} picked={picked} onChange={setPicked} grade={grade} tierByGrade={tierByGrade} />
                </>
              )}
            </div>
          </Field>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
          <Field label="入职日期" htmlFor="t-hired" hint="选填">
            <Input id="t-hired" type="date" value={hiredOn} onChange={(e) => setHiredOn(e.target.value)} data-testid="technician-hired" />
          </Field>
          <Field label="排序" htmlFor="t-sort" hint="小的在前">
            <Input id="t-sort" value={sortOrder} inputMode="numeric" maxLength={4} onChange={(e) => setSortOrder(e.target.value)} className="num" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="手机" htmlFor="t-phone" hint={existing?.phoneMasked ? (clearPhone ? '保存后清掉' : `现在 ${existing.phoneMasked}，留空不改`) : '选填'}>
            <Input id="t-phone" value={phone} inputMode="tel" maxLength={13} onChange={(e) => setPhone(e.target.value)} className="num" data-testid="technician-phone" />
            {existing?.phoneMasked && !phone && (
              <button type="button" className="mt-1 text-[12px] font-semibold text-clay" onClick={() => setClearPhone(!clearPhone)}>
                {clearPhone ? '不清了' : '清掉手机号'}
              </button>
            )}
          </Field>
          <Field label="身高（厘米）" htmlFor="t-height" hint="只作记录，别处不显示">
            <Input id="t-height" value={height} inputMode="numeric" maxLength={3} onChange={(e) => setHeight(e.target.value)} className="num" />
          </Field>
          <Field label="体重（公斤）" htmlFor="t-weight" hint="只作记录，别处不显示">
            <Input id="t-weight" value={weight} inputMode="numeric" maxLength={3} onChange={(e) => setWeight(e.target.value)} className="num" />
          </Field>
          <Field label="星级" htmlFor="t-star" hint="只用于显示和对客榜单，提成不按星级算">
            <Input id="t-star" value={star} inputMode="numeric" maxLength={2} onChange={(e) => setStar(e.target.value)} className="num" placeholder={`1–${MAX_TECH_STAR}`} />
          </Field>
        </div>
        <fieldset className="grid grid-cols-1 gap-4 rounded-md border border-line p-4" data-testid="technician-facing">
          <legend className="px-1 text-[13px] font-bold text-ink-2">对客资料（客人看的屏上显示）</legend>
          <Field label="对客展示" hint="本人签字同意后再打开（默认关）；没开的，照片不给客人看（包房按摩、休息按摩上显示工号），员工侧照常显示">
            <OnOff value={visible} onChange={setVisible} on="本人已同意，展示" off="不展示" offFirst ariaLabel="对客展示" className="w-full" />
          </Field>
          <Field label="一句话简介" htmlFor="t-intro" hint={`选填，最多 ${MAX_TECH_INTRO} 字`}>
            <Input id="t-intro" value={intro} maxLength={MAX_TECH_INTRO} onChange={(e) => setIntro(e.target.value)} placeholder="例如：手法细腻，力度可调" data-testid="technician-intro" />
          </Field>
          <Field label="擅长标签" htmlFor="t-tags" hint={`用顿号或空格隔开，最多 ${MAX_SKILL_TAGS} 个、每个最多 ${MAX_SKILL_TAG} 字`}>
            <Input id="t-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="例如：肩颈、足底、经络" data-testid="technician-tags" />
          </Field>
        </fieldset>
        <Field label="备注" htmlFor="t-note">
          <Input id="t-note" value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} placeholder="例如：擅长足疗，周二休" />
        </Field>
        {!isNew && (
          <Field label="状态" hint={existing?.leftOn ? `离职日期 ${existing.leftOn}` : undefined}>
            <OnOff value={active} onChange={setActive} on="在职" off="离职（停用，前台不能再选）" ariaLabel="技师状态" className="w-full" />
          </Field>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

/** 照片（技师榜单 TR5；技师板块第 5 批起最多 3 张，第 1 张是封面）：选了就上传（浏览器先压缩），不跟着「保存」走；去掉也是马上生效。
 *  三张共用一个版本号：换哪一张都带着它，别人刚改过（哪一张都算）就被拒绝 */
function PhotoField({ techId, initial, version: initialVersion }: { techId: number; initial: (string | null)[]; version: number }) {
  const toast = useToast();
  const refresh = useTechAdminRefresh();
  const [urls, setUrls] = useState<(string | null)[]>(TECH_PHOTO_SLOTS.map((n) => initial[n - 1] ?? null));
  // 照片的版本号：带着它提交，别人刚改过就被拒绝（没收到结果的原样重提，服务端原样返回）
  const [version, setVersion] = useState(initialVersion);
  const [busy, setBusy] = useState<TechPhotoSlot | null>(null);
  // 结果待确认：发出去没收到结果（超时、断网、服务器出错）时留着原请求（含当时的版本号与第几张），只能原样重提或放弃
  const [pending, setPending] = useState<(Record<string, unknown> & { slot: TechPhotoSlot }) | null>(null);
  const inputs = useRef<Partial<Record<TechPhotoSlot, HTMLInputElement | null>>>({});
  /** 放弃或被拒绝以后：按名册读回现在的照片与版本号 */
  const reload = async () => {
    refresh();
    try {
      const v = await api.get<TechnicianAdminView>('/api/technician-admin');
      const t = v.technicians.find((x) => x.id === techId);
      if (t) {
        setUrls(TECH_PHOTO_SLOTS.map((n) => t.photoUrls?.[n - 1] ?? (n === 1 ? t.photoUrl : null)));
        setVersion(t.photoVersion);
      }
    } catch {
      /* 读不回来就照旧显示，下次打开编辑框再读 */
    }
  };
  const send = async (payload: Record<string, unknown> & { slot: TechPhotoSlot }, retry: boolean) => {
    setBusy(payload.slot);
    try {
      const r = await api.put<{ photoUrl: string | null; photoVersion: number; photoUrls: (string | null)[] }>(`/api/admin/technicians/${techId}/photo`, payload, { timeoutMs: 30_000 });
      setPending(null);
      setUrls(TECH_PHOTO_SLOTS.map((n) => r.photoUrls[n - 1] ?? null));
      setVersion(r.photoVersion);
      refresh();
      toast({ tone: 'success', title: r.photoUrl ? `${TECH_PHOTO_SLOT_LABELS[payload.slot]}已更新` : `${TECH_PHOTO_SLOT_LABELS[payload.slot]}已去掉` });
    } catch (e) {
      const err = retry ? e : notSentAsRejection(e);
      if (isRejected(err)) {
        // 明确没处理：别人刚改过（PHOTO_CHANGED）或内容不对；读回现在的照片
        setPending(null);
        toast({ tone: 'error', title: '照片没有存上', body: errorMessage(err) });
        if (err.code === 'PHOTO_CHANGED') void reload();
      } else {
        setPending(payload);
        toast({ tone: 'info', title: '照片结果待确认', body: '可能已经存上了。请点「原样重提」核对（不会重复改），或「放弃」后看现在的照片' });
      }
    } finally {
      setBusy(null);
    }
  };
  const put = (slot: TechPhotoSlot, body: Record<string, unknown>) => send({ ...body, slot, version }, false);
  const pick = async (slot: TechPhotoSlot, file: File | undefined) => {
    if (!file) return;
    try {
      await put(slot, await imagePayload(file));
    } catch (e) {
      toast({ tone: 'error', title: '照片读不了', body: errorMessage(e) });
    }
  };
  const tid = (slot: TechPhotoSlot, name: string) => `technician-photo${name}${slot === 1 ? '' : `-${slot}`}`;
  return (
    <Field label="照片" hint="最多 3 张：3:4 竖拍半身、米白背景、工服；第 1 张是封面。选了马上生效，不用再点保存">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="technician-photo">
        {TECH_PHOTO_SLOTS.map((slot) => {
          const url = urls[slot - 1];
          return (
            <div key={slot} className="flex items-center gap-3 sm:flex-col sm:items-start" data-testid={tid(slot, '-slot')}>
              <div className="flex aspect-[3/4] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-md bg-paper-3 text-ink-4">
                {url ? (
                  <img src={url} alt={`技师照片：${TECH_PHOTO_SLOT_LABELS[slot]}`} className="size-full object-cover" />
                ) : (
                  <UserRound className="size-9" strokeWidth={1.25} aria-label={`没有${TECH_PHOTO_SLOT_LABELS[slot]}`} />
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-[12.5px] font-semibold text-ink-3">{TECH_PHOTO_SLOT_LABELS[slot]}</span>
                <input
                  ref={(el) => {
                    inputs.current[slot] = el;
                  }}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    void pick(slot, e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  data-testid={tid(slot, '-input')}
                />
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<ImagePlus className="size-4" />}
                    loading={busy === slot}
                    disabled={!!pending || (busy !== null && busy !== slot)}
                    onClick={() => inputs.current[slot]?.click()}
                    data-testid={tid(slot, '-pick')}
                  >
                    {url ? '换一张' : '上传'}
                  </Button>
                  {url && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 className="size-4" />}
                      disabled={busy !== null || !!pending}
                      onClick={() => void put(slot, { remove: true })}
                      aria-label={`去掉${TECH_PHOTO_SLOT_LABELS[slot]}`}
                      data-testid={tid(slot, '-remove')}
                    >
                      去掉
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {pending && (
        <Notice tone="warning" title="照片的结果待确认" className="mt-2" data-testid="technician-photo-pending">
          <p>刚才那次（{TECH_PHOTO_SLOT_LABELS[pending.slot]}）没收到结果，可能已经存上了。原样重提会核对，不会重复改，也不会覆盖别人之后的修改。</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" loading={busy !== null} onClick={() => void send(pending, true)} data-testid="technician-photo-retry">
              原样重提
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => {
                setPending(null);
                void reload();
              }}
              data-testid="technician-photo-abandon"
            >
              放弃，看现在的照片
            </Button>
          </div>
        </Notice>
      )}
    </Field>
  );
}
