// HukumApa: tampilan perpustakaan, unduh paket, direktori, dan pembaca.
// Teks peraturan datang dari SQLite di komputer ini lewat perintah Rust (src-tauri/src/main.rs).
{
  const $ = id => document.getElementById(id);
  /* ---------- Tema tampilan (disimpan di perangkat bila bisa) ---------- */
  const TEMA = ['', 'gelap'];  // tema lain (sepia, biru, hijau) dihapus; pilihan lama jatuh ke Terang
  function pasangTema(t) {
    if (!TEMA.includes(t)) t = '';
    if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
    document.querySelectorAll('.theme-sel').forEach(x => { x.value = t; });
  }
  let temaAwal = '';
  try { temaAwal = localStorage.getItem('hukumapa-tema') || ''; } catch (e) { /* penyimpanan tidak tersedia */ }
  pasangTema(temaAwal);
  function pasangWarna(on) {
    if (on) delete document.documentElement.dataset.warna; else document.documentElement.dataset.warna = 'mati';
    document.querySelectorAll('.warna-chk').forEach(x => { x.checked = on; });
  }
  let warnaAwal = true;
  try { warnaAwal = localStorage.getItem('hukumapa-warna') !== 'mati'; } catch (e) { /* abaikan */ }
  pasangWarna(warnaAwal);
  document.addEventListener('change', e => {
    if (e.target.classList && e.target.classList.contains('warna-chk')) {
      pasangWarna(e.target.checked);
      try { localStorage.setItem('hukumapa-warna', e.target.checked ? 'hidup' : 'mati'); } catch (err) { /* abaikan */ }
    }
  });
  document.addEventListener('change', e => {
    if (!e.target.classList || !e.target.classList.contains('theme-sel')) return;
    pasangTema(e.target.value);
    try { localStorage.setItem('hukumapa-tema', e.target.value); } catch (err) { /* abaikan */ }
  });
  /* ---------- Ukuran huruf dan kontras ---------- */
  // Ukuran memakai pembesaran halaman bawaan jendela, jadi tata letaknya ikut menyesuaikan seperti di peramban.
  const UKURAN = [90, 100, 115, 130, 150, 175];
  const ingatan = (k, v) => { try { if (v === undefined) return localStorage.getItem(k) || ''; localStorage.setItem(k, v); } catch (e) { /* penyimpanan tidak tersedia */ } return ''; };
  let ukuran = 100;
  function pasangUkuran(n) {
    ukuran = UKURAN.includes(n) ? n : 100;
    $('stUkuran').value = ukuran;
    window.__TAURI__.core.invoke('perbesar', { faktor: ukuran / 100 }).catch(() => { document.body.style.zoom = ukuran / 100; });
  }
  function pasangKontras(tinggi) {
    if (tinggi) document.documentElement.dataset.kontras = 'tinggi'; else delete document.documentElement.dataset.kontras;
    $('stKontras').value = tinggi ? 'tinggi' : '';
  }
  pasangUkuran(+ingatan('hukumapa-ukuran') || 100);
  pasangKontras(ingatan('hukumapa-kontras') === 'tinggi');
  const ubahUkuran = n => { pasangUkuran(n); ingatan('hukumapa-ukuran', String(ukuran)); };
  $('stUkuran').addEventListener('change', e => ubahUkuran(+e.target.value));
  $('stKontras').addEventListener('change', e => { pasangKontras(e.target.value === 'tinggi'); ingatan('hukumapa-kontras', e.target.value); });
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const arah = e.key === '+' || e.key === '=' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0;
    if (!arah && e.key !== '0') return;
    e.preventDefault();
    ubahUkuran(arah ? UKURAN[Math.max(0, Math.min(UKURAN.length - 1, UKURAN.indexOf(ukuran) + arah))] : 100);
  });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NAMA = { buku: 'Buku', bab: 'BAB', bagian: 'Bagian', paragraf: 'Paragraf' };

  const { invoke } = window.__TAURI__.core;
  let REG = null;          // peraturan yang sedang dibuka di pembaca
  let PASAL = [];          // daftar datar pasal peraturan itu: {p, path:[{jenis,nomor,judul}], id, teks}
  let pasalEls = [], curSlug = null;
  const REGS = {};         // slug -> Promise<{data, PASAL}>
  /* ---------- Muat data & rute ---------- */
  // #awal (atau kosong) = pilihan jenis dokumen; #putusan-mk dan #putusan-pengadilan = daftar putusan; #beranda = perpustakaan peraturan; #paket = unduh; #direktori[/<id BPK>]; #rincian/<slug atau id BPK> = rincian peraturan dan aturan turunannya; #setelan; #penelitian dan #diskusi (prototipe); #catatan; #kontribusi;
  // #<slug>[/<id>] = pembaca (mis. #kuhp/pasal-3, #uu-1-2026/pvii-1).
  let DAFTAR = [];     // peraturan yang sudah terpasang
  let PUTUSAN = [];    // putusan yang sudah terpasang
  let KAT = { paket: [], peraturan: [], putusan: [] };   // katalog unduhan
  let SUMBER = '', UTAMA = true;
  const terpasang = slug => DAFTAR.find(r => r.slug === slug) || PUTUSAN.find(r => r.slug === slug);
  const diKatalog = slug => KAT.peraturan.find(r => r.slug === slug) || KAT.putusan.find(r => r.slug === slug);
  // Putusan memakai pembaca yang sama dengan peraturan; satuannya butir putusan ("[3.14]"), bukan pasal.
  // Peraturan yang hanya mencabut peraturan lain bukan peraturan pengubah; pasalnya tetap berwarna status.
  const pengubah = () => REG.mengubah && !/ini mencabut/.test(REG.label_mengubah || '');
  const sebut = p => REG.jenis_dokumen || p.lampiran ? p.nomor : 'Pasal ' + p.nomor;
  const kenal = slug => terpasang(slug) || diKatalog(slug);
  function terima(k) {
    // Peraturan yang isinya berganti harus dibaca ulang, bukan dari ingatan.
    for (const s of Object.keys(REGS)) { const a = k.terpasang.find(r => r.slug === s); if (!a || a.sha256 !== terpasang(s)?.sha256) { delete REGS[s]; if (curSlug === s) curSlug = null; } }
    DAFTAR = k.terpasang.filter(r => !r.jenis_dokumen); PUTUSAN = k.terpasang.filter(r => r.jenis_dokumen); KAT = k.katalog; SUMBER = k.sumber; UTAMA = k.sumber_utama;
    // Urutan "Pilihan kami" mengikuti katalog.
    const urut = new Map(KAT.peraturan.map((r, i) => [r.slug, i]));
    DAFTAR.sort((a, b) => (urut.get(a.slug) ?? 1e6) - (urut.get(b.slug) ?? 1e6));
    $('versiApl').textContent = k.versi;
    catatBaru();
    renderAwal(); renderPutusan(); renderRegs(); renderPaket(); renderSetelan(); renderKabar();
  }
  /* Kabar pembaruan: aplikasi memeriksa katalog saat dibuka dan tiap 6 jam selama terbuka. */
  const simpanan = { ambil(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, isi(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* abaikan */ } } };
  const otomatis = () => simpanan.ambil('hukumapa-otomatis') === 'ya';
  const BARU = new Set();   // peraturan yang baru muncul di katalog dan belum diunduh
  function catatBaru() {
    const dulu = simpanan.ambil('hukumapa-katalog');
    if (dulu !== null) { const kenalDulu = new Set(dulu.split(' ')); for (const r of KAT.peraturan) if (!kenalDulu.has(r.slug)) BARU.add(r.slug); }
    for (const s of BARU) if (terpasang(s) || !diKatalog(s)) BARU.delete(s);
    // Yang belum dilihat pengguna tidak dicatat dulu, supaya kabarnya tetap muncul sesudah aplikasi dibuka ulang.
    simpanan.isi('hukumapa-katalog', KAT.peraturan.map(r => r.slug).filter(s => !BARU.has(s)).join(' '));
  }
  function renderKabar() {
    const n = KAT.peraturan.filter(usang).length + BARU.size, b = $('kabar');
    b.hidden = !n; b.textContent = n; b.title = n + ' pembaruan peraturan';
  }
  async function periksa() {
    if (sibuk) return;
    try { terima(await invoke('segarkan')); } catch (e) { return; /* tanpa internet: pakai katalog tersimpan */ }
    const ubah = [...KAT.peraturan, ...KAT.putusan].filter(usang).map(r => r.slug);
    if (otomatis()) {
      // Ikut dipasang: aturan baru yang masuk ke paket yang selebihnya sudah lengkap.
      const ikut = [...BARU].filter(s => KAT.paket.some(p => p.isi.includes(s) && p.isi.some(x => terpasang(x)) && isiPaket(p).every(r => terpasang(r.slug) || BARU.has(r.slug))));
      if (ubah.length + ikut.length) await kerja(() => invoke('unduh', { slug: [...ubah, ...ikut] }), ubah.length + ' dokumen diperbarui, ' + ikut.length + ' aturan baru ditambahkan.');
    } else if (KAT.peraturan.some(usang) || BARU.size) {
      const n = KAT.peraturan.filter(usang).length;
      pesan([n && n + ' peraturan punya versi baru', BARU.size && BARU.size + ' aturan baru tersedia'].filter(Boolean).join(', ') + '. Buka "Unduh paket".');
    }
  }
  async function boot() {
    try { terima(await invoke('muat')); } catch (e) { pesan(e, true); return; }
    await muatCatatan();
    route();
    periksa(); setInterval(periksa, 6 * 3600 * 1000);
    periksaAplikasi(false); setInterval(() => periksaAplikasi(false), 6 * 3600 * 1000);
  }
  let pesanT;
  function pesan(teks, galat) {
    const p = $('pesan');
    p.textContent = String(teks); p.className = 'pesan' + (galat ? ' galat' : ''); p.hidden = false;
    clearTimeout(pesanT); pesanT = setTimeout(() => { p.hidden = true; }, galat ? 9000 : 4000);
  }
  function loadReg(slug) {
    if (!REGS[slug]) REGS[slug] = invoke('baca', { slug }).then(t => { const d = typeof t === 'string' ? JSON.parse(t) : t; const P = []; index(d.isi, [], P); indexLampiran(d, P); return { data: d, PASAL: P, slug }; });
    REGS[slug].catch(() => { delete REGS[slug]; });
    return REGS[slug];
  }
  let scrollReady = false;
  async function openReader(slug) {
    const r = await loadReg(slug);
    if (curSlug === slug) return;
    REG = r.data; PASAL = r.PASAL; curSlug = slug;
    clearSearch();
    renderHead(); renderNav(); renderContent();
    if (!scrollReady) { setupScroll(); scrollReady = true; }
  }
  const link = (slug, anchor) => '#' + slug + (anchor ? '/' + anchor : '');
  const href = anchor => link(curSlug, anchor);
  const HALAMAN = { awal: 'awal', 'putusan-mk': 'mk', 'putusan-pengadilan': 'pengadilan', beranda: 'home', paket: 'paket', direktori: 'dir', setelan: 'setelan', penelitian: 'riset', diskusi: 'obrol', catatan: 'catatan', kontribusi: 'kontribusi', rincian: 'rinci', belum: 'belum', baca: 'reader' };
  // Daftar yang tampil di halaman awal dan juga di halamannya sendiri; elemennya satu, jadi pencarian dan urutannya ikut terbawa.
  const RAK = { beranda: 'rak', 'putusan-mk': 'mkRak', 'putusan-pengadilan': 'pnRak' };
  function tampil(nama) {
    if (nama === 'awal') $('awal').append(...Object.values(RAK).map($));
    else if (RAK[nama]) $(HALAMAN[nama]).append($(RAK[nama]));
    // Urutan menurut riwayat baca berubah sesudah pembaca ditutup.
    if (nama === 'awal' || RAK[nama]) { renderRegs(); renderPutusan(); }
    if (nama === 'catatan') renderCatatan();
    tutupSorotBar();
    for (const [k, id] of Object.entries(HALAMAN)) $(id).hidden = k !== nama;
    $('kepala').hidden = nama === 'baca';
    $('hak').hidden = nama !== 'awal';
    document.querySelectorAll('.h-links a').forEach(a => { if (a.dataset.h === nama) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  }
  /* ---------- Halaman awal ---------- */
  function renderAwal() {
    // Pengguna baru langsung diantar memilih paket.
    $('awPeraturan').href = DAFTAR.length ? '#beranda' : '#paket';
    $('awJumlah').textContent = DAFTAR.length ? DAFTAR.length + ' peraturan di komputer ini' : KAT.peraturan.length + ' peraturan bisa diunduh';
    for (const [id, d] of [['awMk', DAFTAR_MK], ['awPn', DAFTAR_PN]]) {
      const xs = d.semua(), ada = xs.filter(r => terpasang(r.slug)).length;
      $(id).textContent = ada ? ada + ' putusan di komputer ini' : xs.length ? xs.length + ' putusan bisa diunduh' : 'Belum ada isinya';
    }
  }
  // Nama untuk sambutan diisi sendiri oleh pengguna dan tidak pernah dikirim ke mana pun.
  function renderSambutan() {
    const nama = simpanan.ambil('hukumapa-nama') || '';
    $('sbNama').textContent = nama ? ', ' + nama + ',' : '';
    $('sbUbah').textContent = nama ? 'Ubah nama' : 'Tulis namamu';
    $('sbUbah').hidden = false; $('sbForm').hidden = true;
  }
  $('sbUbah').addEventListener('click', () => { $('sbUbah').hidden = true; $('sbForm').hidden = false; $('sbIsi').value = simpanan.ambil('hukumapa-nama') || ''; $('sbIsi').focus(); });
  $('sbForm').addEventListener('submit', e => { e.preventDefault(); simpanan.isi('hukumapa-nama', $('sbIsi').value.trim().replace(/\s+/g, ' ')); renderSambutan(); $('sbUbah').focus(); });
  $('sbIsi').addEventListener('keydown', e => { if (e.key === 'Escape') { renderSambutan(); $('sbUbah').focus(); } });
  renderSambutan();
  async function route() {
    const h = decodeURIComponent(location.hash.slice(1)) || 'awal';
    const [awal, anchor] = h.split('/');
    if (awal === 'direktori') {
      tampil('direktori'); scrollTo(0, 0);
      await openDir();
      if (anchor && DIR) dirGo(+anchor);
      return;
    }
    if (awal === 'rincian') { tampil('rincian'); scrollTo(0, 0); await renderRinci(anchor || ''); return; }
    if (awal in HALAMAN && !['baca', 'belum'].includes(awal)) { tampil(awal); scrollTo(0, 0); return; }
    const slug = awal;
    if (!terpasang(slug)) { tampil('belum'); renderBelum(slug); scrollTo(0, 0); return; }
    const same = !$('reader').hidden && curSlug === slug;
    tampil('baca');
    try { await openReader(slug); } catch (e) { $('content').innerHTML = '<p class="loading">Gagal membuka dokumen. ' + esc(e) + '</p>'; return; }
    if (!same) catatBaca(slug);
    if (!anchor) { if (!same) scrollTo(0, 0); }
    else jump(anchor, same);
    activeIdx = -2; updateActive();
  }
  addEventListener('hashchange', route);

  /* ---------- Direktori ---------- */
  // data/direktori.json: {jenis:[{id,nama,singkat}], tipe:[..], subjek:[..], rows:[[jenisIdx, id, nomor, tahun, tentang, [subjekIdx], [[tipeIdx, id, label?]]]]}
  let DIR = null, dirPromise = null, dirShown = 50;
  const dState = { q: '', jenis: new Set(), status: 'semua', tahun: '', sort: 'baru' };
  const STATUS = [['semua', 'Semua'], ['berlaku', 'Berlaku'], ['dicabut', 'Dicabut'], ['diubah', 'Pernah diubah']];
  function loadDir() {
    if (!dirPromise) dirPromise = fetch('data/direktori.json').then(r => r.json()).then(d => {
      const byId = new Map();
      const items = d.rows.map(r => {
        const j = d.jenis[r[0]];
        const it = { j, id: r[1], nomor: r[2], tahun: r[3], tentang: r[4], subjek: r[5].map(i => d.subjek[i]), rel: r[6].map(x => ({ tipe: d.tipe[x[0]], id: x[1], label: x[2] })) };
        it.label = j.singkat + ' No. ' + it.nomor + ' Tahun ' + it.tahun;
        const has = t => it.rel.some(x => x.tipe === t);
        it.dicabut = has('Dicabut dengan');
        it.ditetapkan = has('Ditetapkan dengan');
        it.diubah = it.rel.filter(x => x.tipe === 'Diubah dengan' || x.tipe === 'Diubah sebagian dengan').length;
        it.cabutSebagian = has('Dicabut sebagian dengan');
        it.hay = norm(j.nama + ' ' + j.singkat + ' ' + it.tentang + ' ' + it.subjek.join(' '));
        byId.set(it.id, it);
        return it;
      });
      for (const it of items) for (const x of it.rel) if (!x.label) x.label = byId.has(x.id) ? byId.get(x.id).label : 'Peraturan ' + x.id;
      DIR = { ...d, items, byId, byKunci: new Map(items.map(it => [kunci(it.j.nama, it.nomor, it.tahun), it]).filter(x => x[0])) };
      return DIR;
    });
    return dirPromise;
  }
  /* ---------- Rincian peraturan dan aturan turunan ---------- */
  // data/hubungan.json (alat/susun_hubungan.py): {diambil, P: [[sebutan, tentang, kode]], R: {kode: {i: [ditetapkan, diundangkan, lembaran negara], t: aturan turunan, d: dasar hukum, m: yang dilaksanakan, w: aturan turunan warisan}}}
  // Kodenya sama dengan alamat di peraturan.go.id, misalnya "uu-no-7-tahun-2021".
  let HUB = null, hubPromise = null;
  const loadHub = () => hubPromise = hubPromise || fetch('data/hubungan.json').then(r => r.json()).then(d => HUB = d);
  const KODE_JENIS = { 'Undang-Undang': 'uu', 'Peraturan Pemerintah Pengganti Undang-Undang': 'perpu', 'Peraturan Pemerintah': 'pp', 'Peraturan Presiden': 'perpres' };
  const kunci = (jenis, nomor, tahun) => KODE_JENIS[jenis] && nomor ? KODE_JENIS[jenis] + '-no-' + String(nomor).toLowerCase() + '-tahun-' + tahun : '';
  const kunciReg = r => kunci(r.jenis, r.nomor, r.tahun);
  const regKunci = k => k && [...KAT.peraturan, ...DAFTAR].find(r => kunciReg(r) === k);
  const jmlTurunan = k => ((HUB && HUB.R[k] || {}).t || []).length;
  // Alamat rincian: slug bila teksnya ada di HukumApa, selain itu id di direktori.
  function rinciKe(k, it = DIR.byKunci.get(k)) { const r = regKunci(k); return r ? '#rincian/' + r.slug : it ? '#rincian/' + it.id : ''; }
  function statusKunci(k, it = DIR.byKunci.get(k)) {
    const r = regKunci(k);
    if (it && it.dicabut || r && rbKelas(r.status) === 'dicabut') return '<span class="badge b-off">Dicabut</span>';
    if (it && it.ditetapkan) return '<span class="badge b-set">Ditetapkan jadi UU</span>';
    return it || r ? '<span class="badge b-ok">Berlaku</span>' : '';
  }
  // it = barisnya di direktori; perlu untuk jenis tanpa kode, misalnya UU Darurat.
  function rcButir(sebutan, tentang, k, ket, it) {
    const ke = rinciKe(k, it), r = regKunci(k);
    return '<li><div><a href="' + esc(ke || 'https://peraturan.go.id/id/' + encodeURIComponent(k)) + '">' + esc(sebutan) + (ke ? '' : ' ↗') + '</a> tentang ' + esc(tentang)
      + (ket ? '<small>' + esc(ket) + '</small>' : '') + '</div><div class="rc-st">' + (r ? '<a class="rc-baca" href="' + esc(link(r.slug)) + '">' + (terpasang(r.slug) ? 'Baca teks' : 'Unduh teks') + '</a>' : '') + statusKunci(k, it) + '</div></li>';
  }
  const dariP = x => { const [n, ket] = [x].flat(), [s, t, k] = HUB.P[n]; return rcButir(s, t, k.replace(/-+/g, '-') in HUB.R || DIR.byKunci.has(k) ? k.replace(/-+/g, '-') : k, ket && 'Melaksanakan ' + ket); };
  const dariKode = (k, ket) => { const it = DIR.byKunci.get(k), r = regKunci(k); return it || r ? rcButir((it ? it.j.nama : r.jenis) + ' Nomor ' + (it || r).nomor + ' Tahun ' + (it || r).tahun, it ? it.tentang : r.judul, k, ket) : ''; };
  // Aturan turunan dikelompokkan menurut jenisnya: PP, Perpres, lalu peraturan menteri dan lembaga.
  const jenisTurunan = s => (s.match(/^(Undang-Undang|Peraturan Pemerintah Pengganti Undang-Undang|Peraturan Pemerintah|Peraturan Presiden|Keputusan Presiden|Instruksi Presiden|Peraturan Menteri|Keputusan Menteri|Peraturan Daerah)/) || [])[1] || 'Peraturan lembaga lain';
  function rcTurunan(t) {
    const g = new Map();
    for (const x of t) { const j = jenisTurunan(HUB.P[[x].flat()[0]][0]); g.set(j, [...(g.get(j) || []), x]); }
    return [...g].map(([j, xs]) => '<details class="rc-g"' + (xs.length <= 15 || g.size === 1 ? ' open' : '') + '><summary>' + esc(j) + ' <small>' + xs.length + '</small></summary><ol>' + xs.map(dariP).join('') + '</ol></details>').join('');
  }
  let rinciNo = 0;
  async function renderRinci(id) {
    const ke = ++rinciNo;
    if (!DIR || !HUB) $('rinciIsi').innerHTML = '<p class="loading">Memuat rincian…</p>';
    try { await Promise.all([loadDir(), loadHub()]); } catch (e) { $('rinciIsi').innerHTML = '<p class="loading">Rincian tidak bisa dimuat.</p>'; return; }
    if (ke !== rinciNo) return;
    let r = kenal(id), it = /^\d+$/.test(id) ? DIR.byId.get(+id) : null;
    // Naskah tanpa nomor (UUD 1945 dan perubahannya) tidak ada di direktori.
    if (r) it = DIR.byKunci.get(kunciReg(r)) || null;
    else if (it) r = [...DAFTAR, ...KAT.peraturan].find(x => x.bpk_id === it.id) || regKunci(kunci(it.j.nama, it.nomor, it.tahun));
    if (!r && !it) { $('rinciIsi').innerHTML = '<h2>Peraturan ini tidak ditemukan</h2><p class="band-sub">Cari di <a href="#direktori">direktori</a>.</p>'; return; }
    const jenis = it ? it.j.nama : r.jenis, nomor = it ? it.nomor : r.nomor, tahun = it ? it.tahun : r.tahun;
    const k = kunci(jenis, nomor, tahun), h = HUB.R[k] || {}, i = h.i || [];
    const sebutan = nomor ? jenis + ' Nomor ' + nomor + ' Tahun ' + tahun : r.singkatan;
    const pasang = r && terpasang(r.slug);
    const resmi = it ? 'https://peraturan.bpk.go.id/Details/' + it.id : r.pdf;
    let o = '<p class="rc-no">' + esc(sebutan) + '</p><h2>' + esc(r ? r.judul : it.tentang) + '</h2><div class="rc-chip">' + (it ? badges(it) : '') + (it ? '' : statusKunci(k) || '<span class="badge b-ok">' + esc(r.status) + '</span>') + '</div><div class="pk-atas">'
      + (pasang ? '<a class="ai-go" href="' + esc(link(r.slug)) + '">Baca peraturannya</a>' : r ? '<button class="ai-go" data-unduh="' + esc(r.slug) + '">Unduh teksnya (' + uk(r.ukuran) + ')</button>' : '<button class="ai-go" type="button" data-minta="' + it.id + '">Minta teks peraturan ini</button>')
      + '<a class="tb" href="' + esc(resmi) + '">PDF resmi ↗</a></div>';
    const baris = [['Singkatan', r && r.singkatan !== sebutan ? r.singkatan : ''], ['Ditetapkan', i[0]], ['Diundangkan', i[1]], ['Pengundangan', i[2]], ['Bidang', it ? it.subjek.join(', ') : ''], ['Isi', r ? r.pasal + ' pasal' + (r.angka ? ', ' + r.angka : '') : ''], ['Catatan', r && r.perubahan]];
    o += '<dl class="rc-info">' + baris.filter(b => b[1]).map(([a, b]) => '<dt>' + a + '</dt><dd>' + esc(b) + '</dd>').join('') + '</dl>';
    const bagian = (judul, isi, n, ket) => isi ? '<section class="rc-b"><h3>' + esc(judul) + (n ? ' <small>' + n + '</small>' : '') + '</h3>' + (ket ? '<p class="rc-ket">' + ket + '</p>' : '') + isi + '</section>' : '';
    const ol = xs => { xs = xs.filter(Boolean); return xs.length ? '<ol>' + xs.join('') + '</ol>' : ''; };
    const rel = (...t) => (it ? it.rel : []).filter(x => t.includes(x.tipe)).map(x => { const y = DIR.byId.get(x.id); return y ? rcButir(y.j.nama + ' Nomor ' + y.nomor + ' Tahun ' + y.tahun, y.tentang, kunci(y.j.nama, y.nomor, y.tahun) || '', /sebagian/.test(x.tipe) ? 'Sebagian' : '', y) : '<li><div>' + esc(x.label) + '</div></li>'; });
    const t = h.t || [];
    if (KODE_JENIS[jenis]) o += bagian('Aturan turunan', t.length ? rcTurunan(t) : '<p class="rc-ket">Belum ada aturan turunan yang tercatat untuk peraturan ini.</p>', t.length, t.length ? 'Peraturan yang dibuat untuk melaksanakan ' + esc(sebutan) + '.' : '');
    for (const [lama, pasal] of h.w || []) {
      const xs = (HUB.R[lama] || {}).t || [];
      if (xs.length) o += bagian('Aturan turunan dari undang-undang sebelumnya', rcTurunan(xs), xs.length, 'Dibuat untuk ' + esc(lama.replace(/^uu-no-(.*)-tahun-(.*)$/, 'UU Nomor $1 Tahun $2')) + '. ' + (pasang ? '<a href="' + esc(link(r.slug, 'pasal-' + pasal)) + '">Pasal ' + esc(pasal) + '</a>' : 'Pasal ' + esc(pasal)) + ' menyatakan peraturan pelaksananya tetap berlaku dengan syarat yang disebut di pasal itu.');
    }
    const daftar = [['Melaksanakan', (h.m || []).map(x => dariKode([x].flat()[0], [x].flat()[1]))], ['Dicabut dengan', rel('Dicabut dengan', 'Dicabut sebagian dengan')], ['Diubah dengan', rel('Diubah dengan', 'Diubah sebagian dengan')], ['Ditetapkan dengan', rel('Ditetapkan dengan')], ['Mengubah', rel('Mengubah', 'Mengubah sebagian')], ['Mencabut', rel('Mencabut', 'Mencabut sebagian')], ['Menetapkan', rel('Menetapkan')], ['Dasar hukum', (h.d || []).map(dariP)]];
    for (const [j, xs] of daftar) o += bagian(j, ol(xs), xs.filter(Boolean).length);
    if (KODE_JENIS[jenis]) o += '<p class="rc-sumber">Aturan turunan dan dasar hukum: <a href="https://peraturan.go.id/id/' + esc(k) + '">peraturan.go.id</a> (dibaca ' + esc(tgl(HUB.diambil)) + '), ditambah konsideran peraturan yang teksnya ada di HukumApa. Perubahan dan pencabutan: JDIH BPK. Catatan di kedua sumber itu bisa belum lengkap atau keliru. “Berlaku” berarti tidak ada catatan pencabutannya di JDIH BPK; peraturan tanpa tanda status belum kami ketahui masih berlaku atau tidak.</p>';
    $('rinciIsi').innerHTML = o;
  }
  const tgl = t => new Date(t + 'T12:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  let dirReady = false;
  async function openDir() {
    if (dirReady) return;
    try { await Promise.all([loadDir(), loadHub()]); } catch (e) { $('dSum').textContent = 'Gagal memuat direktori.'; return; }
    dirReady = true;
    const n = DIR.items.length, off = DIR.items.filter(x => x.dicabut).length, on = DIR.items.filter(x => !x.dicabut && !x.ditetapkan).length;
    $('dSum').textContent = n.toLocaleString('id-ID') + ' peraturan pusat. ' + on.toLocaleString('id-ID') + ' tercatat masih berlaku, ' + off.toLocaleString('id-ID') + ' sudah dicabut.';
    $('dJenis').innerHTML = DIR.jenis.map(j => '<button class="chip-b" aria-pressed="false" data-j="' + j.id + '">' + esc(j.singkat) + '<small>' + DIR.items.filter(x => x.j === j).length.toLocaleString('id-ID') + '</small></button>').join('');
    $('dStatus').innerHTML = STATUS.map(([k, t]) => '<button class="chip-b" aria-pressed="' + (k === 'semua') + '" data-s="' + k + '">' + t + '</button>').join('');
    const years = [...new Set(DIR.items.map(x => x.tahun))].sort((a, b) => b - a);
    $('dTahun').innerHTML = '<option value="">Semua</option>' + years.map(y => '<option>' + y + '</option>').join('');
    renderDir();
  }
  function badges(it) {
    let h = '';
    if (it.dicabut) h += '<span class="badge b-off">Dicabut</span>';
    else if (it.ditetapkan) h += '<span class="badge b-set">Ditetapkan jadi UU</span>';
    else h += '<span class="badge b-ok">Berlaku</span>';
    if (it.diubah) h += '<span class="badge b-chg">Diubah ' + it.diubah + '×</span>';
    if (it.cabutSebagian && !it.dicabut) h += '<span class="badge b-chg">Dicabut sebagian</span>';
    const n = jmlTurunan(kunci(it.j.nama, it.nomor, it.tahun));
    if (n) h += '<span class="badge b-set">' + n + ' aturan turunan</span>';
    return h;
  }
  function dirFilter() {
    const toks = norm(dState.q).split(/[\s,]+/).filter(t => t && !/^(no\.?|nomor|tahun|thn|tentang)$/.test(t));
    let list = DIR.items.filter(it => {
      if (dState.jenis.size && !dState.jenis.has(String(it.j.id))) return false;
      if (dState.tahun && it.tahun !== +dState.tahun) return false;
      if (dState.status === 'berlaku' && (it.dicabut || it.ditetapkan)) return false;
      if (dState.status === 'dicabut' && !it.dicabut) return false;
      if (dState.status === 'diubah' && !it.diubah && !it.cabutSebagian) return false;
      for (const t of toks) {
        if (/^\d+$/.test(t)) { if (norm(it.nomor) !== t && String(it.tahun) !== t) return false; }
        else if (!it.hay.includes(t)) return false;
      }
      return true;
    });
    const dir = dState.sort === 'lama' ? 1 : -1;
    // Dengan kata kunci: yang cocok di judul ("tentang") didahulukan, lalu urut tahun.
    const words = toks.filter(t => !/^\d+$/.test(t)), phrase = words.join(' ');
    const skor = it => { if (!words.length) return 0; const t = norm(it.tentang); return (phrase && t.includes(phrase) ? 4 : 0) + words.filter(w => t.includes(w)).length + (t === phrase ? 4 : 0); };
    list.forEach(it => { it._s = skor(it); });
    list.sort((a, b) => b._s - a._s || dir * (a.tahun - b.tahun || (parseInt(a.nomor) || 0) - (parseInt(b.nomor) || 0)));
    return list;
  }
  function renderDir() {
    const list = dirFilter();
    $('dCount').textContent = list.length.toLocaleString('id-ID') + ' peraturan';
    $('dItems').innerHTML = list.slice(0, dirShown).map(it => '<div class="d-it" data-id="' + it.id + '"><button aria-expanded="false"><span class="d-no">' + esc(it.label) + '</span><span class="d-st">' + badges(it) + '</span><span class="d-t">' + esc(it.tentang) + '</span></button></div>').join('');
    $('dMore').hidden = list.length <= dirShown;
    if (list.length === 1) toggleItem($('dItems').firstElementChild, true);
  }
  const REL_ORDER = ['Dicabut dengan', 'Dicabut sebagian dengan', 'Diubah dengan', 'Diubah sebagian dengan', 'Ditetapkan dengan', 'Mencabut', 'Mencabut sebagian', 'Mengubah', 'Mengubah sebagian', 'Menetapkan'];
  function toggleItem(el, open) {
    const b = el.firstElementChild;
    open = open ?? b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', open);
    const old = el.querySelector('.d-det');
    if (!open) { if (old) old.remove(); return; }
    if (old) return;
    const it = DIR.byId.get(+el.dataset.id);
    let h = '<div class="d-det"><div>' + esc(it.j.nama + ' Nomor ' + it.nomor + ' Tahun ' + it.tahun + ' tentang ' + it.tentang) + '</div>';
    if (it.subjek.length) h += '<div class="d-subj">' + it.subjek.map(s => '<span>' + esc(s) + '</span>').join('') + '</div>';
    const groups = {};
    for (const x of it.rel) (groups[x.tipe] = groups[x.tipe] || []).push(x);
    for (const t of Object.keys(groups).sort((a, b) => (REL_ORDER.indexOf(a) + 99) % 99 - (REL_ORDER.indexOf(b) + 99) % 99)) {
      h += '<h4>' + esc(t) + '</h4><ul>' + groups[t].map(x => {
        const site = [...DAFTAR, ...KAT.peraturan].find(r => r.bpk_id === x.id);
        return '<li>' + (DIR.byId.has(x.id) ? '<a href="#direktori" data-go="' + x.id + '">' + esc(x.label) + '</a> ' + esc(DIR.byId.get(x.id).tentang) : esc(x.label)) + (site ? ' · <a href="' + esc(link(site.slug)) + '">baca teksnya</a>' : '') + '</li>';
      }).join('') + '</ul>';
    }
    const nT = jmlTurunan(kunci(it.j.nama, it.nomor, it.tahun));
    h += '<div class="d-links"><a href="#rincian/' + it.id + '">' + (nT ? 'Rincian dan ' + nT + ' aturan turunan' : 'Rincian lengkap') + '</a>';
    const onSite = [...DAFTAR, ...KAT.peraturan].find(r => r.bpk_id === it.id);
    if (onSite) h += '<a href="' + link(onSite.slug) + '">' + (terpasang(onSite.slug) ? 'Baca teks lengkap' : 'Unduh teks lengkap') + '</a>';
    h += '<a href="https://peraturan.bpk.go.id/Details/' + it.id + '">PDF resmi di JDIH BPK ↗</a>' + (onSite ? '' : '<button class="tb" type="button" data-minta="' + it.id + '">Minta peraturan ini</button>') + '</div></div>';
    el.insertAdjacentHTML('beforeend', h);
  }
  $('dItems').addEventListener('click', e => {
    const go = e.target.closest('[data-go]');
    if (go) { e.preventDefault(); dirGo(+go.dataset.go); return; }
    const b = e.target.closest('.d-it > button');
    if (b) toggleItem(b.parentElement);
  });
  // Tampilkan satu peraturan (dicari lewat labelnya) dan buka rinciannya.
  function dirGo(id) {
    const it = DIR.byId.get(id);
    if (!it) return;
    dState.q = it.label; $('dq').value = it.label;
    dState.jenis.clear(); dState.status = 'semua'; dState.tahun = '';
    syncDirControls(); dirShown = 50; renderDir();
    const el = $('dItems').querySelector('[data-id="' + id + '"]');
    if (el) toggleItem(el, true);
    $('dItems').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function syncDirControls() {
    document.querySelectorAll('#dJenis .chip-b').forEach(b => b.setAttribute('aria-pressed', dState.jenis.has(b.dataset.j)));
    document.querySelectorAll('#dStatus .chip-b').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === dState.status));
    $('dTahun').value = dState.tahun;
  }
  let dTmr;
  $('dq').addEventListener('input', () => { clearTimeout(dTmr); dTmr = setTimeout(() => { dState.q = $('dq').value; dirShown = 50; renderDir(); }, 150); });
  $('dForm').addEventListener('submit', e => e.preventDefault());
  $('dJenis').addEventListener('click', e => { const b = e.target.closest('.chip-b'); if (!b) return; dState.jenis.has(b.dataset.j) ? dState.jenis.delete(b.dataset.j) : dState.jenis.add(b.dataset.j); syncDirControls(); dirShown = 50; renderDir(); });
  $('dStatus').addEventListener('click', e => { const b = e.target.closest('.chip-b'); if (!b) return; dState.status = b.dataset.s; syncDirControls(); dirShown = 50; renderDir(); });
  $('dTahun').addEventListener('change', () => { dState.tahun = $('dTahun').value; dirShown = 50; renderDir(); });
  $('dSort').addEventListener('change', () => { dState.sort = $('dSort').value; renderDir(); });
  $('dMore').addEventListener('click', () => { dirShown += 100; renderDir(); });

  /* ---------- Riwayat baca ---------- */
  // Hanya di komputer ini: {slug: [jumlah dibuka, terakhir dihitung (ms), hari-hari dibuka (nomor hari, 30 hari terakhir)]}.
  const HARI = 864e5, HANGAT = 30;
  let RIWAYAT = {};
  try { RIWAYAT = JSON.parse(simpanan.ambil('hukumapa-riwayat')) || {}; } catch (e) { /* mulai dari kosong */ }
  function catatBaca(slug) {
    const kini = Date.now(), [n, akhir, hari] = RIWAYAT[slug] || [0, 0, []];
    // Bolak-balik antardokumen dalam setengah jam dihitung satu kali.
    if (kini - akhir < 18e5) return;
    RIWAYAT[slug] = [n + 1, kini, [...hari, Math.floor(kini / HARI)].filter(h => h > kini / HARI - HANGAT)];
    simpanan.isi('hukumapa-riwayat', JSON.stringify(RIWAYAT));
  }
  const NILAI = {
    sering: r => (RIWAYAT[r.slug] || [0])[0],
    hangat: r => ((RIWAYAT[r.slug] || [])[2] || []).filter(h => h > Date.now() / HARI - HANGAT).length,
    unduh: r => Date.parse((terpasang(r.slug)?.dipasang || '').replace(' ', 'T') + 'Z') || 0
  };
  const KET_LOKAL = {
    sering: 'Dihitung dari berapa kali kamu membukanya di komputer ini, bukan dari semua pengguna HukumApa.',
    hangat: 'Dihitung dari yang kamu buka di komputer ini selama ' + HANGAT + ' hari terakhir, bukan dari semua pengguna HukumApa.',
    unduh: 'Menurut waktu diunduh atau diperbarui di komputer ini.'
  };
  // Urutkan menurut catatan di komputer ini; yang nilainya sama tetap memakai urutan semula.
  const urutLokal = (list, k) => NILAI[k] ? list.slice().sort((a, b) => NILAI[k](b) - NILAI[k](a)) : list;
  function ketLokal(el, k, list) {
    el.hidden = !KET_LOKAL[k];
    el.textContent = KET_LOKAL[k] ? KET_LOKAL[k] + (k !== 'unduh' && list.length && !list.some(NILAI[k]) ? ' Belum ada catatannya, jadi urutannya masih urutan biasa.' : '') : '';
  }
  $('stRiwayat').addEventListener('click', () => { RIWAYAT = {}; simpanan.isi('hukumapa-riwayat', '{}'); pesan('Riwayat baca dihapus.'); });
  if ($('stMcp')) {
    $('stMcp').addEventListener('click', async e => {
      const btn = e.currentTarget;
      try {
        const info = await invoke('info_mcp');
        await salin(info.konfigurasi, btn);
        pesan('Konfigurasi MCP disalin. Tempel ke pengaturan Claude Desktop, Cursor, atau Antigravity.');
      } catch (err) { pesan(err, true); }
    });
  }

  /* ---------- Daftar putusan ---------- */
  const BULAN = 'januari februari maret april mei juni juli agustus september oktober november desember'.split(' ');
  function tanggalAngka(r) {
    const m = String(r.tanggal || '').toLowerCase().match(/^(\d+) ([a-z]+) (\d{4})$/);
    return m ? +m[3] * 1e4 + (BULAN.indexOf(m[2]) + 1) * 100 + +m[1] : (+r.tahun || 0) * 1e4;
  }
  const kata = t => rbNorm(t).split(/[^a-z0-9]+/).filter(Boolean);
  // Kata yang bisa dicari: isi kartunya, singkatan nama ("Tentara Nasional Indonesia" = TNI), dan nama pendek undang-undang yang disebut.
  function kataPutusan(r) {
    const teks = [r.singkatan, r.judul, r.pokok, r.hasil, r.tanggal, r.jenis, r.kategori].filter(Boolean).join(' . ');
    const inisial = [];
    for (const m of teks.matchAll(/[A-Z][a-z]+(?:-[A-Z][a-z]+)*(?: [A-Z][a-z]+(?:-[A-Z][a-z]+)*)+/g)) {
      const h = m[0].split(' ').map(x => x[0]).join('');
      for (let i = 0; i < h.length - 1; i++) for (let j = i + 2; j <= h.length; j++) inisial.push(h.slice(i, j));
    }
    const uu = [...teks.matchAll(/(?:Undang-Undang Nomor|UU) (\d+)(?: Tahun |\/)(\d{4})/g)].map(m => {
      const x = KAT.peraturan.find(p => p.jenis === 'Undang-Undang' && String(p.nomor) === m[1] && String(p.tahun) === m[2]);
      return 'uu ' + (x ? x.singkatan : '');
    });
    return kata([teks, ...inisial, ...uu].join(' '));
  }
  const KATA_UMUM = new Set('putusan tentang soal mengenai perkara nomor no tahun uji materiil pengujian yang di dan'.split(' '));
  function buatDaftarPutusan(id, kunci, milik, kategori, kosong) {
    const akar = $(id), el = s => akar.querySelector(s), isMk = id === 'mkRak';
    const s = { q: '', saring: 'semua', tahun: '', urut: 'baru', tampil: 'galeri', n: 12 };
    try { const a = JSON.parse(simpanan.ambil(kunci)) || {}; if (a.urut === 'baru' || a.urut === 'lama' || NILAI[a.urut]) s.urut = a.urut; if (a.tampil === 'daftar' || (isMk && a.tampil === 'uu')) s.tampil = a.tampil; } catch (e) { /* abaikan */ }
    const simpan = () => simpanan.isi(kunci, JSON.stringify({ urut: s.urut, tampil: s.tampil }));
    const semua = () => { const ada = new Set(KAT.putusan.map(r => r.slug)); return [...KAT.putusan, ...PUTUSAN.filter(r => !ada.has(r.slug))].filter(milik); };
    const tahunPutusan = r => String(r.tahun || (String(r.tanggal || '').match(/(\d{4})/) || [])[1] || '');
    const amarMk = r => {
      const h = String(r.hasil || '').toLowerCase();
      if (h.includes('seluruh')) return 'seluruh';
      if (h.includes('campuran')) return 'campuran';
      if (h.includes('sebagian') || h.includes('dikabulkan')) return 'sebagian';
      return '';
    };
    const mkSaring = isMk ? [
      ['amar-seluruh', 'Dikabulkan seluruhnya', r => amarMk(r) === 'seluruh'],
      ['amar-sebagian', 'Dikabulkan sebagian', r => amarMk(r) === 'sebagian'],
      ['amar-campuran', 'Campuran', r => amarMk(r) === 'campuran'],
    ] : [];
    const SARING = [['semua', 'Semua', () => true], ...kategori.map(([k, t]) => [k, t, r => r.kategori === k]), ...mkSaring, ['ada', 'Sudah diunduh', r => !!terpasang(r.slug)], ['belum', 'Belum diunduh', r => !terpasang(r.slug)]];
    function kartu(r, sorot) {
      const ada = terpasang(r.slug), sl = esc(r.slug);
      return '<article class="mk-k"><div class="mk-t"><div class="mk-no">' + rbHi('Nomor ' + r.nomor, sorot) + ' · ' + esc(r.tanggal) + '</div><h3>' + (ada ? '<a href="' + esc(link(r.slug)) + '">' + rbHi(r.judul, sorot) + '</a>' : rbHi(r.judul, sorot)) + '</h3><p>' + rbHi(r.pokok, sorot) + '</p><p><b>' + esc(r.hasil) + '.</b></p></div><div class="pk-atas">'
        + (!ada ? '<button class="ai-go" data-unduh="' + sl + '">Unduh (' + uk(r.ukuran) + ')</button>' : '<a class="ai-go" href="' + esc(link(r.slug)) + '">Baca</a>' + (usang(r) ? '<button class="tb" data-unduh="' + sl + '">Perbarui</button>' : ''))
        + '<a class="tb" href="' + esc(r.pdf) + '">PDF resmi ↗</a>' + (ada ? '<button class="tb" data-hapus="' + sl + '">Hapus</button>' : '') + '</div></article>';
    }
    function ekstrakUuDiUji(r) {
      const teks = [r.judul, r.pokok].filter(Boolean).join(' ');
      const m = teks.match(/(?:Undang-Undang Nomor|UU)\s+(\d+)(?:\s+Tahun\s+|\/)(\d{4})/i);
      if (m) {
        const uu = KAT.peraturan.find(p => p.jenis === 'Undang-Undang' && String(p.nomor) === m[1] && String(p.tahun) === m[2]);
        return { kunci: 'UU ' + m[1] + '/' + m[2], label: uu ? uu.singkatan + ' (' + uu.judul + ')' : 'UU Nomor ' + m[1] + ' Tahun ' + m[2], slug: uu ? uu.slug : null };
      }
      if (/KUHP|Kitab Undang-Undang Hukum Pidana/i.test(teks)) return { kunci: 'UU 1/2023', label: 'KUHP (UU Nomor 1 Tahun 2023)', slug: kenal('kuhp') ? 'kuhp' : null };
      if (/KUHD|Kitab Undang-Undang Hukum Dagang/i.test(teks)) return { kunci: 'KUHD', label: 'Kitab Undang-Undang Hukum Dagang (KUHD)', slug: null };
      return { kunci: 'Lainnya', label: 'Pengujian lainnya / belum teridentifikasi', slug: null };
    }
    function renderPerUu(list) {
      const grp = new Map();
      for (const r of list) {
        const info = ekstrakUuDiUji(r);
        if (!grp.has(info.kunci)) grp.set(info.kunci, { ...info, items: [] });
        grp.get(info.kunci).items.push(r);
      }
      const urut = [...grp.values()].sort((a, b) => (a.kunci === 'Lainnya') - (b.kunci === 'Lainnya') || b.items.length - a.items.length || a.kunci.localeCompare(b.kunci));
      return urut.map(g => '<section class="mk-uu-g"><div class="mk-uu-h"><b>' + (g.slug && terpasang(g.slug) ? '<a href="' + esc(link(g.slug)) + '">' + esc(g.label) + '</a>' : esc(g.label)) + '</b><small>' + g.items.length + ' putusan</small></div><ul class="mk-uu-list">'
        + g.items.map(r => '<li>' + (terpasang(r.slug) ? '<a href="' + esc(link(r.slug)) + '">Putusan ' + esc(r.nomor) + '</a>' : '<b>Putusan ' + esc(r.nomor) + '</b>') + '<span>' + esc(r.hasil) + (r.tanggal ? ' · ' + esc(r.tanggal) : '') + '</span></li>').join('') + '</ul></section>').join('');
    }
    function render() {
      const xs = semua(), q = kata(s.q), inti = q.filter(t => !KATA_UMUM.has(t)), cari = inti.length ? inti : q;
      const thSel = el('.mk-tahun');
      if (thSel) {
        const ths = [...new Set(xs.map(tahunPutusan).filter(Boolean))].sort((a, b) => +b - +a);
        const cur = s.tahun;
        thSel.innerHTML = '<option value="">Semua</option>' + ths.map(t => '<option value="' + esc(t) + '">' + esc(t) + '</option>').join('');
        thSel.value = ths.includes(cur) ? cur : '';
        if (thSel.value !== cur) s.tahun = '';
      }
      let list = xs.filter(SARING.find(x => x[0] === s.saring)[2]);
      if (s.tahun) list = list.filter(r => tahunPutusan(r) === s.tahun);
      // Angka harus sama persis, kata cukup sama awalannya.
      if (cari.length) list = list.filter(r => { const k = kataPutusan(r); return cari.every(t => k.some(x => /^\d+$/.test(t) ? x === t : x.startsWith(t))); });
      const arah = s.urut === 'lama' ? 1 : -1;
      list = urutLokal(list.sort((a, b) => arah * (tanggalAngka(a) - tanggalAngka(b))), s.urut);
      el('.rb-chips').innerHTML = SARING.filter(([k, , f]) => k === 'semua' || !k.startsWith('amar-') || xs.some(f))
        .map(([k, t, f]) => '<button type="button" class="rb-chip" data-s="' + k + '" aria-pressed="' + (s.saring === k) + '">' + t + ' <small>' + xs.filter(f).length + '</small></button>').join('');
      el('select').value = s.urut;
      for (const b of akar.querySelectorAll('.rb-view button')) b.setAttribute('aria-pressed', String(b.dataset.v === s.tampil));
      el('.rb-count').textContent = list.length ? list.length + ' putusan' + (list.length < xs.length ? ' (dari ' + xs.length + ')' : '') : '';
      ketLokal(el('.rb-lokal'), s.urut, list);
      el('.pt-isi').className = 'pt-isi' + (s.tampil === 'daftar' ? ' list' : '');
      if (isMk && s.tampil === 'uu') {
        el('.pt-isi').innerHTML = list.length ? renderPerUu(list) : '<div class="rb-empty">' + kosong(xs.length, s.q.trim()) + (xs.length ? '<button type="button" class="rb-reset">Hapus pencarian dan saringan</button>' : '') + '</div>';
        el('.d-more').hidden = true;
      } else {
        el('.pt-isi').innerHTML = list.slice(0, s.n).map(r => kartu(r, cari.filter(t => t.length > 2))).join('')
          || '<div class="rb-empty">' + kosong(xs.length, s.q.trim()) + (xs.length ? '<button type="button" class="rb-reset">Hapus pencarian dan saringan</button>' : '') + '</div>';
        el('.d-more').hidden = list.length <= s.n;
      }
      kunciTombol();
    }
    const ulang = () => { s.n = 12; render(); };
    let tmr;
    el('input').addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => { s.q = el('input').value; ulang(); }, 120); });
    el('form').addEventListener('submit', e => e.preventDefault());
    el('select').addEventListener('change', e => { s.urut = e.target.value; simpan(); ulang(); });
    const thSelInit = el('.mk-tahun');
    if (thSelInit) thSelInit.addEventListener('change', e => { s.tahun = e.target.value; ulang(); });
    akar.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.s) { s.saring = b.dataset.s; ulang(); }
      else if (b.dataset.v) { s.tampil = b.dataset.v; simpan(); render(); }
      else if (b.classList.contains('d-more')) { s.n += 24; render(); }
      else if (b.classList.contains('rb-reset')) { el('input').value = s.q = ''; s.saring = 'semua'; s.tahun = ''; ulang(); el('input').focus(); }
    });
    return { semua, render };
  }
  const DAFTAR_MK = buatDaftarPutusan('mkRak', 'hukumapa-putusan-mk', r => r.jenis_dokumen === 'putusan-mk' || r.jenis_dokumen === 'putusan_mk', [],
    n => n ? '<b>Tidak ada putusan yang cocok.</b><p>Coba kata lain, atau cari di <a href="https://www.mkri.id/perkara/persidangan/putusan">situs MK ↗</a>.</p>'
      : '<b>Belum ada putusan.</b><p>Katalog di komputer ini belum memuat putusan. Sambungkan internet, lalu buka lagi aplikasinya.</p>');
  const DAFTAR_PN = buatDaftarPutusan('pnRak', 'hukumapa-putusan-pengadilan', r => r.jenis_dokumen !== 'putusan-mk' && r.jenis_dokumen !== 'putusan_mk', [['yurisprudensi', 'Yurisprudensi'], ['penting', 'Putusan penting']],
    (n, q) => (n ? '<b>Tidak ada putusan yang cocok.</b>' : '<b>Bagian ini belum ada isinya.</b>') + '<p>' + (q ? 'Lanjutkan pencarian “' + esc(q) + '” di ' : 'Untuk sementara, cari di ')
      + '<a href="https://putusan3.mahkamahagung.go.id/' + (q ? 'search.html?q=' + encodeURIComponent(q) : '') + '">Direktori Putusan Mahkamah Agung ↗</a> (perlu internet).</p>');
  function renderPutusan() { DAFTAR_MK.render(); DAFTAR_PN.render(); }

  /* ---------- Halaman depan ---------- */
  /* baca-daftar: cari, saring, urut, jumlah per halaman, galeri/daftar */
  const RB_KEY = 'hukumapa-baca';
  const rb = { q: '', status: 'semua', urut: 'urut', per: 12, tampil: 'galeri', hal: 1, jenis: 'semua', tahun: 0 };
  try { Object.assign(rb, JSON.parse(localStorage.getItem(RB_KEY) || '{}'), { q: '', hal: 1, jenis: 'semua', tahun: 0 }); } catch (e) { /* abaikan */ }
  if (![0, 6, 12, 24, 48].includes(+rb.per)) rb.per = 12;
  const rbSave = () => { try { localStorage.setItem(RB_KEY, JSON.stringify({ status: rb.status, urut: rb.urut, per: rb.per, tampil: rb.tampil })); } catch (e) { /* abaikan */ } };
  const rbNorm = t => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[–—]/g, '-');
  const rbKelas = st => /sudah masuk/i.test(st) ? 'pengubah' : /^berlaku/i.test(st || '') ? 'berlaku' : /dicabut|tidak berlaku/i.test(st) ? 'dicabut' : 'berlaku';
  const RB_STATUS = [['semua', 'Semua'], ['berlaku', 'Berlaku'], ['pengubah', 'Pengubah'], ['dicabut', 'Dicabut']];
  const RB_TIP = { pengubah: 'Peraturan pengubah yang isinya sudah masuk ke peraturan yang diubah' };
  // Jenis menurut tata urutan peraturan. Jenis yang tidak ada di sini tetap tampil dengan nama lengkapnya, di urutan akhir.
  const RB_JENIS = { 'Undang-Undang Dasar': 'UUD', 'Perubahan UUD': 'UUD', 'Undang-Undang': 'UU', 'Peraturan Pemerintah Pengganti Undang-Undang': 'Perppu', 'Peraturan Pemerintah': 'PP', 'Peraturan Presiden': 'Perpres' };
  const RB_URUT_JENIS = ['UUD', 'UU', 'Perppu', 'PP', 'Perpres'];
  const rbJenis = r => RB_JENIS[r.jenis] || r.jenis;
  // Naskah gabungan bertahun "1999–2002" masuk ke setiap tahun di rentangnya.
  function rbTahun(r) {
    const [a, b] = String(r.tahun).split('–').map(Number);
    return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a];
  }
  const RB_COCOK = {
    status: r => rb.status === 'semua' || rbKelas(r.status) === rb.status,
    jenis: r => rb.jenis === 'semua' || rbJenis(r) === rb.jenis,
    tahun: r => !rb.tahun || rbTahun(r).includes(rb.tahun)
  };
  // Jumlah di satu saringan mengikuti pilihan di saringan lainnya.
  const rbDasar = kecuali => DAFTAR.filter(r => Object.keys(RB_COCOK).every(k => k === kecuali || RB_COCOK[k](r)));
  function rbHitung(kecuali, nilai) {
    const n = new Map(), dasar = rbDasar(kecuali);
    for (const r of dasar) for (const v of [nilai(r)].flat()) n.set(v, (n.get(v) || 0) + 1);
    return { n, semua: dasar.length };
  }
  const RB_SINGKAT = { 'Undang-Undang': 'uu', 'Peraturan Pemerintah': 'pp', 'Peraturan Presiden': 'perpres' };
  function rbHay(r) {
    if (!r._hay) r._hay = rbNorm([r.singkatan, r.judul, r.jenis, r.status, r.perubahan, r.angka,
      r.nomor ? 'nomor ' + r.nomor + ' tahun ' + r.tahun + ' ' + r.nomor + '/' + r.tahun + ' no ' + r.nomor : r.tahun,
      RB_SINGKAT[r.jenis] && r.nomor ? RB_SINGKAT[r.jenis] + ' ' + r.nomor + '/' + r.tahun + ' ' + RB_SINGKAT[r.jenis] + ' ' + r.nomor + ' ' + r.tahun : ''].join(' '));
    return r._hay;
  }
  function rbHi(text, toks) {
    let h = esc(text);
    if (!toks.length) return h;
    const re = new RegExp('(' + toks.map(t => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
    return h.replace(/(<[^>]*>)|([^<]+)/g, (m, tag, txt) => tag || txt.replace(re, '<mark>$1</mark>'));
  }
  function rbFilter() {
    const q = rbNorm(rb.q).trim();
    const toks = q.split(/\s+/).filter(Boolean);
    // "6 2023", "6/2023", "uu no 6 tahun 2023" = cari nomor dan tahun persis
    const nt = q.match(/^(uu|undang-undang|perpu|perppu|pp|peraturan pemerintah|perpres|peraturan presiden)?\s*(?:no(?:mor)?\.?)?\s*(\d+[a-z]?)\s*(?:\/|\s|tahun)\s*(?:tahun\s*)?(\d{4})$/);
    const ntJenis = nt && { uu: 'Undang-Undang', 'undang-undang': 'Undang-Undang', pp: 'Peraturan Pemerintah', 'peraturan pemerintah': 'Peraturan Pemerintah', perpres: 'Peraturan Presiden', 'peraturan presiden': 'Peraturan Presiden' }[nt[1]];
    const core = r => rbNorm([r.singkatan, r.judul, r.nomor, r.tahun].join(' '));
    let list = rbDasar().filter(r => (nt ? String(r.nomor).toLowerCase() === nt[2] && String(r.tahun) === nt[3] && (!ntJenis || ntJenis === r.jenis) : toks.every(t => rbHay(r).includes(t))));
    // yang cocok di judul/singkatan didahulukan dari yang cocok di catatan perubahan
    if (toks.length && !nt) { const sc = new Map(list.map(r => [r, toks.every(t => core(r).includes(t)) ? 0 : 1])); list = list.slice().sort((a, b) => sc.get(a) - sc.get(b)); }
    const num = x => parseInt(x, 10) || 0;
    if (rb.urut === 'baru') list = list.slice().sort((a, b) => (b.tahun - a.tahun) || (num(b.nomor) - num(a.nomor)));
    else if (rb.urut === 'lama') list = list.slice().sort((a, b) => (a.tahun - b.tahun) || (num(a.nomor) - num(b.nomor)));
    else if (rb.urut === 'judul') list = list.slice().sort((a, b) => a.judul.localeCompare(b.judul, 'id'));
    list = urutLokal(list, rb.urut);
    return { list, toks: nt ? [] : toks };
  }
  function rbCard(r, toks) {
    const k = rbKelas(r.status);
    const cls = k === 'dicabut' ? ' off' : /sebagian/i.test(r.status) || k === 'pengubah' ? '' : ' ok';
    const meta = r.nomor ? r.jenis + ' Nomor ' + r.nomor + ' Tahun ' + r.tahun : r.jenis + ' · ' + r.tahun;
    return '<a class="reg" href="#rincian/' + esc(r.slug) + '"><div class="ab">' + rbHi(r.singkatan, toks) + '</div><div class="tx"><div class="ti">' + rbHi(r.judul, toks) + '</div><div class="me">' + rbHi(meta, toks) + '</div></div>'
      + '<div class="st"><span class="chip' + cls + '">' + esc(r.status) + '</span><span class="chip">' + esc(r.pasal + ' pasal' + (r.angka ? ' · ' + r.angka : '')) + '</span>' + (r.perubahan ? '<span class="chip ex">' + rbHi(r.perubahan, toks) + '</span>' : '') + '</div></a>';
  }
  function renderRegs(scroll) {
    if (!$('rbQ')) return;
    const { list, toks } = rbFilter();
    const per = +rb.per || list.length || 1;
    const pages = Math.max(1, Math.ceil(list.length / per));
    rb.hal = Math.min(Math.max(1, rb.hal), pages);
    const from = (rb.hal - 1) * per, part = list.slice(from, from + per);
    // tombol status dengan jumlah
    const tombol = (d, k, teks, n, tip) => '<button type="button" class="rb-chip" data-' + d + '="' + esc(k) + '" aria-pressed="' + ((d === 's' ? rb.status : rb.jenis) === k) + '"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + esc(teks) + ' <small>' + (n || 0) + '</small></button>';
    const st = rbHitung('status', r => rbKelas(r.status)), adaSt = new Set(DAFTAR.map(r => rbKelas(r.status)));
    $('rbStatus').innerHTML = RB_STATUS.filter(([k]) => k === 'semua' || adaSt.has(k)).map(([k, t]) => tombol('s', k, k === 'semua' ? 'Semua status' : t, k === 'semua' ? st.semua : st.n.get(k), RB_TIP[k])).join('');
    const jn = rbHitung('jenis', rbJenis), urutJ = k => (RB_URUT_JENIS.indexOf(k) + 99) % 99;
    const adaJ = [...new Set(DAFTAR.map(rbJenis))].sort((a, b) => urutJ(a) - urutJ(b) || a.localeCompare(b, 'id'));
    if (rb.jenis !== 'semua' && !adaJ.includes(rb.jenis)) { rb.jenis = 'semua'; return renderRegs(scroll); }
    $('rbJenis').innerHTML = tombol('j', 'semua', 'Semua jenis', jn.semua) + adaJ.map(k => tombol('j', k, k, jn.n.get(k), Object.keys(RB_JENIS).find(x => RB_JENIS[x] === k))).join('');
    // Tahun yang sedang dipilih tetap ada di daftar walau jumlahnya nol.
    const th = rbHitung('tahun', rbTahun), daftarT = [...new Set([...th.n.keys(), ...(rb.tahun ? [rb.tahun] : [])])].sort((a, b) => b - a);
    $('rbTahun').innerHTML = '<option value="0">Semua tahun</option>' + daftarT.map(y => '<option value="' + y + '">' + y + ' (' + (th.n.get(y) || 0) + ')</option>').join('');
    $('rbTahun').value = String(rb.tahun);
    $('rbSort').value = rb.urut; $('rbPer').value = String(rb.per);
    for (const b of $('rbView').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === rb.tampil));
    $('regs').className = 'regs' + (rb.tampil === 'daftar' ? ' list' : '');
    $('rbCount').textContent = list.length
      ? (list.length > part.length ? 'Menampilkan ' + (from + 1) + '–' + (from + part.length) + ' dari ' : '') + list.length + ' peraturan' + (list.length < DAFTAR.length ? ' (dari ' + DAFTAR.length + ' di komputer ini)' : '')
      : '';
    ketLokal($('rbLokal'), rb.urut, list);
    const filtered = rb.q.trim() || rb.status !== 'semua' || rb.jenis !== 'semua' || rb.tahun;
    $('regs').innerHTML = part.length
      ? part.map(r => rbCard(r, toks)).join('')
      : !DAFTAR.length ? '<div class="rb-empty"><b>Perpustakaan masih kosong.</b><p>Pilih paket yang kamu perlukan. Sesudah diunduh, semuanya bisa dibaca dan dicari tanpa internet.</p><a class="tb" href="#paket">Pilih paket</a></div>'
      : '<div class="rb-empty"><b>Tidak ada peraturan yang cocok.</b><p>' + (rb.q.trim() ? 'Coba kata lain, misalnya nomor dan tahunnya saja (“6 2023”)' : 'Ubah pilihan jenis, tahun, atau status') + ', atau lihat <a href="#paket">paket yang belum diunduh</a>.</p><button type="button" class="rb-reset">Hapus pencarian dan saringan</button></div>';
    // paginasi
    if (pages <= 1) { $('rbPager').innerHTML = ''; }
    else {
      const nums = [];
      for (let i = 1; i <= pages; i++) if (i === 1 || i === pages || Math.abs(i - rb.hal) <= 1) nums.push(i); else if (nums[nums.length - 1] !== '…') nums.push('…');
      $('rbPager').innerHTML = '<button type="button" data-p="' + (rb.hal - 1) + '"' + (rb.hal === 1 ? ' disabled' : '') + ' aria-label="Halaman sebelumnya">‹ <span>Sebelumnya</span></button>'
        + nums.map(n => n === '…' ? '<span class="gap">…</span>' : '<button type="button" data-p="' + n + '"' + (n === rb.hal ? ' aria-current="page"' : '') + '>' + n + '</button>').join('')
        + '<button type="button" data-p="' + (rb.hal + 1) + '"' + (rb.hal === pages ? ' disabled' : '') + ' aria-label="Halaman berikutnya"><span>Berikutnya</span> ›</button>';
    }
    if (scroll) { const top = $('rak').getBoundingClientRect().top; if (top < 0 || top > innerHeight * 0.6) $('rak').scrollIntoView({ block: 'start' }); }
  }
  if ($('rbQ')) {
    let rbT;
    $('rbQ').addEventListener('input', () => { clearTimeout(rbT); rbT = setTimeout(() => { rb.q = $('rbQ').value; rb.hal = 1; renderRegs(); }, 120); });
    $('rbQ').addEventListener('keydown', e => { if (e.key === 'Escape' && $('rbQ').value) { e.preventDefault(); $('rbQ').value = ''; rb.q = ''; rb.hal = 1; renderRegs(); } });
    $('rbForm').addEventListener('submit', e => { e.preventDefault(); const a = $('regs').querySelector('a.reg'); if (a && $('regs').querySelectorAll('a.reg').length === 1) a.click(); });
    $('rbStatus').addEventListener('click', e => { const b = e.target.closest('.rb-chip'); if (!b) return; rb.status = b.dataset.s; rb.hal = 1; rbSave(); renderRegs(); });
    $('rbJenis').addEventListener('click', e => { const b = e.target.closest('.rb-chip'); if (!b) return; rb.jenis = b.dataset.j; rb.hal = 1; renderRegs(); });
    $('rbTahun').addEventListener('change', () => { rb.tahun = +$('rbTahun').value; rb.hal = 1; renderRegs(); });
    $('rbSort').addEventListener('change', () => { rb.urut = $('rbSort').value; rb.hal = 1; rbSave(); renderRegs(); });
    $('rbPer').addEventListener('change', () => { rb.per = +$('rbPer').value; rb.hal = 1; rbSave(); renderRegs(); });
    $('rbView').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; rb.tampil = b.dataset.v; rbSave(); renderRegs(); });
    $('rbPager').addEventListener('click', e => { const b = e.target.closest('button[data-p]'); if (!b || b.disabled) return; rb.hal = +b.dataset.p; renderRegs(true); });
    $('regs').addEventListener('click', e => { if (!e.target.closest('.rb-reset')) return; $('rbQ').value = ''; Object.assign(rb, { q: '', status: 'semua', jenis: 'semua', tahun: 0, hal: 1 }); rbSave(); renderRegs(); $('rbQ').focus(); });
  }
  /* /baca-daftar */
  const kutip = t => esc(t).replace(/\[\[/g, '<mark>').replace(/\]\]/g, '</mark>');
  let cariKe = 0;
  const HIT_ST = { diubah: ['Diubah', 'ubah'], disisipkan: ['Disisipkan', 'sisip'], dihapus: ['Dihapus', 'cabut'], dicabut: ['Dicabut', 'cabut'] };
  // Status tiap hasil: status peraturannya, status pasalnya, lalu akibat putusan MK.
  function hitStatus(x) {
    const s = String(terpasang(x.slug)?.status || ''), c = [];
    if (/^(Dicabut|Dibatalkan)/.test(s) && !/sebagian/i.test(s)) c.push(['Peraturan tidak berlaku', 'cabut']);
    else if (/^Sudah masuk/.test(s)) c.push(['Naskah pengubah', '']);
    if (HIT_ST[x.status]) c.push(HIT_ST[x.status]);
    if (x.mk) c.push([MK[x.mk], x.mk === 'batal' ? 'cabut' : 'mk']);
    if (!c.length) c.push(['Berlaku', 'ok']);
    return '<span class="hit-st">' + c.map(([t, k]) => '<span class="tag' + (k ? ' st-' + k : '') + '">' + esc(t) + '</span>').join('') + '</span>';
  }
  async function homeSearch(query, batas = 20) {
    const box = $('hResults'), ke = ++cariKe;
    query = query.trim();
    if (!query) { box.hidden = true; box.innerHTML = ''; return; }
    const jenis = $('hJenis') ? ($('hJenis').value || null) : null;
    const thVal = $('hTahun') ? parseInt($('hTahun').value, 10) : NaN;
    const tahun = Number.isFinite(thVal) && thVal > 1900 ? thVal : null;
    let r;
    try { r = await invoke('cari', { teks: query, batas, berlaku: $('hBerlaku').checked, jenis, tahun }); } catch (e) { pesan(e, true); return; }
    if (ke !== cariKe) return;   // sudah ada ketikan yang lebih baru
    box.hidden = false;
    box.innerHTML = '<h3>' + (r.jumlah ? r.jumlah.toLocaleString('id-ID') + ' pasal cocok dengan “' + esc(query) + '”' : 'Tidak ada pasal yang cocok dengan “' + esc(query) + '” di peraturan yang sudah diunduh.' + ($('hBerlaku').checked ? ' Hilangkan centang “Hanya yang masih berlaku” untuk melihat yang sudah dicabut.' : '')) + '</h3>'
      + r.temuan.map(x => '<a class="hit" href="' + esc(link(x.slug, x.anchor)) + '"><b>' + (x.anchor.startsWith('lampiran-') ? '' : 'Pasal ') + esc(x.nomor) + ' · ' + esc(x.singkatan) + '</b>' + hitStatus(x) + '<small>' + esc(x.letak) + '</small><p>' + kutip(x.kutipan) + '</p></a>').join('')
      + (r.jumlah > r.temuan.length && batas < 200 ? '<button class="hit more" id="hMore">Tampilkan lebih banyak</button>' : '');
  }
  let hT;
  $('hq').addEventListener('input', () => { clearTimeout(hT); hT = setTimeout(() => homeSearch($('hq').value), 180); });
  $('hForm').addEventListener('submit', e => { e.preventDefault(); homeSearch($('hq').value); });
  $('hBerlaku').addEventListener('change', () => homeSearch($('hq').value));
  if ($('hJenis')) $('hJenis').addEventListener('change', () => homeSearch($('hq').value));
  if ($('hTahun')) $('hTahun').addEventListener('input', () => { clearTimeout(hT); hT = setTimeout(() => homeSearch($('hq').value), 220); });
  $('hResults').addEventListener('click', e => { if (e.target.id === 'hMore') homeSearch($('hq').value, 200); });

  /* ---------- Paket unduhan ---------- */
  const uk = n => n >= 1e6 ? (n / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 1 }) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
  const jml = xs => xs.reduce((a, r) => a + r.ukuran, 0);
  const usang = r => { const t = terpasang(r.slug); return !!t && t.sha256 !== r.sha256; };
  const perlu = xs => xs.filter(r => !terpasang(r.slug) || usang(r));
  const isiPaket = p => p.isi.map(diKatalog).filter(Boolean);
  let sibuk = false, dibuka = new Set();
  function renderPaket() {
    const baru = KAT.peraturan.filter(usang), kurang = perlu(KAT.peraturan);
    $('pkRingkas').textContent = DAFTAR.length + ' dari ' + KAT.peraturan.length + ' peraturan sudah ada di komputer ini.';
    $('pkAtas').innerHTML = (baru.length ? '<button class="ai-go" data-unduh="' + baru.map(r => r.slug).join(' ') + '">Perbarui ' + baru.length + ' peraturan</button>' : '')
      + (kurang.length > baru.length ? '<button class="' + (baru.length ? 'tb' : 'ai-go') + '" data-unduh="' + kurang.map(r => r.slug).join(' ') + '">Unduh semua (' + uk(jml(kurang)) + ')</button>' : '')
      + '<label class="tb">Pasang dari berkas<input type="file" id="pkBerkas" accept=".hukumapa,.zip"></label>'
      + '<button class="tb" id="pkSegar">Periksa pembaruan</button>'
      + (DAFTAR.length + PUTUSAN.length ? '<button class="tb" data-hapus-semua="ya">Hapus semua</button>' : '');
    const br = [...BARU].map(diKatalog).filter(Boolean);
    $('pkBaru').innerHTML = br.length ? '<h3>Aturan baru</h3><ul>' + br.map(r => '<li><span class="pk-j"><b>' + esc(r.singkatan) + '</b> ' + esc(r.judul) + '<small>' + (r.nomor ? 'Nomor ' + esc(r.nomor) + ' Tahun ' + esc(r.tahun) + ' · ' : '') + esc(r.perubahan || r.status) + ' · <a href="' + esc(r.pdf) + '">PDF resmi ↗</a></small></span><button class="tb" data-unduh="' + r.slug + '">Unduh</button></li>').join('') + '</ul>' + '<button class="tb" id="pkLihat">Tandai sudah dilihat</button>' : '';
    $('pkIsi').innerHTML = KAT.paket.map(p => {
      const xs = isiPaket(p), ada = xs.filter(r => terpasang(r.slug)), kur = perlu(xs);
      const pembaruan = kur.length && ada.length === xs.length;
      return '<details class="pk" data-p="' + esc(p.id) + '"' + (dibuka.has(p.id) ? ' open' : '') + '><summary><span class="pk-n">' + esc(p.nama) + '</span><span class="pk-d">' + esc(p.deskripsi) + '</span>'
        + '<span class="pk-s">' + (ada.length === xs.length ? '<span class="badge b-ok">Terpasang</span>' : ada.length ? '<span class="badge b-chg">' + ada.length + ' dari ' + xs.length + ' terpasang</span>' : '') + '<small>' + xs.length + ' peraturan · ' + uk(jml(xs)) + '</small></span>'
        + '<span class="pk-b">' + (kur.length ? '<button class="ai-go" data-unduh="' + kur.map(r => r.slug).join(' ') + '">' + (pembaruan ? 'Perbarui' : ada.length ? 'Unduh sisanya' : 'Unduh') + '</button>' : '<button class="tb" data-hapus-paket="' + esc(p.id) + '">Hapus</button>') + '</span></summary>'
        + '<ul>' + xs.map(r => '<li><span class="pk-j"><b>' + esc(r.singkatan) + '</b> ' + esc(r.judul) + '<small>' + (r.nomor ? 'Nomor ' + esc(r.nomor) + ' Tahun ' + esc(r.tahun) + ' · ' : '') + esc(r.status) + ' · ' + uk(r.ukuran) + ' · <a href="' + esc(r.pdf) + '">PDF resmi ↗</a></small></span>'
          + (!terpasang(r.slug) ? '<button class="tb" data-unduh="' + r.slug + '">Unduh</button>'
            : (usang(r) ? '<button class="tb" data-unduh="' + r.slug + '">Perbarui</button>' : '<a class="tb" href="' + link(r.slug) + '">Baca</a>') + '<button class="tb" data-hapus="' + r.slug + '">Hapus</button>') + '</li>').join('') + '</ul></details>';
    }).join('');
    kunciTombol();
  }
  function kunciTombol() { document.querySelectorAll('[data-unduh],[data-hapus],[data-hapus-paket],[data-hapus-semua],#pkBerkas,#pkSegar,#stSimpan,#stBawaan').forEach(b => { b.disabled = sibuk; }); }
  async function kerja(f, ok) {
    if (sibuk) return false;
    sibuk = true; kunciTombol();
    let hasil = true;
    try { terima(await f()); if (ok) pesan(typeof ok === 'function' ? ok() : ok); }
    catch (e) {
      hasil = false;
      try { terima(await invoke('muat')); } catch (e2) { /* pesan pertama sudah cukup */ }
      pesan(e, true);
    } finally {
      sibuk = false;
      $('maju').hidden = true;
      if ($('majuBatal')) { $('majuBatal').disabled = false; $('majuBatal').textContent = 'Batal'; }
      kunciTombol();
    }
    return hasil;
  }
  const unduh = slug => kerja(() => invoke('unduh', { slug }), slug.length + (slug.every(s => diKatalog(s)?.jenis_dokumen) ? ' putusan' : ' peraturan') + ' sudah ada di komputer ini.');
  if ($('majuBatal')) {
    $('majuBatal').addEventListener('click', () => {
      $('majuBatal').disabled = true;
      $('majuBatal').textContent = 'Membatalkan…';
      invoke('batal_unduh').catch(() => {});
    });
  }
  window.__TAURI__.event.listen('kemajuan', ({ payload: k }) => {
    $('maju').hidden = false;
    if (k.jumlah === 1 && k.byte_jumlah > 0) {
      $('majuBar').max = k.byte_jumlah;
      $('majuBar').value = k.byte_selesai || 0;
    } else {
      $('majuBar').max = k.jumlah;
      $('majuBar').value = k.selesai;
    }
    const byteInfo = k.byte_jumlah > 0 && k.byte_selesai > 0 ? ' (' + uk(k.byte_selesai) + ' / ' + uk(k.byte_jumlah) + ')' : '';
    $('majuTeks').textContent = 'Memasang ' + (k.selesai + 1) + ' dari ' + k.jumlah + ': ' + regName(k.slug) + byteInfo;
  });
  $('pkIsi').addEventListener('toggle', e => { const id = e.target.dataset.p; if (id) e.target.open ? dibuka.add(id) : dibuka.delete(id); }, true);
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-unduh],[data-hapus],[data-hapus-paket],[data-hapus-semua]');
    if (!b) return;
    e.preventDefault();
    if (b.dataset.unduh) { if (await unduh(b.dataset.unduh.split(' ')) && (!$('belum').hidden || !$('rinci').hidden)) route(); return; }
    // Klik pertama meminta kepastian, klik kedua menghapus.
    if (!b.classList.contains('yakin')) { const asal = b.textContent; b.classList.add('yakin'); b.textContent = b.dataset.hapusSemua ? 'Yakin hapus ' + (DAFTAR.length + PUTUSAN.length) + ' dokumen?' : 'Yakin hapus?'; setTimeout(() => { if (b.isConnected) { b.classList.remove('yakin'); b.textContent = asal; } }, 4000); return; }
    if (b.dataset.hapusSemua) {
      const semua = [...DAFTAR, ...PUTUSAN].map(r => r.slug);
      kerja(() => invoke('hapus', { slug: semua }), semua.length + ' dokumen dihapus dari komputer ini. Semuanya bisa diunduh lagi kapan saja.');
      return;
    }
    let slug = [b.dataset.hapus];
    if (b.dataset.hapusPaket) {
      // Peraturan yang juga dipakai paket lain yang terpasang lengkap tidak ikut dihapus.
      const p = KAT.paket.find(x => x.id === b.dataset.hapusPaket);
      const lain = KAT.paket.filter(x => x !== p && isiPaket(x).every(r => terpasang(r.slug)));
      slug = p.isi.filter(s => terpasang(s) && !lain.some(x => x.isi.includes(s)));
      if (!slug.length) { pesan('Semua isi paket ini juga dipakai paket lain yang terpasang.'); return; }
    }
    kerja(() => invoke('hapus', { slug }), slug.length + (terpasang(slug[0])?.jenis_dokumen ? ' putusan' : ' peraturan') + ' dihapus dari komputer ini.');
  });
  $('pkAtas').addEventListener('click', e => { if (e.target.id === 'pkSegar') kerja(() => invoke('segarkan'), () => { const n = KAT.peraturan.filter(usang).length; return n ? n + ' peraturan punya versi baru.' : 'Semua peraturan sudah versi terbaru.'; }); });
  $('pkAtas').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const data = new Uint8Array(await f.arrayBuffer());
    let n = 0;
    kerja(async () => { n = await invoke('pasang_berkas', data); return invoke('muat'); }, () => n + ' dokumen dipasang dari ' + f.name + '.');
  });

  $('pkBaru').addEventListener('click', e => { if (e.target.id !== 'pkLihat') return; BARU.clear(); simpanan.isi('hukumapa-katalog', KAT.peraturan.map(r => r.slug).join(' ')); renderPaket(); renderKabar(); });

  /* ---------- Peraturan yang belum diunduh ---------- */
  function renderBelum(slug) {
    const r = diKatalog(slug);
    $('belumIsi').innerHTML = r
      ? '<h1>' + esc(r.singkatan) + ' belum diunduh</h1><p class="lead">' + esc(r.jenis_dokumen ? r.judul : r.jenis + (r.nomor ? ' Nomor ' + r.nomor + ' Tahun ' + r.tahun : '') + ' tentang ' + r.judul) + '. Setelah diunduh, teksnya bisa dibaca tanpa internet.</p><div class="pk-atas"><button class="ai-go" data-unduh="' + r.slug + '">Unduh (' + uk(r.ukuran) + ')</button><a class="tb" href="' + esc(r.pdf) + '">PDF resmi ↗</a></div>'
      : '<h1>Peraturan ini tidak ada di katalog</h1><p class="lead">Cari di <a href="#direktori">direktori</a> untuk membuka PDF resminya, atau <a href="#kontribusi">minta peraturannya</a>.</p>';
  }

  /* ---------- Setelan ---------- */
  function renderSetelan() {
    $('stAlamat').value = SUMBER;
    $('stKini').textContent = (UTAMA ? 'Ini alamat utama HukumApa di GitHub.' : 'Memakai alamat lain, bukan alamat utama HukumApa.') + ' Katalog terbit ' + (KAT.terbit || '?') + '.';
    $('stBawaan').hidden = UTAMA;
    $('stOto').checked = otomatis();
  }
  $('stForm').addEventListener('submit', e => { e.preventDefault(); kerja(() => invoke('atur_sumber', { alamat: $('stAlamat').value }), 'Sumber paket disimpan.'); });
  $('stOto').addEventListener('change', e => { simpanan.isi('hukumapa-otomatis', e.target.checked ? 'ya' : 'tidak'); if (e.target.checked) periksa(); });
  $('stBawaan').addEventListener('click', () => kerja(() => invoke('atur_sumber', { alamat: '' }), 'Kembali ke alamat utama.'));

  /* ---------- Versi baru aplikasi ---------- */
  // Pengunduhan baru dimulai sesudah pengguna menekan Perbarui. "Nanti" berlaku sampai aplikasi dibuka lagi.
  let aplBaru = null, aplNanti = '', aplJalan = false;
  async function periksaAplikasi(diminta) {
    if (aplJalan) return;
    let v;
    try { v = await invoke('periksa_aplikasi'); } catch (e) { if (diminta) pesan(e, true); return; }
    if (aplJalan) return;
    aplBaru = v;
    $('apl').hidden = !v || (!diminta && v.versi === aplNanti);
    if (!v) { if (diminta) pesan('HukumApa sudah versi terbaru.'); return; }
    $('aplJudul').textContent = 'HukumApa ' + v.versi + ' tersedia';
    $('aplCatatan').textContent = (v.catatan ? v.catatan + ' ' : '') + 'Aplikasi akan tertutup sebentar lalu terbuka lagi. Peraturan yang sudah diunduh tetap ada.';
  }
  $('aplPeriksa').addEventListener('click', async e => { const b = e.currentTarget; b.disabled = true; await periksaAplikasi(true); b.disabled = false; });
  $('aplNanti').addEventListener('click', () => { aplNanti = aplBaru.versi; $('apl').hidden = true; });
  $('aplPasang').addEventListener('click', async () => {
    if (aplJalan) return;
    if (sibuk) { pesan('Tunggu sampai pemasangan peraturan selesai.'); return; }
    aplJalan = true; $('aplTombol').hidden = true; $('aplBar').hidden = false; $('aplBar').removeAttribute('value');
    $('aplJudul').textContent = 'Mengunduh HukumApa ' + aplBaru.versi + '…';
    try { await invoke('perbarui_aplikasi', { versi: aplBaru.versi }); }
    catch (e) { pesan(e, true); $('aplJudul').textContent = 'HukumApa ' + aplBaru.versi + ' tersedia'; }
    aplJalan = false; $('aplTombol').hidden = false; $('aplBar').hidden = true;
  });
  window.__TAURI__.event.listen('unduhan-aplikasi', ({ payload: k }) => {
    if (k.jumlah) { $('aplBar').max = k.jumlah; $('aplBar').value = k.selesai; }
    if (k.jumlah && k.selesai >= k.jumlah) { $('aplJudul').textContent = 'Memasang HukumApa ' + aplBaru.versi + '…'; $('aplBar').removeAttribute('value'); }
  });

  /* ---------- Tautan keluar ---------- */
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href^="http"]');
    if (!a) return;
    e.preventDefault();
    invoke('buka_resmi', { alamat: a.href }).catch(x => pesan(x, true));
  });

  function index(nodes, path, out) {
    for (const n of nodes) {
      if (n.jenis === 'pasal') out.push({ p: n, path, id: pid(n), teks: pasalTeks(n) });
      else index(n.isi || [], path.concat([{ jenis: n.jenis, nomor: n.nomor, judul: n.judul }]), out);
    }
  }
  // Lampiran yang sudah menjadi teks: l.bagian = butir berisi blok, seperti butir putusan. p.lampiran dan p.pdf hanya ada di ingatan.
  function indexLampiran(d, out) {
    for (const l of d.lampiran || []) for (const p of l.bagian || []) {
      p.lampiran = l.judul; p.pdf = l.pdf;
      out.push({ p, path: [{ jenis: 'lampiran', judul: l.judul }].concat(p.kelompok && p.kelompok !== p.nomor ? [{ jenis: 'lampiran', judul: p.kelompok }] : []), id: p.id, teks: pasalTeks(p) });
    }
  }
  const pid = p => p.id || 'pasal-' + p.nomor;
  // Letak pasal untuk hasil cari: BAB, Aturan Peralihan/Tambahan, atau naskah perubahan.
  const letak = x => x.path.filter(p => ['bab', 'aturan', 'perubahan', 'lampiran'].includes(p.jenis)).map(p => p.jenis === 'lampiran' ? p.judul : p.jenis === 'bab' && p.nomor ? 'BAB ' + p.nomor + ' · ' + p.judul : judulKapital(p.judul)).join(' · ');
  const judulKapital = t => String(t || '').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
  // Sel tabel: teks saja, atau {t, k: jumlah kolom, b: jumlah baris} untuk sel gabungan.
  const selTeks = c => typeof c === 'string' ? c : c.t;
  function pasalTeks(p) {
    if (p.blok) return p.blok.map(b => b.gambar ? b.gambar + ' (gambar, lihat PDF resmi)' : b.tabel ? (b.judul ? b.judul + '\n' : '') + b.tabel.map(r => r.map(selTeks).filter(Boolean).join(' | ')).join('\n') : '  '.repeat(b.inden || 0) + (b.label ? b.label + ' ' : '') + b.teks).join('\n');
    const out = [];
    if (p.pembuka) out.push(p.pembuka);
    for (const c of p.perubahan || []) {
      out.push((c.no ? c.no + '. ' : '') + (c.instruksi || ''));
      for (const x of c.pasal || []) out.push('Pasal ' + x.nomor + '\n' + pasalTeks({ ayat: x.ayat }));
    }
    for (const a of p.ayat) {
      out.push((a.nomor ? '(' + a.nomor + ') ' : '') + a.teks);
      for (const h of a.huruf || []) {
        out.push('  ' + h.label + '. ' + h.teks);
        for (const g of h.angka || []) {
          out.push('    ' + g.label + '. ' + g.teks);
          for (const z of g.sub || []) out.push('      ' + z.label + ' ' + z.teks);
        }
      }
      if (a.penutup) out.push(a.penutup);
    }
    return out.join('\n');
  }
  function penjelasanTeks(p) {
    return (p.penjelasan || []).map(e => (e.label ? e.label + ': ' : '') + e.isi.map(b => b.subjudul || (b.butir ? b.butir + '. ' : '') + (b.teks || '')).join('\n')).join('\n');
  }

  /* ---------- Kepala ---------- */
  function renderHead() {
    const pdf = REG.pdf_resmi[0];
    $('pdfBtn').href = pdf.url; $('pdfBtn').title = 'Buka ' + pdf.judul + ' di situs resmi (perlu internet)';
    $('regTitle').textContent = REG.singkatan;
    const putusan = !!REG.jenis_dokumen;
    $('regSub').textContent = putusan ? 'Diucapkan ' + REG.tanggal : REG.nomor ? REG.jenis + ' No. ' + REG.nomor + ' Tahun ' + REG.tahun : REG.jenis + ' · ' + REG.tahun;
    $('q').placeholder = putusan ? 'Cari di putusan… (kata atau 3.15)' : 'Cari di ' + REG.singkatan + '… (kata atau nomor pasal)';
    const mk = REG.jenis_dokumen === 'putusan-mk';
    $('balik').textContent = !putusan ? '← Perpustakaan' : mk ? '← Putusan MK' : '← Putusan pengadilan'; $('balik').href = !putusan ? '#beranda' : mk ? '#putusan-mk' : '#putusan-pengadilan';
    $('ckSemua').textContent = putusan ? 'Seluruh putusan' : 'Seluruh peraturan'; $('ckPjL').hidden = putusan;
    $('crumb').textContent = REG.singkatan;
    $('regRinci').hidden = putusan; $('regRinci').href = '#rincian/' + curSlug;
  }

  /* ---------- Unduh & cetak ---------- */
  // Pasal yang ditawarkan = pasal yang sedang terbaca di layar.
  let cetakPasal = null;
  function bukaCetak(on) {
    $('cetakPanel').hidden = !on; $('unduhBtn').setAttribute('aria-expanded', on);
    if (!on) return;
    updateActive();
    cetakPasal = PASAL[activeIdx] || null;
    $('ckPasal').hidden = !cetakPasal;
    $('ckPasalTeks').textContent = cetakPasal ? sebut(cetakPasal.p) + ' saja' : '';
    $('cetakPanel').elements.isi.value = 'semua';
  }
  $('unduhBtn').addEventListener('click', () => bukaCetak($('cetakPanel').hidden));
  document.addEventListener('click', e => { if (!e.target.closest('#cetakPanel,#unduhBtn')) bukaCetak(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('cetakPanel').hidden) { bukaCetak(false); $('unduhBtn').focus(); } });
  addEventListener('hashchange', () => bukaCetak(false));
  $('cetakPanel').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.currentTarget, cetak = !!e.submitter && e.submitter.dataset.c === 'cetak';
    const tombol = f.querySelectorAll('button');
    tombol.forEach(b => { b.disabled = true; });
    pesan('Menyiapkan PDF…');
    try {
      const r = await invoke('buat_pdf', {
        slug: curSlug, pasal: f.elements.isi.value === 'pasal' && cetakPasal ? cetakPasal.id : null, penjelasan: $('ckPj').checked,
        tanggal: new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }), cetak
      });
      bukaCetak(false);
      pesan(cetak ? 'PDF dibuka (' + r.halaman + ' halaman). Cetak dari sana dengan ' + (/Mac/.test(navigator.platform) ? '⌘P' : 'Ctrl+P') + '.' : 'Tersimpan di folder Unduhan: ' + r.nama + ' (' + r.halaman + ' halaman).');
    } catch (x) { pesan(x, true); }
    tombol.forEach(b => { b.disabled = false; });
  });

  /* ---------- Navigasi ---------- */
  function renderNav() {
    let h = REG.konsideran ? '<a class="sec" href="' + href('konsideran') + '">Konsideran</a>' : '';
    if (REG.pembukaan) h += '<a class="sec" href="' + href('pembukaan') + '">Pembukaan</a>';
    if (REG.batang) h += '<a class="sec" href="' + href('batang') + '">Batang Tubuh (Pasal 1–' + REG.batang.length + ')</a>';
    if (REG.lampiran_utama) h += '<a class="sec" href="' + href('lampiran-utama') + '">Lampiran: ' + esc(REG.lampiran_utama.singkat) + '</a>';
    const babNav = bab => {
      if (bab.status === 'dihapus') return '<a class="sec off" href="' + href(babId(bab)) + '">' + esc(NAMA.bab + ' ' + bab.nomor) + ' <small>(dihapus)</small></a>';
      const lbl = bab.jenis === 'bab' ? NAMA.bab + ' ' + bab.nomor : judulKapital(bab.judul);
      return '<div class="bab"><button aria-expanded="false"><span class="arr"></span><span><b>' + esc(lbl) + '</b><small>' + esc(bab.jenis === 'bab' ? bab.judul : (bab.sub || '')) + '</small></span></button><div class="kids">' + (bab.pengantar ? '<a class="pl" href="' + href(babId(bab)) + '">Pembukaan</a>' : '') + navKids(bab.isi) + '</div></div>';
    };
    REG.isi.forEach(n => {
      if (n.jenis === 'buku') h += '<div class="buku">' + esc(('Buku ' + n.nomor + ' — ' + n.judul).toUpperCase()) + '</div>' + n.isi.map(babNav).join('');
      else if (n.jenis === 'pasal') h += navKids([n]);   // UU pengubah: Pasal I, II tanpa BAB
      else h += babNav(n);
    });
    if (REG.lampiran && REG.lampiran.length) h += '<a class="sec" href="' + href('lampiran') + '">Lampiran</a>' + REG.lampiran.filter(l => l.bagian).map(l => '<div class="buku">' + esc(l.judul.toUpperCase()) + '</div>' + kelompokLampiran(l).map(k => {
      const [, no, judul] = k.judul.match(/^(BAB [IVX]+|Sasaran Strategis \d+)\.? (.*)$/) || [0, k.judul, ''];
      return '<div class="bab"><button aria-expanded="false"><span class="arr"></span><span><b>' + esc(no) + '</b><small>' + esc(judul) + '</small></span></button><div class="kids">' + navKids(k.isi) + '</div></div>';
    }).join('')).join('');
    if (REG.pengesahan) h += '<a class="sec" href="' + href('pengesahan') + '">Pengesahan</a>';
    if (REG.penjelasan_umum && REG.penjelasan_umum.length) h += '<a class="sec" href="' + href('penjelasan-umum') + '">Penjelasan Umum</a>';
    if (REG.lampiran_utama && REG.lampiran_utama.penjelasan_umum) h += '<a class="sec" href="' + href('penjelasan-umum-lampiran') + '">Penjelasan Umum ' + esc(REG.lampiran_utama.singkat) + '</a>';
    $('nav').innerHTML = h;
  }
  // Bagian lampiran yang berurutan dengan kelompok yang sama (BAB, Sasaran Strategis, tabel per daerah).
  function kelompokLampiran(l) {
    const out = [];
    for (const p of l.bagian) {
      const k = p.kelompok || l.judul;
      if (!out.length || out[out.length - 1].judul !== k) out.push({ judul: k, isi: [] });
      out[out.length - 1].isi.push(p);
    }
    return out;
  }
  $('nav').addEventListener('click', e => {
    const tg = e.target.closest('.pgrp .tg');
    if (tg) { const open = tg.closest('.pgrp').classList.toggle('open'); tg.setAttribute('aria-expanded', open); return; }
    const b = e.target.closest('.bab > button');
    if (b) { const open = b.parentElement.classList.toggle('open'); b.setAttribute('aria-expanded', open); return; }
    if (e.target.closest('a')) { clearSearch(); closeSide(); }
  });
  // Pasal yang mengubah UU lain (mis. Pasal 17 UU Cipta Kerja): "UU 26/2007 tentang Penataan Ruang".
  function ubahUU(p) {
    const c = (p.perubahan || []).find(c => c.target && (c.target.judul || c.target.peraturan));
    if (!c) return null;
    const t = c.target, tentang = (t.judul || '').split(' tentang ').slice(1).join(' tentang ');
    return { t, teks: (t.uu ? 'UU ' + t.uu : (t.peraturan ? regName(t.peraturan) : t.judul)) + (tentang ? ' tentang ' + tentang : '') };
  }
  function navKids(nodes) {
    let h = '';
    for (const n of nodes) {
      if (n.jenis === 'pasal') {
        const lv = n.versi && n.versi.length ? n.versi[n.versi.length - 1] : null;
        const sn = pengubah() ? '' : REG.status && REG.status.berlaku === false ? 'cabut' : akibatMK(n.riwayat || []) === 'batal' ? 'cabut' : lv && ST_VERSI[lv.status] !== 'ok' ? ST_VERSI[lv.status] : ['sebagian', 'syarat'].includes(akibatMK(n.riwayat || [])) ? 'mk' : !lv && (n.riwayat || []).some(x => !x.efek) ? 'ubah' : '';
        h += '<a class="pl' + (sn ? ' chg' + stCls(sn) : '') + '" href="' + href(pid(n)) + '" data-p="' + esc(pid(n)) + '">' + esc(sebut(n)) + (ubahUU(n) ? '<small class="mu">Mengubah ' + esc(ubahUU(n).teks) + '</small>' : '') + '</a>';
        const subs = (n.perubahan || []).filter(c => c.no).map(c => '<a class="pl sub" href="' + href(amdId(n, c)) + '">' + esc(c.no + '. ' + amdTarget(c)) + '</a>').join('');
        if (subs) { const i = h.lastIndexOf('<a class="pl'); h = h.slice(0, i) + '<div class="pgrp"><div class="prow">' + h.slice(i) + '<button class="tg" aria-expanded="false" aria-label="Butir perubahan Pasal ' + esc(n.nomor) + '"><span class="arr"></span></button></div><div class="pk">' + subs + '</div></div>'; }
      }
      else if (n.jenis === 'bagian') h += '<div class="bg">' + esc(NAMA.bagian + ' ' + n.nomor + ': ' + n.judul) + '</div>' + navKids(n.isi);
      else if (n.jenis === 'kelompok') h += '<div class="bg">' + esc(n.judul) + '</div>' + navKids(n.isi);
      else if (n.jenis === 'paragraf') h += '<div class="pg">' + esc(NAMA.paragraf + ' ' + n.nomor + ': ' + n.judul) + '</div>' + navKids(n.isi || []);
      else h += navKids(n.isi || []);
    }
    return h;
  }

  /* ---------- Tingkat bukti ---------- */
  const TINGKAT = { manusia: 'Diperiksa manusia', otomatis: 'Diperiksa otomatis', belum: 'Belum ditinjau' };
  // Hasil pemeriksaan di katalog hanya berlaku untuk versi yang sama dengan yang terpasang.
  function buktiReg() {
    const t = terpasang(curSlug), k = diKatalog(curSlug);
    return (k && (!t || k.versi === t.versi) && k.bukti) || (t && t.bukti) || { tingkat: 'belum' };
  }
  function renderBukti() {
    const b = buktiReg(), tm = b.temuan || [], ada = b.tanggal ? ' pada ' + new Date(b.tanggal + 'T12:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
    const ini = b.tingkat === 'manusia' ? 'Teks ini dibandingkan dengan PDF resmi oleh ' + b.oleh + ada + '. Cakupan: ' + b.lingkup + '.'
      : b.tingkat === 'otomatis' ? 'Program memeriksa teks ini' + ada + ' dan tidak menemukan ayat, huruf, atau angka yang terlompat, butir kosong, atau tanda salah baca yang lazim. Kalimatnya belum dibandingkan satu per satu dengan PDF resmi oleh manusia.'
      : tm.length ? 'Program menemukan ' + tm.length + ' tempat yang perlu dilihat manusia' + ada + '. Sebagian mungkin memang begitu di naskah aslinya, sebagian mungkin salah baca:' : 'Teks ini belum diperiksa.';
    return '<details class="bukti ' + esc(b.tingkat) + '"><summary>' + TINGKAT[b.tingkat] + (tm.length ? ' · ' + tm.length + ' tempat perlu dilihat' : '') + '</summary><p>' + esc(ini) + '</p>'
      + (tm.length ? '<ul>' + tm.map(t => '<li>' + esc(t) + '</li>').join('') + '</ul>' : '')
      + '<dl><dt>Diperiksa manusia</dt><dd>seseorang membandingkannya dengan PDF resmi.</dd><dt>Diperiksa otomatis</dt><dd>lolos pemeriksaan program saja.</dd><dt>Belum ditinjau</dt><dd>belum diperiksa, atau program menemukan hal yang belum dilihat manusia.</dd></dl></details>';
  }

  /* ---------- Isi ---------- */
  function renderContent() {
    const k = REG.konsideran;
    let h = '<header class="cover"><h1>' + esc(REG.judul) + '</h1>';
    h += '<div class="no">' + esc(REG.sebutan || REG.jenis + ' Nomor ' + REG.nomor + ' Tahun ' + REG.tahun) + '</div>';
    h += '<div class="ln">' + esc(REG.lembaran_negara) + '</div>';
    const st = REG.status || {}, putusan = !!REG.jenis_dokumen;
    if (putusan) h += '<div class="ln">Diucapkan ' + esc(REG.tanggal) + '</div><div class="card amar"><div class="lbl">' + esc(REG.hasil) + '</div>' + REG.ringkas.map(t => '<p>' + esc(t) + '</p>').join('') + '<p><a href="' + esc(href('amar')) + '">Baca bunyi amar lengkap →</a></p><small>Ringkasan ini dibuat HukumApa, bukan bagian dari putusan.</small></div>';
    else {
    h += '<div class="status"><span class="chip ' + (st.berlaku ? 'ok' : '') + '">' + (st.berlaku ? 'Berlaku' : 'Tidak berlaku') + '</span>';
    h += '<span class="chip">' + (REG.jumlah_pasal || PASAL.filter(x => !x.p.lampiran).length) + ' pasal</span>';
    if (st.catatan) h += '<span class="chip">' + esc(st.catatan) + '</span>';
    h += '</div>';
    if (!pengubah()) h += '<div class="legend" aria-label="Arti warna"><span class="lg st-ok">Berlaku</span><span class="lg st-ubah">Diubah</span><span class="lg st-sisip">Disisipkan</span><span class="lg st-cabut">Dicabut / dihapus / dibatalkan MK</span><span class="lg st-mk">Sebagian dibatalkan atau dimaknai MK</span></div>';
    h += renderBukti();
    }
    for (const u of st.perubahan || []) h += '<div class="amend"><b>Perubahan: </b>' + (u.slug && kenal(u.slug) ? '<a href="' + esc(link(u.slug)) + '">' + esc(u.peraturan) + '</a>' : esc(u.peraturan)) + (u.tanggal ? ' (' + esc(u.tanggal) + ')' : '') + '. ' + esc(u.catatan || '') + '</div>';
    if (REG.mengubah && REG.mengubah.length) {
      h += '<div class="amend"><b>' + esc(REG.label_mengubah || 'Undang-Undang ini mengubah:') + '</b><ul>' + REG.mengubah.map(m => '<li>' + targetLink(m.peraturan, m.bpk, m.judul) + (m.oleh ? ' <small>lewat ' + esc(m.oleh) + '</small>' : '') + '</li>').join('') + '</ul></div>';
    }
    h += '<div class="resmi"><p><b>Ini bukan naskah resmi.</b> ' + (REG.pdf_resmi.length > 1 ? 'Teks ini gabungan naskah asli dan perubahannya, disusun untuk memudahkan membaca.' : 'Teks ini disalin dari PDF agar mudah dibaca dan dicari.') + ' Untuk keperluan hukum, periksa PDF resminya:</p><ul>' + REG.pdf_resmi.map(p => '<li><a href="' + esc(p.url) + '">' + esc(p.judul) + ' ↗</a>' + (p.peran === 'pengubah' ? ' <small>pengubah</small>' : '') + '</li>').join('') + '</ul></div>';
    h += '</header>';

    if (REG.pembukaan) {
      h += '<section id="pembukaan"><div class="pembuka">PEMBUKAAN<br><small>(Preambule)</small></div><div class="card pembukaan">' + REG.pembukaan.map(t => '<p>' + esc(t) + '</p>').join('') + '</div></section>';
    }
    if (k) {
    h += '<section id="konsideran">';
    h += k.pembuka.map(t => '<div class="pembuka">' + esc(t) + '</div>').join('');
    const isi = t => t && String(t).trim(); const mnb = (k.menimbang || []).filter(isi), mng = (k.mengingat || []).filter(isi);
    h += '<div class="card"><div class="lbl">Menimbang</div>' + mnb.map((t, i) => '<div class="ay"><span class="n">' + (mnb.length > 1 ? 'abcdefghijklmnopqrstuvwxyz'[i] + '.' : '') + '</span><span>' + esc(t) + '</span></div>').join('') + '</div>';
    h += '<div class="card"><div class="lbl">Mengingat</div>' + mng.map((t, i) => '<div class="ay"><span class="n">' + (mng.length > 1 ? i + 1 + '.' : '') + '</span><span>' + esc(t) + '</span></div>').join('') + '</div>';
    h += (k.persetujuan || []).map(t => '<div class="pembuka" style="margin:6px 0">' + esc(t) + '</div>').join('');
    if (k.memutuskan) h += '<div class="card"><div class="lbl">Memutuskan</div><div class="ay"><span class="n"></span><span>Menetapkan: ' + esc(k.memutuskan) + '</span></div></div>';
    h += '</section>';
    }

    if (REG.batang) h += '<section id="batang"><div class="sec-t">Batang Tubuh</div>' + REG.batang.map(renderPasal).join('') + '</section>';
    const LU = REG.lampiran_utama;
    if (LU) {
      h += '<section id="lampiran-utama" class="lamp-h"><div class="sec-t">Lampiran</div><h2>' + esc(LU.judul) + '</h2>' + (LU.catatan ? '<div class="sec-s">' + esc(LU.catatan) + '</div>' : '');
      if (LU.menimbang && LU.menimbang.length) h += '<details class="card"><summary class="lbl">Menimbang dan Mengingat ' + esc(LU.singkat) + '</summary>' + LU.menimbang.map((t, i) => '<div class="ay"><span class="n">' + 'abcdefghijklmnop'[i] + '.</span><span>' + esc(t) + '</span></div>').join('') + (LU.mengingat || []).map(t => '<div class="ay"><span class="n">·</span><span>' + esc(t) + '</span></div>').join('') + '</details>';
      h += '</section>';
    }
    h += renderNodes(REG.isi);

    if (REG.penutup) h += '<div class="card"><div class="ay"><span class="n"></span><span>' + esc(REG.penutup) + '</span></div></div>';
    if (REG.lampiran && REG.lampiran.length) {
      h += '<section id="lampiran"><div class="sec-t">Lampiran</div>' + REG.lampiran.map(renderLampiran).join('') + '</section>';
    }
    const s = REG.pengesahan;
    if (s) {
      h += '<section id="pengesahan"><div class="sec-t">Pengesahan</div><div class="card sah">';
      for (const [lbl, x] of [['Disahkan', s.disahkan], ['Diundangkan', s.diundangkan]]) if (x) h += '<div>' + esc(lbl + ' di ' + x.tempat) + '<br>pada tanggal ' + esc(x.tanggal) + '<br>' + esc(x.jabatan) + '<b>' + esc(x.nama) + '</b></div>';
      h += '</div></section>';
    }
    if (REG.penjelasan_umum && REG.penjelasan_umum.length) {
      h += '<section id="penjelasan-umum"><div class="sec-t">Penjelasan Umum</div><div class="sec-s">Bagian dari Penjelasan atas ' + esc(/^Peraturan (Pemerintah|Presiden)$/.test(REG.jenis) ? REG.jenis : 'Undang-Undang') + ' ini</div><div class="card">' + REG.penjelasan_umum.map(t => '<p style="text-align:justify">' + esc(t) + '</p>').join('') + '</div></section>';
    }
    if (LU && LU.penjelasan_umum && LU.penjelasan_umum.length) h += '<section id="penjelasan-umum-lampiran"><div class="sec-t">Penjelasan Umum ' + esc(LU.singkat) + '</div><div class="card">' + LU.penjelasan_umum.map(t => '<p style="text-align:justify">' + esc(t) + '</p>').join('') + '</div></section>';
    h += '<p class="sec-s" style="margin-top:40px">' + esc(REG.sumber || '') + '</p>';
    $('content').innerHTML = h;
    pasalEls = PASAL.map(x => document.getElementById(x.id));
    setupVersions();
    pasangSemuaTanda();
  }
  const VER_DIFF_CACHE = new WeakMap();
  $('content').addEventListener('click', e => {
    const b = e.target.closest('.pj-btn');
    if (b) {
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', open);
      $(b.getAttribute('aria-controls')).hidden = !open;
      return;
    }
    const cp = e.target.closest('.cp');
    if (cp && cp.dataset.cp) { const f = COPY.get(cp.dataset.cp); if (f) salin(f(), cp); return; }
    const vd = e.target.closest('.ver-diff');
    if (vd) {
      const ver = vd.closest('.ver'), on = vd.getAttribute('aria-pressed') !== 'true';
      vd.setAttribute('aria-pressed', String(on));
      toggleVerDiff(ver, on);
      return;
    }
    const v = e.target.closest('.ver-btn');
    if (v) verGo(v.closest('.ver'), +v.dataset.d);
  });

  // l.bagian = teksnya, l.berkas = [{nama, url}] PDF resminya. Tanpa keduanya, tautannya ke PDF utama.
  function renderLampiran(l) {
    const berkas = l.pdf ? [{ nama: 'Buka PDF resmi ' + l.judul, url: l.pdf }] : l.berkas || [{ nama: 'Buka PDF resmi peraturan ini', url: REG.pdf_resmi[0].url }];
    const tautan = '<p class="lp-b">' + berkas.map(b => '<a href="' + esc(b.url) + '">' + esc(b.nama) + ' ↗</a>').join('') + '</p>';
    const gambar = (l.bagian || []).some(p => p.blok.some(b => b.gambar));
    let h = '<div class="card lp"><p><b>' + esc(l.judul) + '.</b> ' + esc(l.isi) + '</p>' + (l.catatan ? '<p class="lp-k">' + esc(l.catatan) + '</p>' : '')
      + (l.bagian ? (gambar ? '<p class="lp-k">Gambar tidak disalin. Tautannya membuka halaman aslinya di PDF resmi.</p>' : '') : '<p class="lp-k">Isi lampiran ini belum diubah menjadi teks. Baca di PDF resminya (perlu internet):</p>') + tautan + '</div>';
    if (l.bagian) h += kelompokLampiran(l).map(k => '<div class="bab-h"><div class="k">' + esc(l.judul.toUpperCase()) + '</div><h2>' + esc(k.judul) + '</h2></div>' + k.isi.map(renderPasal).join('')).join('');
    return h;
  }
  function renderNodes(nodes) {
    return nodes.map(n => {
      if (n.jenis === 'pasal') return renderPasal(n);
      let h;
      if (n.jenis === 'buku') h = '<div class="buku-h"><div class="k">' + esc('BUKU ' + n.nomor.toUpperCase()) + '</div><h2>' + esc(n.judul) + '</h2></div>';
      else if (n.jenis === 'bab' || n.jenis === 'aturan' || n.jenis === 'perubahan') h = babHead(n);
      else if (n.jenis === 'kelompok') h = '<div class="bag-h" id="' + esc(n.id) + '"><h3>' + esc(n.judul) + '</h3></div>';
      else if (n.jenis === 'bagian') h = '<div class="bag-h"><div class="k">' + esc('BAGIAN ' + n.nomor.toUpperCase()) + '</div><h3>' + esc(n.judul) + '</h3></div>';
      else h = '<div class="par-h"><div class="k">' + esc('PARAGRAF ' + n.nomor) + '</div><h4>' + esc(n.judul) + '</h4></div>';
      if (n.judul_lama) h += '<div class="ver-note">Judul diubah' + (n.perubahan ? ' oleh ' + esc(n.perubahan.oleh) : '') + '. Judul lama: “' + esc(n.judul_lama) + '”.' + (n.perubahan && n.perubahan.tautan ? ' <a href="#' + esc(n.perubahan.tautan) + '">Lihat ketentuan pengubahnya →</a>' : '') + '</div>';
      return h + renderNodes(n.isi || []) + babTail(n);
    }).join('');
  }

  // Judul BAB, Aturan Peralihan/Tambahan, atau satu naskah perubahan. n.catatan, n.asli (bunyi naskah asli), n.tautan,
  // n.pengantar dan n.penutup (naskah perubahan).
  const babId = n => n.id || (n.jenis === 'bab' && n.nomor ? 'bab-' + n.nomor : 'bag-' + String(n.judul).toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  function babHead(n) {
    const k = n.jenis === 'bab' && n.nomor ? 'BAB ' + n.nomor : n.jenis === 'perubahan' ? 'NASKAH PERUBAHAN' : '';
    let h = '<div class="bab-h' + (n.status === 'dihapus' ? ' off' : '') + '" id="' + esc(babId(n)) + '">' + (k ? '<div class="k">' + esc(k) + '</div>' : '') + '<h2>' + esc(n.judul) + '</h2>' + (n.sub ? '<div class="bab-s">' + esc(n.sub) + '</div>' : '') + '</div>';
    if (n.catatan || n.asli) {
      h += '<div class="ver-note">' + esc(n.catatan || '') + (n.tautan ? ' <a href="#' + esc(n.tautan) + '">Lihat naskah perubahannya →</a>' : '');
      if (n.asli && n.asli.length) h += '<details class="asli"><summary>Bunyi naskah asli 1945</summary>' + n.asli.map(t => '<p>' + esc(t) + '</p>').join('') + '</details>';
      h += '</div>';
    }
    if (n.pengantar) h += '<div class="card">' + n.pengantar.map(t => '<p class="pgt">' + esc(t) + '</p>').join('') + '</div>';
    return h;
  }
  function babTail(n) {
    return n.penutup && n.penutup.length ? '<div class="card ptp">' + n.penutup.map(t => '<p>' + esc(t) + '</p>').join('') + '</div>' : '';
  }

  // Versi pasal: p.versi = [{label, sumber, berlaku, status, ayat, penjelasan?, catatan?}], urut dari paling lama ke paling baru.
  // p.ayat selalu sama dengan versi terakhir (dipakai pencarian).
  const ST_VERSI = { asli: 'ok', diubah: 'ubah', disisipkan: 'sisip', dicabut: 'cabut', dihapus: 'cabut' };
  const STATUS_VERSI = { asli: 'Asli', diubah: 'Diubah', dicabut: 'Dicabut', dihapus: 'Dihapus', disisipkan: 'Disisipkan' };
  const TANDA = ['', 'Perubahan Pertama', 'Perubahan Kedua', 'Perubahan Ketiga', 'Perubahan Keempat'];
  const tandaHtml = t => t && t.length ? ' <sup class="tanda" title="' + esc(t.map(k => TANDA[k]).join(' dan ')) + '">' + esc(t.map(k => '*'.repeat(k)).join('/') + ')') + '</sup>' : '';
  // Status tiap ayat/huruf dibanding versi sebelumnya: '' (tetap), 'ubah', 'sisip', 'cabut'.
  const DIHAPUS = /^\(?dihapus\)?\.?$/i;
  const sama = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function stBanding(x, prevList, key, i) {
    if (x && DIHAPUS.test(String(x.teks || '').trim())) return 'cabut';
    if (!prevList) return '';
    const k = x[key];
    const q = k != null && k !== '' ? prevList.find(y => String(y[key]) === String(k)) : prevList[i];
    if (!q) return 'sisip';
    return sama(x, q) ? '' : 'ubah';
  }
  const stCls = st => st ? ' st-' + st : '';
  // Peta nomor pasal peraturan aktif (huruf kecil -> entri PASAL) untuk tautan silang & pratinjau.
  function petaPasalAktif() {
    if (REG._pmap) return REG._pmap;
    const m = new Map();
    for (const x of PASAL) {
      if (x.p && x.p.nomor && !x.p.lampiran) {
        const k = String(x.p.nomor).toLowerCase();
        if (!m.has(k)) m.set(k, x);
      }
    }
    REG._pmap = m;
    return m;
  }
  // Ubah rujukan "Pasal X" dan "UU/PP/Perpres Nomor X Tahun Y" di teks yang sudah di-escape menjadi tautan halus.
  function tautanSilang(escapedHtml) {
    if (!REG || REG.jenis_dokumen) return escapedHtml;
    const pmap = petaPasalAktif();
    let out = escapedHtml.replace(/\b(Undang-Undang|UU|Peraturan Pemerintah|PP|Peraturan Presiden|Perpres)\s+(?:Nomor|No\.?)\s+(\d+)\s+Tahun\s+(\d{4})\b/g, (all, jRaw, no, th) => {
      const j = /Pemerintah/i.test(jRaw) || jRaw === 'PP' ? 'Peraturan Pemerintah' : /Presiden/i.test(jRaw) || jRaw === 'Perpres' ? 'Peraturan Presiden' : 'Undang-Undang';
      const target = KAT.peraturan.find(r => r.jenis === j && String(r.nomor) === no && String(r.tahun) === th);
      if (!target || target.slug === curSlug) return all;
      return '<a class="xref" href="' + esc(link(target.slug)) + '" data-xslug="' + esc(target.slug) + '">' + all + '</a>';
    });
    out = out.replace(/(<a\b[^>]*>.*?<\/a>)|\b(Pasal\s+(\d+[A-Za-z]?)(?:\s+ayat\s+\(\d+\))?)\b/g, (all, tag, frasa, no) => {
      if (tag) return tag;
      const target = pmap.get(no.toLowerCase());
      if (!target) return all;
      return '<a class="xref" href="' + esc(href(target.id)) + '" data-xslug="' + esc(curSlug) + '" data-xpasal="' + esc(target.id) + '">' + frasa + '</a>';
    });
    return out;
  }
  // Diff tingkat kata (LCS ringan) untuk mode "Bandingkan" pada riwayat versi pasal.
  function diffKata(lama, baru) {
    const a = String(lama || '').split(/(\s+)/), b = String(baru || '').split(/(\s+)/);
    if (a.length * b.length > 160000) return '<del class="df-del">' + esc(lama) + '</del> <ins class="df-ins">' + esc(baru) + '</ins>';
    const m = a.length, n = b.length, dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0, out = '', del = '', ins = '';
    const flush = () => {
      if (del) { out += '<del class="df-del">' + esc(del) + '</del>'; del = ''; }
      if (ins) { out += '<ins class="df-ins">' + esc(ins) + '</ins>'; ins = ''; }
    };
    while (i < m && j < n) {
      if (a[i] === b[j]) { flush(); out += esc(a[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { del += a[i++]; }
      else { ins += b[j++]; }
    }
    while (i < m) del += a[i++];
    while (j < n) ins += b[j++];
    flush();
    return out.replace(/\n/g, '<br>');
  }
  function renderAyat(ayat, prev, modeDiff = false) {
    // Tingkat: ayat > huruf > angka > sub > sub2. Label "a" atau "1" diberi titik; label yang sudah berakhiran ")" atau "." dibiarkan.
    const lb = l => esc(l) + (/[.)]$/.test(String(l)) ? '' : '.');
    const pad = n => '<span></span>'.repeat(n);
    const fmt = (teks, teksLama) => modeDiff && teksLama != null && teksLama !== teks ? diffKata(teksLama, teks) : tautanSilang(esc(teks).replace(/\n/g, '<br>'));
    const row = (lvl, label, teks, st, teksLama) => '<div class="ay l' + lvl + stCls(st) + '">' + pad(lvl) + '<span class="n">' + lb(label) + '</span><span>' + fmt(teks, teksLama) + '</span></div>';
    const pen = (lvl, t) => t ? '<div class="ay l' + lvl + '">' + pad(lvl) + '<span></span><span>' + tautanSilang(esc(t)) + '</span></div>' : '';
    let h = '';
    ayat.forEach((a, ia) => {
      const sa = stBanding(a, prev, 'nomor', ia);
      const pa = prev && sa === 'ubah' ? (a.nomor != null ? prev.find(y => String(y.nomor) === String(a.nomor)) : prev[ia]) : null;
      const aTeksSama = pa && pa.teks === a.teks;
      h += '<div class="ay' + stCls(sa === 'ubah' && aTeksSama ? '' : sa) + '"><span class="n">' + (a.nomor ? '(' + a.nomor + ')' : '') + '</span><span>' + fmt(a.teks, pa && !aTeksSama ? pa.teks : null) + tandaHtml(a.tanda) + '</span></div>';
      (a.huruf || []).forEach((x, ix) => {
        const sx = sa === 'sisip' ? '' : sa === 'ubah' && pa ? stBanding(x, pa.huruf || [], 'label', ix) : DIHAPUS.test(String(x.teks || '').trim()) ? 'cabut' : '';
        const px = pa && sx === 'ubah' ? (pa.huruf || []).find(y => String(y.label) === String(x.label)) : null;
        h += row(1, x.label, x.teks, sx, px && px.teks !== x.teks ? px.teks : null);
        for (const g of x.angka || []) {
          h += row(2, g.label, g.teks);
          for (const z of g.sub || []) {
            h += row(3, z.label, z.teks);
            for (const w of z.sub2 || []) h += row(4, w.label, w.teks);
            h += pen(3, z.penutup);
          }
          h += pen(2, g.penutup);
        }
        h += pen(1, x.penutup);
      });
      if (a.penutup) h += '<div class="ay"><span></span><span>' + tautanSilang(esc(a.penutup)) + '</span></div>';
    });
    return h;
  }

  const PJ_LBL = { ubah: 'diubah', sisip: 'baru', cabut: 'dicabut' };
  function renderPenjelasan(pj, pid, st, prev) {
    let h = '<button class="pj-btn' + stCls(st) + '" aria-expanded="false" aria-controls="' + esc(pid) + '"><span>▶</span> Penjelasan' + (st ? ' <em>(' + PJ_LBL[st] + ')</em>' : '') + '</button><div class="pj' + stCls(st) + '" id="' + esc(pid) + '" hidden>';
    for (const e of pj) {
      const se = st === 'ubah' && prev ? (prev.find(q => q.label === e.label) ? (sama(prev.find(q => q.label === e.label), e) ? '' : 'ubah') : 'sisip') : '';
      if (e.label) h += '<div class="pl' + stCls(se) + '">' + esc(e.label) + (se ? ' <em>(' + PJ_LBL[se] + ')</em>' : '') + '</div>';
      for (const b of e.isi) {
        if (b.subjudul) h += '<div class="sj">' + esc(b.subjudul) + '</div>';
        else if (b.butir) h += '<p class="bt"><span>' + esc(b.butir) + '.</span><span>' + esc(b.teks) + '</span></p>';
        else h += '<p' + (b.teks === 'Cukup jelas.' ? ' class="cj"' : '') + '>' + esc(b.teks) + '</p>';
      }
    }
    return h + '</div>';
  }
  function verLabel(v, i, n) {
    return 'Versi ' + (i + 1) + ' dari ' + n + ' · ' + (STATUS_VERSI[v.status] || v.status || '') + (v.sumber ? ' · ' + v.sumber : '') + (v.berlaku ? ' · berlaku ' + v.berlaku : '');
  }
  // Rujukan kutipan: "Pasal 17 angka 29 Lampiran Undang-Undang Nomor 6 Tahun 2023 tentang ..."
  const COPY = new Map();
  function rujukan() {
    if (/Dasar/.test(REG.jenis || '') && REG.judul) return REG.judul;
    const dasar = (REG.lampiran_utama ? 'Lampiran ' : '') + REG.jenis + (REG.nomor ? ' Nomor ' + REG.nomor + ' Tahun ' + REG.tahun : ' Tahun ' + REG.tahun) + (REG.judul ? ' tentang ' + REG.judul : '');
    const perub = (REG.status && REG.status.perubahan || []).filter(u => u.peraturan && !/Putusan MK/i.test(u.peraturan) && !/Mencabut/i.test(u.catatan || ''));
    if (perub.length && !/Perubahan/i.test(REG.judul || '')) {
      return dasar + ' (sebagaimana terakhir diubah oleh ' + perub[perub.length - 1].peraturan + ')';
    }
    return dasar;
  }
  // b.kepala = jumlah baris judul kolom. Sel yang memenuhi semua kolom adalah judul kelompok baris.
  function renderTabel(b) {
    const lebar = Math.max(...b.tabel.map(r => r.reduce((n, c) => n + (c.k || 1), 0))), kepala = b.kepala || 0;
    const baris = (r, i) => '<tr>' + r.map((c, j) => {
      const t = selTeks(c), tag = i < kepala ? 'th' : 'td';
      const cls = i < kepala ? '' : c.k === lebar ? 'jd' : j && /^[<≥≤(]?\d[\d.,]*\)?$/.test(t) ? 'ang' : '';
      const isi = t.includes('\n') ? t.split('\n').map(x => '<span class="br' + (/^(•|\w{1,2}\.) /.test(x) ? ' bt' : '') + '">' + esc(x) + '</span>').join('') : esc(t);
      return '<' + tag + (cls ? ' class="' + cls + '"' : '') + (c.k > 1 ? ' colspan="' + c.k + '"' : '') + (c.b > 1 ? ' rowspan="' + c.b + '"' : '') + '>' + isi + '</' + tag + '>';
    }).join('') + '</tr>';
    return (b.judul ? '<p class="tb-j">' + esc(b.judul) + '</p>' : '') + '<div class="tb-w" tabindex="0"><table class="tb-p">'
      + (kepala ? '<thead>' + b.tabel.slice(0, kepala).map(baris).join('') + '</thead>' : '') + '<tbody>' + b.tabel.slice(kepala).map((r, i) => baris(r, i + kepala)).join('') + '</tbody></table></div>';
  }
  // Isi satu butir putusan: alinea berlabel atau tidak, dan tabel.
  function renderBlok(b) {
    if (b.tabel) return renderTabel(b);
    if (b.gambar) return '<p class="bl gbr"><span>' + esc(b.gambar) + '</span><a href="' + esc(b.url) + '">Lihat gambarnya di PDF resmi, hlm. ' + b.hal + ' ↗</a></p>';
    return '<p class="bl' + (b.label ? ' lb' : '') + (b.tengah ? ' tg' : '') + (b.tebal ? ' tb-l' : '') + '"' + (b.inden ? ' style="--i:' + b.inden + '"' : '') + '>' + (b.label ? '<span class="n">' + esc(b.label) + '</span><span>' + esc(b.teks) + '</span>' : esc(b.teks)) + '</p>';
  }
  const cpBtn = key => '<button class="cp" data-cp="' + esc(key) + '" aria-label="Salin untuk dikutip">Salin</button>';
  async function salin(text, btn) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
    }
    btn.textContent = ok ? 'Tersalin' : 'Gagal menyalin'; btn.classList.toggle('ok', ok);
    setTimeout(() => { btn.textContent = 'Salin'; btn.classList.remove('ok'); }, 1800);
  }
  /* ---------- Putusan MK pada pasal ---------- */
  // efek: batal | sebagian | syarat. usang = pasal diubah sesudah putusan, jadi bunyi sekarang belum tentu yang diuji.
  const MK = { batal: 'Dibatalkan MK', sebagian: 'Sebagian dibatalkan MK', syarat: 'Dimaknai MK', usang: 'Pernah diuji MK' };
  const MK_DASAR = {
    putusan: 'Amar dibaca dari PDF putusan di situs MK.', ikhtisar: 'Amar dibaca dari ikhtisar putusan di situs MK.', risalah: 'Amar dibaca dari risalah sidang pengucapan putusan di situs MK.',
    anotasi: 'Amar dibaca dari buku Anotasi undang-undang terbitan MK.', resmi: 'Dicatat dari sumber resmi; berkas putusannya belum ditautkan.', belum: 'Belum dicocokkan dengan naskah putusan.' };
  const akibatMK = r => { const ada = r.filter(x => x.efek).map(x => x.usang ? 'usang' : x.efek); return Object.keys(MK).find(k => ada.includes(k)) || ''; };
  const mkCls = k => k === 'batal' ? ' st-cabut' : ' st-mk';
  function renderRiwayat(x) {
    let h = '<div class="riwayat' + (x.efek ? mkCls(x.usang ? 'usang' : x.efek) : '') + '"><b>' + esc(x.efek ? MK[x.usang ? 'usang' : x.efek] : x.jenis) + '</b> ' + (x.efek ? 'lewat ' : 'oleh ') + esc(x.oleh) + (x.tanggal ? ' (' + esc(x.tanggal) + ')' : '') + (x.catatan ? '. ' + esc(x.catatan) : '');
    if (x.usang) h += '<p>Pasal ini diubah sesudah putusan itu. Bunyi sekarang bisa berbeda dari yang diuji MK.</p>';
    if (x.efek) h += '<small>' + (x.tautan ? '<a href="' + esc(x.tautan) + '">Buka ' + ({ risalah: 'risalah sidang', ikhtisar: 'ikhtisar putusan', anotasi: 'buku Anotasi' }[x.dasar] || 'putusan') + ' di situs MK ↗</a> ' : '') + esc(MK_DASAR[x.dasar] || MK_DASAR.belum) + '</small>';
    return h + '</div>';
  }
  function renderPasal(p) {
    const id = pid(p);
    if (p.blok) {
      COPY.set(id, () => p.lampiran ? p.lampiran + ' ' + rujukan().replace(/^Lampiran /, '') + ', ' + p.nomor + '\n\n' + pasalTeks(p) : REG.sebutan + ', ' + (p.nomor[0] === '[' ? 'paragraf ' : 'bagian ') + p.nomor + '\n\n' + pasalTeks(p));
      const url = (p.pdf || REG.pdf_resmi[0].url) + '#page=' + p.hal;
      return '<article class="pasal putusan' + (p.blok.some(b => b.tabel && b.tabel[0].reduce((n, c) => n + (c.k || 1), 0) > 6) ? ' lebar' : '') + '" id="' + esc(id) + '"><div class="no"><a href="' + esc(href(id)) + '">' + esc(p.nomor) + '</a>' + cpBtn(id) + alatPasal(id) + '<a class="hal" href="' + esc(url) + '" title="Buka halaman ini di PDF resmi (perlu internet)">PDF hlm. ' + p.hal + ' ↗</a></div>' + p.blok.map(renderBlok).join('') + '</article>';
    }
    COPY.set(id, () => 'Pasal ' + p.nomor + (p.id && p.id.startsWith('batang-') ? ' ' + rujukan().replace(/^Lampiran /, '') : ' ' + rujukan()) + '\n\n' + pasalTeks(p));
    const r = p.riwayat || [];
    const V = p.versi && p.versi.length > 1 ? p.versi : null;
    const last = p.versi && p.versi.length ? p.versi[p.versi.length - 1] : null;
    const mk = akibatMK(r), stV = last ? ST_VERSI[last.status] || 'ok' : 'ok';
    const stP = pengubah() ? '' : REG.status && REG.status.berlaku === false || mk === 'batal' ? 'cabut' : stV !== 'ok' ? stV : mk && mk !== 'usang' ? 'mk' : r.some(x => !x.efek) && !last ? 'ubah' : 'ok';
    let h = '<article class="pasal' + stCls(stP) + '" id="' + esc(id) + '"><div class="no"><a href="' + esc(href(id)) + '">Pasal ' + esc(p.nomor) + '</a>' + cpBtn(id) + alatPasal(id);
    if (last && last.status !== 'asli') h += '<span class="tag' + stCls(stP) + '">' + esc(STATUS_VERSI[last.status] || last.status) + '</span>';
    else if (r.some(x => !x.efek)) h += '<span class="tag' + stCls(stP) + '">' + esc(r.filter(x => !x.efek).pop().jenis || 'Diubah') + '</span>';
    else if (stP === 'ok') h += '<span class="tag st-ok">Berlaku</span>';
    if (mk) h += '<span class="tag' + mkCls(mk) + '">' + MK[mk] + '</span>';
    if (stP === 'cabut' && REG.status && REG.status.berlaku === false) h += '<span class="tag st-cabut">' + (REG.jenis === 'Peraturan Pemerintah' ? 'PP' : REG.jenis === 'Peraturan Presiden' ? 'Perpres' : 'UU') + ' dicabut</span>';
    h += '</div>';
    if (V) {
      h += '<div class="ver" data-pid="' + esc(id) + '"><div class="ver-bar"><button class="ver-btn" data-d="-1" aria-label="Versi lebih lama">‹</button><div class="ver-lbl" aria-live="polite">' + esc(verLabel(last, V.length - 1, V.length)) + '</div><button class="ver-btn" data-d="1" aria-label="Versi lebih baru">›</button><button type="button" class="ver-diff" aria-pressed="false" title="Tampilkan perbandingan kata dengan versi sebelumnya">Bandingkan</button></div><div class="ver-track" tabindex="0" aria-label="Riwayat versi Pasal ' + esc(p.nomor) + '">';
      V.forEach((v, i) => {
        const sv = ST_VERSI[v.status] || 'ok';
        h += '<div class="ver-slide' + stCls(sv) + '" data-lbl="' + esc(verLabel(v, i, V.length)) + '">';
        if (v.catatan) h += '<div class="ver-note">' + esc(v.catatan) + (v.tautan ? ' <a href="#' + esc(v.tautan) + '">' + (v.tautan.startsWith('perubahan-uud') ? 'Lihat naskah ' + esc(v.sumber) : 'Lihat ketentuan pengubahnya') + ' →</a>' : '') + '</div>';
        h += '<div class="ver-body">' + ((v.status === 'dicabut' || v.status === 'dihapus') && !(v.ayat || []).length ? '<p class="ver-off">Pasal ini ' + v.status + (v.sumber ? ' oleh ' + esc(v.sumber) : '') + '.</p>' : renderAyat(v.ayat || [], i && V[i - 1].ayat && V[i - 1].ayat.length ? V[i - 1].ayat : null)) + '</div>';
        const pj = v.penjelasan || (v.status === 'asli' ? p.penjelasan : null);
        const pjPrev = i ? (V[i - 1].penjelasan || (V[i - 1].status === 'asli' ? p.penjelasan : null)) : null;
        const spj = !i ? (v.status === 'disisipkan' ? 'sisip' : '') : !pjPrev || !pjPrev.length ? 'sisip' : sama(pj, pjPrev) ? '' : 'ubah';
        if (pj && pj.length) h += renderPenjelasan(pj, 'pj-' + p.nomor + '-v' + i, spj, pjPrev);
        else if (pjPrev && pjPrev.length && (v.status === 'dihapus' || v.status === 'dicabut')) h += '<p class="ver-off st-cabut-t">Penjelasan pasal ini ikut tidak berlaku.</p>';
        h += '</div>';
      });
      h += '</div><div class="ver-dots">' + V.map((v, i) => '<span' + (i === V.length - 1 ? ' class="on"' : '') + '></span>').join('') + '</div></div>';
      h += r.map(renderRiwayat).join('');
      return h + '</article>';
    }
    if (last && last.catatan) h += '<div class="ver-note">' + esc(last.catatan) + (last.tautan ? ' <a href="#' + esc(last.tautan) + '">Lihat ketentuan pengubahnya →</a>' : '') + '</div>';
    const uu = ubahUU(p);
    if (uu) h += '<div class="mengubah">Pasal ini mengubah ' + targetLink(uu.t.peraturan, uu.t.bpk, uu.teks) + '</div>';
    if (p.pembuka) h += '<div class="ay"><span class="n"></span><span>' + esc(p.pembuka) + '</span></div>';
    for (const c of p.perubahan || []) h += renderPerubahan(p, c);
    h += renderAyat(p.ayat);
    if (p.ke) h += '<div class="amd-go"><a href="#' + esc(p.ke) + '">' + esc(p.ke_teks || 'Lihat ' + (p.ke.includes('/peralihan-') ? 'Aturan Peralihan ' : p.ke.includes('/tambahan-') ? 'Aturan Tambahan ' : '') + 'Pasal ' + (p.ke.split(/pasal-|peralihan-|tambahan-/)[1] || p.nomor) + ' dalam ' + regName(p.ke.split('/')[0])) + ' (semua versi) →</a></div>';
    h += r.map(renderRiwayat).join('');
    if (p.penjelasan && p.penjelasan.length) h += renderPenjelasan(p.penjelasan, 'pj-' + id);
    return h + '</article>';
  }

  /* ---------- Pasal yang mengubah peraturan lain ---------- */
  // p.perubahan = [{no, aksi: ubah|hapus|sisip|penjelasan, instruksi, target:{peraturan (slug)|null, bpk, judul, pasal}, pasal:[{nomor, ayat}], penjelasan}]
  const amdId = (p, c) => 'p' + String(p.nomor).toLowerCase() + '-' + (c.no ?? 'x');
  const regName = slug => (kenal(slug) || {}).singkatan || slug;
  function amdTarget(c) { return 'Pasal ' + c.target.pasal + ' ' + (c.target.peraturan ? regName(c.target.peraturan) : ''); }
  function targetLink(slug, bpk, judul, anchor, text) {
    if (slug && kenal(slug)) return '<a href="' + esc(link(slug, anchor)) + '">' + esc(text || judul) + '</a>';
    if (bpk) return '<a href="#direktori/' + esc(bpk) + '">' + esc(text || judul) + '</a> <small>(teks belum tersedia, lihat di direktori)</small>';
    return esc(text || judul);
  }
  const AKSI = { ubah: 'Lihat bunyi terbaru', hapus: 'Lihat riwayat', sisip: 'Lihat pasal sisipan', penjelasan: 'Lihat pasal dan penjelasan barunya' };
  function renderPerubahan(p, c) {
    const id = amdId(p, c), t = c.target || {};
    let h = '<div class="amd" id="' + esc(id) + '">';
    COPY.set(id, () => 'Pasal ' + p.nomor + ' angka ' + c.no + ' ' + rujukan() + '\n\n' + c.no + '. ' + c.instruksi + (c.pasal || []).map(x => '\n\nPasal ' + x.nomor + '\n' + pasalTeks({ ayat: x.ayat })).join(''));
    if (c.no) h += '<div class="amd-i"><span class="n">' + esc(c.no) + '.</span><span>' + esc(c.instruksi) + '</span>' + cpBtn(id) + '</div>';
    const nm = t.pasal ? 'Pasal ' + t.pasal + ' ' : '';
    const txt = t.peraturan ? (t.pasal ? (AKSI[c.aksi] || 'Lihat') + ' ' + nm + regName(t.peraturan) : 'Buka ' + regName(t.peraturan)) + ' →' : nm + (t.judul || '');
    if (t.peraturan || t.bpk || t.judul) h += '<div class="amd-go">' + targetLink(t.peraturan, t.bpk, t.judul, t.pasal ? 'pasal-' + t.pasal : null, txt) + '</div>';
    const head = n => n.jenis === 'pasal' ? '<div class="amd-q"><div class="amd-pt">Pasal ' + esc(n.nomor) + '</div>' + renderAyat(n.ayat) + '</div>'
      : '<div class="amd-h"><div class="k">' + esc((NAMA[n.jenis] || n.jenis) + ' ' + n.nomor) + '</div><div>' + esc(n.judul) + '</div></div>' + (n.isi || []).map(head).join('');
    if (c.isi) h += c.isi.map(head).join('');
    else for (const x of c.pasal || []) h += head(Object.assign({ jenis: 'pasal' }, x));
    if (c.penjelasan && c.penjelasan.length) h += renderPenjelasan(c.penjelasan, 'pj-' + id);
    return h + '</div>';
  }

  /* ---------- Geser versi pasal ---------- */
  function verIndex(track) { return Math.round(track.scrollLeft / track.clientWidth) || 0; }
  function verUpdate(ver) {
    const track = ver.querySelector('.ver-track'), slides = track.children, i = Math.min(slides.length - 1, Math.max(0, verIndex(track)));
    ver.querySelector('.ver-lbl').textContent = slides[i].dataset.lbl;
    ver.querySelectorAll('.ver-dots span').forEach((d, k) => d.classList.toggle('on', k === i));
    const [prev, next] = ver.querySelectorAll('.ver-btn');
    prev.disabled = i === 0; next.disabled = i === slides.length - 1;
    ver.classList.toggle('old', i < slides.length - 1);
  }
  function setupVersions() {
    const vers = document.querySelectorAll('.ver');
    if (!vers.length) return;
    requestAnimationFrame(() => vers.forEach(ver => {
      const track = ver.querySelector('.ver-track');
      track.scrollLeft = track.scrollWidth; // mulai dari versi terbaru
      verUpdate(ver);
      let t; track.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => verUpdate(ver), 60); }, { passive: true });
      track.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); verGo(ver, e.key === 'ArrowLeft' ? -1 : 1); } });
    }));
  }
  function verGo(ver, d) {
    const track = ver.querySelector('.ver-track');
    const i = Math.min(track.children.length - 1, Math.max(0, verIndex(track) + d));
    // Geser track saja (bukan scrollIntoView) agar halaman tidak ikut bergulir.
    track.scrollTo({ left: i * track.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function toggleVerDiff(ver, on) {
    const entry = PASAL.find(x => x.id === ver.dataset.pid);
    if (!entry || !entry.p.versi) return;
    const V = entry.p.versi, slides = ver.querySelectorAll('.ver-slide');
    let saved = VER_DIFF_CACHE.get(ver);
    if (!saved) {
      saved = [...slides].map(sl => sl.querySelector('.ver-body')?.innerHTML || '');
      VER_DIFF_CACHE.set(ver, saved);
    }
    slides.forEach((sl, i) => {
      if (i === 0) return;
      const body = sl.querySelector('.ver-body');
      if (!body) return;
      if (!on) { body.innerHTML = saved[i]; return; }
      const v = V[i], prevAyat = V[i - 1].ayat && V[i - 1].ayat.length ? V[i - 1].ayat : null;
      if ((v.status === 'dicabut' || v.status === 'dihapus') && !(v.ayat || []).length) return;
      body.innerHTML = renderAyat(v.ayat || [], prevAyat, true);
    });
  }

  /* ---------- Pratinjau melayang untuk tautan silang (.xref) ---------- */
  const xrefPop = $('xrefPop');
  let xrefT, xrefHideT, xrefAktif = null;
  function tutupXref() { clearTimeout(xrefT); xrefAktif = null; if (xrefPop) xrefPop.hidden = true; }
  function posisiXref(rect) {
    const w = Math.min(420, innerWidth - 24);
    const left = Math.max(12, Math.min(innerWidth - w - 12, rect.left));
    const top = rect.bottom + 8 + 220 < innerHeight ? rect.bottom + 8 : Math.max(12, rect.top - 220);
    xrefPop.style.left = left + 'px';
    xrefPop.style.top = top + 'px';
  }
  if (xrefPop) {
    $('content').addEventListener('mouseover', e => {
      const a = e.target.closest('a.xref');
      if (!a || a === xrefAktif) return;
      clearTimeout(xrefHideT); clearTimeout(xrefT);
      xrefT = setTimeout(() => {
        xrefAktif = a;
        const slug = a.dataset.xslug, pidTarget = a.dataset.xpasal;
        if (pidTarget && slug === curSlug) {
          const hit = PASAL.find(x => x.id === pidTarget);
          if (!hit) return;
          const cuplikan = hit.teks.length > 360 ? hit.teks.slice(0, 360).trim() + '…' : hit.teks;
          xrefPop.innerHTML = '<div class="xp-h"><span>' + esc(sebut(hit.p)) + ' · ' + esc(REG.singkatan) + '</span><a href="' + esc(href(hit.id)) + '">Buka pasal →</a></div><p>' + esc(cuplikan).replace(/\n/g, '<br>') + '</p>';
        } else {
          const info = kenal(slug);
          if (!info) return;
          const ada = !!terpasang(slug);
          xrefPop.innerHTML = '<div class="xp-h"><span>' + esc(info.singkatan) + '</span><a href="' + esc(link(slug)) + '">' + (ada ? 'Buka peraturan →' : 'Lihat di paket →') + '</a></div><p>' + esc(info.judul) + (info.status ? '<br><small style="color:var(--muted)">Status: ' + esc(info.status) + '</small>' : '') + '</p>';
        }
        xrefPop.hidden = false;
        posisiXref(a.getBoundingClientRect());
      }, 200);
    });
    $('content').addEventListener('mouseout', e => {
      if (!e.target.closest('a.xref')) return;
      clearTimeout(xrefT);
      xrefHideT = setTimeout(() => { if (!xrefPop.matches(':hover')) tutupXref(); }, 220);
    });
    xrefPop.addEventListener('mouseleave', () => { xrefHideT = setTimeout(tutupXref, 180); });
    xrefPop.addEventListener('click', () => tutupXref());
    addEventListener('scroll', tutupXref, { passive: true });
    addEventListener('hashchange', tutupXref);
  }

  /* ---------- Breadcrumb & pasal aktif ---------- */
  let activeIdx = -1, ticking = false;
  function setupScroll() {
    addEventListener('scroll', () => {
      $('toTop').classList.toggle('show', scrollY > 600 && $('reader').hidden === false);
      if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; updateActive(); }); }
    }, { passive: true });
    $('toTop').addEventListener('click', () => scrollTo({ top: 0, behavior: 'smooth' }));
    updateActive();
  }
  function updateActive() {
    if ($('reader').hidden || !pasalEls.length) return;
    // Pasal aktif = pasal terakhir yang bagian atasnya sudah melewati garis 120px dari atas layar.
    let lo = 0, hi = pasalEls.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pasalEls[mid].getBoundingClientRect().top <= 120) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx === activeIdx) return;
    activeIdx = idx;
    const c = $('crumb');
    if (idx < 0) { c.textContent = REG.singkatan; markNav(null); return; }
    const x = PASAL[idx];
    // Jalur diambil dari data pasal itu sendiri, jadi BAB yang tampil selalu milik pasal ini.
    const parts = [REG.singkatan].concat(x.path.filter(s => ['bab', 'bagian', 'aturan', 'perubahan', 'lampiran'].includes(s.jenis)).map(s => s.jenis === 'lampiran' ? s.judul : s.jenis === 'bab' && s.nomor ? 'BAB ' + s.nomor + ' — ' + s.judul : s.jenis === 'bagian' ? s.judul : judulKapital(s.judul)));
    c.innerHTML = '<span>' + parts.map(esc).join('<i>›</i>') + '<i>›</i></span><b>' + esc(sebut(x.p)) + '</b>';
    c.title = parts.join(' › ') + ' › ' + sebut(x.p);
    markNav(x.id);
  }
  function markNav(nomor) {
    const nav = $('nav');
    const old = nav.querySelector('.pl.on');
    if (old) old.classList.remove('on');
    if (nomor == null) return;
    const a = nav.querySelector('.pl[data-p="' + CSS.escape(nomor) + '"]');
    if (!a) return;
    a.classList.add('on');
    const bab = a.closest('.bab');
    if (bab && !bab.classList.contains('open')) { bab.classList.add('open'); bab.firstElementChild.setAttribute('aria-expanded', 'true'); }
    const r = a.getBoundingClientRect(), nr = nav.getBoundingClientRect();
    if (r.top < nr.top + 40 || r.bottom > nr.bottom - 40) nav.scrollTop += r.top - nr.top - nr.height / 3;
  }

  /* ---------- Lompat ke pasal ---------- */
  function jump(id, smooth = true) {
    const el = document.getElementById(id);
    if (!el) return false;
    el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    if (el.classList.contains('pasal') || el.classList.contains('amd')) { el.classList.add('hl'); setTimeout(() => el.classList.remove('hl'), 2500); }
    return true;
  }

  /* ---------- Cari ---------- */
  const q = $('q'), results = $('results');
  let tmr;
  q.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(search, 200); });
  q.addEventListener('keydown', e => {
    if (e.key === 'Escape') clearSearch();
    else if (e.key === 'Enter' && q.value.trim()) {
      e.preventDefault();
      const hits = cari(q.value.trim(), 1);
      if (hits.length) {
        const id = hits[0].x.id;
        clearSearch(); closeSide();
        const to = href(id);
        if (location.hash === to) jump(id); else location.hash = to;
      } else search();
    }
  });
  // Pintasan Ctrl+K / Cmd+K untuk lompat cepat ke kotak cari pasal.
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      if (!$('reader').hidden) { e.preventDefault(); q.focus(); q.select(); }
      else if (!$('home').hidden) { e.preventDefault(); $('hq').focus(); $('hq').select(); }
    }
  });
  function norm(s) { return s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); }
  function cari(query, limit, list = PASAL) {
    const s = norm(query.trim());
    if (!s) return [];
    const m = s.match(/^(?:pasal\s*)?(\d+[a-z]?)$/) || s.match(/^pasal\s+([ivx]+)$/);
    if (m) return list.filter(x => x.p.nomor.toLowerCase() === m[1]).map(x => ({ x, skor: 99 }));
    const butir = REG.jenis_dokumen && s.match(/^(?:paragraf\s*)?\[?(\d(?:\.\d+)+)\]?$/);
    if (butir) return list.filter(x => x.p.nomor.startsWith('[' + butir[1] + ']')).map(x => ({ x, skor: 99 }));
    const words = s.split(/\s+/).filter(w => w.length > 1);
    const out = [];
    for (const x of list) {
      const t = norm(x.teks + ' ' + x.path.map(p => p.judul).join(' '));
      let skor = 0;
      for (const w of words) {
        const c = t.split(w).length - 1;
        if (!c) { skor = 0; break; }
        const utuh = (t.match(new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g')) || []).length;
        skor += Math.min(c, 5) + 2 * Math.min(utuh, 5); // kata utuh lebih tinggi daripada potongan kata
      }
      if (t.includes(s)) skor += 10;
      if (skor) out.push({ x, skor });
    }
    return out.sort((a, b) => b.skor - a.skor).slice(0, limit);
  }
  function snippet(teks, query) {
    const t = teks.replace(/\s+/g, ' ');
    const w = norm(query).split(/\s+/).filter(Boolean)[0] || '';
    const i = Math.max(0, norm(t).indexOf(w) - 80);
    const s = (i ? '…' : '') + t.slice(i, i + 240) + (t.length > i + 240 ? '…' : '');
    let h = esc(s);
    for (const word of norm(query).split(/\s+/).filter(x => x.length > 1)) h = h.replace(new RegExp('(' + esc(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>');
    return h;
  }
  function search() {
    const query = q.value.trim();
    if (!query) return clearSearch();
    const hits = cari(query, 40);
    let h = '<h3>' + (hits.length ? hits.length + (hits.length === 40 ? '+' : '') + ' hasil untuk “' + esc(query) + '”' : 'Tidak ada ' + (REG.jenis_dokumen ? 'bagian' : 'pasal') + ' yang cocok dengan “' + esc(query) + '”') + '</h3>';
    h += hits.map(({ x }) => '<button class="hit" data-id="' + esc(x.id) + '"><b>' + esc(sebut(x.p)) + '</b><small>' + esc(letak(x)) + '</small><p>' + snippet(x.teks, query) + '</p></button>').join('');
    results.innerHTML = h;
    results.hidden = false;
    $('content').hidden = true;
    scrollTo(0, 0);
  }
  results.addEventListener('click', e => {
    const b = e.target.closest('.hit');
    if (!b) return;
    clearSearch(); closeSide();
    const to = href(b.dataset.id);
    if (location.hash === to) jump(b.dataset.id); else location.hash = to;
  });
  function clearSearch() {
    if (results.hidden) return;
    results.hidden = true; results.innerHTML = '';
    $('content').hidden = false;
    q.value = '';
  }

  /* ---------- Bilah samping di layar kecil ---------- */
  function closeSide() { $('sidebar').classList.remove('open'); $('overlay').classList.remove('show'); }
  $('menuBtn').addEventListener('click', () => { $('sidebar').classList.add('open'); $('overlay').classList.add('show'); });
  $('overlay').addEventListener('click', closeSide);

  $('kembali').addEventListener('click', () => history.back());
  $('maju2').addEventListener('click', () => history.forward());

  /* ---------- Catatan dan sorotan pengguna ---------- */
  // Kunci: "<slug>/<id pasal>". Isi: {nama, catatan, sorotan:[{teks, tampil, awalan}], diubah}. Tersimpan di SQLite komputer ini saja.
  const CATATAN = new Map();
  const kunciT = (slug, id) => slug + '/' + id;
  async function muatCatatan() {
    try { for (const x of await invoke('catatan')) CATATAN.set(kunciT(x.slug, x.anchor), x); } catch (e) { pesan(e, true); }
  }
  const namaPasal = id => { const x = PASAL.find(y => y.id === id); return (x ? sebut(x.p) : id) + ', ' + regName(curSlug); };
  // Simpan perubahan satu pasal; pasal tanpa catatan dan sorotan tidak disimpan.
  async function simpanTanda(slug, id, ubah) {
    const lama = CATATAN.get(kunciT(slug, id)), isi = { nama: lama ? lama.isi.nama : namaPasal(id), catatan: '', sorotan: [], ...(lama ? lama.isi : {}), ...ubah, diubah: new Date().toISOString() };
    const ada = isi.catatan || isi.sorotan.length;
    try { await invoke('simpan_catatan', { slug, anchor: id, isi: ada ? isi : null }); } catch (e) { pesan(e, true); return false; }
    if (ada) CATATAN.set(kunciT(slug, id), { slug, anchor: id, isi }); else CATATAN.delete(kunciT(slug, id));
    return true;
  }
  // Teks pasal yang bisa disorot: bunyi dan penjelasannya, tanpa tombol, label, dan keterangan HukumApa.
  const BUKAN_BUNYI = '.no,button,.riwayat,.ver-bar,.ver-dots,.ver-note,.cttn,.isian,.mengubah,.amd-go';
  function simpulTeks(art) {
    const w = document.createTreeWalker(art, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: n => n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT : n.matches(BUKAN_BUNYI) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP });
    const out = []; let at = 0;
    while (w.nextNode()) { const n = w.currentNode; out.push({ n, at }); at += n.data.length; }
    return out;
  }
  // Potongan teks untuk ditampilkan dan diekspor: butir yang berbeda dipisah spasi ("a. ... b. ...").
  function kutipTeks(id, dari, sampai) {
    let out = '', wadah = null;
    for (const { n, at } of simpulTeks(document.getElementById(id))) {
      const x = n.data.slice(Math.max(0, dari - at), Math.max(0, sampai - at)), w = n.parentElement.closest('span,p,div');
      if (x) { out += (wadah && w !== wadah ? ' ' : '') + x; wadah = w; }
    }
    return rapi(out);
  }
  const PANJANG_AWALAN = 40;
  // Letak sorotan di teks sekarang. Kalimat yang sama bisa muncul beberapa kali (mis. di tiap versi), jadi teks sebelumnya ikut dicocokkan.
  function letakSorot(teks, s) {
    let best = -1, nilai = -1;
    for (let i = teks.indexOf(s.teks); i >= 0; i = teks.indexOf(s.teks, i + 1)) {
      const a = teks.slice(Math.max(0, i - PANJANG_AWALAN), i); let n = 0;
      while (n < a.length && n < s.awalan.length && a[a.length - 1 - n] === s.awalan[s.awalan.length - 1 - n]) n++;
      if (n > nilai) { nilai = n; best = i; }
    }
    return best;
  }
  function pasangSorot(art, id) {
    art.querySelectorAll('mark.sorot').forEach(m => { const p = m.parentNode; m.replaceWith(...m.childNodes); p.normalize(); });
    const t = CATATAN.get(kunciT(curSlug, id));
    if (!t) return;
    t.isi.sorotan.forEach((s, i) => {
      const xs = simpulTeks(art), dari = letakSorot(xs.map(x => x.n.data).join(''), s), sampai = dari + s.teks.length;
      if (dari < 0) return;
      for (const { n, at } of xs) {
        const a = Math.max(0, dari - at), b = Math.min(n.data.length, sampai - at);
        if (a >= b) continue;
        const k = a ? n.splitText(a) : n;
        if (b - a < k.data.length) k.splitText(b - a);
        const m = document.createElement('mark'); m.className = 'sorot'; m.dataset.i = i;
        k.replaceWith(m); m.append(k);
      }
    });
  }
  function pasangTanda(id) {
    const art = document.getElementById(id);
    if (!art) return;
    const t = CATATAN.get(kunciT(curSlug, id)), teks = t ? t.isi.catatan : '', lbl = t ? (t.isi.label || '') : '';
    pasangSorot(art, id);
    art.querySelectorAll(':scope > .cttn').forEach(x => x.remove());
    const b = art.querySelector('.no [data-catat]'); if (b) b.textContent = teks ? 'Ubah catatan' : 'Catatan';
    if (teks) art.querySelector('.no').insertAdjacentHTML('afterend', '<div class="cttn"><b>Catatanmu</b>' + (lbl ? '<span class="ct-lbl">' + esc(lbl) + '</span>' : '') + '<p>' + esc(teks) + '</p></div>');
  }
  const pasangSemuaTanda = () => { for (const t of CATATAN.values()) if (t.slug === curSlug) pasangTanda(t.anchor); };
  const alatPasal = id => '<button class="cp" data-catat="' + esc(id) + '">Catatan</button><button class="cp" data-lapor="' + esc(id) + '">Laporkan</button>';
  // Formulir di dalam pasal: catatan atau laporan. Hanya satu yang terbuka per pasal.
  function bukaIsian(art, html, tutup) {
    art.querySelectorAll(':scope > .isian').forEach(x => x.remove());
    art.querySelector('.no').insertAdjacentHTML('afterend', html);
    const f = art.querySelector(':scope > .isian');
    f.querySelector('[data-batal]').addEventListener('click', () => { f.remove(); tutup.focus(); });
    f.addEventListener('keydown', e => { if (e.key === 'Escape') { f.remove(); tutup.focus(); } });
    return f;
  }
  function tulisCatatan(id, btn) {
    const art = document.getElementById(id), t = CATATAN.get(kunciT(curSlug, id)), slug = curSlug;
    const f = bukaIsian(art, '<form class="isian"><label>Label / perkara (opsional)<input name="l" maxlength="60" placeholder="Misalnya: Perkara PHK 2026, Skripsi PDP" autocomplete="off"></label><label>Catatan untuk ' + esc(namaPasal(id)) + '<textarea name="t" rows="4" maxlength="20000"></textarea></label><p class="isian-ket">Hanya tersimpan di komputer ini.</p><div class="ck-b"><button class="ai-go" type="submit">Simpan</button>' + (t && t.isi.catatan ? '<button class="tb" type="button" data-hapus-ct>Hapus catatan</button>' : '') + '<button class="tb" type="button" data-batal>Batal</button></div></form>', btn);
    const kirim = async (v, l) => { if (await simpanTanda(slug, id, { catatan: v, label: v ? l : '' })) { f.remove(); pasangTanda(id); pesan(v ? 'Catatan disimpan.' : 'Catatan dihapus.'); btn.focus(); } };
    f.l.value = t ? (t.isi.label || '') : '';
    f.t.value = t ? t.isi.catatan : ''; f.t.focus();
    f.addEventListener('submit', e => { e.preventDefault(); kirim(f.t.value.trim(), f.l.value.trim()); });
    const hp = f.querySelector('[data-hapus-ct]'); if (hp) hp.addEventListener('click', () => kirim('', ''));
  }

  /* Blok kalimat di dalam satu pasal, lalu tekan Sorot. Menekan sorotan menawarkan menghapusnya. */
  let pilihan = null;   // {id, dari, sampai} atau {id, hapus}
  function tampilSorotBar(kotak, teks) {
    const b = $('sorotBar'); $('sorotBtn').textContent = teks; b.hidden = false;
    b.style.left = Math.max(8, Math.min(innerWidth - b.offsetWidth - 8, kotak.left + kotak.width / 2 - b.offsetWidth / 2)) + 'px';
    b.style.top = (kotak.top > b.offsetHeight + 70 ? kotak.top - b.offsetHeight - 8 : Math.min(innerHeight - b.offsetHeight - 8, kotak.bottom + 8)) + 'px';
  }
  const tutupSorotBar = () => { $('sorotBar').hidden = true; pilihan = null; };
  function blokSekarang() {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed) return null;
    const r = s.getRangeAt(0), el = n => n.nodeType === 1 ? n : n.parentElement;
    const art = el(r.startContainer).closest('.pasal');
    if (!art || !$('content').contains(art) || !(art.contains(r.endContainer) || r.endOffset === 0)) return null;
    let dari = -1, sampai = -1, teks = '';
    for (const { n, at } of simpulTeks(art)) {
      teks += n.data;
      if (!r.intersectsNode(n)) continue;
      const a = n === r.startContainer ? r.startOffset : 0, b = n === r.endContainer ? r.endOffset : n.data.length;
      if (a < b) { if (dari < 0) dari = at + a; sampai = at + b; }
    }
    while (dari < sampai && /\s/.test(teks[dari])) dari++;
    while (sampai > dari && /\s/.test(teks[sampai - 1])) sampai--;
    return dari >= 0 && sampai - dari > 1 ? { id: art.id, dari, sampai, teks, kotak: r.getBoundingClientRect() } : null;
  }
  let sorotT;
  document.addEventListener('selectionchange', () => {
    clearTimeout(sorotT);
    sorotT = setTimeout(() => {
      const p = $('reader').hidden ? null : blokSekarang();
      if (p) { pilihan = p; tampilSorotBar(p.kotak, 'Sorot'); } else if (pilihan && pilihan.hapus === undefined) tutupSorotBar();
    }, 200);
  });
  addEventListener('scroll', () => { if (pilihan) tutupSorotBar(); }, { passive: true });
  $('sorotBar').addEventListener('mousedown', e => e.preventDefault());   // jangan hilangkan bloknya
  $('sorotBtn').addEventListener('click', async () => {
    const p = pilihan, slug = curSlug; if (!p) return;
    const lama = CATATAN.get(kunciT(slug, p.id)); let xs = lama ? lama.isi.sorotan : [];
    if (p.hapus !== undefined) xs = xs.filter((_, i) => i !== p.hapus);
    else {
      // Sorotan yang bertumpuk dilebur menjadi satu.
      let { dari, sampai } = p;
      xs = xs.filter(s => { const a = letakSorot(p.teks, s), b = a + s.teks.length; if (a < 0 || b < dari || a > sampai) return true; dari = Math.min(dari, a); sampai = Math.max(sampai, b); return false; });
      xs = [...xs, { teks: p.teks.slice(dari, sampai), tampil: kutipTeks(p.id, dari, sampai), awalan: p.teks.slice(Math.max(0, dari - PANJANG_AWALAN), dari) }];
    }
    if (await simpanTanda(slug, p.id, { sorotan: xs })) { getSelection().removeAllRanges(); tutupSorotBar(); if (slug === curSlug) pasangTanda(p.id); }
  });
  $('content').addEventListener('click', e => {
    const c = e.target.closest('[data-catat]'), l = e.target.closest('[data-lapor]'), m = e.target.closest('mark.sorot');
    if (c) tulisCatatan(c.dataset.catat, c);
    else if (l) tulisLaporan(l.dataset.lapor, l);
    else if (m && getSelection().isCollapsed) { pilihan = { id: m.closest('.pasal').id, hapus: +m.dataset.i }; tampilSorotBar(m.getBoundingClientRect(), 'Hapus sorotan'); }
  });

  /* Halaman #catatan */
  let ctLabelAktif = '';
  const kelompokCatatan = (labelFilter = '') => {
    const g = new Map();
    for (const t of CATATAN.values()) {
      if (labelFilter && (t.isi.label || '') !== labelFilter) continue;
      if (!g.has(t.slug)) g.set(t.slug, []);
      g.get(t.slug).push(t);
    }
    return [...g];
  };
  const rapi = s => s.replace(/\s+/g, ' ').trim();
  function renderCatatan() {
    const semuaLbl = [...new Set([...CATATAN.values()].map(t => (t.isi.label || '').trim()).filter(Boolean))].sort();
    if (ctLabelAktif && !semuaLbl.includes(ctLabelAktif)) ctLabelAktif = '';
    const lbEl = $('ctLabels');
    if (lbEl) {
      lbEl.hidden = !semuaLbl.length;
      lbEl.innerHTML = semuaLbl.length ? '<button type="button" class="rb-chip" data-lbl="" aria-pressed="' + (!ctLabelAktif) + '">Semua <small>' + CATATAN.size + '</small></button>'
        + semuaLbl.map(l => '<button type="button" class="rb-chip" data-lbl="' + esc(l) + '" aria-pressed="' + (ctLabelAktif === l) + '">' + esc(l) + ' <small>' + [...CATATAN.values()].filter(t => (t.isi.label || '') === l).length + '</small></button>').join('') : '';
    }
    const g = kelompokCatatan(ctLabelAktif);
    $('ctAtas').hidden = !CATATAN.size;
    $('ctIsi').innerHTML = g.length ? g.map(([slug, xs]) => '<div class="ct-g"><h3>' + esc(kenal(slug) ? regName(slug) : xs[0].isi.nama.split(', ').slice(1).join(', ')) + '</h3>' + xs.map(t =>
      '<div class="ct"><a href="' + esc(link(slug, t.anchor)) + '">' + esc(t.isi.nama.split(', ')[0]) + '</a>' + (t.isi.label ? '<span class="ct-lbl">' + esc(t.isi.label) + '</span>' : '') + (t.isi.catatan ? '<p class="ct-c">' + esc(t.isi.catatan) + '</p>' : '') + t.isi.sorotan.map(s => '<blockquote>' + esc(s.tampil) + '</blockquote>').join('')
      + '<button class="tb" type="button" data-hapus-ct="' + esc(kunciT(slug, t.anchor)) + '">Hapus</button></div>').join('') + '</div>').join('') : '<p class="band-sub">Belum ada catatan atau sorotan.</p>';
  }
  if ($('ctLabels')) $('ctLabels').addEventListener('click', e => { const b = e.target.closest('button[data-lbl]'); if (!b) return; ctLabelAktif = b.dataset.lbl; renderCatatan(); });
  // Klik pertama meminta kepastian, klik kedua menghapus.
  function yakin(b, teks) {
    if (b.classList.contains('yakin')) { b.classList.remove('yakin'); b.textContent = b.dataset.asal; return true; }
    b.dataset.asal = b.textContent; b.classList.add('yakin'); b.textContent = teks;
    setTimeout(() => { if (b.isConnected && b.classList.contains('yakin')) { b.classList.remove('yakin'); b.textContent = b.dataset.asal; } }, 4000);
    return false;
  }
  $('ctIsi').addEventListener('click', async e => {
    const b = e.target.closest('[data-hapus-ct]'); if (!b || !yakin(b, 'Yakin hapus?')) return;
    const t = CATATAN.get(b.dataset.hapusCt);
    if (await simpanTanda(t.slug, t.anchor, { catatan: '', label: '', sorotan: [] })) { if (t.slug === curSlug) pasangTanda(t.anchor); renderCatatan(); }
  });
  $('ctHapus').addEventListener('click', async e => {
    if (!yakin(e.target, 'Yakin hapus semua catatan?')) return;
    try { await invoke('hapus_semua_catatan'); } catch (x) { pesan(x, true); return; }
    const xs = [...CATATAN.values()]; CATATAN.clear();
    for (const t of xs) if (t.slug === curSlug) pasangTanda(t.anchor);
    renderCatatan(); pesan('Semua catatan dan sorotan dihapus.');
  });
  $('ctEkspor').addEventListener('click', async () => {
    const teks = 'Catatan dan sorotan HukumApa\nDiekspor ' + new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) + '\n'
      + kelompokCatatan(ctLabelAktif).map(([, xs]) => xs.map(t => '\n' + t.isi.nama + (t.isi.label ? ' [' + t.isi.label + ']' : '') + '\n' + (t.isi.catatan ? 'Catatan: ' + t.isi.catatan + '\n' : '') + t.isi.sorotan.map(s => 'Sorotan: “' + s.tampil + '”\n').join('')).join('')).join('\n');
    try { pesan('Disimpan di folder Unduhan: ' + await invoke('ekspor_catatan', { teks })); } catch (e) { pesan(e, true); }
  });

  /* ---------- Laporan, permintaan, dan kontribusi lewat GitHub ---------- */
  // Aplikasi hanya membuka halaman GitHub yang sudah terisi. Nama pengguna di sambutan dan catatannya tidak pernah ikut.
  const baris = xs => xs.filter(x => x[1]).map(([k, v]) => '**' + k + ':** ' + String(v).trim()).join('\n\n') + '\n\n<sub>Ditulis lewat HukumApa ' + $('versiApl').textContent + '</sub>';
  const keGitHub = (judul, isi) => invoke('buka_laporan', { judul, isi }).then(() => { pesan('GitHub dibuka di peramban. Periksa isinya, lalu kirim di sana.'); return true; }, e => { pesan(e, true); return false; });
  function tulisLaporan(id, btn) {
    const art = document.getElementById(id), s = blokSekarang(), dipilih = s && s.id === id ? kutipTeks(id, s.dari, s.sampai).slice(0, 1200) : '';
    const f = bukaIsian(art, '<form class="isian"><h3>Laporkan ' + esc(namaPasal(id)) + '</h3><label>Yang keliru<select name="jenis"><option>Salah ketik atau salah baca</option><option>Ada bagian yang hilang atau tertukar</option><option>Status atau riwayat perubahan</option><option>Keterangan putusan MK</option><option>Lainnya</option></select></label>'
      + '<label>Yang tertulis di aplikasi<textarea name="tertulis" rows="2" maxlength="1200"></textarea></label><label>Seharusnya<textarea name="harus" rows="2" maxlength="1200" required></textarea></label><label>Halaman di PDF resmi (kalau tahu)<input name="hal" maxlength="40" autocomplete="off"></label>'
      + '<p class="isian-ket">Tombol di bawah membuka GitHub di peramban dengan isian ini. Laporan baru terkirim sesudah kamu masuk ke akun GitHub-mu dan menekan kirim di sana. Laporan bisa dibaca semua orang, jadi jangan tulis data pribadi.</p><div class="ck-b"><button class="ai-go" type="submit">Lanjut di GitHub ↗</button><button class="tb" type="button" data-batal>Batal</button></div></form>', btn);
    f.tertulis.value = dipilih; (dipilih ? f.harus : f.tertulis).focus();
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const r = terpasang(curSlug) || {};
      if (await keGitHub('Koreksi: ' + namaPasal(id), baris([['Letak', namaPasal(id) + ' (`' + curSlug + '/' + id + '`, teks versi ' + (r.versi || '?') + ')'], ['Yang keliru', f.jenis.value], ['Tertulis', f.tertulis.value], ['Seharusnya', f.harus.value], ['PDF resmi', REG.pdf_resmi[0].url + (f.hal.value.trim() ? ', halaman ' + f.hal.value.trim() : '')]]))) f.remove();
    });
  }
  function mintaPeraturan(nama, tautan) { $('fMinta').nama.value = nama; $('fMinta').tautan.value = tautan; $('mintaAda').hidden = true; location.hash = '#kontribusi'; }
  document.addEventListener('click', e => { const b = e.target.closest('[data-minta]'); if (!b) return; const it = DIR.byId.get(+b.dataset.minta); mintaPeraturan(it.j.nama + ' Nomor ' + it.nomor + ' Tahun ' + it.tahun + ' tentang ' + it.tentang, 'https://peraturan.bpk.go.id/Details/' + it.id); });
  // Peraturan yang diminta mungkin sudah ada; cocokkan jenis, nomor, dan tahunnya.
  $('fMinta').nama.addEventListener('input', e => {
    const m = e.target.value.match(/\b(uu|undang-undang|pp|peraturan pemerintah|perpres|peraturan presiden)\b\D*(\d+)(?:\s*\/\s*|\s+tahun\s+)(\d{4})/i), j = m && ({ uu: 'Undang-Undang', pp: 'Peraturan Pemerintah', perpres: 'Peraturan Presiden' }[m[1].toLowerCase()] || m[1]).toLowerCase();
    const r = m && KAT.peraturan.find(x => String(x.nomor) === m[2] && String(x.tahun) === m[3] && x.jenis.toLowerCase() === j);
    $('mintaAda').hidden = !r; if (r) $('mintaAda').innerHTML = 'Peraturan ini sudah ada: <a href="' + esc(link(r.slug)) + '">' + esc(r.singkatan) + '</a>.';
  });
  $('fMinta').addEventListener('submit', async e => { e.preventDefault(); const f = e.target; if (await keGitHub('Minta peraturan: ' + f.nama.value.trim().slice(0, 180), baris([['Peraturan', f.nama.value], ['Tautan resmi', f.tautan.value], ['Alasan', f.alasan.value]]))) f.reset(); });
  $('fBantu').addEventListener('submit', async e => { e.preventDefault(); const f = e.target; if (await keGitHub(f.bentuk.value + (f.bagian.value.trim() ? ': ' + f.bagian.value.trim().slice(0, 150) : ''), baris([['Bentuk', f.bentuk.value], ['Bagian', f.bagian.value], ['Keterangan', f.cerita.value]]))) f.reset(); });

  boot();
}
