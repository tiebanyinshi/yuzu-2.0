import { encode } from 'uqr';
import { isLabel, printFieldDef, printWidth, type PaperData, type PrintBlock, type PrintLayout, type PrintType } from './print-design';
import { touchillMarkVector } from './touchill-print';

export const dot = (value: number) => Math.round(value * 8);
export const families = {
  sans: 'Arial, "PingFang SC", "Heiti TC", "Noto Sans CJK SC", "Zhuque Fangsong (technical preview)", sans-serif',
  serif: 'Georgia, "Songti SC", "Noto Serif CJK SC", "Zhuque Fangsong (technical preview)", serif',
  round: '"Arial Rounded MT Bold", "Hiragino Maru Gothic Pro", "Noto Sans CJK SC", "Zhuque Fangsong (technical preview)", sans-serif',
  mono: '"Courier New", "PT Mono", "Heiti TC", "Noto Sans CJK SC", "Zhuque Fangsong (technical preview)", monospace',
};

/** 按前缀标签与排版模式格式化字段内容；值为空时返回空数组（实际打单自动折叠不留空行） */
export function formatFieldLines(raw: string | string[] | undefined, prefix: string, split?: boolean): string[] {
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) return [];
  const p = prefix.trim();
  if (!p) return list;
  if (p.includes('{{v}}')) return list.map((line) => p.replaceAll('{{v}}', line));
  const sep = split && !list[0]!.includes('\t') ? '\t' : p.endsWith('：') || p.endsWith(':') ? '' : ' ';
  return [`${p}${sep}${list[0]!}`, ...list.slice(1)];
}

const isItemFieldBlock = (type: PrintType, b: PrintBlock) => b.role === 'field' && !!b.field && printFieldDef(type, b.field)?.scope === 'item';

interface PaintedBox {
  entry: PrintBlock;
  words: string[];
  left: number;
  top: number;
  width: number;
  height: number;
  rowHeight: number;
  system?: boolean;
}

const NOTICE_BLOCK: PrintBlock = {
  id: 'sys-notice',
  role: 'custom',
  x: 1,
  y: 0.6,
  w: 70,
  h: 4.8,
  size: 3.2,
  bold: true,
  face: 'sans',
  align: 'center',
  invert: true,
  value: '',
};

export function rectangles(layout: PrintLayout, values: PaperData) {
  const fixed = isLabel(layout.type);
  let cursor = 12;
  const boxes: PaintedBox[] = [];

  const pushBox = (entry: PrintBlock, words: string[], system = false) => {
    const left = dot(entry.x);
    const width = dot(entry.w);
    const rowHeight = dot(entry.h);
    const top = fixed ? dot(entry.y) : cursor + dot(entry.y);
    const height = fixed ? rowHeight : rowHeight * words.length;
    cursor = top + height;
    boxes.push({ entry, words, left, top, width, height, rowHeight, system });
  };

  if (!fixed && values.notice?.trim()) {
    pushBox(NOTICE_BLOCK, [values.notice.trim()], true);
  }

  for (let i = 0; i < layout.blocks.length; ) {
    const entry = layout.blocks[i]!;
    if (entry.hidden) {
      i += 1;
      continue;
    }

    // 80mm 重复明细字段：把相邻的明细字段收成一组，按实际 rows 逐条重复绘制
    if (!fixed && isItemFieldBlock(layout.type, entry)) {
      const group: PrintBlock[] = [];
      let j = i;
      while (j < layout.blocks.length) {
        const cur = layout.blocks[j]!;
        if (isItemFieldBlock(layout.type, cur)) {
          if (!cur.hidden) group.push(cur);
          j += 1;
        } else {
          break;
        }
      }
      const rows = values.rows ?? [];
      for (const row of rows) {
        for (const itemEntry of group) {
          const words = formatFieldLines(row[itemEntry.field!], itemEntry.value, itemEntry.split);
          if (words.length > 0) pushBox(itemEntry, words);
        }
      }
      i = j;
      continue;
    }

    if (entry.role === 'field') {
      const words = formatFieldLines(values.fields?.[entry.field ?? ''], entry.value, entry.split);
      if (words.length > 0) pushBox(entry, words);
      i += 1;
      continue;
    }

    const { role } = entry;
    const raw = values[role] ?? '';
    const rows = typeof raw === 'string' ? [raw] : raw;
    const words =
      (['title', 'custom'].includes(role) || (role === 'brand' && fixed)) && entry.value
        ? [entry.value]
        : role === 'footer' && entry.value
          ? [...rows.filter(Boolean), entry.value]
          : rows.length
            ? rows
            : [''];
    pushBox(entry, words);
    i += 1;
  }

  return { boxes, width: dot(printWidth(layout.type)), height: fixed ? dot(layout.type === 'compact' ? 30 : 70) : cursor + 24 };
}

function drawMark(context: CanvasRenderingContext2D, entry: PrintBlock, width: number, height: number, Path: typeof Path2D) {
  if (entry.vector) {
    const {
      box: [left, top, sourceWidth, sourceHeight],
      paths,
    } = entry.vector;
    const factor = Math.min(width / sourceWidth, height / sourceHeight);
    context.translate((width - sourceWidth * factor) / 2, (height - sourceHeight * factor) / 2);
    context.scale(factor, factor);
    context.translate(-left, -top);
    for (const path of paths) {
      context.save();
      context.transform(...path.matrix);
      context.fillStyle = path.white ? '#fff' : '#000';
      context.fill(new Path(path.d));
      context.restore();
    }
  } else {
    const [left, top, sourceWidth, sourceHeight] = touchillMarkVector.box;
    const factor = Math.min(width / sourceWidth, height / sourceHeight);
    context.translate((width - sourceWidth * factor) / 2, (height - sourceHeight * factor) / 2);
    context.scale(factor, factor);
    context.translate(-left, -top);
    context.fillStyle = '#000';
    for (const d of touchillMarkVector.paths) context.fill(new Path(d));
  }
}

export function paint(context: CanvasRenderingContext2D, layout: PrintLayout, values: PaperData, Path: typeof Path2D, resolveFont?: ((text: string) => string) | null) {
  const frame = rectangles(layout, values);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, frame.width, frame.height);
  const issues: string[] = [];
  for (const { entry, words, left, top, width, height, rowHeight } of frame.boxes) {
    const { role } = entry;
    context.save();
    context.translate(left, top);
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
    context.fillStyle = '#000';
    if (role === 'logo' || role === 'art') drawMark(context, entry, width, height, Path);
    else if (role === 'line') context.fillRect(0, 0, width, height);
    else if (role === 'dash') {
      for (let col = 0; col < width; col += 15) context.fillRect(col, 0, 8, height);
    } else if (role === 'qr') {
      if (words[0]) {
        const matrix = encode(words[0], { ecc: 'M', border: 4 });
        const unit = Math.floor(Math.min(width, height) / matrix.size);
        if (unit < 2) issues.push('二维码太小');
        const offset = Math.floor((width - matrix.size * unit) / 2);
        matrix.data.forEach((row, index) =>
          row.forEach((dark, col) => {
            if (dark) context.fillRect(offset + col * unit, offset + index * unit, unit, unit);
          }),
        );
      }
    } else {
      if (entry.invert) {
        context.beginPath();
        context.roundRect(0, 0, width, height, 5);
        context.fill();
        context.fillStyle = '#fff';
      }
      const padding = entry.invert ? 5 : 0;
      context.textBaseline = 'middle';
      const draw = (text: string, start: number, available: number, center: number, align: PrintBlock['align']) => {
        if (!text) return;
        const family = resolveFont?.(text) ?? families[entry.face];
        let size = dot(entry.size);
        const setFont = () => {
          context.font = (entry.bold ? '700 ' : '400 ') + size + 'px ' + family;
        };
        setFont();
        while (context.measureText(text).width > available && size > 14) {
          size--;
          setFont();
        }
        if (context.measureText(text).width > available * 1.25) issues.push('文字过长，请加宽或调整字号');
        context.textAlign = align;
        context.fillText(text, start + (align === 'right' ? available : align === 'center' ? available / 2 : 0), center, available);
      };
      words.forEach((value, index) => {
        const [first, ...rest] = value.split('\t');
        const right = rest.join(' ');
        const center = rowHeight * (index + 0.5);
        const available = width - 2 * padding;
        if (right) {
          const side = Math.min(available * 0.46, Math.max(available * 0.24, Array.from(right).length * dot(entry.size) * 0.75));
          draw(first!, padding, available - side - 6, center, 'left');
          draw(right, width - padding - side, side, center, 'right');
        } else draw(first!, padding, available, center, entry.align);
      });
    }
    context.restore();
  }
  return issues[0] ?? '';
}
