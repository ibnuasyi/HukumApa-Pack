//! Perpustakaan di komputer pengguna: satu berkas SQLite berisi teks peraturan dan indeks pencarian.
use crate::katalog::{Entri, Hasil};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{Map, Value};
use std::io::{Read, Write};
use std::path::Path;

pub struct Perpus {
    db: Connection,
}

#[derive(Serialize)]
pub struct Temuan {
    slug: String,
    singkatan: String,
    anchor: String,
    nomor: String,
    letak: String,
    kutipan: String,
    /// Status bunyi terakhir: "" (asli), "diubah", "disisipkan", "dihapus", atau "dicabut".
    status: String,
    /// Akibat putusan MK: "" (tidak ada), "batal", "sebagian", "syarat", atau "usang".
    mk: String,
}

#[derive(Serialize)]
pub struct HasilCari {
    pub jumlah: i64,
    pub temuan: Vec<Temuan>,
}

/// Pencarian lintas pasal hanya untuk peraturan; putusan dicari di dalam pembacanya.
const BUKAN_PUTUSAN: &str = "json_extract(u.info,'$.jenis_dokumen') IS NULL";

/// Peraturan pengubah yang isinya sudah masuk ke peraturan induk: tampil di bawah naskah induknya.
const PENGUBAH: &str = "coalesce(json_extract(u.info,'$.status') LIKE 'Sudah masuk%', 0)";

#[derive(Serialize)]
pub struct Catatan {
    slug: String,
    anchor: String,
    isi: Value,
}

/// Peraturan yang tidak berlaku lagi: dicabut, dibatalkan, atau sudah masuk ke naskah induknya.
const MATI: &str = "(coalesce(json_extract(u.info,'$.status') LIKE 'Dicabut%' OR json_extract(u.info,'$.status') LIKE 'Dibatalkan%', 0))";

fn e(x: rusqlite::Error) -> String {
    format!("Perpustakaan di komputer ini bermasalah: {x}")
}

impl Perpus {
    pub fn buka(berkas: &Path) -> Hasil<Self> {
        Self::siapkan(Connection::open(berkas).map_err(e)?)
    }

    fn siapkan(db: Connection) -> Hasil<Self> {
        db.pragma_update(None, "journal_mode", "WAL").map_err(e)?;
        let versi: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(e)?;
        if versi > 3 {
            return Err("Perpustakaan ini dibuat oleh HukumApa versi lebih baru. Perbarui aplikasinya.".into());
        }
        if versi == 0 {
            db.execute_batch(
                "BEGIN;
                 CREATE TABLE peraturan(slug TEXT PRIMARY KEY, versi INTEGER NOT NULL, sha256 TEXT NOT NULL,
                   info TEXT NOT NULL, isi BLOB NOT NULL, dipasang TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
                 CREATE TABLE pasal(id INTEGER PRIMARY KEY, slug TEXT NOT NULL REFERENCES peraturan(slug),
                   anchor TEXT NOT NULL, nomor TEXT NOT NULL, letak TEXT NOT NULL);
                 CREATE INDEX pasal_slug ON pasal(slug);
                 CREATE VIRTUAL TABLE pasal_cari USING fts5(teks, letak, penjelasan,
                   tokenize='unicode61 remove_diacritics 2', prefix='3 4');
                 CREATE TABLE setelan(kunci TEXT PRIMARY KEY, nilai TEXT NOT NULL);
                 PRAGMA user_version=1;
                 COMMIT;",
            )
            .map_err(e)?;
        }
        let mut p = Perpus { db };
        if versi < 2 {
            p.isi_status()?;
        }
        if versi < 3 {
            p.isi_lampiran()?;
        }
        Ok(p)
    }

    /// Versi 2: status dan akibat putusan MK disimpan per pasal, supaya hasil pencarian bisa menyebutnya.
    /// Pasal yang sudah terpasang dihitung ulang dari teksnya, dalam satu transaksi.
    fn isi_status(&mut self) -> Hasil<()> {
        let slug: Vec<String> = {
            let mut q = self.db.prepare("SELECT slug FROM peraturan").map_err(e)?;
            let r = q.query_map([], |r| r.get(0)).map_err(e)?.collect::<Result<_, _>>().map_err(e)?;
            r
        };
        let mut semua = Vec::new();
        for s in slug {
            let d: Value = serde_json::from_str(&self.baca(&s)?).map_err(|x| x.to_string())?;
            semua.push((s, semua_pasal(&d)));
        }
        let tx = self.db.transaction().map_err(e)?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS catatan(slug TEXT, anchor TEXT, isi TEXT NOT NULL, PRIMARY KEY(slug, anchor));
             ALTER TABLE pasal ADD COLUMN status TEXT NOT NULL DEFAULT '';
             ALTER TABLE pasal ADD COLUMN mk TEXT NOT NULL DEFAULT '';",
        )
        .map_err(e)?;
        for (s, pasal) in &semua {
            let mut q = tx.prepare_cached("UPDATE pasal SET status=?, mk=? WHERE slug=? AND anchor=?").map_err(e)?;
            for p in pasal.iter().filter(|p| !p.status.is_empty() || !p.mk.is_empty()) {
                q.execute(params![p.status, p.mk, s, p.anchor]).map_err(e)?;
            }
        }
        tx.execute_batch("PRAGMA user_version=2;").map_err(e)?;
        tx.commit().map_err(e)
    }

    /// Versi 3: teks lampiran ikut dicari. Peraturan yang sudah terpasang dan punya teks lampiran diindeks ulang.
    fn isi_lampiran(&mut self) -> Hasil<()> {
        let slug: Vec<String> = {
            let mut q = self.db.prepare("SELECT slug FROM peraturan").map_err(e)?;
            let r = q.query_map([], |r| r.get(0)).map_err(e)?.collect::<Result<_, _>>().map_err(e)?;
            r
        };
        let mut semua = Vec::new();
        for s in slug {
            let isi = self.baca(&s)?;
            if !isi.contains("\"bagian\":[") {
                continue;
            }
            let d: Value = serde_json::from_str(&isi).map_err(|x| x.to_string())?;
            let mut pasal = Vec::new();
            bagian_lampiran(&d, &mut pasal);
            semua.push((s, pasal));
        }
        let tx = self.db.transaction().map_err(e)?;
        for (s, pasal) in &semua {
            masukkan(&tx, s, pasal)?;
        }
        tx.execute_batch("PRAGMA user_version=3;").map_err(e)?;
        tx.commit().map_err(e)
    }

    pub fn setelan(&self, kunci: &str) -> Hasil<Option<String>> {
        self.db
            .query_row("SELECT nilai FROM setelan WHERE kunci=?", [kunci], |r| r.get(0))
            .optional()
            .map_err(e)
    }

    pub fn simpan_setelan(&self, kunci: &str, nilai: Option<&str>) -> Hasil<()> {
        match nilai {
            Some(n) => self.db.execute("INSERT OR REPLACE INTO setelan VALUES(?,?)", [kunci, n]),
            None => self.db.execute("DELETE FROM setelan WHERE kunci=?", [kunci]),
        }
        .map(|_| ())
        .map_err(e)
    }

    /// Info katalog tiap peraturan yang terpasang, ditambah waktu pemasangannya (`dipasang`, UTC).
    pub fn terpasang(&self) -> Hasil<Vec<Value>> {
        let mut q = self.db.prepare_cached("SELECT info, dipasang FROM peraturan ORDER BY slug").map_err(e)?;
        let baris = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(e)?;
        baris
            .map(|b| {
                let (info, dipasang) = b.map_err(e)?;
                let mut v: Value = serde_json::from_str(&info).map_err(|x| x.to_string())?;
                v["dipasang"] = dipasang.into();
                Ok(v)
            })
            .collect()
    }

    /// Pasang atau perbarui satu peraturan. Semua langkah dalam satu transaksi: kalau gagal, versi lama tetap utuh.
    pub fn pasang(&mut self, entri: &Entri, isi: &[u8]) -> Hasil<()> {
        let d: Value = serde_json::from_slice(isi).map_err(|_| format!("Isi {} tidak bisa dibaca.", entri.slug))?;
        if d["slug"] != entri.slug.as_str() {
            return Err(format!("Isi berkas tidak cocok dengan {}.", entri.slug));
        }
        let pasal = semua_pasal(&d);
        if pasal.is_empty() {
            return Err(format!("{} tidak memuat satu pasal pun.", entri.slug));
        }
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(isi).map_err(|x| x.to_string())?;
        let gz = gz.finish().map_err(|x| x.to_string())?;
        let info = serde_json::to_string(entri).map_err(|x| x.to_string())?;

        let tx = self.db.transaction().map_err(e)?;
        hapus_dalam(&tx, &entri.slug).map_err(e)?;
        tx.execute(
            "INSERT INTO peraturan(slug,versi,sha256,info,isi) VALUES(?,?,?,?,?)",
            params![entri.slug, entri.versi, entri.sha256, info, gz],
        )
        .map_err(e)?;
        masukkan(&tx, &entri.slug, &pasal)?;
        tx.commit().map_err(e)
    }

    pub fn hapus(&mut self, slug: &str) -> Hasil<()> {
        let tx = self.db.transaction().map_err(e)?;
        hapus_dalam(&tx, slug).map_err(e)?;
        tx.commit().map_err(e)
    }

    /// Catatan dan sorotan pengguna, per pasal. Tidak terikat pada peraturan yang terpasang: menghapus atau
    /// memperbarui peraturan tidak menghapus catatannya.
    pub fn catatan(&self) -> Hasil<Vec<Catatan>> {
        let mut q = self.db.prepare_cached("SELECT slug, anchor, isi FROM catatan ORDER BY slug, rowid").map_err(e)?;
        let baris = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?))).map_err(e)?;
        baris
            .map(|b| {
                let (slug, anchor, isi) = b.map_err(e)?;
                Ok(Catatan { slug, anchor, isi: serde_json::from_str(&isi).map_err(|x| x.to_string())? })
            })
            .collect()
    }

    /// `isi` kosong = hapus catatan pasal itu.
    pub fn simpan_catatan(&self, slug: &str, anchor: &str, isi: Option<&Value>) -> Hasil<()> {
        match isi {
            Some(v) => self.db.execute(
                "INSERT INTO catatan VALUES(?1,?2,?3) ON CONFLICT(slug, anchor) DO UPDATE SET isi=?3",
                params![slug, anchor, v.to_string()],
            ),
            None => self.db.execute("DELETE FROM catatan WHERE slug=? AND anchor=?", [slug, anchor]),
        }
        .map(|_| ())
        .map_err(e)
    }

    pub fn hapus_semua_catatan(&self) -> Hasil<()> {
        self.db.execute("DELETE FROM catatan", []).map(|_| ()).map_err(e)
    }

    /// Kembalikan ruang bekas peraturan yang sudah dihapus ke komputer. Indeks FTS5 masih menyimpan kata yang
    /// dihapus sampai disusun ulang, dan berkas SQLite tidak mengecil tanpa VACUUM.
    pub fn padatkan(&self) -> Hasil<()> {
        self.db.execute_batch("INSERT INTO pasal_cari(pasal_cari) VALUES('rebuild'); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);").map_err(e)
    }

    pub fn baca(&self, slug: &str) -> Hasil<String> {
        let gz: Vec<u8> = self
            .db
            .query_row("SELECT isi FROM peraturan WHERE slug=?", [slug], |r| r.get(0))
            .optional()
            .map_err(e)?
            .ok_or("Peraturan ini belum diunduh.")?;
        let mut s = String::new();
        GzDecoder::new(&gz[..]).read_to_string(&mut s).map_err(|x| x.to_string())?;
        Ok(s)
    }

    /// Cari di semua pasal yang terpasang. Tanda [[ dan ]] di kutipan mengapit kata yang cocok.
    /// `berlaku`: lewati peraturan dan pasal yang tidak berlaku lagi.
    pub fn cari(&self, teks: &str, batas: u32, berlaku: bool) -> Hasil<HasilCari> {
        self.cari_saring(teks, batas, berlaku, None, None)
    }

    /// Pencarian lintas pasal dengan saringan tambahan `jenis` ("UUD", "UU", "Perppu", "PP", "Perpres", atau nama lengkap)
    /// dan `tahun` (tahun pengundangan).
    pub fn cari_saring(
        &self,
        teks: &str,
        batas: u32,
        berlaku: bool,
        jenis: Option<&str>,
        tahun: Option<i64>,
    ) -> Hasil<HasilCari> {
        let mut saring = if berlaku {
            format!("AND NOT {MATI} AND NOT {PENGUBAH} AND p.status NOT IN ('dihapus','dicabut') AND p.mk <> 'batal'")
        } else {
            String::new()
        };
        if let Some(j) = jenis.map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("semua")) {
            let klausa = match j {
                "UUD" => "json_extract(u.info,'$.jenis') IN ('Undang-Undang Dasar','Perubahan UUD')".to_string(),
                "UU" => "json_extract(u.info,'$.jenis') = 'Undang-Undang'".to_string(),
                "Perppu" | "Perpu" => {
                    "json_extract(u.info,'$.jenis') = 'Peraturan Pemerintah Pengganti Undang-Undang'".to_string()
                }
                "PP" => "json_extract(u.info,'$.jenis') = 'Peraturan Pemerintah'".to_string(),
                "Perpres" => "json_extract(u.info,'$.jenis') = 'Peraturan Presiden'".to_string(),
                lain => {
                    let aman = lain.replace('\'', "''");
                    format!("json_extract(u.info,'$.jenis') = '{aman}'")
                }
            };
            saring.push_str(" AND ");
            saring.push_str(&klausa);
        }
        if let Some(th) = tahun.filter(|&t| t > 1900 && t < 2200) {
            saring.push_str(&format!(" AND CAST(json_extract(u.info,'$.tahun') AS INTEGER) = {th}"));
        }

        let (nomor, sisa) = pisah_nomor(teks);
        let fts = kueri_fts(&sisa);
        if fts.is_empty() && nomor.is_none() {
            return Ok(HasilCari { jumlah: 0, temuan: vec![] });
        }
        let peta = |r: &rusqlite::Row| {
            Ok(Temuan {
                slug: r.get(0)?,
                singkatan: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                anchor: r.get(2)?,
                nomor: r.get(3)?,
                letak: r.get(4)?,
                status: r.get(5)?,
                mk: r.get(6)?,
                kutipan: r.get(7)?,
            })
        };
        let kolom = "p.slug, json_extract(u.info,'$.singkatan'), p.anchor, p.nomor, p.letak, p.status, p.mk";
        // "pasal 28E" = nomor; kata selain itu dicari di nama peraturannya ("pasal 5 kuhp").
        if let Some(n) = nomor {
            let nama = format!("%{}%", sisa.trim().replace(['%', '_'], ""));
            let syarat = "json_extract(u.info,'$.jenis_dokumen') IS NULL AND p.nomor = ?1 COLLATE NOCASE AND (json_extract(u.info,'$.singkatan') || ' ' ||
                json_extract(u.info,'$.judul') || ' uu ' || coalesce(json_extract(u.info,'$.nomor'),'') || '/' ||
                json_extract(u.info,'$.tahun')) LIKE ?2";
            let syarat = format!("{syarat} {saring}");
            let jumlah = self
                .db
                .query_row(
                    &format!("SELECT count(*) FROM pasal p JOIN peraturan u USING(slug) WHERE {syarat}"),
                    [&n, &nama],
                    |r| r.get(0),
                )
                .map_err(e)?;
            let mut q = self
                .db
                .prepare(&format!(
                    "SELECT {kolom}, substr(c.teks,1,240) FROM pasal p JOIN peraturan u USING(slug)
                     JOIN pasal_cari c ON c.rowid=p.id WHERE {syarat}
                     ORDER BY {MATI} OR {PENGUBAH}, (p.status IN ('dihapus','dicabut') OR p.mk = 'batal'),
                       CAST(json_extract(u.info,'$.tahun') AS INTEGER) DESC, p.id LIMIT ?3"
                ))
                .map_err(e)?;
            let temuan = q
                .query_map(params![n, nama, batas], peta)
                .map_err(e)?
                .collect::<Result<_, _>>()
                .map_err(e)?;
            return Ok(HasilCari { jumlah, temuan });
        }
        let jumlah = self
            .db
            .query_row(
                &format!(
                    "SELECT count(*) FROM pasal_cari JOIN pasal p ON p.id=pasal_cari.rowid JOIN peraturan u USING(slug)
                     WHERE pasal_cari MATCH ? AND {BUKAN_PUTUSAN} {saring}"
                ),
                [&fts],
                |r| r.get(0),
            )
            .map_err(e)?;
        let mut q = self
            .db
            .prepare(&format!(
                "SELECT {kolom}, snippet(pasal_cari,-1,'[[',']]','…',32)
                 FROM pasal_cari JOIN pasal p ON p.id=pasal_cari.rowid JOIN peraturan u USING(slug)
                 WHERE pasal_cari MATCH ? AND {BUKAN_PUTUSAN} {saring}
                 ORDER BY bm25(pasal_cari,4.0,6.0,1.0)
                   * (CASE WHEN {PENGUBAH} OR {MATI} THEN 0.45 WHEN p.status IN ('dihapus','dicabut') OR p.mk = 'batal' THEN 0.65 ELSE 1.0 END)
                 LIMIT ?"
            ))
            .map_err(e)?;
        let temuan = q
            .query_map(params![fts, batas], peta)
            .map_err(e)?
            .collect::<Result<_, _>>()
            .map_err(e)?;
        Ok(HasilCari { jumlah, temuan })
    }
}

fn hapus_dalam(db: &Connection, slug: &str) -> rusqlite::Result<()> {
    db.execute("DELETE FROM pasal_cari WHERE rowid IN (SELECT id FROM pasal WHERE slug=?)", [slug])?;
    db.execute("DELETE FROM pasal WHERE slug=?", [slug])?;
    db.execute("DELETE FROM peraturan WHERE slug=?", [slug])?;
    Ok(())
}

/// Setiap kata harus ada; kata dicocokkan dari awalnya ("curi" menemukan "curian"). "…" = frasa persis.
fn kueri_fts(teks: &str) -> String {
    let mut out = Vec::new();
    for (i, bagian) in teks.split('"').enumerate() {
        let kata: Vec<String> = bagian
            .split(|c: char| !c.is_alphanumeric())
            .filter(|k| !k.is_empty())
            .map(str::to_string)
            .collect();
        if i % 2 == 1 {
            if !kata.is_empty() {
                out.push(format!("\"{}\"", kata.join(" ")));
            }
        } else {
            out.extend(kata.iter().map(|k| format!("\"{k}\"*")));
        }
    }
    out.join(" ")
}

/// "pasal 5 kuhp" -> (Some("5"), "kuhp"); "pencurian" -> (None, "pencurian")
fn pisah_nomor(teks: &str) -> (Option<String>, String) {
    let kata: Vec<&str> = teks.split_whitespace().collect();
    for i in 0..kata.len() {
        let n = kata.get(i + 1).copied().unwrap_or("");
        let nomor = n.starts_with(|c: char| c.is_ascii_digit()) && n.chars().all(|c| c.is_ascii_alphanumeric());
        if kata[i].eq_ignore_ascii_case("pasal") && nomor {
            let sisa = [&kata[..i], &kata[i + 2..]].concat().join(" ");
            return (Some(n.to_string()), sisa);
        }
    }
    (None, teks.to_string())
}

/* ---------- Dari JSON peraturan ke baris indeks ---------- */

struct BarisPasal {
    anchor: String,
    nomor: String,
    letak: String,
    teks: String,
    penjelasan: String,
    status: String,
    mk: String,
}

/// Simpan pasal ke tabel dan indeks pencarian.
fn masukkan(tx: &Connection, slug: &str, pasal: &[BarisPasal]) -> Hasil<()> {
    let mut a = tx.prepare_cached("INSERT INTO pasal(slug,anchor,nomor,letak,status,mk) VALUES(?,?,?,?,?,?)").map_err(e)?;
    let mut b = tx.prepare_cached("INSERT INTO pasal_cari(rowid,teks,letak,penjelasan) VALUES(?,?,?,?)").map_err(e)?;
    for p in pasal {
        a.execute(params![slug, p.anchor, p.nomor, p.letak, p.status, p.mk]).map_err(e)?;
        b.execute(params![tx.last_insert_rowid(), p.teks, p.letak, p.penjelasan]).map_err(e)?;
    }
    Ok(())
}

fn semua_pasal(d: &Value) -> Vec<BarisPasal> {
    let mut pasal: Vec<_> = larik(&d["batang"]).iter().map(|p| baris_pasal(p, &["Batang tubuh".to_string()])).collect();
    kumpulkan(&d["isi"], &mut Vec::new(), &mut pasal);
    bagian_lampiran(d, &mut pasal);
    pasal
}

/// Lampiran yang sudah menjadi teks. Id bagiannya selalu berawalan "lampiran-".
fn bagian_lampiran(d: &Value, out: &mut Vec<BarisPasal>) {
    for l in larik(&d["lampiran"]) {
        for p in larik(&l["bagian"]) {
            let mut jalur = vec![str_(l, "judul")];
            jalur.extend(Some(str_(p, "kelompok")).filter(|k| !k.is_empty() && *k != str_(p, "nomor")));
            out.push(baris_pasal(p, &jalur));
        }
    }
}

/// Akibat putusan MK yang paling berat untuk satu pasal. Putusan atas bunyi lama hanya tercatat sebagai "usang".
fn akibat_mk(p: &Value) -> String {
    let ada: Vec<&str> = larik(&p["riwayat"])
        .iter()
        .filter_map(|r| r["efek"].as_str().map(|x| if r["usang"] == true { "usang" } else { x }))
        .collect();
    ["batal", "sebagian", "syarat", "usang"].into_iter().find(|x| ada.contains(x)).unwrap_or("").to_string()
}

fn larik(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn str_(m: &Value, k: &str) -> String {
    match &m[k] {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn kumpulkan(nodes: &Value, jalur: &mut Vec<String>, out: &mut Vec<BarisPasal>) {
    for n in larik(nodes) {
        if n["jenis"] == "pasal" {
            out.push(baris_pasal(n, jalur));
            continue;
        }
        let (nomor, judul) = (str_(n, "nomor"), str_(n, "judul"));
        let nama = match n["jenis"].as_str() {
            Some("bab") if !nomor.is_empty() => format!("BAB {nomor} · {judul}"),
            Some("buku") => format!("Buku {nomor} · {judul}"),
            _ => judul,
        };
        jalur.push(nama);
        kumpulkan(&n["isi"], jalur, out);
        jalur.pop();
    }
}

fn baris_pasal(p: &Value, jalur: &[String]) -> BarisPasal {
    let nomor = str_(p, "nomor");
    let id = str_(p, "id");
    let mut teks = String::new();
    teks_pasal(p, &mut teks);
    let mut penjelasan = String::new();
    // Penjelasan versi terakhir menggantikan penjelasan asli.
    let akhir = larik(&p["versi"]).iter().rev().find_map(|v| v.get("penjelasan").filter(|x| !larik(x).is_empty()));
    kata_kata(akhir.unwrap_or(&p["penjelasan"]), &mut penjelasan);
    let status = larik(&p["versi"]).last().map(|v| str_(v, "status")).filter(|s| s != "asli").unwrap_or_default();
    BarisPasal {
        status,
        mk: akibat_mk(p),
        anchor: if id.is_empty() { format!("pasal-{nomor}") } else { id },
        nomor,
        letak: jalur.join(" › "),
        teks,
        penjelasan,
    }
}

fn teks_pasal(p: &Value, out: &mut String) {
    tambah(out, &str_(p, "pembuka"));
    for c in larik(&p["perubahan"]) {
        tambah(out, &str_(c, "instruksi"));
        for x in larik(&c["pasal"]) {
            tambah(out, &format!("Pasal {}", str_(x, "nomor")));
            kata_kata(&x["ayat"], out);
        }
        kata_kata(&c["isi"], out);
    }
    kata_kata(&p["ayat"], out);
    // Butir putusan: alinea dan tabel.
    for b in larik(&p["blok"]) {
        tambah(out, &str_(b, "teks"));
        tambah(out, &str_(b, "gambar"));
        tambah(out, &str_(b, "judul"));
        for sel in larik(&b["tabel"]).iter().flat_map(larik) {
            tambah(out, sel.as_str().or(sel["t"].as_str()).unwrap_or_default());
        }
    }
}

/// Semua teks di bawah satu simpul, menurut urutan bacanya.
fn kata_kata(v: &Value, out: &mut String) {
    match v {
        Value::Array(a) => a.iter().for_each(|x| kata_kata(x, out)),
        Value::Object(m) => objek(m, out),
        _ => {}
    }
}

fn objek(m: &Map<String, Value>, out: &mut String) {
    for k in ["judul", "teks", "subjudul"] {
        if let Some(Value::String(s)) = m.get(k) {
            tambah(out, s);
        }
    }
    for k in ["ayat", "huruf", "angka", "sub", "sub2", "isi"] {
        if let Some(x) = m.get(k) {
            kata_kata(x, out);
        }
    }
    if let Some(Value::String(s)) = m.get("penutup") {
        tambah(out, s);
    }
}

fn tambah(out: &mut String, s: &str) {
    if !s.is_empty() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(s);
    }
}

#[cfg(test)]
mod uji {
    use super::*;
    use crate::katalog::{Katalog, Sumber};
    use std::path::PathBuf;

    fn siap() -> (Sumber, Katalog, Perpus) {
        let s = Sumber::Folder(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("paket"));
        let k = Katalog::urai(&s.katalog().unwrap()).unwrap();
        (s, k, Perpus::siapkan(Connection::open_in_memory().unwrap()).unwrap())
    }

    #[test]
    fn semua_peraturan_terpasang_dan_bisa_dibaca() {
        let (s, k, mut p) = siap();
        for e in k.semua() {
            p.pasang(e, &s.berkas(e).unwrap()).unwrap();
            let d: Value = serde_json::from_str(&p.baca(&e.slug).unwrap()).unwrap();
            assert!(!larik(&d["pdf_resmi"]).is_empty(), "{}", e.slug);
            for x in larik(&d["pdf_resmi"]) {
                assert!(crate::katalog::tautan_resmi(x["url"].as_str().unwrap()));
            }
        }
        let ada = p.terpasang().unwrap();
        assert_eq!(ada.len(), k.semua().count());
        assert!(ada.iter().all(|r| r["dipasang"].as_str().unwrap().len() == 19));
        // Putusan terpasang tetapi tidak ikut di pencarian pasal.
        assert!(p.cari("dissenting", 50, false).unwrap().temuan.iter().all(|t| !t.slug.starts_with("mk-")));
        assert!(p.cari("pencurian", 10, false).unwrap().jumlah > 3);
        let r = p.cari("pasal 28E", 10, false).unwrap();
        assert_eq!(r.temuan[0].slug, "uud-1945");
        let r = p.cari("pasal 476 kuhp", 10, false).unwrap();
        assert_eq!((r.jumlah, r.temuan[0].anchor.as_str()), (1, "pasal-476"));
        // Status dan akibat putusan MK ikut di hasil; saringan membuang yang tidak berlaku.
        let r = p.cari("pasal 222 pemilihan umum", 10, false).unwrap();
        assert_eq!((r.temuan[0].slug.as_str(), r.temuan[0].mk.as_str()), ("uu-7-2017", "batal"));
        assert!(p.cari("pasal 222 pemilihan umum", 10, true).unwrap().temuan.iter().all(|t| t.slug != "uu-7-2017"));
        assert!(p.cari("pesangon", 200, true).unwrap().temuan.iter().all(|t| t.slug != "uu-13-2003"));
        assert!(p.cari("pesangon", 200, false).unwrap().temuan.iter().any(|t| t.slug == "uu-13-2003"));
        // Masukan aneh tidak boleh menjadi galat sintaks FTS.
        for t in ["\"", "a OR", "*", "NEAR(", "pasal", "pasal pasal 1", "'; --", "\"pidana mati"] {
            p.cari(t, 5, false).unwrap();
        }
    }

    #[test]
    fn catatan_pengguna() {
        let (s, k, mut p) = siap();
        let e = k.cari("uu-7-2017").unwrap();
        p.pasang(e, &s.berkas(e).unwrap()).unwrap();
        let isi = serde_json::json!({"catatan": "ingat \"ini\"", "sorotan": []});
        p.simpan_catatan("uu-7-2017", "pasal-222", Some(&isi)).unwrap();
        p.simpan_catatan("uu-7-2017", "pasal-222", Some(&isi)).unwrap();
        p.simpan_catatan("uu-7-2017", "pasal-1", Some(&isi)).unwrap();
        // Menghapus peraturan tidak menghapus catatannya.
        p.hapus("uu-7-2017").unwrap();
        p.padatkan().unwrap();
        assert_eq!(p.catatan().unwrap().len(), 2);
        assert_eq!(p.catatan().unwrap()[0].isi, isi);
        p.simpan_catatan("uu-7-2017", "pasal-1", None).unwrap();
        assert_eq!(p.catatan().unwrap().len(), 1);
        p.hapus_semua_catatan().unwrap();
        assert!(p.catatan().unwrap().is_empty());
    }

    #[test]
    fn perpustakaan_versi_lama_dihitung_ulang() {
        let (s, k, mut p) = siap();
        let e = k.cari("uu-7-2017").unwrap();
        p.pasang(e, &s.berkas(e).unwrap()).unwrap();
        // Kembalikan ke susunan versi 1, seperti di komputer yang memasang 0.4.5.
        p.db.execute_batch("ALTER TABLE pasal DROP COLUMN status; ALTER TABLE pasal DROP COLUMN mk; PRAGMA user_version=1;").unwrap();
        let p = Perpus::siapkan(p.db).unwrap();
        assert_eq!(p.cari("pasal 222", 5, false).unwrap().temuan[0].mk, "batal");
    }

    #[test]
    fn teks_lampiran_ikut_dicari() {
        let (s, k, mut p) = siap();
        let e = k.cari("perpres-116-2026").unwrap();
        p.pasang(e, &s.berkas(e).unwrap()).unwrap();
        let ada = |p: &Perpus| {
            let h = p.cari("schistosomiasis", 20, false).unwrap().temuan;
            assert!(h.iter().any(|t| t.anchor.starts_with("lampiran-") && t.letak.starts_with("Lampiran I")));
            let h = p.cari("Kabupaten Tojo Una-Una", 5, false).unwrap().temuan;
            assert_eq!((h[0].nomor.as_str(), h[0].letak.starts_with("Lampiran III")), ("Sulawesi Tengah", true));
            p.cari("schistosomiasis", 20, false).unwrap().jumlah
        };
        let n = ada(&p);
        // 0.4.7 memasang paketnya tanpa mengindeks lampiran.
        p.db.execute_batch(
            "DELETE FROM pasal_cari WHERE rowid IN (SELECT id FROM pasal WHERE anchor LIKE 'lampiran-%');
             DELETE FROM pasal WHERE anchor LIKE 'lampiran-%'; PRAGMA user_version=2;",
        )
        .unwrap();
        assert!(p.cari("schistosomiasis", 20, false).unwrap().jumlah < n);
        let p = Perpus::siapkan(p.db).unwrap();
        assert_eq!(ada(&p), n);
    }

    #[test]
    fn pasang_ulang_tidak_menggandakan_dan_hapus_bersih() {
        let (s, k, mut p) = siap();
        let e = k.cari("uu-27-2022").unwrap();
        let isi = s.berkas(e).unwrap();
        p.pasang(e, &isi).unwrap();
        let n = p.cari("data pribadi", 5, false).unwrap().jumlah;
        p.pasang(e, &isi).unwrap();
        assert_eq!(p.cari("data pribadi", 5, false).unwrap().jumlah, n);
        p.hapus(&e.slug).unwrap();
        assert_eq!(p.cari("data pribadi", 5, false).unwrap().jumlah, 0);
        assert!(p.baca(&e.slug).is_err());
        p.padatkan().unwrap();
        p.pasang(e, &isi).unwrap();
        assert_eq!(p.cari("data pribadi", 5, false).unwrap().jumlah, n);
    }

    #[test]
    fn berkas_rusak_ditolak_dan_versi_lama_tetap() {
        let (s, k, mut p) = siap();
        let e = k.cari("uu-27-2022").unwrap();
        p.pasang(e, &s.berkas(e).unwrap()).unwrap();
        let mut rusak = e.clone();
        rusak.sha256 = "0".repeat(64);
        assert!(s.berkas(&rusak).is_err());
        assert!(p.pasang(e, b"{\"slug\":\"uu-27-2022\",\"isi\":[]}").is_err());
        assert!(p.baca(&e.slug).is_ok());
    }

    #[test]
    fn cari_dengan_saringan_jenis_dan_tahun() {
        let (s, k, mut p) = siap();
        for slug in ["uud-1945", "kuhp", "uu-27-2022", "perpres-116-2026"] {
            let e = k.cari(slug).unwrap();
            p.pasang(e, &s.berkas(e).unwrap()).unwrap();
        }
        let h_uu = p.cari_saring("negara", 50, false, Some("UU"), None).unwrap();
        assert!(h_uu.jumlah > 0);
        assert!(h_uu.temuan.iter().all(|t| t.slug != "uud-1945" && t.slug != "perpres-116-2026"));
        let h_th = p.cari_saring("data pribadi", 20, false, Some("UU"), Some(2022)).unwrap();
        assert!(h_th.jumlah > 0);
        assert!(h_th.temuan.iter().all(|t| t.slug == "uu-27-2022"));
        let h_kosong = p.cari_saring("data pribadi", 20, false, Some("UU"), Some(2026)).unwrap();
        assert_eq!(h_kosong.jumlah, 0);
    }

    #[test]
    fn tautan_resmi_disaring() {
        use crate::katalog::tautan_resmi as t;
        assert!(t("https://peraturan.bpk.go.id/Details/1"));
        assert!(!t("http://peraturan.bpk.go.id/Details/1"));
        assert!(!t("https://evilgo.id/"));
        assert!(!t("https://bpk.go.id.example.com/"));
        assert!(!t("file:///etc/passwd"));
    }
}
