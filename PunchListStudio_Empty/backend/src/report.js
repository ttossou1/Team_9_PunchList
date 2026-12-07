// PDF report layout (Ilyas' section)
// one section per task, text wraps by real width and everything flows onto
// extra pages when it runs out of room. server.js gathers the data and hands it here.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import sharp from 'sharp';

const W = 612, H = 792, M = 36;        // letter page + margin
const CW = W - M * 2;                  // usable width
const TOP = 44, BOTTOM = 48;           // header band height, footer room
const INK = rgb(.11, .17, .27), MUTED = rgb(.4, .48, .59), LINE = rgb(.8, .84, .89);
const NAVY = rgb(.075, .15, .26), WHITE = rgb(1, 1, 1);
const STATUS_COLOR = {
  'Open': rgb(.85, .47, .1),
  'In Review/Pending': rgb(.2, .42, .8),
  'Closed': rgb(.15, .55, .4),
};
const MAX_PHOTOS = 12;

// helvetica only does basic characters, swap the fancy ones so nothing errors
const clean = s => String(s ?? '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7e\n]/g, ' ');

// split text into lines that fit maxW, breaks super long words too
export function wrap(text, font, size, maxW) {
  const out = [];
  for (const para of clean(text).split(/\r?\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (font.widthOfTextAtSize(w, size) > maxW) {
        let n = w.length;
        while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > maxW) n--;
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      const test = line ? line + ' ' + w : w;
      if (font.widthOfTextAtSize(test, size) <= maxW) line = test;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

// shrink a string with ... until it fits
function fit(text, font, size, maxW) {
  let s = clean(text);
  if (font.widthOfTextAtSize(s, size) <= maxW) return s;
  while (s.length > 1 && font.widthOfTextAtSize(s + '...', size) > maxW) s = s.slice(0, -1);
  return s + '...';
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// photos get rotated by exif + shrunk, otherwise phone pics come out sideways and huge
async function prepPhoto(buf) {
  return sharp(buf, { limitInputPixels: 40_000_000 })
    .rotate().resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 80 }).toBuffer();
}

export async function renderReport({ items, project, loaders, now = new Date() }) {
  const pdf = await PDFDocument.create();
  const reg = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const stamp = now.toISOString().slice(0, 10);
  const pageTask = new Map();   // page -> task, used for the footer
  const sheetCache = new Map(); // sheet page only gets embedded once, even with lots of tasks on it
  let page, y, cur;

  // y is measured down from the top of the page, easier to think about than pdf coords
  const py = v => H - v;
  const txt = (t, x, top, size = 9, font = reg, color = INK) =>
    page.drawText(clean(t), { x, y: py(top) - size, size, font, color });

  function newPage(continued) {
    page = pdf.addPage([W, H]);
    pageTask.set(page, cur);
    page.drawRectangle({ x: 0, y: py(TOP), width: W, height: TOP, color: NAVY });
    txt('PUNCH LIST TASK REPORT', M, 16, 12, bold, WHITE);
    const pn = fit(project, reg, 9, 260);
    txt(pn, W - M - reg.widthOfTextAtSize(pn, 9), 18, 9, reg, WHITE);
    y = TOP + 18;
    if (continued) {
      txt(fit(cur.task.title + '  (continued)', bold, 11, CW), M, y, 11, bold, MUTED);
      y += 22;
    }
  }
  // make sure h points of room are left, otherwise start a continuation page
  const ensure = (h, continued = true) => { if (y + h > H - BOTTOM) newPage(continued); };

  function heading(label) {
    txt(label, M, y, 8, bold, MUTED);
    page.drawLine({ start: { x: M, y: py(y + 12) }, end: { x: W - M, y: py(y + 12) }, thickness: .6, color: LINE });
    y += 18;
  }

  // other tasks on the same sheet page show as small pins on the drawing
  const pinsByPage = new Map();
  for (const it of items) {
    const k = it.task.sheet_id + ':' + (it.task.pin_page || 0);
    if (!pinsByPage.has(k)) pinsByPage.set(k, []);
    pinsByPage.get(k).push(it.task);
  }

  async function sheetPage(task) {
    const k = task.sheet_id + ':' + (task.pin_page || 0);
    if (!sheetCache.has(k)) {
      let ep = null;
      try {
        const { bytes, pages } = await loaders.sheetPdf(task);
        const idx = clamp(task.pin_page || 0, 0, pages - 1);
        const src = await PDFDocument.load(bytes);
        const pg = src.getPage(idx);
        // a blank page has no content stream and pdf-lib only fails later, at save(), which killed the whole
        // report with a 500. Skip those here so the task just shows "Drawing unavailable".
        if (pg.node.Contents()) ep = await pdf.embedPage(pg);
      } catch (e) { ep = null; }
      sheetCache.set(k, ep);
    }
    return sheetCache.get(k);
  }

  for (const it of items) {
    cur = it;
    const t = it.task;
    newPage(false);

    // title + status pill
    const pillText = t.status;
    const pillW = bold.widthOfTextAtSize(pillText, 8) + 16;
    const titleLines = wrap(t.title, bold, 16, CW - pillW - 14).slice(0, 3);
    titleLines.forEach((l, i) => txt(l, M, y + i * 20, 16, bold));
    page.drawRectangle({ x: W - M - pillW, y: py(y + 17), width: pillW, height: 17, color: STATUS_COLOR[t.status] || MUTED });
    txt(pillText, W - M - pillW + 8, y + 4.5, 8, bold, WHITE);
    y += titleLines.length * 20 + 2;
    txt('#' + t.id.slice(0, 8).toUpperCase() + '   |   ' + (it.sheetName || '-') + '   |   created ' + String(t.created_at || '').slice(0, 10), M, y, 8, reg, MUTED);
    y += 20;

    // fields in two columns, long values wrap instead of running off
    const fields = [
      ['TYPE', t.type], ['LOCATION', t.location_text || '-'],
      ['PUNCH LIST', it.punchList || '-'], ['ASSIGNEES', it.assignees.join(', ') || '-'],
      ['TAGS', it.tags.join(', ') || '-'], ['WATCHERS', String(t.watchers.length)],
    ];
    const colW = CW / 2, valW = colW - 78;
    for (let i = 0; i < fields.length; i += 2) {
      const pair = fields.slice(i, i + 2);
      const wrapped = pair.map(([, v]) => wrap(v, bold, 9, valW).slice(0, 3));
      const rowH = Math.max(...wrapped.map(w => w.length)) * 12 + 5;
      ensure(rowH);
      pair.forEach(([label], c) => {
        const x = M + c * colW;
        txt(label, x, y + 1, 7.5, reg, MUTED);
        wrapped[c].forEach((l, n) => txt(l, x + 74, y + n * 12, 9, bold));
      });
      y += rowH;
    }
    y += 8;

    // drawing with the pin, scaled to fit, plus a legend
    ensure(330);
    heading('DRAWING / PIN LOCATION');
    const boxH = Math.min(270, H - BOTTOM - y - 30);
    let sp = null;
    try { sp = await sheetPage(t); } catch (e) { sp = null; }
    if (sp) {
      const sc = Math.min(CW / sp.width, boxH / sp.height);
      const w = sp.width * sc, h = sp.height * sc;
      const x0 = M + (CW - w) / 2, top0 = y + (boxH - h) / 2;
      page.drawPage(sp, { x: x0, y: py(top0 + h), width: w, height: h });
      page.drawRectangle({ x: x0, y: py(top0 + h), width: w, height: h, borderColor: LINE, borderWidth: 1 });
      const r = clamp(Math.min(w, h) * .022, 5, 10);   // pin size follows the drawing size
      for (const o of pinsByPage.get(t.sheet_id + ':' + (t.pin_page || 0))) {
        if (o.id === t.id) continue;
        page.drawCircle({ x: x0 + o.pin_x * w, y: py(top0 + o.pin_y * h), size: r * .6, color: STATUS_COLOR[o.status] || MUTED, opacity: .6, borderColor: WHITE, borderWidth: .8 });
      }
      const cx = x0 + t.pin_x * w, cy = py(top0 + t.pin_y * h);
      page.drawCircle({ x: cx, y: cy, size: r + 3, color: WHITE, opacity: .9 });
      page.drawCircle({ x: cx, y: cy, size: r, color: STATUS_COLOR[t.status] || MUTED, borderColor: INK, borderWidth: 1 });
    } else {
      page.drawRectangle({ x: M, y: py(y + 60), width: CW, height: 60, borderColor: LINE, borderWidth: 1 });
      txt('Drawing unavailable', M + 12, y + 24, 10, reg, MUTED);
    }
    y += (sp ? boxH : 60) + 8;

    // legend row
    let lx = M;
    for (const [name, col] of Object.entries(STATUS_COLOR)) {
      page.drawCircle({ x: lx + 4, y: py(y + 4), size: 4, color: col });
      txt(name, lx + 12, y, 8, reg, INK);
      lx += 12 + reg.widthOfTextAtSize(name, 8) + 16;
    }
    txt('Large pin = this task, small pins = other tasks in this report', lx, y, 8, reg, MUTED);
    y += 22;

    // description wraps and flows to the next page if it's long
    ensure(50);
    heading('DESCRIPTION');
    const desc = (t.description || '').trim();
    const lines = desc ? wrap(desc, reg, 9.5, CW) : ['No additional description.'];
    for (const l of lines) {
      if (y + 13 > H - BOTTOM) { newPage(true); heading('DESCRIPTION (CONTINUED)'); }
      txt(l, M, y, 9.5, reg, desc ? INK : MUTED);
      y += 13;
    }
    y += 12;

    // photos in a grid, 3 across
    const photos = it.photos.slice(0, MAX_PHOTOS);
    if (photos.length) {
      ensure(150);
      heading('PHOTOS (' + it.photos.length + (it.photos.length > MAX_PHOTOS ? ', first ' + MAX_PHOTOS + ' shown' : '') + ')');
      const gap = 10, cols = 3, cellW = (CW - gap * (cols - 1)) / cols, imgH = 118, cellH = imgH + 20;
      for (let i = 0; i < photos.length; i++) {
        const col = i % cols;
        if (col === 0 && y + cellH > H - BOTTOM) { newPage(true); heading('PHOTOS (CONTINUED)'); }
        const x = M + col * (cellW + gap);
        page.drawRectangle({ x, y: py(y + imgH), width: cellW, height: imgH, borderColor: LINE, borderWidth: .8 });
        try {
          const img = await pdf.embedJpg(await prepPhoto(await loaders.photo(photos[i])));
          const sc = Math.min((cellW - 8) / img.width, (imgH - 8) / img.height);
          const w = img.width * sc, h = img.height * sc;
          page.drawImage(img, { x: x + (cellW - w) / 2, y: py(y + (imgH + h) / 2), width: w, height: h });
        } catch (e) {
          txt('Photo unavailable', x + 8, y + imgH / 2 - 4, 8, reg, MUTED);
        }
        txt(fit(photos[i].role + '  -  ' + (photos[i].orig_name || ''), reg, 7.5, cellW), x, y + imgH + 5, 7.5, reg, MUTED);
        if (col === cols - 1 || i === photos.length - 1) y += cellH + 4;
      }
    }
  }

  if (!items.length) { cur = { task: { title: '' } }; newPage(false); txt('No tasks match the selected filters.', M, y, 11); }

  // footer with page x of y goes on last, once we know the total
  const all = pdf.getPages();
  all.forEach((p, i) => {
    page = p;
    page.drawLine({ start: { x: M, y: 34 }, end: { x: W - M, y: 34 }, thickness: .6, color: LINE });
    const tk = pageTask.get(p)?.task;
    page.drawText('PunchList Studio  |  Generated ' + stamp, { x: M, y: 22, size: 8, font: reg, color: MUTED });
    if (tk?.id) {
      const mid = 'Task #' + tk.id.slice(0, 8).toUpperCase();
      page.drawText(mid, { x: W / 2 - reg.widthOfTextAtSize(mid, 8) / 2, y: 22, size: 8, font: reg, color: MUTED });
    }
    const pg = 'Page ' + (i + 1) + ' of ' + all.length;
    page.drawText(pg, { x: W - M - reg.widthOfTextAtSize(pg, 8), y: 22, size: 8, font: reg, color: MUTED });
  });
  return Buffer.from(await pdf.save());
}
