// Book Manager → Edit details: a book's title, authors, series, cover and more, written into the file
// itself (Calibre's ebook-meta for EPUB, Kindle, PDF, Word and others; ComicInfo.xml for CBZ comics).
// The result is a job like any other: replace the library's copy, save a new copy, or download it.

import { h, clear, toast, toastError } from '../../ui.js';
import { appIcon } from '../../icons.js';
import { I, api, extOf, uploadFile, pickFromBooks, pickFromFiles, pickFromDevice, librarySource, deliverForm, coverUrl } from './shared.js';

const META = new Set(['epub', 'azw3', 'mobi', 'azw', 'prc', 'pdf', 'docx', 'fb2', 'rtf', 'odt', 'cbz', 'zip']);

export function detailsView(app) {
  const st = app.st;
  let book = null;
  let cover = null; // { id, url } of an uploaded picture
  const el = h('div', { class: 'bm-view' });
  const pickRow = h('div', { class: 'bm-add' },
    h('button', { class: 'btn btn-sm', onclick: async () => { const [b] = await pickFromBooks({ multi: false, title: 'Edit the details of…', filter: (x) => META.has(extOf(x.path)) }); if (b) setBook(librarySource(b)); } }, h('span', { html: I.books }), 'From Books'),
    st.files ? h('button', { class: 'btn btn-sm', onclick: async () => { const it = await pickFromFiles({ title: 'Edit the details of…', accept: (n) => META.has(extOf(n)) }); if (it) setBook(it); } }, h('span', { html: I.folder }), 'From Files') : null,
    h('button', { class: 'btn btn-sm', onclick: async () => {
      const [f] = await pickFromDevice({ multiple: false });
      if (!f) return;
      try { const r = await uploadFile(f); setBook({ source: { type: 'upload', id: r.id }, name: r.name, label: r.name.replace(/\.[^.]+$/, ''), author: '' }); } catch (err) { toastError(err, 'Not uploaded'); }
    } }, h('span', { html: I.upload }), 'From this device'));
  const formHost = h('div', {});
  el.append(h('div', { class: 'bm-head' }, h('h2', {}, 'Edit details'), h('p', { class: 'muted small' }, 'Change a book’s title, authors, series, cover and description inside the file, so every reader and device sees them. For comics (CBZ) they go in ComicInfo.xml.')),
    h('section', { class: 'bm-card' }, h('div', { class: 'bm-card-head' }, h('h3', {}, 'Book'), pickRow), formHost));

  function field(label, input, wide = false) { return h('label', { class: `bm-field ${wide ? 'wide' : ''}` }, h('span', { class: 'bm-field-label' }, label), input); }
  function setBook(it) {
    const ext = extOf(it.name);
    if (!META.has(ext)) { toast('The details can’t be written into this kind of file', { body: 'EPUB, Kindle (AZW3, MOBI), PDF, Word, FB2, RTF, ODT and CBZ comics can be edited.', type: 'error' }); return; }
    if (ext !== 'cbz' && ext !== 'zip' && !st.tools.ebookMeta && !st.mock) toast('Calibre isn’t installed on the server', { body: 'It’s needed to write details into this kind of book.', type: 'error' });
    book = it;
    cover = null;
    draw();
  }
  function draw() {
    if (!book) { clear(formHost, h('div', { class: 'bm-empty-drop' }, h('span', { html: I.details }), h('span', {}, 'Choose a book to edit.'))); return; }
    const b = book.book || {};
    const comic = ['cbz', 'zip'].includes(extOf(book.name));
    const f = {
      title: h('input', { class: 'input', value: b.title || book.label || '' }),
      authors: h('input', { class: 'input', value: (b.authors?.length ? b.authors.join(', ') : b.author) || '' }),
      series: h('input', { class: 'input', value: b.series?.[0]?.name || '' }),
      seriesIndex: h('input', { class: 'input', value: b.series?.[0]?.seq || '', inputmode: 'decimal' }),
      publisher: h('input', { class: 'input', value: b.publisher || '' }),
      year: h('input', { class: 'input', value: b.year || '', inputmode: 'numeric', maxlength: 4 }),
      language: h('input', { class: 'input', value: b.language || '', placeholder: 'en' }),
      tags: h('input', { class: 'input', value: [...(b.genres || []), ...(b.tags || [])].join(', ') }),
      isbn: h('input', { class: 'input', value: b.isbn || '' }),
      description: h('textarea', { class: 'input bm-textarea', rows: 5 }, b.description || ''),
      manga: h('select', { class: 'input' }, [['', 'Not set'], ['No', 'No'], ['Yes', 'Yes'], ['YesAndRightToLeft', 'Yes, read right to left']].map(([v, l]) => h('option', { value: v }, l))),
    };
    const preview = h('div', { class: 'bm-cover' }, book.source.type === 'library' && b.cover ? h('img', { src: coverUrl(b), alt: '' }) : h('span', { class: 'muted small' }, 'Cover'));
    const coverBtn = h('button', { class: 'btn btn-sm', onclick: async () => {
      const [file] = await pickFromDevice({ multiple: false, accept: 'image/jpeg,image/png,image/webp' });
      if (!file) return;
      try {
        const r = await uploadFile(file);
        cover = { id: r.id };
        clear(preview, h('img', { src: URL.createObjectURL(file), alt: '' }));
      } catch (err) { toastError(err, 'The picture wasn’t uploaded'); }
    } }, h('span', { html: I.upload }), 'New cover…');
    const deliver = deliverForm(st, { kindle: true, replace: book.source.type === 'library', files: true });
    const save = h('button', { class: 'btn btn-primary btn-lg' }, h('span', { html: I.check }), 'Save the details');
    save.onclick = async () => {
      save.disabled = true;
      const options = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.value]));
      if (!comic) delete options.manga;
      if (cover) options.cover = cover.id;
      try {
        await api('jobs', { method: 'POST', body: { kind: 'meta', sources: [book.source], options, deliver: deliver.read() } });
        toast(`Writing the details into ${book.name}`, { type: 'success', icon: appIcon.bookmanager, timeout: 2500 });
        book = null;
        draw();
        app.show('jobs');
        app.pollJobs(true);
      } catch (err) { toastError(err, 'Not saved'); } finally { save.disabled = false; }
    };
    clear(formHost,
      h('div', { class: 'bm-item' }, h('span', { class: 'bm-fmt' }, extOf(book.name).toUpperCase()), h('span', { class: 'bm-item-name' }, h('b', {}, book.label), h('span', { class: 'muted small' }, [book.name, book.source.type === 'library' ? 'in Books' : book.source.type === 'shared' ? 'in Files' : 'uploaded'].join(' · '))), h('button', { class: 'btn btn-icon btn-ghost btn-sm', title: 'Choose another', html: I.x, onclick: () => { book = null; draw(); } })),
      h('div', { class: 'bm-details' },
        h('div', { class: 'bm-details-cover' }, preview, coverBtn, h('span', { class: 'muted small' }, comic ? 'A new cover becomes the first page.' : 'JPEG or PNG')),
        h('div', { class: 'bm-details-fields' },
          field('Title', f.title, true), field('Authors (comma between)', f.authors, true),
          field('Series', f.series), field('Number', f.seriesIndex),
          field('Publisher', f.publisher), field('Year', f.year),
          field('Language', f.language), comic ? field('Manga', f.manga) : field('ISBN', f.isbn),
          field(comic ? 'Genres (comma between)' : 'Tags (comma between)', f.tags, true),
          field(comic ? 'Summary' : 'Description', f.description, true))),
      h('h4', {}, 'When it’s done'), deliver.el,
      h('div', { class: 'bm-go' }, save));
  }
  draw();
  return { el, setBook };
}
