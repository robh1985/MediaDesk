// Book Manager: the conversion settings. Comics and manga use Kindle Comic Converter's options (the same
// ones kcc-cloud shows), grouped the way people look for them; other eBooks use a few of Calibre's.
// Each form is built from a list of fields, and gives read() / set() for presets and jobs.

import { h, clear } from '../../ui.js';

const KCC_DEFAULTS = {
  profile: 'KPW5', format: 'epub', customWidth: 0, customHeight: 0, manga: false, webtoon: false, hq: false, twoPanel: false,
  splitter: 0, noRotate: false, rotateRight: false, rotateFirst: false, spreadShift: false, onePageLandscape: false,
  cropping: 2, croppingPower: 1, preserveMargin: 0, croppingMinimum: 0, interPanelCrop: 0, smartCoverCrop: false, coverFill: false,
  borders: 'auto', upscale: false, stretch: false, noProcessing: false, gamma: 0, autoLevel: false, noAutoContrast: false, colorAutoContrast: false,
  forceColor: false, eraseRainbow: false, image: 'jpeg', jpegQuality: 0, forcePngRgb: false, maximizeStrips: false, pdfWidth: false,
  targetSize: 0, batchSplit: 0, title: '', author: '', language: '', keepComicInfo: false, metadataTitle: 0,
};
const CALIBRE_DEFAULTS = {
  format: 'epub', profile: 'default', fontSize: 0, lineHeight: 0, margin: '', smarten: false, unsmarten: false, removeSpacing: false, heuristics: false,
  embedFonts: false, noInlineToc: false, removeFirstImage: false, paper: '', pdfPageNumbers: false,
  title: '', authors: '', series: '', seriesIndex: '', language: '', publisher: '', tags: '',
};
export const defaultsFor = (kind) => ({ ...(kind === 'calibre' ? CALIBRE_DEFAULTS : KCC_DEFAULTS) });

const COLOR_PROFILES = new Set(['KCS', 'KSCS', 'KoCC', 'KoLC']);
const isKindle = (st, id) => st.profiles.find((p) => p.id === id)?.group === 'Kindle';
const isKobo = (st, id) => st.profiles.find((p) => p.id === id)?.group === 'Kobo';

// The output formats for a device, with what each needs.
function comicFormats(st, profile) {
  const t = st.tools;
  const k = isKindle(st, profile);
  return [
    ['epub', 'EPUB', true, k ? 'Best for Send to Kindle and most readers' : 'Most readers'],
    ...(k ? [['epub-split', 'EPUB, split into files under 200 MB', true, 'Amazon’s limit for Send to Kindle by the web page or app']] : []),
    ...(isKobo(st, profile) ? [['kepub', 'KEPUB (Kobo)', true, 'Kobo’s own format: faster page turns']] : []),
    ['cbz', 'CBZ (comic archive)', true, 'Comic reader apps'],
    ['pdf', 'PDF', true, ''],
    ...(k ? [
      ['azw3', 'AZW3 (Kindle)', t.kindlegen || t.calibre, t.kindlegen ? 'Made by KindleGen' : t.calibre ? 'Made by Calibre from KCC’s EPUB (KindleGen isn’t installed)' : 'Needs KindleGen or Calibre on the server'],
      ['mobi', 'MOBI (older Kindles)', t.kindlegen || t.calibre, t.kindlegen ? 'Made by KindleGen' : t.calibre ? 'Made by Calibre (KindleGen isn’t installed)' : 'Needs KindleGen or Calibre on the server'],
      ['kfx', 'KFX (newest Kindles)', t.kfx, t.kfx ? 'Made by Calibre’s KFX Output plugin' : 'Needs Calibre’s KFX Output plugin and Kindle Previewer on the server'],
    ] : []),
  ];
}
function bookFormats(st) {
  return [['epub', 'EPUB', true], ['azw3', 'AZW3 (Kindle)', true], ['mobi', 'MOBI (older Kindles)', true], ['pdf', 'PDF', true], ['docx', 'Word (DOCX)', true], ['fb2', 'FictionBook (FB2)', true], ['rtf', 'RTF', true], ['txt', 'Plain text', true], ['kfx', 'KFX (newest Kindles)', st.tools.kfx]];
}

// The fields of each form. show(o) hides fields that don't apply; help is shown under them.
function kccFields(st) {
  const profiles = st.profiles;
  const groups = ['Kindle', 'Kobo', 'reMarkable', 'Other'];
  return [
    { group: 'main', key: 'profile', label: 'Device', type: 'select', options: () => groups.map((g) => [g, profiles.filter((p) => p.group === g).map((p) => [p.id, p.w ? `${p.name} (${p.w}×${p.h})` : p.name])]) },
    { group: 'main', key: 'format', label: 'Make', type: 'select', options: (o) => comicFormats(st, o.profile).map(([v, l, ok]) => [v, ok ? l : `${l} (not available)`, !ok]), help: (o) => comicFormats(st, o.profile).find((f) => f[0] === o.format)?.[3] || '' },
    { group: 'main', key: 'customWidth', label: 'Screen width (pixels)', type: 'number', min: 100, max: 6000, show: (o) => o.profile === 'OTHER', help: () => 'Your tablet, phone or computer screen, held upright.' },
    { group: 'main', key: 'customHeight', label: 'Screen height (pixels)', type: 'number', min: 100, max: 8000, show: (o) => o.profile === 'OTHER' },
    { group: 'main', key: 'manga', label: 'Manga (read right to left)', type: 'check', help: () => 'Pages turn the other way and spreads are split right half first.' },
    { group: 'main', key: 'webtoon', label: 'Webtoon (one long vertical strip)', type: 'check', help: (o) => (o.webtoon ? 'Long strips are cut into screen-sized pages. Manga, upscaling and HQ are turned off.' : '') },
    { group: 'Spreads (two-page pictures)', key: 'splitter', label: 'Wide pages', type: 'select', options: () => [[0, 'Split into two pages'], [1, 'Rotate to fit the screen'], [2, 'Both: rotated, then split']] },
    { group: 'Spreads (two-page pictures)', key: 'noRotate', label: 'Don’t rotate spreads', type: 'check', show: (o) => o.splitter !== 0 },
    { group: 'Spreads (two-page pictures)', key: 'rotateRight', label: 'Rotate the other way', type: 'check', show: (o) => o.splitter !== 0 },
    { group: 'Spreads (two-page pictures)', key: 'rotateFirst', label: 'Put the rotated page first', type: 'check', show: (o) => o.splitter === 2 },
    { group: 'Spreads (two-page pictures)', key: 'spreadShift', label: 'Shift the first page (lines spreads up in landscape)', type: 'check' },
    { group: 'Spreads (two-page pictures)', key: 'onePageLandscape', label: 'One centred page in landscape', type: 'check' },
    { group: 'Cropping', key: 'cropping', label: 'Crop', type: 'select', options: () => [[0, 'Nothing'], [1, 'Margins'], [2, 'Margins and page numbers']] },
    { group: 'Cropping', key: 'croppingPower', label: 'How hard to crop', type: 'range', min: 0, max: 3, step: 0.1, show: (o) => o.cropping > 0, fmt: (v) => `${Number(v).toFixed(1)}×` },
    { group: 'Cropping', key: 'preserveMargin', label: 'Keep this much margin (%)', type: 'number', min: 0, max: 50, show: (o) => o.cropping > 0 },
    { group: 'Cropping', key: 'croppingMinimum', label: 'Smallest area to keep (0–1)', type: 'number', min: 0, max: 1, step: 0.05, show: (o) => o.cropping > 0 },
    { group: 'Cropping', key: 'interPanelCrop', label: 'Empty space between panels', type: 'select', options: () => [[0, 'Leave it'], [1, 'Crop it across'], [2, 'Crop it across and down']] },
    { group: 'Cropping', key: 'smartCoverCrop', label: 'Find the front cover in a wide cover picture', type: 'check' },
    { group: 'Cropping', key: 'coverFill', label: 'Crop the cover to fill the screen', type: 'check' },
    { group: 'Pictures', key: 'upscale', label: 'Enlarge small pages to the screen size', type: 'check' },
    { group: 'Pictures', key: 'stretch', label: 'Stretch pages to fill the screen (no borders)', type: 'check' },
    { group: 'Pictures', key: 'hq', label: 'High quality zoom (Panel View)', type: 'check', show: (o) => isKindle(st, o.profile) },
    { group: 'Pictures', key: 'twoPanel', label: 'Two panels, not four, in Panel View', type: 'check', show: (o) => isKindle(st, o.profile) },
    { group: 'Pictures', key: 'borders', label: 'Borders', type: 'select', options: () => [['auto', 'Match the page'], ['black', 'Black'], ['white', 'White']] },
    { group: 'Pictures', key: 'forceColor', label: 'Keep colour (don’t make pages grey)', type: 'check', help: (o) => (COLOR_PROFILES.has(o.profile) && !o.forceColor ? 'This device has a colour screen: tick this to keep colour.' : '') },
    { group: 'Pictures', key: 'eraseRainbow', label: 'Reduce rainbow patterns on colour e-ink', type: 'check', show: (o) => COLOR_PROFILES.has(o.profile) },
    { group: 'Pictures', key: 'gamma', label: 'Gamma (0 is automatic)', type: 'range', min: 0, max: 3, step: 0.05, fmt: (v) => (Number(v) ? Number(v).toFixed(2) : 'Auto') },
    { group: 'Pictures', key: 'autoLevel', label: 'Auto levels (deeper blacks)', type: 'check' },
    { group: 'Pictures', key: 'noAutoContrast', label: 'No automatic contrast', type: 'check' },
    { group: 'Pictures', key: 'colorAutoContrast', label: 'Automatic contrast on colour pages too', type: 'check' },
    { group: 'Pictures', key: 'image', label: 'Picture files', type: 'select', options: () => [['jpeg', 'JPEG'], ['mozjpeg', 'JPEG (smaller, mozJPEG)'], ['png', 'PNG for black-and-white pages'], ['webp', 'WebP (not for Kindle books)']] },
    { group: 'Pictures', key: 'jpegQuality', label: 'JPEG quality (0 is the device’s default)', type: 'number', min: 0, max: 95, show: (o) => o.image !== 'png' },
    { group: 'Pictures', key: 'forcePngRgb', label: 'Save colour pages as PNG', type: 'check' },
    { group: 'Pictures', key: 'maximizeStrips', label: 'Turn 1×4 strips into 2×2', type: 'check' },
    { group: 'Pictures', key: 'pdfWidth', label: 'Draw vector PDFs to the screen width', type: 'check' },
    { group: 'Pictures', key: 'noProcessing', label: 'Don’t change the pictures at all', type: 'check', help: (o) => (o.noProcessing ? 'Only repacks the pages: every other picture setting is ignored.' : '') },
    { group: 'Device size', key: 'customWidth', label: 'Screen width (0 uses the device’s)', type: 'number', min: 0, max: 6000, show: (o) => o.profile !== 'OTHER' },
    { group: 'Device size', key: 'customHeight', label: 'Screen height (0 uses the device’s)', type: 'number', min: 0, max: 8000, show: (o) => o.profile !== 'OTHER' },
    { group: 'Book', key: 'title', label: 'Title', type: 'text', placeholder: 'The file’s name' },
    { group: 'Book', key: 'author', label: 'Author', type: 'text', placeholder: 'From Books, if it knows' },
    { group: 'Book', key: 'language', label: 'Language', type: 'text', placeholder: 'en-US' },
    { group: 'Book', key: 'metadataTitle', label: 'Use ComicInfo.xml for the title', type: 'select', options: () => [[0, 'No'], [1, 'Series and title'], [2, 'Title only']] },
    { group: 'Book', key: 'keepComicInfo', label: 'Keep the comic’s ComicInfo.xml', type: 'check' },
    { group: 'Size', key: 'targetSize', label: 'Largest file (MB, 0 for no limit)', type: 'number', min: 0, max: 4000, help: () => 'Send to Kindle email takes up to 50 MB: use 45.' },
    { group: 'Size', key: 'batchSplit', label: 'Split into several books', type: 'select', options: () => [[0, 'Only when over the size limit'], [1, 'Automatically'], [2, 'One book per folder or chapter']] },
  ];
}
function calibreFields(st) {
  return [
    { group: 'main', key: 'format', label: 'Make', type: 'select', options: () => bookFormats(st).map(([v, l, ok]) => [v, ok ? l : `${l} (needs the KFX Output plugin)`, !ok]) },
    { group: 'main', key: 'profile', label: 'Made for', type: 'select', options: () => [['default', 'Any device'], ['kindle_pw3', 'Kindle Paperwhite 3 and later'], ['kindle_oasis', 'Kindle Oasis'], ['kindle_scribe', 'Kindle Scribe'], ['kindle_pw', 'Kindle Paperwhite 1/2'], ['kindle_voyage', 'Kindle Voyage'], ['kindle', 'Older Kindles'], ['kindle_fire', 'Kindle Fire'], ['kobo', 'Kobo'], ['generic_eink', 'E-ink reader'], ['generic_eink_hd', 'E-ink reader (HD)'], ['generic_eink_large', 'Large e-ink reader'], ['tablet', 'Tablet'], ['ipad3', 'iPad'], ['nook', 'Nook'], ['sony', 'Sony Reader']] },
    { group: 'Text and layout', key: 'fontSize', label: 'Text size (pt, 0 leaves it)', type: 'number', min: 0, max: 40, step: 0.5 },
    { group: 'Text and layout', key: 'lineHeight', label: 'Smallest line height (pt, 0 leaves it)', type: 'number', min: 0, max: 40, step: 0.5 },
    { group: 'Text and layout', key: 'margin', label: 'Page margins (pt, blank leaves them)', type: 'number', min: 0, max: 200 },
    { group: 'Text and layout', key: 'removeSpacing', label: 'Remove the space between paragraphs', type: 'check' },
    { group: 'Text and layout', key: 'smarten', label: 'Curly quotes and proper dashes', type: 'check' },
    { group: 'Text and layout', key: 'unsmarten', label: 'Straight quotes', type: 'check' },
    { group: 'Text and layout', key: 'heuristics', label: 'Tidy badly made books (heuristics)', type: 'check' },
    { group: 'Text and layout', key: 'embedFonts', label: 'Embed every font', type: 'check', show: (o) => ['epub', 'azw3'].includes(o.format) },
    { group: 'Text and layout', key: 'noInlineToc', label: 'No contents page at the end', type: 'check', show: (o) => ['azw3', 'mobi'].includes(o.format) },
    { group: 'Text and layout', key: 'removeFirstImage', label: 'Remove the first picture (a duplicate cover)', type: 'check' },
    { group: 'Text and layout', key: 'paper', label: 'Paper size', type: 'select', options: () => [['', 'Calibre’s default'], ['a4', 'A4'], ['a5', 'A5'], ['a6', 'A6'], ['letter', 'Letter'], ['legal', 'Legal'], ['b5', 'B5']], show: (o) => o.format === 'pdf' },
    { group: 'Text and layout', key: 'pdfPageNumbers', label: 'Page numbers', type: 'check', show: (o) => o.format === 'pdf' },
    { group: 'Book details', key: 'title', label: 'Title', type: 'text', placeholder: 'Leave blank to keep' },
    { group: 'Book details', key: 'authors', label: 'Authors (comma between)', type: 'text', placeholder: 'Leave blank to keep' },
    { group: 'Book details', key: 'series', label: 'Series', type: 'text' },
    { group: 'Book details', key: 'seriesIndex', label: 'Number in the series', type: 'text' },
    { group: 'Book details', key: 'publisher', label: 'Publisher', type: 'text' },
    { group: 'Book details', key: 'language', label: 'Language', type: 'text', placeholder: 'en' },
    { group: 'Book details', key: 'tags', label: 'Tags (comma between)', type: 'text' },
  ];
}

// A form for one engine. onChange(o) runs after every change.
export function optionsForm(kind, st, initial = {}, onChange = () => {}) {
  const fields = kind === 'calibre' ? calibreFields(st) : kccFields(st);
  let o = { ...defaultsFor(kind), ...initial };
  const el = h('div', { class: 'bm-opts' });
  const openGroups = new Set();
  const isNum = (f) => f.type === 'number' || f.type === 'range' || (f.type === 'select' && typeof defaultsFor(kind)[f.key] === 'number');
  function control(f) {
    const v = o[f.key];
    let input;
    const set = (val) => { o[f.key] = isNum(f) ? (val === '' && f.key === 'margin' ? '' : Number(val)) : val; fix(); onChange(read()); draw(); };
    if (f.type === 'check') input = h('input', { type: 'checkbox', checked: Boolean(v), onchange: (e) => set(e.target.checked) });
    else if (f.type === 'select') {
      const opts = f.options(o);
      const opt = ([val, label, disabled]) => h('option', { value: val, selected: String(val) === String(v), disabled: Boolean(disabled) }, label);
      input = h('select', { class: 'input', onchange: (e) => set(e.target.value) }, opts.map((x) => (Array.isArray(x[1]) ? h('optgroup', { label: x[0] }, x[1].map(opt)) : opt(x))));
    } else if (f.type === 'range') {
      const out = h('span', { class: 'bm-range-val' }, f.fmt ? f.fmt(v) : String(v));
      input = h('span', { class: 'bm-range' }, h('input', { type: 'range', min: f.min, max: f.max, step: f.step || 1, value: v, oninput: (e) => { out.textContent = f.fmt ? f.fmt(e.target.value) : e.target.value; }, onchange: (e) => set(e.target.value) }), out);
    } else input = h('input', { class: 'input', type: f.type === 'number' ? 'number' : 'text', min: f.min, max: f.max, step: f.step, value: v ?? '', placeholder: f.placeholder || '', onchange: (e) => set(e.target.value) });
    const help = f.help?.(o);
    if (f.type === 'check') return h('div', { class: 'bm-field bm-field-check' }, h('label', { class: 'check' }, input, f.label), help ? h('div', { class: 'muted small' }, help) : null);
    return h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, f.label), input, help ? h('span', { class: 'muted small' }, help) : null);
  }
  // Keeps choices that go together consistent (the format a device can't take, and so on).
  function fix() {
    if (kind === 'calibre') return;
    const formats = comicFormats(st, o.profile);
    if (!formats.some(([v, , ok]) => v === o.format && ok)) o.format = 'epub';
    if (o.webtoon) { o.manga = false; o.upscale = false; o.hq = false; }
    // "Other" needs a screen size (KCC has none for it).
    if (o.profile === 'OTHER' && !o.customWidth && !o.customHeight) { o.customWidth = 1536; o.customHeight = 2048; }
  }
  function draw() {
    const main = fields.filter((f) => f.group === 'main' && (!f.show || f.show(o)));
    const groups = [...new Set(fields.filter((f) => f.group !== 'main').map((f) => f.group))];
    clear(el, h('div', { class: 'bm-opts-main' }, main.map(control)),
      groups.map((g) => {
        const shown = fields.filter((f) => f.group === g && (!f.show || f.show(o)));
        const changed = shown.filter((f) => String(o[f.key] ?? '') !== String(defaultsFor(kind)[f.key] ?? '')).length;
        const d = h('details', { class: 'bm-group', open: openGroups.has(g) }, h('summary', {}, g, changed ? h('span', { class: 'badge badge-info' }, `${changed} changed`) : null), h('div', { class: 'bm-group-body' }, shown.map(control)));
        d.addEventListener('toggle', () => { if (d.open) openGroups.add(g); else openGroups.delete(g); });
        return d;
      }));
  }
  const read = () => ({ ...o });
  fix();
  draw();
  return { el, read, set: (next) => { o = { ...defaultsFor(kind), ...next }; fix(); draw(); onChange(read()); }, patch: (p) => { o = { ...o, ...p }; fix(); draw(); onChange(read()); } };
}

// A one-line summary of options, for job cards and presets.
export function summary(kind, o, st) {
  if (kind === 'calibre') return `${String(o.format || 'epub').toUpperCase()}${o.profile && o.profile !== 'default' ? ` · ${o.profile}` : ''}`;
  const p = st?.profiles.find((x) => x.id === o.profile);
  return [p?.name || o.profile, String(o.format || '').toUpperCase(), o.manga ? 'manga' : '', o.webtoon ? 'webtoon' : ''].filter(Boolean).join(' · ');
}
