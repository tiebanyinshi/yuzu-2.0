// 选员工的按钮（店主 2026-12-06「WCP 关于选人员的都需要支持可按部门找人和直接搜索名字」、
// 2026-12-27「支持搜索或者按组织架构选中，而不是一个一个找」「系统上选员工的地方一起改成这样」）：
// 一个像下拉框的按钮，点开是弹窗，里面是 StaffBrowser（搜姓名，左边照组织架构排部门、右边是人）。
//   · StaffPicker 选一位：点一个人就选上、弹窗关掉；搜出来只剩一个人时按回车直接选（输入法选字的回车不算）。
//   · StaffMultiPicker 选多位：勾上的列成能去掉的标签。
// 全系统选员工都用它们，不用原生下拉把全店员工列出来（docs/DESIGN.md「公共部件」）。

import { useMemo, useState } from 'react';
import { UserPlus, X } from 'lucide-react';
import { useStaffOrg } from '../lib/staffOrg';
import { Dialog } from './Overlay';
import { PickButton, PickedBar, type PickButtonProps } from './PickButton';
import { StaffBrowser, type PickablePerson } from './StaffBrowser';
import { Button, IconButton } from './ui';

const HOW = '搜姓名，或点部门只看那个部门的人';

export function StaffPicker({
  value,
  people,
  onChange,
  placeholder,
  emptyText,
  title = '选员工',
  testId,
  disabled,
  loading,
  startDept,
  missingText,
  noOrg,
  ...button
}: PickButtonProps & {
  /** 选中的员工编号；0 或空为没选 */
  value: number | '' | null | undefined;
  /** undefined = 名单还没取到 */
  people: readonly PickablePerson[] | undefined;
  /** 选了谁；清掉时给 0（给了 emptyText 才清得掉） */
  onChange: (id: number) => void;
  /** 没选时按钮上的灰字 */
  placeholder?: string;
  /** 可以不选的：不选叫什么（「全部申请人」「不设主管」），弹窗里也用它清掉；没给 placeholder 时按钮上就写它 */
  emptyText?: string;
  /** 弹窗标题 */
  title?: string;
  /** 名单还在取：按钮上写「正在取员工…」 */
  loading?: boolean;
  /** 打开时先停在哪个部门；那个部门没人就停在「全部」 */
  startDept?: string;
  /** 选中的人不在名单里（停用了）时按钮上写什么 */
  missingText?: string;
  /** 名单里的编号不是员工账号的编号（食堂员工、只有名字的）：不去组织架构里查部门 */
  noOrg?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const staffOrg = useStaffOrg(!noOrg);
  const org = noOrg ? undefined : staffOrg;
  const chosen = value ? people?.find((p) => p.id === value) : undefined;
  const department = chosen && (org?.of.get(chosen.id)?.department || chosen.department);
  // 名单里还有同名的：写上编号，免得选错了看不出来
  const twin = chosen && people?.some((p) => p.id !== chosen.id && p.name === chosen.name);
  const chosenText = chosen ? `${chosen.name}${twin ? `（编号 ${chosen.id}）` : ''}` : value ? (missingText ?? (people ? `员工 #${value}（已不在名单里）` : '正在取员工…')) : null;
  const shown = loading ? '正在取员工…' : (chosenText ?? placeholder ?? emptyText ?? '选一位员工');
  const close = () => setOpen(false);
  const pick = (next: number) => {
    onChange(next);
    close();
  };

  return (
    <>
      <PickButton
        {...button}
        shown={shown}
        sub={!loading && department}
        faint={!loading && !chosenText && !!(placeholder || !emptyText)}
        value={value || ''}
        onOpen={() => setOpen(true)}
        disabled={disabled || loading}
        testId={testId}
      />
      <Dialog open={open} onClose={close} title={title} description={HOW} width="max-w-2xl">
        <div className="space-y-3" data-testid={testId && `${testId}-dialog`}>
          {emptyText && chosenText && <PickedBar text={chosenText} sub={department} clearText={emptyText} onClear={() => pick(0)} testId={testId && `${testId}-clear`} />}
          <StaffBrowser focusSearch people={people} value={value || null} onPick={pick} startDept={startDept} noOrg={noOrg} testId={testId} />
        </div>
      </Dialog>
    </>
  );
}

export function StaffMultiPicker({
  value,
  people,
  onChange,
  max,
  buttonText = '选员工',
  title = '选员工',
  testId,
  disabled,
  loading,
  startDept,
}: {
  value: readonly number[];
  people: readonly PickablePerson[] | undefined;
  onChange: (ids: number[]) => void;
  /** 最多选几位；没给就能整个部门全选 */
  max?: number;
  buttonText?: string;
  title?: string;
  testId?: string;
  disabled?: boolean;
  loading?: boolean;
  startDept?: string;
}) {
  const [open, setOpen] = useState(false);
  const byId = useMemo(() => new Map(people?.map((p) => [p.id, p.name])), [people]);
  const nameOf = (id: number) => byId.get(id) ?? `#${id}`;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid={testId} data-value={value.join(',')}>
      {value.map((id) => (
        <span key={id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-pine-soft py-0.5 pr-0.5 pl-2.5 text-[13px] font-medium text-pine">
          <span className="truncate">{nameOf(id)}</span>
          {!disabled && (
            <IconButton label={`去掉 ${nameOf(id)}`} className="size-6" onClick={() => onChange(value.filter((x) => x !== id))}>
              <X className="size-3.5" aria-hidden />
            </IconButton>
          )}
        </span>
      ))}
      <Button size="sm" variant="secondary" icon={<UserPlus className="size-4" aria-hidden />} disabled={disabled || loading} onClick={() => setOpen(true)} data-testid={testId && `${testId}-open`}>
        {loading ? '正在取员工…' : buttonText}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={title}
        description={`${HOW}${max ? `，最多 ${max} 位` : '；部门名前面的框能全选这个部门'}`}
        width="max-w-2xl"
        footer={
          <Button variant="primary" size="lg" onClick={() => setOpen(false)} data-testid={testId && `${testId}-done`}>
            好了（已选 {value.length} 人）
          </Button>
        }
      >
        <StaffBrowser
          focusSearch
          people={people}
          picked={value}
          onToggle={(ids, on) => onChange(on ? [...new Set([...value, ...ids])] : value.filter((x) => !ids.includes(x)))}
          max={max}
          startDept={startDept}
          testId={testId}
        />
      </Dialog>
    </div>
  );
}
