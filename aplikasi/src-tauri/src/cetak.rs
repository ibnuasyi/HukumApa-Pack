//! Peraturan menjadi PDF untuk diunduh atau dicetak. Tiap halaman diberi label kecil di pojok kiri bawah.
use crate::katalog::Hasil;
use krilla::action::{Action, LinkAction};
use krilla::annotation::{LinkAnnotation, Target};
use krilla::color::rgb;
use krilla::destination::XyzDestination;
use krilla::geom::{PathBuilder, Point, Rect};
use krilla::metadata::Metadata;
use krilla::outline::{Outline, OutlineNode};
use krilla::page::PageSettings;
use krilla::paint::Fill;
use krilla::text::{Font, TextDirection};
use krilla::Document;
use serde_json::Value;

/// Halaman unduh aplikasi, ditulis di label tiap halaman.
pub const SITUS: &str = "github.com/bulabul14/HukumApa-Pack";

pub struct Pilihan {
    /// Id satu pasal ("pasal-476"); None = seluruh peraturan.
    pub pasal: Option<String>,
    pub penjelasan: bool,
    /// Tanggal unduh yang sudah ditulis dalam bahasa Indonesia.
    pub tanggal: String,
}

// A4 dalam titik (1/72 inci).
const LEBAR: f32 = 595.28;
const TINGGI: f32 = 841.89;
const TEPI: f32 = 64.0;
const ATAS: f32 = 60.0;
const BAWAH: f32 = TINGGI - 70.0;
const INDEN: f32 = 24.0;

const HITAM: (u8, u8, u8) = (26, 30, 42);
const ABU: (u8, u8, u8) = (104, 106, 112);

#[derive(Clone, Copy)]
struct Gaya {
    huruf: usize,
    ukuran: f32,
    baris: f32,
    warna: (u8, u8, u8),
}

const SERIF: usize = 0;
const SERIF_TEBAL: usize = 1;
const SERIF_MIRING: usize = 2;
const SANS: usize = 3;
const SANS_TEBAL: usize = 4;

const ISI: Gaya = Gaya { huruf: SERIF, ukuran: 11.0, baris: 15.0, warna: HITAM };
const NO_PASAL: Gaya = Gaya { huruf: SERIF_TEBAL, ukuran: 12.0, baris: 16.0, warna: HITAM };
const CATATAN: Gaya = Gaya { huruf: SERIF_MIRING, ukuran: 9.5, baris: 12.5, warna: ABU };
const JELAS: Gaya = Gaya { huruf: SANS, ukuran: 8.5, baris: 12.0, warna: ABU };
const JELAS_TEBAL: Gaya = Gaya { huruf: SANS_TEBAL, ..JELAS };
const SEL: Gaya = Gaya { huruf: SERIF, ukuran: 8.5, baris: 10.5, warna: HITAM };
const LABEL: Gaya = Gaya { huruf: SANS, ukuran: 6.8, baris: 8.6, warna: ABU };

static BERKAS_HURUF: [&[u8]; 5] = [
    include_bytes!("../font/Newsreader-Regular.ttf"),
    include_bytes!("../font/Newsreader-SemiBold.ttf"),
    include_bytes!("../font/Newsreader-Italic.ttf"),
    include_bytes!("../font/DMSans-Regular.ttf"),
    include_bytes!("../font/DMSans-SemiBold.ttf"),
];

/// Dipakai untuk huruf yang tidak ada di fon utama: simbol rumus (α, ‰, pangkat), aksara Kiril, dan Latin tambahan.
static CADANGAN: &[u8] = include_bytes!("../font/NotoSerif-Cadangan.ttf");

struct Huruf {
    font: Font,
    muka: ttf_parser::Face<'static>,
    cadangan: Font,
    muka_cadangan: ttf_parser::Face<'static>,
}

impl Huruf {
    fn semua() -> Vec<Huruf> {
        BERKAS_HURUF
            .iter()
            .map(|b| Huruf {
                font: Font::new(b.to_vec().into(), 0).expect("huruf bawaan"),
                muka: ttf_parser::Face::parse(b, 0).expect("huruf bawaan"),
                cadangan: Font::new(CADANGAN.to_vec().into(), 0).expect("huruf cadangan"),
                muka_cadangan: ttf_parser::Face::parse(CADANGAN, 0).expect("huruf cadangan"),
            })
            .collect()
    }

    fn perlu_cadangan(&self, c: char) -> bool {
        self.muka.glyph_index(c).is_none() && self.muka_cadangan.glyph_index(c).is_some()
    }

    /// Potong teks menjadi bagian yang memakai fon yang sama; `true` = fon cadangan.
    fn potong<'a>(&self, teks: &'a str) -> Vec<(bool, &'a str)> {
        let mut hasil = Vec::new();
        let (mut awal, mut kini) = (0, None);
        for (i, c) in teks.char_indices() {
            let cad = self.perlu_cadangan(c);
            if let Some(k) = kini.filter(|&k| k != cad) {
                hasil.push((k, &teks[awal..i]));
                awal = i;
            }
            kini = Some(cad);
        }
        hasil.extend(kini.map(|k| (k, &teks[awal..])));
        hasil
    }

    fn lebar(&self, teks: &str, ukuran: f32) -> f32 {
        teks.chars()
            .map(|c| {
                let muka = if self.perlu_cadangan(c) { &self.muka_cadangan } else { &self.muka };
                let n = muka.glyph_index(c).and_then(|g| muka.glyph_hor_advance(g)).unwrap_or(0);
                n as f32 * ukuran / muka.units_per_em() as f32
            })
            .sum()
    }
}

/// Huruf yang tidak ada di fon bawaan diganti padanannya.
fn rapikan(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '‟' => out.push('“'),
            '→' | '➢' | '➔' => out.push('»'),
            '●' | '○' | '❖' | '✔' => out.push('•'),
            '≻' => out.push('>'),
            '₹' => out.push_str("INR "),
            '\u{37e}' => out.push(';'),
            '\u{a0}' | '\t' => out.push(' '),
            '√' => out.push_str("akar "),
            c => out.push(c),
        }
    }
    out
}

/* ---------- Susunan: isi peraturan menjadi deretan blok ---------- */

#[derive(Clone)]
struct Blok {
    label: String,
    teks: String,
    gaya: Gaya,
    /// Jarak dari tepi kiri ke label, lalu dari label ke teks.
    x: f32,
    gantung: f32,
    tengah: bool,
    atas: f32,
    /// Judul: jangan ditinggal sendirian di dasar halaman.
    tahan: bool,
    url: Option<String>,
    /// Tingkat di daftar isi PDF.
    tanda: Option<(usize, String)>,
    tabel: Option<Tabel>,
}

/// Sel gabungan memakai `kolom` dan `baris` lebih dari 1; letaknya sudah dihitung di `di`.
#[derive(Clone)]
struct Sel {
    teks: String,
    di: usize,
    kolom: usize,
    baris: usize,
}

#[derive(Clone)]
struct Tabel {
    baris: Vec<Vec<Sel>>,
    /// Jumlah baris judul kolom, diulang di tiap halaman.
    kepala: usize,
    kolom: usize,
}

impl Tabel {
    /// Sel di JSON: teks saja, atau {t, k: jumlah kolom, b: jumlah baris}.
    fn urai(b: &Value) -> Self {
        let mut tertutup: Vec<usize> = Vec::new();
        let mut baris = Vec::new();
        for r in larik(&b["tabel"]) {
            let (mut isi, mut di) = (Vec::new(), 0);
            for c in larik(r) {
                while tertutup.get(di).is_some_and(|&n| n > 0) {
                    di += 1;
                }
                let n = |k: &str| c[k].as_u64().unwrap_or(1).max(1) as usize;
                let sel = Sel { teks: c.as_str().or(c["t"].as_str()).unwrap_or_default().trim().to_string(), di, kolom: n("k"), baris: n("b") };
                di += sel.kolom;
                if tertutup.len() < di {
                    tertutup.resize(di, 0);
                }
                tertutup[sel.di..di].fill(sel.baris);
                isi.push(sel);
            }
            tertutup.iter_mut().for_each(|n| *n = n.saturating_sub(1));
            baris.push(isi);
        }
        Tabel { baris, kepala: b["kepala"].as_u64().unwrap_or(0) as usize, kolom: tertutup.len() }
    }

    /// Lebar kolom: secukupnya bila muat; kalau tidak, ruang yang tersisa dibagi menurut panjang isinya.
    fn lebar_kolom(&self, h: &[Huruf], g: Gaya, lebar: f32) -> Vec<f32> {
        let (mut paling, mut minim) = (vec![0.0f32; self.kolom], vec![0.0f32; self.kolom]);
        for (i, r) in self.baris.iter().enumerate() {
            let huruf = &h[if i < self.kepala { SERIF_TEBAL } else { g.huruf }];
            for c in r.iter().filter(|c| c.kolom == 1) {
                for l in c.teks.lines() {
                    paling[c.di] = paling[c.di].max(huruf.lebar(&rapikan(l), g.ukuran) + 1.0);
                }
                for k in c.teks.split_whitespace() {
                    minim[c.di] = minim[c.di].max(huruf.lebar(&rapikan(k), g.ukuran) + 1.0);
                }
            }
        }
        let ruang = lebar - SELA * (self.kolom.saturating_sub(1)) as f32;
        let (jp, jm): (f32, f32) = (paling.iter().sum(), minim.iter().sum());
        if jp <= ruang {
            let tambah = if jp > 0.0 { ruang / jp } else { 1.0 };
            return paling.iter().map(|w| w * tambah.min(1.6)).collect();
        }
        if jm >= ruang {
            return minim.iter().map(|w| w * ruang / jm).collect();
        }
        // Akar supaya satu kolom yang sangat panjang tidak menghabiskan semua ruang.
        let bobot: Vec<f32> = paling.iter().zip(&minim).map(|(p, m)| (p - m).max(0.0).sqrt()).collect();
        let jb: f32 = bobot.iter().sum::<f32>().max(0.01);
        minim.iter().zip(&bobot).map(|(m, b)| m + (ruang - jm) * b / jb).collect()
    }
}

/// Jarak antarkolom tabel.
const SELA: f32 = 8.0;

impl Blok {
    fn baru(teks: impl Into<String>, gaya: Gaya, atas: f32) -> Self {
        Blok {
            label: String::new(),
            teks: teks.into(),
            gaya,
            x: 0.0,
            gantung: 0.0,
            tengah: false,
            atas,
            tahan: false,
            url: None,
            tanda: None,
            tabel: None,
        }
    }
    fn tengah(mut self) -> Self {
        self.tengah = true;
        self
    }
    fn tahan(mut self) -> Self {
        self.tahan = true;
        self
    }
    fn di(mut self, x: f32) -> Self {
        self.x = x;
        self
    }
    fn label(mut self, label: String, gantung: f32) -> Self {
        self.label = label;
        self.gantung = gantung;
        self
    }
    fn tanda(mut self, tingkat: usize, judul: String) -> Self {
        self.tanda = Some((tingkat, judul));
        self
    }
}

fn larik(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn str_(m: &Value, k: &str) -> String {
    match &m[k] {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn sebutan(d: &Value) -> String {
    match str_(d, "sebutan") {
        s if !s.is_empty() => s,
        _ => format!("{} Nomor {} Tahun {}", str_(d, "jenis"), str_(d, "nomor"), str_(d, "tahun")),
    }
}

/// Putusan pengadilan, bukan peraturan.
fn putusan(d: &Value) -> bool {
    d["jenis_dokumen"].is_string()
}

fn id_pasal(p: &Value) -> String {
    match str_(p, "id") {
        s if !s.is_empty() => s,
        _ => format!("pasal-{}", str_(p, "nomor")),
    }
}

struct Penyusun {
    blok: Vec<Blok>,
    penjelasan: bool,
}

impl Penyusun {
    fn tambah(&mut self, b: Blok) {
        if !b.teks.trim().is_empty() || !b.label.is_empty() || b.tabel.is_some() {
            self.blok.push(b);
        }
    }

    fn alinea(&mut self, v: &Value) {
        for t in larik(v).iter().filter_map(Value::as_str) {
            self.tambah(Blok::baru(t, ISI, 6.0));
        }
    }

    fn sampul(&mut self, d: &Value) {
        let abu = Gaya { huruf: SANS, ukuran: 9.5, baris: 13.0, warna: ABU };
        self.tambah(Blok::baru(sebutan(d), Gaya { huruf: SANS_TEBAL, ..abu }, 0.0).tengah());
        let judul = Gaya { huruf: SERIF_TEBAL, ukuran: 20.0, baris: 25.0, warna: HITAM };
        self.tambah(Blok::baru(str_(d, "judul"), judul, 6.0).tengah());
        if putusan(d) {
            self.tambah(Blok::baru(format!("Diucapkan {}. {}.", str_(d, "tanggal"), str_(d, "hasil")), abu, 6.0).tengah());
            self.naskah_resmi(d);
            return;
        }
        self.tambah(Blok::baru(str_(d, "lembaran_negara"), abu, 6.0).tengah());
        let st = &d["status"];
        let status = if st["berlaku"].as_bool().unwrap_or(false) { "Berlaku" } else { "Tidak berlaku" };
        let catatan = tanpa_petunjuk(&str_(st, "catatan"));
        let catatan = if catatan.starts_with(status) { catatan } else { format!("{status}. {catatan}") };
        self.tambah(Blok::baru(catatan, abu, 6.0).tengah());
        for u in larik(&st["perubahan"]) {
            let mut t = format!("Perubahan: {}", str_(u, "peraturan"));
            if !str_(u, "tanggal").is_empty() {
                t += &format!(" ({})", str_(u, "tanggal"));
            }
            self.tambah(Blok::baru(format!("{t}. {}", tanpa_petunjuk(&str_(u, "catatan"))), CATATAN, 4.0));
        }
        self.naskah_resmi(d);
    }

    fn naskah_resmi(&mut self, d: &Value) {
        let kecil = Gaya { warna: HITAM, ..JELAS };
        self.tambah(Blok::baru("Ini bukan naskah resmi. Untuk keperluan hukum, periksa PDF resminya:", Gaya { huruf: SANS_TEBAL, ..kecil }, 14.0).tahan());
        for p in larik(&d["pdf_resmi"]) {
            let url = str_(p, "url");
            let mut b = Blok::baru(format!("{}: {}", str_(p, "judul"), url.trim_start_matches("https://")), kecil, 2.0).label("•".into(), 10.0);
            b.url = Some(url);
            self.tambah(b);
        }
    }

    fn seksi(&mut self, judul: &str) {
        let g = Gaya { huruf: SERIF_TEBAL, ukuran: 14.0, baris: 18.0, warna: HITAM };
        self.tambah(Blok::baru(judul, g, 24.0).tengah().tahan().tanda(0, judul.into()));
    }

    fn daftar(&mut self, judul: &str, v: &Value, huruf: bool) {
        let isi: Vec<&str> = larik(v).iter().filter_map(Value::as_str).filter(|t| !t.trim().is_empty()).collect();
        if isi.is_empty() {
            return;
        }
        self.tambah(Blok::baru(judul, Gaya { huruf: SERIF_TEBAL, ..ISI }, 12.0).tahan());
        for (i, t) in isi.iter().enumerate() {
            let label = match huruf {
                true if i < 26 && isi.len() > 1 => format!("{}.", (b'a' + i as u8) as char),
                _ if isi.len() > 1 => format!("{}.", i + 1),
                _ => String::new(),
            };
            self.tambah(Blok::baru(*t, ISI, 4.0).label(label, INDEN));
        }
    }

    fn seluruhnya(&mut self, d: &Value) {
        self.sampul(d);
        if !larik(&d["pembukaan"]).is_empty() {
            self.seksi("Pembukaan");
            self.alinea(&d["pembukaan"]);
        }
        let k = &d["konsideran"];
        if k.is_object() {
            for (i, t) in larik(&k["pembuka"]).iter().filter_map(Value::as_str).enumerate() {
                self.tambah(Blok::baru(t, ISI, if i == 0 { 26.0 } else { 6.0 }).tengah());
            }
            self.daftar("Menimbang", &k["menimbang"], true);
            self.daftar("Mengingat", &k["mengingat"], false);
            for t in larik(&k["persetujuan"]).iter().filter_map(Value::as_str) {
                self.tambah(Blok::baru(t, ISI, 8.0).tengah());
            }
            if !str_(k, "memutuskan").is_empty() {
                self.tambah(Blok::baru("Memutuskan", Gaya { huruf: SERIF_TEBAL, ..ISI }, 12.0).tahan());
                self.tambah(Blok::baru(format!("Menetapkan: {}", str_(k, "memutuskan")), ISI, 4.0));
            }
        }
        if !larik(&d["batang"]).is_empty() {
            self.seksi("Batang Tubuh");
            larik(&d["batang"]).iter().for_each(|p| self.pasal(p, 1));
        }
        let lu = &d["lampiran_utama"];
        if lu.is_object() {
            self.seksi("Lampiran");
            self.tambah(Blok::baru(str_(lu, "judul"), NO_PASAL, 6.0).tengah());
            self.tambah(Blok::baru(str_(lu, "catatan"), CATATAN, 6.0).tengah());
            self.daftar("Menimbang", &lu["menimbang"], true);
            self.daftar("Mengingat", &lu["mengingat"], false);
        }
        self.simpul(&d["isi"], 0);
        self.tambah(Blok::baru(str_(d, "penutup"), ISI, 16.0));
        if !larik(&d["lampiran"]).is_empty() {
            self.seksi("Lampiran");
            larik(&d["lampiran"]).iter().for_each(|l| self.lampiran(l, d));
        }
        let s = &d["pengesahan"];
        if s.is_object() {
            self.seksi("Pengesahan");
            for (kata, x) in [("Disahkan", &s["disahkan"]), ("Diundangkan", &s["diundangkan"])] {
                if x.is_object() {
                    let baris = [format!("{kata} di {}", str_(x, "tempat")), format!("pada tanggal {}", str_(x, "tanggal")), str_(x, "jabatan"), str_(x, "nama")];
                    self.tambah(Blok::baru(baris.join("\n"), ISI, 10.0));
                }
            }
        }
        if self.penjelasan {
            for (judul, v) in [("Penjelasan Umum".to_string(), &d["penjelasan_umum"]), (format!("Penjelasan Umum {}", str_(lu, "singkat")), &lu["penjelasan_umum"])] {
                if !larik(v).is_empty() {
                    self.seksi(&judul);
                    self.alinea(v);
                }
            }
        }
        self.tambah(Blok::baru(str_(d, "sumber"), CATATAN, 24.0));
    }

    fn lampiran(&mut self, l: &Value, d: &Value) {
        let judul = str_(l, "judul");
        self.tambah(Blok::baru(judul.clone(), NO_PASAL, 16.0).tengah().tahan().tanda(1, judul.clone()));
        self.tambah(Blok::baru(str_(l, "isi"), ISI, 3.0).tengah());
        self.tambah(Blok::baru(str_(l, "catatan"), CATATAN, 4.0).tengah());
        let bagian = larik(&l["bagian"]);
        if bagian.is_empty() {
            self.tambah(Blok::baru("Isi lampiran ini belum diubah menjadi teks. Baca di PDF resminya:", CATATAN, 4.0).tahan());
        }
        let utama = [serde_json::json!({ "nama": "PDF resmi peraturan ini", "url": d["pdf_resmi"][0]["url"] })];
        let sendiri = [serde_json::json!({ "nama": format!("PDF resmi {judul}"), "url": l["pdf"] })];
        let berkas = match (l["pdf"].is_string(), larik(&l["berkas"])) {
            (true, _) => &sendiri[..],
            (_, []) => &utama[..],
            (_, b) => b,
        };
        for b in berkas {
            self.tautan(&str_(b, "nama"), str_(b, "url"), JELAS);
        }
        let mut kelompok = String::new();
        for p in bagian {
            let k = str_(p, "kelompok");
            if !k.is_empty() && k != kelompok {
                let g = Gaya { huruf: SERIF_TEBAL, ukuran: 13.0, baris: 17.0, warna: HITAM };
                self.tambah(Blok::baru(k.clone(), g, 24.0).tengah().tahan().tanda(2, k.clone()));
                kelompok = k;
            }
            self.butir_blok(p, 3);
        }
    }

    fn tautan(&mut self, nama: &str, url: String, gaya: Gaya) {
        let mut b = Blok::baru(format!("{nama} (tautan)"), gaya, 2.0).label("•".into(), 10.0);
        b.url = Some(url);
        self.tambah(b);
    }

    /// Satu pasal saja, dengan letaknya di peraturan. false = pasalnya tidak ada.
    fn satu_pasal(&mut self, d: &Value, id: &str) -> bool {
        let mut jalur = Vec::new();
        let batang = larik(&d["batang"]).iter().find(|p| id_pasal(p) == id);
        let lampiran = larik(&d["lampiran"]).iter().find_map(|l| larik(&l["bagian"]).iter().find(|p| str_(p, "id") == id).map(|p| (l, p)));
        if let Some((l, _)) = lampiran {
            jalur.push(str_(l, "judul"));
        }
        let Some(p) = batang.or(lampiran.map(|x| x.1)).or_else(|| temukan(&d["isi"], id, &mut jalur)) else {
            return false;
        };
        let abu = Gaya { huruf: SANS, ukuran: 9.5, baris: 13.0, warna: ABU };
        self.tambah(Blok::baru(sebutan(d), Gaya { huruf: SANS_TEBAL, ..abu }, 0.0));
        self.tambah(Blok::baru(str_(d, "judul"), Gaya { huruf: SERIF_TEBAL, ukuran: 15.0, baris: 19.0, warna: HITAM }, 3.0));
        if d["status"]["berlaku"] == false {
            self.tambah(Blok::baru(format!("Tidak berlaku. {}", str_(&d["status"], "catatan")), CATATAN, 4.0));
        }
        self.tambah(Blok::baru(jalur.join(" › "), abu, 8.0));
        self.pasal(p, 0);
        self.naskah_resmi(d);
        true
    }

    fn simpul(&mut self, v: &Value, tingkat: usize) {
        for n in larik(v) {
            if n["jenis"] == "pasal" {
                self.pasal(n, tingkat);
                continue;
            }
            let nama = nama_simpul(n);
            let besar = matches!(n["jenis"].as_str(), Some("buku" | "bab" | "aturan" | "perubahan"));
            let g = Gaya { huruf: SERIF_TEBAL, ukuran: if besar { 13.0 } else { 11.0 }, baris: if besar { 17.0 } else { 15.0 }, warna: HITAM };
            let mut judul = str_(n, "judul");
            if n["status"] == "dihapus" {
                judul += " (dihapus)";
            }
            let isi_tanda = [nama.as_str(), judul.as_str()].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(" · ");
            let atas = if besar { 24.0 } else { 16.0 };
            if nama.is_empty() {
                self.tambah(Blok::baru(judul, g, atas).tengah().tahan().tanda(tingkat, isi_tanda));
            } else {
                self.tambah(Blok::baru(nama, g, atas).tengah().tahan().tanda(tingkat, isi_tanda));
                self.tambah(Blok::baru(judul, g, 0.0).tengah().tahan());
            }
            self.tambah(Blok::baru(str_(n, "sub"), CATATAN, 2.0).tengah().tahan());
            if !str_(n, "judul_lama").is_empty() {
                let oleh = str_(&n["perubahan"], "oleh");
                let oleh = if oleh.is_empty() { oleh } else { format!(" oleh {oleh}") };
                self.tambah(Blok::baru(format!("Judul diubah{oleh}. Judul lama: “{}”.", str_(n, "judul_lama")), CATATAN, 4.0));
            }
            self.tambah(Blok::baru(str_(n, "catatan"), CATATAN, 4.0));
            self.alinea(&n["pengantar"]);
            self.simpul(&n["isi"], tingkat + 1);
            self.alinea(&n["penutup"]);
        }
    }

    /// Satu butir putusan ("[3.14]") atau satu bagian lampiran: alinea bertingkat, tabel, dan tautan gambar.
    fn butir_blok(&mut self, p: &Value, tingkat: usize) {
        let nama = str_(p, "nomor");
        self.tambah(Blok::baru(nama.clone(), NO_PASAL, 14.0).tahan().tanda(tingkat, nama));
        for b in larik(&p["blok"]) {
            if b["tabel"].is_array() {
                self.tambah(Blok::baru(str_(b, "judul"), Gaya { huruf: SERIF_TEBAL, ..ISI }, 10.0).tahan());
                let mut x = Blok::baru("", SEL, 5.0);
                x.tabel = Some(Tabel::urai(b));
                self.tambah(x);
                continue;
            }
            if b["gambar"].is_string() {
                self.tambah(Blok::baru(str_(b, "gambar"), Gaya { huruf: SERIF_TEBAL, ..ISI }, 10.0).tahan());
                self.tautan(&format!("Gambarnya ada di PDF resmi, halaman {}", str_(b, "hal")), str_(b, "url"), JELAS);
                continue;
            }
            let tebal = b["tebal"] == true;
            let mut x = Blok::baru(str_(b, "teks"), if tebal { Gaya { huruf: SERIF_TEBAL, ..ISI } } else { ISI }, 5.0);
            x.x = b["inden"].as_f64().unwrap_or(0.0) as f32 * 14.0;
            x.tengah = b["tengah"] == true;
            x.tahan = tebal;
            let label = str_(b, "label");
            let gantung = if label.is_empty() { 0.0 } else { INDEN };
            self.tambah(x.label(label, gantung));
        }
    }

    fn pasal(&mut self, p: &Value, tingkat: usize) {
        if p["blok"].is_array() {
            return self.butir_blok(p, tingkat);
        }
        let nama = format!("Pasal {}", str_(p, "nomor"));
        self.tambah(Blok::baru(nama.clone(), NO_PASAL, 16.0).tengah().tahan().tanda(tingkat, nama));
        // Yang dicetak hanya bunyi terakhir; asal perubahannya disebut di catatan.
        let versi = larik(&p["versi"]);
        let akhir = versi.last();
        let asli = akhir.is_none_or(|v| v["status"] == "asli");
        if let Some(v) = akhir.filter(|_| !asli) {
            let mut t = str_(v, "catatan");
            if t.is_empty() {
                t = format!("{} oleh {}.", kapital(&str_(v, "status")), str_(v, "sumber"));
            }
            if t.ends_with(':') {
                t.pop();
                t.push('.');
            }
            if !str_(v, "berlaku").is_empty() {
                t = format!("{t} Berlaku {}.", str_(v, "berlaku"));
            }
            self.tambah(Blok::baru(t, CATATAN, 3.0).tengah().tahan());
        }
        for r in larik(&p["riwayat"]) {
            self.tambah(Blok::baru(format!("{} oleh {}. {}", str_(r, "jenis"), str_(r, "oleh"), str_(r, "catatan") + if r["usang"] == true { " Pasal ini diubah sesudah putusan itu." } else { "" }), CATATAN, 3.0).tengah().tahan());
        }
        let bertingkat = versi.len() > 1;
        let ayat = if bertingkat { &akhir.unwrap()["ayat"] } else { &p["ayat"] };
        if !bertingkat {
            self.tambah(Blok::baru(str_(p, "pembuka"), ISI, 5.0));
            larik(&p["perubahan"]).iter().for_each(|c| self.butir(c));
        }
        self.ayat(ayat, 0.0);
        let jelas = match akhir {
            Some(v) if !larik(&v["penjelasan"]).is_empty() => &v["penjelasan"],
            Some(_) if bertingkat && !asli => &Value::Null,
            _ => &p["penjelasan"],
        };
        self.jelaskan(jelas, 0.0);
    }

    /// Satu butir perubahan di peraturan pengubah: instruksi lalu bunyi pasal barunya.
    fn butir(&mut self, c: &Value) {
        let no = str_(c, "no");
        let label = if no.is_empty() { no } else { format!("{no}.") };
        self.tambah(Blok::baru(str_(c, "instruksi"), ISI, 9.0).label(label, INDEN));
        if larik(&c["isi"]).is_empty() {
            larik(&c["pasal"]).iter().for_each(|x| self.kutipan(x));
        } else {
            larik(&c["isi"]).iter().for_each(|x| self.kutipan(x));
        }
        self.jelaskan(&c["penjelasan"], INDEN);
    }

    fn kutipan(&mut self, n: &Value) {
        if n["jenis"].is_null() || n["jenis"] == "pasal" {
            self.tambah(Blok::baru(format!("Pasal {}", str_(n, "nomor")), Gaya { huruf: SERIF_TEBAL, ..ISI }, 7.0).tengah().tahan());
            self.ayat(&n["ayat"], INDEN);
            return;
        }
        let judul = [nama_simpul(n), str_(n, "judul")].join("\n");
        self.tambah(Blok::baru(judul.trim(), Gaya { huruf: SERIF_TEBAL, ..ISI }, 9.0).tengah().tahan());
        larik(&n["isi"]).iter().for_each(|x| self.kutipan(x));
    }

    fn ayat(&mut self, v: &Value, x: f32) {
        for a in larik(v) {
            let no = str_(a, "nomor");
            if no.is_empty() {
                self.tambah(Blok::baru(str_(a, "teks"), ISI, 5.0).di(x));
            } else {
                self.tambah(Blok::baru(str_(a, "teks"), ISI, 5.0).di(x).label(format!("({no})"), INDEN));
            }
            let dalam = x + if no.is_empty() { 0.0 } else { INDEN };
            self.rincian(a, &["huruf", "angka", "sub", "sub2"], dalam);
            self.tambah(Blok::baru(str_(a, "penutup"), ISI, 3.0).di(dalam));
        }
    }

    fn rincian(&mut self, v: &Value, kunci: &[&str], x: f32) {
        let Some((k, sisa)) = kunci.split_first() else { return };
        for h in larik(&v[*k]) {
            let mut l = str_(h, "label");
            if !l.is_empty() && !l.ends_with([')', '.']) {
                l.push('.');
            }
            self.tambah(Blok::baru(str_(h, "teks"), ISI, 3.0).di(x).label(l, INDEN));
            self.rincian(h, sisa, x + INDEN);
            self.tambah(Blok::baru(str_(h, "penutup"), ISI, 3.0).di(x + INDEN));
        }
    }

    fn jelaskan(&mut self, v: &Value, x: f32) {
        if !self.penjelasan || larik(v).is_empty() {
            return;
        }
        let x = x + INDEN;
        self.tambah(Blok::baru("Penjelasan", JELAS_TEBAL, 7.0).di(x).tahan());
        for e in larik(v) {
            let isi = larik(&e["isi"]);
            let label = str_(e, "label");
            let sebaris = isi.len() == 1 && isi[0]["subjudul"].is_null() && isi[0]["butir"].is_null();
            if !label.is_empty() && sebaris {
                self.tambah(Blok::baru(format!("{label}: {}", str_(&isi[0], "teks")), JELAS, 2.0).di(x));
                continue;
            }
            self.tambah(Blok::baru(label, JELAS, 3.0).di(x).tahan());
            let mut isi = isi.iter().peekable();
            while let Some(b) = isi.next() {
                let butir = str_(b, "butir");
                let sub = str_(b, "subjudul");
                // "Huruf a" lalu "Cukup jelas." ditulis sebaris supaya hemat kertas.
                if !sub.is_empty() && isi.next_if(|n| n["teks"] == "Cukup jelas.").is_some() {
                    self.tambah(Blok::baru(format!("{sub}: Cukup jelas."), JELAS, 2.0).di(x));
                    continue;
                }
                self.tambah(Blok::baru(sub, JELAS_TEBAL, 3.0).di(x).tahan());
                let t = Blok::baru(str_(b, "teks"), JELAS, 2.0).di(x);
                self.tambah(if butir.is_empty() { t } else { t.label(format!("{butir}."), 16.0) });
            }
        }
    }
}

/// Buang kalimat petunjuk layar ("geser versinya…", "bertanda titik…") yang tidak berlaku di kertas.
fn tanpa_petunjuk(s: &str) -> String {
    let mut out = String::new();
    for k in s.split_inclusive(['.', ';']) {
        if !["geser", "bertanda titik"].iter().any(|p| k.contains(p)) {
            out += k;
        }
    }
    let out = out.trim();
    out.strip_suffix(';').map(|o| format!("{o}.")).unwrap_or_else(|| out.to_string())
}

fn kapital(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|a| a.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

fn nama_simpul(n: &Value) -> String {
    let no = str_(n, "nomor");
    match n["jenis"].as_str() {
        Some("buku") => format!("BUKU {}", no.to_uppercase()),
        Some("bab") if !no.is_empty() => format!("BAB {no}"),
        Some("bagian") => format!("Bagian {no}"),
        Some("paragraf") => format!("Paragraf {no}"),
        _ => String::new(),
    }
}

fn temukan<'a>(v: &'a Value, id: &str, jalur: &mut Vec<String>) -> Option<&'a Value> {
    for n in larik(v) {
        if n["jenis"] == "pasal" {
            if id_pasal(n) == id {
                return Some(n);
            }
            continue;
        }
        jalur.push(format!("{} {}", nama_simpul(n), str_(n, "judul")).trim().to_string());
        if let Some(p) = temukan(&n["isi"], id, jalur) {
            return Some(p);
        }
        jalur.pop();
    }
    None
}

/* ---------- Tata letak: blok menjadi baris, baris menjadi halaman ---------- */

struct Baris {
    x: f32,
    y: f32,
    teks: String,
    gaya: Gaya,
    url: Option<String>,
    /// Garis datar selebar ini, bukan teks.
    garis: Option<f32>,
}

impl Baris {
    fn teks(x: f32, y: f32, teks: String, gaya: Gaya) -> Self {
        Baris { x, y, teks, gaya, url: None, garis: None }
    }
}

/// Tulis tabel mulai dari `y`; hasilnya letak sesudah tabel. Baris yang tidak muat pindah ke halaman berikutnya,
/// dan baris yang lebih tinggi dari separuh halaman boleh terpotong. Judul kolom diulang di tiap halaman.
fn tata_tabel(t: &Tabel, huruf: &[Huruf], halaman: &mut Vec<Vec<Baris>>, mut y: f32) -> f32 {
    // Tabel berkolom banyak memakai huruf yang lebih kecil.
    let g = if t.kolom > 6 { Gaya { ukuran: 7.2, baris: 9.0, ..SEL } } else { SEL };
    let lebar = LEBAR - 2.0 * TEPI;
    let kolom = t.lebar_kolom(huruf, g, lebar);
    let x: Vec<f32> = kolom.iter().scan(TEPI, |a, w| { let x = *a; *a += w + SELA; Some(x) }).collect();
    let selebar = |c: &Sel| kolom[c.di..c.di + c.kolom].iter().sum::<f32>() + SELA * (c.kolom - 1) as f32;
    let habis = x[t.kolom - 1] + kolom[t.kolom - 1];
    let gaya = |i: usize, c: &Sel| if i < t.kepala || (c.kolom == t.kolom && t.kolom > 1) { Gaya { huruf: SERIF_TEBAL, ..g } } else { g };
    let isi: Vec<Vec<Vec<String>>> = t.baris.iter().enumerate()
        .map(|(i, r)| r.iter().map(|c| { let s = gaya(i, c); pecah(&rapikan(&c.teks), &huruf[s.huruf], s.ukuran, selebar(c)) }).collect())
        .collect();
    // Isi sel yang menutup beberapa baris boleh turun ke baris-baris di bawahnya, asalkan jumlah tingginya cukup.
    let mut tinggi: Vec<usize> = t.baris.iter().zip(&isi).map(|(r, s)| r.iter().zip(s).filter(|(c, _)| c.baris == 1).map(|(_, l)| l.len()).max().unwrap_or(1).max(1)).collect();
    for (i, r) in t.baris.iter().enumerate() {
        for (c, l) in r.iter().zip(&isi[i]).filter(|(c, _)| c.baris > 1) {
            let akhir = (i + c.baris).min(tinggi.len());
            let ada: usize = tinggi[i..akhir].iter().sum();
            tinggi[akhir - 1] += l.len().saturating_sub(ada);
        }
    }
    const PAD: f32 = 5.0;
    let kepala: f32 = tinggi[..t.kepala].iter().map(|n| *n as f32 * g.baris + PAD).sum();
    // Sel gabungan ditulis turun melewati baris-baris yang ditutupnya; sisanya diteruskan di halaman berikutnya.
    // Isinya: (indeks baris, sel, baris teks yang belum tertulis).
    let mut sisa: Vec<(usize, usize, usize)> = Vec::new();
    let sambung = |hal: &mut Vec<Baris>, sisa: &mut [(usize, usize, usize)], y: f32| {
        for (bi, n, j) in sisa {
            let (c, mut y) = (&t.baris[*bi][*n], y + PAD / 2.0);
            while let Some(k) = isi[*bi][*n].get(*j).filter(|_| y + g.baris <= BAWAH) {
                hal.push(Baris::teks(x[c.di], y + 0.8 * g.baris, k.clone(), gaya(*bi, c)));
                *j += 1;
                y += g.baris;
            }
        }
    };
    let garis = |hal: &mut Vec<Baris>, x: f32, y: f32, w: f32| hal.push(Baris { garis: Some(w), ..Baris::teks(x, y, String::new(), g) });
    let judul = |halaman: &mut Vec<Vec<Baris>>, y: &mut f32| {
        let hal = halaman.last_mut().unwrap();
        for (i, r) in t.baris[..t.kepala].iter().enumerate() {
            for (c, l) in r.iter().zip(&isi[i]) {
                garis(hal, x[c.di], *y, selebar(c));
                for (j, k) in l.iter().enumerate() {
                    hal.push(Baris::teks(x[c.di], *y + PAD / 2.0 + (j as f32 + 0.8) * g.baris, k.clone(), gaya(i, c)));
                }
            }
            *y += tinggi[i] as f32 * g.baris + PAD;
        }
    };
    if y + kepala + 3.0 * g.baris > BAWAH {
        halaman.push(Vec::new());
        y = ATAS;
    }
    judul(halaman, &mut y);
    for i in t.kepala..t.baris.len() {
        let t_baris = tinggi[i] as f32 * g.baris + PAD;
        let baru = |halaman: &mut Vec<Vec<Baris>>, y: &mut f32| {
            garis(halaman.last_mut().unwrap(), TEPI, *y, habis - TEPI);
            halaman.push(Vec::new());
            *y = ATAS;
            judul(halaman, y);
        };
        // Judul kelompok baris tidak ditinggal sendirian di dasar halaman.
        let perlu = t_baris + if t.baris[i].len() == 1 && i + 1 < tinggi.len() { tinggi[i + 1].min(4) as f32 * g.baris + PAD } else { 0.0 };
        if y + perlu > BAWAH && (t_baris < (BAWAH - ATAS) / 2.0 || y + 3.0 * g.baris > BAWAH) {
            baru(halaman, &mut y);
            sambung(halaman.last_mut().unwrap(), &mut sisa, y);
        }
        for c in &t.baris[i] {
            garis(halaman.last_mut().unwrap(), x[c.di], y, selebar(c));
        }
        let mulai = sisa.len();
        sisa.extend(t.baris[i].iter().enumerate().filter(|(_, c)| c.baris > 1).map(|(n, _)| (i, n, 0)));
        sambung(halaman.last_mut().unwrap(), &mut sisa[mulai..], y);
        y += PAD / 2.0;
        for j in 0..tinggi[i] {
            if y + g.baris > BAWAH {
                baru(halaman, &mut y);
                sambung(halaman.last_mut().unwrap(), &mut sisa, y);
                y += PAD / 2.0;
            }
            let hal = halaman.last_mut().unwrap();
            for (c, l) in t.baris[i].iter().zip(&isi[i]).filter(|(c, _)| c.baris == 1) {
                if let Some(k) = l.get(j) {
                    hal.push(Baris::teks(x[c.di], y + 0.8 * g.baris, k.clone(), gaya(i, c)));
                }
            }
            y += g.baris;
        }
        y += PAD / 2.0;
    }
    garis(halaman.last_mut().unwrap(), TEPI, y, habis - TEPI);
    y + 4.0
}

fn pecah(teks: &str, h: &Huruf, ukuran: f32, lebar: f32) -> Vec<String> {
    let mut out = Vec::new();
    for paragraf in teks.lines() {
        let mut kini = String::new();
        let mut isi = 0.0;
        for kata in paragraf.split_whitespace() {
            // "Undang-Undang" dan alamat web boleh dipotong sesudah tanda hubung atau garis miring.
            for (i, bagian) in kata.split_inclusive(['-', '/']).enumerate() {
                let sela = if i == 0 && !kini.is_empty() { " " } else { "" };
                let w = h.lebar(sela, ukuran) + h.lebar(bagian, ukuran);
                if isi + w <= lebar {
                    kini += sela;
                    kini += bagian;
                    isi += w;
                    continue;
                }
                if !kini.is_empty() {
                    out.push(std::mem::take(&mut kini));
                }
                isi = 0.0;
                for c in bagian.chars() {
                    let w = h.lebar(c.encode_utf8(&mut [0; 4]), ukuran);
                    if isi + w > lebar {
                        out.push(std::mem::take(&mut kini));
                        isi = 0.0;
                    }
                    kini.push(c);
                    isi += w;
                }
            }
        }
        if !kini.is_empty() {
            out.push(kini);
        }
    }
    out
}

struct Tanda {
    tingkat: usize,
    judul: String,
    halaman: usize,
    y: f32,
}

fn tata(blok: &[Blok], huruf: &[Huruf]) -> (Vec<Vec<Baris>>, Vec<Tanda>) {
    let lebar = LEBAR - 2.0 * TEPI;
    let baris: Vec<Vec<String>> = blok
        .iter()
        .map(|b| pecah(&rapikan(&b.teks), &huruf[b.gaya.huruf], b.gaya.ukuran, lebar - b.x - b.gantung))
        .collect();
    let (mut halaman, mut tanda) = (vec![Vec::new()], Vec::new());
    let mut y = ATAS;
    for (i, b) in blok.iter().enumerate() {
        // Tinggi yang harus muat: judul bersama dua baris pertama dari isi yang mengikutinya.
        let mut perlu = 0.0;
        for (b, l) in blok[i..].iter().zip(&baris[i..]) {
            let n = if b.tahan { l.len() } else { l.len().min(2) };
            // Tabel: judul kolom dan dua baris pertamanya.
            let n = if b.tabel.is_some() { 6 } else { n };
            perlu += b.atas + n as f32 * b.gaya.baris;
            if !b.tahan {
                break;
            }
        }
        let awal = halaman.last().unwrap().is_empty();
        if !awal && y + perlu > BAWAH && perlu < BAWAH - ATAS {
            halaman.push(Vec::new());
            y = ATAS;
        } else if !awal {
            y += b.atas;
        }
        if let Some((tingkat, judul)) = &b.tanda {
            tanda.push(Tanda { tingkat: *tingkat, judul: judul.clone(), halaman: halaman.len() - 1, y });
        }
        if let Some(t) = b.tabel.as_ref().filter(|t| t.kolom > 0) {
            y = tata_tabel(t, huruf, &mut halaman, y);
            continue;
        }
        let kosong = [String::new()];
        let isi: &[String] = if baris[i].is_empty() { &kosong } else { &baris[i] };
        for (j, t) in isi.iter().enumerate() {
            if y + b.gaya.baris > BAWAH {
                halaman.push(Vec::new());
                y = ATAS;
            }
            let dasar = y + b.gaya.baris * 0.75;
            let hal = halaman.last_mut().unwrap();
            if j == 0 && !b.label.is_empty() {
                hal.push(Baris::teks(TEPI + b.x, dasar, rapikan(&b.label), b.gaya));
            }
            let geser = if b.tengah { (lebar - huruf[b.gaya.huruf].lebar(t, b.gaya.ukuran)) / 2.0 } else { b.x + b.gantung };
            hal.push(Baris { x: TEPI + geser, y: dasar, teks: t.clone(), gaya: b.gaya, url: b.url.clone(), garis: None });
            y += b.gaya.baris;
        }
    }
    (halaman, tanda)
}

/// Tanda datar menjadi daftar isi bertingkat.
fn daftar_isi(tanda: &[Tanda]) -> Vec<OutlineNode> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < tanda.len() {
        let t = &tanda[i];
        let akhir = tanda[i + 1..].iter().position(|x| x.tingkat <= t.tingkat).map_or(tanda.len(), |n| i + 1 + n);
        let mut n = OutlineNode::new(t.judul.clone(), XyzDestination::new(t.halaman, Point::from_xy(0.0, (t.y - 12.0).max(0.0))));
        daftar_isi(&tanda[i + 1..akhir]).into_iter().for_each(|a| n.push_child(a));
        out.push(n);
        i = akhir;
    }
    out
}

/// Buat PDF dari JSON peraturan. Hasil: isi berkas dan jumlah halamannya.
pub fn pdf(d: &Value, pilihan: &Pilihan) -> Hasil<(Vec<u8>, usize)> {
    let mut s = Penyusun { blok: Vec::new(), penjelasan: pilihan.penjelasan };
    match &pilihan.pasal {
        Some(id) if !s.satu_pasal(d, id) => return Err("Pasal ini tidak ditemukan.".into()),
        Some(_) => {}
        None => s.seluruhnya(d),
    }
    let huruf = Huruf::semua();
    let (halaman, tanda) = tata(&s.blok, &huruf);

    let resmi = str_(&d["pdf_resmi"][0], "url");
    let label = [
        (format!("Diunduh dari aplikasi HukumApa, {}", pilihan.tanggal), None),
        (SITUS.to_string(), Some(format!("https://{SITUS}"))),
        (format!("Bukan naskah resmi. PDF resmi: {}", resmi.trim_start_matches("https://")), Some(resmi)),
    ];
    let judul = format!("{} · {}", str_(d, "singkatan"), sebutan(d));
    let mut dok = Document::new();
    dok.set_metadata(Metadata::new().title(judul).language("id".into()).creator(format!("HukumApa ({SITUS})")));
    let jumlah = halaman.len();
    for (i, mut baris) in halaman.into_iter().enumerate() {
        for (j, (teks, url)) in label.iter().enumerate() {
            let y = TINGGI - 44.0 + j as f32 * LABEL.baris;
            baris.push(Baris { x: TEPI, y, teks: teks.clone(), gaya: LABEL, url: url.clone(), garis: None });
        }
        let nomor = format!("{} · {} / {jumlah}", str_(d, "singkatan"), i + 1);
        let nomor = rapikan(&nomor);
        let x = LEBAR - TEPI - huruf[SANS].lebar(&nomor, 8.0);
        baris.push(Baris::teks(x, TINGGI - 44.0, nomor, Gaya { ukuran: 8.0, ..LABEL }));

        let mut hal = dok.start_page_with(PageSettings::from_wh(LEBAR, TINGGI).unwrap());
        let mut kanvas = hal.surface();
        for b in &baris {
            let (r, g, bl) = b.gaya.warna;
            kanvas.set_fill(Some(Fill { paint: rgb::Color::new(r, g, bl).into(), ..Default::default() }));
            if let Some(kotak) = b.garis.and_then(|w| Rect::from_ltrb(b.x, b.y, b.x + w, b.y + 0.4)) {
                let mut p = PathBuilder::new();
                p.push_rect(kotak);
                kanvas.draw_path(&p.finish().expect("garis"));
                continue;
            }
            let h = &huruf[b.gaya.huruf];
            let mut x = b.x;
            for (cadangan, teks) in h.potong(&b.teks) {
                let font = if cadangan { &h.cadangan } else { &h.font };
                kanvas.draw_text(Point::from_xy(x, b.y), font.clone(), b.gaya.ukuran, teks, false, TextDirection::LeftToRight);
                x += h.lebar(teks, b.gaya.ukuran);
            }
        }
        kanvas.finish();
        for b in &baris {
            let Some(url) = &b.url else { continue };
            let w = huruf[b.gaya.huruf].lebar(&b.teks, b.gaya.ukuran);
            if let Some(kotak) = Rect::from_ltrb(b.x, b.y - b.gaya.ukuran, b.x + w.max(1.0), b.y + b.gaya.ukuran * 0.3) {
                hal.add_annotation(LinkAnnotation::new(kotak, Target::Action(Action::Link(LinkAction::new(url.clone())))).into());
            }
        }
        hal.finish();
    }
    let mut isi = Outline::new();
    daftar_isi(&tanda).into_iter().for_each(|n| isi.push_child(n));
    dok.set_outline(isi);
    let b = dok.finish().map_err(|x| format!("PDF tidak bisa dibuat: {x:?}"))?;
    Ok((b, jumlah))
}

/// "Lampiran I 1.1.1. Peningkatan Masyarakat Sehat…", dipotong supaya nama berkasnya tidak kepanjangan.
fn nama_bagian(d: &Value, id: &str) -> String {
    let ada = larik(&d["lampiran"]).iter().find_map(|l| {
        let p = larik(&l["bagian"]).iter().find(|p| str_(p, "id") == id)?;
        Some(format!("{} {}", str_(l, "judul"), str_(p, "nomor")))
    });
    ada.unwrap_or_default().chars().take(70).collect::<String>().trim().to_string()
}

/// "KUHP Pasal 476.pdf", tanpa huruf yang dilarang di nama berkas Windows dan Mac.
pub fn nama_berkas(d: &Value, pasal: Option<&str>) -> String {
    let mut n = str_(d, "singkatan");
    if let Some(id) = pasal {
        n += &match id.strip_prefix("p-") {
            Some(no) if putusan(d) => format!(" paragraf {}", no.replace('-', ".")),
            _ if id.starts_with("lampiran-") => format!(" {}", nama_bagian(d, id)),
            _ => format!(" {}", kapital(&id.replace('-', " "))),
        };
    }
    let n: String = n.chars().map(|c| if c.is_alphanumeric() || " .()-".contains(c) { c } else { '-' }).collect();
    format!("HukumApa - {}.pdf", n.trim())
}

#[cfg(test)]
mod uji {
    use super::*;
    use crate::katalog::{Katalog, Sumber};
    use std::path::PathBuf;

    fn pilihan(pasal: Option<&str>) -> Pilihan {
        Pilihan { pasal: pasal.map(Into::into), penjelasan: true, tanggal: "23 Desember 2026".into() }
    }

    /// Set HUKUMAPA_PDF=<folder> untuk menyimpan PDF-nya dan memeriksanya dengan mata.
    #[test]
    fn semua_peraturan_menjadi_pdf() {
        let s = Sumber::Folder(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("paket"));
        let k = Katalog::urai(&s.katalog().unwrap()).unwrap();
        let huruf = Huruf::semua();
        for e in k.semua() {
            let d: Value = serde_json::from_slice(&s.berkas(e).unwrap()).unwrap();
            let mut p = Penyusun { blok: Vec::new(), penjelasan: true };
            p.seluruhnya(&d);
            for b in &p.blok {
                let sel: String = b.tabel.iter().flat_map(|t| &t.baris).flatten().map(|c| c.teks.as_str()).collect();
                for c in rapikan(&format!("{}{}{sel}", b.label, b.teks)).chars().filter(|c| !c.is_whitespace()) {
                    // Beberapa kutipan aksara Korea, CJK, dan Arab di putusan MK belum ada di fon: di PDF tampil sebagai kotak.
                    let aksara_asing = e.slug.starts_with("mk-")
                        && matches!(
                            c,
                            '\u{ac00}'..='\u{d7a3}'
                                | '\u{4e00}'..='\u{9fff}'
                                | '\u{0600}'..='\u{06ff}'
                                | '\u{fb50}'..='\u{fdff}'
                                | '\u{fe70}'..='\u{feff}'
                        );
                    let h = &huruf[b.gaya.huruf];
                    assert!(aksara_asing || h.muka.glyph_index(c).is_some() || h.perlu_cadangan(c), "{}: {c:?} tidak ada di fon", e.slug);
                }
            }
            let (b, n) = pdf(&d, &pilihan(None)).unwrap();
            assert!(n > 0 && b.starts_with(b"%PDF"), "{}", e.slug);
            if let Ok(f) = std::env::var("HUKUMAPA_PDF") {
                std::fs::write(PathBuf::from(f).join(format!("{}.pdf", e.slug)), &b).unwrap();
            }
        }
    }

    #[test]
    fn lampiran_dengan_tabel() {
        let s = Sumber::Folder(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("paket"));
        let k = Katalog::urai(&s.katalog().unwrap()).unwrap();
        let d: Value = serde_json::from_slice(&s.berkas(k.cari("perpres-116-2026").unwrap()).unwrap()).unwrap();
        // Semua kata di sel tabel ikut tercetak, tidak ada baris yang melewati tepi halaman.
        let mut p = Penyusun { blok: Vec::new(), penjelasan: true };
        p.seluruhnya(&d);
        let huruf = Huruf::semua();
        let (halaman, _) = tata(&p.blok, &huruf);
        let rapat = |s: &str| s.chars().filter(|c| !c.is_whitespace()).count();
        let harus: usize = p.blok.iter().flat_map(|b| &b.tabel).map(|t| t.baris[t.kepala..].iter().flatten().map(|c| rapat(&c.teks)).sum::<usize>()).sum();
        let ada: usize = halaman.iter().flatten().filter(|b| b.gaya.ukuran < 8.6 && b.gaya.warna == HITAM).map(|b| rapat(&b.teks)).sum();
        assert!(harus > 60_000 && ada >= harus, "{ada} dari {harus}");
        for b in halaman.iter().flatten() {
            let w = b.garis.unwrap_or_else(|| huruf[b.gaya.huruf].lebar(&b.teks, b.gaya.ukuran));
            assert!(b.y <= BAWAH + 3.0 && b.x + w <= LEBAR - TEPI + 2.0, "{} {} {:?}", b.y, b.x + w, b.teks);
        }
        let (b, n) = pdf(&d, &pilihan(Some("lampiran-3-7"))).unwrap();
        if let Ok(f) = std::env::var("HUKUMAPA_PDF") {
            std::fs::write(PathBuf::from(&f).join("lampiran-bagian.pdf"), &b).unwrap();
            std::fs::write(PathBuf::from(&f).join("lampiran.pdf"), pdf(&d, &pilihan(None)).unwrap().0).unwrap();
        }
        assert!(n <= 2);
        assert_eq!(nama_berkas(&d, Some("lampiran-3-7")), "HukumApa - Perpres Rencana Induk Bidang Kesehatan Lampiran III Aceh.pdf");
    }

    #[test]
    fn satu_pasal() {
        let s = Sumber::Folder(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("paket"));
        let k = Katalog::urai(&s.katalog().unwrap()).unwrap();
        let d: Value = serde_json::from_slice(&s.berkas(k.cari("kuhp").unwrap()).unwrap()).unwrap();
        let (b, n) = pdf(&d, &pilihan(Some("pasal-476"))).unwrap();
        assert_eq!(n, 1);
        if let Ok(f) = std::env::var("HUKUMAPA_PDF") {
            std::fs::write(PathBuf::from(f).join("satu-pasal.pdf"), &b).unwrap();
        }
        assert!(pdf(&d, &pilihan(Some("pasal-9999"))).is_err());
        assert_eq!(tanpa_petunjuk("Bunyi terbaru; versi lama dapat digeser per pasal."), "Bunyi terbaru.");
        assert_eq!(nama_berkas(&d, Some("pasal-476")), "HukumApa - KUHP Pasal 476.pdf");
    }
}
