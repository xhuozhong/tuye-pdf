(function () {
  'use strict';

  const VERSION = '6.5.438';
  const MAIN = 'legacy/build/pdf.min.mjs';
  const WORKER = 'legacy/build/pdf.worker.min.mjs';
  const PREFIX = 'tuye-pdf-asset:///';
  const MAX_PIXELS = 32 * 1024 * 1024;
  const MAX_DIMENSION = 16384;
  const MAX_RESULT_BYTES = 512 * 1024 * 1024;
  const documents = new Map();
  const moduleUrls = [];
  let libraryPromise = null;
  let workerEntryUrl = null;
  let workerLibraryUrl = null;
  let workerResources = null;
  let closed = false;

  function canceled() {
    return new DOMException('已取消处理。', 'AbortError');
  }

  function checkCanceled(signal) {
    if (closed || signal?.aborted) throw canceled();
  }

  function bytesFromBase64(text) {
    const decoded = atob(text);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
    return bytes;
  }

  // This bootstrap runs only inside the parsing worker. Its exact resource table
  // has no network URLs, and the upstream PDF.js modules remain unmodified.
  function startOfflineWorker(assets, prefix) {
    if (typeof WorkerGlobalScope === 'undefined' || !(self instanceof WorkerGlobalScope)) {
      throw new Error('PDF parsing requires a dedicated offline worker.');
    }
    function resourceName(value) {
      const url = typeof value === 'string' ? value : value?.url ?? String(value);
      if (!url.startsWith(prefix)) throw new Error('Blocked non-local PDF resource.');
      const name = url.slice(prefix.length);
      if (!Object.prototype.hasOwnProperty.call(assets, name)) {
        throw new Error('Missing bundled PDF resource: ' + name);
      }
      return name;
    }

    function resourceBytes(name) {
      const decoded = atob(assets[name]);
      const bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
      return bytes;
    }

    self.fetch = async (input, init) => {
      const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase();
      if (method !== 'GET') throw new Error('Blocked PDF resource method.');
      // A data worker has an opaque origin. Serving embedded bytes directly
      // also works on HTTPS, where fetching its blob:null URL can be blocked.
      const name = resourceName(input);
      const type = name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
      return new Response(resourceBytes(name), { headers: { 'Content-Type': type } });
    };
    // PDF.js fetchSync uses this subset for the ICC profile and QCMS decoder.
    self.XMLHttpRequest = class {
      open(method, url, async = true) {
        if (String(method).toUpperCase() !== 'GET' || async !== false) throw new Error('Blocked unsupported PDF resource request.');
        this.name = resourceName(url);
        this.response = null;
      }
      send(body = null) {
        if (body !== null || !this.name || this.responseType !== 'arraybuffer') throw new Error('Blocked unsupported PDF resource response.');
        this.response = resourceBytes(this.name).buffer;
      }
    };
  }

  async function getPdfJs() {
    if (closed) throw canceled();
    if (!libraryPromise) {
      libraryPromise = (async () => {
        if (typeof Worker !== 'function' || typeof WebAssembly !== 'object') {
          throw new Error('此浏览器缺少 PDF 转图片所需的离线处理能力，请使用新版 Chrome、Edge 或 Firefox。');
        }
        const assets = window.__TUYE_PDFJS_ASSETS__;
        if (!assets || typeof assets[MAIN] !== 'string' || typeof assets[WORKER] !== 'string') {
          throw new Error('缺少离线 PDF 组件，请重新下载完整程序。');
        }
        const mainUrl = URL.createObjectURL(new Blob([bytesFromBase64(assets[MAIN])], { type: 'text/javascript' }));
        moduleUrls.push(mainUrl);
        workerResources = Object.fromEntries(Object.entries(assets).filter(([name]) =>
          name.startsWith('cmaps/') || name.startsWith('standard_fonts/') || name.startsWith('wasm/') || name.startsWith('iccs/')));
        const bootstrap = 'self.addEventListener("message", async function ({data}) { try { (' +
          startOfflineWorker.toString() + ')(data.assets,' + JSON.stringify(PREFIX) +
          '); await import(data.libraryUrl); } catch (error) { self.postMessage({type:"tuye-init-error",message:error.message}); } }, {once:true});';
        // A data module entry also works from a file:// page with an opaque
        // origin; Chromium rejects blob module workers in that situation.
        workerLibraryUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('无法读取离线 PDF 组件。'));
          reader.readAsDataURL(new Blob([bytesFromBase64(assets[WORKER])], { type: 'text/javascript' }));
        });
        workerEntryUrl = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(bootstrap);
        const library = await import(mainUrl);
        if (library.version !== VERSION) throw new Error('离线 PDF 组件版本不一致，请重新下载完整程序。');
        return library;
      })();
    }
    return libraryPromise;
  }

  function readableError(error) {
    if (error?.name === 'AbortError' || error?.name === 'RenderingCancelledException') return canceled();
    if (error?.name === 'PasswordException') return new Error('该 PDF 需要密码，请先用其他工具解密后再导入。');
    if (error?.name === 'InvalidPDFException') return new Error('无法读取该 PDF，文件可能已损坏或格式不完整。');
    return error;
  }

  function releaseFile(file) {
    const entry = documents.get(file);
    if (!entry) return;
    documents.delete(file);
    entry.released = true;
    entry.cancelWorkerStart?.();
    const finish = () => { entry.worker?.destroy(); entry.port?.terminate(); };
    const destroy = entry.loadingTask?.destroy();
    if (destroy?.then) destroy.then(finish, finish);
    else finish();
  }

  async function startDocumentWorker(entry, library) {
    const port = entry.port = new Worker(workerEntryUrl, { type: 'module' });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error('离线 PDF 组件启动超时，请重试或使用新版浏览器。')), 15000);
      function finish(error) {
        clearTimeout(timeout);
        entry.cancelWorkerStart = null;
        port.removeEventListener('message', onMessage);
        port.removeEventListener('error', onError);
        if (error) { port.terminate(); reject(error); }
        else resolve();
      }
      function onMessage(event) {
        if (event.data?.type === 'tuye-init-error') finish(new Error('离线 PDF 组件初始化失败：' + event.data.message));
        if (event.data?.sourceName === 'worker' && event.data?.targetName === 'main' && event.data?.action === 'ready') finish();
      }
      function onError() { finish(new Error('无法启动离线 PDF 组件，请使用新版 Chrome、Edge 或 Firefox。')); }
      port.addEventListener('message', onMessage);
      port.addEventListener('error', onError);
      entry.cancelWorkerStart = () => finish(canceled());
      port.postMessage({ assets: workerResources, libraryUrl: workerLibraryUrl });
    });
    if (entry.released) { port.terminate(); throw canceled(); }
    entry.worker = new library.PDFWorker({ port });
    return entry.worker;
  }

  async function acquireDocument(file, signal) {
    checkCanceled(signal);
    if (!(file instanceof Blob)) throw new Error('请选择一个 PDF 文件。');
    let entry = documents.get(file);
    if (!entry) {
      for (const [cachedFile, cached] of documents) {
        if (documents.size < 2) break;
        if (cached.users === 0) releaseFile(cachedFile);
      }
      if (documents.size >= 2) throw new Error('仍有其他 PDF 正在处理，请稍后重试。');
      entry = { file, users: 0, pdf: null, loadingTask: null, released: false };
      documents.set(file, entry);
      entry.promise = (async () => {
        const library = await getPdfJs();
        const data = new Uint8Array(await file.arrayBuffer());
        if (entry.released) throw canceled();
        const worker = await startDocumentWorker(entry, library);
        entry.loadingTask = library.getDocument({
          data, worker,
          cMapUrl: PREFIX + 'cmaps/', cMapPacked: true,
          standardFontDataUrl: PREFIX + 'standard_fonts/',
          wasmUrl: PREFIX + 'wasm/', iccUrl: PREFIX + 'iccs/',
          useWorkerFetch: true, useWasm: true,
          useSystemFonts: false,
          disableWorkerRendering: true,
          stopAtErrors: true,
          enableXfa: false,
          isEvalSupported: false,
        });
        entry.pdf = await entry.loadingTask.promise;
        if (entry.released) throw canceled();
        return entry.pdf;
      })();
      entry.promise.catch(() => {
        if (documents.get(file) === entry) releaseFile(file);
      });
    }
    entry.users++;
    let onAbort;
    try {
      const pdf = signal ? await Promise.race([
        entry.promise,
        new Promise((_, reject) => {
          onAbort = () => reject(canceled());
          signal.addEventListener('abort', onAbort, { once: true });
          if (signal.aborted) onAbort();
        }),
      ]) : await entry.promise;
      checkCanceled(signal);
      if (entry.released) throw canceled();
      return { pdf, release() { entry.users--; } };
    } catch (error) {
      entry.users--;
      if (entry.users === 0 && !entry.pdf) releaseFile(file);
      throw readableError(error);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  function checkCanvasSize(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 ||
        width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
      throw new Error('该页面在所选清晰度下过大，无法生成图片。请降低 DPI 或减少页面尺寸后重试。');
    }
  }

  async function renderPage(pdf, pageNumber, canvas, { dpi, maxWidth, signal }) {
    checkCanceled(signal);
    const page = await pdf.getPage(pageNumber);
    let renderTask;
    let onAbort;
    try {
      checkCanceled(signal);
      const original = page.getViewport({ scale: 1 });
      const scale = dpi ? dpi / 72 : maxWidth / original.width;
      const viewport = page.getViewport({ scale });
      const width = Math.ceil(viewport.width - 1e-7);
      const height = Math.ceil(viewport.height - 1e-7);
      checkCanvasSize(width, height);
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('无法创建页面画布，请关闭其他占用内存的页面后重试。');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
      const library = await getPdfJs();
      checkCanceled(signal);
      renderTask = page.render({
        canvasContext: context, viewport,
        background: 'rgb(255,255,255)',
        annotationMode: library.AnnotationMode.ENABLE,
      });
      if (signal) {
        onAbort = () => renderTask.cancel();
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      }
      await renderTask.promise;
      checkCanceled(signal);
      return { width, height, pageNumber };
    } catch (error) {
      throw readableError(error);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      page.cleanup();
    }
  }

  async function renderPreview(file, { canvas, pageNumber = 1, maxWidth = 720, signal } = {}) {
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('缺少 PDF 预览画布。');
    if (!Number.isFinite(maxWidth) || maxWidth < 1 || maxWidth > MAX_DIMENSION) throw new Error('预览尺寸无效。');
    const handle = await acquireDocument(file, signal);
    try {
      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > handle.pdf.numPages) throw new Error('预览页码超出 PDF 页数。');
      return await renderPage(handle.pdf, pageNumber, canvas, { maxWidth, signal });
    } finally {
      handle.release();
    }
  }

  function toBlob(canvas, type) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片编码失败，可能是页面过大或内存不足。')), type, 0.92);
    });
  }

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let value = n;
        for (let k = 0; k < 8; k++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        crcTable[n] = value;
      }
    }
    let crc = 0xffffffff;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function setImageDpi(blob, format, dpi) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (format === 'png') {
      const view = new DataView(bytes.buffer);
      const chunk = new Uint8Array(21);
      const chunkView = new DataView(chunk.buffer);
      chunkView.setUint32(0, 9);
      chunk.set([112, 72, 89, 115], 4); // pHYs
      const density = Math.round(dpi / 0.0254);
      chunkView.setUint32(8, density);
      chunkView.setUint32(12, density);
      chunk[16] = 1;
      chunkView.setUint32(17, crc32(chunk.subarray(4, 17)));
      const parts = [bytes.subarray(0, 8)];
      let offset = 8;
      let inserted = false;
      while (offset + 12 <= bytes.length) {
        const length = view.getUint32(offset);
        const end = offset + length + 12;
        if (end > bytes.length) throw new Error('PNG 图片结构异常。');
        const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
        if (type !== 'pHYs') parts.push(bytes.subarray(offset, end));
        if (type === 'IHDR') { parts.push(chunk); inserted = true; }
        offset = end;
      }
      if (!inserted || offset !== bytes.length) throw new Error('PNG 图片结构异常。');
      return new Blob(parts, { type: 'image/png' });
    }
    // Update the canvas encoder's JFIF density, or insert a JFIF APP0 segment.
    const result = bytes.slice();
    let offset = 2;
    while (offset + 4 <= result.length && result[offset] === 0xff) {
      const marker = result[offset + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const length = (result[offset + 2] << 8) | result[offset + 3];
      if (length < 2 || offset + length + 2 > result.length) break;
      if (marker === 0xe0 && length >= 16 && String.fromCharCode(...result.subarray(offset + 4, offset + 9)) === 'JFIF\0') {
        result[offset + 11] = 1;
        const view = new DataView(result.buffer);
        view.setUint16(offset + 12, dpi);
        view.setUint16(offset + 14, dpi);
        return new Blob([result], { type: 'image/jpeg' });
      }
      offset += length + 2;
    }
    const jfif = new Uint8Array([255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 2, 1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255, 0, 0]);
    return new Blob([result.subarray(0, 2), jfif, result.subarray(2)], { type: 'image/jpeg' });
  }

  async function exportPdfImages(file, { pages, format = 'png', dpi = 150, signal, onProgress } = {}) {
    if (format !== 'png' && format !== 'jpg') throw new Error('请选择 PNG 或 JPG 格式。');
    if (![72, 150, 300].includes(dpi)) throw new Error('请选择 72、150 或 300 DPI。');
    const handle = await acquireDocument(file, signal);
    const result = [];
    let totalBytes = 0;
    try {
      if (!Array.isArray(pages) || !pages.length || pages.some(n => !Number.isInteger(n) || n < 1 || n > handle.pdf.numPages)) {
        throw new Error('导出页码无效或超出 PDF 页数。');
      }
      const stem = String(file.name || 'PDF').replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').replace(/[ .]+$/g, '').slice(0, 80) || 'PDF';
      const digits = Math.max(3, String(handle.pdf.numPages).length);
      for (let index = 0; index < pages.length; index++) {
        checkCanceled(signal);
        const pageNumber = pages[index];
        const canvas = document.createElement('canvas');
        try {
          const dimensions = await renderPage(handle.pdf, pageNumber, canvas, { dpi, signal });
          const blob = await setImageDpi(await toBlob(canvas, format === 'jpg' ? 'image/jpeg' : 'image/png'), format, dpi);
          checkCanceled(signal);
          totalBytes += blob.size;
          if (totalBytes > MAX_RESULT_BYTES) throw new Error('导出图片总大小超过 512 MB，请减少页数后分批导出。');
          result.push({ name: stem + '-第' + String(pageNumber).padStart(digits, '0') + '页.' + format,
            blob, pages: [pageNumber], ...dimensions });
        } finally {
          canvas.width = canvas.height = 0;
        }
        if (onProgress) await onProgress(index + 1, pages.length);
        checkCanceled(signal);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      return result;
    } finally {
      handle.release();
    }
  }

  function releaseAll() {
    for (const file of [...documents.keys()]) releaseFile(file);
  }

  window.TuyePdfRenderer = Object.freeze({ ready: getPdfJs, getPdfJs,
    renderPreview, exportPdfImages, releaseFile, releaseAll, version: VERSION });
  window.addEventListener('pagehide', () => {
    closed = true;
    releaseAll();
    for (const url of moduleUrls) URL.revokeObjectURL(url);
    workerEntryUrl = null;
    workerLibraryUrl = workerResources = null;
  });
})();
