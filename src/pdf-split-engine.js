// Local PDF extraction and stored ZIP output. Load PDFLib and pdf-engine.js first.
(function () {
  'use strict';
  const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
  const MAX_ZIP_FILES = 65535;
  const encoder = new TextEncoder();

  function fail(message, code, name = 'PDFInputError', detail = {}) {
    return pdfExportError(message, code, name, detail);
  }

  function checkPageCount(total) {
    if (!Number.isSafeInteger(total) || total < 1) throw fail('PDF 没有可处理的页面。', 'invalid-page-count');
  }

  function validateGroups(groups, total) {
    if (!Array.isArray(groups) || !groups.length) throw fail('请至少选择一组页面。', 'empty-page-groups');
    if (groups.length > MAX_ZIP_FILES) throw fail('输出文件过多，请分批拆分。', 'too-many-output-files', 'PDFLimitError');
    return groups.map((group, index) => {
      if (!Array.isArray(group) || !group.length) throw fail(`第 ${index + 1} 组没有选择页面。`, 'empty-page-group');
      const seen = new Set();
      return group.map(page => {
        if (!Number.isSafeInteger(page) || page < 1 || page > total) {
          throw fail(`第 ${index + 1} 组的页码无效，请输入 1 至 ${total} 的整数。`, 'page-out-of-range');
        }
        if (seen.has(page)) throw fail(`第 ${index + 1} 组重复选择了第 ${page} 页。`, 'duplicate-page');
        seen.add(page);
        return page;
      });
    });
  }

  // ranges: semicolon/newline separates files; commas combine pages in one file.
  // pages: the selected pages each become a file; blank selects every page.
  // all: one group containing the whole document. Page numbers are one-based.
  function parsePageGroups(text, total, { mode = 'ranges', deduplicate = false } = {}) {
    checkPageCount(total);
    if (!['pages', 'ranges', 'all'].includes(mode)) throw fail('请选择有效的拆分方式。', 'invalid-split-mode');
    if (mode === 'all') return [Array.from({ length: total }, (_, index) => index + 1)];
    const input = String(text ?? '').trim()
      .replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10))
      .replace(/[，、]/g, ',').replace(/；/g, ';').replace(/[–—－]/g, '-').replace(/\r\n?/g, '\n');
    if (!input) {
      if (mode === 'pages') return Array.from({ length: total }, (_, index) => [index + 1]);
      throw fail('请输入页码分组，例如 1-3；4-6。', 'empty-page-ranges');
    }
    const sections = mode === 'pages' ? [input] : input.split(/[;\n]/);
    const groups = sections.map((section, index) => {
      if (!section.trim()) throw fail(`第 ${index + 1} 组页码为空，请检查分隔符。`, 'empty-page-group');
      const pages = [];
      for (const token of section.split(',')) {
        const match = token.trim().match(/^(\d+)\s*(?:-\s*(\d+))?$/);
        if (!match) throw fail(`页码“${token.trim()}”格式无效，请使用 1、1-3 或逗号分隔的页码。`, 'invalid-page-range');
        const first = Number(match[1]);
        const last = match[2] === undefined ? first : Number(match[2]);
        if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last > total || first > last) {
          throw fail(`页码“${token.trim()}”无效，请使用 1 至 ${total} 的正向范围。`, 'page-out-of-range');
        }
        for (let page = first; page <= last; page++) pages.push(page);
      }
      return pages;
    });
    const normalized = deduplicate ? groups.map(group => [...new Set(group)]) : groups;
    const checked = validateGroups(normalized, total);
    return mode === 'pages' ? checked[0].map(page => [page]) : checked;
  }

  function documentFlags(document) {
    const { PDFName, PDFDict, PDFArray } = globalThis.PDFLib;
    const key = name => PDFName.of(name);
    const formReference = document.catalog.get(key('AcroForm'));
    const form = formReference ? document.context.lookup(formReference, PDFDict) : null;
    const fields = form?.lookupMaybe(key('Fields'), PDFArray);
    let hasForms = !!form?.get(key('XFA')) || !!fields?.size();
    let hasSignatures = false;
    for (const [, object] of document.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFDict)) continue;
      const type = object.get(key('Type'));
      const fieldType = object.get(key('FT'));
      if (String(type) === '/Sig' || String(fieldType) === '/Sig' ||
          (object.has(key('ByteRange')) && object.has(key('Contents')))) hasSignatures = true;
      if (String(object.get(key('Subtype'))) === '/Widget') hasForms = true;
    }
    const permissionsReference = document.catalog.get(key('Perms'));
    const permissions = permissionsReference ? document.context.lookup(permissionsReference, PDFDict) : null;
    if (permissions?.has(key('DocMDP'))) hasSignatures = true;
    return { hasForms, hasSignatures };
  }

  async function loadSource(file, signal) {
    pdfCheckAbort(signal);
    const detail = { fileName: file?.name || '' };
    if (!(file instanceof Blob) || !file.size) throw fail('请先选择一个有效的 PDF 文件。', 'invalid-file', 'PDFInputError', detail);
    if (file.size > MAX_OUTPUT_BYTES) throw fail('PDF 超过 512 MB，请先缩小文件后重试。', 'input-size-limit', 'PDFLimitError', detail);
    if (!globalThis.PDFLib?.PDFDocument) throw fail('PDF 组件尚未加载，请重新打开工具后重试。', 'missing-pdf-library', 'PDFDependencyError');
    try {
      const bytes = await file.arrayBuffer();
      pdfCheckAbort(signal);
      const document = await globalThis.PDFLib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      pdfCheckAbort(signal);
      const pageCount = document.getPageCount();
      checkPageCount(pageCount);
      return { document, pageCount, ...documentFlags(document) };
    } catch (error) {
      pdfCheckAbort(signal);
      if (error.name === 'AbortError' || error.detail?.code) throw error;
      const encrypted = /encrypt|password/i.test(error.message || '');
      throw fail(encrypted ? '这个 PDF 有密码保护，请先使用无密码版本。' : '这个 PDF 无法读取，请确认文件完整并能正常打开。',
        encrypted ? 'encrypted-pdf' : 'invalid-pdf', 'PDFInputError', detail);
    }
  }

  async function inspectPdf(file, { signal } = {}) {
    const { pageCount, hasForms, hasSignatures } = await loadSource(file, signal);
    return { pageCount, hasForms, hasSignatures };
  }

  function safeBaseName(name) {
    let base = String(name || 'PDF').replace(/\.pdf$/i, '')
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_').replace(/[. ]+$/g, '').trim();
    if (!base) base = 'PDF';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = '_' + base;
    return Array.from(base).slice(0, 80).join('');
  }

  function outputName(base, pages, index, used) {
    const first = String(pages[0]).padStart(3, '0');
    const consecutive = pages.every((page, offset) => page === pages[0] + offset);
    const suffix = pages.length === 1 ? 'p' + first : consecutive
      ? 'p' + first + '-' + String(pages[pages.length - 1]).padStart(3, '0')
      : 'part' + String(index + 1).padStart(3, '0');
    let name = `${base}_${suffix}.pdf`;
    let occurrence = 2;
    while (used.has(name.toLowerCase())) name = `${base}_${suffix}_${occurrence++}.pdf`;
    used.add(name.toLowerCase());
    return name;
  }

  async function splitPdf(file, {
    groups,
    allowFlatten = false,
    allowSignatureCopy = false,
    signal,
    onProgress = () => {},
  } = {}) {
    const source = await loadSource(file, signal);
    const selected = validateGroups(groups ?? parsePageGroups('', source.pageCount, { mode: 'pages' }), source.pageCount);
    if (source.hasForms && allowFlatten !== true) {
      throw fail('这个 PDF 含有表单。请先确认将表单固定为页面内容，再拆分 PDF。', 'form-consent-required');
    }
    if (source.hasSignatures && allowSignatureCopy !== true) {
      throw fail('这个 PDF 含有签名。请先确认拆分副本用于查看，原文件用于验签。', 'signature-consent-required');
    }
    if (source.hasForms) {
      const { PDFName } = globalThis.PDFLib;
      const pages = source.document.getPages();
      const originalWidgets = pages.map(page => new Set((page.node.Annots()?.asArray() || []).filter(reference => {
        const annotation = source.document.context.lookup(reference);
        return String(annotation?.get?.(PDFName.of('Subtype'))) === '/Widget';
      })));
      pdfPrepareImportedForm(source.document, `PDF“${file.name || '未命名文件'}”`, { fileName: file.name || '' }, signal);
      let hasRemainingWidgets = false;
      for (const [index, page] of pages.entries()) {
        for (const reference of page.node.Annots()?.asArray() || []) {
          const annotation = source.document.context.lookup(reference);
          if (!annotation && originalWidgets[index].has(reference)) {
            // pdf-lib 1.17.1 can leave a deleted child widget in /Annots after
            // flattening. Its existing AP is already part of the page content.
            page.node.removeAnnot(reference);
          } else if (!annotation || String(annotation.get?.(PDFName.of('Subtype'))) === '/Widget') {
            hasRemainingWidgets = true;
          }
        }
      }
      if (hasRemainingWidgets) throw fail('这个 PDF 的表单结构无法安全拆分，请先另存或打印为普通 PDF。', 'unsupported-pdf-form');
    }
    const results = [];
    const usedNames = new Set();
    const base = safeBaseName(file.name);
    const pagesTotal = selected.reduce((sum, group) => sum + group.length, 0);
    let outputBytes = 0;
    let pagesCompleted = 0;
    for (const [index, pageNumbers] of selected.entries()) {
      await new Promise(resolve => setTimeout(resolve, 0));
      pdfCheckAbort(signal);
      let bytes;
      try {
        const output = await globalThis.PDFLib.PDFDocument.create({ updateMetadata: false });
        const pages = await output.copyPages(source.document, pageNumbers.map(page => page - 1));
        for (const page of pages) {
          pdfCheckAbort(signal);
          output.addPage(page);
        }
        bytes = await output.save({ objectsPerTick: 25 });
        pdfCheckAbort(signal);
      } catch (error) {
        if (error.name === 'AbortError' || error.detail?.code) throw error;
        const failure = fail(`第 ${index + 1} 组页面无法拆分，请确认原 PDF 内容完整并能正常打开。`,
          'split-pdf-failed', 'PDFInputError', { fileName: file.name || '', groupNumber: index + 1 });
        failure.cause = error;
        throw failure;
      }
      outputBytes += bytes.byteLength;
      if (outputBytes > MAX_OUTPUT_BYTES) throw fail('拆分结果超过 512 MB，请减少本次选择的页面。', 'output-size-limit', 'PDFLimitError');
      results.push({ name: outputName(base, pageNumbers, index, usedNames), blob: new Blob([bytes], { type: 'application/pdf' }), pages: [...pageNumbers] });
      pagesCompleted += pageNumbers.length;
      onProgress(index + 1, selected.length, { pagesCompleted, pagesTotal });
    }
    pdfCheckAbort(signal);
    return results;
  }

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    crcTable[i] = value >>> 0;
  }

  async function crc32(blob, signal) {
    let value = 0xffffffff;
    for (let offset = 0; offset < blob.size; offset += 1024 * 1024) {
      pdfCheckAbort(signal);
      const bytes = new Uint8Array(await blob.slice(offset, offset + 1024 * 1024).arrayBuffer());
      pdfCheckAbort(signal);
      for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return (value ^ 0xffffffff) >>> 0;
  }

  async function createZip(files, { signal, onProgress = () => {} } = {}) {
    pdfCheckAbort(signal);
    if (!Array.isArray(files) || !files.length) throw fail('没有可打包的文件。', 'empty-zip-input');
    if (files.length > MAX_ZIP_FILES) throw fail('文件过多，请分批打包。', 'too-many-output-files', 'PDFLimitError');
    const used = new Set();
    let size = 22;
    const entries = files.map(file => {
      const name = file?.name;
      if (typeof name !== 'string' || !name || /[\u0000-\u001f\u007f\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) {
        throw fail('输出文件名无效，请修改名称后重试。', 'invalid-zip-name');
      }
      if (!(file.blob instanceof Blob)) throw fail('待打包文件的数据无效，请重新生成。', 'invalid-zip-data');
      const key = name.normalize('NFC').toLowerCase();
      if (used.has(key)) throw fail(`输出中存在重名文件“${name}”，请修改名称。`, 'duplicate-zip-name');
      used.add(key);
      const nameBytes = encoder.encode(name);
      if (nameBytes.length > 65535) throw fail('输出文件名过长，请缩短名称。', 'zip-name-too-long');
      size += 76 + nameBytes.length * 2 + file.blob.size;
      return { nameBytes, blob: file.blob };
    });
    if (size > MAX_OUTPUT_BYTES) throw fail('ZIP 超过 512 MB，请减少本次输出文件。', 'output-size-limit', 'PDFLimitError');
    const now = new Date();
    const year = Math.max(1980, Math.min(2107, now.getFullYear()));
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >>> 1);
    const date = ((year - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const chunks = [];
    const central = [];
    let position = 0;
    for (const [index, entry] of entries.entries()) {
      const checksum = await crc32(entry.blob, signal);
      pdfCheckAbort(signal);
      const local = new Uint8Array(30 + entry.nameBytes.length);
      const view = new DataView(local.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 0x0800, true);
      view.setUint16(10, time, true);
      view.setUint16(12, date, true);
      view.setUint32(14, checksum, true);
      view.setUint32(18, entry.blob.size, true);
      view.setUint32(22, entry.blob.size, true);
      view.setUint16(26, entry.nameBytes.length, true);
      local.set(entry.nameBytes, 30);
      const directory = new Uint8Array(46 + entry.nameBytes.length);
      const record = new DataView(directory.buffer);
      record.setUint32(0, 0x02014b50, true);
      record.setUint16(4, 20, true);
      record.setUint16(6, 20, true);
      record.setUint16(8, 0x0800, true);
      record.setUint16(12, time, true);
      record.setUint16(14, date, true);
      record.setUint32(16, checksum, true);
      record.setUint32(20, entry.blob.size, true);
      record.setUint32(24, entry.blob.size, true);
      record.setUint16(28, entry.nameBytes.length, true);
      record.setUint32(42, position, true);
      directory.set(entry.nameBytes, 46);
      chunks.push(local, entry.blob);
      central.push(directory);
      position += local.byteLength + entry.blob.size;
      onProgress(index + 1, entries.length);
    }
    pdfCheckAbort(signal);
    const directorySize = central.reduce((sum, record) => sum + record.byteLength, 0);
    const end = new Uint8Array(22);
    const record = new DataView(end.buffer);
    record.setUint32(0, 0x06054b50, true);
    record.setUint16(8, entries.length, true);
    record.setUint16(10, entries.length, true);
    record.setUint32(12, directorySize, true);
    record.setUint32(16, position, true);
    return new Blob([...chunks, ...central, end], { type: 'application/zip' });
  }

  globalThis.TuyeSplit = Object.assign(globalThis.TuyeSplit || {}, {
    inspectPdf, parsePageGroups, splitPdf, createZip, safeBaseName,
  });
})();
