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
  const picker = $('split-page-picker'), thumbnailGrid = $('split-thumbnails');
  const THUMBNAIL_BATCH_SIZE = 12;
  let source = null, info = null, currentPage = 1;
  let processing = false, loading = false, sequence = 0;
  let loadController = null, exportController = null, previewController = null;
  let encodedCache = null, downloadCache = null;
  let previousFormat = 'pdf', previousMode = 'pages';
  const savedRanges = { pdfRanges: '', pdfSelected: '', image: '' };
  // Empty text normally means all pages. An explicit "取消全选" is kept
  // separately, so it cannot accidentally export the complete document.
  const emptySelection = { pdfSelected: true, image: false };
  let thumbnailBatch = 0, thumbnailController = null, thumbnailRenderKey = '';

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
    if (split) {
      mergePreview.suspend();
      syncPicker();
    } else {
      stopThumbnails();
      mergePreview.resume();
    }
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
  function rangeKey(formatValue = format.value, modeValue = mode.value) {
    return formatValue === 'pdf' ? (modeValue === 'selected' ? 'pdfSelected' : 'pdfRanges') : 'image';
  }
  function canPickPages() {
    return format.value !== 'pdf' || mode.value === 'selected';
  }
  function plan() {
    if (!info) throw new Error('请先选择一个 PDF。');
    const all = Array.from({ length: info.pageCount }, (_, index) => index + 1);
    if (canPickPages() && emptySelection[rangeKey()]) throw new Error('尚未选择页面。请勾选至少一页，或点击“全选”。');
    if (format.value === 'pdf') {
      let groups;
      if (mode.value === 'pages') groups = all.map(page => [page]);
      else if (mode.value === 'selected') {
        const chosen = ranges.value.trim() ? window.TuyeSplit.parsePageGroups(ranges.value, info.pageCount, { mode: 'ranges', deduplicate: true }).flat() : all;
        groups = [[...new Set(chosen)]];
      } else groups = window.TuyeSplit.parsePageGroups(ranges.value, info.pageCount, { mode: 'ranges' });
      return { groups, pages: groups.flat(), count: groups.length };
    }
    const groups = ranges.value.trim() ? window.TuyeSplit.parsePageGroups(ranges.value, info.pageCount, { mode: 'ranges', deduplicate: true }) : [all];
    const pages = [...new Set(groups.flat())];
    return { groups: pages.map(page => [page]), pages, count: pages.length };
  }

  function pickedPages() {
    if (!info || emptySelection[rangeKey()]) return { pages: [], valid: true };
    try { return { pages: plan().pages, valid: true }; }
    catch { return { pages: [], valid: false }; }
  }
  function compactPages(pages) {
    const result = [];
    for (let index = 0; index < pages.length; index++) {
      const first = pages[index];
      let last = first;
      while (index + 1 < pages.length && pages[index + 1] === last + 1) last = pages[++index];
      result.push(first === last ? String(first) : `${first}-${last}`);
    }
    return result.join(',');
  }
  function writePickedPages(pages) {
    const key = rangeKey();
    emptySelection[key] = pages.length === 0;
    const allInOrder = pages.length === info.pageCount && pages.every((page, index) => page === index + 1);
    ranges.value = allInOrder ? '' : compactPages(pages);
    savedRanges[key] = ranges.value;
    clearResult();
    update();
  }
  function stopThumbnails() {
    thumbnailController?.abort();
    thumbnailController = null;
    thumbnailRenderKey = '';
    for (const canvas of thumbnailGrid.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
    thumbnailGrid.replaceChildren();
  }
  function syncPicker() {
    const enabled = !!info && canPickPages();
    picker.hidden = !enabled;
    $('split-select-mode').hidden = !info || format.value !== 'pdf' || mode.value === 'selected';
    $('split-select-mode').disabled = processing || loading;
    const selection = pickedPages(), selected = new Set(selection.pages);
    const locked = processing || loading;
    $('split-picker-summary').textContent = selection.valid ? `点选页面 · 已选 ${selected.size} / ${info?.pageCount || 0} 页` : '点选页面 · 请先修正页码';
    $('split-selection-count').textContent = selection.valid ? `已选 ${selected.size} 页` : '页码格式有误';
    $('split-picker-help').textContent = !selection.valid
      ? '请先修正页码输入，或点击“全选”重新开始。已有分组可切回“按页码分组”查看。'
      : emptySelection[rangeKey()]
        ? '尚未选择页面。勾选页面或点击“全选”后才能导出。手动清空页码输入则恢复全部页面。'
        : '点图面或勾选框选择页面，点“预览”看大图。新增页按点选顺序追加，已有页码顺序保留。每批加载 12 页。';
    for (const box of thumbnailGrid.querySelectorAll('input[data-page]')) {
      box.checked = selected.has(Number(box.dataset.page));
      box.disabled = locked || !selection.valid;
      box.closest('.split-thumbnail').classList.toggle('is-selected', box.checked);
      const toggle = box.closest('.split-thumbnail').querySelector('button[data-toggle-page]');
      toggle.setAttribute('aria-pressed', String(box.checked));
      toggle.setAttribute('aria-label', `${box.checked ? '取消选择' : '选择'}第 ${box.dataset.page} 页`);
    }
    for (const button of thumbnailGrid.querySelectorAll('button')) button.disabled = locked || (!!button.dataset.togglePage && !selection.valid);
    $('split-selection-all').disabled = locked || !info;
    $('split-selection-none').disabled = locked || !info;
    $('split-thumbnails-prev').disabled = locked || thumbnailBatch === 0;
    $('split-thumbnails-next').disabled = locked || !info || (thumbnailBatch + 1) * THUMBNAIL_BATCH_SIZE >= info.pageCount;
    if (!enabled || !picker.open || splitPanel.hidden || locked) {
      if (thumbnailController || thumbnailGrid.childElementCount) stopThumbnails();
      return;
    }
    renderThumbnails();
  }

  async function renderThumbnails() {
    const key = `${sequence}:${thumbnailBatch}`;
    if (thumbnailRenderKey === key) return;
    stopThumbnails();
    const control = thumbnailController = new AbortController();
    thumbnailRenderKey = key;
    const selectedSource = source;
    const first = thumbnailBatch * THUMBNAIL_BATCH_SIZE + 1;
    const last = Math.min(info.pageCount, first + THUMBNAIL_BATCH_SIZE - 1);
    const stillCurrent = () => !control.signal.aborted && source === selectedSource && thumbnailController === control && picker.open && !splitPanel.hidden;
    $('split-thumbnails-position').textContent = `${first}–${last} / ${info.pageCount} 页`;
    const targets = [];
    for (let page = first; page <= last; page++) {
      const card = document.createElement('div');
      card.className = 'split-thumbnail';
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'split-thumbnail-preview';
      preview.dataset.togglePage = String(page);
      preview.setAttribute('aria-label', `选择第 ${page} 页`);
      preview.setAttribute('aria-pressed', 'false');
      const placeholder = document.createElement('span');
      placeholder.className = 'split-thumbnail-placeholder';
      placeholder.textContent = '等待预览…';
      preview.append(placeholder);
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.page = String(page);
      checkbox.setAttribute('aria-label', `选择第 ${page} 页`);
      label.append(checkbox, document.createTextNode(`第 ${page} 页`));
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'split-thumbnail-open';
      open.dataset.previewPage = String(page);
      open.setAttribute('aria-label', `预览第 ${page} 页大图`);
      open.textContent = '预览';
      const footer = document.createElement('div');
      footer.className = 'split-thumbnail-footer';
      footer.append(label, open);
      card.append(preview, footer);
      thumbnailGrid.append(card);
      targets.push({ page, preview, placeholder });
    }
    syncPicker();
    let failed = 0;
    // Only one small temporary render is active, with no more than 12 retained
    // thumbnails. Changing batch/source, collapsing or exporting cancels it.
    for (const target of targets) {
      if (!stillCurrent()) return;
      const staging = document.createElement('canvas');
      try {
        $('split-thumbnails-status').textContent = `正在加载第 ${target.page} 页缩略图…`;
        await window.TuyePdfRenderer.renderPreview(selectedSource, { canvas: staging, pageNumber: target.page, maxWidth: 144, signal: control.signal });
        if (!stillCurrent()) return;
        const scale = Math.min(1, 144 / staging.width, 168 / staging.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(staging.width * scale));
        canvas.height = Math.max(1, Math.round(staging.height * scale));
        canvas.setAttribute('aria-hidden', 'true');
        canvas.getContext('2d').drawImage(staging, 0, 0, canvas.width, canvas.height);
        target.preview.replaceChildren(canvas);
      } catch (error) {
        if (!stillCurrent()) return;
        failed++;
        target.placeholder.textContent = '暂无法预览，可选页';
        target.preview.title = error.message || '这一页暂时无法预览。';
      } finally {
        staging.width = staging.height = 0;
      }
    }
    if (stillCurrent()) $('split-thumbnails-status').textContent = failed ? `${failed} 页暂时无法预览，仍可选择并尝试导出。` : `已加载本批 ${targets.length} 页。翻批查看其他页面，选页会保留。`;
  }
  function update() {
    const isPdf = format.value === 'pdf';
    $('split-mode-field').hidden = !isPdf;
    $('split-ranges-field').hidden = isPdf && mode.value === 'pages';
    $('split-dpi-field').hidden = isPdf;
    const selectedPdf = isPdf && mode.value === 'selected';
    const explicitlyEmpty = canPickPages() && emptySelection[rangeKey()];
    $('split-ranges-label').textContent = isPdf && !selectedPdf ? '页码分组' : explicitlyEmpty ? '导出页码（当前未选择）' : '导出页码（留空为全部）';
    ranges.placeholder = explicitlyEmpty ? '尚未选择页面，请点选或输入页码' : isPdf && !selectedPdf ? '1-3; 4-6' : '例如 1,3-5；留空导出全部';
    $('split-ranges-help').textContent = isPdf && !selectedPdf
      ? '分号或换行分组，每组一个 PDF。例如 1-3; 4-6。组内可用逗号选页，如 1,3-5。分组内容与点选记录分别保留。'
      : `${selectedPdf ? '所选页面合为一个 PDF。' : '每页一张图片。'}可展开“点选页面”，也可输入 1,3-5；按填写顺序导出，重复页码只导出一次。手动清空输入为全部页面。`;
    const needsConsent = isPdf && !!(info?.hasForms || info?.hasSignatures);
    $('split-consent-field').hidden = !needsConsent;
    const locked = processing || loading;
    for (const control of [input, format, mode, ranges, dpi, nameInput, consent, $('split-clear')]) control.disabled = locked;
    $('split-clear').disabled = locked || !source;
    $('split-clear').hidden = !info;
    $('split-preview-stage').hidden = !info;
    $('split-pick-label').textContent = info ? '更换 PDF' : '选择 PDF';
    drop.classList.toggle('is-compact', !!info);
    $('split-preview-prev').disabled = locked || !info || currentPage <= 1;
    $('split-preview-next').disabled = locked || !info || currentPage >= info.pageCount;
    $('split-preview-zoom').disabled = locked || !info || previewCanvas.hidden;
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
      syncPicker();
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
    syncPicker();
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
    $('split-preview-zoom').disabled = true;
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
      $('split-preview-zoom').disabled = processing || loading;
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
    stopThumbnails();
    picker.open = false;
    thumbnailBatch = 0;
    if (source) window.TuyePdfRenderer.releaseFile?.(source);
    source = info = null;
    clearResult();
    $('split-file-info').hidden = true;
    $('split-preview-controls').hidden = true;
    previewCanvas.hidden = true;
    previewCanvas.width = previewCanvas.height = 0;
    previewEmpty.hidden = false;
    previewEmpty.textContent = '正在渲染页面…';
    consent.checked = false;
    ranges.value = '';
    savedRanges.pdfRanges = savedRanges.pdfSelected = savedRanges.image = '';
    emptySelection.pdfSelected = true;
    emptySelection.image = false;
    mode.value = 'pages';
    previousMode = 'pages';
    previousFormat = format.value;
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
  $('split-preview-zoom').addEventListener('click', () => {
    if (!source || previewCanvas.hidden || processing || loading) return;
    window.TuyePreviewZoom.open({ canvas: previewCanvas, title: source.name,
      file: source, pageNumber: currentPage });
  });
  picker.addEventListener('toggle', syncPicker);
  thumbnailGrid.addEventListener('change', event => {
    const checkbox = event.target.closest('input[data-page]');
    if (!checkbox || processing || loading || !canPickPages()) return;
    const selection = pickedPages();
    if (!selection.valid) return;
    const page = Number(checkbox.dataset.page);
    const pages = selection.pages.filter(value => value !== page);
    if (checkbox.checked) pages.push(page);
    writePickedPages(pages);
  });
  thumbnailGrid.addEventListener('click', event => {
    const toggle = event.target.closest('button[data-toggle-page]');
    if (toggle && !processing && !loading && canPickPages()) {
      const selection = pickedPages();
      if (!selection.valid) return;
      const page = Number(toggle.dataset.togglePage);
      const pages = selection.pages.filter(value => value !== page);
      if (!selection.pages.includes(page)) pages.push(page);
      writePickedPages(pages);
      return;
    }
    const button = event.target.closest('button[data-preview-page]');
    if (button && !processing && !loading) {
      showPreview(Number(button.dataset.previewPage));
      $('split-preview-stage').scrollIntoView({ block: 'nearest' });
    }
  });
  $('split-selection-all').addEventListener('click', () => {
    if (!info || processing || loading || !canPickPages()) return;
    writePickedPages(Array.from({ length: info.pageCount }, (_, index) => index + 1));
  });
  $('split-selection-none').addEventListener('click', () => {
    if (info && !processing && !loading && canPickPages()) writePickedPages([]);
  });
  for (const [id, direction] of [['split-thumbnails-prev', -1], ['split-thumbnails-next', 1]]) $(id).addEventListener('click', () => {
    if (!info || processing || loading) return;
    thumbnailBatch = Math.max(0, Math.min(Math.ceil(info.pageCount / THUMBNAIL_BATCH_SIZE) - 1, thumbnailBatch + direction));
    syncPicker();
  });
  $('split-select-mode').addEventListener('click', () => {
    if (processing || loading || !info) return;
    mode.value = 'selected';
    mode.dispatchEvent(new Event('change'));
    picker.open = true;
    syncPicker();
    $('split-picker-summary').focus();
  });
  mode.addEventListener('change', () => {
    savedRanges[rangeKey(format.value, previousMode)] = ranges.value;
    ranges.value = savedRanges[rangeKey()];
    previousMode = mode.value;
    clearResult();
    update();
  });
  ranges.addEventListener('input', () => {
    if (canPickPages()) emptySelection[rangeKey()] = false;
    savedRanges[rangeKey()] = ranges.value;
    clearResult();
    update();
  });
  for (const control of [dpi, consent]) control.addEventListener('change', () => { clearResult(); update(); });
  format.addEventListener('change', () => {
    savedRanges[rangeKey(previousFormat)] = ranges.value;
    ranges.value = savedRanges[rangeKey()];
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
  window.addEventListener('pagehide', () => { loadController?.abort(); exportController?.abort(); previewController?.abort(); stopThumbnails(); if (source) window.TuyePdfRenderer.releaseFile?.(source); });
  update();
})();
