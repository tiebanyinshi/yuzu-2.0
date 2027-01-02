// 小程序工作台画布：自动排列改成自由摆放时把量到的位置写回去；同一列里拖着换先后。
// 重点观察：自由摆放后文字不再是 0×0；换先后不改编号。到期 2027-03-02；来源 PR #1272。
import { expect } from 'vitest';
import { test } from './steps';
import { defaultStudioDoc } from '../src/shared/studio';
import { bakeFlowToFree, freezeScreenToFree, reorderNode, screenOf } from '../src/client/features/studio/model';

test('小程序工作台：自由摆放写回位置、排列里换先后', async ({ step }) => {
  await step('量到的框写回 x/y/w/h，框里的坐标相对这个框', () => {
    const boxes = new Map([
      ['frame', { x: 10, y: 20, w: 200, h: 80 }],
      ['child', { x: 18, y: 28, w: 80, h: 24 }],
    ]);
    const nodes = bakeFlowToFree(
      [
        {
          type: 'frame',
          id: 'frame',
          name: '框',
          x: 0,
          y: 0,
          w: 0,
          h: 0,
          rotate: 0,
          opacity: 1,
          hidden: false,
          locked: false,
          fill: null,
          stroke: null,
          strokeWidth: 0,
          radius: 0,
          shadow: 'none',
          clip: false,
          children: [
            {
              type: 'text',
              id: 'child',
              name: '字',
              x: 0,
              y: 0,
              w: 0,
              h: 0,
              rotate: 0,
              opacity: 1,
              hidden: false,
              locked: false,
              text: { zh: '字', en: '' },
              font: 'zh',
              size: 14,
              weight: 400,
              color: '$ink',
              align: 'left',
              valign: 'top',
              lineHeight: 1.4,
              letterSpacing: 0,
              italic: false,
              underline: false,
              fill: null,
            },
          ],
        },
      ],
      boxes,
    );
    expect(nodes[0]).toMatchObject({ x: 10, y: 20, w: 200, h: 80 });
    const frame = nodes[0];
    expect(frame?.type === 'frame' ? frame.children[0] : null).toMatchObject({ x: 8, y: 8, w: 80, h: 24 });
  });

  await step('整屏改成自由摆放后活动页的字有宽高', () => {
    const doc = defaultStudioDoc('mp');
    const title = screenOf(doc, 'activity').nodes.find((n) => n.id === 'activity-title')!;
    expect(title.w).toBe(0);
    const boxes = new Map(screenOf(doc, 'activity').nodes.map((n, i) => [n.id, { x: 24, y: 120 + i * 40, w: 327, h: 32 }]));
    const next = freezeScreenToFree(doc, 'activity', boxes);
    const after = screenOf(next, 'activity');
    expect(after.layout?.mode).toBe('free');
    expect(after.nodes.find((n) => n.id === 'activity-title')).toMatchObject({ w: 327, h: 32, y: 120 });
  });

  await step('同一列换先后', () => {
    const doc = defaultStudioDoc('mp');
    const ids = screenOf(doc, 'activity').nodes.map((n) => n.id);
    const next = reorderNode(doc, 'activity', ids[0]!, 2);
    expect(screenOf(next, 'activity').nodes.map((n) => n.id)).toEqual([ids[1], ids[2], ids[0]]);
  });
});
