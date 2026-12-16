/* Pixelbrat simulated camera, for the GitHub Pages demo.
 *
 * Implements the camera's HTTP API, its events and its console in the browser, so
 * the real web app (docs/js/app.js, the same file the camera serves) can run
 * without hardware. The picture is drawn on a canvas: a small desk scene with a
 * clock and a visitor that wanders through now and then (to trip motion detection).
 * The "SD card" lives in memory and is gone when the tab closes.
 *
 * Tables (help, routes, controls, resolutions, boards) come from device-data.js,
 * which tools/export_device_data.py writes from the firmware's own sources.
 *
 *   var sim = PixelbratSim.create();
 *   sim.request('GET', '/api/status').then(function (r) { r.status, r.data });
 *   sim.on('status', fn); sim.cli('cam resolution list'); sim.canvas
 */
(function (root) {
  'use strict';
  var D = root.PixelbratData;

  function create(opts) {
    opts = opts || {};
    var bootMs = Date.now();
    var listeners = {};
    var res = byName('HD'), still = byName('UXGA');   // video and photo sizes (the firmware's defaults)
    var cam = { fps: 15, ctl: {} };
    D.controls.forEach(function (c) { cam.ctl[c.name] = c.def; });
    var cfg = { name: 'pixelbrat', ap_fallback: true, cors: false, ntp: false, auth: false, stream_enabled: true };
    var SIM_PEERS = [
      { name: 'pixelbrat-garden', host: 'pixelbrat-garden.local', ip: '192.168.1.43', port: 80, fw: D.version, board: 'xiao-esp32s3-sense', sensor: 'OV3660', stream: 81, simulated: true },
      { name: 'pixelbrat-desk', host: 'pixelbrat-desk.local', ip: '192.168.1.44', port: 80, fw: D.version, board: 'esp32s3-eye', sensor: 'OV2640', stream: 81, simulated: true }];
    var files = {};       // path -> {blob, size, time}
    var dirs = { '/': 1, '/photos': 1, '/videos': 1, '/timelapse': 1, '/motion': 1 };
    var frameSeq = 0, framesMade = 0, dropped = 0, lastFrameAt = 0, fpsMeasured = 0, bytesAvg = 0;
    var rec = null, lastRec = null, tl = null, lastTl = null;
    var motion = { enabled: false, threshold: 25, area: 2, cooldown_s: 10, interval_ms: 250, action: 'event', clip_s: 10,
      roi: [0, 0, 1, 1], score: 0, active: false, events: 0, lastEvent: 0, checked: 0, bg: null, lastCheck: 0, warm: 0, lastFile: '' };
    var boards = D.boards, board = boards[0];
    var canvas = mkCanvas(res.w, res.h), ctx = canvas.getContext('2d');
    var small = mkCanvas(64, 48), sctx = small.getContext('2d', { willReadFrequently: true });
    var visitor = { x: -0.2, y: 0.6, vx: 0, active: false, next: Date.now() + 4000 };

    function mkCanvas(w, h) { return bw.create({ t: 'canvas', a: { width: w, height: h } }); }
    function byName(n) { for (var i = 0; i < D.resolutions.length; i++) if (D.resolutions[i].name === n) return D.resolutions[i]; return null; }
    function ctlDef(n) { for (var i = 0; i < D.controls.length; i++) if (D.controls[i].name === n) return D.controls[i]; return null; }
    function supported(r) { return r.w <= 1600 && r.h <= 1200; }   // an OV2640
    function emit(ev, data) { (listeners[ev] || []).forEach(function (fn) { try { fn(data); } catch (e) { console.error(e); } }); }
    function uptime() { return Math.floor((Date.now() - bootMs) / 1000); }
    function stamp() {
      var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
      return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + '-' + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds());
    }
    function log(msg) { emit('log', { msg: msg, uptime_s: uptime() }); }
    function usedBytes() { var s = 0; for (var k in files) s += files[k].size; return s; }
    var TOTAL = 31914983424;

    // ---------------- the picture ----------------

    // The view: a mountain lake at dusk. Layered ridges, a low sun, drifting clouds, the lake
    // with the ridges' reflection and moving ripples, pines on the near shore, and now and then a
    // small boat crossing (something for the motion detector). Drawn, so no image to license.
    function ridge(x, seed, rough) {   // a smooth, repeatable skyline, 0..1
      return 0.5 + 0.22 * Math.sin(x * 2.1 + seed) + 0.13 * Math.sin(x * 5.3 + seed * 2.7) * rough +
        0.06 * Math.sin(x * 13.7 + seed * 5.1) * rough + 0.025 * Math.sin(x * 31 + seed * 3.3) * rough;
    }
    function scene(w, h, t, now) {
      var horizon = h * 0.64, glow = 0.5 + 0.5 * Math.sin(t / 50);   // the light warms and cools slowly
      // sky
      var sky = ctx.createLinearGradient(0, 0, 0, horizon);
      sky.addColorStop(0, '#1b2350'); sky.addColorStop(0.45, '#5b4a86');
      sky.addColorStop(0.78, 'rgb(' + Math.round(225 + 20 * glow) + ',' + Math.round(130 + 30 * glow) + ',120)');
      sky.addColorStop(1, '#ffd29a');
      ctx.fillStyle = sky; ctx.fillRect(0, 0, w, horizon + 1);
      // sun, low over the ridges
      var sx = w * 0.68, sy = horizon - h * 0.2, sr = Math.min(w, h) * 0.07;
      var halo = ctx.createRadialGradient(sx, sy, sr * 0.6, sx, sy, sr * 5);
      halo.addColorStop(0, 'rgba(255,225,170,.55)'); halo.addColorStop(1, 'rgba(255,190,140,0)');
      ctx.fillStyle = halo; ctx.fillRect(0, 0, w, horizon);
      ctx.fillStyle = '#fff1cf'; ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
      // clouds drifting
      for (var k = 0; k < 5; k++) {
        var span = w * 1.4, cx = ((t * w * (0.004 + k * 0.0012) + k * w * 0.31) % span) - w * 0.2, cy = h * (0.1 + k * 0.07);
        ctx.fillStyle = 'rgba(255,' + (200 + k * 8) + ',' + (190 + k * 10) + ',' + (0.22 + 0.05 * k) + ')';
        ctx.beginPath(); ctx.ellipse(cx, cy, w * (0.09 + 0.02 * (k % 3)), h * 0.022, 0, 0, Math.PI * 2);
        ctx.ellipse(cx + w * 0.05, cy - h * 0.012, w * 0.06, h * 0.02, 0, 0, Math.PI * 2); ctx.fill();
      }
      // ridges, far to near: lighter and hazier far away
      var layers = [
        { top: 0.30, depth: 0.30, seed: 1.3, rough: 0.6, color: [126, 106, 160] },
        { top: 0.40, depth: 0.24, seed: 4.1, rough: 0.9, color: [86, 74, 128] },
        { top: 0.50, depth: 0.16, seed: 7.7, rough: 1.0, color: [52, 50, 92] }];
      var steps = Math.max(80, Math.round(w / 6));
      layers.forEach(function (L) {
        var col = 'rgb(' + L.color.join(',') + ')';
        ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(0, horizon);
        for (var i = 0; i <= steps; i++) { var x = i / steps; ctx.lineTo(x * w, h * L.top + (1 - ridge(x * 3, L.seed, L.rough)) * h * L.depth); }
        ctx.lineTo(w, horizon); ctx.closePath(); ctx.fill();
      });
      // the lake: the ridges mirrored, darker, broken by moving ripples
      var lake = ctx.createLinearGradient(0, horizon, 0, h);
      lake.addColorStop(0, '#6c5a8e'); lake.addColorStop(0.35, '#3a3d6a'); lake.addColorStop(1, '#141a33');
      ctx.fillStyle = lake; ctx.fillRect(0, horizon, w, h - horizon);
      layers.forEach(function (L, n) {
        ctx.fillStyle = 'rgba(' + L.color.map(function (v) { return Math.round(v * 0.7); }).join(',') + ',' + (0.45 + n * 0.12) + ')';
        ctx.beginPath(); ctx.moveTo(0, horizon);
        for (var i = 0; i <= steps; i++) { var x = i / steps; ctx.lineTo(x * w, horizon + (horizon - (h * L.top + (1 - ridge(x * 3, L.seed, L.rough)) * h * L.depth)) * 0.55); }
        ctx.lineTo(w, horizon); ctx.closePath(); ctx.fill();
      });
      // the sun's path on the water, and ripples
      ctx.fillStyle = 'rgba(255,214,160,.5)';
      for (var r = 0; r < 26; r++) {
        var ry = horizon + (h - horizon) * (r / 26) + 2, rw = w * (0.012 + 0.05 * (r / 26)) * (0.7 + 0.3 * Math.sin(t * 1.7 + r * 1.3));
        ctx.fillRect(sx - rw / 2 + Math.sin(t * 0.9 + r) * w * 0.006, ry, rw, Math.max(1, h * 0.004));
      }
      ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = Math.max(1, h / 400);
      for (var q = 0; q < 14; q++) {
        var qy = horizon + (h - horizon) * ((q + 0.5) / 14), off = (t * w * 0.01 * (1 + q * 0.15)) % (w * 0.25);
        ctx.beginPath();
        for (var x0 = -w * 0.25 + off; x0 < w; x0 += w * 0.25) { ctx.moveTo(x0, qy); ctx.lineTo(x0 + w * 0.08, qy); }
        ctx.stroke();
      }
      // a small boat, now and then
      if (!visitor.active && now > visitor.next) { visitor.active = true; visitor.x = -0.1; visitor.vx = 0.025 + Math.random() * 0.02; }
      if (visitor.active) {
        visitor.x += visitor.vx / 30;
        var bx = visitor.x * w, by = horizon + (h - horizon) * 0.42 + Math.sin(t * 2) * h * 0.003, bl = w * 0.05;
        ctx.fillStyle = '#1a1424'; ctx.beginPath(); ctx.moveTo(bx - bl, by); ctx.lineTo(bx + bl, by); ctx.lineTo(bx + bl * 0.7, by + bl * 0.22); ctx.lineTo(bx - bl * 0.7, by + bl * 0.22); ctx.closePath(); ctx.fill();
        ctx.fillRect(bx - bl * 0.04, by - bl * 1.1, bl * 0.08, bl * 1.1);
        ctx.fillStyle = '#f2e6d8'; ctx.beginPath(); ctx.moveTo(bx + bl * 0.06, by - bl * 1.05); ctx.lineTo(bx + bl * 0.75, by - bl * 0.12); ctx.lineTo(bx + bl * 0.06, by - bl * 0.12); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.beginPath(); ctx.moveTo(bx - bl * 2.2, by + bl * 0.3); ctx.lineTo(bx - bl * 0.8, by + bl * 0.24); ctx.stroke();
        if (visitor.x > 1.15) { visitor.active = false; visitor.next = now + 8000 + Math.random() * 10000; }
      }
      // pines on the near shore, swaying a little
      ctx.fillStyle = '#0e1222';
      ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(0, h * 0.86);
      for (var i2 = 0; i2 <= 40; i2++) {   // the bank slopes down into the water
        var x2 = i2 / 40, drop = x2 > 0.75 ? Math.pow((x2 - 0.75) / 0.25, 2) * 0.09 : 0;
        ctx.lineTo(x2 * w * 0.5, h * (0.86 + 0.04 * x2 + drop + 0.008 * Math.sin(x2 * 17)));
      }
      ctx.lineTo(w * 0.5, h); ctx.closePath(); ctx.fill();
      [[0.04, 0.42], [0.11, 0.34], [0.17, 0.27], [0.24, 0.2], [0.3, 0.15], [0.355, 0.11]].forEach(function (p, n) {
        var px = p[0] * w, base = h * (0.88 + 0.05 * p[0] / 0.42), ph = h * p[1], sway = Math.sin(t * 0.8 + n) * w * 0.002;
        ctx.beginPath(); ctx.moveTo(px + sway, base - ph);
        for (var tier = 1; tier <= 5; tier++) { var ty = base - ph + ph * tier / 5, tw = ph * 0.09 * tier; ctx.lineTo(px + tw, ty); ctx.lineTo(px + tw * 0.4, ty); }
        for (var tier2 = 5; tier2 >= 1; tier2--) { var ty2 = base - ph + ph * tier2 / 5, tw2 = ph * 0.09 * tier2; ctx.lineTo(px - tw2 * 0.4, ty2); ctx.lineTo(px - tw2, ty2); }
        ctx.closePath(); ctx.fill();
      });
    }

    function draw(now) {
      var w = canvas.width, h = canvas.height, c = cam.ctl, t = now / 1000;
      if (c.colorbar) {
        var bars = ['#fff', '#ff0', '#0ff', '#0f0', '#f0f', '#f00', '#00f', '#000'];
        for (var i = 0; i < 8; i++) { ctx.fillStyle = bars[i]; ctx.fillRect(i * w / 8, 0, w / 8 + 1, h); }
        return;
      }
      scene(w, h, t, now);
      // sensor noise, then the controls a real sensor applies
      var b = c.brightness * 18 + (c.exposure_auto ? 0 : (c.exposure - 300) / 10) + (c.gain_auto ? 0 : c.gain * 2) + c.ae_level * 10;
      var con = 1 + c.contrast * 0.18, sat = 1 + c.saturation * 0.3;
      var filters = [];
      if (b) filters.push('brightness(' + Math.max(0.1, 1 + b / 100).toFixed(2) + ')');
      if (c.contrast) filters.push('contrast(' + con.toFixed(2) + ')');
      if (c.saturation) filters.push('saturate(' + sat.toFixed(2) + ')');
      var fx = ['', 'invert(1)', 'grayscale(1)', 'sepia(1) hue-rotate(-30deg) saturate(3)', 'sepia(1) hue-rotate(60deg) saturate(3)', 'sepia(1) hue-rotate(170deg) saturate(3)', 'sepia(1)'][c.effect] || '';
      if (fx) filters.push(fx);
      if (filters.length || c.hmirror || c.vflip) {
        var tmp = mkCanvas(w, h), tctx = tmp.getContext('2d');
        tctx.drawImage(canvas, 0, 0);
        ctx.save();
        ctx.filter = filters.join(' ') || 'none';
        ctx.translate(c.hmirror ? w : 0, c.vflip ? h : 0);
        ctx.scale(c.hmirror ? -1 : 1, c.vflip ? -1 : 1);
        ctx.drawImage(tmp, 0, 0);
        ctx.restore();
      }
    }
    function setSize(r, most) {
      // Draw video at most 1280 wide: the demo is about the app, not about filling memory.
      r = r || res;
      var s = Math.min(1, (most || 1280) / r.w);
      canvas.width = Math.round(r.w * s);
      canvas.height = Math.round(r.h * s);
    }
    // A photo at the photo size, as the camera switches its sensor for one: draw the scene at that
    // size (up to 1600 wide), encode it, and go back to the video size.
    function photo() {
      if (still === res || rec) return jpeg();   // while recording, photos come at the video size
      setSize(still, 1600); draw(Date.now());
      var p = jpeg();
      setSize(); draw(Date.now());
      return p;
    }

    function tick() {
      var now = Date.now(), gap = cam.fps ? 1000 / cam.fps : 33;
      if (now - lastFrameAt >= gap - 4) {
        if (lastFrameAt) fpsMeasured += (1000 / (now - lastFrameAt) - fpsMeasured) * 0.2;
        lastFrameAt = now;
        draw(now);
        frameSeq++; framesMade++;
        bytesAvg = Math.round(res.w * res.h * (0.04 + cam.ctl.quality / 100 * 0.18));
        emit('frame', { seq: frameSeq, ts: now });
        jobs(now);
      }
    }
    var timer = setInterval(tick, 10);

    // ---------------- jobs ----------------

    function jpeg() {
      return new Promise(function (resolve) {
        canvas.toBlob(function (b) { resolve(b); }, 'image/jpeg', Math.max(0.1, cam.ctl.quality / 100));
      });
    }
    function save(path, blob) { files[path] = { blob: blob, size: blob.size, time: Math.floor(Date.now() / 1000) }; emit('storage', storageJson()); }

    function jobs(now) {
      if (rec && (!rec.fps || now - rec.last >= 1000 / rec.fps - 5)) {
        rec.last = now;
        var r = rec;
        r.pending++;
        jpeg().then(function (b) { r.frames.push(b); r.bytes += b.size + 8; r.pending--; if (r.done && !r.pending) finishAvi(r); });
        if (rec.limit && (now - rec.start) / 1000 >= rec.limit) recordStop('time limit reached');
      }
      if (tl && now >= tl.next) {
        var n = ++tl.shots, dir = tl.dir;
        tl.next += tl.interval_ms;
        if (tl.next < now) { tl.skipped += Math.floor((now - tl.next) / tl.interval_ms) + 1; tl.next = now + tl.interval_ms; }
        (rec ? jpeg() : photo()).then(function (b) { save(dir + '/frame_' + ('0000' + n).slice(-5) + '.jpg', b); });   // photos at the photo size, as the camera
        emit('timelapse', tlJson());
        if ((tl.count && tl.shots >= tl.count) || (tl.duration_s && now - tl.start >= tl.duration_s * 1000)) timelapseStop('done');
      }
      if (motion.enabled && now - motion.lastCheck >= motion.interval_ms) { motion.lastCheck = now; checkMotion(now); }
    }

    function checkMotion(now) {
      sctx.drawImage(canvas, 0, 0, 64, 48);
      var px = sctx.getImageData(0, 0, 64, 48).data, cells = 0, changed = 0;
      if (!motion.bg) { motion.bg = new Float32Array(64 * 48); for (var j = 0; j < 64 * 48; j++) motion.bg[j] = px[j * 4 + 1]; motion.warm = 0; return; }
      var x0 = Math.floor(motion.roi[0] * 64), y0 = Math.floor(motion.roi[1] * 48), x1 = Math.ceil((motion.roi[0] + motion.roi[2]) * 64), y1 = Math.ceil((motion.roi[1] + motion.roi[3]) * 48);
      for (var y = 0; y < 48; y++) for (var x = 0; x < 64; x++) {
        var i = y * 64 + x, l = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2], diff = Math.abs(l - motion.bg[i]);
        var inRoi = x >= x0 && x < x1 && y >= y0 && y < y1;
        if (inRoi) { cells++; if (diff > motion.threshold) changed++; }
        motion.bg[i] += (l - motion.bg[i]) * (diff > motion.threshold ? 0.0125 : 0.05);
      }
      motion.checked++;
      motion.score = cells ? changed / cells : 0;
      motion.active = motion.score >= motion.area / 100;
      var triggered = motion.active && ++motion.warm > 5 && now - motion.lastEvent > motion.cooldown_s * 1000;
      if (!triggered) { emit('motion', { triggered: false, score: +motion.score.toFixed(3), active: motion.active }); return; }
      motion.lastEvent = now; motion.events++;
      var file = '';
      if (motion.action === 'photo') { file = '/motion/' + stamp() + '.jpg'; jpeg().then(function (b) { save(file, b); }); }
      if (motion.action === 'clip' && !rec) { recordStart(motion.clip_s, 0, '/motion'); file = rec.path; }
      motion.lastFile = file;
      emit('motion', { triggered: true, score: +motion.score.toFixed(3), action: motion.action, file: file, seq: frameSeq, events: motion.events });
      log('motion (' + (motion.score * 100).toFixed(1) + '% changed)' + (file ? ': ' + file : ''));
    }

    // A real MJPEG AVI, laid out like src/core/avi.cpp writes it.
    function finishAvi(r) {
      var frames = r.frames, n = frames.length, usPer = n > 1 ? Math.round((r.stopAt - r.start) * 1000 / (n - 1)) : 66667;
      var parts = [], movi = 0, idx = new DataView(new ArrayBuffer(8 + 16 * n)), off = 4, maxChunk = 0;
      frames.forEach(function (b, k) {
        var h = new DataView(new ArrayBuffer(8));
        h.setUint32(0, 0x63643030, true); h.setUint32(4, b.size, true);
        parts.push(h.buffer, b);
        var sz = 8 + b.size + (b.size & 1);
        if (b.size & 1) parts.push(new Uint8Array(1));
        idx.setUint32(8 + 16 * k, 0x63643030, true); idx.setUint32(12 + 16 * k, 0x10, true);
        idx.setUint32(16 + 16 * k, off, true); idx.setUint32(20 + 16 * k, b.size, true);
        off += sz; movi += sz; maxChunk = Math.max(maxChunk, b.size);
      });
      idx.setUint32(0, 0x31786469, true); idx.setUint32(4, 16 * n, true);
      var H = new DataView(new ArrayBuffer(224)), p = 0;
      function fcc(s) { for (var i = 0; i < 4; i++) H.setUint8(p++, s.charCodeAt(i)); }
      function u32(v) { H.setUint32(p, v >>> 0, true); p += 4; }
      function u16(v) { H.setUint16(p, v, true); p += 2; }
      fcc('RIFF'); u32(224 - 8 + movi + 8 + 16 * n); fcc('AVI ');
      fcc('LIST'); u32(192); fcc('hdrl');
      fcc('avih'); u32(56); u32(usPer); u32(Math.round(maxChunk * 1e6 / usPer)); u32(0); u32(0x10); u32(n); u32(0); u32(1); u32(maxChunk); u32(canvas.width); u32(canvas.height); u32(0); u32(0); u32(0); u32(0);
      fcc('LIST'); u32(116); fcc('strl');
      fcc('strh'); u32(56); fcc('vids'); fcc('MJPG'); u32(0); u16(0); u16(0); u32(0); u32(1000); u32(Math.round(1e9 / usPer)); u32(0); u32(n); u32(maxChunk); u32(0xffffffff); u32(0); u16(0); u16(0); u16(canvas.width); u16(canvas.height);
      fcc('strf'); u32(40); u32(40); u32(canvas.width); u32(canvas.height); u16(1); u16(24); fcc('MJPG'); u32(canvas.width * canvas.height * 3); u32(0); u32(0); u32(0); u32(0);
      fcc('LIST'); u32(4 + movi); fcc('movi');
      save(r.path, new Blob([H.buffer].concat(parts, [idx.buffer]), { type: 'video/x-msvideo' }));
    }

    function recordStart(seconds, fps, dir) {
      if (rec) return 'already recording ' + rec.path;
      rec = { path: (dir || '/videos') + '/' + stamp() + '.avi', start: Date.now(), last: 0, limit: seconds || 0, fps: fps || 0,
        frames: [], bytes: 0, pending: 0, done: false };
      emit('record', recJson()); log('recording to ' + rec.path);
      return '';
    }
    function recordStop(reason) {
      if (!rec) return;
      var r = rec;
      r.done = true; r.stopAt = Date.now();
      lastRec = { path: r.path, frames: r.frames.length + r.pending, bytes: r.bytes, seconds: (r.stopAt - r.start) / 1000 };
      rec = null;
      if (!r.pending) finishAvi(r);
      log('recording stopped (' + reason + '): ' + r.path);
      emit('record', recJson());
    }
    function recJson() {
      var r = rec, l = lastRec || {};
      return { active: !!r, path: r ? r.path : l.path || '', frames: r ? r.frames.length : l.frames || 0, bytes: r ? r.bytes : l.bytes || 0,
        seconds: r ? (Date.now() - r.start) / 1000 : l.seconds || 0, limit_s: r ? r.limit : 0, fps: r ? r.fps : 0, skipped: 0,
        files: r || l.path ? 1 : 0, format: 'avi-mjpeg', storage: true };
    }
    function timelapseStart(p) {
      if (tl) return 'a timelapse is already running in ' + tl.dir;
      var iv = Math.max(200, Math.min(86400000, +p.interval_ms || 5000));
      var now = Date.now(), delay = 0;   // the browser's clock is the simulated camera's, so it is always set
      if (p.at_ms) {
        delay = p.at_ms - now;
        if (delay < 0) return 'at_ms is in the past';
        if (delay > 86400000) return 'at_ms is more than 24 h ahead';
      } else if (p.align) delay = (iv - now % iv) % iv;
      tl = { dir: '/timelapse/' + stamp(), interval_ms: iv, count: +p.count || 0, duration_s: +p.duration_s || 0, start: now + delay, next: now + delay, shots: 0, skipped: 0,
        align: !!p.align && !p.at_ms, first_at_ms: p.at_ms || p.align ? now + delay : 0 };
      dirs[tl.dir] = 1;
      log('timelapse to ' + tl.dir + ' every ' + iv + ' ms');
      emit('timelapse', tlJson());
      return '';
    }
    function timelapseStop(reason) {
      if (!tl) return;
      lastTl = tl; tl = null;
      log('timelapse stopped (' + reason + '): ' + lastTl.shots + ' photos in ' + lastTl.dir);
      emit('timelapse', tlJson());
    }
    function tlJson() {
      var t = tl || lastTl || { dir: '', shots: 0, skipped: 0, interval_ms: 5000, count: 0, duration_s: 0, start: Date.now() };
      return { active: !!tl, dir: t.dir, shots: t.shots, skipped: t.skipped, next_in_ms: tl ? Math.max(0, tl.next - Date.now()) : 0,
        elapsed_s: Math.max(0, Math.floor((Date.now() - t.start) / 1000)), interval_ms: t.interval_ms, count: t.count, duration_s: t.duration_s,
        align: !!t.align, first_at_ms: t.first_at_ms || 0, storage: true };
    }
    function motionJson() {
      return { enabled: motion.enabled, threshold: motion.threshold, area: motion.area, cooldown_s: motion.cooldown_s, interval_ms: motion.interval_ms,
        action: motion.action, clip_s: motion.clip_s, roi: motion.roi.slice(), score: +motion.score.toFixed(3), active: motion.active,
        events: motion.events, last_event_ago_s: motion.events ? Math.floor((Date.now() - motion.lastEvent) / 1000) : 0,
        checked: motion.checked, decode_ms: 3, last_file: motion.lastFile, storage: true };
    }

    // ---------------- JSON documents ----------------

    function resJson(r) { return r ? { index: r.index, name: r.name, width: r.w, height: r.h } : null; }
    function storageJson() {
      var u = usedBytes();
      return { supported: true, formatting: false, format_error: '', present: true, mounted: true, interface: board.sd, card: 'SDHC', total_bytes: TOTAL, used_bytes: u, free_bytes: TOTAL - u };
    }
    function info() {
      return { device: 'pixelbrat', name: cfg.name, id: 'pixelbrat-5e1f00', firmware: D.version, built: 'simulated', simulated: true,
        board: { name: board.name, label: board.label }, sensor: { model: 'OV2640', pid: '0x0026', max_resolution: resJson(byName('UXGA')) },
        chip: { model: 'ESP32-S3', cores: 2, revision: 0, cpu_mhz: 240, flash_bytes: 8388608, psram_bytes: 8388608, mac: '02:00:00:5E:1F:00' },
        idf: 'v4.4.7 (simulated)', hostname: cfg.name + '.local', uptime_s: uptime() };
    }
    function capabilities() {
      var r = D.resolutions.filter(supported);
      return { device: 'pixelbrat', firmware: D.version, simulated: true,
        camera: { detected: true, sensor: 'OV2640', resolutions: r.map(function (x) { return [x.w, x.h]; }), resolution_names: r.map(function (x) { return x.name; }),
          formats: ['jpeg'], fps_target_supported: true, fps_max: 'unknown', controls: D.controls.map(function (c) { return c.name; }) },
        storage: { supported: true, present: true, mounted: true, interface: board.sd, total_bytes: TOTAL, free_bytes: TOTAL - usedBytes() },
        memory: { psram: true, psram_bytes: 8388608 },
        transports: { serial: true, ble: true, wifi: true, websocket: true, sse: true },
        features: { streaming: true, capture: true, recording: true, timelapse: true, motion_trigger: true, motion_actions_on_device: true,
          browser_filters: true, password: true, mdns: true, ap_fallback: true },
        board: { name: board.name, label: board.label, led: board.led >= 0, button: board.button >= 0 } };
    }
    function status() {
      return { name: cfg.name, uptime_s: uptime(), time: Math.floor(Date.now() / 1000),
        camera: { ok: true, sensor: 'OV2640', resolution: res.name, width: res.w, height: res.h, still_resolution: still.name, still_width: still.w, still_height: still.h, fps_target: cam.fps, fps: +fpsMeasured.toFixed(1), quality: cam.ctl.quality, seq: frameSeq },
        stream: { enabled: cfg.stream_enabled, clients: viewers, fps: viewers ? +fpsMeasured.toFixed(1) : 0 },
        record: { active: !!rec, path: rec ? rec.path : '', seconds: rec ? Math.round((Date.now() - rec.start) / 1000) : 0 },
        timelapse: { active: !!tl, shots: tl ? tl.shots : 0, next_in_ms: tl ? Math.max(0, tl.next - Date.now()) : 0 },
        motion: { enabled: motion.enabled, score: +motion.score.toFixed(3), events: motion.events },
        storage: { mounted: true, total_bytes: TOTAL, free_bytes: TOTAL - usedBytes() },
        wifi: { state: 'connected', ssid: 'demo-network', ip: '192.168.1.42', rssi: -54, ap: false, ap_ip: '' },
        ble: { on: false, always: false, connected: false, setup_open: false }, auth: cfg.auth };
    }
    function stats() {
      return { uptime_s: uptime(),
        camera: { frames: framesMade, dropped: dropped, errors: 0, fps: +fpsMeasured.toFixed(2), fps_target: cam.fps, avg_frame_bytes: bytesAvg,
          bytes_per_s: Math.round(bytesAvg * fpsMeasured), last_seq: frameSeq, pool_bytes: bytesAvg * 5, demand: viewers + (rec ? 1 : 0) },
        stream: { enabled: cfg.stream_enabled, port: 81, clients: viewers, max_clients: 4, served: served, frames_sent: viewers ? framesMade : 0,
          bytes_sent: 0, skipped: 0, fps: viewers ? +fpsMeasured.toFixed(1) : 0, bytes_per_s: viewers ? Math.round(bytesAvg * fpsMeasured) : 0 },
        record: { active: !!rec, frames: rec ? rec.frames.length : 0, skipped: 0, bytes: rec ? rec.bytes : 0 },
        motion: { checked: motion.checked, decode_ms: 3 },
        memory: { heap_free: 171204, heap_min: 150312, heap_largest: 110580, psram_total: 8388608, psram_free: 7340032 - bytesAvg * 5 },
        network: { rssi: -54, sse_clients: 1, ws_clients: 0, ap_clients: 0 } };
    }
    function cameraJson() {
      return { ok: true, sensor: 'OV2640', resolution: resJson(res), still_resolution: resJson(still), fps_target: cam.fps,
        controls: D.controls.map(function (c) {
          var o = { name: c.name, label: c.label, group: c.group, kind: c.kind, min: c.min, max: c.max, default: c.def, value: cam.ctl[c.name], unit: c.unit, help: c.help };
          if (c.options) o.options = c.options;
          return o;
        }), unsupported: [] };
    }
    function configJson() {
      return { name: cfg.name, hostname: cfg.name + '.local', board: board.name, board_default: boards[0].name, wifi_ssid: 'demo-network',
        ap_fallback: cfg.ap_fallback, ap_ssid: 'pixelbrat-5e1f00', auth: cfg.auth, cors: cfg.cors, ntp: cfg.ntp, stream_enabled: cfg.stream_enabled,
        record_fps: 0, timelapse: { interval_ms: 5000, count: 0, duration_s: 0 }, boot_count: 1, last_restart: 'power on' };
    }
    function helpJson(topic) {
      if (!topic) return { commands: D.help.filter(function (h) { return h.topic.indexOf(' ') < 0; }).map(function (h) { return { name: h.topic, summary: h.summary }; }) };
      var e = findHelp(topic);
      if (!e) return { ok: false, error: 'no help for "' + topic + '": GET /api/help lists commands' };
      var lines = function (s) { return s ? s.split('\n') : []; };
      return { topic: e.topic, summary: e.summary, usage: lines(e.usage), details: lines(e.details), example: lines(e.example),
        subtopics: D.help.filter(function (h) { return h.topic.indexOf(e.topic + ' ') === 0; }).map(function (h) { return h.topic; }) };
    }
    function findHelp(topic) {
      var t = String(topic).trim().replace(/\s+/g, ' ').toLowerCase();
      for (var i = 0; i < D.help.length; i++) if (D.help[i].topic === t) return D.help[i];
      return null;
    }

    // ---------------- settings by name (as deviceApplyCamera) ----------------

    function parseRes(v) {
      v = String(v).trim();
      var m = /^(\d+)\s*[x* ]\s*(\d+)$/i.exec(v);
      if (m) { for (var i = 0; i < D.resolutions.length; i++) if (D.resolutions[i].w === +m[1] && D.resolutions[i].h === +m[2]) return D.resolutions[i]; return null; }
      if (/^\d+$/.test(v)) return D.resolutions[+v] || null;
      return byName(v.toUpperCase());
    }
    function apply(key, value) {
      if (key === 'resolution' || key === 'framesize') {
        var r = parseRes(value);
        if (!r) return 'unknown resolution "' + value + '": try cam resolution list';
        if (!supported(r)) return r.w + 'x' + r.h + ' is larger than the OV2640 supports';
        res = r; setSize(); return '';
      }
      if (key === 'still_resolution') {
        var sr = parseRes(value);
        if (!sr) return 'unknown resolution "' + value + '": try cam resolution list';
        if (!supported(sr)) return sr.w + 'x' + sr.h + ' is larger than the OV2640 supports';
        still = sr; return '';
      }
      if (key === 'fps') {
        if (!/^\d+$/.test(String(value)) || +value > 60) return 'fps must be 0 (as fast as possible) to 60';
        cam.fps = +value; return '';
      }
      var c = ctlDef(key);
      if (!c) return 'unknown setting "' + key + '"';
      var s = String(value).toLowerCase(), v;
      if (c.kind === 'bool' || /_auto$/.test(c.name)) {
        v = /^(1|on|true|yes|auto)$/.test(s) ? 1 : /^(0|off|false|no|manual)$/.test(s) ? 0 : null;
        if (v === null) return c.name + ' is on or off';
      } else if (c.kind === 'enum') {
        v = c.options.indexOf(s);
        if (v < 0 && /^\d+$/.test(s) && +s <= c.max) v = +s;
        if (v < 0) return c.name + ' is one of: ' + c.options.join(' ');
      } else {
        if (!/^-?\d+$/.test(s) || +s < c.min || +s > c.max) return c.name + ' must be ' + c.min + '..' + c.max;
        v = +s;
      }
      cam.ctl[c.name] = v;
      return '';
    }

    // ---------------- files ----------------

    function listDir(path) {
      path = normPath(path);
      if (path === null || !dirs[path]) return null;
      var pre = path === '/' ? '/' : path + '/', seen = {}, out = [];
      Object.keys(dirs).concat(Object.keys(files)).forEach(function (p) {
        if (p === path || p.indexOf(pre) !== 0) return;
        var rest = p.slice(pre.length), name = rest.split('/')[0];
        if (!name || seen[name]) return;
        seen[name] = 1;
        var full = pre + name, f = files[full];
        out.push(f ? { name: name, dir: false, size: f.size, time: f.time } : { name: name, dir: true, time: Math.floor(bootMs / 1000) });
      });
      out.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return out;
    }
    function normPath(p) {
      p = '/' + String(p || '/').split('/').filter(function (s) { return s && s !== '.'; }).join('/');
      return /(^|\/)\.\.(\/|$)/.test(p) ? null : p;
    }

    // ---------------- HTTP API ----------------

    var viewers = 0, served = 0;
    function ok(data) { return Promise.resolve({ status: 200, data: data }); }
    function err(code, msg) { return Promise.resolve({ status: code, data: { ok: false, error: msg } }); }

    function request(method, url, body) {
      var q = {}, path = url, qi = url.indexOf('?');
      if (qi >= 0) {
        path = url.slice(0, qi);
        url.slice(qi + 1).split('&').forEach(function (kv) { var p = kv.split('='); q[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || ''); });
      }
      body = body || {};
      var G = method === 'GET', P = method === 'POST';
      if (G && path === '/api') return ok({ device: 'pixelbrat', firmware: D.version, stream_port: 81, routes: D.routes });
      if (G && path === '/api/info') return ok(info());
      if (G && path === '/api/capabilities') return ok(capabilities());
      if (G && path === '/api/status') return ok(status());
      if (G && path === '/api/stats') return ok(stats());
      if (G && path === '/api/camera') return ok(cameraJson());
      if (P && path === '/api/camera') {
        var errors = {}, any = false;
        if (body.resolution !== undefined) {
          var rv = Array.isArray(body.resolution) ? body.resolution.join('x') : body.resolution, e0 = apply('resolution', rv);
          if (e0) { errors.resolution = e0; any = true; }
        }
        if (body.resolution !== undefined && !errors.resolution) announce('cam resolution video ' + (Array.isArray(body.resolution) ? body.resolution.join(' ') : body.resolution));
        Object.keys(body).forEach(function (k) { if (k === 'resolution') return; var v = body[k] === true ? 'on' : body[k] === false ? 'off' : body[k], e = apply(k, v); if (e) { errors[k] = e; any = true; } else announce(k === 'still_resolution' ? 'cam resolution photo ' + v : 'cam ' + k + ' ' + v); });
        return Promise.resolve({ status: any ? 400 : 200, data: { ok: !any, errors: errors, camera: cameraJson() } });
      }
      if (G && path === '/api/resolutions') return ok({ current: resJson(res), still: resJson(still), max: resJson(byName('UXGA')), resolutions: D.resolutions.filter(supported).map(resJson) });
      if (G && path === '/api/framerates') return ok({ target: cam.fps, measured: +fpsMeasured.toFixed(2), min: 0, max: 60, max_achievable: 'unknown',
        note: 'the target is a cap; what you get depends on resolution, quality, light and the network', presets: [0, 1, 2, 5, 10, 15, 20, 25, 30] });
      if (G && path === '/api/stream') return ok({ url: null, simulated: true, port: 81, enabled: cfg.stream_enabled, clients: viewers, max_clients: 4 });
      if (G && path === '/capture') {
        var seq = frameSeq, isStill = q.still !== '0', size = isStill ? still.w + 'x' + still.h : canvas.width + 'x' + canvas.height;
        return (isStill ? photo() : jpeg()).then(function (b) {
          var saved = '';
          if (q.save === '1') { saved = '/photos/' + stamp() + '.jpg'; save(saved, b); }
          return { status: 200, blob: b, headers: { 'X-Frame-Seq': String(seq), 'X-Timestamp': (Date.now() / 1000).toFixed(6), 'X-Saved-Path': saved,
            'X-Frame-Size': size } };
        });
      }
      if (G && path === '/api/storage') return ok(storageJson());
      if (G && path === '/api/files') {
        var l = listDir(q.path || '/');
        if (!l) return err(404, 'not found');
        var off = +q.offset || 0, lim = Math.min(1000, +q.limit || 500);
        return ok({ path: normPath(q.path || '/'), entries: l.slice(off, off + lim), total: l.length, offset: off, limit: lim });
      }
      if (path.indexOf('/files/') === 0) {
        var fp = normPath(decodeURIComponent(path.slice(6)));
        if (G) return files[fp] ? Promise.resolve({ status: 200, blob: files[fp].blob }) : err(404, 'not found');
        if (method === 'DELETE') {
          if (files[fp]) { delete files[fp]; emit('storage', storageJson()); announce('fs rm ' + fp); return ok({ ok: true }); }
          if (dirs[fp] && fp !== '/') { if ((listDir(fp) || []).length) return err(400, 'directory not empty'); delete dirs[fp]; return ok({ ok: true }); }
          return err(404, 'not found');
        }
      }
      if (G && path === '/api/record') return ok(recJson());
      if (P && path === '/api/record') {
        if (body.action === 'start') { var e1 = recordStart(+body.seconds || 0, +body.fps || 0); if (e1) return err(409, e1); announce('record start ' + (+body.seconds || 0) + ' ' + (+body.fps || 0)); }
        else if (body.action === 'stop') { recordStop('stopped'); announce('record stop'); }
        else return err(400, 'action must be start or stop');
        return ok({ ok: true, record: recJson() });
      }
      if (G && path === '/api/timelapse') return ok(tlJson());
      if (P && path === '/api/timelapse') {
        if (body.action === 'start') { var e2 = timelapseStart(body); if (e2) return err(409, e2); announce('timelapse start ' + (body.interval_ms || '') + ' ' + (body.count || 0) + ' ' + (body.duration_s || 0) + (body.at_ms ? ' at=' + body.at_ms : body.align ? ' align' : '')); }
        else if (body.action === 'stop') { timelapseStop('stopped'); announce('timelapse stop'); }
        else return err(400, 'action must be start or stop');
        return ok({ ok: true, timelapse: tlJson() });
      }
      if (G && path === '/api/motion') return ok(motionJson());
      if (P && path === '/api/motion') {
        ['enabled', 'threshold', 'area', 'cooldown_s', 'interval_ms', 'action', 'clip_s'].forEach(function (k) { if (body[k] !== undefined) motion[k] = body[k]; });
        if (body.roi !== undefined) motion.roi = body.roi || [0, 0, 1, 1];
        if (body.enabled !== undefined) { motion.bg = null; motion.warm = 0; }
        announce('changed motion detection (motion status)');
        return ok({ ok: true, motion: motionJson() });
      }
      if (G && path === '/api/wifi') return ok({ state: 'connected', ssid: 'demo-network', saved: true, retry_s: 30, retry_paused: false, ap_only: false, connected: true, ip: '192.168.1.42', rssi: -54, last_error: '', channel: 6,
        mac: '02:00:00:5E:1F:00', hostname: cfg.name + '.local', ap_fallback: cfg.ap_fallback, ap: { active: false, forced: false, ssid: 'pixelbrat-5e1f00', ip: '', clients: 0 },
        scanning: false, networks: [{ ssid: 'demo-network', rssi: -54, secure: true, channel: 6 }, { ssid: 'neighbours', rssi: -78, secure: true, channel: 11 }] });
      if (P && path === '/api/wifi') return err(403, 'the demo camera keeps its network');
      if (G && path === '/api/config') return ok(configJson());
      if (P && path === '/api/config') {
        ['ap_fallback', 'cors', 'ntp'].forEach(function (k) { if (typeof body[k] === 'boolean') cfg[k] = body[k]; });
        if (body.name) cfg.name = body.name;
        announce('changed settings (config show)');
        return ok({ ok: true, config: configJson() });
      }
      if (G && path === '/api/time') return ok({ set: true, epoch_ms: Date.now(), uptime_ms: Date.now() - bootMs, ntp: cfg.ntp });
      if (P && path === '/api/time') return ok({ ok: true, epoch: Math.floor(Date.now() / 1000) });
      // Two pretend neighbours, so the Cameras view has something to show; they have no live picture.
      if (G && path === '/api/peers') return ok({ peers: SIM_PEERS, age_ms: 1000, scanning: false });
      if (G && path === '/api/help') return ok(helpJson(q.topic || ''));
      if (P && path === '/api/cli') return announce(body.cmd || ''), ok({ ok: true, cmd: body.cmd, output: cli(body.cmd || '') });
      return err(404, 'no such endpoint: see GET /api');
    }

    // ---------------- console ----------------

    // As the camera: tell the open consoles what another app changed (src/cli.cpp, cliAnnounce).
    function announce(what) { emit('console', 'web (this browser): ' + what); }

    function cli(line) {
      var argv = tokenize(line), out = [];
      function p(s) { out.push(s === undefined ? '' : s); }
      if (!argv.length) return '';
      var cmd = argv[0].toLowerCase(), a1 = (argv[1] || '').toLowerCase();
      function usage(t) { var h = findHelp(t); p('usage:'); h.usage.split('\n').forEach(function (u) { p('  ' + u); }); }
      switch (cmd) {
        case 'help':
          if (argv.length === 1) {
            p('Pixelbrat ' + D.version + ' commands (help <command> for details):');
            D.help.forEach(function (h) { if (h.topic.indexOf(' ') < 0) p('  ' + pad(h.topic, 13) + ' ' + h.summary); });
          } else {
            var e = findHelp(argv.slice(1).join(' ')) || (argv.length > 2 ? findHelp(argv[1]) : null);
            if (!e) { p('no help for "' + argv.slice(1).join(' ') + '"; type help for the list'); break; }
            p(e.topic + ': ' + e.summary); p('usage:');
            e.usage.split('\n').forEach(function (u) { p('  ' + u); });
            if (e.details) e.details.split('\n').forEach(function (u) { p(u); });
            if (e.example) { p('example:'); e.example.split('\n').forEach(function (u) { p('  ' + u); }); }
            var subs = D.help.filter(function (h) { return h.topic.indexOf(e.topic + ' ') === 0; });
            if (subs.length) { p('more:'); subs.forEach(function (h) { p('  help ' + pad(h.topic, 18) + ' ' + h.summary); }); }
          }
          break;
        case 'info': var I = info();
          p('Pixelbrat ' + D.version + '  (' + I.id + ', simulated in your browser)');
          p('  name     ' + cfg.name + '  (http://' + cfg.name + '.local/)');
          p('  board    ' + board.name + '  ' + board.label);
          p('  sensor   OV2640 (pid 0x0026), up to 1600x1200 UXGA');
          break;
        case 'version': p('Pixelbrat ' + D.version + ' (simulated)'); break;
        case 'uptime': p('up ' + fmtUp(uptime())); break;
        case 'status': var S = status();
          p(cfg.name + '  up ' + fmtUp(S.uptime_s));
          p('  camera   OV2640 ' + res.name + ' ' + res.w + 'x' + res.h + ', target ' + cam.fps + ' fps, measured ' + fpsMeasured.toFixed(1) + ' fps, quality ' + cam.ctl.quality);
          p('  stream   ' + (cfg.stream_enabled ? 'on' : 'stopped') + ', ' + viewers + ' viewers');
          if (rec) p('  record   ' + rec.path);
          if (tl) p('  lapse    ' + tl.dir + ', ' + tl.shots + ' photos');
          if (motion.enabled) p('  motion   on, score ' + (motion.score * 100).toFixed(1) + '%, ' + motion.events + ' events');
          p('  sd       SDHC, ' + fmtBytes(TOTAL - usedBytes()) + ' free of ' + fmtBytes(TOTAL));
          p('  wifi     connected to "demo-network", 192.168.1.42 (-54 dBm)');
          break;
        case 'capabilities': var C = capabilities();
          p('camera: OV2640'); p('  resolutions: ' + C.camera.resolution_names.join(' ')); p('  formats: jpeg');
          p('  fps: target settable 0-60; achievable rate unknown until measured (stats)'); p('  controls: ' + C.camera.controls.join(' '));
          p('storage: ' + board.sd); p('transports: serial, ble, wifi, websocket, sse');
          break;
        case 'stats': var T = stats();
          p('camera   ' + T.camera.fps + ' fps measured (target ' + cam.fps + '), ' + T.camera.frames + ' frames, 0 dropped, 0 errors');
          p('memory   (simulated)');
          break;
        case 'reboot': p('this camera is a simulation in your browser: reload the page to reboot it'); break;
        case 'cam': camCmd(argv.slice(1), p, usage); break;
        case 'stream':
          if (a1 === 'start') cfg.stream_enabled = true; else if (a1 === 'stop') cfg.stream_enabled = false;
          p('stream ' + (cfg.stream_enabled ? 'on' : 'stopped') + ' at http://192.168.1.42:81/stream, ' + viewers + '/4 viewers');
          break;
        case 'record':
          if (a1 === 'start') { var er = recordStart(+argv[2] || 0, +argv[3] || 0); if (er) p(er); }
          else if (a1 === 'stop') recordStop('stopped');
          else if (a1 === 'formats') { p('avi-mjpeg: MJPEG in AVI (plays in VLC, mpv, ffplay; files roll over at 1 GB)'); break; }
          else if (a1 && a1 !== 'status') { usage('record'); break; }
          var R = recJson(); p(R.active ? 'recording ' + R.path + ': ' + R.seconds.toFixed(0) + ' s, ' + R.frames + ' frames' : R.path ? 'not recording; last: ' + R.path : 'not recording');
          break;
        case 'timelapse':
          if (a1 === 'start' && argv[2]) {
            var last = argv.length > 3 ? argv[argv.length - 1].toLowerCase() : '', tp = { interval_ms: +argv[2] };
            if (last === 'align') tp.align = true; else if (last.indexOf('at=') === 0) tp.at_ms = +last.slice(3);
            var nums = argv.slice(3, tp.align || tp.at_ms ? -1 : undefined);
            tp.count = +nums[0] || 0; tp.duration_s = +nums[1] || 0;
            var et = timelapseStart(tp); if (et) p(et);
          }
          else if (a1 === 'stop') timelapseStop('stopped');
          else if (a1 && a1 !== 'status') { usage('timelapse'); break; }
          var L = tlJson();
          p(!L.active ? 'no timelapse running' : !L.shots && L.first_at_ms ? 'timelapse to ' + L.dir + ' every ' + L.interval_ms + ' ms: first photo in ' + L.next_in_ms + ' ms'
            : 'timelapse to ' + L.dir + ' every ' + L.interval_ms + ' ms: ' + L.shots + ' photos');
          break;
        case 'motion':
          if (a1 === 'enable' || a1 === 'on') { motion.enabled = true; motion.bg = null; }
          else if (a1 === 'disable' || a1 === 'off') motion.enabled = false;
          else if (a1 === 'threshold' && argv[2]) motion.threshold = Math.max(1, Math.min(255, +argv[2]));
          else if (a1 === 'area' && argv[2]) motion.area = Math.max(0.1, Math.min(100, +argv[2]));
          else if (a1 === 'cooldown' && argv[2]) motion.cooldown_s = +argv[2];
          else if (a1 === 'interval' && argv[2]) motion.interval_ms = Math.max(50, +argv[2]);
          else if (a1 === 'action' && /^(event|photo|clip)$/.test(argv[2] || '')) { motion.action = argv[2]; if (argv[3]) motion.clip_s = +argv[3]; }
          else if (a1 === 'roi' && (argv[2] || '') === 'off') motion.roi = [0, 0, 1, 1];
          else if (a1 === 'roi' && argv.length === 6) motion.roi = argv.slice(2).map(Number);
          else if (a1 && a1 !== 'status') { usage('motion'); break; }
          var M = motionJson();
          p('motion ' + (M.enabled ? 'on' : 'off') + ': threshold ' + M.threshold + ', area ' + M.area + '%, cooldown ' + M.cooldown_s + ' s, every ' + M.interval_ms + ' ms, action ' + M.action);
          if (M.enabled) p('  score ' + (M.score * 100).toFixed(1) + '%, ' + M.events + ' events');
          break;
        case 'fs':
          if (!a1 || a1 === 'info') { p('SD (' + board.sd + '): SDHC, ' + fmtBytes(usedBytes()) + ' used, ' + fmtBytes(TOTAL - usedBytes()) + ' free of ' + fmtBytes(TOTAL)); break; }
          if (a1 === 'ls') {
            var ents = listDir(argv[2] || '/');
            if (!ents) { p('not found'); break; }
            if (!ents.length) p('  (empty)');
            ents.forEach(function (e) { p('  ' + pad(e.dir ? e.name + '/' : e.name, 40) + '  ' + (e.dir ? '<dir>' : fmtBytes(e.size))); });
            break;
          }
          if (a1 === 'rm' && argv[2]) { var fpath = normPath(argv[2]); if (files[fpath]) { delete files[fpath]; p('removed ' + fpath); } else p('not found'); break; }
          if (a1 === 'mkdir' && argv[2]) { dirs[normPath(argv[2])] = 1; p('created'); break; }
          if (a1 === 'stat' && argv[2]) { var f2 = files[normPath(argv[2])]; p(f2 ? argv[2] + ': ' + fmtBytes(f2.size) : dirs[normPath(argv[2])] ? argv[2] + ': directory' : 'not found'); break; }
          if (a1 === 'mount') { p('mounted'); break; }
          if (a1 === 'unmount') { p('the demo card stays in'); break; }
          if (a1 === 'format') {
            if ((argv[2] || '').toLowerCase() !== 'yes') { p('fs format erases everything on the card and makes it FAT32 (exFAT cards included; the camera'); p('cannot read exFAT). Recording and timelapse stop. To go ahead: fs format yes'); break; }
            Object.keys(files).forEach(function (k) { delete files[k]; });
            Object.keys(dirs).forEach(function (k) { if (k !== '/') delete dirs[k]; });
            ['/photos', '/videos', '/timelapse', '/motion'].forEach(function (d) { dirs[d] = 1; });
            emit('storage', storageJson());
            p('formatting the SD card (a large card takes up to a minute); fs info shows when it is done');
            break;
          }
          usage('fs'); break;
        case 'wifi':
          if (a1 === 'connect' && !argv[2]) { p('already on "demo-network" (the demo camera keeps its network)'); break; }
          if (!a1 || a1 === 'status') { p('  wifi     connected to "demo-network", 192.168.1.42 (-54 dBm)  http://' + cfg.name + '.local/'); p('  fallback access point ' + (cfg.ap_fallback ? 'on' : 'off')); p('  ap password: shown on the USB console only; wifi ap password <8-63 chars> sets a new one'); }
          else if (a1 === 'scan') { p('scanning...'); p('  demo-network                      -54 dBm  ch 6'); p('  neighbours                        -78 dBm  ch 11'); }
          else p('the demo camera keeps its network');
          break;
        case 'ble': p('Bluetooth "pixelbrat-5e1f00": advertising; WiFi setup window closed (simulated)'); break;
        case 'name': if (argv[1]) p('locked on the web console: set a password first (auth set, over USB), or connect through the camera\'s access point'); else p('name ' + cfg.name + ' (http://' + cfg.name + '.local/)'); break;
        case 'config': p('name ' + cfg.name + ', board ' + board.name + ', wifi "demo-network", ap fallback ' + (cfg.ap_fallback ? 'on' : 'off') + ', password none'); break;
        case 'snap': {
          // As the firmware (src/core/paths.cpp snapPath): a bare name goes in /photos, .jpg is added.
          var inc = (argv[2] || '').toLowerCase() === 'inc', sp;
          if (argv.length > 3 || (argv.length === 3 && !inc)) { usage('snap'); break; }
          if (!a1) { sp = '/photos/' + stamp() + '.jpg'; for (var si = 2; files[sp]; si++) sp = '/photos/' + stamp() + '-' + si + '.jpg'; }
          else {
            var nm = a1.indexOf('/') >= 0 ? argv[1] : '/photos/' + argv[1], ext = (/\.([^./]+)$/.exec(nm) || [])[1];
            if (!ext) nm += '.jpg';
            sp = /^(jpe?g)$/i.test(ext || 'jpg') && !/\/$/.test(argv[1]) ? normPath(nm) : null;
            if (!sp || /[\\:*?"<>|]/.test(sp)) { p('not saved: not a file name for a photo (letters, digits, - _ . and /; .jpg or no extension)'); break; }
            if (dirs[sp]) { p('not saved: ' + sp + ' is a folder'); break; }
            if (inc && files[sp]) { var stem = sp.replace(/(\.[^./]+)$/, ''), sx = sp.slice(stem.length); for (var ni = 1; files[stem + '-' + ni + sx]; ni++); sp = stem + '-' + ni + sx; }
          }
          for (var dp = sp.slice(0, sp.lastIndexOf('/')); dp; dp = dp.slice(0, dp.lastIndexOf('/'))) dirs[dp] = 1;   // folders as needed
          var spath = sp; photo().then(function (b) { save(spath, b); });
          p('saved ' + sp + ' (' + still.w + 'x' + still.h + ', about ' + fmtBytes(Math.round(still.w * still.h * 0.03)) + ')');
          break;
        }
        case 'post':
          if (!a1) p('nothing posted since boot');
          else p('locked on the web console: set a password first (auth set, over USB), or connect through the camera\'s access point');
          break;
        case 'peers':
          SIM_PEERS.forEach(function (x) { p(x.name + '  ' + x.ip + '  fw ' + x.fw + ' ' + x.board + ', ' + x.sensor + ' (simulated)'); });
          break;
        case 'time': p(new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC'); break;
        case 'auth': p(argv[1] && argv[1] !== 'status' ? 'locked on the web console: set a password first (auth set, over USB), or connect through the camera\'s access point' : 'web password not set'); break;
        case 'board':
          if (a1 === 'list') boards.forEach(function (b) { p('  ' + (b === board ? '*' : ' ') + ' ' + pad(b.name, 22) + ' ' + b.label); });
          else if (!a1) { p(board.name + ': ' + board.label); p('  pins from: ' + board.source); }
          else p('locked on the web console: set a password first (auth set, over USB), or connect through the camera\'s access point');
          break;
        default: p('unknown command; type help');
      }
      return out.join('\n') + '\n';
    }

    function camCmd(a, p, usage) {
      var sub = (a[0] || 'status').toLowerCase(), e;
      function both() {
        p('video  ' + res.w + 'x' + res.h + ' ' + res.name + '  (stream, recording, motion)      cam resolution video <size>');
        p('photo  ' + still.w + 'x' + still.h + ' ' + still.name + '  (capture, Bluetooth, timelapse)  cam resolution photo <size>');
      }
      if (sub === 'status') { p('OV2640, quality ' + cam.ctl.quality + ', fps target ' + cam.fps + ', measured ' + fpsMeasured.toFixed(1)); both(); return; }
      if (sub === 'info') { p('sensor OV2640, pid 0x0026'); p('max resolution 1600x1200 UXGA'); p('formats: jpeg'); return; }
      if (sub === 'resolutions' || (sub === 'resolution' && (a[1] || '').toLowerCase() === 'list')) {
        p('OV2640 supports (v = video, p = photos):');
        D.resolutions.filter(supported).forEach(function (r) { p('  ' + (r === res ? 'v' : ' ') + (r === still ? 'p' : ' ') + ' ' + pad(String(r.w), 4, true) + ' x ' + pad(String(r.h), 4) + ' ' + r.name); });
        return;
      }
      if (sub === 'resolution') {
        var which = (a[1] || '').toLowerCase(), key = 'resolution', from = 1;
        if (which === 'video') from = 2;
        else if (which === 'photo' || which === 'still') { from = 2; key = 'still_resolution'; }
        if (a[from]) { e = apply(key, a.slice(from).join(' ')); if (e) { p(e); return; } }
        both(); return;
      }
      if (sub === 'formats') { p('jpeg (straight from the sensor; no re-encoding on the device)'); return; }
      if (sub === 'fps') {
        if ((a[1] || '') === 'list') { p('targets: 0 (as fast as possible), 1-60. Common: 1 2 5 10 15 20 25 30'); return; }
        if (a[1]) { e = apply('fps', a[1]); if (e) { p(e); return; } }
        p('fps target ' + cam.fps + ', measured ' + fpsMeasured.toFixed(1)); return;
      }
      if (sub === 'controls') { D.controls.forEach(function (c) { p(ctlLine(c)); }); return; }
      if (sub === 'capture') { p('frame ' + frameSeq + ': ' + still.w + 'x' + still.h + ' (photo resolution), about ' + fmtBytes(Math.round(still.w * still.h * 0.03))); if ((a[1] || '') === 'save') { var path = '/photos/' + stamp() + '.jpg'; photo().then(function (b) { save(path, b); }); p('saved ' + path); } return; }
      if (sub === 'reset') { D.controls.forEach(function (c) { cam.ctl[c.name] = c.def; }); res = byName('HD'); still = byName('UXGA'); cam.fps = 15; setSize(); p('camera settings restored to defaults'); return; }
      var c = ctlDef(sub);
      if (!c) { p('unknown: cam ' + sub); usage('cam'); return; }
      if (a[1] !== undefined) { e = apply(c.name, a[1]); if (e) { p(e); return; } }
      p(ctlLine(c));
    }
    function ctlLine(c) {
      var v = cam.ctl[c.name], fmt = function (x) { return c.kind === 'bool' ? (x ? 'on' : 'off') : c.kind === 'enum' ? c.options[x] : String(x); };
      var range = c.kind === 'bool' ? 'on|off' : c.kind === 'enum' ? c.options.join('|') : c.min + '..' + c.max;
      return '  ' + pad(c.name, 14) + ' ' + pad(fmt(v), 8) + ' ' + pad(range, 34) + ' default ' + pad(fmt(c.def), 6) + ' ' + c.help;
    }
    function tokenize(line) {
      var out = [], re = /"((?:\\.|[^"\\])*)"|(\S+)/g, m;
      while ((m = re.exec(String(line)))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]);
      return out;
    }
    function pad(s, n, left) { s = String(s); while (s.length < n) s = left ? ' ' + s : s + ' '; return s; }
    function fmtBytes(b) { var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0; while (b >= 1024 && i < 4) { b /= 1024; i++; } return (i ? b.toFixed(1) : b) + ' ' + u[i]; }
    function fmtUp(s) { var d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60, x = s % 60, p2 = function (n) { return (n < 10 ? '0' : '') + n; }; return (d ? d + 'd ' : '') + p2(h) + ':' + p2(m) + ':' + p2(x); }

    // A few files so the Files view has something to show.
    setSize();
    draw(Date.now());
    jpeg().then(function (b) { save('/photos/20261212-090000.jpg', b); });
    setInterval(function () { emit('status', status()); }, 2000);
    log('simulated camera started');

    return {
      simulated: true, canvas: canvas, request: request, cli: cli,
      on: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); return function () { listeners[ev] = listeners[ev].filter(function (f) { return f !== fn; }); }; },
      viewer: function (delta) { viewers = Math.max(0, viewers + delta); if (delta > 0) served++; },
      stop: function () { clearInterval(timer); }
    };
  }

  root.PixelbratSim = { create: create };
})(typeof self !== 'undefined' ? self : this);
