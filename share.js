'use strict';

/* ================= Rezepte teilen ================= */
// Zwei Formate:
// - PDF zum Ansehen und Drucken (erstellt mit jsPDF, liegt in vendor/)
// - Shopit-Datei (.txt mit JSON), die andere Shopit-Nutzer importieren können.
//   .txt, weil Chrome auf Android nur bestimmte Dateitypen teilen darf.

const SHOPIT_RECIPE_FORMAT = 'shopit-recipe';
let jspdfPromise = null;

function loadJsPdf() {
  if (window.jspdf) return Promise.resolve(window.jspdf);
  if (!jspdfPromise) {
    jspdfPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('vendor/jspdf.umd.min.js', document.baseURI).href;
      s.onload = () => resolve(window.jspdf);
      s.onerror = () => { jspdfPromise = null; reject(new Error('PDF-Werkzeug konnte nicht geladen werden')); };
      document.head.appendChild(s);
    });
  }
  return jspdfPromise;
}

function fileSlug(name) {
  return String(name || 'Rezept')
    .replace(/[äÄ]/g, 'ae').replace(/[öÖ]/g, 'oe').replace(/[üÜ]/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
    .slice(0, 60) || 'Rezept';
}

// Datei teilen (Android/iPhone) oder, wo das nicht geht, herunterladen
async function shareOrDownload(file, title) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'aborted';
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'downloaded';
}

/* ---------- Shopit-Datei ---------- */

function recipeToShopitFile(r) {
  const cats = {};
  r.ingredients.forEach((i) => { const c = state.learned[norm(i.name)]; if (c) cats[i.name] = c; });
  const data = {
    format: SHOPIT_RECIPE_FORMAT,
    version: 1,
    recipe: {
      name: r.name,
      course: r.course || 'main',
      duration: r.duration ?? null,
      ingredients: r.ingredients.map((i) => ({ name: i.name, qty: i.qty || '', optional: !!i.optional })),
      steps: (r.steps || []).map((st) => ({ title: st.title || '', text: st.text || '' })),
      tip: r.tip || '',
      source: r.source || '',
    },
    categories: cats,
  };
  return new File([JSON.stringify(data, null, 1)], `Rezept-${fileSlug(r.name)}.shopit.txt`, { type: 'text/plain' });
}

// Gibt ein Rezept zum Prüfen im Editor zurück, oder null, wenn der Text keine Shopit-Datei ist
function parseShopitRecipe(text) {
  let data;
  try { data = JSON.parse(String(text || '').trim()); } catch (e) { return null; }
  if (!data || data.format !== SHOPIT_RECIPE_FORMAT || !data.recipe) return null;
  const r = data.recipe;
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const recipe = {
    name: str(r.name).slice(0, 120) || 'Importiertes Rezept',
    course: COURSES.some((c) => c.id === r.course) ? r.course : guessCourse(str(r.name)),
    duration: Number.isFinite(+r.duration) && r.duration !== null && r.duration !== '' ? Math.max(0, Math.round(+r.duration)) : null,
    ingredients: (Array.isArray(r.ingredients) ? r.ingredients : [])
      .map((i) => ({ name: str(i && i.name), qty: str(i && i.qty), optional: !!(i && i.optional) }))
      .filter((i) => i.name),
    steps: (Array.isArray(r.steps) ? r.steps : [])
      .map((st) => ({ title: str(st && st.title), text: str(st && st.text) }))
      .filter((st) => st.title || st.text),
    tip: str(r.tip),
    source: /^https?:\/\//i.test(str(r.source)) ? str(r.source) : '',
  };
  // Kategorien der Zutaten übernehmen, wenn es sie hier auch gibt und noch nichts festgelegt ist
  const cats = data.categories && typeof data.categories === 'object' ? data.categories : {};
  for (const [name, cat] of Object.entries(cats)) {
    if (typeof cat === 'string' && catById(cat) && !state.learned[norm(name)]) state.learned[norm(name)] = cat;
  }
  return recipe;
}

async function shareRecipeFile(r) {
  const res = await shareOrDownload(recipeToShopitFile(r), r.name);
  if (res === 'downloaded') toast('Datei wurde heruntergeladen (Ordner „Downloads“)');
}

/* ---------- PDF ---------- */

// Die Standardschrift im PDF kennt keine Emojis und Sonderzeichen außerhalb
// von Westeuropa; die werden ersetzt bzw. entfernt.
function pdfText(s) {
  return String(s || '')
    .replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"')
    .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/ /g, ' ')
    .replace(/⅓/g, '1/3').replace(/⅔/g, '2/3').replace(/⅛/g, '1/8')
    .replace(/[^ -~ -ÿ€]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function buildRecipePdf(r) {
  const { jsPDF } = await loadJsPdf();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210;
  const M = 18; // Rand
  const maxY = 297 - 18;
  const green = [31, 138, 91];
  let y = M;

  const ensure = (h) => { if (y + h > maxY) { doc.addPage(); y = M; } };
  const para = (text, { size = 11, x = M, width = W - 2 * M, gap = 1.5, style = 'normal', color = [30, 30, 30] } = {}) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lh = size * 0.42;
    const lines = doc.splitTextToSize(pdfText(text), width);
    lines.forEach((line) => { ensure(lh); doc.text(line, x, y + lh * 0.8); y += lh; });
    y += gap;
    return lines.length;
  };
  const heading = (text) => {
    ensure(16);
    y += 3;
    para(text, { size: 14, style: 'bold', color: green, gap: 2 });
  };

  para(r.name, { size: 22, style: 'bold', gap: 2 });
  const meta = [courseById(r.course).name, r.duration ? `${r.duration} Minuten` : '', `${r.ingredients.length} Zutaten`].filter(Boolean).join('  ·  ');
  para(meta, { size: 10, color: [110, 110, 110], gap: 3 });
  doc.setDrawColor(...green);
  doc.setLineWidth(0.6);
  doc.line(M, y, W - M, y);
  y += 4;

  heading('Zutaten');
  const qtyW = 34;
  r.ingredients.forEach((i) => {
    const before = y;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(30, 30, 30);
    const qtyLines = doc.splitTextToSize(pdfText(i.qty), qtyW - 3);
    ensure(5);
    const startY = y;
    qtyLines.forEach((line, n) => doc.text(line, M, startY + 4.6 * 0.8 + n * 4.6));
    y = startY;
    para(`${i.name}${i.optional ? ' (optional)' : ''}`, { x: M + qtyW, width: W - 2 * M - qtyW, gap: 0.8 });
    y = Math.max(y, before + qtyLines.length * 4.6 + 0.8);
  });

  const steps = r.steps || [];
  if (steps.length) {
    heading('Zubereitung');
    steps.forEach((st, n) => {
      ensure(10);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(...green);
      doc.text(`${n + 1}.`, M, y + 4.6 * 0.8);
      if (st.title) para(st.title, { x: M + 8, width: W - 2 * M - 8, style: 'bold', gap: 0.5 });
      if (st.text) para(st.text, { x: M + 8, width: W - 2 * M - 8, gap: 2.5 });
    });
  }
  if (r.tip) {
    heading('Tipp');
    para(r.tip);
  }
  if (r.source) {
    y += 2;
    para(`Quelle: ${r.source}`, { size: 9, color: [110, 110, 110] });
  }
  // Fußzeile auf jeder Seite
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(150, 150, 150);
    doc.text(`Erstellt mit Shopit${pages > 1 ? `  ·  Seite ${p} von ${pages}` : ''}`, W / 2, 297 - 9, { align: 'center' });
  }
  doc.setProperties({ title: pdfText(r.name), creator: 'Shopit' });
  return new File([doc.output('blob')], `${fileSlug(r.name)}.pdf`, { type: 'application/pdf' });
}

async function shareRecipePdf(r) {
  const file = await buildRecipePdf(r);
  const res = await shareOrDownload(file, r.name);
  if (res === 'downloaded') toast('PDF wurde heruntergeladen (Ordner „Downloads“)');
}

function openShareSheet(r) {
  openDialog(`
    <h3>„${esc(r.name)}“ teilen</h3>
    <button class="btn ghost wide share-opt" data-pdf><b>📄 Als PDF</b><span>Zum Ansehen, Verschicken oder Ausdrucken</span></button>
    <button class="btn ghost wide share-opt" data-file><b>🍲 Als Shopit-Datei</b><span>Andere Shopit-Nutzer können das Rezept damit importieren</span></button>
    <p class="import-status muted" hidden></p>
    <div class="btn-row"><button class="btn ghost" data-x>Schließen</button></div>`, (box, done) => {
    const status = $('.import-status', box);
    loadJsPdf().catch(() => {}); // vorladen, damit das Teilen danach schnell geht
    $('[data-x]', box).onclick = () => done(null);
    $('[data-file]', box).onclick = async () => { done(true); await shareRecipeFile(r); };
    $('[data-pdf]', box).onclick = async () => {
      status.hidden = false;
      status.textContent = '⏳ PDF wird erstellt …';
      try {
        await shareRecipePdf(r);
        done(true);
      } catch (e) {
        status.textContent = 'Das PDF konnte nicht erstellt werden. Prüfe die Internetverbindung und versuch es nochmal.';
      }
    };
  });
}
