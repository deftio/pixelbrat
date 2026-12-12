/* Pixelbrat browser-side image filters.
 *
 * Everything here runs in the browser (or in Node, for the tests): the camera only
 * sends JPEG. Images are plain {width, height, data} objects with RGBA bytes in
 * data, the same shape as a canvas ImageData, so canvas frames go in and out
 * without copies.
 *
 *   PixelbratFilters.FILTERS      every filter: id, name, group, params, apply()
 *   PixelbratFilters.run(pipeline, img, state)
 *                                 pipeline: [{id, on, params}], applied in order;
 *                                 state: an object kept between frames (temporal filters)
 *   PixelbratFilters.histogram(img), .toAscii(img, cols), .convolve(img, k, size, div, bias)
 *   PixelbratFilters.PRESETS      named pipelines
 *
 * Loaded by the camera's web app (served as /js/filters.js) and by the GitHub Pages
 * demo. No dependencies.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PixelbratFilters = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function clamp(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }
  function create(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  function copy(img) { return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) }; }
  function luma(r, g, b) { return 0.299 * r + 0.587 * g + 0.114 * b; }

  // Apply a 256-entry table to R, G and B.
  function lut(img, table) {
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) { d[i] = table[d[i]]; d[i + 1] = table[d[i + 1]]; d[i + 2] = table[d[i + 2]]; }
    return img;
  }
  function makeLut(fn) { var t = new Uint8ClampedArray(256); for (var i = 0; i < 256; i++) t[i] = clamp(Math.round(fn(i))); return t; }

  // ---------------- convolution ----------------

  // kernel: size*size numbers, row-major. Edges clamp. alpha is kept.
  function convolve(img, kernel, size, divisor, bias, abs) {
    var w = img.width, h = img.height, src = img.data, out = new Uint8ClampedArray(src.length);
    var half = size >> 1, div = divisor || 1, b = bias || 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var r = 0, g = 0, bl = 0, k = 0;
        for (var ky = -half; ky <= half; ky++) {
          var yy = y + ky; yy = yy < 0 ? 0 : yy >= h ? h - 1 : yy;
          for (var kx = -half; kx <= half; kx++, k++) {
            var wv = kernel[k];
            if (!wv) continue;
            var xx = x + kx; xx = xx < 0 ? 0 : xx >= w ? w - 1 : xx;
            var p = (yy * w + xx) * 4;
            r += src[p] * wv; g += src[p + 1] * wv; bl += src[p + 2] * wv;
          }
        }
        var o = (y * w + x) * 4;
        r = r / div + b; g = g / div + b; bl = bl / div + b;
        if (abs) { r = Math.abs(r); g = Math.abs(g); bl = Math.abs(bl); }
        out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = src[o + 3];
      }
    }
    return { width: w, height: h, data: out };
  }

  // Separable box blur (fast at any radius) on R, G, B.
  function boxBlur(img, radius) {
    radius = Math.max(1, Math.round(radius));
    var w = img.width, h = img.height, d = img.data, tmp = new Float32Array(w * h * 3);
    var n = radius * 2 + 1, x, y, c, i;
    for (y = 0; y < h; y++) {
      for (c = 0; c < 3; c++) {
        var acc = 0;
        for (i = -radius; i <= radius; i++) acc += d[(y * w + Math.min(w - 1, Math.max(0, i))) * 4 + c];
        for (x = 0; x < w; x++) {
          tmp[(y * w + x) * 3 + c] = acc / n;
          var add = Math.min(w - 1, x + radius + 1), sub = Math.max(0, x - radius);
          acc += d[(y * w + add) * 4 + c] - d[(y * w + sub) * 4 + c];
        }
      }
    }
    for (x = 0; x < w; x++) {
      for (c = 0; c < 3; c++) {
        var a2 = 0;
        for (i = -radius; i <= radius; i++) a2 += tmp[(Math.min(h - 1, Math.max(0, i)) * w + x) * 3 + c];
        for (y = 0; y < h; y++) {
          d[(y * w + x) * 4 + c] = a2 / n;
          var ad = Math.min(h - 1, y + radius + 1), sb = Math.max(0, y - radius);
          a2 += tmp[(ad * w + x) * 3 + c] - tmp[(sb * w + x) * 3 + c];
        }
      }
    }
    return img;
  }

  // Gradient magnitude from two kernels (Sobel, Prewitt, Roberts), on luminance.
  function gradient(img, kx, ky, size, scale) {
    var w = img.width, h = img.height, d = img.data, L = new Float32Array(w * h), i, x, y;
    for (i = 0; i < w * h; i++) L[i] = luma(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
    var out = new Uint8ClampedArray(d.length), half = size === 2 ? 0 : 1;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var gx = 0, gy = 0, k = 0;
        for (var j = -half; j < size - half; j++) {
          var yy = Math.min(h - 1, Math.max(0, y + j));
          for (var m = -half; m < size - half; m++, k++) {
            var v = L[yy * w + Math.min(w - 1, Math.max(0, x + m))];
            gx += v * kx[k]; gy += v * ky[k];
          }
        }
        var g = Math.sqrt(gx * gx + gy * gy) * scale, o = (y * w + x) * 4;
        out[o] = out[o + 1] = out[o + 2] = g; out[o + 3] = 255;
      }
    }
    return { width: w, height: h, data: out };
  }

  var SOBEL_X = [-1, 0, 1, -2, 0, 2, -1, 0, 1], SOBEL_Y = [-1, -2, -1, 0, 0, 0, 1, 2, 1];
  var PREWITT_X = [-1, 0, 1, -1, 0, 1, -1, 0, 1], PREWITT_Y = [-1, -1, -1, 0, 0, 0, 1, 1, 1];
  var ROBERTS_X = [1, 0, 0, -1], ROBERTS_Y = [0, 1, -1, 0];

  // ---------------- geometry ----------------

  function rotate(img, deg) {
    deg = ((deg % 360) + 360) % 360;
    if (!deg) return img;
    var w = img.width, h = img.height, s = img.data;
    var ow = deg === 180 ? w : h, oh = deg === 180 ? h : w, out = create(ow, oh), d = out.data;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var nx, ny;
        if (deg === 90) { nx = h - 1 - y; ny = x; }
        else if (deg === 180) { nx = w - 1 - x; ny = h - 1 - y; }
        else { nx = y; ny = w - 1 - x; }
        var si = (y * w + x) * 4, di = (ny * ow + nx) * 4;
        d[di] = s[si]; d[di + 1] = s[si + 1]; d[di + 2] = s[si + 2]; d[di + 3] = s[si + 3];
      }
    }
    return out;
  }

  function flip(img, horizontal, vertical) {
    if (!horizontal && !vertical) return img;
    var w = img.width, h = img.height, s = img.data, out = create(w, h), d = out.data;
    for (var y = 0; y < h; y++) {
      var sy = vertical ? h - 1 - y : y;
      for (var x = 0; x < w; x++) {
        var sx = horizontal ? w - 1 - x : x, si = (sy * w + sx) * 4, di = (y * w + x) * 4;
        d[di] = s[si]; d[di + 1] = s[si + 1]; d[di + 2] = s[si + 2]; d[di + 3] = s[si + 3];
      }
    }
    return out;
  }

  // Zoom into a window centred at (cx, cy) (fractions), back to the full size (bilinear).
  function zoom(img, factor, cx, cy) {
    if (factor <= 1) return img;
    var w = img.width, h = img.height, s = img.data, out = create(w, h), d = out.data;
    var vw = w / factor, vh = h / factor;
    var x0 = Math.min(w - vw, Math.max(0, cx * w - vw / 2)), y0 = Math.min(h - vh, Math.max(0, cy * h - vh / 2));
    for (var y = 0; y < h; y++) {
      var fy = y0 + (y + 0.5) / factor - 0.5, iy = Math.max(0, Math.floor(fy)), ty = fy - iy, iy2 = Math.min(h - 1, iy + 1);
      for (var x = 0; x < w; x++) {
        var fx = x0 + (x + 0.5) / factor - 0.5, ix = Math.max(0, Math.floor(fx)), tx = fx - ix, ix2 = Math.min(w - 1, ix + 1);
        var a = (iy * w + ix) * 4, b = (iy * w + ix2) * 4, c = (iy2 * w + ix) * 4, e = (iy2 * w + ix2) * 4, o = (y * w + x) * 4;
        for (var k = 0; k < 3; k++)
          d[o + k] = (s[a + k] * (1 - tx) + s[b + k] * tx) * (1 - ty) + (s[c + k] * (1 - tx) + s[e + k] * tx) * ty;
        d[o + 3] = 255;
      }
    }
    return out;
  }

  // Crop to a window (fractions of the frame); the output is the window's size.
  function crop(img, fx, fy, fw, fh) {
    var w = img.width, h = img.height;
    var x0 = Math.round(Math.max(0, Math.min(1, fx)) * w), y0 = Math.round(Math.max(0, Math.min(1, fy)) * h);
    var cw = Math.max(1, Math.min(w - x0, Math.round(fw * w))), ch = Math.max(1, Math.min(h - y0, Math.round(fh * h)));
    if (cw === w && ch === h) return img;
    var out = create(cw, ch);
    for (var y = 0; y < ch; y++) out.data.set(img.data.subarray(((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + cw) * 4), y * cw * 4);
    return out;
  }

  // ---------------- analysis ----------------

  function histogram(img) {
    var r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), l = new Uint32Array(256), d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      r[d[i]]++; g[d[i + 1]]++; b[d[i + 2]]++;
      l[Math.round(luma(d[i], d[i + 1], d[i + 2]))]++;
    }
    return { r: r, g: g, b: b, l: l, pixels: d.length / 4 };
  }

  // Levels at which `clip` of the pixels are darker / brighter.
  function percentiles(hist, clip) {
    var n = hist.pixels, lo = 0, hi = 255, acc = 0, cut = n * clip;
    for (lo = 0; lo < 255; lo++) { acc += hist.l[lo]; if (acc > cut) break; }
    acc = 0;
    for (hi = 255; hi > 0; hi--) { acc += hist.l[hi]; if (acc > cut) break; }
    return [lo, Math.max(hi, lo + 1)];
  }

  var ASCII_RAMP = ' .:-=+*#%@';
  function toAscii(img, cols, invert) {
    cols = Math.max(8, Math.min(200, cols || 80));
    var w = img.width, h = img.height, cw = w / cols, chh = cw * 2, rows = Math.max(1, Math.floor(h / chh)), out = [];
    var ramp = invert ? ASCII_RAMP.split('').reverse().join('') : ASCII_RAMP;
    for (var r = 0; r < rows; r++) {
      var line = '';
      for (var c = 0; c < cols; c++) {
        var x = Math.min(w - 1, Math.floor((c + 0.5) * cw)), y = Math.min(h - 1, Math.floor((r + 0.5) * chh)), p = (y * w + x) * 4;
        var v = luma(img.data[p], img.data[p + 1], img.data[p + 2]) / 255;
        line += ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))];
      }
      out.push(line);
    }
    return out.join('\n');
  }

  // False colour, black - purple - red - orange - yellow - white.
  var HEAT = [[0, 0, 0], [60, 0, 110], [170, 20, 90], [235, 90, 20], [250, 200, 40], [255, 255, 255]];
  function heatColor(v) {
    var f = v / 255 * (HEAT.length - 1), i = Math.min(HEAT.length - 2, Math.floor(f)), t = f - i, a = HEAT[i], b = HEAT[i + 1];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  var HEAT_LUT = (function () { var t = []; for (var i = 0; i < 256; i++) t.push(heatColor(i)); return t; })();

  // ---------------- the filter table ----------------

  function P(id, label, min, max, step, def, extra) {
    var p = { id: id, label: label, type: 'range', min: min, max: max, step: step, def: def };
    if (extra) for (var k in extra) p[k] = extra[k];
    return p;
  }
  function S(id, label, options, def) { return { id: id, label: label, type: 'select', options: options, def: def }; }
  function B(id, label, def) { return { id: id, label: label, type: 'bool', def: !!def }; }

  var FILTERS = [
    // Adjust
    { id: 'brightness', name: 'Brightness', group: 'Adjust', params: [P('amount', 'Amount', -100, 100, 1, 0)],
      apply: function (img, p) { var a = p.amount * 2.55; return lut(img, makeLut(function (v) { return v + a; })); } },
    { id: 'contrast', name: 'Contrast', group: 'Adjust', params: [P('amount', 'Amount', -100, 100, 1, 0)],
      apply: function (img, p) {
        var c = p.amount * 2.55, f = (259 * (c + 255)) / (255 * (259 - c));
        return lut(img, makeLut(function (v) { return f * (v - 128) + 128; }));
      } },
    { id: 'gamma', name: 'Gamma', group: 'Adjust', params: [P('gamma', 'Gamma', 0.2, 3, 0.05, 1)],
      apply: function (img, p) { var g = 1 / p.gamma; return lut(img, makeLut(function (v) { return 255 * Math.pow(v / 255, g); })); } },
    { id: 'saturation', name: 'Saturation', group: 'Adjust', params: [P('amount', 'Amount', 0, 3, 0.05, 1)],
      apply: function (img, p) {
        var d = img.data, s = p.amount;
        for (var i = 0; i < d.length; i += 4) {
          var l = luma(d[i], d[i + 1], d[i + 2]);
          d[i] = l + (d[i] - l) * s; d[i + 1] = l + (d[i + 1] - l) * s; d[i + 2] = l + (d[i + 2] - l) * s;
        }
        return img;
      } },
    { id: 'stretch', name: 'Contrast stretch', group: 'Adjust', params: [P('clip', 'Clip %', 0, 10, 0.1, 1)],
      help: 'auto levels from the histogram',
      apply: function (img, p) {
        var lh = percentiles(histogram(img), p.clip / 100), lo = lh[0], span = lh[1] - lh[0];
        return lut(img, makeLut(function (v) { return (v - lo) * 255 / span; }));
      } },
    // Colour
    { id: 'grayscale', name: 'Grayscale', group: 'Color', params: [],
      apply: function (img) {
        var d = img.data;
        for (var i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = luma(d[i], d[i + 1], d[i + 2]);
        return img;
      } },
    { id: 'sepia', name: 'Sepia', group: 'Color', params: [P('amount', 'Amount', 0, 1, 0.05, 1)],
      apply: function (img, p) {
        var d = img.data, a = p.amount;
        for (var i = 0; i < d.length; i += 4) {
          var r = d[i], g = d[i + 1], b = d[i + 2];
          d[i] = r + ((0.393 * r + 0.769 * g + 0.189 * b) - r) * a;
          d[i + 1] = g + ((0.349 * r + 0.686 * g + 0.168 * b) - g) * a;
          d[i + 2] = b + ((0.272 * r + 0.534 * g + 0.131 * b) - b) * a;
        }
        return img;
      } },
    { id: 'negative', name: 'Negative', group: 'Color', params: [],
      apply: function (img) { return lut(img, makeLut(function (v) { return 255 - v; })); } },
    { id: 'channel', name: 'RGB channel', group: 'Color', params: [S('channel', 'Channel', ['red', 'green', 'blue'], 'red'), B('mono', 'As gray', false)],
      apply: function (img, p) {
        var d = img.data, c = p.channel === 'green' ? 1 : p.channel === 'blue' ? 2 : 0;
        for (var i = 0; i < d.length; i += 4) {
          var v = d[i + c];
          if (p.mono) { d[i] = d[i + 1] = d[i + 2] = v; }
          else { d[i] = c === 0 ? v : 0; d[i + 1] = c === 1 ? v : 0; d[i + 2] = c === 2 ? v : 0; }
        }
        return img;
      } },
    { id: 'falsecolor', name: 'False color', group: 'Color', params: [], help: 'luminance as a heat palette',
      apply: function (img) {
        var d = img.data;
        for (var i = 0; i < d.length; i += 4) { var c = HEAT_LUT[Math.round(luma(d[i], d[i + 1], d[i + 2]))]; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; }
        return img;
      } },
    // Edges
    { id: 'sobel', name: 'Sobel edges', group: 'Edges', params: [P('gain', 'Gain', 0.2, 4, 0.1, 1)],
      apply: function (img, p) { return gradient(img, SOBEL_X, SOBEL_Y, 3, p.gain / 4); } },
    { id: 'prewitt', name: 'Prewitt edges', group: 'Edges', params: [P('gain', 'Gain', 0.2, 4, 0.1, 1)],
      apply: function (img, p) { return gradient(img, PREWITT_X, PREWITT_Y, 3, p.gain / 3); } },
    { id: 'roberts', name: 'Roberts cross', group: 'Edges', params: [P('gain', 'Gain', 0.2, 4, 0.1, 1)],
      apply: function (img, p) { return gradient(img, ROBERTS_X, ROBERTS_Y, 2, p.gain); } },
    { id: 'laplacian', name: 'Laplacian', group: 'Edges', params: [P('gain', 'Gain', 0.2, 4, 0.1, 1)],
      apply: function (img, p) { return convolve(img, [0, -1, 0, -1, 4, -1, 0, -1, 0], 3, 1 / p.gain, 0, true); } },
    // Blur and sharpen
    { id: 'gaussian', name: 'Gaussian blur', group: 'Blur', params: [P('radius', 'Radius', 1, 8, 1, 2)],
      help: 'three box passes approximate a Gaussian',
      apply: function (img, p) { var r = Math.max(1, Math.round(p.radius / 1.7)); boxBlur(img, r); boxBlur(img, r); return boxBlur(img, r); } },
    { id: 'box', name: 'Box blur', group: 'Blur', params: [P('radius', 'Radius', 1, 10, 1, 2)],
      apply: function (img, p) { return boxBlur(img, p.radius); } },
    { id: 'sharpen', name: 'Sharpen', group: 'Blur', params: [P('amount', 'Amount', 0, 3, 0.1, 1)],
      apply: function (img, p) { var a = p.amount; return convolve(img, [0, -a, 0, -a, 1 + 4 * a, -a, 0, -a, 0], 3, 1, 0); } },
    { id: 'emboss', name: 'Emboss', group: 'Blur', params: [],
      apply: function (img) { return convolve(img, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 3, 1, 0); } },
    { id: 'kernel', name: 'Custom kernel', group: 'Blur', help: 'edit the matrix; divisor 0 = sum of weights',
      params: [S('size', 'Size', ['3', '5'], '3'), P('divisor', 'Divisor', 0, 64, 1, 0), P('bias', 'Bias', -128, 128, 1, 0), B('abs', 'Absolute', false)],
      kernel: true,
      apply: function (img, p) {
        var n = p.size === '5' ? 5 : 3, k = (p.matrix || []).slice(0, n * n);
        while (k.length < n * n) k.push(0);
        var sum = k.reduce(function (a, b) { return a + b; }, 0), div = p.divisor || sum || 1;
        return convolve(img, k, n, div, p.bias, p.abs);
      } },
    // Stylize
    { id: 'posterize', name: 'Posterize', group: 'Stylize', params: [P('levels', 'Levels', 2, 16, 1, 4)],
      apply: function (img, p) {
        var n = p.levels - 1;
        return lut(img, makeLut(function (v) { return Math.round(v / 255 * n) * 255 / n; }));
      } },
    { id: 'pixelate', name: 'Pixelate', group: 'Stylize', params: [P('size', 'Block', 2, 48, 1, 8)],
      apply: function (img, p) {
        var w = img.width, h = img.height, d = img.data, s = Math.round(p.size);
        for (var by = 0; by < h; by += s) for (var bx = 0; bx < w; bx += s) {
          var r = 0, g = 0, b = 0, n = 0, x, y, i;
          for (y = by; y < Math.min(h, by + s); y++) for (x = bx; x < Math.min(w, bx + s); x++) { i = (y * w + x) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
          r /= n; g /= n; b /= n;
          for (y = by; y < Math.min(h, by + s); y++) for (x = bx; x < Math.min(w, bx + s); x++) { i = (y * w + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; }
        }
        return img;
      } },
    { id: 'threshold', name: 'Threshold', group: 'Stylize', params: [P('level', 'Level', 0, 255, 1, 128)],
      apply: function (img, p) {
        var d = img.data;
        for (var i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = luma(d[i], d[i + 1], d[i + 2]) >= p.level ? 255 : 0;
        return img;
      } },
    { id: 'vignette', name: 'Vignette', group: 'Stylize', params: [P('amount', 'Amount', 0, 1, 0.05, 0.5)],
      apply: function (img, p) {
        var w = img.width, h = img.height, d = img.data, cx = w / 2, cy = h / 2, max = Math.sqrt(cx * cx + cy * cy);
        for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
          var dx = x - cx, dy = y - cy, f = 1 - p.amount * Math.pow(Math.sqrt(dx * dx + dy * dy) / max, 2), i = (y * w + x) * 4;
          d[i] *= f; d[i + 1] *= f; d[i + 2] *= f;
        }
        return img;
      } },
    // Fun
    { id: 'rgbshift', name: 'RGB shift', group: 'Fun', params: [P('shift', 'Shift', 0, 30, 1, 6)],
      apply: function (img, p) {
        var w = img.width, h = img.height, s = new Uint8ClampedArray(img.data), d = img.data, k = Math.round(p.shift);
        for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
          var i = (y * w + x) * 4;
          d[i] = s[(y * w + Math.min(w - 1, x + k)) * 4];
          d[i + 2] = s[(y * w + Math.max(0, x - k)) * 4 + 2];
        }
        return img;
      } },
    { id: 'scanlines', name: 'Scanlines', group: 'Fun', params: [P('amount', 'Darken', 0, 1, 0.05, 0.4)],
      apply: function (img, p) {
        var w = img.width, h = img.height, d = img.data, f = 1 - p.amount;
        for (var y = 1; y < h; y += 2) for (var x = 0; x < w; x++) { var i = (y * w + x) * 4; d[i] *= f; d[i + 1] *= f; d[i + 2] *= f; }
        return img;
      } },
    { id: 'kaleido', name: 'Kaleidoscope', group: 'Fun', params: [], help: 'the top-left quarter, mirrored four ways',
      apply: function (img) {
        var w = img.width, h = img.height, d = img.data, hw = w >> 1, hh = h >> 1;
        for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
          var sx = x < hw ? x : w - 1 - x, sy = y < hh ? y : h - 1 - y;
          if (sx === x && sy === y) continue;
          var i = (y * w + x) * 4, j = (sy * w + sx) * 4;
          d[i] = d[j]; d[i + 1] = d[j + 1]; d[i + 2] = d[j + 2];
        }
        return img;
      } },
    // Geometry
    { id: 'rotate', name: 'Rotate', group: 'Geometry', params: [S('deg', 'Degrees', ['90', '180', '270'], '90')],
      apply: function (img, p) { return rotate(img, +p.deg); } },
    { id: 'flip', name: 'Flip', group: 'Geometry', params: [B('h', 'Horizontal', true), B('v', 'Vertical', false)],
      apply: function (img, p) { return flip(img, p.h, p.v); } },
    { id: 'zoom', name: 'Zoom', group: 'Geometry', params: [P('factor', 'Zoom', 1, 8, 0.1, 2), P('x', 'Center x', 0, 1, 0.01, 0.5), P('y', 'Center y', 0, 1, 0.01, 0.5)],
      apply: function (img, p) { return zoom(img, p.factor, p.x, p.y); } },
    { id: 'crop', name: 'Crop', group: 'Geometry', params: [P('x', 'Left', 0, 0.9, 0.01, 0.1), P('y', 'Top', 0, 0.9, 0.01, 0.1), P('w', 'Width', 0.1, 1, 0.01, 0.8), P('h', 'Height', 0.1, 1, 0.01, 0.8)],
      apply: function (img, p) { return crop(img, p.x, p.y, p.w, p.h); } },
    // Temporal: these keep state between frames
    { id: 'average', name: 'Temporal average', group: 'Temporal', temporal: true, params: [P('frames', 'Frames', 2, 32, 1, 8)],
      help: 'running mean of the last frames: smooths noise, blurs motion',
      apply: function (img, p, st) {
        var d = img.data, a = 1 / p.frames;
        if (!st.acc || st.acc.length !== d.length) { st.acc = Float32Array.from(d); return img; }
        for (var i = 0; i < d.length; i++) { st.acc[i] += (d[i] - st.acc[i]) * a; d[i] = st.acc[i]; }
        return img;
      } },
    { id: 'denoise', name: 'Noise reduction', group: 'Temporal', temporal: true, params: [P('strength', 'Strength', 0.05, 0.95, 0.05, 0.7), P('motion', 'Motion', 4, 80, 1, 24)],
      help: 'averages still areas over time; moving pixels pass through',
      apply: function (img, p, st) {
        var d = img.data, k = p.strength, m = p.motion;
        if (!st.prev || st.prev.length !== d.length) { st.prev = Float32Array.from(d); return img; }
        for (var i = 0; i < d.length; i += 4) {
          var diff = Math.abs(d[i] - st.prev[i]) + Math.abs(d[i + 1] - st.prev[i + 1]) + Math.abs(d[i + 2] - st.prev[i + 2]);
          var a = diff > m * 3 ? 1 : 1 - k;
          for (var c = 0; c < 3; c++) { st.prev[i + c] += (d[i + c] - st.prev[i + c]) * a; d[i + c] = st.prev[i + c]; }
        }
        return img;
      } },
    { id: 'difference', name: 'Frame difference', group: 'Temporal', temporal: true, params: [P('gain', 'Gain', 1, 10, 0.5, 3), B('color', 'Color', false)],
      help: 'what changed since the last frame: motion shows bright',
      apply: function (img, p, st) {
        var d = img.data, prev = st.prev;
        st.prev = new Uint8ClampedArray(d);
        if (!prev || prev.length !== d.length) { for (var j = 0; j < d.length; j += 4) d[j] = d[j + 1] = d[j + 2] = 0; return img; }
        for (var i = 0; i < d.length; i += 4) {
          if (p.color) { for (var c = 0; c < 3; c++) d[i + c] = Math.abs(d[i + c] - prev[i + c]) * p.gain; }
          else { var v = Math.abs(luma(d[i], d[i + 1], d[i + 2]) - luma(prev[i], prev[i + 1], prev[i + 2])) * p.gain; d[i] = d[i + 1] = d[i + 2] = v; }
        }
        return img;
      } },
    { id: 'trails', name: 'Motion trails', group: 'Temporal', temporal: true, params: [P('decay', 'Decay', 0.5, 0.98, 0.01, 0.85)],
      help: 'keeps the brightest of the recent frames',
      apply: function (img, p, st) {
        var d = img.data;
        if (!st.acc || st.acc.length !== d.length) { st.acc = Float32Array.from(d); return img; }
        for (var i = 0; i < d.length; i++) { if ((i & 3) === 3) continue; var v = Math.max(d[i], st.acc[i] * p.decay); st.acc[i] = v; d[i] = v; }
        return img;
      } }
  ];

  var BY_ID = {};
  FILTERS.forEach(function (f) { BY_ID[f.id] = f; });

  var GROUPS = [];
  FILTERS.forEach(function (f) { if (GROUPS.indexOf(f.group) < 0) GROUPS.push(f.group); });

  function defaults(id) {
    var f = BY_ID[id], p = {};
    if (!f) return p;
    f.params.forEach(function (q) { p[q.id] = q.def; });
    if (f.kernel) p.matrix = [0, -1, 0, -1, 5, -1, 0, -1, 0];
    return p;
  }

  function stage(id, params) {
    var p = defaults(id);
    if (params) for (var k in params) p[k] = params[k];
    return { id: id, on: true, params: p };
  }

  // Runs the enabled stages in order. state carries temporal filters' memory
  // (keyed by stage position and id, so reordering starts them afresh).
  function run(pipeline, img, state) {
    state = state || {};
    var cur = img;
    for (var i = 0; i < pipeline.length; i++) {
      var s = pipeline[i], f = BY_ID[s.id];
      if (!f || s.on === false) continue;
      var key = i + ':' + s.id;
      if (!state[key]) state[key] = {};
      cur = f.apply(cur, s.params || defaults(s.id), state[key]) || cur;
    }
    return cur;
  }

  var PRESETS = {
    'None': [],
    'Night vision': [stage('denoise', { strength: 0.8 }), stage('grayscale'), stage('gamma', { gamma: 1.8 }), stage('channel', { channel: 'green' })],
    'Line drawing': [stage('gaussian', { radius: 1 }), stage('sobel', { gain: 2 }), stage('negative')],
    'Old photo': [stage('sepia'), stage('vignette', { amount: 0.6 }), stage('contrast', { amount: -10 })],
    'Motion finder': [stage('difference', { gain: 4 }), stage('falsecolor')],
    'Comic': [stage('posterize', { levels: 5 }), stage('saturation', { amount: 1.6 })],
    'Low light': [stage('denoise', { strength: 0.85 }), stage('stretch', { clip: 1 })],
    'Retro TV': [stage('rgbshift', { shift: 4 }), stage('scanlines'), stage('vignette', { amount: 0.4 })]
  };

  return {
    FILTERS: FILTERS, GROUPS: GROUPS, PRESETS: PRESETS, byId: function (id) { return BY_ID[id]; },
    defaults: defaults, stage: stage, run: run, create: create, copy: copy,
    convolve: convolve, boxBlur: boxBlur, rotate: rotate, flip: flip, zoom: zoom, crop: crop,
    histogram: histogram, percentiles: percentiles, toAscii: toAscii, heatColor: heatColor, luma: luma
  };
});
