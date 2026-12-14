/* annotate.js — marks a student makes on a question image: pen, highlighter and a short note.
   Self-contained. It looks only at the question cards the quiz page renders (article.q holding
   .qidx and the first img.qimg) and is started from the quiz page:  Anno.mount(app, { chapterId, readOnly })

   Keeping the marks:
     - always in this browser (localStorage), so they survive a reload even when nobody is signed in
     - and in the cloud when window.AnnoBackend exists and says the student is signed in:
         AnnoBackend.signedIn()                        -> boolean
         AnnoBackend.list(chapterId)                  -> Promise<{ qi: { t, d } }>
         AnnoBackend.save(chapterId, qi, payload)      -> Promise<{ t } | void>;  payload null = remove
       Coordinates are pixels of the image file itself, so the marks fit at every screen width. */
(function () {
  "use strict";
  var LS = "anno:v1:";                 // + chapterId + "#" + qi
  var MAX_STROKES = 150, MAX_POINTS = 400, MAX_NOTE = 2000;
  var PEN_W = 0.0045, HL_W = 0.05;     // stroke width as a share of the image width
  var NS = "http://www.w3.org/2000/svg";
  var state = { chapter: null, recs: Object.create(null), timer: 0, retry: 0, flushing: false };
  var backend = function () { return typeof window.AnnoBackend === "object" && window.AnnoBackend ? window.AnnoBackend : null; };
  var keyOf = function (chapterId, qi) { return chapterId + "#" + qi; };

  /* ---------- records ---------- */
  function empty() { return { s: [], n: "" }; }
  /* The record of one question: { t, d, dirty }. Read from memory, else from this browser. */
  function rec(chapterId, qi) {
    var key = keyOf(chapterId, qi);
    if (!state.recs[key]) {
      var saved = null;
      try { saved = JSON.parse(window.localStorage.getItem(LS + key) || "null"); } catch (e) { saved = null; }
      state.recs[key] = saved && typeof saved === "object" ? saved : { t: 0, d: null, dirty: false };
    }
    return state.recs[key];
  }
  function persistLocal(chapterId, qi) {
    var key = keyOf(chapterId, qi), r = state.recs[key];
    try {
      if (!r || (!r.dirty && !r.d)) window.localStorage.removeItem(LS + key);
      else window.localStorage.setItem(LS + key, JSON.stringify({ t: r.t, d: r.d, dirty: !!r.dirty, cloud: !!r.cloud }));
    } catch (e) { /* storage full or blocked: the marks stay in memory for this visit */ }
  }

  /* ---------- cloud ---------- */
  function canSync() { var b = backend(); return !!(b && typeof b.signedIn === "function" && b.signedIn()); }
  async function load(chapterId) {
    var b = backend();
    if (!b || typeof b.signedIn === "function" && !b.signedIn()) return;
    var remote = {};
    try { remote = (await b.list(chapterId)) || {}; } catch (e) { return; }   // offline or not set up: the local marks are used
    Object.keys(remote).forEach(function (qi) {
      var r = rec(chapterId, +qi), srv = remote[qi];
      if (!srv || typeof srv !== "object") return;
      // a change made here that has not reached the cloud yet is newer than the cloud copy
      if (r.dirty && r.t > (srv.t || 0)) return;
      state.recs[keyOf(chapterId, +qi)] = { t: srv.t || 0, d: srv.d && typeof srv.d === "object" ? srv.d : null, dirty: false, cloud: true };
      persistLocal(chapterId, +qi);
    });
    redrawChapter(chapterId);
    flush();
  }
  function touch(chapterId, qi) {
    var r = rec(chapterId, qi);
    r.t = Date.now(); r.dirty = !!(r.d || r.cloud);     // emptied: the cloud copy has to go as well
    persistLocal(chapterId, qi);
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(flush, 800);
    tell(chapterId, qi);
  }
  async function flush() {
    state.timer = 0;
    if (state.flushing) return;
    var b = backend();
    if (!b || typeof b.signedIn === "function" && !b.signedIn()) { tellAll(); return; }
    state.flushing = true;
    var failed = 0, done = 0;
    for (var key in state.recs) {
      var r = state.recs[key];
      if (!r || !r.dirty) continue;
      var at = key.lastIndexOf("#"), chapterId = key.slice(0, at), qi = +key.slice(at + 1);
      try {
        var out = await b.save(chapterId, qi, r.d ? { t: r.t, d: r.d } : null);
        if (out && out.error) throw out.error;
        r.dirty = false;
        r.cloud = !!r.d;
        if (out && out.t && r.d) r.t = out.t;
        persistLocal(chapterId, qi);
        done++;
      } catch (e) { failed++; }
    }
    state.flushing = false;
    tellAll();
    if (failed && !done) {                                // nothing went through: try again later
      if (state.retry) clearTimeout(state.retry);
      state.retry = setTimeout(flush, 20000);
    }
  }

  /* ---------- status line under each question ---------- */
  var statuses = [];                                      // { chapterId, qi, el }
  function tellAll() { Object.keys(state.recs).forEach(function (k) { var at = k.lastIndexOf("#"); tell(k.slice(0, at), +k.slice(at + 1)); }); }
  function tell(chapterId, qi) {
    var r = state.recs[keyOf(chapterId, qi)];
    statuses.forEach(function (s) {
      if (s.chapterId !== chapterId || s.qi !== qi || !s.el.isConnected) return;
      s.el.textContent = !r || !r.d ? ""
        : !canSync() ? "Kept on this device"
        : r.dirty ? (state.timer ? "…" : "Not saved to your account yet") : "Saved";
    });
  }

  /* ---------- drawing ---------- */
  function draw(svg, d) {
    var W = svg.__W || 1000;
    var out = [];
    // highlights first, so that pen lines stay readable on top of them
    (d && d.s || []).slice().sort(function (a, b) { return (a.t === "h" ? 0 : 1) - (b.t === "h" ? 0 : 1); }).forEach(function (s) {
      if (!s || !s.p || s.p.length < 4) return;
      var w = Math.max(1, Math.round((+s.w || PEN_W) * W));
      var style = s.t === "h"
        ? 'stroke="#FFD400" stroke-opacity="0.42" stroke-width="' + Math.round(w * 1.0) + '"'
        : 'stroke="' + (s.c || "#C0392B") + '" stroke-width="' + w + '"';
      out.push('<polyline points="' + s.p.join(" ") + '" fill="none" stroke-linecap="round" stroke-linejoin="round" ' + style + '/>');
    });
    svg.innerHTML = out.join("");
  }
  function redrawChapter(chapterId) {
    Object.keys(state.recs).forEach(function (k) {
      if (k.lastIndexOf("#") < 0 || k.slice(0, k.lastIndexOf("#")) !== chapterId) return;
      var qi = +k.slice(k.lastIndexOf("#") + 1);
      views.forEach(function (v) { if (v.chapterId === chapterId && v.qi === qi && v.svg.isConnected) refresh(v); });
    });
  }
  var views = [];                                         // mounted questions of the current page
  /* the record of a mounted question changed (cloud copy arrived): bring the card up to date */
  function refresh(v) {
    var r = state.recs[keyOf(v.chapterId, v.qi)];
    v.d = r && r.d && typeof r.d === "object" ? r.d : empty();
    draw(v.svg, v.d);
    if (v.note && document.activeElement !== v.note) {
      v.note.value = v.d.n || "";
      if (v.d.n && v.note.hidden) { v.note.hidden = false; v.noteBtn.classList.add("on"); }
    }
  }
  function fit(v) {
    var W = v.img.naturalWidth || 1000, H = v.img.naturalHeight || 600;
    v.svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    v.svg.__W = W; v.__H = H;
    place(v);
    draw(v.svg, v.d);
  }
  /* The overlay is laid exactly over the picture of the image (its box without the border), so that
     a stroke appears where the pen tip is, whatever the image's size, margins or border on this page. */
  function place(v) {
    var w = v.img.clientWidth, h = v.img.clientHeight;      // the picture, without the border
    if (!w || !h) return;                                   // not loaded or laid out yet
    var st = v.svg.style;
    st.left = (v.img.offsetLeft + v.img.clientLeft) + "px";
    st.top = (v.img.offsetTop + v.img.clientTop) + "px";
    st.width = w + "px";
    st.height = h + "px";
  }

  function build(art, img, chapterId, qi, readOnly) {
    var r = rec(chapterId, qi);
    var wrap = document.createElement("div");
    wrap.className = "annowrap";
    img.parentNode.insertBefore(wrap, img);
    wrap.appendChild(img);
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "annosvg");
    svg.setAttribute("preserveAspectRatio", "none");
    wrap.appendChild(svg);
    var v = { chapterId: chapterId, qi: qi, img: img, svg: svg, d: r.d && typeof r.d === "object" ? r.d : empty(), tool: "none", cur: null };
    views.push(v);
    if (img.complete && img.naturalWidth) fit(v);
    else img.addEventListener("load", function () { fit(v); });
    if (readOnly) return;

    var tools = document.createElement("div");
    tools.className = "annotools";
    tools.innerHTML =
      '<button type="button" class="annob annopen" data-tool="p" title="Draw on the question">Pen</button>' +
      '<button type="button" class="annob annohl" data-tool="h" title="Highlight part of the question">Highlight</button>' +
      '<button type="button" class="annob annoer" data-tool="e" title="Touch a stroke to remove it">Erase</button>' +
      '<button type="button" class="annob announdo" title="Remove the last stroke">Undo</button>' +
      '<button type="button" class="annob annoclear" title="Remove every stroke on this question">Clear</button>' +
      '<span class="annosave" aria-live="polite"></span>' +
      '<span class="annohint"></span>' +
      '<button type="button" class="annob annonoteb" title="Write a note next to the question">Notes</button>';
    wrap.parentNode.insertBefore(tools, wrap.nextSibling);
    var statusEl = tools.querySelector(".annosave"), hint = tools.querySelector(".annohint");
    statuses.push({ chapterId: chapterId, qi: qi, el: statusEl });

    var note = document.createElement("textarea");
    note.className = "annonote";
    note.rows = 2;
    note.maxLength = MAX_NOTE;
    note.placeholder = "Your notes for this question…";
    note.value = v.d.n || "";
    note.hidden = !v.d.n;
    tools.parentNode.insertBefore(note, tools.nextSibling);
    var noteBtn = tools.querySelector(".annonoteb");
    noteBtn.classList.toggle("on", !!v.d.n);
    noteBtn.onclick = function () { note.hidden = !note.hidden; noteBtn.classList.toggle("on", !note.hidden); if (!note.hidden) note.focus(); };
    v.note = note; v.noteBtn = noteBtn;
    note.oninput = function () { v.d.n = note.value.slice(0, MAX_NOTE); save(v); };

    function changed() { save(v); draw(svg, v.d); }
    function eraseAt(x, y, W) {
      var rad = W * 0.03, hit = false;
      for (var i = v.d.s.length - 1; i >= 0 && !hit; i--) {
        var p = v.d.s[i].p;
        for (var j = 0; j < p.length; j += 2) {
          var dx = p[j] - x, dy = p[j + 1] - y;
          if (dx * dx + dy * dy <= rad * rad) { v.d.s.splice(i, 1); hit = true; break; }
        }
      }
      return hit;
    }
    function save(v) {
      var d = (v.d.s.length || (v.d.n && v.d.n.trim())) ? { s: v.d.s, n: v.d.n || undefined } : null;
      // the record shares the stroke list with the view, so "has anything changed" cannot be read off
      // the objects; every ended stroke or note change simply counts as a change
      rec(chapterId, qi).d = d;
      touch(chapterId, qi);
    }
    tools.querySelectorAll(".annob[data-tool]").forEach(function (b) {
      b.onclick = function () {
        var t = v.tool === b.dataset.tool ? "none" : b.dataset.tool;
        if (t === "none") stop();
        v.tool = t;
        tools.querySelectorAll(".annob[data-tool]").forEach(function (x) { x.classList.toggle("on", x.dataset.tool === t); });
        svg.classList.toggle("drawing", t !== "none");
        wrap.classList.toggle("drawing", t !== "none");
        hint.textContent = t === "none" ? "" : "To scroll the page, tap the tool again to switch it off";
      };
    });
    tools.querySelector(".announdo").onclick = function () { if (v.d.s.pop() !== undefined) changed(); };
    tools.querySelector(".annoclear").onclick = function () {
      if (!v.d.s.length) return;
      if (typeof window.confirm === "function" && !window.confirm("Remove every mark on this question?")) return;
      v.d.s = []; changed();
    };

    function nat(e) {
      var r = svg.getBoundingClientRect(), W = svg.__W || 1000, H = svg.__H || 600;
      if (!r.width || !r.height) return null;                // the picture is not on the page (yet): nothing to draw on
      return { x: (e.clientX - r.left) * W / (r.width || 1), y: (e.clientY - r.top) * H / (r.height || 1), step: 1.5 * W / (r.width || 1) };
    }
    svg.addEventListener("pointerdown", function (e) {
      if (v.tool === "none") return;
      e.preventDefault();
      try { svg.setPointerCapture(e.pointerId); } catch (err) { /* not supported: the stroke simply ends earlier */ }
      place(v);
      var p = nat(e);
      if (!p) return;
      if (v.tool === "e") { v.cur = { erase: true }; if (eraseAt(p.x, p.y, svg.__W || 1000)) changed(); return; }
      if (v.d.s.length >= MAX_STROKES) return;
      v.t0 = Date.now();
      v.cur = { t: v.tool, w: v.tool === "p" ? PEN_W : HL_W, p: [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10] };
      v.d.s.push(v.cur);
      draw(svg, v.d);
    });
    svg.addEventListener("pointermove", function (e) {
      if (!v.cur) return;
      e.preventDefault();
      var p = nat(e);
      if (!p) return;
      var edge = 0.03 * (svg.__W || 1000);
      if (p.x < -edge || p.y < -edge || p.x > (svg.__W || 1000) + edge || p.y > (svg.__H || 600) + edge) {
        var cur = v.cur;
        stop();                                             // the pen has left the picture: the stroke ends at its edge
        // a quick swipe that runs off the picture is a try at scrolling the page, not a mark: it is not kept
        if (!cur.erase && Date.now() - v.t0 < 500) {
          var at = v.d.s.indexOf(cur);
          if (at > -1) { v.d.s.splice(at, 1); changed(); }
        }
        return;
      }
      if (v.cur.erase) { if (eraseAt(p.x, p.y, svg.__W || 1000)) changed(); return; }
      var n = v.cur.p.length, dx = p.x - v.cur.p[n - 2], dy = p.y - v.cur.p[n - 1];
      if (dx * dx + dy * dy < p.step * p.step) return;
      if (n >= MAX_POINTS * 2) {                                  // very long stroke: continue as a new one
        v.cur = { t: v.cur.t, w: v.cur.w, p: [v.cur.p[n - 2], v.cur.p[n - 1]] };
        v.d.s.push(v.cur); n = 2;
      }
      v.cur.p.push(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10);
      draw(svg, v.d);
    });
    var stop = function () { if (v.cur) { v.cur = null; save(v); } };
    // The pen may be lifted after the finger has moved off the picture, or while the page is being
    // scrolled. Without these listeners such a movement was added to the previous stroke, which then
    // appeared as a long line running down the question from where the student first touched it.
    svg.addEventListener("pointerup", stop);
    svg.addEventListener("pointercancel", stop);
    svg.addEventListener("lostpointercapture", stop);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    window.addEventListener("scroll", stop, true);
    draw(svg, v.d);
    tell(chapterId, qi);
  }

  var css =
    ".annowrap{position:relative;display:block}" +
    ".annowrap .qimg{display:block}" +
    ".annosvg{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:hidden}" +
    ".annohint{flex-basis:100%;font-size:12px;color:#6B7C93}" +
    ".annohint:empty{display:none}" +
    ".annowrap.drawing .annosvg{pointer-events:auto;touch-action:none;cursor:crosshair}" +
    ".annotools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}" +
    ".annob{font:inherit;font-size:13px;line-height:1;min-height:34px;padding:0 12px;border-radius:999px;border:1px solid #C9D6E5;background:#fff;color:#17304F;cursor:pointer}" +
    ".annob.on{background:#17304F;border-color:#17304F;color:#fff}" +
    ".annohl.on{background:#FFD400;border-color:#E0B900;color:#17304F}" +
    ".annosave{font-size:12px;color:#6B7C93;margin-left:4px;min-width:0}" +
    ".annonoteb{margin-left:auto}" +
    ".annonote{display:block;width:100%;margin-top:8px;padding:10px 12px;font:inherit;font-size:15px;line-height:1.45;border:1px solid #C9D6E5;border-radius:10px;background:#fff;color:#17304F;resize:vertical;box-sizing:border-box}" +
    ".annonote[hidden]{display:none}";

  function mount(root, opts) {
    opts = opts || {};
    var chapterId = opts.chapterId;
    if (!root || !chapterId) return 0;
    if (state.chapter !== chapterId) {
      state.chapter = chapterId; state.recs = Object.create(null); state.flushing = false;
      load(chapterId);
    }
    views = views.filter(function (v) { return v.svg.isConnected; });
    statuses = statuses.filter(function (s) { return s.el.isConnected; });
    if (!document.getElementById("anno-style")) {
      var st = document.createElement("style");
      st.id = "anno-style"; st.textContent = css;
      document.head.appendChild(st);
    }
    if (!state.resized) {                                   // the picture changes size with the page: the overlay follows it
      state.resized = true;
      window.addEventListener("resize", function () { views.forEach(place); });
    }
    var n = 0;
    root.querySelectorAll("article.q").forEach(function (art) {
      var idx = art.querySelector(".qidx"), img = art.querySelector("img.qimg");
      if (!idx || !img || (img.parentElement && img.parentElement.classList.contains("annowrap"))) return;
      var qi = parseInt(idx.textContent, 10) - 1;
      if (!(qi >= 0)) return;
      build(art, img, chapterId, qi, !!opts.readOnly);
      n++;
    });
    return n;
  }

  window.Anno = { mount: mount, flush: flush, _state: state };
})();
