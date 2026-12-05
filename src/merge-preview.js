(function () {
  'use strict';

  /**
   * Inline merge preview; it never changes a PDF's pages or export settings.
   *
   * create({ elements, getItems, isBusy, inspectPdf, getRenderer,
   *          onEdit, onSelect, onMetadata })
   *
   * elements: { panel, title, empty, canvas, notice, pdfControls,
   *   pdfPrevious, pdfNext, pdfPosition, imageControls, rotateButton,
   *   cropButton, resetCropButton, cropControls, cropInputs,
   *   applyCropButton, cancelCropButton }. cropInputs are left/right/top/bottom.
   * getItems returns the live ordered array of {id,file,type,url,rotation,crop}.
   * inspectPdf(file,{signal}) returns {pageCount}; getRenderer is a lazy getter
   * for TuyePdfRenderer. onEdit(item,kind) invalidates output and updates the
   * list; onSelect(id) highlights its row; onMetadata(item) refreshes its count.
   *
   * select(id,{pdfPage}?) selects a file. sync() follows list changes and busy
   * state, choosing the first/nearest remaining file when necessary. Reordering
   * and suspend()/resume() preserve the selected PDF page. clear()/destroy()
   * cancel decoding/rendering and release owned image/PDF preview resources.
   */
  function create(options) {
    const e = options.elements;
    for (const key of ['panel', 'title', 'empty', 'canvas', 'notice']) {
      if (!e?.[key]) throw new Error('缺少合并预览控件：' + key);
    }
    if (typeof options.getItems !== 'function') throw new Error('缺少合并文件列表。');
    const inputs = e.cropInputs || [];
    const fullCrop = () => ({ x: 0, y: 0, width: 1, height: 1 });
    const removers = [], rememberedPages = new Map();
    let selectedId = null, lastIndex = 0, pageNumber = 1;
    let decodedImage = null, activePdfFile = null;
    let controller = null, request = 0, renderedFile = null, renderedSignature = '';
    let active = true, destroyed = false, cropping = false, draftCrop = null;
    let validDraft = true, cropStart = null, cropPointerId = null;

    const list = () => options.getItems();
    const currentItem = () => list().find(item => item.id === selectedId);
    const busy = () => !!options.isBusy?.();
    const renderer = () => options.getRenderer?.() || window.TuyePdfRenderer;
    const signature = item => `${item.type}:${item.rotation || 0}:${JSON.stringify(item.crop || null)}`;
    const pageCount = item => Number.isInteger(item?.pageCount) && item.pageCount > 0 ? item.pageCount : 0;
    const setHidden = (element, hidden) => { if (element) element.hidden = hidden; };
    const setDisabled = (element, disabled) => { if (element) element.disabled = disabled; };

    function listen(element, event, handler) {
      if (!element) return;
      element.addEventListener(event, handler);
      removers.push(() => element.removeEventListener(event, handler));
    }
    function notice(message = '', tone = '') {
      e.notice.textContent = message;
      e.notice.dataset.tone = tone;
    }
    function resetCropEditing() {
      if (cropPointerId !== null && e.canvas.hasPointerCapture?.(cropPointerId)) {
        try { e.canvas.releasePointerCapture(cropPointerId); } catch { /* already released */ }
      }
      cropPointerId = cropStart = null;
      cropping = false;
      draftCrop = null;
      validDraft = true;
      e.canvas.classList.remove('is-cropping');
      setHidden(e.cropControls, true);
    }
    function releaseWork({ clearCanvas = false } = {}) {
      ++request;
      controller?.abort();
      controller = null;
      if (decodedImage) decodedImage.src = '';
      decodedImage = null;
      if (activePdfFile) renderer()?.releaseFile?.(activePdfFile);
      activePdfFile = null;
      renderedFile = null;
      renderedSignature = '';
      resetCropEditing();
      if (clearCanvas) {
        e.canvas.width = e.canvas.height = 0;
        e.canvas.hidden = true;
      }
    }
    function updateControls() {
      const item = currentItem(), isPdf = item?.type === 'pdf';
      const locked = !active || destroyed || busy();
      const hasImage = !!item && !isPdf && !!decodedImage;
      e.title.hidden = !item;
      e.title.textContent = item?.file.name || '';
      e.title.title = item?.file.name || '';
      setHidden(e.imageControls, !item || isPdf);
      setHidden(e.pdfControls, !item || !isPdf);
      setHidden(e.resetCropButton, !hasImage || !item.crop || cropping);
      setDisabled(e.rotateButton, locked || !hasImage || cropping);
      setDisabled(e.cropButton, locked || !hasImage || cropping);
      setDisabled(e.resetCropButton, locked || !hasImage || cropping);
      setDisabled(e.applyCropButton, locked || !cropping || !validDraft);
      setDisabled(e.cancelCropButton, locked || !cropping);
      for (const input of inputs) input.disabled = locked || !cropping;
      const count = pageCount(item);
      setDisabled(e.pdfPrevious, locked || !isPdf || !count || pageNumber <= 1);
      setDisabled(e.pdfNext, locked || !isPdf || !count || pageNumber >= count);
      if (e.pdfPosition) e.pdfPosition.textContent = count ? `第 ${pageNumber} / ${count} 页` : '正在读取页数…';
      options.onPreviewState?.(item, pageNumber, locked, !e.canvas.hidden && !cropping);
    }
    function isCurrent(token, item, control) {
      return !destroyed && active && !busy() && request === token && controller === control &&
        !control.signal.aborted && currentItem()?.id === item.id && currentItem()?.file === item.file;
    }

    async function decodeImage(item, signal) {
      const image = new Image();
      let onAbort;
      try {
        await Promise.race([
          (async () => { image.src = item.url; await image.decode(); })(),
          new Promise((_, reject) => {
            onAbort = () => { image.src = ''; reject(new DOMException('已取消预览。', 'AbortError')); };
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
          }),
        ]);
        if (signal.aborted) throw new DOMException('已取消预览。', 'AbortError');
        if (!image.naturalWidth || !image.naturalHeight) throw new Error('图片尺寸无效。');
        return image;
      } catch (error) {
        image.src = '';
        throw error;
      } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
      }
    }

    function drawImageFrame() {
      const item = currentItem(), image = decodedImage;
      if (!item || item.type === 'pdf' || !image) return;
      const crop = cropping ? fullCrop() : item.crop || fullCrop();
      if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) ||
          crop.x < 0 || crop.y < 0 || crop.width <= 0 || crop.height <= 0 ||
          crop.x + crop.width > 1.000001 || crop.y + crop.height > 1.000001) {
        throw new Error('裁剪区域无效，请恢复完整图片后重试。');
      }
      const x = Math.round(crop.x * image.naturalWidth), y = Math.round(crop.y * image.naturalHeight);
      const width = Math.max(1, Math.round((crop.x + crop.width) * image.naturalWidth) - x);
      const height = Math.max(1, Math.round((crop.y + crop.height) * image.naturalHeight) - y);
      const rotation = cropping ? 0 : ((Number(item.rotation) || 0) % 360 + 360) % 360;
      const swap = rotation % 180 !== 0;
      const outputWidth = swap ? height : width, outputHeight = swap ? width : height;
      const scale = Math.min(1, 2048 / Math.max(outputWidth, outputHeight));
      e.canvas.width = Math.max(1, Math.round(outputWidth * scale));
      e.canvas.height = Math.max(1, Math.round(outputHeight * scale));
      const context = e.canvas.getContext('2d');
      if (!context) throw new Error('无法创建图片预览，请关闭其他占用内存的页面后重试。');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, e.canvas.width, e.canvas.height);
      context.save();
      context.translate(e.canvas.width / 2, e.canvas.height / 2);
      context.rotate(rotation * Math.PI / 180);
      context.drawImage(image, x, y, width, height, -width * scale / 2, -height * scale / 2, width * scale, height * scale);
      context.restore();
      e.canvas.classList.toggle('is-cropping', cropping);
      if (cropping && draftCrop) {
        const left = draftCrop.x * e.canvas.width, top = draftCrop.y * e.canvas.height;
        const right = left + draftCrop.width * e.canvas.width, bottom = top + draftCrop.height * e.canvas.height;
        context.fillStyle = '#172b2b99';
        context.fillRect(0, 0, e.canvas.width, top);
        context.fillRect(0, bottom, e.canvas.width, e.canvas.height - bottom);
        context.fillRect(0, top, left, bottom - top);
        context.fillRect(right, top, e.canvas.width - right, bottom - top);
        context.strokeStyle = '#46cf9a';
        context.lineWidth = Math.max(2, e.canvas.width / 500);
        context.strokeRect(left, top, right - left, bottom - top);
      }
      e.canvas.hidden = false;
      e.empty.hidden = true;
    }

    async function renderCurrent() {
      const item = currentItem();
      if (!item || !active || destroyed || busy()) return;
      const oldPdfFile = activePdfFile;
      ++request;
      controller?.abort();
      if (decodedImage) decodedImage.src = '';
      decodedImage = null;
      resetCropEditing();
      if (oldPdfFile && (item.type !== 'pdf' || oldPdfFile !== item.file)) renderer()?.releaseFile?.(oldPdfFile);
      activePdfFile = item.type === 'pdf' ? item.file : null;
      const control = controller = new AbortController(), token = request;
      renderedFile = item.file;
      renderedSignature = signature(item);
      e.canvas.hidden = true;
      e.canvas.width = e.canvas.height = 0;
      e.empty.hidden = false;
      e.empty.textContent = '正在加载预览…';
      notice();
      updateControls();
      let staging = null, image = null;
      try {
        if (item.type === 'pdf') {
          if (!pageCount(item)) {
            if (typeof options.inspectPdf !== 'function') throw new Error('无法读取 PDF 页数，请重新加载程序。');
            const metadata = await options.inspectPdf(item.file, { signal: control.signal });
            if (!isCurrent(token, item, control)) return;
            if (!Number.isInteger(metadata.pageCount) || metadata.pageCount < 1) throw new Error('该 PDF 没有可预览的页面。');
            item.pageCount = metadata.pageCount;
            options.onMetadata?.(item);
          }
          if (!isCurrent(token, item, control)) return;
          pageNumber = Math.max(1, Math.min(pageCount(item), pageNumber));
          rememberedPages.set(item.id, pageNumber);
          updateControls();
          const pdfRenderer = renderer();
          if (!pdfRenderer?.renderPreview) throw new Error('缺少 PDF 预览组件，请重新加载程序。');
          staging = document.createElement('canvas');
          await pdfRenderer.renderPreview(item.file, { canvas: staging, pageNumber, maxWidth: 1100, signal: control.signal });
          if (!isCurrent(token, item, control)) return;
          e.canvas.width = staging.width;
          e.canvas.height = staging.height;
          const context = e.canvas.getContext('2d');
          if (!context) throw new Error('无法创建 PDF 预览，请关闭其他占用内存的页面后重试。');
          context.drawImage(staging, 0, 0);
          e.canvas.hidden = false;
          e.empty.hidden = true;
        } else {
          image = await decodeImage(item, control.signal);
          if (!isCurrent(token, item, control)) return;
          decodedImage = image;
          drawImageFrame();
        }
      } catch (error) {
        if (!isCurrent(token, item, control)) return;
        e.canvas.hidden = true;
        e.canvas.width = e.canvas.height = 0;
        e.empty.hidden = false;
        e.empty.textContent = '这个文件暂时无法预览。';
        notice(item.type === 'pdf' ? error.message || '无法预览这个 PDF，请检查原文件。' : error.message === '裁剪区域无效，请恢复完整图片后重试。' ? error.message : '图片无法预览，请检查文件是否能正常打开。', 'error');
      } finally {
        if (staging) staging.width = staging.height = 0;
        if (image && decodedImage !== image) image.src = '';
        if (isCurrent(token, item, control)) updateControls();
      }
    }

    function select(id, { pdfPage } = {}) {
      if (destroyed) return Promise.resolve();
      const item = list().find(entry => entry.id === id);
      if (!item) { clear(); return Promise.resolve(); }
      const changed = selectedId !== id;
      selectedId = id;
      lastIndex = list().indexOf(item);
      if (Number.isInteger(pdfPage) && pdfPage > 0) pageNumber = pdfPage;
      else if (changed) pageNumber = rememberedPages.get(id) || 1;
      options.onSelect?.(selectedId);
      updateControls();
      return renderCurrent();
    }
    function sync() {
      if (destroyed) return Promise.resolve();
      const entries = list();
      const ids = new Set(entries.map(item => item.id));
      for (const id of rememberedPages.keys()) if (!ids.has(id)) rememberedPages.delete(id);
      if (!entries.length) { clear(); return Promise.resolve(); }
      const item = currentItem();
      if (!item) return select(entries[Math.min(lastIndex, entries.length - 1)].id);
      lastIndex = entries.indexOf(item);
      updateControls();
      if (!active || busy()) {
        if (controller || decodedImage || activePdfFile) releaseWork();
        updateControls();
        return Promise.resolve();
      }
      if (renderedFile !== item.file || renderedSignature !== signature(item)) return renderCurrent();
      return Promise.resolve();
    }
    function clear() {
      releaseWork({ clearCanvas: true });
      selectedId = null;
      lastIndex = 0;
      pageNumber = 1;
      rememberedPages.clear();
      notice();
      e.empty.hidden = false;
      e.empty.textContent = '添加文件后，点击左侧列表查看预览。';
      updateControls();
      options.onSelect?.(null);
    }
    function suspend() {
      active = false;
      releaseWork({ clearCanvas: true });
      updateControls();
    }
    function resume() {
      if (destroyed) return Promise.resolve();
      active = true;
      return sync();
    }
    function changed(kind) {
      const item = currentItem();
      if (!item) return;
      resetCropEditing();
      renderedSignature = '';
      options.onEdit?.(item, kind);
      return sync();
    }
    function syncCropInputs() {
      const edges = [draftCrop.x, 1 - draftCrop.x - draftCrop.width, draftCrop.y, 1 - draftCrop.y - draftCrop.height];
      inputs.forEach((input, index) => { input.value = (Math.max(0, edges[index]) * 100).toFixed(1); });
    }
    function cancelCrop() {
      if (!cropping) return;
      resetCropEditing();
      notice();
      drawImageFrame();
      updateControls();
    }
    function movePdfPage(offset) {
      const item = currentItem();
      if (!item || item.type !== 'pdf' || busy() || !active || !pageCount(item)) return;
      const next = Math.max(1, Math.min(pageCount(item), pageNumber + offset));
      if (next === pageNumber) return;
      pageNumber = next;
      rememberedPages.set(item.id, next);
      renderCurrent();
    }

    listen(e.rotateButton, 'click', () => {
      const item = currentItem();
      if (!item || item.type === 'pdf' || busy() || !decodedImage || cropping) return;
      options.beforeEdit?.('rotate');
      item.rotation = ((item.rotation || 0) + 90) % 360;
      changed('rotate');
    });
    listen(e.cropButton, 'click', () => {
      const item = currentItem();
      if (!item || item.type === 'pdf' || busy() || !decodedImage || cropping) return;
      draftCrop = { ...(item.crop || fullCrop()) };
      cropping = true;
      validDraft = true;
      setHidden(e.cropControls, false);
      syncCropInputs();
      drawImageFrame();
      updateControls();
      notice('拖动选出需要保留的区域。裁剪按图片原始方向显示，确认后应用旋转。');
    });
    for (const input of inputs) listen(input, 'input', () => {
      if (!cropping || busy()) return;
      const [left, right, top, bottom] = inputs.map(element => Number(element.value) / 100);
      validDraft = [left, right, top, bottom].every(value => Number.isFinite(value) && value >= 0 && value < 1) && left + right < 1 && top + bottom < 1;
      if (!validDraft) notice('两侧裁去的比例之和需要小于 100%。', 'error');
      else {
        draftCrop = { x: left, y: top, width: 1 - left - right, height: 1 - top - bottom };
        drawImageFrame();
        notice();
      }
      updateControls();
    });
    function canvasPoint(event) {
      const box = e.canvas.getBoundingClientRect();
      return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
        y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) };
    }
    listen(e.canvas, 'pointerdown', event => {
      if (!cropping || busy() || (event.pointerType === 'mouse' && event.button !== 0)) return;
      event.preventDefault();
      cropStart = canvasPoint(event);
      cropPointerId = event.pointerId;
      e.canvas.setPointerCapture(event.pointerId);
    });
    listen(e.canvas, 'pointermove', event => {
      if (!cropping || !cropStart || cropPointerId !== event.pointerId || busy()) return;
      const end = canvasPoint(event), x = Math.min(.999, cropStart.x, end.x), y = Math.min(.999, cropStart.y, end.y);
      draftCrop = { x, y, width: Math.min(1 - x, Math.max(.001, Math.abs(end.x - cropStart.x))),
        height: Math.min(1 - y, Math.max(.001, Math.abs(end.y - cropStart.y))) };
      validDraft = true;
      syncCropInputs();
      drawImageFrame();
      updateControls();
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(e.canvas, event, () => { cropStart = cropPointerId = null; });
    listen(e.applyCropButton, 'click', () => {
      const item = currentItem();
      if (!item || !cropping || !draftCrop || !validDraft || busy()) return;
      options.beforeEdit?.('crop');
      item.crop = { ...draftCrop };
      changed('crop');
    });
    listen(e.cancelCropButton, 'click', cancelCrop);
    listen(e.resetCropButton, 'click', () => {
      const item = currentItem();
      if (!item || item.type === 'pdf' || busy() || cropping) return;
      options.beforeEdit?.('reset-crop');
      item.crop = null;
      changed('reset-crop');
    });
    listen(e.pdfPrevious, 'click', () => movePdfPage(-1));
    listen(e.pdfNext, 'click', () => movePdfPage(1));
    listen(e.panel, 'keydown', event => {
      if (event.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      if (event.key === 'Escape' && cropping) { event.preventDefault(); cancelCrop(); return; }
      if (!cropping && currentItem()?.type === 'pdf' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        movePdfPage(event.key === 'ArrowLeft' ? -1 : 1);
      }
    });
    function destroy() {
      if (destroyed) return;
      clear();
      destroyed = true;
      for (const remove of removers) remove();
    }
    // The host owns pagehide/pageshow so a bfcache restore can resume this
    // instance. destroy() is only for permanently removing the preview UI.
    clear();
    return Object.freeze({ select, sync, suspend, resume, clear, destroy,
      getSelectedId: () => selectedId, getPageNumber: () => pageNumber, isCropEditing: () => cropping });
  }

  window.TuyeMergePreview = Object.freeze({ create });
})();
