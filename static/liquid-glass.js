/*!
 * LiquidGlass for MOG AI (adapted from Pi-zzy/liquid-glass v1.0.0, MIT License)
 * Apple iOS 26 style real optical edge refraction via SVG feDisplacementMap,
 * subtle chromatic dispersion, specular sheen, and automatic Safari/Firefox fallback.
 */
(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const instances = new Map();
  let uid = 0;

  const DEFAULTS = {
    radius: 'auto',
    refraction: 26,
    edgeWidth: 24,
    blur: 5,
    saturate: 1.75,
    brightness: 1.08,
    chromatic: 0.025,
    tint: null,
    sheen: true,
    draggable: false
  };

  function generateDisplacementMap(width, height, radius, edgeWidth) {
    // Downscale SDF rasterization on large cards for smooth mobile performance;
    // feImage smoothly interpolates it on the GPU.
    const maxDim = Math.max(width, height);
    const ratio = maxDim > 420 ? 420 / maxDim : 1;
    const cw = Math.max(4, Math.round(width * ratio));
    const ch = Math.max(4, Math.round(height * ratio));
    const r = Math.max(0, Math.min(radius * ratio, cw / 2, ch / 2));
    const ew = Math.max(1.5, edgeWidth * ratio);

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(cw, ch);
    const data = image.data;
    const halfW = cw / 2;
    const halfH = ch / 2;

    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const px = x + 0.5 - halfW;
        const py = y + 0.5 - halfH;

        const qx = Math.abs(px) - (halfW - r);
        const qy = Math.abs(py) - (halfH - r);
        const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
        const inside = Math.min(Math.max(qx, qy), 0);
        const sdf = outside + inside - r;

        let nx = 0, ny = 0;
        if (qx > 0 && qy > 0) {
          const len = Math.hypot(qx, qy) || 1;
          nx = (Math.sign(px) * qx) / len;
          ny = (Math.sign(py) * qy) / len;
        } else if (qx > 0) {
          nx = Math.sign(px) || 1;
        } else if (qy > 0) {
          ny = Math.sign(py) || 1;
        }

        const depth = Math.max(-sdf, 0);
        let t = 1 - Math.min(depth / ew, 1);
        t = t * t * (3 - 2 * t);
        const over = Math.max(sdf, 0);
        t *= Math.max(0, 1 - over / 2);

        const mag = t * 127;
        const i = (y * cw + x) * 4;
        data[i] = 128 + nx * mag;
        data[i + 1] = 128 + ny * mag;
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  function createFilterDef(id, mapURI, width, height, opts) {
    const filter = document.createElementNS(SVG_NS, 'filter');
    filter.setAttribute('id', id);
    filter.setAttribute('x', '0');
    filter.setAttribute('y', '0');
    filter.setAttribute('width', '100%');
    filter.setAttribute('height', '100%');
    filter.setAttribute('color-interpolation-filters', 'sRGB');

    const image = document.createElementNS(SVG_NS, 'feImage');
    image.setAttribute('href', mapURI);
    image.setAttribute('x', '0');
    image.setAttribute('y', '0');
    image.setAttribute('width', width);
    image.setAttribute('height', height);
    image.setAttribute('preserveAspectRatio', 'none');
    image.setAttribute('result', 'map');
    filter.appendChild(image);

    const scale = Math.max(0, opts.refraction);
    const chroma = Math.max(0, opts.chromatic);
    const channels = chroma > 0
      ? [['R', scale * (1 + chroma)], ['G', scale], ['B', scale * (1 - chroma)]]
      : [['R', scale]];

    const blends = [];
    channels.forEach(function (ch, idx) {
      const disp = document.createElementNS(SVG_NS, 'feDisplacementMap');
      disp.setAttribute('in', 'SourceGraphic');
      disp.setAttribute('in2', 'map');
      disp.setAttribute('scale', ch[1]);
      disp.setAttribute('xChannelSelector', 'R');
      disp.setAttribute('yChannelSelector', 'G');
      disp.setAttribute('result', 'disp' + idx);
      filter.appendChild(disp);

      if (channels.length === 1) return;

      const keep = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0];
      keep[idx * 6] = 1;
      const matrix = document.createElementNS(SVG_NS, 'feColorMatrix');
      matrix.setAttribute('in', 'disp' + idx);
      matrix.setAttribute('type', 'matrix');
      matrix.setAttribute('values', keep.join(' '));
      matrix.setAttribute('result', 'chan' + idx);
      filter.appendChild(matrix);
      blends.push('chan' + idx);
    });

    if (channels.length > 1) {
      let last = blends[0];
      for (let i = 1; i < blends.length; i++) {
        const blend = document.createElementNS(SVG_NS, 'feBlend');
        blend.setAttribute('in', last);
        blend.setAttribute('in2', blends[i]);
        blend.setAttribute('mode', 'screen');
        if (i < blends.length - 1) blend.setAttribute('result', 'mix' + i);
        filter.appendChild(blend);
        last = i < blends.length - 1 ? 'mix' + i : last;
      }
    }
    return filter;
  }

  function readRadius(el, fallback) {
    const r = parseFloat(getComputedStyle(el).borderTopLeftRadius);
    if (!isFinite(r) || r <= 0) return fallback;
    return Math.min(r, el.offsetWidth / 2, el.offsetHeight / 2);
  }

  const supportsSvgBackdrop = (() => {
    try {
      const isWebKitOnly = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|OPR|CriOS/.test(navigator.userAgent);
      if (isWebKitOnly) return false;
      return CSS.supports('backdrop-filter', 'url(#f)') ||
             CSS.supports('-webkit-backdrop-filter', 'url(#f)');
    } catch (e) {
      return false;
    }
  })();

  if (!supportsSvgBackdrop) {
    document.documentElement.classList.add('no-svg-backdrop-filter');
  }

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  class LiquidGlass {
    constructor(el, options) {
      if (!el || el.nodeType !== 1) return;
      if (instances.has(el)) return instances.get(el);

      this.el = el;
      this.id = 'lg-' + (++uid);
      this.options = Object.assign({}, DEFAULTS, options || {});
      this._destroyed = false;
      this._lastSize = { w: 0, h: 0 };

      this._buildDom();
      this._mountFilter();
      this._observe();
      if (!reducedMotion) this._bindSheen();

      instances.set(el, this);
    }

    _buildDom() {
      const el = this.el;
      el.classList.add('liquid-glass');

      const content = document.createElement('div');
      content.className = 'lg-content';
      while (el.firstChild) content.appendChild(el.firstChild);
      el.appendChild(content);
      this._content = content;

      const backdrop = document.createElement('div');
      backdrop.className = 'lg-backdrop';
      el.insertBefore(backdrop, content);
      this._backdrop = backdrop;

      const tint = document.createElement('div');
      tint.className = 'lg-tint';
      if (this.options.tint) tint.style.background = this.options.tint;
      el.insertBefore(tint, content);
      this._tint = tint;

      const sheen = document.createElement('div');
      sheen.className = 'lg-sheen';
      if (!this.options.sheen) sheen.style.display = 'none';
      el.insertBefore(sheen, content);
      this._sheen = sheen;
    }

    _mountFilter() {
      if (this._destroyed) return;
      const el = this.el;
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);

      if (w < 8 || h < 8) {
        this._applyFallbackBackdrop();
        return;
      }
      if (Math.abs(w - this._lastSize.w) < 2 && Math.abs(h - this._lastSize.h) < 2 && this._svg) {
        return;
      }
      this._lastSize = { w: w, h: h };

      if (!supportsSvgBackdrop) {
        this._applyFallbackBackdrop();
        return;
      }

      if (this._svg && this._svg.parentNode) this._svg.remove();

      const radius = this.options.radius === 'auto'
        ? readRadius(el, Math.min(w, h) / 2)
        : Math.min(this.options.radius, w / 2, h / 2);

      const map = generateDisplacementMap(w, h, radius, this.options.edgeWidth);
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'lg-svg-defs');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.setAttribute('aria-hidden', 'true');
      svg.style.position = 'absolute';
      const defs = document.createElementNS(SVG_NS, 'defs');
      this._filterEl = createFilterDef(this.id, map.toDataURL('image/png'), w, h, this.options);
      defs.appendChild(this._filterEl);
      svg.appendChild(defs);
      document.body.appendChild(svg);
      this._svg = svg;

      this._applyBackdropFilter();
    }

    _applyFallbackBackdrop() {
      const o = this.options;
      const fb = [
        'blur(' + Math.max(12, o.blur * 2.4) + 'px)',
        'saturate(' + o.saturate + ')',
        'brightness(' + o.brightness + ')'
      ].join(' ');
      this._backdrop.style.backdropFilter = fb;
      this._backdrop.style.webkitBackdropFilter = fb;
    }

    _applyBackdropFilter() {
      const o = this.options;
      const base = 'url(#' + this.id + ')';
      const rest = [
        o.blur > 0 ? 'blur(' + o.blur + 'px)' : null,
        'saturate(' + o.saturate + ')',
        o.brightness !== 1 ? 'brightness(' + o.brightness + ')' : null
      ].filter(Boolean).join(' ');
      this._backdrop.style.backdropFilter = base + ' ' + rest;
      this._backdrop.style.webkitBackdropFilter = base + ' ' + rest;
    }

    _observe() {
      if (typeof ResizeObserver === 'function') {
        this._ro = new ResizeObserver(() => this._scheduleRebuild());
        this._ro.observe(this.el);
      } else {
        window.addEventListener('resize', () => this._scheduleRebuild());
      }
    }

    _scheduleRebuild() {
      if (this._rebuildRaf || this._destroyed) return;
      this._rebuildRaf = requestAnimationFrame(() => {
        this._rebuildRaf = 0;
        this._mountFilter();
      });
    }

    _bindSheen() {
      this.el.addEventListener('pointermove', (e) => {
        if (!this.options.sheen || this._destroyed) return;
        const rect = this.el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;
        this.el.style.setProperty('--lg-mx', x.toFixed(1) + '%');
        this.el.style.setProperty('--lg-my', y.toFixed(1) + '%');
        this.el.classList.add('lg-hover');
      });
      this.el.addEventListener('pointerleave', () => this.el.classList.remove('lg-hover'));
    }

    refresh() {
      this._lastSize = { w: 0, h: 0 };
      this._mountFilter();
      return this;
    }

    static for(el) { return instances.get(el) || null; }
  }

  function autoInit() {
    const isMobile = window.innerWidth <= 640;
    document.querySelectorAll('[data-liquid-glass]').forEach((el) => {
      if (instances.has(el)) return;
      const d = el.dataset;
      const opts = {
        radius: d.radius === 'auto' || !d.radius ? 'auto' : parseFloat(d.radius),
        refraction: d.refraction !== undefined ? parseFloat(d.refraction) : (isMobile ? 22 : 28),
        edgeWidth: d.edgeWidth !== undefined ? parseFloat(d.edgeWidth) : (isMobile ? 20 : 26),
        blur: d.blur !== undefined ? parseFloat(d.blur) : 5,
        saturate: d.saturate !== undefined ? parseFloat(d.saturate) : 1.75,
        brightness: d.brightness !== undefined ? parseFloat(d.brightness) : 1.08,
        chromatic: d.chromatic !== undefined ? parseFloat(d.chromatic) : (isMobile ? 0.018 : 0.028)
      };
      new LiquidGlass(el, opts);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoInit);
  } else {
    autoInit();
  }

  global.LiquidGlass = LiquidGlass;
})(typeof window !== 'undefined' ? window : this);
