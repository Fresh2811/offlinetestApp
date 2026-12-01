# Offline CBT Mock Test Studio (Multi-PDF Random 100-Question Exam App)

A **100% offline**, zero-dependency Computer Based Test (CBT) web app designed for regular SSC / RRB exam practice on your laptop. Upload **10+ PDFs** (or JSON/TXT question banks), automatically pick **100 random questions** across all selected PDFs, take a realistic timed CBT exam, and get an instant auto-calculated scorecard with **Right / Wrong / Not Attempted** highlighting.

## Features
- **100% Offline Ready**: Zero external CDNs. Works directly by opening `index.html` on your laptop or installed as an offline PWA via GitHub Pages (`manifest.json` + `sw.js`).
- **Multi-PDF Library (10+ PDFs)**: Upload multiple `.pdf`, `.json`, or `.txt` files at once. All banks are saved locally in your browser's `IndexedDB` so you don't have to re-upload them every time.
- **Smart Random 100-Question Generator**: Automatically draws random questions proportionally across all selected PDFs (configurable: 25, 50, or 100 questions).
- **Authentic SSC / RRB CBT Interface**: Countdown timer, Pause mode, Fullscreen, Bilingual (`EN + HI` / `EN` / `HI`) toggle, 5-state Question Palette, and laptop keyboard shortcuts (`A–D` or `1–4`, `Enter`/`→`, `←`, `M`, `C`).
- **Instant Auto-Scorecard & Highlighting**: Calculates Net Score, Positive Marks, Negative Deduction (`+1/-0.33`, `+2/-0.50`, `+1/-0.25`, or `No Negative`), PDF-wise accuracy table, offline Canvas chart, Question-by-Question review highlighting Correct (green), Wrong (red), and Not Attempted (gray), plus CSV export & Print/PDF.
- **3 Starter PDF Banks Included**: Pre-loaded with 100 verified bilingual questions from *Blood Relation* (34), *Classification* (33), and *Analogy* (33).

## How to Upload to GitHub & Host on GitHub Pages
1. Create a new repository on GitHub (e.g. `offline-cbt-exam`).
2. Upload all files from this folder (`index.html`, `styles.css`, `app.js`, `pdf-parser.js`, `starter-data.js`, `manifest.json`, `sw.js`, `pdf_to_bank.py`, `README.md`) to your repository's `main` branch.
3. Go to **Settings → Pages → Source: Deploy from a branch (`main` / `root`)** and click **Save**.
4. Open your GitHub Pages link once — the Service Worker caches everything so it works **100% offline** even without internet!

## Note on Scanned / Image-Only PDFs
Standard text-based PDFs are parsed directly inside the browser offline. If a PDF is image-only (scanned pages with no selectable text), run OCR first or convert it into a `.json` bank using `pdf_to_bank.py` (or add questions via the in-app **Quick Add / Paste MCQ** modal).

## Update v2: Auto-read any PDF / Image (offline OCR)
- `vendor/` folder (PDF.js + Tesseract OCR + English/Hindi data) **zaroor upload karo** - isse scanned PDF aur photos bina internet ke OCR hote hain.
- Supported: text PDF, scanned PDF, `.jpg/.png/.webp` image, `.json`, `.txt`. Options `(a) a) A. (1) 1. (क)` aur answer key / `Ans: b` auto detect hote hain. 2-column pages, Hindi + English, header/footer (repeat hone wali lines) sambhal liye jate hain.
- OCR slow hota hai: scanned PDF me ~10-20 sec per page (English+Hindi mode me 2 pass chalte hain). Ek baar import ke baad bank browser me save rehta hai.
- **Answer key OCR se padhi jati hai, isliye 100% sahi nahi hoti.** Jis question ka answer nahi mila wo "?" dikhta hai. Library me 🔑 button se key dekho/sudharo (format `1-C 2-B ...`, har set alag line me).
- OCR ke liye site `https://` (GitHub Pages) ya local server par kholo; `file://` par sirf text PDF chalega.
- Update ke baad ek baar Ctrl+Shift+R (hard refresh) karo - purana service worker cache hat jayega.
