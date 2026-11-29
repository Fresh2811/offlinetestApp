/**
 * Offline PDF, TXT, and JSON Question Bank Parser (Zero External Dependencies)
 * - Extracts text from standard uncompressed & FlateDecode PDF streams in-browser
 * - Parses numbered MCQs (1., Q1., etc.), options (a)/(b)/(c)/(d) or A./B./C./D.,
 *   and Answer Key tables automatically
 * - Detects scanned/image-only PDFs cleanly and guides the user
 */
(function (global) {
  "use strict";

  async function inflateBytes(bytes) {
    if (typeof DecompressionStream === "undefined") return null;
    for (const fmt of ["deflate", "deflate-raw"]) {
      try {
        const ds = new DecompressionStream(fmt);
        const writer = ds.writable.getWriter();
        writer.write(bytes);
        writer.close();
        const out = await new Response(ds.readable).arrayBuffer();
        return new Uint8Array(out);
      } catch (e) {
        // try next format
      }
    }
    return null;
  }

  function bytesToLatin1(bytes) {
    let out = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return out;
  }

  function decodePdfString(str) {
    return str
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\\(/g, "(")
      .replace(/\\\)/g, ")")
      .replace(/\\\\/g, "\\")
      .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
  }

  function extractTextOperators(streamStr) {
    const parts = [];
    // Match (...) Tj and [...] TJ operators
    const tjRegex = /\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\]])*\]\s*TJ/g;
    let m;
    while ((m = tjRegex.exec(streamStr)) !== null) {
      const token = m[0];
      if (token.endsWith("Tj")) {
        const inner = token.slice(1, token.lastIndexOf(")"));
        parts.push(decodePdfString(inner));
      } else {
        const subRe = /\((?:\\.|[^\\()])*\)/g;
        let sm;
        let line = "";
        while ((sm = subRe.exec(token)) !== null) {
          line += decodePdfString(sm[0].slice(1, -1));
        }
        if (line) parts.push(line);
      }
    }
    return parts.join(" ");
  }

  async function extractRawTextFromPdf(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const latin = bytesToLatin1(bytes);
    const chunks = [];

    // Locate stream ... endstream blocks
    let pos = 0;
    while (pos < latin.length) {
      const sIdx = latin.indexOf("stream", pos);
      if (sIdx === -1) break;
      const eIdx = latin.indexOf("endstream", sIdx + 6);
      if (eIdx === -1) break;

      // Check header before stream for FlateDecode
      const headerStart = Math.max(0, sIdx - 300);
      const header = latin.slice(headerStart, sIdx);
      let dataStart = sIdx + 6;
      if (latin[dataStart] === "\r" && latin[dataStart + 1] === "\n") dataStart += 2;
      else if (latin[dataStart] === "\n" || latin[dataStart] === "\r") dataStart += 1;

      const slice = bytes.subarray(dataStart, eIdx);
      let streamText = "";
      if (/\/FlateDecode/.test(header)) {
        const inflated = await inflateBytes(slice);
        if (inflated) streamText = bytesToLatin1(inflated);
      } else if (!/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(header)) {
        streamText = bytesToLatin1(slice);
      }

      if (streamText && (streamText.includes("Tj") || streamText.includes("TJ"))) {
        const extracted = extractTextOperators(streamText);
        if (extracted.trim()) chunks.push(extracted);
      }
      pos = eIdx + 9;
    }

    return chunks.join("\n").replace(/\s{2,}/g, " ").trim();
  }

  function parseAnswerKeyMap(text) {
    const map = {};
    const keyIdx = text.search(/answer\s*key|उत्तर\s*कुंजी|answers\s*:/i);
    const tail = keyIdx !== -1 ? text.slice(keyIdx) : text;
    // Patterns like "1 (C)", "1. C", "1-C", "Q1: C"
    const re = /(?:^|[\s,|;])(?:Q\.?\s*)?(\d{1,4})\s*(?:[\.\-:\)]\s*|\(\s*)([A-Da-d])(?:\s*\))?(?=[\s,|;]|$)/g;
    let m;
    while ((m = re.exec(tail)) !== null) {
      const qNum = parseInt(m[1], 10);
      const ans = m[2].toUpperCase();
      if (qNum >= 1 && qNum <= 2000) map[qNum] = ans;
    }
    return map;
  }

  function parseMcqFromText(rawText, sourceName) {
    const clean = rawText
      .replace(/\r/g, "\n")
      .replace(/\u00a0/g, " ");

    const answerMap = parseAnswerKeyMap(clean);
    const keyIdx = clean.search(/answer\s*key|उत्तर\s*कुंजी/i);
    const body = keyIdx !== -1 ? clean.slice(0, keyIdx) : clean;

    // Split by question numbers: "1. ", "Q1. ", "Q.1 "
    const qSplitRe = /(?:^|\n|\s)(?:Q\.?\s*)?(\d{1,4})\s*[\.\)]\s+/g;
    const matches = [];
    let m;
    while ((m = qSplitRe.exec(body)) !== null) {
      const num = parseInt(m[1], 10);
      if (num >= 1 && num <= 2000) {
        matches.push({ num, start: m.index, contentStart: m.index + m[0].length });
      }
    }

    const questions = [];
    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      const end = i + 1 < matches.length ? matches[i + 1].start : body.length;
      const block = body.slice(cur.contentStart, end).trim();

      // Match options (a)...(b)...(c)...(d)... or A)...B)...C)...D)...
      const optRe = /(?:\(([a-dA-D])\)|(?:^|\s)([A-D])[\.\)])\s*([\s\S]*?)(?=(?:\([a-dA-D]\)|(?:^|\s)[A-D][\.\)]|(?:Ans(?:wer)?\s*[:\-]\s*[A-Da-d])|$))/g;
      const opts = {};
      let firstOptIdx = -1;
      let om;
      while ((om = optRe.exec(block)) !== null) {
        const key = (om[1] || om[2]).toUpperCase();
        if (!opts[key]) {
          if (firstOptIdx === -1) firstOptIdx = om.index;
          opts[key] = om[3].replace(/\s+/g, " ").trim();
        }
      }

      if (opts.A && opts.B && opts.C && opts.D && firstOptIdx > 4) {
        const stem = block.slice(0, firstOptIdx).replace(/\s+/g, " ").trim();
        const inlineAns = block.match(/Ans(?:wer)?\s*[:\-]\s*\(?([A-Da-d])\)?/i);
        const answer = inlineAns ? inlineAns[1].toUpperCase() : (answerMap[cur.num] || "A");
        questions.push({
          sourcePdf: sourceName,
          sourceRef: `${sourceName} · Q${cur.num}`,
          examTag: sourceName,
          en: stem,
          hi: "",
          options: { A: opts.A, B: opts.B, C: opts.C, D: opts.D },
          answer
        });
      }
    }
    return questions;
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

  async function parseUploadedFile(file) {
    const name = file.name.replace(/\.(pdf|json|txt)$/i, "");
    const lower = file.name.toLowerCase();

    if (lower.endsWith(".json")) {
      const txt = await file.text();
      const parsed = JSON.parse(txt);
      const questions = normalizeJsonQuestions(parsed, name);
      return { name, fileName: file.name, type: "json", questions, scannedWarning: false };
    }

    if (lower.endsWith(".txt")) {
      const txt = await file.text();
      const questions = parseMcqFromText(txt, name);
      return { name, fileName: file.name, type: "txt", questions, scannedWarning: false };
    }

    if (lower.endsWith(".pdf")) {
      const buf = await file.arrayBuffer();
      const rawText = await extractRawTextFromPdf(buf);
      if (rawText.length < 40) {
        return { name, fileName: file.name, type: "pdf", questions: [], scannedWarning: true };
      }
      const questions = parseMcqFromText(rawText, name);
      return { name, fileName: file.name, type: "pdf", questions, scannedWarning: questions.length === 0 };
    }

    throw new Error("Unsupported file format. Please upload .pdf, .json, or .txt files.");
  }

  global.OfflinePdfParser = { parseUploadedFile, parseMcqFromText, normalizeJsonQuestions };
})(window);
