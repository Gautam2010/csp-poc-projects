// ---------- VS Code-style resizable layout ----------
// <div class="sash sash-v" data-target="prev|next" data-key="..."> between
// columns resizes the neighbouring dock's width; <div class="sash sash-h">
// between stacked panels resizes the neighbouring panel's height.
// Sizes persist in localStorage; double-click a sash to reset it.
(function () {
  const MIN = 120; // px, smallest a dock/panel may get
  const store = (k, v) => localStorage.setItem('layout:' + k, String(v));
  const load = (k) => Number(localStorage.getItem('layout:' + k)) || null;

  function relayoutMap() {
    if (typeof map !== 'undefined' && map.invalidateSize) map.invalidateSize({ pan: false });
  }

  function apply(sash, size) {
    const target = sash.dataset.target === 'next' ? sash.nextElementSibling : sash.previousElementSibling;
    if (!target) return;
    if (sash.classList.contains('sash-v')) {
      target.style.width = size + 'px';
      target.style.flex = '0 0 auto';
    } else {
      target.style.height = size + 'px';
      target.style.flex = '0 0 auto';
    }
  }

  document.querySelectorAll('.sash').forEach((sash) => {
    const key = sash.dataset.key;
    const saved = key && load(key);
    if (saved) apply(sash, saved);

    sash.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const vertical = sash.classList.contains('sash-v');
      const target = sash.dataset.target === 'next' ? sash.nextElementSibling : sash.previousElementSibling;
      if (!target) return;
      const start = vertical ? e.clientX : e.clientY;
      const startSize = vertical ? target.getBoundingClientRect().width : target.getBoundingClientRect().height;
      const dir = sash.dataset.target === 'next' ? -1 : 1;
      const parent = sash.parentElement.getBoundingClientRect();
      const max = (vertical ? parent.width : parent.height) - MIN;
      sash.setPointerCapture(e.pointerId);
      sash.classList.add('active');
      document.body.classList.add(vertical ? 'resizing-v' : 'resizing-h');
      let raf = 0, size = startSize;

      const move = (ev) => {
        const delta = ((vertical ? ev.clientX : ev.clientY) - start) * dir;
        size = Math.max(MIN, Math.min(max, startSize + delta));
        apply(sash, size);
        if (vertical && !raf) raf = requestAnimationFrame(() => { raf = 0; relayoutMap(); });
      };
      const up = () => {
        sash.removeEventListener('pointermove', move);
        sash.removeEventListener('pointerup', up);
        sash.removeEventListener('pointercancel', up);
        sash.classList.remove('active');
        document.body.classList.remove('resizing-v', 'resizing-h');
        if (key) store(key, Math.round(size));
        relayoutMap();
      };
      sash.addEventListener('pointermove', move);
      sash.addEventListener('pointerup', up);
      sash.addEventListener('pointercancel', up);
    });

    sash.addEventListener('dblclick', () => {
      const target = sash.dataset.target === 'next' ? sash.nextElementSibling : sash.previousElementSibling;
      if (!target) return;
      target.style.width = target.style.height = target.style.flex = '';
      if (key) localStorage.removeItem('layout:' + key);
      relayoutMap();
    });
  });

  // The map is created while the app shell is still hidden behind the
  // login screen; make sure it measures itself once it becomes visible.
  window.addEventListener('resize', relayoutMap);
})();
