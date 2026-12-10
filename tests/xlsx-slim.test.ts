// 页面里拆带图片的大表格（src/client/lib/xlsx-slim.ts，docs/PRICE_CATALOG.md 第 11 节）：去掉 xl/media 下的图片本体、其余原样，
// 服务端照样读得出单元格图片的「编号 → 路径」；每张图按路径从原文件取出来，字节与原图一样。不要数据库。

import { describe, expect, it } from 'vitest';
import { zip } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { isMediaPart, readZipEntry, slimXlsx, ZipReadError, zipEntries } from '../src/client/lib/xlsx-slim';

const pic = (n: number) => Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(200 + n, n)]);

/** 拷成独立的 ArrayBuffer（Blob 的类型只认这个） */
const blob = (b: Uint8Array) => new Blob([new Uint8Array(b)]);

function book(): Buffer {
  const sheet = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>菜名</t></is></c><c r="B1" t="str"><f>_xlfn.DISPIMG("ID_B",1)</f><v>=DISPIMG("ID_B",1)</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>另一道</t></is></c><c r="B2" t="str"><f>_xlfn.DISPIMG("ID_A",1)</f><v>=DISPIMG("ID_A",1)</v></c></row></sheetData></worksheet>`;
  const ci = `<etc:cellImages xmlns:etc="x" xmlns:xdr="y" xmlns:a="z" xmlns:r="w"><etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="ID_A"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic></etc:cellImage><etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="ID_B"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId2"/></xdr:blipFill></xdr:pic></etc:cellImage></etc:cellImages>`;
  return zip([
    { name: 'xl/workbook.xml', data: Buffer.from('<workbook xmlns:r="w"><sheets><sheet name="晚餐零点" sheetId="1" r:id="rId1"/></sheets></workbook>') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet) },
    { name: 'xl/cellimages.xml', data: Buffer.from(ci) },
    {
      name: 'xl/_rels/cellimages.xml.rels',
      data: Buffer.from('<Relationships><Relationship Id="rId1" Target="media/image2.png"/><Relationship Id="rId2" Target="media/image1.png"/></Relationships>'),
    },
    // 一张存（不压）、一张压缩：两种都要取得出来
    { name: 'xl/media/image1.png', data: pic(1), store: true },
    { name: 'xl/media/image2.png', data: pic(2) },
  ]);
}

describe('页面拆带图片的表格', () => {
  it('去掉图片本体以后服务端照样读：单元格图片的编号 → 路径还在，只是没有图片内容', async () => {
    const full = book();
    const slim = await slimXlsx(blob(full));
    expect(slim.dropped).toBe(2);
    expect(slim.bytes.length).toBeLessThan(full.length);
    const names = (await zipEntries(blob(slim.bytes))).map((e) => e.name);
    expect(names.some(isMediaPart)).toBe(false);
    const wb = readXlsx(Buffer.from(slim.bytes));
    expect(wb.cellImageTargets.get('ID_A')).toBe('xl/media/image2.png');
    expect(wb.cellImageTargets.get('ID_B')).toBe('xl/media/image1.png');
    expect(wb.sheets[0]!.rows.get(1)!.get(0)!.value).toBe('菜名');
  });

  it('每张图按路径从原文件取出来，字节与原图一样（存的、压缩的都行）', async () => {
    const file = blob(book());
    const entries = await zipEntries(file);
    for (const [name, want] of [
      ['xl/media/image1.png', pic(1)],
      ['xl/media/image2.png', pic(2)],
    ] as const) {
      const got = Buffer.from(await (await readZipEntry(file, entries.find((e) => e.name === name)!)).arrayBuffer());
      expect(got.equals(want)).toBe(true);
    }
  });

  it('不是 zip 的文件报错，不当空表', async () => {
    await expect(zipEntries(blob(Buffer.from('not a zip file at all, just text')))).rejects.toBeInstanceOf(ZipReadError);
  });
});
