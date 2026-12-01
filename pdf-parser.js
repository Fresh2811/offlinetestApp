/**
 * Offline Question Parser v2 (PDF / Image / TXT / JSON)
 * - PDF text via local PDF.js (vendor/pdfjs), auto 2-column detection
 * - Scanned PDF pages & images via local Tesseract OCR (vendor/tesseract) - no internet needed
 * - MCQ options: (a) a) a. A. (A) (1) 1) (क)  | answers: Ans: b, answer key table, Ans. 2
 */
(function (global) {
  "use strict";
  const V = "vendor/";
  const absUrl = p => new URL(p, document.baseURI).href;
  const loadScript = src => new Promise((ok, no) => {
    if (document.querySelector('script[data-src="' + src + '"]')) return ok();
    const s = document.createElement("script");
    s.src = src; s.dataset.src = src; s.onload = ok;
    s.onerror = () => no(new Error("Library load nahi hui: " + src + " (vendor folder upload kiya?)"));
    document.head.appendChild(s);
  });

  // ---------- PDF.js ----------
  async function getPdfjs() {
    if (!global.pdfjsLib) await loadScript(absUrl(V + "pdfjs/pdf.min.js"));
    global.pdfjsLib.GlobalWorkerOptions.workerSrc = absUrl(V + "pdfjs/pdf.worker.min.js");
    return global.pdfjsLib;
  }

  // ---------- OCR (Tesseract, local files) ----------
  const workers = {};
  async function getOcr(lang) {
    if (workers[lang]) return workers[lang];
    if (!global.Tesseract) await loadScript(absUrl(V + "tesseract/tesseract.min.js"));
    workers[lang] = await global.Tesseract.createWorker(lang, 1, {
      workerPath: absUrl(V + "tesseract/worker.min.js"),
      corePath: absUrl(V + "tesseract/"),
      langPath: absUrl(V + "tesseract/lang"),
      workerBlobURL: false
    });
    return workers[lang];
  }
  async function recog(canvas, lang, psm) {
    const w = await getOcr(lang);
    await w.setParameters({ tessedit_pageseg_mode: psm });
    return (await w.recognize(canvas, {}, { text: true, blocks: true })).data;
  }
  // pieces that sit on the same visual row (e.g. the question number "56." and its text) become one line
  function mergeRows(arr) {
    const rows = [];
    arr.forEach(l => {
      const cy = (l.b.y0 + l.b.y1) / 2, r = rows[rows.length - 1];
      if (r && cy >= r.y0 && cy <= r.y1) { r.items.push(l); r.y0 = Math.min(r.y0, l.b.y0); r.y1 = Math.max(r.y1, l.b.y1); }
      else rows.push({ y0: l.b.y0, y1: l.b.y1, items: [l] });
    });
    return rows.map(r => {
      const it = r.items.sort((a, b) => a.b.x0 - b.b.x0);
      return { t: it.map(x => x.t).join(" "), b: { x0: Math.min(...it.map(x => x.b.x0)), y0: r.y0, x1: Math.max(...it.map(x => x.b.x1)), y1: r.y1 } };
    });
  }
  // reading order from line boxes (left column, then right column) - Tesseract's own block order is not reliable
  function orderLines(lines) {
    if (!lines.length) return [];
    const W = Math.max(...lines.map(l => l.b.x1));
    let best = null;
    for (let g = W * 0.35; g <= W * 0.65; g += 4) {
      let cross = 0, left = 0;
      for (const l of lines) { if (l.b.x0 < g && l.b.x1 > g) cross++; if ((l.b.x0 + l.b.x1) / 2 < g) left++; }
      if (!best || cross < best.cross) best = { g, cross, left };
    }
    const byY = (x, y) => x.b.y0 - y.b.y0 || x.b.x0 - y.b.x0;
    const two = best.cross <= lines.length * 0.06 && best.left >= lines.length * 0.25 && best.left <= lines.length * 0.75;
    if (!two) return mergeRows(lines.slice().sort(byY));
    const wide = l => l.b.x0 < best.g && l.b.x1 > best.g, cx = l => (l.b.x0 + l.b.x1) / 2;
    return [].concat(mergeRows(lines.filter(wide).sort(byY)),
      mergeRows(lines.filter(l => !wide(l) && cx(l) < best.g).sort(byY)),
      mergeRows(lines.filter(l => !wide(l) && cx(l) >= best.g).sort(byY)));
  }
  // English lines from the clean "eng" pass, Hindi lines from the "eng+hin" pass, matched by position
  function mergePasses(engB, bothB) {
    const eng = [], both = [];
    engB.forEach(b => b.paragraphs.forEach(p => p.lines.forEach(l =>
      eng.push({ t: l.text.replace(/\s+/g, " ").trim(), b: l.bbox }))));
    bothB.forEach(b => b.paragraphs.forEach(p => p.lines.forEach(l => {
      const t = l.text.replace(/\s+/g, " ").trim();
      if (t) both.push({ t, b: l.bbox });
    })));
    return orderLines(both).map(l => {
      const t = l.t, dev = (t.match(DEV) || []).length, lat = (t.match(/[A-Za-z]/g) || []).length;
      if (dev >= 4 && dev > lat) return t;
      const hits = [];
      for (const e of eng) {
        const cx = (e.b.x0 + e.b.x1) / 2, cy = (e.b.y0 + e.b.y1) / 2;
        if (!e.used && cy >= l.b.y0 - 2 && cy <= l.b.y1 + 2 && cx >= l.b.x0 - 6 && cx <= l.b.x1 + 6) hits.push(e);
      }
      hits.sort((x, y) => x.b.x0 - y.b.x0);
      hits.forEach(e => { e.used = true; });
      let j = hits.length ? hits.map(e => e.t).join(" ").trim() : t;
      const num = t.match(/^(?:Q\.?\s*)?(\d{1,3})\s*[.)]\s/);       // keep the question number the clean pass dropped
      if (num && !new RegExp("^(?:Q\\.?\\s*)?" + num[1] + "\\s*[.)]").test(j)) j = num[1] + ". " + j.replace(/^\d{1,3}\s*[.)]?\s*/, "");
      return j;
    }).join("\n");
  }
  async function ocrPage(canvas, lang, layout) {
    const psm = layout === "single" ? "6" : "3";
    const a = await recog(canvas, "eng", psm);
    if (lang === "eng") return a.text || "";
    const b = await recog(canvas, lang, psm);
    return mergePasses(a.blocks || [], b.blocks || []) || b.text || a.text || "";
  }
  async function ocrKeyPage(page) {   // answer-key tables: bigger render, English model, column mode
    const sv = page.getViewport({ scale: 4.17 });
    const cv = document.createElement("canvas");
    cv.width = sv.width; cv.height = sv.height;
    await page.render({ canvasContext: cv.getContext("2d"), viewport: sv }).promise;
    return (await recog(cv, "eng", "4")).text || "";
  }
  async function imageToCanvas(file) {
    const bmp = await createImageBitmap(file);
    const scale = bmp.width < 1600 ? Math.min(2.5, 1600 / bmp.width) : 1;
    const cv = document.createElement("canvas");
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.filter = "grayscale(1) contrast(1.35)";
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    return cv;
  }

  // ---------- PDF page -> text lines (keeps line breaks, handles 2 columns) ----------
  function groupLines(items) {
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = []; let cur = null;
    for (const it of items) {
      if (cur && Math.abs(cur.y - it.y) < 3.5) cur.parts.push(it);
      else { cur = { y: it.y, parts: [it] }; lines.push(cur); }
    }
    return lines.map(l => l.parts.sort((a, b) => a.x - b.x).map(p => p.s).join(" ").replace(/\s+/g, " ").trim());
  }
  function splitColumns(items, W, layout) {
    if (layout === "single" || items.length < 20) return [items];
    let best = null;
    for (let g = W * 0.35; g <= W * 0.65; g += 3) {
      let cross = 0, left = 0;
      for (const i of items) { if (i.x < g && i.x + i.w > g) cross++; if (i.x < g) left++; }
      if (!best || cross < best.cross) best = { g, cross, left };
    }
    const ok = best.cross <= items.length * 0.03 && best.left >= items.length * 0.25 && best.left <= items.length * 0.75;
    if (layout !== "two" && !ok) return [items];
    return [items.filter(i => i.x < best.g), items.filter(i => i.x >= best.g)];
  }
  function looksGarbled(t) {
    const bad = (t.match(/[^\w\s.,;:()\-?'"%\/+=<>&!\u0900-\u097F]/g) || []).length;
    return t.length > 0 && bad / t.length > 0.15;
  }

  async function readPdf(file, o) {
    const pdfjs = await getPdfjs();
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const out = []; let ocrPages = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      o.onProgress && o.onProgress(`${file.name}: page ${n}/${doc.numPages} padh raha hoon...`);
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items = tc.items.filter(i => i.str && i.str.trim())
        .map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 }));
      let text = "";
      if (items.map(i => i.s).join("").length > 30) {
        text = splitColumns(items, vp.width, o.layout).map(c => groupLines(c).join("\n")).join("\n");
        if (looksGarbled(text)) text = "";
      }
      if (!text) {
        ocrPages++;
        o.onProgress && o.onProgress(`${file.name}: page ${n}/${doc.numPages} OCR chal raha hai (thoda time lagta hai)...`);
        const sv = page.getViewport({ scale: 2.2 });
        const cv = document.createElement("canvas");
        cv.width = sv.width; cv.height = sv.height;
        await page.render({ canvasContext: cv.getContext("2d"), viewport: sv }).promise;
        text = await ocrPage(cv, o.lang, o.layout);
        if (/answer\s*key|उत्तर\s*कुंजी/i.test(text)) {
          o.onProgress && o.onProgress(`${file.name}: page ${n} answer key hai - high-quality OCR chal raha hai...`);
          const k = await ocrKeyPage(page);
          text = /answer\s*key/i.test(k) ? k : "Answer Key\n" + k;
        }
      }
      out.push(text);
    }
    return { texts: out, pages: doc.numPages, ocrPages };
  }

  // ---------- MCQ detection ----------
  const L2I = { a: 0, b: 1, c: 2, d: 3, "1": 0, "2": 1, "3": 2, "4": 3, "क": 0, "ख": 1, "ग": 2, "घ": 3, "व": 3, "८": 2 };
  const SCHEMES = [
    { re: /\(\s*([A-Za-z0-9\u0935\u096E@\u00ae\u00a9])\s*\)/g, gap: 400, alias: ["", "6", "e\u096Eo0", "\u0935a@\u00ae\u00a9"] },
    { re: /\(\s*([1-4])\s*\)/g, gap: 400 },
    { re: /\(\s*([कखगघ])\s*\)/g, gap: 400 },
    { re: /(?:^|\s)([a-dA-D])\s*[.)]\s+/g, gap: 400 },
    { re: /(?:^|\s)([1-4])\s*\)\s+/g, gap: 400 },
    { re: /(?:^|\n)[ \t]*([1-4])\s*[.)]\s+/g, gap: 160 }      // "1. Usha" (one short option per line)
  ];
  const TAIL_CUT = /\b(?:Ans(?:wer)?|Sol(?:ution)?|Exp(?:lanation)?)\b\s*[.:\-\u2013)]|(?:उत्तर|हल|व्याख्या)\s*[:\-\u2013.]/i;
  const INLINE_ANS = /(?:Ans(?:wer)?|उत्तर)\s*[:.\-\u2013]?\s*(?:is\s+)?\(?\s*([a-dA-D1-4कखगघ])\s*\)?(?!\w)/i;
  const DEV = /[\u0900-\u097F]/g;

  const normalize = raw => String(raw || "").replace(/\r/g, "\n").replace(/\u00a0/g, " ")
    .replace(/[ \t\f\v]+/g, " ").replace(/([A-Za-z])-\n([a-z])/g, "$1$2");
  const cleanOpt = s => s.replace(/\s+/g, " ").replace(/\s*[\u2122"'*:;|]+$/, "").trim();

  // header / footer / page-number lines that repeat on many pages are removed
  const normLine = s => s.toLowerCase().replace(/[^\p{L}]/gu, "");
  function stripRepeated(pages) {
    if (pages.length < 3) return pages.join("\n");
    const cnt = new Map();
    pages.forEach(p => new Set(p.split("\n").map(normLine).filter(x => x.length >= 6))
      .forEach(k => cnt.set(k, (cnt.get(k) || 0) + 1)));
    const freq = [...cnt].filter(([, c]) => c >= Math.max(3, pages.length * 0.4)).map(([k]) => k);
    return pages.map(pg => pg.split("\n").filter(l => {
      const t = l.trim(), k = normLine(t);
      if (/^\[\s*\d{1,3}\s*\]$/.test(t)) return false;
      if (k.length < 5 || t.charAt(0) === "(") return true;
      return !freq.some(f => k.includes(f) || (k.length >= 8 && f.includes(k)));
    }).join("\n")).join("\n");
  }

  // every complete (a)(b)(c)(d) set in the text = one question
  function markersOf(body, s) {
    const re = new RegExp(s.re.source, "g"), ms = []; let m;
    while ((m = re.exec(body))) {
      const lead = m[0].length - m[0].trimStart().length;
      const l = m[1].toLowerCase(), k = L2I[l];
      ms.push({ start: m.index + lead, end: m.index + m[0].length, k: k === undefined ? -1 : k, l });
    }
    return ms;
  }
  function findGroups(body) {
    const all = SCHEMES.map(s => ({ gap: s.gap, al: s.alias, ms: markersOf(body, s) }));
    const groups = []; let pos = 0;
    for (;;) {
      let best = null;
      for (const { gap, al, ms } of all) {
        for (const z of ms) {
          if (z.k !== 0 || z.start < pos) continue;
          if (best && z.start >= best[0].start) break;
          const seq = [z];
          for (let need = 1; need < 4; need++) {
            const last = seq[seq.length - 1];
            const nx = ms.find(t => t.start >= last.end && ((t.k === need && t.start - last.end <= gap) || (al && t.k !== need && al[need].includes(t.l) && t.start - last.end <= 60)));
            if (!nx) break;
            seq.push(nx);
          }
          if (seq.length < 4) continue;
          const later = ms.filter(x => x.k === 0 && x.start >= pos && x.start < seq[1].start && seq[1].start - x.end <= gap);
          if (later.length) seq[0] = later[later.length - 1];
          best = seq; break;
        }
      }
      if (!best) return groups;
      groups.push(best); pos = best[3].end;
    }
  }
  const startRe = flat => new RegExp(flat
    ? "(?:^|\\s)(?:Q\\.?\\s*)?(\\d{1,4})[ \\t]*[.)]\\s+(?=\\S)"
    : "(?:^|\\n)[ \\t]*(?:(?:Q(?:ues(?:tion)?)?|प्र(?:श्न)?)\\.?\\s*)?(?:(\\d{1,4})[ \\t]*[.):]|(\\.))[ \\t]+(?=\\S)", "g");
  function lastStart(region, flat) {
    const re = startRe(flat); let m, last = null;
    while ((m = re.exec(region))) last = m;
    return last ? { n: last[1] ? +last[1] : null, cs: last.index + last[0].length } : null;
  }

  // answer key -> one {qNo: letter} table per block (blank-line separated) / numbering restart
  function parseAnswerKeyTables(keyText) {
    const tables = [];
    keyText.split(/\n\s*\n/).forEach(block => {
      const found = []; let m;
      const add = (re, f) => { while ((m = re.exec(block))) found.push({ i: m.index, n: +m[1], a: f(m) }); };
      add(/(?:^|[\s,|;\[\]])(\d{1,3})\s*[|\s\]\[]*[(\[{@]\s*[^\sA-Za-z0-9()\[\]{}|]?\s*([A-Da-d])\s*[)\]}]/g, x => x[2].toUpperCase());
      add(/(?:^|[\s,|;\[\]])(\d{1,3})\s*[|\s\]\[]*[(\[{]\s*([1-4])\s*[)\]}]/g, x => "ABCD"[+x[2] - 1]);
      add(/(?:^|[\s,|;])(\d{1,3})\s*[\-\u2013:]\s*([A-Da-d])(?![A-Za-z])/g, x => x[2].toUpperCase());
      add(/(?:^|[\s,|;])(\d{1,3})\s*[\-\u2013:]\s*([1-4])(?!\d)/g, x => "ABCD"[+x[2] - 1]);
      found.sort((x, y) => x.i - y.i);
      let cur = {}, cnt = 0, last = 0;
      const flush = () => { if (Object.keys(cur).length >= 5) tables.push(cur); cur = {}; cnt = 0; last = 0; };
      found.forEach((f, k) => {
        const nx = found[k + 1];
        if (f.n === 1 && cnt >= 10 && last >= 10 && nx && (nx.n === 2 || nx.n === 3)) flush();
        let n = f.n;
        if (!last) { if (n > 15) return; }
        else if (!(n === last + 1 || (n > last && n <= last + 15))) {
          const ex = String(last + 1);                     // "41" read as "4" / "11" as "1": use the expected number
          if (n !== last && (ex.startsWith(String(n)) || ex.endsWith(String(n)))) n = last + 1; else return;
        }
        if (!cur[n]) { cur[n] = f.a; cnt++; }
        last = n;
      });
      flush();
    });
    return tables;
  }

  // English / Hindi / exam-tag separation for the question stem
  function splitStem(raw) {
    const en = [], hi = []; let tag = "", inHi = false;
    raw.split("\n").forEach(line => {
      const s = line.replace(/\s+/g, " ").trim();
      if (!s) return;
      const dev = (s.match(DEV) || []).length, lat = (s.match(/[A-Za-z]/g) || []).length;
      if (!dev && s.length <= 70 && !/\?/.test(s) && (/^\(.*\)?$/.test(s) || /\d{1,2}\/\d{1,2}\/\d{4}|\bShift\b/i.test(s))) {
        tag = s.replace(/^\(\s*|\s*\)+$/g, ""); return;
      }
      if (!inHi && dev > lat) inHi = true;
      (inHi ? hi : en).push(s);
    });
    let e = en.join(" "), h = hi.join(" ");
    if (!e && h) { e = h; h = ""; }
    return { en: e, hi: h, tag };
  }

  // "60th" read as 60™ / 61: / 62 ...  -> restore a clean ordinal set when the options are all ordinals
  const ORD = n => n + ((n % 100 >= 11 && n % 100 <= 13) ? "th" : ({ 1: "st", 2: "nd", 3: "rd" })[n % 10] || "th");
  function fixOrdinals(o) {
    const ms = o.map(x => x.match(/^(\d{1,3})\s*(\u2122|"|'|\*|:|;|th|st|nd|rd)?$/i));
    if (ms.some(m => !m) || !ms.some(m => m[2])) return o;
    return ms.map(m => ORD(+m[1]));
  }

  function extract(body, tables, name, flat, dLine) {
    const groups = findGroups(body), infos = []; let prevEnd = 0;
    groups.forEach((g, i) => {
      const gs = i + 1 < groups.length ? groups[i + 1][0].start : body.length;
      const rest = body.slice(g[3].end, gs);
      const cutM = rest.match(TAIL_CUT), blank = rest.search(/\n\s*\n/), nxt = rest.search(startRe(flat));
      let dEnd = rest.length;
      [blank, cutM ? cutM.index : -1, nxt, dLine ? rest.indexOf("\n") : -1].forEach(x => { if (x >= 0) dEnd = Math.min(dEnd, x); });
      const region = body.slice(prevEnd, g[0].start), ls = lastStart(region, flat);
      const inl = cutM ? rest.slice(cutM.index).match(INLINE_ANS) : null;
      infos.push({
        exp: ls ? ls.n : null, stem: ls ? region.slice(ls.cs) : region,
        opts: [0, 1, 2].map(k => cleanOpt(body.slice(g[k].end, g[k + 1].start))).concat(cleanOpt(rest.slice(0, dEnd))),
        inl: inl ? "ABCD"[L2I[inl[1].toLowerCase()]] : ""
      });
      prevEnd = g[3].end + dEnd;
    });
    // number every question: explicit numbers are anchors, missing ones are counted; a real restart (1,2 ..) starts a new set
    let prevNo = 0, set = 0;
    const maxKey = s => { const t = tables[s]; return t ? Math.max(0, ...Object.keys(t).map(Number)) : 0; };
    infos.forEach((q, i) => {
      const n = q.exp, e1 = infos[i + 1] && infos[i + 1].exp, e2 = infos[i + 2] && infos[i + 2].exp;
      q.inferred = false;
      if (n === 1 && prevNo >= 10 && (e1 === 2 || (e1 == null && e2 === 3))) { set++; q.no = 1; }
      else if (n != null && n > prevNo && n <= prevNo + 25) q.no = n;
      else {
        q.no = prevNo + 1; q.inferred = true;
        if (tables.length > set + 1 && maxKey(set) && q.no > maxKey(set)) { set++; q.no = 1; }
      }
      q.set = set; prevNo = q.no;
    });
    // numbers that were only counted are trusted only if the count fits between two anchors; otherwise the answer stays unknown
    for (let i = 0; i < infos.length;) {
      if (!infos[i].inferred) { i++; continue; }
      let j = i;
      while (j + 1 < infos.length && infos[j + 1].inferred && infos[j + 1].set === infos[i].set) j++;
      const s = infos[i].set, left = i > 0 && infos[i - 1].set === s ? infos[i - 1].no : 0;
      const right = j + 1 < infos.length && infos[j + 1].set === s ? infos[j + 1].no : (maxKey(s) ? maxKey(s) + 1 : null);
      if (right == null || right - left - 1 !== j - i + 1) for (let k = i; k <= j; k++) infos[k].uncertain = true;
      i = j + 1;
    }
    const sets = set + 1, out = [];
    const keyFor = s => (tables.length === sets ? tables[s] : tables.length === 1 ? tables[0] : tables[Math.min(s, tables.length - 1)]) || {};
    infos.forEach(q => {
      const st = splitStem(q.stem);
      if (st.en.length < 4 || q.opts.some(o => !o)) return;
      const opts = fixOrdinals(q.opts), ans = q.inl || (q.uncertain ? "" : keyFor(q.set)[q.no]);
      out.push({
        sourceRef: sets > 1 ? `${name} · Set ${q.set + 1} · Q${q.no}` : `${name} · Q${q.no}`,
        setNo: sets > 1 ? q.set + 1 : 0, qNo: q.no,
        examTag: st.tag || name, en: st.en, hi: st.hi,
        options: { A: opts[0], B: opts[1], C: opts[2], D: opts[3] },
        answer: ans || "A", unverified: !ans
      });
    });
    return out;
  }

  function parseMcqFromText(raw, sourceName, opts) {
    const dLine = !!(opts && opts.dLine);
    const t = normalize(raw);
    let keyPos = -1, m;
    const kre = /answer\s*key|answers?\s+key|उत्तर\s*(?:कुंजी|माला|तालिका)/gi;
    while ((m = kre.exec(t))) keyPos = m.index;
    const hasKey = keyPos > t.length * 0.4;
    const body = hasKey ? t.slice(0, keyPos) : t;
    const tables = hasKey ? parseAnswerKeyTables(t.slice(keyPos)) : [];
    let qs = extract(body, tables, sourceName, false, dLine);
    if (qs.length < 3) {
      const alt = extract(body.replace(/\n/g, " "), tables, sourceName, true);
      if (alt.length > qs.length) qs = alt;
    }
    return qs.map(q => ({ sourcePdf: sourceName, ...q }));
  }

  function normalizeJsonQuestions(data, sourceName) {
    const arr = Array.isArray(data) ? data : (Array.isArray(data.questions) ? data.questions : []);
    const out = [];
    arr.forEach((item, idx) => {
      if (!item || !item.options) return;
      const o = item.options;
      const A = o.A || o.a || (Array.isArray(o) ? o[0] : "");
      const B = o.B || o.b || (Array.isArray(o) ? o[1] : "");
      const C = o.C || o.c || (Array.isArray(o) ? o[2] : "");
      const D = o.D || o.d || (Array.isArray(o) ? o[3] : "");
      if (!A || !B || !C || !D) return;
      const ans = String(item.answer || "A").trim().toUpperCase().charAt(0);
      out.push({
        sourcePdf: sourceName,
        sourceRef: item.sourceRef || `${sourceName} · Q${idx + 1}`,
        examTag: item.examTag || item.section || sourceName,
        en: String(item.en || item.question || "").trim(),
        hi: String(item.hi || "").trim(),
        options: { A: String(A), B: String(B), C: String(C), D: String(D) },
        answer: ["A", "B", "C", "D"].includes(ans) ? ans : "A"
      });
    });
    return out;
  }

  // ---------- main entry ----------
  async function parseUploadedFile(file, opts) {
    const o = Object.assign({ layout: "auto", lang: "eng+hin" }, opts || {});
    const name = file.name.replace(/\.[^.]+$/, "");
    const lower = file.name.toLowerCase();
    const base = { name, fileName: file.name, scannedWarning: false };

    if (lower.endsWith(".json")) {
      const questions = normalizeJsonQuestions(JSON.parse(await file.text()), name);
      return Object.assign(base, { type: "json", questions, noAnswer: 0, info: {}, preview: "" });
    }
    let text = "", pages = 0, ocrPages = 0, type = "txt";
    if (lower.endsWith(".txt")) {
      text = await file.text();
    } else if (lower.endsWith(".pdf")) {
      type = "pdf";
      const r = await readPdf(file, o);
      pages = r.pages; ocrPages = r.ocrPages; text = stripRepeated(r.texts);
    } else if (/\.(png|jpe?g|webp|bmp|gif)$/.test(lower) || (file.type || "").startsWith("image/")) {
      type = "image"; pages = 1; ocrPages = 1;
      o.onProgress && o.onProgress(`${file.name}: image par OCR chal raha hai...`);
      text = await ocrPage(await imageToCanvas(file), o.lang, o.layout);
    } else {
      throw new Error("Unsupported format. .pdf, image (jpg/png/webp), .json ya .txt upload karo.");
    }
    const questions = parseMcqFromText(text, name, { dLine: ocrPages > 0 });
    return Object.assign(base, {
      type, questions, noAnswer: questions.filter(q => q.unverified).length,
      info: { pages, ocrPages, chars: text.length }, preview: text.slice(0, 700)
    });
  }

  global.OfflinePdfParser = { parseUploadedFile, parseMcqFromText, normalizeJsonQuestions, stripRepeated, mergePasses, parseAnswerKeyTables, _findGroups: findGroups };
})(window);
