(function () {
  'use strict';

  const MIN_ZOOM = 0.01;
  const MAX_ZOOM = 4;
  const MAX_PIXELS = 16 * 1024 * 1024;
  const MAX_SIDE = 8192;
  let instance = null;

  function create() {
    const dialog = document.createElement('dialog');
    dialog.id = 'preview-zoom-dialog';
    dialog.className = 'preview-zoom-dialog';
    dialog.setAttribute('aria-labelledby', 'preview-zoom-title');
    dialog.setAttribute('aria-describedby', 'preview-zoom-help');

    function element(tag, id, className, text) {
      const node = document.createElement(tag);
      if (id) node.id = 'preview-zoom-' + id;
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    }
    function button(id, text, label) {
      const node = element('button', id, 'preview-zoom-button', text);
      node.type = 'button';
      node.setAttribute('aria-label', label || text);
      node.title = label || text;
      return node;
    }

    const header = element('div', null, 'preview-zoom-header');
    const title = element('h2', 'title');
    const closeButton = button('close', '关闭', '关闭放大预览（Esc）');
    header.append(title, closeButton);
    const toolbar = element('div', null, 'preview-zoom-toolbar');
    toolbar.setAttribute('role', 'group');
    toolbar.setAttribute('aria-label', '预览缩放');
    const fitButton = button('fit', '适应窗口');
    const widthButton = button('width', '适合宽度');
    const actualButton = button('actual', '100%', '按预览原始像素显示');
    const outButton = button('out', '−', '缩小预览');
    const inButton = button('in', '+', '放大预览');
    const percent = element('output', 'percent', 'preview-zoom-percent', '100%');
    percent.setAttribute('aria-label', '当前缩放比例');
    const steps = element('div', null, 'preview-zoom-steps');
    steps.append(outButton, percent, inButton);
    toolbar.append(fitButton, widthButton, actualButton, steps);
    const viewport = element('div', 'viewport', 'preview-zoom-viewport');
    viewport.tabIndex = 0;
    viewport.setAttribute('aria-label', '预览内容，可滚动查看');
    const sheet = element('div', null, 'preview-zoom-sheet');
    let canvas = element('canvas', 'canvas', 'preview-zoom-canvas');
    canvas.setAttribute('role', 'img');
    sheet.append(canvas);
    viewport.append(sheet);
    const footer = element('div', null, 'preview-zoom-footer');
    const status = element('p', 'status');
    status.setAttribute('role', 'status');
    const help = element('p', 'help', null, '滚动查看细节 · + / − 缩放 · 0 原始大小 · F 适应窗口 · Esc 关闭');
    footer.append(status, help);
    dialog.append(header, toolbar, viewport, footer);
    document.body.append(dialog);

    let baseWidth = 0, baseHeight = 0, zoom = 1, mode = 'fit';
    let pdfFile = null, pdfPage = 1, opener = null;
    let request = 0, controller = null, timer = null;
    let returnFocus = true, disposed = false;
    const removers = [];

    function listen(node, type, callback) {
      node.addEventListener(type, callback);
      removers.push(() => node.removeEventListener(type, callback));
    }
    function setStatus(text, error = false) {
      status.textContent = text || '';
      status.classList.toggle('is-error', error);
    }
    function cancelRender() {
      request++;
      clearTimeout(timer);
      timer = null;
      controller?.abort();
      controller = null;
      viewport.setAttribute('aria-busy', 'false');
    }
    function normalStatus() {
      return pdfFile ? `PDF 预览 · 第 ${pdfPage} 页` : '图片按当前裁剪和旋转显示。';
    }
    function updateControls() {
      percent.value = Math.round(zoom * 100) + '%';
      percent.textContent = percent.value;
      outButton.disabled = zoom <= MIN_ZOOM + 1e-6;
      inButton.disabled = zoom >= MAX_ZOOM - 1e-6;
      fitButton.setAttribute('aria-pressed', String(mode === 'fit'));
      widthButton.setAttribute('aria-pressed', String(mode === 'width'));
      actualButton.setAttribute('aria-pressed', String(mode === 'actual'));
    }
    function sizeCanvas(node) {
      node.id = 'preview-zoom-canvas';
      node.className = 'preview-zoom-canvas';
      node.style.width = baseWidth * zoom + 'px';
      node.style.height = baseHeight * zoom + 'px';
      node.setAttribute('role', 'img');
      node.setAttribute('aria-label', title.textContent);
    }
    function fitScale(widthOnly = false) {
      const horizontal = Math.max(1, viewport.clientWidth - 40) / baseWidth;
      const vertical = Math.max(1, viewport.clientHeight - 40) / baseHeight;
      return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, widthOnly ? horizontal : Math.min(horizontal, vertical)));
    }
    async function renderPdf() {
      timer = null;
      if (!dialog.open || !pdfFile) return;
      const aspect = baseHeight / baseWidth;
      const desired = Math.ceil(baseWidth * zoom * Math.min(2, window.devicePixelRatio || 1));
      const cap = Math.max(1, Math.floor(Math.min(MAX_SIDE, MAX_SIDE / aspect, Math.sqrt(MAX_PIXELS / aspect))) - 2);
      const width = Math.min(desired, cap);
      const limited = desired > cap;
      if (width <= canvas.width) {
        setStatus(limited ? '已达到预览清晰度上限。' : normalStatus());
        return;
      }
      const renderer = window.TuyePdfRenderer;
      if (typeof renderer?.renderPreview !== 'function') {
        setStatus('无法加载更清晰的 PDF 预览，当前画面仍可缩放。', true);
        return;
      }
      const id = ++request;
      const control = controller = new AbortController();
      const file = pdfFile, pageNumber = pdfPage;
      const staging = document.createElement('canvas');
      let adopted = false;
      viewport.setAttribute('aria-busy', 'true');
      setStatus('正在加载清晰预览…');
      try {
        await renderer.renderPreview(file, { canvas: staging, pageNumber, maxWidth: width, signal: control.signal });
        if (control.signal.aborted || id !== request || !dialog.open) return;
        const left = viewport.scrollLeft, top = viewport.scrollTop;
        const previous = canvas;
        sizeCanvas(staging);
        previous.replaceWith(staging);
        canvas = staging;
        adopted = true;
        previous.width = previous.height = 0;
        viewport.scrollLeft = left;
        viewport.scrollTop = top;
        setStatus(limited ? '已达到预览清晰度上限。' : normalStatus());
      } catch (error) {
        if (!control.signal.aborted && id === request && dialog.open) {
          setStatus('清晰预览未加载成功，当前画面仍可缩放。' + (error?.message ? ' ' + error.message : ''), true);
        }
      } finally {
        if (!adopted) staging.width = staging.height = 0;
        if (id === request) {
          controller = null;
          viewport.setAttribute('aria-busy', 'false');
        }
      }
    }
    function scheduleRender() {
      cancelRender();
      if (pdfFile) timer = setTimeout(renderPdf, 120);
    }
    function setZoom(value, nextMode, center = true) {
      if (!dialog.open || !baseWidth || !baseHeight) return;
      const old = canvas.getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (box.left + viewport.clientWidth / 2 - old.left) / Math.max(1, old.width)));
      const y = Math.max(0, Math.min(1, (box.top + viewport.clientHeight / 2 - old.top) / Math.max(1, old.height)));
      zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
      mode = nextMode;
      sizeCanvas(canvas);
      updateControls();
      if (center) {
        const next = canvas.getBoundingClientRect();
        viewport.scrollLeft += next.left + x * next.width - box.left - viewport.clientWidth / 2;
        viewport.scrollTop += next.top + y * next.height - box.top - viewport.clientHeight / 2;
      } else {
        viewport.scrollLeft = viewport.scrollTop = 0;
      }
      scheduleRender();
    }
    function fit(widthOnly = false) {
      setZoom(fitScale(widthOnly), widthOnly ? 'width' : 'fit', false);
    }
    function clean() {
      cancelRender();
      pdfFile = null;
      canvas.width = canvas.height = 0;
      baseWidth = baseHeight = 0;
      document.documentElement.classList.remove('preview-zoom-open');
      const target = opener;
      opener = null;
      if (returnFocus && target?.isConnected && !target.disabled) target.focus({ preventScroll: true });
      returnFocus = true;
    }
    function close(options = {}) {
      returnFocus = options.returnFocus !== false;
      if (dialog.open) dialog.close();
      clean();
    }
    function open({ canvas: source, title: label, file, pageNumber } = {}) {
      if (disposed || !(source instanceof HTMLCanvasElement) || source.width < 1 || source.height < 1 ||
          source.width * source.height > 32 * 1024 * 1024) return false;
      const wasOpen = dialog.open;
      const target = document.activeElement;
      cancelRender();
      if (!wasOpen || !dialog.contains(target)) opener = target;
      baseWidth = source.width;
      baseHeight = source.height;
      pdfFile = file instanceof Blob && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) &&
        Number.isInteger(pageNumber) && pageNumber > 0 ? file : null;
      pdfPage = pdfFile ? pageNumber : 1;
      title.textContent = String(label || file?.name || '放大预览');
      title.title = title.textContent;
      canvas.width = baseWidth;
      canvas.height = baseHeight;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) { clean(); return false; }
      context.fillStyle = '#fff';
      context.fillRect(0, 0, baseWidth, baseHeight);
      context.drawImage(source, 0, 0);
      setStatus(normalStatus());
      try {
        if (!wasOpen) dialog.showModal();
      } catch {
        clean();
        return false;
      }
      document.documentElement.classList.add('preview-zoom-open');
      fit();
      closeButton.focus({ preventScroll: true });
      return true;
    }
    function destroy() {
      if (disposed) return;
      close({ returnFocus: false });
      clean();
      disposed = true;
      for (const remove of removers) remove();
      dialog.remove();
    }

    listen(closeButton, 'click', () => close());
    listen(fitButton, 'click', () => fit());
    listen(widthButton, 'click', () => fit(true));
    listen(actualButton, 'click', () => setZoom(1, 'actual'));
    listen(outButton, 'click', () => setZoom(zoom / 1.25, 'manual'));
    listen(inButton, 'click', () => setZoom(zoom * 1.25, 'manual'));
    listen(dialog, 'cancel', event => { event.preventDefault(); close(); });
    listen(dialog, 'close', () => { if (!dialog.open && baseWidth) clean(); });
    listen(dialog, 'click', event => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
    });
    listen(dialog, 'keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      if (event.key === '+' || event.key === '=') { event.preventDefault(); setZoom(zoom * 1.25, 'manual'); }
      else if (event.key === '-') { event.preventDefault(); setZoom(zoom / 1.25, 'manual'); }
      else if (event.key === '0') { event.preventDefault(); setZoom(1, 'actual'); }
      else if (event.key.toLowerCase() === 'f') { event.preventDefault(); fit(); }
    });
    listen(window, 'resize', () => {
      if (!dialog.open) return;
      if (mode === 'fit' || mode === 'width') fit(mode === 'width');
      else scheduleRender();
    });
    return { open, close, destroy };
  }

  window.TuyePreviewZoom = Object.freeze({
    open(options) { instance ||= create(); return instance.open(options); },
    close(options) { instance?.close(options); },
    destroy() { instance?.destroy(); instance = null; },
  });
  window.addEventListener('pagehide', () => instance?.close({ returnFocus: false }));
})();
