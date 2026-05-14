// Работает в isolated world: получает корзину через postMessage от
// interceptor.js, считает калории и БЖУ, рисует виджет на странице.
(() => {
  const WIDGET_ID = 'samokat-calc-widget';
  const POS_KEY = 'sccWidgetPos';
  const ITEMS_KEY = 'sccItemsExpanded';
  const SETTINGS_KEY = 'sccSettings';
  const MARGIN = 8;

  const DEFAULT_SETTINGS = {
    proteinG: 0, fatsG: 0, carbsG: 0, tolerancePct: 5,
    highlightHealthy: false,
    healthyProteinMinPct: 20,
    healthyFatsMaxPct: 40,
    healthyCarbsMaxPct: 45,
  };
  const HEALTHY_SLACK = 15;
  const MIN_DENSITY_TIER_2 = 8;
  const MIN_DENSITY_TIER_1 = 6;

  function healthTier(protein, fats, carbs) {
    if (!settings.highlightHealthy) return 0;
    const kcal = protein * 4 + fats * 9 + carbs * 4;
    if (kcal <= 0) return 0;
    const density = (protein / kcal) * 100;
    const pPct = (protein * 4) / kcal * 100;
    const fPct = (fats    * 9) / kcal * 100;
    const cPct = (carbs   * 4) / kcal * 100;
    const pMin = settings.healthyProteinMinPct || 0;
    const fMax = settings.healthyFatsMaxPct ?? 100;
    const cMax = settings.healthyCarbsMaxPct ?? 100;
    if (density >= MIN_DENSITY_TIER_2 && pPct >= pMin && fPct <= fMax && cPct <= cMax) return 2;
    if (density >= MIN_DENSITY_TIER_1
     && pPct >= Math.max(0, pMin - HEALTHY_SLACK)
     && fPct <= fMax + HEALTHY_SLACK
     && cPct <= cMax + HEALTHY_SLACK) return 1;
    return 0;
  }
  let settings = { ...DEFAULT_SETTINGS };
  let lastStats = null;

  const parseNum = (v) => {
    if (v == null) return 0;
    const n = parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  };

  const fmtInt = (n) => Math.round(n).toLocaleString('ru-RU');
  const fmt1 = (n) => (Math.round(n * 10) / 10).toFixed(1).replace('.', ',');

  function calculate(cart) {
    let totalKcal = 0, totalProtein = 0, totalFats = 0, totalCarbs = 0, totalWeight = 0;
    let itemCount = 0;
    const items = [];
    const products = (cart && cart.products) || [];

    for (const entry of products) {
      const product = entry.product || {};
      const a = product.attributes || {};
      const weight = parseNum(a.weight) || parseNum(a.volume);
      if (!weight) continue;
      const qty = entry.quantity || 1;
      const factor = (weight / 100) * qty;

      const itemKcal    = parseNum(a.kilocalories) * factor;
      const itemProtein = parseNum(a.protein)      * factor;
      const itemFats    = parseNum(a.fats)         * factor;
      const itemCarbs   = parseNum(a.carbohydrates)* factor;

      totalKcal    += itemKcal;
      totalProtein += itemProtein;
      totalFats    += itemFats;
      totalCarbs   += itemCarbs;
      totalWeight  += weight * qty;
      itemCount    += qty;

      const media = Array.isArray(product.media) ? product.media : [];
      const img = (media.find((m) => m && m.type === 'IMAGE') || media[0] || {}).url || '';
      const unit = a.netContentUnit === 'ML' ? 'мл' : 'г';

      items.push({
        id: product.uuid || entry.productId || '',
        name: product.name || '—',
        img,
        qty,
        weightEach: weight,
        weightTotal: weight * qty,
        unit,
        kcal: itemKcal,
        protein: itemProtein,
        fats: itemFats,
        carbs: itemCarbs,
      });
    }

    items.sort((a, b) => b.kcal - a.kcal);

    return { totalKcal, totalProtein, totalFats, totalCarbs, totalWeight, itemCount, items };
  }

  function clampPos(pos, w, h) {
    const maxLeft = Math.max(MARGIN, window.innerWidth  - w - MARGIN);
    const maxTop  = Math.max(MARGIN, window.innerHeight - h - MARGIN);
    return {
      left: Math.min(Math.max(pos.left, MARGIN), maxLeft),
      top:  Math.min(Math.max(pos.top,  MARGIN), maxTop),
    };
  }

  function applyPos(el, pos) {
    if (!pos) return;
    const { left, top } = clampPos(pos, el.offsetWidth || 220, el.offsetHeight || 100);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }

  function savePos(pos) {
    try { chrome.storage.local.set({ [POS_KEY]: pos }); } catch (_) {}
  }

  function loadPos(cb) {
    try {
      chrome.storage.local.get(POS_KEY, (res) => cb((res && res[POS_KEY]) || null));
    } catch (_) { cb(null); }
  }

  function saveItemsExpanded(expanded) {
    try { chrome.storage.local.set({ [ITEMS_KEY]: !!expanded }); } catch (_) {}
  }

  function loadItemsExpanded(cb) {
    try {
      chrome.storage.local.get(ITEMS_KEY, (res) => {
        cb(res && Object.prototype.hasOwnProperty.call(res, ITEMS_KEY) ? !!res[ITEMS_KEY] : true);
      });
    } catch (_) { cb(true); }
  }

  function loadSettings(cb) {
    try {
      chrome.storage.local.get(SETTINGS_KEY, (res) => {
        const s = (res && res[SETTINGS_KEY]) || {};
        settings = { ...DEFAULT_SETTINGS, ...s };
        cb && cb();
      });
    } catch (_) { cb && cb(); }
  }

  function saveSettings() {
    try { chrome.storage.local.set({ [SETTINGS_KEY]: settings }); } catch (_) {}
  }

  function computeBalance(stats) {
    const { proteinG, fatsG, carbsG, tolerancePct } = settings;
    if (!proteinG || !fatsG || !carbsG) return null;
    const targetKcal = proteinG * 4 + fatsG * 9 + carbsG * 4;
    const cartKcal   = stats.totalProtein * 4 + stats.totalFats * 9 + stats.totalCarbs * 4;
    if (targetKcal <= 0 || cartKcal <= 0) return null;
    const t = Math.max(0, tolerancePct || 0);
    const macros = [
      ['protein', stats.totalProtein, proteinG, 4],
      ['fats',    stats.totalFats,    fatsG,    9],
      ['carbs',   stats.totalCarbs,   carbsG,   4],
    ];
    const result = {};
    for (const [key, gActual, gTarget, k] of macros) {
      const actualPct = (gActual * k) / cartKcal * 100;
      const targetPct = (gTarget * k) / targetKcal * 100;
      const diff = actualPct - targetPct;
      result[key] = { actualPct, targetPct, diff, off: Math.abs(diff) > t };
    }
    return result;
  }

  function makeDraggable(el) {
    const header = el.querySelector('.scc-header');
    let dragging = false;
    let offsetX = 0, offsetY = 0;
    let pointerId = null;

    header.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.scc-toggle, .scc-settings-btn')) return;
      const rect = el.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      dragging = true;
      pointerId = e.pointerId;
      try { header.setPointerCapture(pointerId); } catch (_) {}
      el.classList.add('scc-dragging');
      e.preventDefault();
    });

    header.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      applyPos(el, { left: e.clientX - offsetX, top: e.clientY - offsetY });
    });

    const stop = (e) => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('scc-dragging');
      try { header.releasePointerCapture(pointerId); } catch (_) {}
      const rect = el.getBoundingClientRect();
      savePos({ left: rect.left, top: rect.top });
    };
    header.addEventListener('pointerup', stop);
    header.addEventListener('pointercancel', stop);
  }

  function buildWidget() {
    const el = document.createElement('div');
    el.id = WIDGET_ID;
    el.className = 'scc-widget';
    el.innerHTML = `
      <div class="scc-header">
        <span class="scc-title">Калории корзины</span>
        <button class="scc-settings-btn" type="button" aria-label="Настройки">⚙</button>
        <button class="scc-toggle" type="button" aria-label="Свернуть">−</button>
      </div>
      <div class="scc-body">
        <div class="scc-settings" hidden>
          <div class="scc-settings-title">Дневная норма, г</div>
          <div class="scc-settings-row">
            <label><span class="scc-bju-label">Б</span><input type="number" min="0" step="1" inputmode="numeric" data-set="proteinG" placeholder="напр. 160"></label>
            <label><span class="scc-bju-label">Ж</span><input type="number" min="0" step="1" inputmode="numeric" data-set="fatsG" placeholder="60"></label>
            <label><span class="scc-bju-label">У</span><input type="number" min="0" step="1" inputmode="numeric" data-set="carbsG" placeholder="130"></label>
          </div>
          <label class="scc-settings-tol">
            <span>Допуск</span>
            <input type="number" min="0" max="50" step="1" inputmode="numeric" data-set="tolerancePct">
            <span>% п.</span>
          </label>
          <div class="scc-settings-hint">Подсвечу плашку красным, если доля макроса в калориях корзины расходится с долей в норме сильнее допуска.</div>
          <label class="scc-settings-check">
            <input type="checkbox" data-set="highlightHealthy">
            <span>Подсвечивать «полезные» позиции</span>
          </label>
          <div class="scc-settings-row scc-settings-row-tight">
            <label>
              <span class="scc-bju-label">Б ≥</span>
              <span class="scc-settings-suffix"><input type="number" min="0" max="100" step="1" inputmode="numeric" data-set="healthyProteinMinPct">%</span>
            </label>
            <label>
              <span class="scc-bju-label">Ж ≤</span>
              <span class="scc-settings-suffix"><input type="number" min="0" max="100" step="1" inputmode="numeric" data-set="healthyFatsMaxPct">%</span>
            </label>
            <label>
              <span class="scc-bju-label">У ≤</span>
              <span class="scc-settings-suffix"><input type="number" min="0" max="100" step="1" inputmode="numeric" data-set="healthyCarbsMaxPct">%</span>
            </label>
          </div>
          <div class="scc-settings-hint">Процент от калорий продукта. Дефолт 20/40/45 — «здоровый» расклад. ★★ — проходит точно (+ белка ≥8 г/100 ккал), ★ — допуск +15 п.п. (+ ≥6 г/100 ккал).</div>
        </div>
        <div class="scc-kcal">
          <span class="scc-kcal-num" data-stat="kcal">—</span>
          <span class="scc-kcal-unit">ккал</span>
        </div>
        <div class="scc-bju">
          <div data-bju="protein"><span class="scc-bju-label">Б</span><span data-stat="protein">—</span></div>
          <div data-bju="fats"><span class="scc-bju-label">Ж</span><span data-stat="fats">—</span></div>
          <div data-bju="carbs"><span class="scc-bju-label">У</span><span data-stat="carbs">—</span></div>
        </div>
        <div class="scc-meta">
          <span data-stat="weight">—</span> · <span data-stat="count">— поз.</span>
        </div>
        <button class="scc-items-toggle" type="button" aria-expanded="true">
          <span class="scc-items-toggle-label">Позиции</span>
          <span class="scc-items-toggle-count" data-stat="items-count">0</span>
          <span class="scc-items-toggle-chevron" aria-hidden="true">▾</span>
        </button>
        <div class="scc-items" data-stat="items"></div>
      </div>
    `;
    el.querySelector('.scc-toggle').addEventListener('click', () => {
      const collapsed = el.classList.toggle('scc-collapsed');
      el.querySelector('.scc-toggle').textContent = collapsed ? '+' : '−';
    });
    const itemsToggle = el.querySelector('.scc-items-toggle');
    itemsToggle.addEventListener('click', () => {
      const collapsed = el.classList.toggle('scc-items-collapsed');
      itemsToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      saveItemsExpanded(!collapsed);
    });

    const settingsPanel = el.querySelector('.scc-settings');
    const settingsBtn = el.querySelector('.scc-settings-btn');
    settingsBtn.addEventListener('click', () => {
      const open = settingsPanel.hasAttribute('hidden');
      if (open) {
        settingsPanel.removeAttribute('hidden');
        settingsBtn.classList.add('scc-settings-btn-active');
      } else {
        settingsPanel.setAttribute('hidden', '');
        settingsBtn.classList.remove('scc-settings-btn-active');
      }
    });
    settingsPanel.querySelectorAll('input[data-set]').forEach((input) => {
      const key = input.getAttribute('data-set');
      const evt = input.type === 'checkbox' ? 'change' : 'input';
      input.addEventListener(evt, () => {
        if (input.type === 'checkbox') {
          settings[key] = input.checked;
        } else {
          const raw = input.value.trim();
          settings[key] = raw === '' ? 0 : Math.max(0, parseFloat(raw.replace(',', '.')) || 0);
        }
        saveSettings();
        if (lastStats) render(lastStats);
        refreshCardBadges();
      });
    });

    makeDraggable(el);
    return el;
  }

  function fillSettingsInputs(el) {
    el.querySelectorAll('input[data-set]').forEach((input) => {
      const key = input.getAttribute('data-set');
      const v = settings[key];
      if (input.type === 'checkbox') {
        input.checked = !!v;
      } else {
        input.value = v ? String(v) : (key === 'tolerancePct' ? String(DEFAULT_SETTINGS.tolerancePct) : '');
      }
    });
  }

  function ensureWidget() {
    let el = document.getElementById(WIDGET_ID);
    if (el) return el;
    el = buildWidget();
    document.body.appendChild(el);
    loadPos((pos) => { if (pos) applyPos(el, pos); });
    loadItemsExpanded((expanded) => {
      el.classList.toggle('scc-items-collapsed', !expanded);
      const t = el.querySelector('.scc-items-toggle');
      if (t) t.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    });
    fillSettingsInputs(el);
    return el;
  }

  function renderItems(container, items) {
    container.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'scc-items-empty';
      empty.textContent = 'Корзина пуста';
      container.appendChild(empty);
      return;
    }
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'scc-item';
      const tier = healthTier(it.protein, it.fats, it.carbs);
      if (tier > 0) row.setAttribute('data-healthy', String(tier));

      const thumb = document.createElement('div');
      thumb.className = 'scc-item-thumb';
      if (it.img) {
        const img = document.createElement('img');
        img.src = it.img;
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => { thumb.classList.add('scc-item-thumb-fallback'); thumb.textContent = (it.name || '?').trim().charAt(0).toUpperCase(); img.remove(); });
        thumb.appendChild(img);
      } else {
        thumb.classList.add('scc-item-thumb-fallback');
        thumb.textContent = (it.name || '?').trim().charAt(0).toUpperCase();
      }

      const main = document.createElement('div');
      main.className = 'scc-item-main';

      const name = document.createElement('div');
      name.className = 'scc-item-name';
      name.textContent = it.name;
      name.title = it.name;
      main.appendChild(name);

      const meta = document.createElement('div');
      meta.className = 'scc-item-meta';
      const qtyPart = it.qty > 1 ? ` · ×${it.qty}` : '';
      meta.textContent = `${fmtInt(it.weightTotal)} ${it.unit}${qtyPart}`;
      main.appendChild(meta);

      const bju = document.createElement('div');
      bju.className = 'scc-item-bju';
      bju.innerHTML =
        `<span><b>Б</b> ${fmt1(it.protein)}</span>` +
        `<span><b>Ж</b> ${fmt1(it.fats)}</span>` +
        `<span><b>У</b> ${fmt1(it.carbs)}</span>`;
      main.appendChild(bju);

      const kcal = document.createElement('div');
      kcal.className = 'scc-item-kcal';
      kcal.innerHTML = `<span class="scc-item-kcal-num">${fmtInt(it.kcal)}</span><span class="scc-item-kcal-unit">ккал</span>`;

      row.appendChild(thumb);
      row.appendChild(main);
      row.appendChild(kcal);
      container.appendChild(row);
    }
  }

  function render(stats) {
    lastStats = stats;
    const el = ensureWidget();
    const set = (key, value) => {
      const node = el.querySelector(`[data-stat="${key}"]`);
      if (node) node.textContent = value;
    };
    set('kcal', fmtInt(stats.totalKcal));
    set('protein', fmt1(stats.totalProtein) + ' г');
    set('fats', fmt1(stats.totalFats) + ' г');
    set('carbs', fmt1(stats.totalCarbs) + ' г');
    set('weight', fmtInt(stats.totalWeight) + ' г');
    set('count', stats.itemCount + ' поз.');
    set('items-count', String(stats.items.length));

    const balance = computeBalance(stats);
    ['protein', 'fats', 'carbs'].forEach((key) => {
      const plate = el.querySelector(`[data-bju="${key}"]`);
      if (!plate) return;
      const info = balance && balance[key];
      plate.classList.toggle('scc-bju-off', !!(info && info.off));
      if (info) {
        const sign = info.diff > 0 ? '+' : '';
        plate.title = `${sign}${(Math.round(info.diff * 10) / 10).toFixed(1).replace('.', ',')} п.п. от нормы (в корзине ${Math.round(info.actualPct)}%, норма ${Math.round(info.targetPct)}%)`;
      } else {
        plate.removeAttribute('title');
      }
    });

    const itemsContainer = el.querySelector('[data-stat="items"]');
    if (itemsContainer) renderItems(itemsContainer, stats.items);
  }

  function whenBodyReady(cb) {
    if (document.body) return cb();
    const obs = new MutationObserver(() => {
      if (document.body) { obs.disconnect(); cb(); }
    });
    obs.observe(document.documentElement, { childList: true });
  }

  window.addEventListener('resize', () => {
    const el = document.getElementById(WIDGET_ID);
    if (!el || el.style.left === '') return;
    applyPos(el, { left: parseFloat(el.style.left), top: parseFloat(el.style.top) });
  });

  // ===== Бейджи ккал на карточках каталога =====

  const BADGE_CLASS = 'scc-card-kcal';
  const PRICE_RE = /₽/;
  const QTY_CONTROL_RE = /[−–—\-]\s*\d+\s*\+/;
  const productByUuid = new Map();
  const productByName = new Map();

  function normalizeName(name) {
    return String(name || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[«»"'`’]/g, '')
      .replace(/[^\p{L}\p{N} ]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function indexProducts(products) {
    let added = 0;
    for (const p of products) {
      if (!p || !p.attributes) continue;
      const w = parseNum(p.attributes.weight) || parseNum(p.attributes.volume);
      const k = parseNum(p.attributes.kilocalories);
      if (!w || !k) continue;
      if (p.uuid && !productByUuid.has(p.uuid)) {
        productByUuid.set(p.uuid, p);
        added++;
      }
      if (p.name) {
        const n = normalizeName(p.name);
        if (n && !productByName.has(n)) {
          productByName.set(n, p);
          added++;
        }
      }
    }
    return added;
  }

  function productNutrition(p) {
    const a = p.attributes || {};
    const w = parseNum(a.weight) || parseNum(a.volume);
    const factor = w / 100;
    return {
      kcal:    parseNum(a.kilocalories)  * factor,
      protein: parseNum(a.protein)       * factor,
      fats:    parseNum(a.fats)          * factor,
      carbs:   parseNum(a.carbohydrates) * factor,
    };
  }

  function findCardRoot(textNode) {
    let el = textNode.parentElement;
    let depth = 0;
    while (el && el !== document.body && depth < 12) {
      if (el.querySelector && el.querySelector('img, picture, [role="img"]')) return el;
      el = el.parentElement;
      depth++;
    }
    return null;
  }

  function looksLikeCartItem(card) {
    return QTY_CONTROL_RE.test(card.textContent || '');
  }

  function extractCardName(card) {
    if (card.tagName === 'A' && card.getAttribute('aria-label')) {
      const lbl = card.getAttribute('aria-label').trim();
      if (lbl.length > 2) return lbl;
    }
    const labeledLink = card.querySelector('a[aria-label]');
    if (labeledLink) {
      const lbl = (labeledLink.getAttribute('aria-label') || '').trim();
      if (lbl.length > 2) return lbl;
    }
    const img = card.querySelector('img[alt]');
    if (img && img.alt && img.alt.trim().length > 2) return img.alt.trim();

    let best = '';
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (el) => el.children.length === 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    });
    let n;
    while ((n = walker.nextNode())) {
      const t = (n.textContent || '').trim();
      if (t.length > 4 && t.length < 200 && !PRICE_RE.test(t) && !/^\d/.test(t)) {
        if (t.length > best.length) best = t;
      }
    }
    return best;
  }

  const BADGE_STYLE = `
    :host {
      display: inline-flex !important;
      align-self: flex-start;
      margin: 6px 0 0;
      max-width: 100%;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      vertical-align: middle;
      pointer-events: none;
      isolation: isolate;
    }
    .wrap {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      row-gap: 2px;
      column-gap: 8px;
      max-width: 100%;
      padding: 3px 10px;
      background: #ecf9f1;
      color: #00641f;
      border-radius: 12px;
      font-size: 12px;
      font-weight: 700;
      line-height: 1.3;
      white-space: nowrap;
      box-sizing: border-box;
    }
    :host([data-healthy="1"]) .wrap {
      background: #fff0c0;
      color: #7a4a14;
      box-shadow: 0 0 0 1px rgba(122, 74, 20, 0.2);
    }
    :host([data-healthy="2"]) .wrap {
      background: #ffd98a;
      color: #4a2400;
      box-shadow: 0 0 0 1px rgba(74, 36, 0, 0.3);
    }
    .dot {
      width: 6px; height: 6px;
      border-radius: 50%;
      background: currentColor;
      opacity: 0.7;
      flex-shrink: 0;
    }
    .kcal { font-weight: 700; }
    .star { display: none; margin-left: 4px; font-weight: 800; }
    :host([data-healthy="1"]) .star { display: inline; color: #b06b00; }
    :host([data-healthy="1"]) .star::before { content: "★"; }
    :host([data-healthy="2"]) .star { display: inline; color: #8a3f00; }
    :host([data-healthy="2"]) .star::before { content: "★★"; }
    .bju {
      display: inline-flex;
      gap: 8px;
      font-size: 12px;
      font-weight: 800;
    }
    .bju > span { display: inline-flex; }
    .lbl { color: #00641f; margin-right: 2px; font-weight: 800; }
    .val { color: #000; font-weight: 800; }
    :host([data-healthy="1"]) .lbl { color: #b06b00; }
    :host([data-healthy="1"]) .val { color: #2a1a00; }
    :host([data-healthy="2"]) .lbl { color: #8a3f00; }
    :host([data-healthy="2"]) .val { color: #1a0e00; }
  `;

  function makeBadge(n) {
    const b = document.createElement('span');
    b.className = BADGE_CLASS;
    const tier = healthTier(n.protein, n.fats, n.carbs);
    if (tier > 0) b.setAttribute('data-healthy', String(tier));

    const root = b.attachShadow({ mode: 'open' });
    root.innerHTML =
      `<style>${BADGE_STYLE}</style>` +
      `<span class="wrap">` +
        `<span class="dot"></span>` +
        `<span class="kcal">${fmtInt(n.kcal)} ккал<span class="star"></span></span>` +
        `<span class="bju">` +
          `<span><span class="lbl">Б</span><span class="val">${fmt1(n.protein)}</span></span>` +
          `<span><span class="lbl">Ж</span><span class="val">${fmt1(n.fats)}</span></span>` +
          `<span><span class="lbl">У</span><span class="val">${fmt1(n.carbs)}</span></span>` +
        `</span>` +
      `</span>`;
    return b;
  }

  function applyHighlightMode() {
    document.documentElement.classList.toggle('scc-healthy-mode', !!settings.highlightHealthy);
  }

  let refreshTimer = null;
  function refreshCardBadges() {
    applyHighlightMode();
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      document.querySelectorAll('.' + BADGE_CLASS).forEach((b) => b.remove());
      scheduleScan();
    }, 200);
  }

  function scanForCards() {
    if (!document.body) return;
    if (productByName.size === 0 && productByUuid.size === 0) return;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !PRICE_RE.test(node.nodeValue)) return NodeFilter.FILTER_SKIP;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_SKIP;
        if (parent.closest('#' + WIDGET_ID)) return NodeFilter.FILTER_SKIP;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const seenCards = new Set();
    let node;
    while ((node = walker.nextNode())) {
      const card = findCardRoot(node);
      if (!card || seenCards.has(card)) continue;
      seenCards.add(card);
      if (looksLikeCartItem(card)) continue;
      if (card.querySelector('.' + BADGE_CLASS)) continue;

      const name = extractCardName(card);
      if (!name) continue;
      const p = productByName.get(normalizeName(name));
      if (!p) continue;
      const n = productNutrition(p);
      if (!n.kcal) continue;

      card.appendChild(makeBadge(n));
    }
  }

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      try { scanForCards(); } catch (_) {}
    }, 150);
  }

  let observerStarted = false;
  function startObserver() {
    if (observerStarted || !document.body) return;
    observerStarted = true;
    const obs = new MutationObserver(() => scheduleScan());
    obs.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const data = e.data;
    if (!data || data.source !== 'samokat-calc') return;
    if (data.type === 'cart') {
      whenBodyReady(() => {
        render(calculate(data.cart));
        const fromCart = [];
        for (const entry of (data.cart && data.cart.products) || []) {
          if (entry && entry.product) fromCart.push(entry.product);
        }
        if (indexProducts(fromCart)) scheduleScan();
      });
    } else if (data.type === 'products') {
      if (indexProducts(data.products)) whenBodyReady(scheduleScan);
    }
  });

  loadSettings(() => {
    applyHighlightMode();
    const el = document.getElementById(WIDGET_ID);
    if (el) fillSettingsInputs(el);
    if (lastStats) render(lastStats);
  });

  whenBodyReady(() => {
    startObserver();
    scheduleScan();
  });
})();
