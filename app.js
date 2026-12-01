(function () {
  "use strict";

  const DB_NAME = "OfflineCBTStudioDB";
  const DB_STORE = "pdfBanks";
  const ATTEMPT_KEY = "offline_cbt_active_attempt_v1";

  let pdfBanks = []; // [{ id, name, fileName, questions: [...], selected: true, builtIn: bool }]
  let state = {
    view: "lobby",
    config: {
      candidateName: "Candidate",
      targetCount: 100,
      durationSec: 3600,
      posMark: 1,
      negMark: 1 / 3,
      langMode: "both",
      mixMode: "balanced"
    },
    questions: [],
    responses: [],
    currentIndex: 0,
    paletteScope: "all",
    timerRemainingSec: 3600,
    timerElapsedSec: 0,
    isPaused: false,
    timerId: null
  };

  let revStatusFilter = "ALL";
  let revPdfFilter = "ALL";
  let toastTimer = null;

  function el(id) { return document.getElementById(id); }

  function showToast(msg, type) {
    const t = el("toast");
    t.textContent = msg;
    t.className = "toast" + (type ? " " + type : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 4000);
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtNum(n) {
    return Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString();
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const p = x => String(x).padStart(2, "0");
    return h > 0 ? `${p(h)}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ===================== INDEXEDDB OFFLINE STORAGE =====================
  function openDB() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          db.createObjectStore(DB_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function loadBanksFromStorage() {
    const starters = (window.STARTER_PDF_BANKS || []).map(b => ({ ...b, selected: true }));
    try {
      const db = await openDB();
      const stored = await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readonly");
        const req = tx.objectStore(DB_STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      if (stored.length > 0) {
        pdfBanks = stored.map(b => ({ ...b, selected: b.selected !== false }));
        return;
      }
      // Seed starters into IndexedDB on first run
      pdfBanks = starters;
      for (const b of pdfBanks) await saveBankToStorage(b);
    } catch (e) {
      pdfBanks = starters;
    }
  }

  async function saveBankToStorage(bank) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).put(bank);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      // in-memory fallback works in restricted sandboxes
    }
  }

  async function deleteBankFromStorage(id) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {}
  }

  // ===================== ANSWER KEY EDITOR =====================
  function openKeyEditor(bank) {
    const lines = bank.questions.map((q, i) => {
      const st = String(q.en || "").replace(/\s+/g, " ").slice(0, 70);
      return `${i + 1}. ${q.unverified ? "?" : q.answer}  | ${q.setNo ? "Set" + q.setNo + " " : ""}Q${q.qNo || i + 1}: ${st}`;
    });
    const wrap = document.createElement("div");
    wrap.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px;";
    wrap.innerHTML = `<div style="background:#fff;max-width:900px;width:100%;border-radius:8px;padding:14px;max-height:92vh;display:flex;flex-direction:column;gap:8px;">
      <b>Answer Key: ${escapeHtml(bank.name)} (${bank.questions.length} questions)</b>
      <div style="font-size:12px;color:#475569;">Har line me sirf <b>answer letter</b> (A/B/C/D, ya <b>?</b> = nahi mila) badlo, baaki mat chhedo. Line ke aakhir me question ka shuruaat dikhta hai taaki PDF ki key se sahi milao. OCR se padhi key me galti ho sakti hai.</div>
      <textarea wrap="off" style="flex:1;min-height:300px;font-family:monospace;font-size:12px;padding:8px;white-space:pre;overflow:auto;"></textarea>
      <div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" class="btn btn-outline btn-sm" data-x="c">Cancel</button><button type="button" class="btn btn-primary btn-sm" data-x="s">Save</button></div></div>`;
    const ta = wrap.querySelector("textarea");
    ta.value = lines.join("\n");
    wrap.addEventListener("click", async e => {
      const x = e.target.getAttribute && e.target.getAttribute("data-x");
      if (e.target === wrap || x === "c") { wrap.remove(); return; }
      if (x !== "s") return;
      let changed = 0;
      ta.value.split("\n").forEach(line => {
        const m = line.match(/^\s*(\d+)\s*[.:)]\s*([A-Da-d?])/);
        const q = m && bank.questions[+m[1] - 1];
        if (!q) return;
        const L = m[2].toUpperCase(), nu = L === "?";
        if ((nu && !q.unverified) || (!nu && (q.answer !== L || q.unverified))) changed++;
        if (nu) q.unverified = true; else { q.answer = L; q.unverified = false; }
      });
      await saveBankToStorage(bank);
      wrap.remove();
      renderLibrary();
      showToast(`Answer key save ho gayi (${changed} answers badle).`);
    });
    document.body.appendChild(wrap);
  }

  // ===================== LOBBY & PDF LIBRARY UI =====================
  function renderLibrary() {
    const selectedBanks = pdfBanks.filter(b => b.selected);
    const totalAvail = selectedBanks.reduce((sum, b) => sum + b.questions.length, 0);
    const target = parseInt(el("sel-qcount").value, 10) || 100;
    const actualCount = Math.min(target, totalAvail);

    el("lib-pdf-count").textContent = pdfBanks.length;
    el("lib-selected-pdfs").textContent = selectedBanks.length;
    el("lib-total-qs").textContent = totalAvail;

    const note = el("test-ready-note");
    if (totalAvail === 0) {
      note.textContent = "Select at least one PDF bank with questions to start the test.";
      el("btn-start-cbt").disabled = true;
    } else if (totalAvail < target) {
      note.textContent = `Selected PDFs have ${totalAvail} questions. Test will include all ${totalAvail} questions in random order (upload more PDFs for ${target}+ pool).`;
      el("btn-start-cbt").disabled = false;
    } else {
      note.textContent = `Ready: ${actualCount} random questions will be selected across ${selectedBanks.length} PDF(s) from a pool of ${totalAvail} questions.`;
      el("btn-start-cbt").disabled = false;
    }

    const unvTotal = selectedBanks.reduce((s, b) => s + b.questions.filter(q => q.unverified).length, 0);
    if (unvTotal > 0) note.textContent += ` ⚠ ${unvTotal} questions ka answer unverified hai - 🔑 button se answer key bharo/sudharo.`;

    const list = el("pdf-list");
    list.innerHTML = "";
    if (pdfBanks.length === 0) {
      list.innerHTML = `<div style="text-align:center;padding:20px;font-size:13px;color:#64748b;">No PDFs in library yet. Upload PDFs or JSON banks above.</div>`;
      return;
    }

    pdfBanks.forEach(bank => {
      const row = document.createElement("div");
      row.className = "pdf-item" + (bank.selected ? " selected" : "");
      row.innerHTML = `
        <div class="pdf-item-left">
          <input type="checkbox" ${bank.selected ? "checked" : ""} aria-label="Include ${escapeHtml(bank.name)}" />
          <div style="min-width:0;">
            <div class="pdf-name" title="${escapeHtml(bank.fileName)}">${escapeHtml(bank.name)}</div>
            <div class="pdf-meta">${escapeHtml(bank.fileName)} ${bank.builtIn ? "· Pre-loaded" : "· Uploaded"}${bank.questions.some(q => q.unverified) ? " · ⚠ " + bank.questions.filter(q => q.unverified).length + " answers ?" : ""}</div>
          </div>
        </div>
        <div class="pdf-item-right">
          <span class="badge-qcount">${bank.questions.length} Qs</span>
          <button type="button" class="btn btn-outline btn-xs btn-key" title="Answer key dekho / sudharo">🔑</button>
          <button type="button" class="btn btn-outline btn-xs btn-del" title="Remove from library">✕</button>
        </div>
      `;
      const cb = row.querySelector('input[type="checkbox"]');
      cb.addEventListener("change", () => {
        bank.selected = cb.checked;
        saveBankToStorage(bank);
        renderLibrary();
      });
      row.querySelector(".btn-key").addEventListener("click", () => openKeyEditor(bank));
      const delBtn = row.querySelector(".btn-del");
      delBtn.addEventListener("click", async () => {
        pdfBanks = pdfBanks.filter(b => b.id !== bank.id);
        await deleteBankFromStorage(bank.id);
        renderLibrary();
        showToast(`Removed "${bank.name}" from offline library.`);
      });
      list.appendChild(row);
    });
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const statusBox = el("upload-status");
    statusBox.classList.remove("hidden");
    statusBox.textContent = `Processing ${files.length} file(s) offline...`;

    let addedBanks = 0;
    let addedQs = 0;
    const scannedNames = [];
    const errors = [];
    const noKeyMsgs = [];

    for (const file of files) {
      try {
        const res = await window.OfflinePdfParser.parseUploadedFile(file, {
          layout: (el("sel-layout") || {}).value || "auto",
          lang: (el("sel-ocrlang") || {}).value || "eng+hin",
          onProgress: m => { statusBox.textContent = m; }
        });
        if (res.questions.length > 0) {
          const bank = {
            id: "bank_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
            name: res.name,
            fileName: res.fileName,
            questions: res.questions,
            selected: true,
            builtIn: false
          };
          pdfBanks.push(bank);
          await saveBankToStorage(bank);
          addedBanks++;
          addedQs += res.questions.length;
          if (res.noAnswer > 0) noKeyMsgs.push(`${file.name}: ${res.noAnswer} questions ka answer nahi mila (abhi default A hai) - library me 🔑 button se answer key bharo/sudharo`);
        } else if (res.scannedWarning) {
          scannedNames.push(file.name);
        } else {
          errors.push(`${file.name} (koi MCQ nahi mila - pages:${(res.info || {}).pages}, OCR pages:${(res.info || {}).ocrPages}, chars:${(res.info || {}).chars}. Padha gaya text: "${String(res.preview || "").replace(/\s+/g, " ").slice(0, 400)}")`);
        }
      } catch (err) {
        errors.push(`${file.name} (${err.message})`);
      }
    }

    const msgs = [];
    if (addedBanks > 0) msgs.push(`Added ${addedBanks} file(s) (${addedQs} questions) to your offline library.`);
    if (scannedNames.length > 0) {
      msgs.push(`Image/Scanned PDF detected (${scannedNames.join(", ")}): No selectable text found inside. Use "+ Paste / Manual Bank" or run tools/pdf_to_bank.py after OCR to import as JSON.`);
    }
    if (noKeyMsgs.length > 0) msgs.push("Warning: " + noKeyMsgs.join("; ") + ".");
    if (errors.length > 0) msgs.push(`Skipped: ${errors.join("; ")}`);

    statusBox.textContent = msgs.join(" ");
    renderLibrary();
    if (addedBanks > 0) showToast(`Imported ${addedQs} questions from ${addedBanks} file(s)!`, "success");
    else showToast("Could not extract text MCQs from the uploaded file(s).", "error");
  }

  // ===================== RANDOM 100-QUESTION SAMPLER =====================
  function pickRandomQuestions(selectedBanks, targetCount, mixMode) {
    const totalAvail = selectedBanks.reduce((s, b) => s + b.questions.length, 0);
    const needed = Math.min(targetCount, totalAvail);

    if (mixMode === "pure") {
      const all = [];
      selectedBanks.forEach(b => {
        b.questions.forEach(q => all.push({ ...q, sourcePdf: b.name }));
      });
      return shuffle(all).slice(0, needed).map((q, i) => ({ ...q, displayNo: i + 1 }));
    }

    // Balanced proportional random selection across all selected PDFs
    const pools = selectedBanks.map(b => ({
      name: b.name,
      items: shuffle(b.questions.map(q => ({ ...q, sourcePdf: b.name }))),
      picked: []
    }));

    // Proportional quota first
    let remaining = needed;
    pools.forEach(p => {
      const share = Math.min(p.items.length, Math.floor((p.items.length / totalAvail) * needed));
      p.picked = p.items.splice(0, share);
      remaining -= p.picked.length;
    });

    // Distribute remainder round-robin across PDFs that still have questions
    let guard = 0;
    while (remaining > 0 && guard < 10000) {
      guard++;
      let progressed = false;
      for (const p of shuffle(pools)) {
        if (remaining > 0 && p.items.length > 0) {
          p.picked.push(p.items.pop());
          remaining--;
          progressed = true;
        }
      }
      if (!progressed) break;
    }

    // Combine and shuffle final order
    let combined = [];
    pools.forEach(p => { combined = combined.concat(p.picked); });
    combined = shuffle(combined);
    return combined.map((q, i) => ({ ...q, displayNo: i + 1 }));
  }

  // ===================== EXAM ENGINE =====================
  function showView(v) {
    state.view = v;
    el("view-lobby").classList.toggle("hidden", v !== "lobby");
    el("view-exam").classList.toggle("hidden", v !== "exam");
    el("view-result").classList.toggle("hidden", v !== "result");
  }

  function saveAttempt() {
    try {
      if (state.view !== "exam") return;
      localStorage.setItem(ATTEMPT_KEY, JSON.stringify({
        config: state.config,
        questions: state.questions,
        responses: state.responses,
        currentIndex: state.currentIndex,
        timerRemainingSec: state.timerRemainingSec,
        timerElapsedSec: state.timerElapsedSec
      }));
    } catch (e) {}
  }

  function clearAttempt() {
    try { localStorage.removeItem(ATTEMPT_KEY); } catch (e) {}
  }

  function checkSavedAttempt() {
    try {
      const raw = localStorage.getItem(ATTEMPT_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (!p || !Array.isArray(p.questions) || p.questions.length === 0) return;
      const ans = p.responses.filter(r => r.selected !== null).length;
      el("resume-info").textContent = `${p.config.candidateName} · ${ans}/${p.questions.length} answered · Time left: ${p.config.durationSec > 0 ? formatTime(p.timerRemainingSec) : "Unlimited"}`;
      el("resume-banner").classList.remove("hidden");
    } catch (e) {}
  }

  function stopTimer() {
    if (state.timerId !== null) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function updateTimerUI() {
    const chip = el("timer-chip");
    const val = el("timer-val");
    if (state.config.durationSec === 0) {
      val.textContent = formatTime(state.timerElapsedSec);
      chip.className = "timer-chip";
      return;
    }
    val.textContent = formatTime(state.timerRemainingSec);
    if (state.timerRemainingSec <= 300) chip.className = "timer-chip danger";
    else if (state.timerRemainingSec <= 600) chip.className = "timer-chip warn";
    else chip.className = "timer-chip";
  }

  function startTimer() {
    stopTimer();
    updateTimerUI();
    state.timerId = setInterval(() => {
      if (state.isPaused || state.view !== "exam") return;
      state.timerElapsedSec++;
      state.responses[state.currentIndex].timeSpentSec++;
      if (state.config.durationSec > 0) {
        state.timerRemainingSec--;
        updateTimerUI();
        if (state.timerRemainingSec <= 0) {
          finishExam();
          return;
        }
      } else {
        updateTimerUI();
      }
      if (state.timerElapsedSec % 5 === 0) saveAttempt();
    }, 1000);
  }

  function getQStatusClass(r) {
    if (!r.visited) return "st-not-visited";
    if (r.selected && r.marked) return "st-answered-marked";
    if (r.marked) return "st-marked";
    if (r.selected) return "st-answered";
    return "st-not-answered";
  }

  function getCounts() {
    let ans = 0, notAns = 0, notVis = 0, mark = 0, ansMark = 0;
    state.responses.forEach(r => {
      if (!r.visited) notVis++;
      else if (r.selected && r.marked) ansMark++;
      else if (r.marked) mark++;
      else if (r.selected) ans++;
      else notAns++;
    });
    return { ans, notAns, notVis, mark, ansMark };
  }

  function renderExamTabs() {
    const curPdf = state.questions[state.currentIndex].sourcePdf;
    const pdfNames = [...new Set(state.questions.map(q => q.sourcePdf))];
    const box = el("exam-section-tabs");
    box.innerHTML = "";
    pdfNames.forEach(name => {
      const idxs = state.questions.map((q, i) => q.sourcePdf === name ? i : -1).filter(i => i !== -1);
      const ansCnt = idxs.filter(i => state.responses[i].selected !== null).length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tab-btn" + (name === curPdf ? " active" : "");
      btn.innerHTML = `<span>${escapeHtml(name)}</span><span class="tab-count">${ansCnt}/${idxs.length}</span>`;
      btn.addEventListener("click", () => {
        if (idxs.length > 0) jumpTo(idxs[0]);
      });
      box.appendChild(btn);
    });
  }

  function renderPalette() {
    const c = getCounts();
    el("cnt-ans").textContent = c.ans;
    el("cnt-notans").textContent = c.notAns;
    el("cnt-notvis").textContent = c.notVis;
    el("cnt-mark").textContent = c.mark;
    el("cnt-ansmark").textContent = c.ansMark;

    el("btn-pal-all").className = state.paletteScope === "all" ? "btn btn-primary btn-xs" : "btn btn-outline btn-xs";
    el("btn-pal-sec").className = state.paletteScope === "section" ? "btn btn-primary btn-xs" : "btn btn-outline btn-xs";

    const curPdf = state.questions[state.currentIndex].sourcePdf;
    const grid = el("palette-grid");
    grid.innerHTML = "";
    state.questions.forEach((q, idx) => {
      if (state.paletteScope === "section" && q.sourcePdf !== curPdf) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `q-btn ${getQStatusClass(state.responses[idx])}${idx === state.currentIndex ? " current" : ""}`;
      btn.textContent = q.displayNo;
      btn.title = `Q${q.displayNo} · ${q.sourcePdf}`;
      btn.addEventListener("click", () => {
        jumpTo(idx);
        el("exam-sidebar").classList.add("mobile-hidden");
      });
      grid.appendChild(btn);
    });
  }

  function renderQuestion() {
    const q = state.questions[state.currentIndex];
    const r = state.responses[state.currentIndex];
    r.visited = true;

    el("q-no-heading").textContent = `Question ${q.displayNo} of ${state.questions.length}`;
    el("q-pdf-pill").textContent = q.sourcePdf;
    el("q-ref-label").textContent = q.sourceRef || q.sourcePdf;

    const lang = state.config.langMode;
    const enBox = el("q-en-box");
    const hiBox = el("q-hi-box");
    enBox.textContent = q.en || q.hi || "";
    hiBox.textContent = q.hi || "";
    const hasHi = Boolean(q.hi && q.hi.trim());
    enBox.classList.toggle("hidden", lang === "hi" && hasHi);
    hiBox.classList.toggle("hidden", !hasHi || lang === "en");

    const optBox = el("q-options-box");
    optBox.innerHTML = "";
    ["A", "B", "C", "D"].forEach(k => {
      const isSel = r.selected === k;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "opt-btn" + (isSel ? " selected" : "");
      btn.innerHTML = `<span class="opt-key">${k}</span><span class="opt-text">${escapeHtml(q.options[k])}</span>`;
      btn.addEventListener("click", () => {
        r.selected = k;
        renderQuestion();
        saveAttempt();
      });
      optBox.appendChild(btn);
    });

    el("btn-prev-q").disabled = state.currentIndex === 0;
    el("btn-next-q").textContent = state.currentIndex === state.questions.length - 1 ? "Save" : "Save & Next →";

    renderExamTabs();
    renderPalette();
  }

  function jumpTo(idx) {
    if (idx < 0 || idx >= state.questions.length) return;
    state.currentIndex = idx;
    renderQuestion();
    saveAttempt();
  }

  function initExamChrome() {
    el("exam-title-bar").textContent = `Offline CBT Mock Test (${state.questions.length} Qs)`;
    el("side-cand-name").textContent = state.config.candidateName;
    el("side-avatar").textContent = state.config.candidateName.charAt(0).toUpperCase();
    el("side-total-label").textContent = `${state.questions.length} Random Questions`;
    el("exam-lang-toggle").value = state.config.langMode;
    el("exam-pos-pill").textContent = `+${fmtNum(state.config.posMark)}`;
    el("exam-neg-pill").textContent = state.config.negMark > 0 ? `-${fmtNum(state.config.negMark)}` : "0 Neg";
  }

  function startNewCBT() {
    const selectedBanks = pdfBanks.filter(b => b.selected && b.questions.length > 0);
    if (selectedBanks.length === 0) {
      showToast("Please select at least one PDF bank first.", "error");
      return;
    }

    const candidateName = el("inp-candidate").value.trim() || "Candidate";
    const targetCount = parseInt(el("sel-qcount").value, 10) || 100;
    const durationSec = parseInt(el("sel-duration").value, 10);
    const [pStr, nStr] = el("sel-marking").value.split("|");
    const posMark = parseFloat(pStr);
    const negMark = parseFloat(nStr);
    const langMode = el("sel-lang").value;
    const mixMode = el("sel-mix").value;

    state.config = { candidateName, targetCount, durationSec, posMark, negMark, langMode, mixMode };
    state.questions = pickRandomQuestions(selectedBanks, targetCount, mixMode);
    state.responses = state.questions.map(() => ({ selected: null, visited: false, marked: false, timeSpentSec: 0 }));
    state.currentIndex = 0;
    state.paletteScope = "all";
    state.timerRemainingSec = durationSec;
    state.timerElapsedSec = 0;
    state.isPaused = false;

    initExamChrome();
    showView("exam");
    renderQuestion();
    startTimer();
    saveAttempt();
  }

  function resumeSavedCBT() {
    try {
      const p = JSON.parse(localStorage.getItem(ATTEMPT_KEY));
      if (!p || !Array.isArray(p.questions)) return;
      state.config = p.config;
      state.questions = p.questions;
      state.responses = p.responses;
      state.currentIndex = p.currentIndex || 0;
      state.timerRemainingSec = p.timerRemainingSec;
      state.timerElapsedSec = p.timerElapsedSec || 0;
      state.isPaused = false;

      initExamChrome();
      showView("exam");
      renderQuestion();
      startTimer();
    } catch (e) {
      clearAttempt();
    }
  }

  // ===================== RESULT CALCULATION & OFFLINE CANVAS CHART =====================
  function computeResults() {
    const { posMark, negMark } = state.config;
    let right = 0, wrong = 0, skip = 0;
    const byPdf = {};

    state.questions.forEach((q, i) => {
      const r = state.responses[i];
      if (!byPdf[q.sourcePdf]) byPdf[q.sourcePdf] = { total: 0, right: 0, wrong: 0, skip: 0, marks: 0 };
      const b = byPdf[q.sourcePdf];
      b.total++;
      if (!r.selected) {
        skip++;
        b.skip++;
      } else if (r.selected === q.answer) {
        right++;
        b.right++;
        b.marks += posMark;
      } else {
        wrong++;
        b.wrong++;
        b.marks -= negMark;
      }
    });

    const attempted = right + wrong;
    const posMarks = right * posMark;
    const negMarks = wrong * negMark;
    const netScore = posMarks - negMarks;
    const maxScore = state.questions.length * posMark;
    const pct = maxScore > 0 ? (netScore / maxScore) * 100 : 0;
    const acc = attempted > 0 ? (right / attempted) * 100 : 0;
    return { right, wrong, skip, attempted, posMarks, negMarks, netScore, maxScore, pct, acc, byPdf };
  }

  function drawOfflineChart(byPdf) {
    const canvas = el("res-canvas-chart");
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(280, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const labels = Object.keys(byPdf);
    if (labels.length === 0) return;

    const pad = { top: 26, right: 16, bottom: 48, left: 34 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const maxVal = Math.max(1, ...labels.map(k => Math.max(byPdf[k].right, byPdf[k].wrong, byPdf[k].skip)));

    // Grid lines
    ctx.strokeStyle = "#e2e8f0";
    ctx.fillStyle = "#64748b";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "right";
    for (let g = 0; g <= 4; g++) {
      const val = Math.round((maxVal * g) / 4);
      const y = pad.top + plotH - (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillText(String(val), pad.left - 6, y + 4);
    }

    // Bars
    const groupW = plotW / labels.length;
    const barW = Math.min(20, Math.max(6, (groupW - 14) / 3));
    const colors = ["#16a34a", "#ef4444", "#94a3b8"];

    labels.forEach((lbl, idx) => {
      const b = byPdf[lbl];
      const vals = [b.right, b.wrong, b.skip];
      const gx = pad.left + idx * groupW + (groupW - barW * 3 - 4) / 2;
      vals.forEach((v, vi) => {
        const bh = (v / maxVal) * plotH;
        const x = gx + vi * (barW + 2);
        const y = pad.top + plotH - bh;
        ctx.fillStyle = colors[vi];
        ctx.fillRect(x, y, barW, bh);
      });
      ctx.fillStyle = "#334155";
      ctx.font = "600 11px sans-serif";
      ctx.textAlign = "center";
      const shortLbl = lbl.length > 12 ? lbl.slice(0, 11) + "…" : lbl;
      ctx.fillText(shortLbl, pad.left + idx * groupW + groupW / 2, pad.top + plotH + 16);
    });

    // Legend
    const leg = [["Right", "#16a34a"], ["Wrong", "#ef4444"], ["Skipped", "#94a3b8"]];
    let lx = pad.left;
    ctx.font = "600 11px sans-serif";
    ctx.textAlign = "left";
    leg.forEach(([name, col]) => {
      ctx.fillStyle = col;
      ctx.fillRect(lx, h - 16, 10, 10);
      ctx.fillStyle = "#334155";
      ctx.fillText(name, lx + 14, h - 7);
      lx += 74;
    });
  }

  function finishExam() {
    stopTimer();
    clearAttempt();
    el("modal-submit").classList.add("hidden");
    el("modal-pause").classList.add("hidden");
    showView("result");

    const res = computeResults();
    el("res-subtitle").textContent = `${state.config.candidateName} · Marking: +${fmtNum(state.config.posMark)} / -${fmtNum(state.config.negMark)} · Completed in ${formatTime(state.timerElapsedSec)}`;

    el("kpi-score").textContent = `${fmtNum(res.netScore)} / ${fmtNum(res.maxScore)}`;
    el("kpi-pct").textContent = `${fmtNum(res.pct)}% overall`;
    el("kpi-right").textContent = res.right;
    el("kpi-pos").textContent = `+${fmtNum(res.posMarks)} marks`;
    el("kpi-wrong").textContent = res.wrong;
    el("kpi-neg").textContent = res.negMarks > 0 ? `-${fmtNum(res.negMarks)} marks` : "0 deduction";
    el("kpi-skip").textContent = res.skip;
    el("kpi-att").textContent = `${res.attempted} attempted`;
    el("kpi-acc").textContent = `${fmtNum(res.acc)}%`;
    el("kpi-time").textContent = formatTime(state.timerElapsedSec);
    el("kpi-avg").textContent = `${Math.round(state.timerElapsedSec / Math.max(1, state.questions.length))}s / Q`;

    // Table
    const tbody = el("res-table-body");
    tbody.innerHTML = "";
    const pdfNames = Object.keys(res.byPdf);
    pdfNames.forEach(name => {
      const b = res.byPdf[name];
      const att = b.right + b.wrong;
      const acc = att > 0 ? (b.right / att) * 100 : 0;
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><strong>${escapeHtml(name)}</strong></td>
        <td class="text-center">${b.total}</td>
        <td class="text-center c-green"><strong>${b.right}</strong></td>
        <td class="text-center c-red"><strong>${b.wrong}</strong></td>
        <td class="text-center">${b.skip}</td>
        <td class="text-center c-indigo"><strong>${fmtNum(acc)}%</strong></td>
        <td class="text-right"><strong>${fmtNum(b.marks)}</strong></td>
      `;
      tbody.appendChild(tr);
    });
    const totTr = document.createElement("tr");
    totTr.className = "total-row";
    totTr.innerHTML = `
      <td>Total</td>
      <td class="text-center">${state.questions.length}</td>
      <td class="text-center c-green">${res.right}</td>
      <td class="text-center c-red">${res.wrong}</td>
      <td class="text-center">${res.skip}</td>
      <td class="text-center c-indigo">${fmtNum(res.acc)}%</td>
      <td class="text-right c-sky">${fmtNum(res.netScore)}</td>
    `;
    tbody.appendChild(totTr);

    // Populate PDF review dropdown
    const sel = el("rev-pdf-filter");
    sel.innerHTML = `<option value="ALL">All PDFs (${pdfNames.length})</option>`;
    pdfNames.forEach(n => {
      const opt = document.createElement("option");
      opt.value = n;
      opt.textContent = n;
      sel.appendChild(opt);
    });

    revStatusFilter = "ALL";
    revPdfFilter = "ALL";
    renderReviewFilters(res);
    renderReviewList();
    requestAnimationFrame(() => drawOfflineChart(res.byPdf));
  }

  function renderReviewFilters(res) {
    const markedCnt = state.responses.filter(r => r.marked).length;
    const items = [
      ["ALL", `All (${state.questions.length})`],
      ["RIGHT", `Right (${res.right})`],
      ["WRONG", `Wrong (${res.wrong})`],
      ["SKIPPED", `Not Attempted (${res.skip})`],
      ["MARKED", `Marked (${markedCnt})`]
    ];
    const bar = el("rev-filter-bar");
    bar.innerHTML = "";
    items.forEach(([k, label]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "filter-pill" + (revStatusFilter === k ? " active" : "");
      btn.textContent = label;
      btn.addEventListener("click", () => {
        revStatusFilter = k;
        renderReviewFilters(res);
        renderReviewList();
      });
      bar.appendChild(btn);
    });
  }

  function renderReviewList() {
    const box = el("review-list");
    box.innerHTML = "";
    const { posMark, negMark } = state.config;
    let count = 0;

    state.questions.forEach((q, idx) => {
      const r = state.responses[idx];
      const st = !r.selected ? "SKIPPED" : (r.selected === q.answer ? "RIGHT" : "WRONG");
      if (revPdfFilter !== "ALL" && q.sourcePdf !== revPdfFilter) return;
      if (revStatusFilter === "MARKED" && !r.marked) return;
      if (revStatusFilter !== "ALL" && revStatusFilter !== "MARKED" && st !== revStatusFilter) return;
      count++;

      const cardCls = st === "RIGHT" ? "status-right" : (st === "WRONG" ? "status-wrong" : "status-skipped");
      const badgeHtml = st === "RIGHT"
        ? `<span class="status-badge right">✓ Correct (+${fmtNum(posMark)})</span>`
        : st === "WRONG"
          ? `<span class="status-badge wrong">✕ Wrong (${negMark > 0 ? "-" + fmtNum(negMark) : "0"})</span>`
          : `<span class="status-badge skipped">○ Not Attempted (0)</span>`;

      const optsHtml = ["A", "B", "C", "D"].map(k => {
        const isCorrect = k === q.answer;
        const isUser = k === r.selected;
        let cls = "";
        let tag = "";
        if (isCorrect) {
          cls = " is-correct";
          tag = isUser ? `<span class="rev-tag c-green">✓ Your Answer (Correct)</span>` : `<span class="rev-tag c-green">✓ Correct Answer</span>`;
        } else if (isUser) {
          cls = " is-user-wrong";
          tag = `<span class="rev-tag c-red">✕ Your Answer</span>`;
        }
        return `<div class="rev-opt${cls}"><strong>${k}.</strong><span>${escapeHtml(q.options[k])}</span>${tag}</div>`;
      }).join("");

      const card = document.createElement("div");
      card.className = "review-card " + cardCls;
      card.innerHTML = `
        <div class="review-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>Q${q.displayNo}.</strong>
            <span style="padding:2px 8px;border-radius:999px;background:#e0f2fe;color:#0369a1;font-size:11px;font-weight:700;">${escapeHtml(q.sourcePdf)}</span>
            <span style="font-size:11px;color:#64748b;">${escapeHtml(q.sourceRef || "")}</span>
          </div>
          ${badgeHtml}
        </div>
        <div style="font-size:14px;font-weight:600;white-space:pre-line;margin-bottom:6px;">${escapeHtml(q.en)}</div>
        ${q.hi ? `<div style="font-size:13px;color:#881337;white-space:pre-line;margin-bottom:8px;">${escapeHtml(q.hi)}</div>` : ""}
        <div class="review-opts">${optsHtml}</div>
      `;
      box.appendChild(card);
    });

    if (count === 0) {
      box.innerHTML = `<div style="text-align:center;padding:24px;color:#64748b;font-size:13px;">No questions match the selected filter.</div>`;
    }
  }

  function exportCSV() {
    const { posMark, negMark } = state.config;
    const rows = [["Q.No", "PDF", "Source", "Your Answer", "Correct Answer", "Status", "Marks"]];
    state.questions.forEach((q, i) => {
      const sel = state.responses[i].selected || "";
      const st = !sel ? "Not Attempted" : (sel === q.answer ? "Right" : "Wrong");
      const m = st === "Right" ? fmtNum(posMark) : (st === "Wrong" ? "-" + fmtNum(negMark) : "0");
      rows.push([q.displayNo, q.sourcePdf, q.sourceRef || "", sel || "-", q.answer, st, m]);
    });
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "offline_cbt_scorecard.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function downloadSampleJson() {
    const sample = [
      {
        sourceRef: "Sample Bank · Q1",
        en: "Which number comes next in the series: 2, 6, 12, 20, 30, ?",
        hi: "श्रृंखला में अगली संख्या कौन सी आएगी: 2, 6, 12, 20, 30, ?",
        options: { A: "40", B: "42", C: "44", D: "48" },
        answer: "B"
      }
    ];
    const blob = new Blob([JSON.stringify(sample, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sample_question_bank.json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ===================== EVENT WIRING =====================
  const dropzone = el("dropzone");
  const fileInput = el("file-input");

  el("btn-browse-files").addEventListener("click", e => {
    e.stopPropagation();
    fileInput.click();
  });
  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
  });
  dropzone.addEventListener("dragover", e => { e.preventDefault(); dropzone.classList.add("dragover"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", e => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    handleFiles(e.dataTransfer.files);
  });
  fileInput.addEventListener("change", e => {
    handleFiles(e.target.files);
    fileInput.value = "";
  });

  el("btn-select-all").addEventListener("click", () => {
    const allSelected = pdfBanks.every(b => b.selected);
    pdfBanks.forEach(b => { b.selected = !allSelected; saveBankToStorage(b); });
    renderLibrary();
  });

  el("sel-qcount").addEventListener("change", renderLibrary);
  el("btn-download-sample").addEventListener("click", downloadSampleJson);

  // Paste modal
  el("btn-open-paste").addEventListener("click", () => el("modal-paste").classList.remove("hidden"));
  el("btn-close-paste").addEventListener("click", () => el("modal-paste").classList.add("hidden"));
  el("btn-save-paste").addEventListener("click", async () => {
    const name = el("paste-bank-name").value.trim() || ("Custom Bank " + (pdfBanks.length + 1));
    const txt = el("paste-bank-text").value.trim();
    if (!txt) { showToast("Please paste some numbered MCQ questions first.", "error"); return; }
    const qs = window.OfflinePdfParser.parseMcqFromText(txt, name);
    if (qs.length === 0) {
      showToast("No valid MCQs detected. Ensure numbered questions (1. ...) with (a)(b)(c)(d) options.", "error");
      return;
    }
    const bank = {
      id: "bank_" + Date.now(),
      name,
      fileName: name + ".txt",
      questions: qs,
      selected: true,
      builtIn: false
    };
    pdfBanks.push(bank);
    await saveBankToStorage(bank);
    el("paste-bank-name").value = "";
    el("paste-bank-text").value = "";
    el("modal-paste").classList.add("hidden");
    renderLibrary();
    showToast(`Saved "${name}" with ${qs.length} questions!`, "success");
  });

  // Start / Resume
  el("btn-start-cbt").addEventListener("click", startNewCBT);
  el("btn-resume-exam").addEventListener("click", resumeSavedCBT);
  el("btn-discard-exam").addEventListener("click", () => {
    clearAttempt();
    el("resume-banner").classList.add("hidden");
  });

  // Exam Controls
  el("exam-lang-toggle").addEventListener("change", e => {
    state.config.langMode = e.target.value;
    renderQuestion();
    saveAttempt();
  });
  el("btn-prev-q").addEventListener("click", () => {
    if (state.currentIndex > 0) jumpTo(state.currentIndex - 1);
  });
  el("btn-next-q").addEventListener("click", () => {
    if (state.currentIndex < state.questions.length - 1) jumpTo(state.currentIndex + 1);
    else saveAttempt();
  });
  el("btn-clear-resp").addEventListener("click", () => {
    state.responses[state.currentIndex].selected = null;
    renderQuestion();
    saveAttempt();
  });
  el("btn-mark-next").addEventListener("click", () => {
    state.responses[state.currentIndex].marked = !state.responses[state.currentIndex].marked;
    if (state.currentIndex < state.questions.length - 1) jumpTo(state.currentIndex + 1);
    else { renderQuestion(); saveAttempt(); }
  });
  el("btn-pal-all").addEventListener("click", () => { state.paletteScope = "all"; renderPalette(); });
  el("btn-pal-sec").addEventListener("click", () => { state.paletteScope = "section"; renderPalette(); });
  el("btn-toggle-palette").addEventListener("click", () => el("exam-sidebar").classList.toggle("mobile-hidden"));
  el("btn-close-sidebar").addEventListener("click", () => el("exam-sidebar").classList.add("mobile-hidden"));

  el("btn-pause").addEventListener("click", () => {
    state.isPaused = true;
    el("modal-pause").classList.remove("hidden");
  });
  el("btn-resume-pause").addEventListener("click", () => {
    state.isPaused = false;
    el("modal-pause").classList.add("hidden");
  });
  el("btn-fullscreen").addEventListener("click", () => {
    try {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen();
      else document.exitFullscreen();
    } catch (e) {}
  });

  function openSubmitModal() {
    const c = getCounts();
    el("mod-tot").textContent = state.questions.length;
    el("mod-ans").textContent = c.ans + c.ansMark;
    el("mod-notans").textContent = c.notAns;
    el("mod-mark").textContent = c.mark;
    el("mod-notvis").textContent = c.notVis;
    el("modal-submit").classList.remove("hidden");
  }
  el("btn-submit-top").addEventListener("click", openSubmitModal);
  el("btn-submit-side").addEventListener("click", openSubmitModal);
  el("btn-cancel-submit").addEventListener("click", () => el("modal-submit").classList.add("hidden"));
  el("btn-confirm-submit").addEventListener("click", finishExam);

  // Result Controls
  el("rev-pdf-filter").addEventListener("change", e => {
    revPdfFilter = e.target.value;
    renderReviewList();
  });
  el("btn-export-csv").addEventListener("click", exportCSV);
  el("btn-print-score").addEventListener("click", () => window.print());
  el("btn-new-random").addEventListener("click", startNewCBT);
  el("btn-back-lobby").addEventListener("click", () => {
    stopTimer();
    showView("lobby");
    el("resume-banner").classList.add("hidden");
    renderLibrary();
  });

  // Keyboard shortcuts during live exam
  document.addEventListener("keydown", e => {
    if (state.view !== "exam" || state.isPaused) return;
    if (!el("modal-submit").classList.contains("hidden")) return;
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") return;

    const k = e.key.toUpperCase();
    const numMap = { "1": "A", "2": "B", "3": "C", "4": "D" };
    if (["A", "B", "C", "D"].includes(k)) {
      state.responses[state.currentIndex].selected = k;
      renderQuestion();
      saveAttempt();
    } else if (numMap[k]) {
      state.responses[state.currentIndex].selected = numMap[k];
      renderQuestion();
      saveAttempt();
    } else if (e.key === "ArrowRight" || e.key === "Enter") {
      e.preventDefault();
      if (state.currentIndex < state.questions.length - 1) jumpTo(state.currentIndex + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (state.currentIndex > 0) jumpTo(state.currentIndex - 1);
    } else if (k === "M") {
      state.responses[state.currentIndex].marked = !state.responses[state.currentIndex].marked;
      renderQuestion();
      saveAttempt();
    } else if (k === "C") {
      state.responses[state.currentIndex].selected = null;
      renderQuestion();
      saveAttempt();
    }
  });

  // Register Service Worker for offline PWA when served via HTTPS / GitHub Pages
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  // Boot
  (async function init() {
    await loadBanksFromStorage();
    renderLibrary();
    checkSavedAttempt();
  })();
})();
