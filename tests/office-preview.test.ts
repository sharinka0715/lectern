import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZipFile } from 'yazl';
import { extractOfficePreview, extractOfficePreviewFromFile, extractOfficeText } from '../src/backend/office-preview';
import { parseDelimitedSheet } from '../src/renderer/csv-parse';

async function archive(entries: Record<string, string | Buffer>) {
  const file = new ZipFile();
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve,reject) => {
    file.outputStream.on('data', chunk=>chunks.push(chunk)).once('error',reject).once('end',()=>resolve(Buffer.concat(chunks)));
  });
  for (const [name,content] of Object.entries(entries)) file.addBuffer(typeof content === 'string' ? Buffer.from(content) : content,name);
  file.end();
  return done;
}
test('Word paragraphs, runs, tabs and Unicode survive text preview; external entities are rejected', async () => {
  const doc = '<w:document xmlns:w="test"><w:p><w:r><w:t>A &amp; B</w:t></w:r><w:tab/><w:r><w:t>中文</w:t></w:r></w:p><w:p><w:t>fin</w:t></w:p></w:document>';
  const bytes = await archive({'word/document.xml':doc,'word/media/image.png':'ignored'});
  assert.deepEqual(await extractOfficeText('a.DOCX',bytes),{text:'A & B\t中文\nfin',truncated:false});
  await assert.rejects(extractOfficeText('a.docx',await archive({'word/document.xml':'<!DOCTYPE x [<!ENTITY a "abc">]><x/>'})),/文档类型/);
});
test('presentation text follows declared slide order, skipping external and unreferenced slides', async () => {
  const body=(t:string)=>`<p><t>${t}</t></p>`;
  const bytes = await archive({
    'ppt/presentation.xml':'<p><sldId r:id="b"/><sldId r:id="a"/><sldId r:id="remote"/></p>',
    'ppt/_rels/presentation.xml.rels':'<r><Relationship Id="a" Target="slides/slide2.xml"/><Relationship Id="b" Target="/ppt/slides/slide7.xml"/><Relationship Id="remote" TargetMode="External" Target="https://example.invalid/a"/></r>',
    'ppt/slides/slide2.xml':body('second'), 'ppt/slides/slide7.xml':body('first'),'ppt/slides/slide9.xml':body('orphan')
  });
  const {text}=await extractOfficeText('a.pptx',bytes);
  assert.match(text,/第 1 页\nfirst\n\n第 2 页\nsecond/); assert.doesNotMatch(text,/orphan|remote/);
});
test('workbook preview follows sheet names and sparse addresses with shared, inline, formula and boolean cells', async () => {
  const bytes=await archive({
    'xl/workbook.xml':'<b><sheet name="明细" r:id="r3"/></b>',
    'xl/_rels/workbook.xml.rels':'<r><Relationship Id="r3" Target="worksheets/sheet3.xml"/></r>',
    'xl/sharedStrings.xml':'<sst><si><r><t>hello</t></r><r><t>!</t></r></si></sst>',
    'xl/worksheets/sheet3.xml':'<sheet><row><c r="B1" t="s"><v>0</v></c><c r="F1" t="inlineStr"><is><t>二</t></is></c></row><row><c r="A9" t="b"><v>1</v></c><c r="X9"><f>SUM(B2:B9)</f></c></row></sheet>'
  });
  const {text}=await extractOfficeText('a.xlsx',bytes);assert.match(text,/明细\nB1  hello!\tF1  二/);assert.match(text,/A9  TRUE\tX9  =SUM\(B2:B9\)/);
});
test('OpenDocument paragraphs are bounded, malformed archives rejected',async()=>{
  const bytes=await archive({'content.xml':'<body><p>'+'a'.repeat(270000)+'</p></body>'});
  const {text,truncated}=await extractOfficeText('notes.odt',bytes);assert.equal(text.length,256*1024);assert.ok(truncated);
  await assert.rejects(extractOfficeText('notes.docx',Buffer.from('invalid')));
});

test('structured DOCX preview extracts headings, rich runs, lists, merged tables, and safe embedded images', async () => {
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const bytes = await archive({
    'word/document.xml': `<w:document xmlns:w="w" xmlns:r="r" xmlns:a="a"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>项目总结</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>重点</w:t></w:r><w:r><w:t>内容</w:t></w:r></w:p>
      <w:p><w:r><w:drawing><a:blip r:embed="rImg1"/></w:drawing></w:r></w:p>
      <w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并表头</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>`,
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="rImg1" Target="media/fig1.png"/></Relationships>',
    'word/media/fig1.png': tinyPng,
  });
  const res = await extractOfficePreview('report.docx', bytes);
  assert.equal(res.office?.kind, 'docx');
  assert.equal(res.office.blocks[0].type, 'paragraph');
  if (res.office.blocks[0].type === 'paragraph') assert.equal(res.office.blocks[0].heading, 1);
  assert.ok(res.office.blocks.some(b => b.type === 'image' && b.dataUrl.startsWith('data:image/png;base64,')));
  const tbl = res.office.blocks.find(b => b.type === 'table');
  assert.ok(tbl && tbl.type === 'table' && tbl.rows[0].cells[0].colSpan === 2);
});

test('structured XLSX & CSV previews extract sheets, merges, dates, formulas, and quoted fields', async () => {
  const bytes = await archive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="指标" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><fonts><font><b/></font></fonts><cellXfs><xf fontId="0" numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>46023</v></c><c r="B1"><f>SUM(A1:A2)</f><v>42</v></c></row></sheetData><mergeCells><mergeCell ref="A1:A2"/></mergeCells></worksheet>',
  });
  const res = await extractOfficePreview('metrics.xlsx', bytes);
  assert.equal(res.office?.kind, 'xlsx');
  assert.equal(res.office.sheets[0].name, '指标');
  const a1 = res.office.sheets[0].rows[0].cells.find(c => c.col === 0);
  const b1 = res.office.sheets[0].rows[0].cells.find(c => c.col === 1);
  assert.equal(a1?.rowSpan, 2);
  assert.equal(a1?.bold, true);
  assert.match(a1?.value ?? '', /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(b1?.value, '42');
  assert.equal(b1?.formula, '=SUM(A1:A2)');

  const csv = parseDelimitedSheet('\uFEFFname,score,note\n"Alice, A",98.5,"line1\n""quoted"""\n', 'eval.csv', ',');
  assert.equal(csv.rowCount, 2);
  assert.equal(csv.colCount, 3);
  assert.equal(csv.rows[1].cells[0].value, 'Alice, A');
  assert.equal(csv.rows[1].cells[1].numeric, true);
  assert.equal(csv.rows[1].cells[2].value, 'line1\n"quoted"');
});

test('structured PPTX preview extracts aspect ratio, positioned shapes, tables, images, and speaker notes', async () => {
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const bytes = await archive({
    'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId r:id="s1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="s1" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="609600" y="342900"/><a:ext cx="10972800" cy="1028700"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr b="1"/><a:t>季度汇报</a:t></a:r></a:p></p:txBody></p:sp>
      <p:pic><p:nvPicPr><p:cNvPr name="diagram"/></p:nvPicPr><p:blipFill><a:blip r:embed="rPic"/></p:blipFill><p:spPr><a:xfrm><a:off x="1219200" y="1714500"/><a:ext cx="4876800" cy="3429000"/></a:xfrm></p:spPr></p:pic>
    </p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': '<Relationships><Relationship Id="rPic" Target="../media/pic1.png"/><Relationship Id="rNote" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    'ppt/media/pic1.png': tinyPng,
    'ppt/notesSlides/notesSlide1.xml': '<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>补充说明备注</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
  });
  const res = await extractOfficePreview('deck.pptx', bytes);
  assert.equal(res.office?.kind, 'pptx');
  assert.ok(Math.abs(res.office.aspectRatio - 16 / 9) < 0.01);
  assert.equal(res.office.slides.length, 1);
  assert.equal(res.office.slides[0].notes, '补充说明备注');
  assert.ok(res.office.slides[0].elements.some(e => e.type === 'text' && e.role === 'title' && e.box));
  assert.ok(res.office.slides[0].elements.some(e => e.type === 'image' && e.dataUrl.startsWith('data:image/png;base64,')));
});

test('extractOfficePreviewFromFile streams directly from disk and stops early on huge worksheets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lectern-office-stream-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rowsXml = Array.from({ length: 1500 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c></row>`).join('');
  const bytes = await archive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Massive" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rowsXml}</sheetData></worksheet>`,
  });
  const filePath = join(dir, 'massive.xlsx');
  await writeFile(filePath, bytes);
  const res = await extractOfficePreviewFromFile('massive.xlsx', filePath);
  assert.equal(res.office?.kind, 'xlsx');
  assert.equal(res.office.sheets[0].rowCount, 1000);
  assert.equal(res.office.sheets[0].truncatedRows, true);
  assert.equal(res.truncated, true);
});
