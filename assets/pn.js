/* ==========================================================================
   PROMO NINJA — App do catálogo
   --------------------------------------------------------------------------
   Vanilla JS, sem dependências. A fonte é web/assets/pn.js na VPS: o gerador
   copia para o site, então editar só o repositório do GitHub não dura.

   Arquitetura
   - O gerador imprime os cards no HTML (SSR) para SEO e primeiro paint.
   - Este script busca /catalog.json e re-renderiza o grid com os mesmos
     nomes de classe. Se o fetch falhar, os cards do SSR continuam válidos.
   - Loja e categoria principal são NAVEGAÇÃO (URLs reais e indexáveis).
     Preço, desconto, cupom, atualização e ordenação são filtros de cliente,
     sem criar URL nova — evita gerar páginas infinitas para o crawler.

   IMPORTANTE: estas funções têm espelho em Python na VPS; mude os dois juntos.
   renderCard, renderStoreStrip, renderCuratedSections, queryMatches
     -> config/build-seo-pages.py
   renderCoupon, couponCard -> services/site_coupons.py
   resizedImageUrl, imageTag -> services/site_images.py
   ========================================================================== */
(() => {
  'use strict';

  const SITE_URL = 'https://promoninjaofertas.github.io';
  const MAX_AGE_HOURS = 24;
  const PAGE_SIZE = 24;

  /* ---------------------------------------------------------------- Ícones */
  const ICON = {
    cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12V7a7 7 0 0 1 14 0v5"/><path d="M3 12h18l-1.5 8h-15L3 12Z"/></svg>',
    external:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>',
    shield:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m12 2 8 3v6c0 5-3.4 9-8 11-4.6-2-8-6-8-11V5l8-3Zm-1 13 5-5-1.4-1.4-3.6 3.6-1.6-1.6L8 12l3 3Z"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    check:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    alert:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'
  };

  /* ----------------------------------------------------------- Utilitários */
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];

  const escapeHtml = value =>
    String(value ?? '').replace(
      /[&<>"']/g,
      char =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])
    );

  /** Minúsculas e sem acento: "relogio" encontra "Relógio". */
  const normalize = value =>
    String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  /** "a b|c -d": (a E b) OU c, e nunca d. Cada termo casa com o início de uma
      palavra; a exclusão é a palavra inteira. Espelho de _query_matches(). */
  function queryMatches(query, text) {
    const words = normalize(text).match(/[a-z0-9]+/g) || [];
    const tokens = normalize(query).split(/\s+/).filter(Boolean);
    if (tokens.some(token => token[0] === '-' && words.includes(token.slice(1)))) return false;
    return tokens
      .filter(token => token[0] !== '-')
      .join(' ')
      .split('|')
      .filter(option => option.trim())
      .some(option =>
        option
          .trim()
          .split(/\s+/)
          .every(term => words.some(word => word.startsWith(term)))
      );
  }

  /** Só aceita https. Qualquer outra coisa vira o fallback — nunca "undefined". */
  const safeUrl = (value, fallback = '#') =>
    /^https:\/\//i.test(String(value || '')) ? String(value) : fallback;

  /* --------------------------------------------------------------- Imagens
     Espelho de services/site_images.py (VPS) — mantenha os dois em sincronia.
     Direto da loja (tamanho pedido à CDN quando suportado) -> proxy weserv ->
     placeholder. O proxy sozinho quebrava as imagens do Pechinchou (403).     */
  const CARD_IMAGE_SIZE = 480;
  const IMAGE_ONERROR =
    "var p=this.parentElement,f=this.getAttribute('data-fallback');" +
    "if(f){this.removeAttribute('data-fallback');this.src=f;}" +
    "else{this.remove();if(p)p.classList.add('no-image');}";

  const proxyImageUrl = url =>
    'https://images.weserv.nl/?url=' +
    encodeURIComponent('ssl:' + url.replace(/^https?:\/\//, '')) +
    '&w=1100&h=950&fit=contain&output=webp';

  function resizedImageUrl(url, size) {
    let host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch (_) {
      return url;
    }
    if (host.endsWith('media-amazon.com'))
      return url.replace(
        /(\/images\/I\/[^./]+)(?:\.[^/]*?)?(\.(?:jpe?g|png|webp))$/,
        `$1._SL${size}_$2`
      );
    if (host.endsWith('aliexpress-media.com') || host.endsWith('alicdn.com')) {
      const base = url.replace(/(\.jpe?g)_\d+x\d+(?:q\d+)?\.jpe?g$/i, '$1');
      if (/\.jpe?g$/i.test(base)) return `${base}_${size}x${size}.jpg`;
    }
    return url;
  }

  function imageTag(url, { size, width, height, alt = '' }) {
    if (!/^https:\/\//i.test(String(url || ''))) return '';
    return (
      `<img src="${escapeHtml(resizedImageUrl(url, size))}" ` +
      `data-fallback="${escapeHtml(proxyImageUrl(url))}" alt="${escapeHtml(alt)}" ` +
      `width="${width}" height="${height}" loading="lazy" decoding="async" ` +
      `referrerpolicy="no-referrer" onerror="${IMAGE_ONERROR}">`
    );
  }

  const money = value => {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return '';
    return number.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  const STORE_NAMES = {
    amazon: 'Amazon',
    aliexpress: 'AliExpress',
    shopee: 'Shopee',
    mercadolivre: 'Mercado Livre'
  };
  const STORE_PATHS = {
    amazon: '/ofertas/amazon/',
    aliexpress: '/ofertas/aliexpress/',
    shopee: '/ofertas/shopee/',
    mercadolivre: '/ofertas/mercado-livre/'
  };
  const storeName = value =>
    STORE_NAMES[String(value || '').toLowerCase()] || String(value || 'Oferta');

  /* ------------------------------------------------------ Cupons bloqueados
     O clique abre o canal oficial do Telegram e libera o código neste navegador.
     Ao voltar ao site, o cupom clicado aparece completo.                        */
  const TELEGRAM_URL = 'https://t.me/promoninjaofertas';
  const COUPON_MASK = '••••••';
  const COUPON_UNLOCK_STORAGE = 'promoNinjaCouponUnlocksV1';
  const TELEGRAM_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.5 4.3 2.9 11.5c-1 .4-1 1.8.1 2.1l4.7 1.5 1.8 5.6c.3.8 1.3 1 1.9.4l2.6-2.4 4.8 3.5c.7.5 1.7.1 1.9-.7L23.9 5.6c.2-1-.8-1.8-1.7-1.4Z"/></svg>';

  const telegramCouponUrl = value => {
    void value;
    return TELEGRAM_URL;
  };
  const couponPrefix = code =>
    code.slice(0, Math.min(3, Math.max(1, Math.floor(code.length / 2))));
  const couponToken = code => {
    try {
      return btoa(unescape(encodeURIComponent(String(code || '').trim())))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
    } catch (_) {
      return '';
    }
  };
  const couponFromToken = token => {
    try {
      const normalized = String(token || '').replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      return decodeURIComponent(escape(atob(padded)));
    } catch (_) {
      return '';
    }
  };
  function couponUnlockState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(COUPON_UNLOCK_STORAGE) || '{}');
      return {
        all: parsed.all === true,
        tokens: Array.isArray(parsed.tokens) ? parsed.tokens.filter(Boolean) : []
      };
    } catch (_) {
      return { all: false, tokens: [] };
    }
  }
  function saveCouponUnlockState(state) {
    try {
      localStorage.setItem(COUPON_UNLOCK_STORAGE, JSON.stringify(state));
    } catch (_) {
      // O site continua funcional quando o navegador bloqueia armazenamento.
    }
  }
  const couponIsUnlocked = token => {
    const state = couponUnlockState();
    return state.all || state.tokens.includes(token);
  };
  function unlockCoupon(token) {
    if (!token) return;
    const state = couponUnlockState();
    if (!state.tokens.includes(token)) state.tokens.push(token);
    saveCouponUnlockState(state);
  }
  function unlockAllCoupons() {
    const state = couponUnlockState();
    state.all = true;
    saveCouponUnlockState(state);
  }
  function applyCouponUnlocks(scope = document) {
    $$('[data-coupon-token]', scope).forEach(action => {
      const token = action.dataset.couponToken || '';
      if (!couponIsUnlocked(token)) return;
      const code = couponFromToken(token);
      if (!code) return;
      const container = action.classList.contains('coupon-card') ? action : action.closest('.coupon');
      const codeNode = container && $('.coupon-code,.coupon-card-code', container);
      if (codeNode) codeNode.textContent = code;
      action.dataset.coupon = code;
      action.removeAttribute('data-coupon-unlock');
      action.setAttribute('aria-label', `Copiar cupom ${code}`);
      const label = action.classList.contains('coupon-card')
        ? $('.coupon-card-cta', action)
        : $('span', action);
      if (label) {
        if (action.classList.contains('coupon-card')) label.innerHTML = `${ICON.copy}Copiar cupom`;
        else label.textContent = 'Copiar';
      }
    });
  }

  const toDate = value => {
    if (!value) return null;
    const text = String(value).trim();
    const parsed = new Date(
      /(?:Z|[+-]\d\d:\d\d)$/.test(text) ? text : `${text.replace(' ', 'T')}Z`
    );
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  };

  const ageHours = value => {
    const date = toDate(value);
    return date ? (Date.now() - date.getTime()) / 3600000 : Infinity;
  };

  function relativeTime(value) {
    const date = toDate(value);
    if (!date) return '';
    const minutes = Math.round((Date.now() - date.getTime()) / 60000);
    if (minutes < 60) return minutes <= 1 ? 'agora há pouco' : `há ${minutes} min`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `há ${hours}h`;
    const days = Math.round(hours / 24);
    return days === 1 ? 'ontem' : `há ${days} dias`;
  }

  function track(name, params = {}) {
    if (window.PromoNinjaAnalytics) window.PromoNinjaAnalytics.track(name, params);
    else if (typeof window.gtag === 'function') window.gtag('event', name, params);
  }

  async function writeClipboard(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch (_) {
      // Some in-app browsers expose the API but reject the write.
    }

    const focused = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.tabIndex = -1;
    field.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(field);
    try {
      field.select();
      if (!document.execCommand?.('copy')) throw new Error('Clipboard unavailable');
    } finally {
      field.remove();
      focused?.focus({ preventScroll: true });
    }
  }

  function debounce(fn, wait) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  /* ---------------------------------------------------------------- Toasts */
  const toastRegion = (() => {
    let region = $('#toastRegion');
    if (!region) {
      region = document.createElement('div');
      region.id = 'toastRegion';
      region.className = 'toast-region';
      region.setAttribute('role', 'status');
      region.setAttribute('aria-live', 'polite');
      document.body.appendChild(region);
    }
    return region;
  })();

  function toast(message, variant = 'success') {
    const element = document.createElement('div');
    element.className = `toast${variant === 'error' ? ' is-error' : ''}`;
    element.innerHTML =
      (variant === 'error' ? ICON.alert : ICON.check) + `<span>${escapeHtml(message)}</span>`;
    toastRegion.appendChild(element);
    setTimeout(() => {
      element.classList.add('is-leaving');
      setTimeout(() => element.remove(), 220);
    }, 2600);
  }

  /* ------------------------------------------------------- Header e scroll */
  const header = $('.pn-header');
  const toTop = $('#toTop');

  const onScroll = () => {
    const y = window.scrollY;
    if (header) header.classList.toggle('is-scrolled', y > 8);
    if (toTop) toTop.classList.toggle('is-visible', y > 700);
  };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  if (toTop) {
    toTop.addEventListener('click', () => {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    });
  }

  /* -------------------------------------------- Diálogos (menu/busca/sheet)
     Foco preso, Esc fecha, scroll travado e foco devolvido ao gatilho.       */
  function createDialog(element, { onOpen, trigger } = {}) {
    if (!element) return null;
    let lastFocused = null;

    const focusables = () =>
      $$(
        'a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])',
        element
      ).filter(node => node.offsetParent !== null);

    function open() {
      lastFocused = document.activeElement;
      element.classList.add('is-open');
      element.removeAttribute('aria-hidden');
      document.body.classList.add('no-scroll');
      trigger?.setAttribute('aria-expanded', 'true');
      if (onOpen) onOpen();
      // Reflow síncrono em vez de rAF: rAF é estrangulado em aba de fundo e o
      // foco acabaria caindo em um elemento ainda invisível.
      void element.offsetHeight;
      const first = (element.id === 'searchOverlay' && $('input', element)) || focusables()[0] || $('.mobile-menu-panel,.sheet-panel', element) || element;
      first.focus({ preventScroll: true });
    }

    function close() {
      element.classList.remove('is-open');
      element.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('no-scroll');
      trigger?.setAttribute('aria-expanded', 'false');
      lastFocused?.focus();
    }

    element.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    $$('[data-close]', element).forEach(node => node.addEventListener('click', close));
    element.setAttribute('aria-hidden', 'true');
    return { open, close, element };
  }

  const mobileMenu = createDialog($('#mobileMenu'), { trigger: $('#menuToggle') });
  const searchOverlay = createDialog($('#searchOverlay'), { trigger: $('#searchToggle') });
  const filterSheet = createDialog($('#filterSheet'));

  $('#menuToggle')?.addEventListener('click', () => mobileMenu?.open());
  $('#searchToggle')?.addEventListener('click', () => searchOverlay?.open());

  // Se a tela crescer com o menu aberto, o botão que o fecha some: fecha junto.
  window.matchMedia?.('(min-width: 1180px)').addEventListener('change', event => {
    if (event.matches && mobileMenu?.element.classList.contains('is-open')) mobileMenu.close();
  });

  // Marca a página atual no menu.
  const currentPath = location.pathname.replace(/index\.html$/, '');
  $$('.header-nav a,.mobile-menu-nav a').forEach(link => {
    if (link.pathname === currentPath && !link.hash) link.setAttribute('aria-current', 'page');
  });

  /* ------------------------------------------------- CTA fixo (produto) */
  const mobileCta = $('.mobile-cta');
  if (mobileCta) {
    const syncCta = () => mobileCta.classList.toggle('visible', window.scrollY > 320);
    addEventListener('scroll', syncCta, { passive: true });
    syncCta();
  }

  /* ---------------------------------------------- Handlers universais
     Valem em qualquer página (catálogo, produto, guia, quem somos): copiar
     cupom, copiar link, e os eventos de clique em oferta e redes.          */
  document.addEventListener('click', event => {
    const target = event.target;

    const copy = target.closest('[data-coupon]');
    if (copy) {
      event.preventDefault();
      const code = copy.dataset.coupon;
      const label = $('span', copy);
      writeClipboard(code)
        .then(() => {
          track('copy_coupon', { coupon_code: code });
          copy.classList.add('is-copied');
          if (label) label.textContent = 'Copiado';
          toast(`Cupom ${code} copiado.`);
          setTimeout(() => {
            copy.classList.remove('is-copied');
            if (label) label.textContent = 'Copiar';
          }, 2200);
        })
        .catch(() => toast('Não foi possível copiar o cupom.', 'error'));
      return;
    }

    const unlock = target.closest('[data-coupon-unlock]');
    if (unlock) {
      unlockCoupon(unlock.dataset.couponToken || '');
      applyCouponUnlocks();
      track('unlock_coupon', {
        store: unlock.dataset.store || '',
        placement: unlock.dataset.placement || (unlock.classList.contains('coupon-card') ? 'coupon_page' : ''),
        link_url: unlock.href || ''
      });
      return;
    }

    const copyLink = target.closest('[data-copy]');
    if (copyLink) {
      event.preventDefault();
      const url = copyLink.dataset.copy;
      writeClipboard(url)
        .then(() => {
          track('copy_product_link', { link_url: url });
          toast('Link copiado.');
        })
        .catch(() => toast('Não foi possível copiar o link.', 'error'));
      return;
    }

    const buy = target.closest('.buy-button,.product-cta,.mobile-cta');
    if (buy && !window.PromoNinjaAnalytics?.tracksOutboundClicks) {
      const placement = buy.classList.contains('mobile-cta')
        ? 'product_mobile'
        : buy.classList.contains('product-cta')
          ? 'product_main'
          : 'catalog_card';
      track('click_offer', {
        store: buy.dataset.store || '',
        item_name: buy.dataset.title || '',
        item_id: buy.dataset.itemId || '',
        placement,
        link_url: buy.href
      });
    }

    const related = target.closest('.related-card');
    if (related)
      track('click_related_product', {
        item_name: related.dataset.title || '',
        link_url: related.href || ''
      });

    const social = target.closest(
      '.footer-social a,.header-telegram,.floating-telegram,.share-row a,.channel-cta,' +
      '.hero-actions a[href*="t.me"],.mobile-menu-foot a,a[href="https://t.me/promoninjaofertas"],[data-acquisition-origin]'
    );
    if (social) {
      if ((social.href || '').replace(/\/$/, '') === TELEGRAM_URL || social.dataset.acquisitionOrigin) {
        unlockAllCoupons();
        applyCouponUnlocks();
      }
      if (!window.PromoNinjaAnalytics?.tracksOutboundClicks) {
        track('click_social', {
          link_text: (social.textContent || social.getAttribute('aria-label') || '').trim(),
          link_url: social.href || ''
        });
      }
    }

    const couponLink = target.closest('.coupon-card');
    if (couponLink)
      track('click_coupon', {
        store: couponLink.dataset.store || '',
        placement: 'coupon_page',
        link_url: couponLink.href
      });

    const storeCard = target.closest('.store-card');
    if (storeCard) track('filter_store', { store: storeCard.dataset.storeLabel || '' });
  });

  applyCouponUnlocks();
  addEventListener('storage', event => {
    if (event.key === COUPON_UNLOCK_STORAGE) applyCouponUnlocks();
  });

  /* -------------------------------------------------------- Classificação */
  function categoryGroup(offer) {
    if (offer.grupo) return offer.grupo;
    const text = `${offer.categoria || ''} ${offer.titulo || ''}`.toLowerCase();
    if (/gamer|gaming|playstation|xbox|nintendo|console|gamepad|controle|joystick/.test(text))
      return 'Gamer';
    if (/moda|beleza|perfume|maquiagem|tenis|camiseta|vestido|mochila|oculos|relogio/.test(text))
      return 'Moda';
    if (
      /casa|cozinha|eletrodom|utilidades|air ?fryer|fritadeira|panela|aspirador|geladeira|cafeteira|pet|cachorro|gato/.test(
        text
      )
    )
      return 'Casa';
    if (
      /hardware|informatica|impressora|multifuncional|ecotank|notebook|roteador|smartphone|audio|eletron|ssd|nvme|memoria|teclado|mouse|headset|fone|monitor|camera|projetor|tv|usb|cooler|ventoinha/.test(
        text
      )
    )
      return 'Tech';
    return 'Outros';
  }

  /** Desconto só é confiável quando existe um "de" maior que o "por". */
  const hasRealOldPrice = offer =>
    Number(offer.de) > Number(offer.por) && Number(offer.por) > 0;

  /* ------------------------------------------------------------ Marcação */
  function renderCoupon(offer) {
    if (!offer.cupom || offer.cupom_no_telegram !== true) return '';
    const rawCode = String(offer.cupom).trim();
    const code = escapeHtml(rawCode);
    const token = couponToken(rawCode);
    const unlocked = couponIsUnlocked(token);
    const target = escapeHtml(telegramCouponUrl(offer.cupom_telegram_url));
    const shownCode = unlocked
      ? code
      : `${escapeHtml(couponPrefix(rawCode))}<span class="coupon-mask">${COUPON_MASK}</span>`;
    const action = unlocked
      ? `<a class="coupon-copy coupon-telegram" href="${target}" target="_blank" rel="noopener" data-coupon-token="${token}" data-coupon="${code}" aria-label="Copiar cupom ${code}">${ICON.copy}<span>Copiar</span></a>`
      : `<a class="coupon-copy coupon-telegram" href="${target}" target="_blank" rel="noopener" data-coupon-token="${token}" data-coupon-unlock="true" data-store="${escapeHtml(offer.loja || '')}" data-placement="card" aria-label="Ver cupom completo no Telegram">${TELEGRAM_ICON}<span>Ver cupom</span></a>`;
    return `<div class="coupon">
      <span class="coupon-label">Cupom</span>
      <span class="coupon-code">${shownCode}</span>
      ${action}
    </div>`;
  }

  function renderCard(offer) {
    const page = safeUrl(offer.page_url || offer.link, SITE_URL);
    const link = safeUrl(offer.link, page);
    const title = escapeHtml(offer.titulo || 'Oferta selecionada');
    const image = imageTag(safeUrl(offer.imagem, ''), { size: CARD_IMAGE_SIZE, width: 300, height: 300 });
    const discount = Number(offer.desconto || 0);
    // `data` é a primeira vez que a oferta apareceu; `last_seen`, a última conferência.
    const posted = relativeTime(offer.last_seen || offer.data);

    return `<article class="card" data-store="${escapeHtml(offer.loja)}">
      <div class="card-top">
        <span class="store">${escapeHtml(offer.storeLabel)}</span>
        ${posted ? `<span class="posted" title="Última conferência do preço"><span class="sr-only">Preço conferido </span>${escapeHtml(posted)}</span>` : ''}
      </div>
      <a class="product-image${image ? '' : ' no-image'}" href="${page}" tabindex="-1" aria-hidden="true">
        ${discount > 0 ? `<span class="discount">-${discount}%</span>` : ''}
        ${image}
      </a>
      <div class="card-body">
        <a class="product-title-link" href="${page}"><h3 class="product-title">${title}</h3></a>
        ${renderCoupon(offer)}
        <div class="prices">
          ${hasRealOldPrice(offer) ? `<span class="old-price">${money(offer.de)}</span>` : ''}
          <strong class="current-price">${money(offer.por) || 'Preço na loja'}</strong>
        </div>
        <span class="verified">${ICON.shield}Confira as condições na loja</span>
        <a class="buy-button" href="${link}" target="_blank" rel="nofollow sponsored noopener"
           aria-label="Ver oferta: ${title}, ${escapeHtml(offer.storeLabel)}"
           data-store="${escapeHtml(offer.storeLabel)}" data-title="${title}"
           data-item-id="${escapeHtml(offer.slug || offer.source_id || '')}">Ver oferta ${ICON.external}</a>
      </div>
    </article>`;
  }

  /* ------------------------------------------------------ Catálogo ativo */
  let catalogStale = false;
  function loadCatalog() {
    return fetch(`/catalog.json?t=${Math.floor(Date.now() / 60000)}`)
      .then(response => {
        if (!response.ok) throw new Error('catalog');
        return response.json();
      })
      .then(data => {
        const updatedAt = Date.parse(data.atualizado || data.updated_at || '');
        catalogStale = Number.isFinite(updatedAt) && Date.now() - updatedAt > 60 * 60 * 1000;
        return (data.ofertas || [])
          .filter(offer => offer && offer.titulo && Number(offer.por) > 0)
          .filter(offer =>
            offer.expires_at
              ? Date.parse(offer.expires_at) > Date.now()
              : ageHours(offer.last_seen || offer.data) < MAX_AGE_HOURS
          )
          .map(offer => ({
            ...offer,
            storeLabel: storeName(offer.loja),
            group: categoryGroup(offer)
          }));
      });
  }

  /* --------------------------------------------- Promoção encerrada (404)
     Links antigos de /produto/<slug>.html continuam circulando no Telegram e
     no Google. O slug diz qual era o produto; mostramos o que há de parecido. */
  const COMMON_WORDS = new Set(
    ('com sem para por dos das uma kit original novo nova preto preta branco branca azul rosa verde ' +
      'vermelho cinza prata dourado masculino feminino unissex infantil portatil profissional ' +
      'cores cor peca pecas unidades litros metros bivolt 110v 127v 220v').split(' ')
  );
  const meaningfulWords = text =>
    (normalize(text).match(/[a-z0-9]+/g) || []).filter(
      word => word.length > 2 && !/^\d+$/.test(word) && !COMMON_WORDS.has(word)
    );

  function similarOffers(slug, offers) {
    const wanted = [...new Set(meaningfulWords(slug))];
    // Palavra rara no catálogo ("aspirador") pesa mais que palavra comum.
    const titles = offers.map(offer => new Set(meaningfulWords(offer.titulo)));
    const weight = new Map(
      wanted.map(word => {
        const total = titles.filter(title => title.has(word)).length;
        return [word, total ? 1 / Math.sqrt(total) : 0];
      })
    );
    // As primeiras palavras do título dizem o que o produto é.
    const position = word => (wanted.indexOf(word) < 3 ? 2 : 1);
    return offers
      .map((offer, index) => ({
        offer,
        score: wanted.reduce(
          (sum, word) => sum + (titles[index].has(word) ? weight.get(word) * position(word) : 0),
          0
        ),
        // Precisa ter em comum o tipo de produto, não só uma marca ou recurso.
        same: wanted.slice(0, 3).some(word => titles[index].has(word))
      }))
      .filter(item => item.same && item.score >= 0.6)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(item => item.offer);
  }

  function showExpiredOffer() {
    const section = $('#expiredOffers');
    const match = location.pathname.match(/^\/produto\/([a-z0-9-]+)(?:\.html)?$/i);
    if (!section || !match) return;
    const slug = match[1].toLowerCase();
    const name = slug.split('-').slice(0, 7).join(' ');
    document.title = 'Promoção encerrada | Promo Ninja';
    $('#notFoundTitle').textContent = 'Essa promoção já acabou.';
    $('#notFoundText').textContent =
      `A oferta de “${name}” saiu do ar. Os preços mudam rápido, mas há outras promoções ativas agora.`;
    loadCatalog()
      .then(offers => {
        if (catalogStale || !offers.length) return;
        const similar = similarOffers(slug, offers);
        const shown = similar.length
          ? similar
          : [...offers].sort((a, b) => Number(b.nota_qualidade || 0) - Number(a.nota_qualidade || 0)).slice(0, 8);
        $('#expiredTitle').textContent = similar.length ? 'Parecidas e ativas agora' : 'Ofertas ativas agora';
        $('.grid', section).innerHTML = shown.map(renderCard).join('');
        section.hidden = false;
        track('view_expired_offer', { item_id: slug, similar_count: similar.length });
      })
      .catch(() => {});
  }

  /* ======================================================================
     CATÁLOGO
     ====================================================================== */
  const grid = $('#grid');
  const resultCount = $('#resultCount');

  if (!grid) {
    showExpiredOffer();
    // Páginas sem catálogo (quem somos, guias, 404): a busca leva para a home.
    $$('.search-input').forEach(input => {
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const term = input.value.trim();
        if (term) location.href = `/?q=${encodeURIComponent(term)}`;
      });
    });
    return;
  }

  resultCount?.setAttribute('role', 'status');
  const body = document.body;
  const lockedStore = body.dataset.store || '';
  const lockedCategory = body.dataset.category || '';
  const lockedQuery = body.dataset.query || '';
  const isHome = !lockedStore && !lockedCategory && !lockedQuery;
  // /categorias/cupons.html e /cupons/<loja>/: só cupons, sem produtos.
  const isCouponPage = lockedCategory === 'Cupons';

  // Busca vinda do Google (SearchAction do schema) ou de outra página do site.
  const initialQuery = new URLSearchParams(location.search).get('q') || '';

  const PRICE_RANGES = {
    '0-50': { label: 'Até R$ 50', min: 0, max: 50 },
    '50-150': { label: 'R$ 50 a R$ 150', min: 50, max: 150 },
    '150-300': { label: 'R$ 150 a R$ 300', min: 150, max: 300 },
    '300-700': { label: 'R$ 300 a R$ 700', min: 300, max: 700 },
    '700+': { label: 'Acima de R$ 700', min: 700, max: Infinity }
  };

  const state = {
    category: 'Todas',
    query: initialQuery,
    price: '',
    discount: 0,
    couponOnly: lockedCategory === 'Cupons',
    recentOnly: false,
    order: 'recentes',
    visible: PAGE_SIZE
  };

  if (initialQuery) {
    $$('.search-input').forEach(input => {
      input.value = initialQuery;
    });
  }

  let allOffers = [];
  let loaded = false;

  const isHighlighted = offer =>
    String(offer.loja).toLowerCase() === 'shopee'
      ? Boolean(offer.price_evidence && offer.price_evidence.advantage)
      : Number(offer.desconto || 0) >= 35;

  /* ------------------------------------------------------------ Filtragem */
  function matchesPageScope(offer) {
    if (lockedStore && storeName(offer.loja) !== lockedStore) return false;
    if (lockedQuery && !queryMatches(lockedQuery, offer.titulo || '')) return false;
    if (lockedCategory === 'Cupons') return Boolean(offer.cupom) && offer.cupom_no_telegram === true;
    if (lockedCategory === 'Destaques') return isHighlighted(offer);
    if (lockedCategory && lockedCategory !== 'Todas' && offer.group !== lockedCategory)
      return false;
    return true;
  }

  function matchesFilters(offer) {
    if (state.category !== 'Todas' && offer.group !== state.category) return false;
    if (state.couponOnly && !(offer.cupom && offer.cupom_no_telegram === true)) return false;
    if (state.recentOnly && ageHours(offer.data) > 12) return false;
    if (state.discount && Number(offer.desconto || 0) < state.discount) return false;
    if (state.price) {
      const range = PRICE_RANGES[state.price];
      const price = Number(offer.por || 0);
      if (range && (price < range.min || price > range.max)) return false;
    }
    if (state.query) {
      const haystack = normalize(
        `${offer.titulo || ''} ${offer.marca || ''} ${offer.categoria || ''} ${offer.storeLabel}`
      );
      if (!normalize(state.query).split(/\s+/).every(token => haystack.includes(token))) return false;
    }
    return true;
  }

  function sortOffers(offers) {
    const sorted = [...offers];
    switch (state.order) {
      case 'desconto':
        return sorted.sort((a, b) => Number(b.desconto || 0) - Number(a.desconto || 0));
      case 'menor-preco':
        return sorted.sort((a, b) => Number(a.por || 0) - Number(b.por || 0));
      case 'maior-preco':
        return sorted.sort((a, b) => Number(b.por || 0) - Number(a.por || 0));
      case 'economia':
        return sorted.sort(
          (a, b) =>
            (hasRealOldPrice(b) ? b.de - b.por : 0) - (hasRealOldPrice(a) ? a.de - a.por : 0)
        );
      default:
        // Mesma regra de _filtered_offers() no gerador: a ordem do HTML não muda.
        return sorted.sort((a, b) => {
          const [first, second] = [String(a.data || ''), String(b.data || '')];
          if (first !== second) return first < second ? 1 : -1;
          return Math.trunc(b.desconto || 0) - Math.trunc(a.desconto || 0);
        });
    }
  }

  const scopedOffers = () => allOffers.filter(matchesPageScope);
  const filteredOffers = () => sortOffers(scopedOffers().filter(matchesFilters));

  function renderSkeletons(count = 8) {
    return Array.from(
      { length: count },
      () => `<div class="skeleton-card" aria-hidden="true">
        <div class="skeleton skeleton-image"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line short"></div>
        <div class="skeleton skeleton-line price"></div>
        <div class="skeleton skeleton-button"></div>
      </div>`
    ).join('');
  }

  /* -------------------------------------------------------- Filtros ativos */
  function activeFilterChips() {
    const chips = [];
    if (state.category !== 'Todas')
      chips.push({ label: state.category, key: 'category', reset: 'Todas' });
    if (state.price)
      chips.push({ label: PRICE_RANGES[state.price].label, key: 'price', reset: '' });
    if (state.discount)
      chips.push({ label: `${state.discount}% ou mais`, key: 'discount', reset: 0 });
    if (state.couponOnly && lockedCategory !== 'Cupons')
      chips.push({ label: 'Com cupom', key: 'couponOnly', reset: false });
    if (state.recentOnly)
      chips.push({ label: 'Novas em 12h', key: 'recentOnly', reset: false });
    if (state.query)
      chips.push({ label: `"${state.query}"`, key: 'query', reset: '' });
    return chips;
  }

  const clientFilterCount = () =>
    activeFilterChips().filter(chip => chip.key).length;

  function renderChips() {
    const container = $('#activeFilters');
    if (!container) return;
    const chips = activeFilterChips();
    if (!chips.length) {
      container.innerHTML = '';
      return;
    }
    container.innerHTML =
      chips
        .map(
          chip =>
            `<span class="chip">${escapeHtml(chip.label)}<button type="button" data-clear="${chip.key}" aria-label="Remover filtro ${escapeHtml(chip.label)}">${ICON.close}</button></span>`
        )
        .join('') +
      (chips.some(chip => chip.key)
        ? '<button type="button" class="chip-clear" data-clear-all>Limpar filtros</button>'
        : '');
  }

  /* ------------------------------------------------------- Seções da home */
  function renderSection(id, items, minimum, markup = renderCard) {
    const section = document.getElementById(id);
    if (!section) return;
    const container = $('.grid', section);
    if (!container || items.length < minimum) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    container.innerHTML = items.map(markup).join('');
  }

  function renderCuratedSections() {
    if (!isHome) return;
    const pool = scopedOffers();
    const untouched = clientFilterCount() === 0;

    // Com filtro ativo, as seções curadas saem de cena: o usuário está buscando.
    if (!untouched) {
      ['sectionHunt', 'sectionCoupons', 'sectionDiscounts'].forEach(id => {
        const node = document.getElementById(id);
        if (node) node.hidden = true;
      });
      return;
    }

    const hunt = [...pool]
      .filter(offer => hasRealOldPrice(offer) && Number(offer.desconto || 0) >= 25)
      .sort(
        (a, b) =>
          Number(b.nota_qualidade || 0) - Number(a.nota_qualidade || 0) ||
          Number(b.desconto || 0) - Number(a.desconto || 0)
      )
      .slice(0, 4);
    renderSection('sectionHunt', hunt, 4);

    renderSection('sectionCoupons', uniqueCoupons(pool).slice(0, 4), 2, couponCard);

    const discounts = [...pool]
      .filter(offer => hasRealOldPrice(offer) && !hunt.includes(offer))
      .sort((a, b) => Number(b.desconto || 0) - Number(a.desconto || 0))
      .slice(0, 4);
    renderSection('sectionDiscounts', discounts, 4);
  }

  /* ------------------------------------------------------ Página de cupons
     Só cupons, sem produto, com o código parcialmente oculto. O código
     completo fica no Telegram. Espelho de services/site_coupons.py (VPS):
     mesma máscara, mesmo agrupamento, mesma marcação.                        */
  const COUPON_PATHS = {
    amazon: '/cupons/amazon/',
    aliexpress: '/cupons/aliexpress/',
    shopee: '/cupons/shopee/',
    mercadolivre: '/cupons/mercado-livre/'
  };
  const LOGO_SIZES = { amazon: [66, 20], aliexpress: [92, 20], shopee: [63, 20], mercadolivre: [51, 20] };
  const STORE_LOGO_SIZES = {
    amazon: [80, 24],
    aliexpress: [97, 21],
    shopee: [84, 27],
    mercadolivre: [91, 36]
  };
  /** Um item por (loja, código), verificado mais recentemente primeiro.
      Usa last_seen (última confirmação), não data (primeira aparição): "há 40
      dias" num cupom confirmado há minutos faria parecer vencido.
      O código completo não sai daqui. */
  function uniqueCoupons(offers) {
    const grouped = new Map();
    offers.forEach(offer => {
      const code = String(offer.cupom || '').trim();
      if (!code || offer.cupom_no_telegram !== true) return;
      const store = String(offer.loja || '').trim().toLowerCase();
      const key = `${store}|${code.toUpperCase()}`;
      const token = couponToken(code);
      const checked = String(offer.last_seen || offer.data || '');
      const current = grouped.get(key);
      if (!current || checked > current.checked)
        grouped.set(key, {
          store,
          storeLabel: storeName(store),
          prefix: couponPrefix(code),
          code,
          token,
          checked,
          telegramUrl: telegramCouponUrl(offer.cupom_telegram_url)
        });
    });
    return [...grouped.values()].sort((a, b) =>
      a.checked < b.checked ? 1 : a.checked > b.checked ? -1 : 0
    );
  }

  function couponCard(coupon) {
    const label = escapeHtml(coupon.storeLabel);
    const prefix = escapeHtml(coupon.prefix);
    const code = escapeHtml(coupon.code);
    const token = escapeHtml(coupon.token);
    const unlocked = couponIsUnlocked(coupon.token);
    const size = LOGO_SIZES[coupon.store];
    const brand = size
      ? `<img class="coupon-card-logo" src="/assets/lojas/${coupon.store}.svg" alt="" width="${size[0]}" height="${size[1]}" decoding="async">`
      : `<span class="coupon-card-store">${label}</span>`;
    const checked = relativeTime(coupon.checked);
    const shownCode = unlocked ? code : `${prefix}<span class="coupon-card-mask">${COUPON_MASK}</span>`;
    const actionAttributes = unlocked
      ? `data-coupon="${code}"`
      : 'data-coupon-unlock="true"';
    const actionLabel = unlocked ? `${ICON.copy}Copiar cupom` : `${TELEGRAM_ICON}Ver cupom completo`;
    return (
      `<a class="coupon-card" data-store="${escapeHtml(coupon.store)}" data-coupon-token="${token}" ${actionAttributes} href="${escapeHtml(coupon.telegramUrl)}" target="_blank" rel="noopener" ` +
      `aria-label="Ver no Telegram o cupom ${label} que começa com ${prefix}">` +
      `<span class="coupon-card-top">${brand}<span class="coupon-card-time">${checked ? `verificado ${escapeHtml(checked)}` : 'Cupom ativo'}</span></span>` +
      '<span class="coupon-card-ticket">' +
      '<span class="coupon-card-label">Cupom</span>' +
      `<span class="coupon-card-code">${shownCode}</span>` +
      '</span>' +
      `<span class="coupon-card-cta">${actionLabel}</span>` +
      '</a>'
    );
  }

  function renderCoupons() {
    const coupons = uniqueCoupons(scopedOffers());
    if (resultCount)
      resultCount.innerHTML = coupons.length
        ? `<b>${coupons.length}</b> ${coupons.length === 1 ? 'cupom' : 'cupons'}`
        : 'Nenhum cupom';
    grid.innerHTML = coupons.length
      ? coupons.map(couponCard).join('')
      : `<div class="state">
          <img src="/favicon-192.png" alt="" width="76" height="76">
          <h3>Nenhum cupom ativo aqui agora</h3>
          <p>Os cupons mudam várias vezes por dia. Entre no canal para receber os próximos assim que aparecerem.</p>
          <a class="btn btn-primary" href="${TELEGRAM_URL}" target="_blank" rel="noopener">${TELEGRAM_ICON}Entrar no Telegram e liberar cupons</a>
        </div>`;
    const loadMore = $('#loadMore');
    if (loadMore) loadMore.hidden = true;
  }

  /* ------------------------------------------------------------ Renderiza */
  function render() {
    if (catalogStale && !allOffers.length) {
      if (resultCount) resultCount.textContent = 'Atualização atrasada';
      grid.innerHTML = `<div class="state" role="status">
        <img src="/favicon-192.png" alt="" width="76" height="76">
        <h3>A atualização das ofertas está temporariamente atrasada</h3>
        <p>Consulte nossas vitrines e confirme preço, estoque e condições diretamente na loja. As ofertas antigas ficam ocultas até uma nova conferência.</p>
        <a class="btn btn-primary" href="/#vitrines">Ver nossas vitrines</a>
        <button type="button" class="btn btn-secondary" onclick="location.reload()">Tentar novamente</button>
      </div>`;
      const loadMore = $('#loadMore');
      if (loadMore) loadMore.hidden = true;
      renderChips();
      renderCuratedSections();
      updateFilterControls();
      return;
    }
    if (isCouponPage) {
      renderCoupons();
      return;
    }
    const offers = filteredOffers();
    const shown = offers.slice(0, state.visible);

    if (resultCount) {
      resultCount.innerHTML = offers.length
        ? `<b>${offers.length}</b> oferta${offers.length === 1 ? '' : 's'}`
        : 'Nenhuma oferta';
    }

    if (!offers.length) {
      const filtered = clientFilterCount() > 0;
      grid.innerHTML = `<div class="state">
        <img src="/favicon-192.png" alt="" width="76" height="76">
        <h3>${filtered ? 'Nada com esses filtros agora' : 'Nenhuma oferta ativa nesta lista agora'}</h3>
        <p>${filtered ? 'Tire um filtro ou troque a busca.' : 'Assim que uma promoção aparecer, ela entra aqui.'} O catálogo é renovado várias vezes por dia.</p>
        ${
          filtered
            ? '<button type="button" class="btn btn-secondary" data-clear-all>Limpar filtros</button>'
            : '<a class="btn btn-secondary" href="/">Ver todas as ofertas</a>'
        }
      </div>`;
    } else {
      grid.innerHTML = shown.map(renderCard).join('');
    }

    const loadMore = $('#loadMore');
    if (loadMore) {
      const remaining = offers.length - shown.length;
      loadMore.hidden = remaining <= 0;
      const label = $('span', loadMore);
      if (label)
        label.textContent = `Carregar mais ${Math.min(remaining, PAGE_SIZE)} ofertas`;
    }

    renderChips();
    renderCuratedSections();
    updateFilterControls();
  }

  /* ------------------------------------------------------------- Controles */
  function updateFilterControls() {
    $$('[data-filter-category]').forEach(node =>
      node.setAttribute('aria-pressed', String(node.dataset.filterCategory === state.category))
    );
    $$('[data-filter-price]').forEach(node =>
      node.setAttribute('aria-pressed', String(node.dataset.filterPrice === state.price))
    );
    $$('[data-filter-discount]').forEach(node =>
      node.setAttribute(
        'aria-pressed',
        String(Number(node.dataset.filterDiscount) === state.discount)
      )
    );
    $$('[data-filter-coupon]').forEach(node =>
      node.setAttribute('aria-pressed', String(state.couponOnly))
    );
    $$('[data-filter-recent]').forEach(node =>
      node.setAttribute('aria-pressed', String(state.recentOnly))
    );
    $$('select[data-filter-order]').forEach(node => {
      node.value = state.order;
    });
    $$('select[data-filter-select="price"]').forEach(node => {
      node.value = state.price;
    });
    $$('select[data-filter-select="discount"]').forEach(node => {
      node.value = String(state.discount);
    });

    const count = clientFilterCount();
    const badge = $('#filterBadge');
    if (badge) {
      badge.hidden = count === 0;
      badge.textContent = String(count);
    }

    const applyLabel = $('#sheetApply span');
    if (applyLabel) {
      const total = filteredOffers().length;
      applyLabel.textContent = total
        ? `Ver ${total} oferta${total === 1 ? '' : 's'}`
        : 'Nenhuma oferta';
    }
  }

  function setFilter(patch, eventName, params) {
    Object.assign(state, patch, { visible: PAGE_SIZE });
    if (eventName) track(eventName, params);
    render();
  }

  function clearFilters() {
    Object.assign(state, {
      category: 'Todas',
      query: '',
      price: '',
      discount: 0,
      couponOnly: lockedCategory === 'Cupons',
      recentOnly: false,
      visible: PAGE_SIZE
    });
    $$('.search-input').forEach(input => {
      input.value = '';
    });
    track('clear_filters');
    render();
  }

  /* --------------------------------------------------------- Faixa de loja */
  function renderStoreStrip() {
    const list = $('#storeList');
    if (!list) return;
    // Na página de cupons a faixa conta cupons únicos e leva às páginas de
    // cupom de cada loja; no resto do site conta ofertas e leva às lojas.
    const counts = new Map();
    const items = isCouponPage
      ? uniqueCoupons(allOffers).map(coupon => coupon.store)
      : allOffers.map(offer => String(offer.loja || '').toLowerCase());
    items.forEach(slug => {
      if (STORE_NAMES[slug]) counts.set(slug, (counts.get(slug) || 0) + 1);
    });
    const total = items.length;
    const unit = count =>
      isCouponPage ? (count === 1 ? 'cupom' : 'cupons') : count === 1 ? 'oferta' : 'ofertas';
    const allHref = isCouponPage ? '/categorias/cupons.html' : '/';
    const storeHref = slug => (isCouponPage ? COUPON_PATHS[slug] : STORE_PATHS[slug]);

    // Só entram lojas que realmente têm oferta (ou cupom) no catálogo agora.
    const stores = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const current = lockedStore;

    // Logos oficiais em versão branca (assets/lojas/*.svg, origem no comentário
    // de cada arquivo). O alt carrega o nome da loja para leitores de tela.
    // Os cards são links de navegação, então o selecionado usa aria-current.
    const ALL_ICON =
      '<svg class="store-all-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';

    const card = (slug, label, href, count, selected) => {
      const logoSize = STORE_LOGO_SIZES[slug];
      const logoDimensions = logoSize
        ? ` width="${logoSize[0]}" height="${logoSize[1]}"`
        : '';
      return (
      `<a class="store-card" data-store="${slug}" href="${href}"${selected ? ' aria-current="page"' : ''} data-store-label="${escapeHtml(label)}">
        <span class="store-mark">${
          slug === 'todas'
            ? `${ALL_ICON}<span class="store-name">${escapeHtml(label)}</span>`
            : `<img class="store-logo" src="/assets/lojas/${slug}.svg" alt="${escapeHtml(label)}"${logoDimensions} decoding="async">`
        }</span>
        ${count ? `<span class="store-count">${count} ${unit(count)}</span>` : ''}
      </a>`
      );
    };

    list.innerHTML =
      card('todas', 'Todas', allHref, total, isHome || (isCouponPage && !current)) +
      stores
        .map(([slug, count]) =>
          card(slug, STORE_NAMES[slug], storeHref(slug), count, current === STORE_NAMES[slug])
        )
        .join('');
  }

  /* --------------------------------------------------------------- Eventos */
  document.addEventListener('click', event => {
    const target = event.target;

    const category = target.closest('[data-filter-category]');
    if (category)
      setFilter({ category: category.dataset.filterCategory }, 'filter_category', {
        category: category.dataset.filterCategory
      });

    const price = target.closest('[data-filter-price]');
    if (price) {
      const value = price.dataset.filterPrice === state.price ? '' : price.dataset.filterPrice;
      setFilter({ price: value }, 'filter_price', { price_range: value || 'todos' });
    }

    const discount = target.closest('[data-filter-discount]');
    if (discount) {
      const value =
        Number(discount.dataset.filterDiscount) === state.discount
          ? 0
          : Number(discount.dataset.filterDiscount);
      setFilter({ discount: value }, 'filter_discount', { min_discount: value });
    }

    if (target.closest('[data-filter-coupon]'))
      setFilter({ couponOnly: !state.couponOnly }, 'filter_coupon', {
        enabled: !state.couponOnly
      });

    if (target.closest('[data-filter-recent]'))
      setFilter({ recentOnly: !state.recentOnly }, 'filter_recent', {
        enabled: !state.recentOnly
      });

    const clear = target.closest('[data-clear]');
    if (clear) {
      const key = clear.dataset.clear;
      const resets = {
        category: 'Todas',
        price: '',
        discount: 0,
        couponOnly: false,
        recentOnly: false,
        query: ''
      };
      if (key === 'query') $$('.search-input').forEach(input => (input.value = ''));
      setFilter({ [key]: resets[key] });
    }

    if (target.closest('[data-clear-all]')) clearFilters();

    if (target.closest('#loadMore')) {
      state.visible += PAGE_SIZE;
      track('load_more', { visible: state.visible });
      render();
    }

    if (target.closest('#filterOpen')) {
      track('open_filters');
      filterSheet?.open();
    }
  });

  document.addEventListener('change', event => {
    const order = event.target.closest('select[data-filter-order]');
    if (order) setFilter({ order: order.value }, 'sort_offers', { order: order.value });

    const select = event.target.closest('select[data-filter-select]');
    if (!select) return;
    if (select.dataset.filterSelect === 'price')
      setFilter({ price: select.value }, 'filter_price', {
        price_range: select.value || 'todos'
      });
    if (select.dataset.filterSelect === 'discount')
      setFilter({ discount: Number(select.value) }, 'filter_discount', {
        min_discount: Number(select.value)
      });
  });

  const runSearch = debounce(value => {
    setFilter({ query: value });
    if (value.length >= 3) track('search', { search_term: value });
  }, 260);

  $$('.search-input').forEach(input => {
    input.addEventListener('input', () => {
      const value = input.value.trim();
      $$('.search-input').forEach(other => {
        if (other !== input) other.value = input.value;
      });
      runSearch(value);
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        searchOverlay?.close();
        $('#grid')?.scrollIntoView({ block: 'start' });
      }
    });
  });

  $('#sheetApply')?.addEventListener('click', () => filterSheet?.close());

  /* ----------------------------------------------------------- Carregamento */
  function showLoading() {
    if (!grid.querySelector('.card')) grid.innerHTML = renderSkeletons();
  }

  function showError() {
    if (grid.querySelector('.card')) return; // mantém o SSR se ele existir
    if (resultCount) resultCount.textContent = 'Indisponível';
    grid.innerHTML = `<div class="state">
      <img src="/favicon-192.png" alt="" width="76" height="76">
      <h3>As ofertas não carregaram</h3>
      <p>Verifique sua conexão e tente de novo.</p>
      <button type="button" class="btn btn-secondary" onclick="location.reload()">Tentar novamente</button>
    </div>`;
  }

  showLoading();

  loadCatalog()
    .then(offers => {
      allOffers = offers;
      loaded = true;
      renderStoreStrip();
      render();
      applyCouponUnlocks();
    })
    .catch(showError);

  // Rede caiu depois do load: avisa sem quebrar a página.
  addEventListener('offline', () => toast('Você está sem conexão.', 'error'));
  addEventListener('online', () => {
    if (!loaded) location.reload();
  });
})();
