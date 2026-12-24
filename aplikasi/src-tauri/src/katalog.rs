//! Katalog paket dan tempat mengambil berkasnya (bawaan aplikasi atau alamat HTTPS seperti GitHub Releases).
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;
use url::Url;

pub const FORMAT: u32 = 1;
const MAKS_KATALOG: u64 = 16 << 20;
const MAKS_BERKAS: u64 = 32 << 20;
const MAKS_ISI: u64 = 128 << 20;
const MAKS_COBA: usize = 3;
const POTONGAN: usize = 16 * 1024;

pub type Hasil<T> = Result<T, String>;

#[derive(Clone, Serialize, Deserialize)]
pub struct Katalog {
    pub format: u32,
    pub terbit: String,
    pub paket: Vec<Paket>,
    pub peraturan: Vec<Entri>,
    /// Putusan pengadilan. Terpisah dari `peraturan` supaya aplikasi lama (sebelum 0.4) mengabaikannya.
    #[serde(default)]
    pub putusan: Vec<Entri>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Paket {
    pub id: String,
    pub nama: String,
    pub deskripsi: String,
    pub isi: Vec<String>,
}

/// Satu peraturan atau putusan di katalog. Kolom tampilan (judul, status, dst.) dibawa apa adanya di `lain`.
#[derive(Clone, Serialize, Deserialize)]
pub struct Entri {
    pub slug: String,
    pub versi: u32,
    pub berkas: String,
    pub ukuran: u64,
    pub sha256: String,
    pub pdf: String,
    #[serde(flatten)]
    pub lain: serde_json::Map<String, serde_json::Value>,
}

impl Katalog {
    pub fn urai(teks: &[u8]) -> Hasil<Self> {
        // Periksa nomor format dulu, supaya katalog dari masa depan memberi pesan yang jelas.
        let v: serde_json::Value =
            serde_json::from_slice(teks).map_err(|_| "Katalog tidak bisa dibaca.".to_string())?;
        match v["format"].as_u64() {
            Some(f) if f == FORMAT as u64 => {}
            Some(f) if f > FORMAT as u64 => {
                return Err("Katalog ini memerlukan HukumApa versi lebih baru.".into())
            }
            _ => return Err("Berkas ini bukan katalog HukumApa.".into()),
        }
        let k: Katalog =
            serde_json::from_value(v).map_err(|e| format!("Isi katalog tidak lengkap: {e}"))?;
        for e in k.semua() {
            if !slug_sah(&e.slug) {
                return Err(format!("Katalog memuat nama yang tidak sah: {}", e.slug));
            }
            if !tautan_resmi(&e.pdf) {
                return Err(format!("{} tidak punya tautan PDF resmi yang sah.", e.slug));
            }
        }
        Ok(k)
    }

    pub fn cari(&self, slug: &str) -> Option<&Entri> {
        self.semua().find(|e| e.slug == slug)
    }

    /// Peraturan lalu putusan.
    pub fn semua(&self) -> impl Iterator<Item = &Entri> {
        self.peraturan.iter().chain(&self.putusan)
    }
}

pub fn slug_sah(s: &str) -> bool {
    !s.is_empty() && s.len() < 100 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Hanya situs pemerintah (.go.id) dan Mahkamah Konstitusi yang boleh dibuka sebagai sumber resmi.
pub fn tautan_resmi(alamat: &str) -> bool {
    let Ok(u) = Url::parse(alamat) else { return false };
    let host = u.host_str().unwrap_or("");
    u.scheme() == "https"
        && u.username().is_empty()
        && (host.ends_with(".go.id") || host == "mkri.id" || host.ends_with(".mkri.id"))
}

#[derive(Clone)]
pub enum Sumber {
    Folder(PathBuf),
    Web(Url),
}

impl Sumber {
    pub fn web(alamat: &str) -> Hasil<Self> {
        let u = Url::parse(alamat.trim()).map_err(|_| "Alamat katalog tidak sah.".to_string())?;
        if !aman(&u) {
            return Err("Alamat katalog harus diawali https://".into());
        }
        Ok(Sumber::Web(u))
    }

    pub fn katalog(&self) -> Hasil<Vec<u8>> {
        match self {
            Sumber::Folder(d) => fs::read(d.join("katalog.json"))
                .map_err(|e| format!("Katalog bawaan tidak terbaca: {e}")),
            Sumber::Web(u) => ambil(u, MAKS_KATALOG),
        }
    }

    /// Ambil berkas satu peraturan, periksa ukuran dan SHA-256, lalu kembalikan JSON-nya.
    pub fn berkas(&self, e: &Entri) -> Hasil<Vec<u8>> {
        self.berkas_dengan(e, None, None, &mut |_, _| {})
    }

    /// Ambil berkas satu peraturan dengan dukungan lanjutkan unduhan (.part + HTTP Range), coba ulang otomatis,
    /// pembatalan, dan laporan kemajuan byte.
    pub fn berkas_dengan<F>(
        &self,
        e: &Entri,
        cache_dir: Option<&Path>,
        batal: Option<&AtomicBool>,
        kemajuan_byte: &mut F,
    ) -> Hasil<Vec<u8>>
    where
        F: FnMut(u64, u64),
    {
        if e.ukuran > MAKS_BERKAS {
            return Err(format!("Berkas {} terlalu besar.", e.slug));
        }
        let data = match self {
            Sumber::Folder(d) => {
                if e.berkas.contains(['/', '\\']) {
                    return Err("Nama berkas paket tidak sah.".into());
                }
                fs::read(d.join(&e.berkas)).map_err(|x| format!("{}: {x}", e.berkas))?
            }
            Sumber::Web(u) => {
                // `berkas` boleh nama saja (di sebelah katalog) atau alamat lengkap (rilis lain).
                let a = u.join(&e.berkas).map_err(|_| "Alamat berkas tidak sah.".to_string())?;
                if !aman(&a) {
                    return Err("Alamat berkas harus https.".into());
                }
                ambil_lanjut(&a, e, cache_dir, batal, kemajuan_byte)?
            }
        };
        periksa(e, &data)?;
        buka_gzip(&data)
    }
}

pub fn periksa(e: &Entri, data: &[u8]) -> Hasil<()> {
    let sha: String = Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect();
    if data.len() as u64 != e.ukuran || !sha.eq_ignore_ascii_case(&e.sha256) {
        return Err(format!(
            "Berkas {} rusak atau berbeda dari katalog, jadi tidak dipasang. Muat ulang katalog lalu coba lagi.",
            e.slug
        ));
    }
    Ok(())
}

pub fn buka_gzip(data: &[u8]) -> Hasil<Vec<u8>> {
    let mut isi = Vec::new();
    flate2::read::GzDecoder::new(data)
        .take(MAKS_ISI + 1)
        .read_to_end(&mut isi)
        .map_err(|_| "Berkas peraturan tidak bisa dibuka.".to_string())?;
    if isi.len() as u64 > MAKS_ISI {
        return Err("Isi berkas peraturan terlalu besar.".into());
    }
    Ok(isi)
}

fn aman(u: &Url) -> bool {
    // http hanya untuk mencoba di komputer sendiri.
    u.scheme() == "https" || (u.scheme() == "http" && matches!(u.host_str(), Some("localhost" | "127.0.0.1")))
}

fn buat_agen() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_per_read(Some(Duration::from_secs(30)))
        .build()
        .into()
}

fn dibatalkan(batal: Option<&AtomicBool>) -> bool {
    batal.is_some_and(|b| b.load(Ordering::SeqCst))
}

fn ambil(u: &Url, maks: u64) -> Hasil<Vec<u8>> {
    let agen = buat_agen();
    let mut galat_akhir = String::new();
    for coba in 1..=MAKS_COBA {
        match agen.get(u.as_str()).call() {
            Ok(mut r) => match r.body_mut().with_config().limit(maks + 1).read_to_vec() {
                Ok(v) => return Ok(v),
                Err(e) => galat_akhir = format!("Unduhan terputus: {e}"),
            },
            Err(ureq::Error::StatusCode(404)) => {
                return Err(format!("Tidak ditemukan di sumber unduhan: {u}"));
            }
            Err(ureq::Error::StatusCode(k)) if (400..500).contains(&k) && k != 408 && k != 429 => {
                return Err(format!("Sumber unduhan menjawab dengan galat {k}."));
            }
            Err(ureq::Error::StatusCode(k)) => {
                galat_akhir = format!("Sumber unduhan menjawab dengan galat {k}.");
            }
            Err(_) => {
                galat_akhir = "Tidak bisa menghubungi sumber unduhan. Periksa sambungan internet.".to_string();
            }
        }
        if coba < MAKS_COBA {
            thread::sleep(Duration::from_secs(1 << (coba - 1)));
        }
    }
    Err(galat_akhir)
}

fn jalur_part(cache_dir: &Path, e: &Entri) -> PathBuf {
    cache_dir.join(format!("{}-v{}.part", e.slug, e.versi))
}

fn ambil_lanjut<F>(
    u: &Url,
    e: &Entri,
    cache_dir: Option<&Path>,
    batal: Option<&AtomicBool>,
    kemajuan_byte: &mut F,
) -> Hasil<Vec<u8>>
where
    F: FnMut(u64, u64),
{
    let part = match cache_dir {
        Some(dir) => {
            fs::create_dir_all(dir).map_err(|x| format!("Folder sementara unduhan tidak bisa dibuat: {x}"))?;
            Some(jalur_part(dir, e))
        }
        None => None,
    };

    // Jika berkas sementara sudah utuh dan cocok dengan SHA-256, pakai langsung tanpa mengunduh lagi.
    if let Some(ref p) = part {
        if let Ok(meta) = fs::metadata(p) {
            if meta.len() > e.ukuran {
                let _ = fs::remove_file(p);
            } else if meta.len() == e.ukuran {
                if let Ok(data) = fs::read(p) {
                    if periksa(e, &data).is_ok() {
                        let _ = fs::remove_file(p);
                        kemajuan_byte(e.ukuran, e.ukuran);
                        return Ok(data);
                    }
                }
                let _ = fs::remove_file(p);
            }
        }
    }

    let agen = buat_agen();
    let mut mem_buf: Vec<u8> = Vec::new();
    let mut galat_akhir = String::new();

    for coba in 1..=MAKS_COBA {
        if dibatalkan(batal) {
            return Err("Unduhan dibatalkan. Bagian yang sudah terunduh tetap tersimpan.".into());
        }

        let mut sudah = match part {
            Some(ref p) => fs::metadata(p).map(|m| m.len()).unwrap_or(0),
            None => mem_buf.len() as u64,
        };
        if sudah > e.ukuran {
            if let Some(ref p) = part {
                let _ = fs::remove_file(p);
            }
            mem_buf.clear();
            sudah = 0;
        }

        let mut req = agen.get(u.as_str());
        if sudah > 0 {
            req = req.header("Range", &format!("bytes={sudah}-"));
        }

        let resp = match req.call() {
            Ok(r) => r,
            Err(ureq::Error::StatusCode(404)) => {
                return Err(format!("Tidak ditemukan di sumber unduhan: {u}"));
            }
            Err(ureq::Error::StatusCode(416)) => {
                // Range tidak diterima server; mulai bersih dari awal.
                if let Some(ref p) = part {
                    let _ = fs::remove_file(p);
                }
                mem_buf.clear();
                galat_akhir = "Posisi lanjutkan unduhan ditolak server, mencoba ulang dari awal.".into();
                continue;
            }
            Err(ureq::Error::StatusCode(k)) if (400..500).contains(&k) && k != 408 && k != 429 => {
                return Err(format!("Sumber unduhan menjawab dengan galat {k}."));
            }
            Err(ureq::Error::StatusCode(k)) => {
                galat_akhir = format!("Sumber unduhan menjawab dengan galat {k}.");
                if coba < MAKS_COBA {
                    thread::sleep(Duration::from_secs(1 << (coba - 1)));
                }
                continue;
            }
            Err(_) => {
                galat_akhir = "Tidak bisa menghubungi sumber unduhan. Periksa sambungan internet.".into();
                if coba < MAKS_COBA {
                    thread::sleep(Duration::from_secs(1 << (coba - 1)));
                }
                continue;
            }
        };

        let status = resp.status().as_u16();
        let lanjut = status == 206 && sudah > 0;
        if !lanjut {
            sudah = 0;
            mem_buf.clear();
        }

        let mut berkas = match part {
            Some(ref p) => {
                let f = if lanjut {
                    OpenOptions::new().create(true).append(true).open(p)
                } else {
                    File::create(p)
                }
                .map_err(|x| format!("Berkas sementara tidak bisa dibuka: {x}"))?;
                Some(f)
            }
            None => None,
        };

        kemajuan_byte(sudah, e.ukuran);

        let mut pembaca = resp.into_body().into_reader();
        let mut buf = [0u8; POTONGAN];
        let mut terputus = false;
        loop {
            if dibatalkan(batal) {
                if let Some(ref mut f) = berkas {
                    let _ = f.flush();
                }
                return Err("Unduhan dibatalkan. Bagian yang sudah terunduh tetap tersimpan.".into());
            }
            match pembaca.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if sudah + n as u64 > e.ukuran {
                        drop(berkas);
                        if let Some(ref p) = part {
                            let _ = fs::remove_file(p);
                        }
                        mem_buf.clear();
                        return Err(format!(
                            "Berkas {} lebih besar dari ukuran di katalog, jadi tidak dipasang.",
                            e.slug
                        ));
                    }
                    if let Some(ref mut f) = berkas {
                        f.write_all(&buf[..n])
                            .map_err(|x| format!("Gagal menulis berkas sementara: {x}"))?;
                    } else {
                        mem_buf.extend_from_slice(&buf[..n]);
                    }
                    sudah += n as u64;
                    kemajuan_byte(sudah, e.ukuran);
                }
                Err(err) => {
                    galat_akhir = format!("Unduhan terputus: {err}");
                    terputus = true;
                    break;
                }
            }
        }
        if let Some(ref mut f) = berkas {
            let _ = f.flush();
        }
        drop(berkas);

        if terputus || sudah < e.ukuran {
            if !terputus {
                galat_akhir = format!(
                    "Unduhan {} terhenti di {} dari {} byte.",
                    e.slug, sudah, e.ukuran
                );
            }
            if coba < MAKS_COBA {
                thread::sleep(Duration::from_secs(1 << (coba - 1)));
            }
            continue;
        }

        let data = match part {
            Some(ref p) => fs::read(p).map_err(|x| format!("Berkas sementara tidak terbaca: {x}"))?,
            None => std::mem::take(&mut mem_buf),
        };
        match periksa(e, &data) {
            Ok(()) => {
                if let Some(ref p) = part {
                    let _ = fs::remove_file(p);
                }
                return Ok(data);
            }
            Err(err) => {
                // Jika hasil gabungan korup, hapus berkas sementara dan coba sekali lagi dari 0.
                if let Some(ref p) = part {
                    let _ = fs::remove_file(p);
                }
                mem_buf.clear();
                galat_akhir = err;
                if coba < MAKS_COBA {
                    thread::sleep(Duration::from_secs(1 << (coba - 1)));
                }
            }
        }
    }

    Err(galat_akhir)
}

#[cfg(test)]
mod uji {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    fn buat_entri_dan_gz(slug: &str, isi_json: &str) -> (Entri, Vec<u8>) {
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(isi_json.as_bytes()).unwrap();
        let gz = enc.finish().unwrap();
        let sha: String = Sha256::digest(&gz).iter().map(|b| format!("{b:02x}")).collect();
        let e = Entri {
            slug: slug.into(),
            versi: 1,
            berkas: format!("{slug}-v1.json.gz"),
            ukuran: gz.len() as u64,
            sha256: sha,
            pdf: "https://peraturan.bpk.go.id/Details/1".into(),
            lain: serde_json::Map::new(),
        };
        (e, gz)
    }

    fn baca_permintaan(stream: &std::net::TcpStream) -> (String, Option<u64>) {
        let mut br = BufReader::new(stream);
        let mut first = String::new();
        br.read_line(&mut first).unwrap();
        let path = first.split_whitespace().nth(1).unwrap_or("/").to_string();
        let mut range_start = None;
        loop {
            let mut line = String::new();
            let n = br.read_line(&mut line).unwrap();
            if n == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            let lower = line.to_ascii_lowercase();
            if let Some(rest) = lower.strip_prefix("range: bytes=") {
                if let Some(start) = rest.trim().strip_suffix('-') {
                    range_start = start.parse::<u64>().ok();
                }
            }
        }
        (path, range_start)
    }

    #[test]
    fn unduh_lanjut_setelah_putus_tengah() {
        let isi = format!("{{\"uji\":\"{}\"}}", "aturan-hukum-".repeat(4000));
        let (entri, gz) = buat_entri_dan_gz("uu-uji-resume", &isi);
        let batas = gz.len() / 2;
        let gz_srv = gz.clone();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let h = thread::spawn(move || {
            // Permintaan 1: kirim setengah isi lalu tutup koneksi secara paksa.
            let (mut s1, _) = listener.accept().unwrap();
            let (_, r1) = baca_permintaan(&s1);
            assert_eq!(r1, None);
            let hdr = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                gz_srv.len()
            );
            s1.write_all(hdr.as_bytes()).unwrap();
            s1.write_all(&gz_srv[..batas]).unwrap();
            drop(s1);

            // Permintaan 2: harus membawa header Range dan menerima 206 Partial Content.
            let (mut s2, _) = listener.accept().unwrap();
            let (_, r2) = baca_permintaan(&s2);
            assert_eq!(r2, Some(batas as u64));
            let sisa = &gz_srv[batas..];
            let hdr2 = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                batas,
                gz_srv.len() - 1,
                gz_srv.len(),
                sisa.len()
            );
            s2.write_all(hdr2.as_bytes()).unwrap();
            s2.write_all(sisa).unwrap();
        });

        let cache = std::env::temp_dir().join(format!("hukumapa-uji-resume-{}", std::process::id()));
        let _ = fs::remove_dir_all(&cache);
        let sumber = Sumber::web(&format!("http://{addr}/katalog.json")).unwrap();
        let mut terakhir = 0u64;
        let hasil = sumber
            .berkas_dengan(&entri, Some(&cache), None, &mut |done, _| {
                terakhir = done;
            })
            .unwrap();
        h.join().unwrap();

        assert_eq!(String::from_utf8(hasil).unwrap(), isi);
        assert_eq!(terakhir, entri.ukuran);
        assert!(!jalur_part(&cache, &entri).exists(), "Berkas .part harus terhapus setelah selesai");
        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn unduh_fallback_200_jika_server_abaikan_range() {
        let isi = "{\"uji\":\"fallback-200\"}";
        let (entri, gz) = buat_entri_dan_gz("uu-uji-fallback", isi);
        let gz_srv = gz.clone();

        let cache = std::env::temp_dir().join(format!("hukumapa-uji-fb-{}", std::process::id()));
        let _ = fs::remove_dir_all(&cache);
        fs::create_dir_all(&cache).unwrap();
        // Simpan sebagian berkas lama di .part
        fs::write(jalur_part(&cache, &entri), &gz[..5]).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let h = thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let (_, r) = baca_permintaan(&s);
            assert_eq!(r, Some(5));
            let hdr = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                gz_srv.len()
            );
            s.write_all(hdr.as_bytes()).unwrap();
            s.write_all(&gz_srv).unwrap();
        });

        let sumber = Sumber::web(&format!("http://{addr}/katalog.json")).unwrap();
        let hasil = sumber.berkas_dengan(&entri, Some(&cache), None, &mut |_, _| {}).unwrap();
        h.join().unwrap();
        assert_eq!(String::from_utf8(hasil).unwrap(), isi);
        assert!(!jalur_part(&cache, &entri).exists());
        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn unduh_lewat_redirect_302_dengan_range() {
        let isi = format!("{{\"uji\":\"{}\"}}", "rilis-github-".repeat(500));
        let (entri, gz) = buat_entri_dan_gz("uu-uji-redir", &isi);
        let batas = 10usize;
        let gz_srv = gz.clone();

        let cache = std::env::temp_dir().join(format!("hukumapa-uji-redir-{}", std::process::id()));
        let _ = fs::remove_dir_all(&cache);
        fs::create_dir_all(&cache).unwrap();
        fs::write(jalur_part(&cache, &entri), &gz[..batas]).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let h = thread::spawn(move || {
            // Permintaan 1: balas 302 redirect seperti GitHub Releases -> objects.githubusercontent.com
            let (mut s1, _) = listener.accept().unwrap();
            let (p1, r1) = baca_permintaan(&s1);
            assert!(p1.ends_with("uu-uji-redir-v1.json.gz"));
            assert_eq!(r1, Some(batas as u64));
            let hdr1 = format!(
                "HTTP/1.1 302 Found\r\nLocation: http://{addr}/cdn/uu-uji-redir-v1.json.gz\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            s1.write_all(hdr1.as_bytes()).unwrap();
            drop(s1);

            // Permintaan 2 di tujuan redirect: Range harus tetap terbawa
            let (mut s2, _) = listener.accept().unwrap();
            let (p2, r2) = baca_permintaan(&s2);
            assert_eq!(p2, "/cdn/uu-uji-redir-v1.json.gz");
            assert_eq!(r2, Some(batas as u64));
            let sisa = &gz_srv[batas..];
            let hdr2 = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                batas,
                gz_srv.len() - 1,
                gz_srv.len(),
                sisa.len()
            );
            s2.write_all(hdr2.as_bytes()).unwrap();
            s2.write_all(sisa).unwrap();
        });

        let sumber = Sumber::web(&format!("http://{addr}/katalog.json")).unwrap();
        let hasil = sumber.berkas_dengan(&entri, Some(&cache), None, &mut |_, _| {}).unwrap();
        h.join().unwrap();
        assert_eq!(String::from_utf8(hasil).unwrap(), isi);
        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn unduh_lewati_jika_part_sudah_utuh() {
        let isi = "{\"uji\":\"part-utuh\"}";
        let (entri, gz) = buat_entri_dan_gz("uu-uji-utuh", isi);
        let cache = std::env::temp_dir().join(format!("hukumapa-uji-utuh-{}", std::process::id()));
        let _ = fs::remove_dir_all(&cache);
        fs::create_dir_all(&cache).unwrap();
        fs::write(jalur_part(&cache, &entri), &gz).unwrap();

        // Port tidak dilayani siapa pun; jika mencoba ke jaringan pasti gagal.
        let sumber = Sumber::web("http://127.0.0.1:1/katalog.json").unwrap();
        let hasil = sumber.berkas_dengan(&entri, Some(&cache), None, &mut |_, _| {}).unwrap();
        assert_eq!(String::from_utf8(hasil).unwrap(), isi);
        assert!(!jalur_part(&cache, &entri).exists());
        let _ = fs::remove_dir_all(&cache);
    }
}
