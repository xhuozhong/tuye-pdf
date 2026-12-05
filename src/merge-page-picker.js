(function () {
  'use strict';

  function formatPages(pages) {
    const ranges = [];
    for (let index = 0; index < pages.length; index++) {
      const start = pages[index];
      let end = start;
      while (pages[index + 1] === end + 1) end = pages[++index];
      ranges.push(start === end ? String(start) : `${start}-${end}`);
    }
    return ranges.join(',');
  }

  function create({ panel, summary, current, all, none, range, apply, notice, onChange }) {
    let item = null;
    let page = 1;
    let selection = null;
    let locked = false;
    let dirty = false;

    function resetDraft() {
      range.value = item?.pageNumbers ? formatPages(item.pageNumbers) : '';
      range.removeAttribute('aria-invalid');
      notice.textContent = '';
      notice.dataset.tone = '';
      dirty = false;
    }

    function update(nextItem, nextPage, busy) {
      const pdf = nextItem?.type === 'pdf' && nextItem.pageCount > 0 ? nextItem : null;
      const changedFile = pdf?.id !== item?.id;
      item = pdf;
      page = nextPage;
      locked = busy;
      if (changedFile) panel.open = false;
      if (changedFile || selection !== item?.pageNumbers) resetDraft();
      selection = item?.pageNumbers;
      panel.hidden = !item;
      if (!item) return;
      const count = item.pageNumbers?.length ?? item.pageCount;
      summary.textContent = item.pageNumbers === null ? `· 全部 ${count} 页` : `· 已选 ${count} / ${item.pageCount} 页`;
      current.checked = item.pageNumbers === null || item.pageNumbers.includes(page);
      current.setAttribute('aria-label', `保留第 ${page} 页`);
      for (const control of [current, all, none, range, apply]) control.disabled = locked;
    }

    function commit(pages) {
      if (!item || locked) return;
      const inNaturalOrder = pages?.length === item.pageCount && pages.every((number, index) => number === index + 1);
      onChange(item, inNaturalOrder ? null : pages);
      resetDraft();
    }

    function applyRange() {
      if (!item || locked) return;
      const value = range.value.trim();
      try {
        const pages = value
          ? [...new Set(window.TuyeSplit.parsePageGroups(value, item.pageCount, { mode: 'ranges', deduplicate: true }).flat())]
          : null;
        commit(pages);
      } catch (error) {
        range.setAttribute('aria-invalid', 'true');
        notice.textContent = error.message || '页码有误，请检查后应用。';
        notice.dataset.tone = 'error';
      }
    }

    current.addEventListener('change', () => {
      if (!item || locked) return;
      const pages = item.pageNumbers ?? Array.from({ length: item.pageCount }, (_, index) => index + 1);
      const next = pages.filter(number => number !== page);
      if (current.checked) next.push(page);
      commit(next);
    });
    all.addEventListener('click', () => commit(null));
    none.addEventListener('click', () => commit([]));
    apply.addEventListener('click', applyRange);
    range.addEventListener('input', () => {
      dirty = true;
      range.removeAttribute('aria-invalid');
      notice.textContent = '页码尚未应用。';
      notice.dataset.tone = '';
    });
    range.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        applyRange();
      }
    });
    panel.querySelector('summary').addEventListener('click', () => {
      if (panel.open && dirty) resetDraft();
    });
    panel.addEventListener('toggle', () => { if (!panel.open && dirty) resetDraft(); });

    return Object.freeze({ update, hasPending: () => dirty && panel.open && !panel.hidden });
  }

  window.TuyeMergePagePicker = Object.freeze({ create, formatPages });
})();
