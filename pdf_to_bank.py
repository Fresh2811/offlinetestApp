#!/usr/bin/env python3
"""
Optional Helper: Convert text-based PDFs into JSON Question Banks
for instant upload into Offline CBT Mock Test Studio.

Usage:
    pip install pypdf
    python3 tools/pdf_to_bank.py my_book.pdf
"""
import json, os, re, sys

try:
    import pypdf
except ImportError:
    print("Install pypdf first: pip install pypdf")
    sys.exit(1)

def extract_questions(pdf_path):
    reader = pypdf.PdfReader(pdf_path)
    full_text = "\n".join((p.extract_text() or "") for p in reader.pages)
    if len(full_text.strip()) < 40:
        print(f"[!] '{pdf_path}' has no selectable text (image/scanned PDF). Run OCR (e.g., ocrmypdf) first.")
        return []

    name = os.path.splitext(os.path.basename(pdf_path))[0]
    key_match = re.search(r"answer\s*key", full_text, re.I)
    ans_map = {}
    if key_match:
        tail = full_text[key_match.start():]
        for qn, ans in re.findall(r"(?:^|[\s,|;])(\d{1,4})\s*[\.\-:\(\s]+([A-Da-d])\)?", tail):
            ans_map[int(qn)] = ans.upper()
        body = full_text[:key_match.start()]
    else:
        body = full_text

    splits = list(re.finditer(r"(?:^|\n)(?:Q\.?\s*)?(\d{1,4})\s*[\.\)]\s+", body))
    out = []
    for i, m in enumerate(splits):
        qnum = int(m.group(1))
        end = splits[i + 1].start() if i + 1 < len(splits) else len(body)
        block = body[m.end():end].strip()
        opts = {}
        first_pos = None
        for om in re.finditer(r"(?:\(([a-dA-D])\)|(?:^|\s)([A-D])[\.\)])\s*(.*?)(?=(?:\([a-dA-D]\)|(?:^|\s)[A-D][\.\)]|$))", block, re.S):
            k = (om.group(1) or om.group(2)).upper()
            if k not in opts:
                if first_pos is None:
                    first_pos = om.start()
                opts[k] = re.sub(r"\s+", " ", om.group(3)).strip()
        if all(k in opts for k in ("A", "B", "C", "D")) and first_pos:
            stem = re.sub(r"\s+", " ", block[:first_pos]).strip()
            out.append({
                "sourceRef": f"{name} · Q{qnum}",
                "examTag": name,
                "en": stem,
                "hi": "",
                "options": opts,
                "answer": ans_map.get(qnum, "A")
            })
    return out

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python3 tools/pdf_to_bank.py <file1.pdf> [file2.pdf ...]")
        sys.exit(0)
    for path in sys.argv[1:]:
        qs = extract_questions(path)
        out_path = os.path.splitext(path)[0] + "_bank.json"
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(qs, f, ensure_ascii=False, indent=2)
        print(f"Saved {len(qs)} questions -> {out_path}")
