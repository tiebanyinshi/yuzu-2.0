// 造一份 WPS 存出来的 Excel：格子里的「嵌入单元格」图片存成 DISPIMG 公式，图片本体在 xl/media/ 下；还可以放几张浮在格子上面的。
// 集成用例和浏览器用例共用（只有这几个部件，读表够用，Excel 打不开）。
import { colName, zip } from '../src/server/lib/xlsx';

export type WpsCell = string | number | null | undefined;
/** 1×1 的 PNG，后面垫几个字节：n 不同就是不同的图 */
export const png = (n: number) => Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(n, 9)]);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** rows：从第 1 行起；写 ID_ 开头的格子是图片。floating：有图浮在上面的行号 */
export function wpsSheet(rows: readonly (readonly WpsCell[])[], images: Record<string, Buffer>, floating: readonly number[] = []): Buffer {
  const cell = (r: number, c: number, v: WpsCell) => {
    if (v === null || v === undefined || v === '') return '';
    const ref = `${colName(c)}${r}`;
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    if (v.startsWith('ID_')) return `<c r="${ref}" t="str"><f>_xlfn.DISPIMG("${v}",1)</f><v>=DISPIMG("${v}",1)</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
  };
  const names = Object.keys(images);
  const text = (name: string, data: string) => ({ name, data: Buffer.from(data) });
  const drawing = floating.length > 0;
  return zip([
    text('xl/workbook.xml', '<workbook xmlns:r="w"><sheets><sheet name="SKU录入" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    text('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    text(
      'xl/worksheets/sheet1.xml',
      `<worksheet xmlns:r="w"><sheetData>${rows.map((row, i) => `<row r="${i + 1}">${row.map((v, c) => cell(i + 1, c, v)).join('')}</row>`).join('')}</sheetData>${drawing ? '<drawing r:id="rId1"/>' : ''}</worksheet>`,
    ),
    text(
      'xl/cellimages.xml',
      `<etc:cellImages xmlns:etc="x" xmlns:xdr="y" xmlns:a="z" xmlns:r="w">${names
        .map(
          (n, i) => `<etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 1}" name="${n}"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/></xdr:blipFill></xdr:pic></etc:cellImage>`,
        )
        .join('')}</etc:cellImages>`,
    ),
    text('xl/_rels/cellimages.xml.rels', `<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="media/image${i + 1}.png"/>`).join('')}</Relationships>`),
    ...(drawing
      ? [
          text('xl/worksheets/_rels/sheet1.xml.rels', '<Relationships><Relationship Id="rId1" Target="../drawings/drawing1.xml"/></Relationships>'),
          text(
            'xl/drawings/drawing1.xml',
            `<xdr:wsDr xmlns:xdr="y">${floating.map((r) => `<xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:row>${r - 1}</xdr:row></xdr:from><xdr:pic/></xdr:oneCellAnchor>`).join('')}</xdr:wsDr>`,
          ),
        ]
      : []),
    ...names.map((n, i) => ({ name: `xl/media/image${i + 1}.png`, data: images[n]!, store: true })),
  ]);
}
