'use strict';

// Run from any directory with Node.js 18+. No browser or installed packages needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const PDFLib = require(path.join(root, 'third-party/pdf-lib/pdf-lib.min.js'));
globalThis.PDFLib = PDFLib;
globalThis.File ||= require('node:buffer').File;
vm.runInThisContext(fs.readFileSync(path.join(root, 'src/pdf-engine.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'src/pdf-split-engine.js'), 'utf8'));
const api = globalThis.TuyeSplit;

async function expectCode(operation, code) {
  await assert.rejects(operation, error => error.detail?.code === code);
}

function pageContents(document, page) {
  const contents = page.node.Contents();
  const references = contents instanceof PDFLib.PDFArray ? contents.asArray() : [contents];
  return Buffer.concat(references.map(reference => {
    const stream = document.context.lookup(reference);
    return Buffer.from(PDFLib.decodePDFRawStream(stream).decode());
  }));
}

async function sourceFile() {
  const document = await PDFLib.PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let index = 1; index <= 3; index++) {
    const page = document.addPage([300 + index * 20, 400 - index * 20]);
    page.drawText('Invoice' + index, { x: 30, y: 100, font, size: 16 });
    page.drawRectangle({ x: 20, y: 30, width: 80, height: 40, color: PDFLib.rgb(0.2, 0.4, 0.8) });
    if (index === 3) {
      page.setCropBox(10, 20, 240, 180);
      page.setRotation(PDFLib.degrees(90));
    }
  }
  return new File([await document.save()], '票据 三页.pdf', { type: 'application/pdf' });
}

async function formFile() {
  const document = await PDFLib.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage([300, 400]);
  const field = document.getForm().createTextField('amount');
  field.setText('123.45');
  field.addToPage(page, { x: 20, y: 100, width: 160, height: 24 });
  document.getForm().updateFieldAppearances();
  return new File([await document.save()], '表单.pdf', { type: 'application/pdf' });
}

async function checkOriginalPages(source) {
  const progress = [];
  const groups = [[3, 1], [2]];
  const results = await api.splitPdf(source, { groups, onProgress: (done, total) => progress.push([done, total]) });
  assert.deepEqual(results.map(result => result.pages), groups);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  const original = await PDFLib.PDFDocument.load(await source.arrayBuffer());
  for (const [index, result] of results.entries()) {
    const output = await PDFLib.PDFDocument.load(await result.blob.arrayBuffer());
    assert.equal(output.getPageCount(), groups[index].length);
    for (const [position, pageNumber] of groups[index].entries()) {
      const actual = output.getPage(position);
      const expected = original.getPage(pageNumber - 1);
      assert.deepEqual(actual.getMediaBox(), expected.getMediaBox());
      assert.deepEqual(actual.getCropBox(), expected.getCropBox());
      assert.equal(actual.getRotation().angle, expected.getRotation().angle);
      const content = pageContents(output, actual);
      assert.deepEqual(content, pageContents(original, expected));
      const textHex = Buffer.from('Invoice' + pageNumber).toString('hex').toUpperCase();
      assert(content.toString('latin1').includes('<' + textHex + '>'), 'Original selectable text operators were lost');
      assert(actual.node.Resources().has(PDFLib.PDFName.of('Font')));
    }
  }
}

async function checkZip() {
  const files = [
    { name: '票据 😊.txt', blob: new Blob(['123456789']) },
    { name: '空文件.txt', blob: new Blob([]) },
  ];
  const zip = await api.createZip(files);
  const bytes = Buffer.from(await zip.arrayBuffer());
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  assert.equal(bytes.readUInt16LE(end + 10), 2);
  let directory = bytes.readUInt32LE(end + 16);
  const directoryStart = directory;
  for (const [index, file] of files.entries()) {
    assert.equal(bytes.readUInt32LE(directory), 0x02014b50);
    assert.equal(bytes.readUInt16LE(directory + 8) & 0x0800, 0x0800);
    assert.equal(bytes.readUInt16LE(directory + 10), 0, 'ZIP should store already-compressed files');
    const nameLength = bytes.readUInt16LE(directory + 28);
    const name = bytes.subarray(directory + 46, directory + 46 + nameLength).toString('utf8');
    assert.equal(name, file.name);
    const offset = bytes.readUInt32LE(directory + 42);
    assert.equal(bytes.readUInt32LE(offset), 0x04034b50);
    assert.equal(bytes.readUInt16LE(offset + 6) & 0x0800, 0x0800);
    assert.equal(bytes.readUInt32LE(offset + 14), index === 0 ? 0xcbf43926 : 0);
    assert.equal(bytes.readUInt32LE(directory + 16), bytes.readUInt32LE(offset + 14));
    const size = bytes.readUInt32LE(offset + 22);
    const dataOffset = offset + 30 + bytes.readUInt16LE(offset + 26);
    assert.deepEqual(bytes.subarray(dataOffset, dataOffset + size), Buffer.from(await file.blob.arrayBuffer()));
    directory += 46 + nameLength;
  }
  assert.equal(directory, end);
  assert.equal(bytes.readUInt32LE(end + 12), directory - directoryStart);
  await expectCode(() => api.createZip([{ name: '../outside.pdf', blob: new Blob(['x']) }]), 'invalid-zip-name');
  await expectCode(() => api.createZip([files[0], files[0]]), 'duplicate-zip-name');
}

async function main() {
  assert.deepEqual(api.parsePageGroups('1-2;3,1', 3), [[1, 2], [3, 1]]);
  assert.deepEqual(api.parsePageGroups('３，１－２', 3, { mode: 'pages' }), [[3], [1], [2]]);
  assert.deepEqual(api.parsePageGroups('1,1-2', 3, { deduplicate: true }), [[1, 2]]);
  for (const invalid of ['', '0', '4', '3-1', '1,,2', '1; ;2', '1,1', '1.5']) {
    assert.throws(() => api.parsePageGroups(invalid, 3), error => error.name === 'PDFInputError');
  }
  const source = await sourceFile();
  assert.deepEqual(await api.inspectPdf(source), { pageCount: 3, hasForms: false, hasSignatures: false });
  await checkOriginalPages(source);
  await checkZip();
  const early = new AbortController();
  early.abort();
  await assert.rejects(() => api.splitPdf(source, { signal: early.signal }), { name: 'AbortError' });
  const reading = new AbortController();
  const delayedFile = new File(['pending read'], '正在读取.pdf', { type: 'application/pdf' });
  let rejectRead;
  delayedFile.arrayBuffer = () => new Promise((resolve, reject) => { rejectRead = reject; });
  const pendingInspection = api.inspectPdf(delayedFile, { signal: reading.signal });
  reading.abort();
  rejectRead(new Error('Read failed after cancellation'));
  await assert.rejects(pendingInspection, { name: 'AbortError' });
  const between = new AbortController();
  await assert.rejects(() => api.splitPdf(source, { groups: [[1], [2]], signal: between.signal, onProgress: () => between.abort() }), { name: 'AbortError' });
  const duringZip = new AbortController();
  await assert.rejects(() => api.createZip([
    { name: 'a.txt', blob: new Blob(['a']) },
    { name: 'b.txt', blob: new Blob(['b']) },
  ], { signal: duringZip.signal, onProgress: () => duringZip.abort() }), { name: 'AbortError' });
  const form = await formFile();
  assert.equal((await api.inspectPdf(form)).hasForms, true);
  await expectCode(() => api.splitPdf(form, { groups: [[1]] }), 'form-consent-required');
  const fixed = await api.splitPdf(form, { groups: [[1]], allowFlatten: true });
  const output = await PDFLib.PDFDocument.load(await fixed[0].blob.arrayBuffer());
  assert(!output.getPage(0).node.Annots()?.size(), 'Confirmed form output should contain fixed page content');
  const resources = output.getPage(0).node.Resources();
  assert(resources.lookup(PDFLib.PDFName.of('XObject'), PDFLib.PDFDict).keys().length > 0, 'Form appearance stream was lost');
  // A synthetic zero-area signature field exercises consent, not cryptographic validation.
  const signatureDocument = await PDFLib.PDFDocument.load(await form.arrayBuffer());
  const signature = signatureDocument.context.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFLib.PDFString.of('Signature'),
    Rect: [0, 0, 0, 0], F: 132, P: signatureDocument.getPage(0).ref,
  });
  const signatureReference = signatureDocument.context.register(signature);
  signatureDocument.catalog.lookup(PDFLib.PDFName.of('AcroForm'), PDFLib.PDFDict)
    .lookup(PDFLib.PDFName.of('Fields'), PDFLib.PDFArray).push(signatureReference);
  signatureDocument.getPage(0).node.addAnnot(signatureReference);
  const signatureFile = new File([await signatureDocument.save()], '签名字段.pdf', { type: 'application/pdf' });
  assert.equal((await api.inspectPdf(signatureFile)).hasSignatures, true);
  await expectCode(() => api.splitPdf(signatureFile, { groups: [[1]], allowFlatten: true }), 'signature-consent-required');
  const confirmed = await api.splitPdf(signatureFile, { groups: [[1]], allowFlatten: true, allowSignatureCopy: true });
  assert.equal(confirmed.length, 1);
  await expectCode(() => api.inspectPdf(new File(['bad'], '损坏.pdf')), 'invalid-pdf');
  console.log('PDF split regression passed: selectable text/vector content, page boxes/order, page ranges, Unicode ZIP/CRC32, cancellation and form consent.');
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
