(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const mergeTab = $('merge-tab'), splitTab = $('split-tab');
  const mergePanel = $('merge-panel'), splitPanel = $('split-panel');
  const input = $('split-file-input'), drop = $('split-drop');
  const format = $('split-format'), mode = $('split-mode'), ranges = $('split-ranges');
  const dpi = $('split-dpi'), nameInput = $('split-name'), consent = $('split-consent');
  const exportButton = $('split-export'), exportLabel = $('split-export-label');
  const retry = $('split-retry'), cancel = $('split-cancel');
  const progress = $('split-progress'), notice = $('split-notice'), sourceNotice = $('split-source-notice');
  const previewCanvas = $('split-preview-canvas'), previewEmpty = $('split-preview-empty');
  let source = null, info = null, currentPage = 1;
  let processing = false, loading = false, sequence = 0;
  let loadController = null, exportController = null, previewController = null;
  let encodedCache = null, downloadCache = null;
  let previousFormat = 'pdf';
  const savedRanges = { pdf: '', image: '' };

  function setTool(tool, focus = false) {
    if (busy || readingClipboard || processing || loading) return;
    const split = tool === 'split';
    mergePanel.hidden = split;
    splitPanel.hidden = !split;
    mergeTab.setAttribute('aria-selected', String(!split));
    splitTab.setAttribute('aria-selected', String(split));
    mergeTab.tabIndex = split ? -1 : 0;
    splitTab.tabIndex = split ? 0 : -1;
    $('tool-heading').textContent = split ? 'PDF 拆分与图片导出' : '图片与 PDF 合并';
    $('tool-description').textContent = split ? '拆成多份 PDF，或把每一页导出为图片' : '消费截图、发票 PDF，按顺序整理成一份文件';
    if (focus) (split ? splitTab : mergeTab).focus();
  }
  mergeTab.addEventListener('click', () => setTool('merge'));
  splitTab.addEventListener('click', () => setTool('split'));
  for (const tab of [mergeTab, splitTab]) tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    setTool(event.key === 'Home' ? 'merge' : event.key === 'End' ? 'split' : tab === mergeTab ? 'split' : 'merge', true);
  });

  function prefix() {
    const name = nameInput.value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0, 80) || '拆分文件';
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? '_' + name : name;
  }
  function clearResult(clearEncoded = true) {
    if (clearEncoded) encodedCache = null;
    downloadCache = null;
    retry.hidden = !encodedCache;
    window.nativeReleasePdf?.();
    setNotice(notice);
  }
  function plan() {
    if (!info) throw new Error('请先选择一个 PDF。');
    const all = Array.from({ length: info.pageCount }, (_, index) => index + 1);
    if (format.value === 'pdf') {
      const groups = mode.value === 'pages' ? all.map(page => [page]) : window.TuyeSplit.parsePageGroups(ranges.value, info.pageCount, { mode: 'ranges' });
      return { groups, pages: groups.flat(), count: groups.length };
    }
    const groups = ranges.value.trim() ? window.TuyeSplit.parsePageGroups(ranges.value, info.pageCount, { mode: 'ranges', deduplicate: true }) : [all];
    const pages = [...new Set(groups.flat())];
    return { groups: pages.map(page => [page]), pages, count: pages.length };
  }
  function update() {
    const isPdf = format.value === 'pdf';
    $('split-mode-field').hidden = !isPdf;
    $('split-ranges-field').hidden = isPdf && mode.value === 'pages';
    $('split-dpi-field').hidden = isPdf;
    $('split-ranges-label').textContent = isPdf ? '页码分组' : '导出页码（留空为全部）';
    ranges.placeholder = isPdf ? '1-3; 4-6' : '例如 1,3-5；留空导出全部';
    $('split-ranges-help').textContent = isPdf ? '分号或换行分组，每组一个 PDF。例如 1-3; 4-6。组内可用逗号选页，如 1,3-5。' : '每页一张图片。可输入 1,3-5，按填写顺序导出；重复页码只导出一次。';
    const needsConsent = isPdf && !!(info?.hasForms || info?.hasSignatures);
    $('split-consent-field').hidden = !needsConsent;
    const locked = processing || loading;
    for (const control of [input, format, mode, ranges, dpi, nameInput, consent, $('split-clear')]) control.disabled = locked;
    $('split-clear').disabled = locked || !source;
    $('split-preview-prev').disabled = locked || !info || currentPage <= 1;
    $('split-preview-next').disabled = locked || !info || currentPage >= info.pageCount;
    drop.setAttribute('aria-disabled', String(locked));
    mergeTab.disabled = locked;
    splitTab.disabled = locked || busy;
    cancel.hidden = !locked;
    retry.hidden = !encodedCache || locked;
    if (!processing) exportLabel.textContent = desktopHost ? '处理并保存' : '处理并下载';
    exportButton.disabled = locked || !info || (needsConsent && !consent.checked);
    $('split-plan').dataset.tone = '';
    if (!info) {
      $('split-plan').textContent = loading ? '正在读取 PDF…' : '添加一个 PDF，即可设置输出内容。';
      return;
    }
    try {
      const job = plan();
      $('split-plan').textContent = `将生成 ${job.count} 个 ${isPdf ? 'PDF' : format.value.toUpperCase()} 文件${isPdf ? `，共 ${job.pages.length} 页` : ''}。${job.count > 1 ? '打包为 ZIP，一次保存。' : '直接保存该文件。'}`;
      if (needsConsent && !consent.checked) $('split-plan').textContent += ' 请先确认生成表单或签名页面的副本。';
    } catch (error) {
      exportButton.disabled = true;
      $('split-plan').textContent = error.message;
      $('split-plan').dataset.tone = 'error';
    }
  }

  async function showPreview(page) {
    if (!source || !info) return;
    previewController?.abort();
    previewController = new AbortController();
    const control = previewController, selectedSource = source;
    currentPage = Math.min(info.pageCount, Math.max(1, page));
    $('split-preview-controls').hidden = false;
    $('split-preview-position').textContent = `第 ${currentPage} / ${info.pageCount} 页`;
    $('split-preview-prev').disabled = currentPage === 1;
    $('split-preview-next').disabled = currentPage === info.pageCount;
    previewCanvas.hidden = true;
    previewEmpty.hidden = false;
    previewEmpty.textContent = '正在渲染页面…';
    try {
      // Separate target canvases prevent an older, canceled render from painting
      // over the latest selection while its worker is winding down.
      const staging = document.createElement('canvas');
      await window.TuyePdfRenderer.renderPreview(selectedSource, { canvas: staging, pageNumber: currentPage, maxWidth: 850, signal: control.signal });
      if (control.signal.aborted || selectedSource !== source || previewController !== control) return;
      previewCanvas.width = staging.width;
      previewCanvas.height = staging.height;
      previewCanvas.getContext('2d').drawImage(staging, 0, 0);
      staging.width = staging.height = 0;
      previewCanvas.hidden = false;
      previewEmpty.hidden = true;
    } catch (error) {
      if (control.signal.aborted || selectedSource !== source || previewController !== control) return;
      previewEmpty.textContent = '本页暂时无法预览。仍可尝试拆分 PDF；图片导出时会检查页面。';
      setNotice(sourceNotice, error.message || '无法预览这一页。', 'error');
    }
  }
  function resetSource() {
    ++sequence;
    loadController?.abort();
    previewController?.abort();
    if (source) window.TuyePdfRenderer.releaseFile?.(source);
    source = info = null;
    clearResult();
    $('split-file-info').hidden = true;
    $('split-preview-controls').hidden = true;
    previewCanvas.hidden = true;
    previewCanvas.width = previewCanvas.height = 0;
    previewEmpty.hidden = false;
    previewEmpty.textContent = '添加 PDF 后，可在这里查看页面。';
    consent.checked = false;
    ranges.value = '';
    savedRanges.pdf = savedRanges.image = '';
    mode.value = 'pages';
    setNotice(sourceNotice);
    update();
  }
  async function selectSource(files) {
    if (processing || loading || !files?.length) return;
    if (files.length !== 1) { setNotice(sourceNotice, '请一次选择一个 PDF。', 'error'); return; }
    const file = files[0];
    resetSource();
    if (!file.size || !(/\.pdf$/i.test(file.name) || file.type === 'application/pdf')) {
      setNotice(sourceNotice, '请选择一个非空的 PDF 文件。', 'error'); return;
    }
    source = file;
    const request = ++sequence;
    loadController = new AbortController();
    loading = true;
    update();
    try {
      const result = await window.TuyeSplit.inspectPdf(file, { signal: loadController.signal });
      if (request !== sequence) return;
      info = result;
      nameInput.value = file.name.replace(/\.pdf$/i, '').slice(0, 74) + '-拆分';
      $('split-file-info').hidden = false;
      $('split-file-name').textContent = file.name;
      $('split-file-detail').textContent = `${info.pageCount} 页 · ${fileSize(file.size)}`;
      showPreview(1);
    } catch (error) {
      if (request !== sequence) return;
      source = info = null;
      setNotice(sourceNotice, error.name === 'AbortError' ? '已取消读取，请重新选择 PDF。' : error.message || '无法读取这个 PDF。', error.name === 'AbortError' ? '' : 'error');
    } finally {
      if (request === sequence) { loading = false; loadController = null; cancel.disabled = false; update(); }
    }
  }

  input.addEventListener('change', () => { selectSource(input.files); input.value = ''; });
  drop.addEventListener('click', () => { if (!processing && !loading) input.click(); });
  drop.addEventListener('keydown', event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); if (!processing && !loading) input.click(); } });
  drop.addEventListener('dragover', event => { if (!processing && !loading && event.dataTransfer.types.includes('Files')) { event.preventDefault(); drop.classList.add('is-over'); } });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('is-over'); selectSource(event.dataTransfer.files); });
  $('split-clear').addEventListener('click', resetSource);
  $('split-preview-prev').addEventListener('click', () => showPreview(currentPage - 1));
  $('split-preview-next').addEventListener('click', () => showPreview(currentPage + 1));
  for (const control of [mode, ranges, dpi, consent]) control.addEventListener(control === ranges ? 'input' : 'change', () => { clearResult(); update(); });
  format.addEventListener('change', () => {
    savedRanges[previousFormat === 'pdf' ? 'pdf' : 'image'] = ranges.value;
    ranges.value = savedRanges[format.value === 'pdf' ? 'pdf' : 'image'];
    previousFormat = format.value;
    clearResult();
    update();
  });
  nameInput.addEventListener('input', () => { clearResult(false); update(); });

  async function saveResult(signal) {
    const base = prefix(), extension = format.value;
    const files = encodedCache.map((file, index) => ({ ...file, name: `${base}_${extension === 'pdf' ? 'part' + String(index + 1).padStart(3, '0') : 'p' + String(file.pages?.[0] || file.pageNumber || index + 1).padStart(3, '0')}.${extension}` }));
    if (!downloadCache || downloadCache.prefix !== base) {
      exportLabel.textContent = files.length > 1 ? '正在打包 ZIP…' : '正在准备文件…';
      const blob = files.length > 1 ? await window.TuyeSplit.createZip(files, { signal }) : files[0].blob;
      throwIfCanceled(signal);
      downloadCache = { prefix: base, blob, name: files.length > 1 ? `${base}.zip` : files[0].name, count: files.length };
    }
    cancel.hidden = true;
    exportLabel.textContent = desktopHost ? '请选择保存位置' : '正在下载结果';
    const saved = await startDownload(downloadCache.blob, downloadCache.name);
    if (saved.status === 'canceled') setNotice(notice, '已取消保存。生成结果已保留，可重新选择保存位置。');
    else if (saved.status === 'failed') setNotice(notice, '保存失败。生成结果已保留，可换一个位置重试。', 'error');
    else setNotice(notice, `${saved.status === 'saved' ? '已保存' : '已生成'} ${saved.name || downloadCache.name}，包含 ${downloadCache.count} 个文件（${fileSize(downloadCache.blob.size)}）。`);
  }
  async function run() {
    if (processing || loading || !info) return;
    let job;
    try { job = plan(); } catch (error) { setNotice(notice, error.message, 'error'); return; }
    if (format.value === 'pdf' && (info.hasForms || info.hasSignatures) && !consent.checked) return;
    processing = true;
    exportController = new AbortController();
    const signal = exportController.signal;
    setNotice(notice);
    update();
    $('split-progress-box').hidden = false;
    progress.value = 0;
    progress.max = job.count;
    try {
      if (!encodedCache) {
        const onProgress = (completed, total) => {
          progress.max = total;
          progress.value = completed;
          exportLabel.textContent = `正在处理 ${completed} / ${total}`;
        };
        exportLabel.textContent = '正在处理…';
        encodedCache = format.value === 'pdf'
          ? await window.TuyeSplit.splitPdf(source, { groups: job.groups, allowFlatten: consent.checked, allowSignatureCopy: consent.checked, signal, onProgress })
          : await window.TuyePdfRenderer.exportPdfImages(source, { pages: job.pages, format: format.value, dpi: Number(dpi.value), signal, onProgress });
        throwIfCanceled(signal);
      }
      await saveResult(signal);
    } catch (error) {
      if (!encodedCache) clearResult();
      setNotice(notice, error.name === 'AbortError' ? '已取消处理，没有下载不完整的结果。' : error.message || '处理失败，请检查原 PDF 后重试。', error.name === 'AbortError' ? '' : 'error');
    } finally {
      processing = false;
      exportController = null;
      cancel.disabled = false;
      $('split-progress-box').hidden = true;
      update();
      exportButton.focus();
    }
  }
  exportButton.addEventListener('click', run);
  retry.addEventListener('click', run);
  cancel.addEventListener('click', () => { (exportController || loadController)?.abort(); cancel.disabled = true; setNotice(notice, '正在取消处理…'); });
  window.addEventListener('pagehide', () => { loadController?.abort(); exportController?.abort(); previewController?.abort(); if (source) window.TuyePdfRenderer.releaseFile?.(source); });
  update();
})();
