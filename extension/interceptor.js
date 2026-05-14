// Работает в MAIN world страницы: патчит fetch и XHR, чтобы поймать
// ответы любых cart-эндпоинтов (get / add / update / remove / ...) и
// переслать актуальную корзину content-скрипту через postMessage,
// а также вытащить любые объекты товаров с пищевой ценностью из любого
// JSON-ответа samokat.ru — для бейджей ккал на карточках каталога.
(() => {
  const CART_RE = /\/carts?(?:\/|$|\?)/i;
  const HOST_RE = /\.samokat\.ru\//i;

  const extractCart = (data) => {
    if (!data || typeof data !== 'object') return null;
    if (data.cart && typeof data.cart === 'object') return data.cart;
    if (Array.isArray(data.products)) return data;
    return null;
  };

  const postCart = (cart) => {
    if (!cart) return;
    window.postMessage({ source: 'samokat-calc', type: 'cart', cart }, '*');
  };

  const isProductLike = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    const a = obj.attributes;
    if (!a || typeof a !== 'object') return false;
    return a.kilocalories != null && (a.weight != null || a.volume != null);
  };

  const collectProducts = (root) => {
    const out = [];
    const stack = [{ v: root, d: 0 }];
    const seen = new WeakSet();
    let visited = 0;
    while (stack.length) {
      const { v, d } = stack.pop();
      if (!v || typeof v !== 'object') continue;
      if (seen.has(v)) continue;
      seen.add(v);
      if (++visited > 20000) break;
      if (d > 12) continue;
      if (isProductLike(v)) {
        const a = v.attributes;
        out.push({
          uuid: v.uuid || v.id || null,
          name: v.name || v.title || null,
          attributes: {
            weight: a.weight,
            volume: a.volume,
            kilocalories: a.kilocalories,
            protein: a.protein,
            fats: a.fats,
            carbohydrates: a.carbohydrates,
            netContentUnit: a.netContentUnit,
          },
        });
      }
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) stack.push({ v: v[i], d: d + 1 });
      } else {
        for (const k in v) {
          if (Object.prototype.hasOwnProperty.call(v, k)) {
            stack.push({ v: v[k], d: d + 1 });
          }
        }
      }
    }
    return out;
  };

  const postProducts = (parsed) => {
    let products;
    try { products = collectProducts(parsed); } catch (_) { return; }
    if (products && products.length) {
      window.postMessage({ source: 'samokat-calc', type: 'products', products }, '*');
    }
  };

  const handleBody = (url, text) => {
    if (!text) return;
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { return; }
    if (CART_RE.test(url)) postCart(extractCart(parsed));
    postProducts(parsed);
  };

  const extractUrl = (arg) => {
    if (typeof arg === 'string') return arg;
    if (arg && typeof arg.url === 'string') return arg.url;
    try { return String(arg ?? ''); } catch (_) { return ''; }
  };

  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      const url = extractUrl(args[0]);
      if (HOST_RE.test(url) || CART_RE.test(url)) {
        promise.then((resp) => {
          try {
            const ct = resp.headers && resp.headers.get && resp.headers.get('content-type');
            if (ct && !/json/i.test(ct)) return;
            resp.clone().text().then((t) => handleBody(url, t)).catch(() => {});
          } catch (_) {}
        }).catch(() => {});
      }
      return promise;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__sccUrl = url;
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', () => {
      const url = String(this.__sccUrl || '');
      if (HOST_RE.test(url) || CART_RE.test(url)) handleBody(url, this.responseText);
    });
    return origSend.apply(this, args);
  };
})();
