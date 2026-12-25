#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! HukumApa: perpustakaan hukum Indonesia yang bekerja tanpa internet.
mod cetak;
mod katalog;
mod mcp;
mod pembaruan;
mod perpus;

use katalog::{Hasil, Katalog, Sumber};
use perpus::{Catatan, HasilCari, Perpus};
use serde::Serialize;
use serde_json::Value;
use std::io::{Cursor, Read};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{ipc::InvokeBody, Emitter, Manager, State};

/// Halaman kode sumber dan panduan kontribusi. Selain sumber resmi, hanya ini dan isian laporan yang boleh dibuka.
const KODE_SUMBER: &str = "https://github.com/bulabul14/HukumApa-Pack/tree/main/aplikasi";
const PANDUAN: &str = "https://github.com/bulabul14/HukumApa-Pack/blob/main/CONTRIBUTING.md";
const LAPORAN_BARU: &str = "https://github.com/bulabul14/HukumApa-Pack/issues/new";
/// Alamat katalog utama di GitHub. Pengguna bisa menggantinya di Setelan.
const SUMBER_UTAMA: &str = "https://raw.githubusercontent.com/bulabul14/HukumApa-Pack/main/paket/katalog.json";

struct Aplikasi {
    perpus: Mutex<Perpus>,
    bawaan: PathBuf,
    cache_unduh: PathBuf,
    batal_unduh: AtomicBool,
}

impl Aplikasi {
    fn perpus(&self) -> std::sync::MutexGuard<'_, Perpus> {
        // Transaksi SQLite yang batal sudah dikembalikan, jadi kunci yang teracuni tetap aman dipakai.
        self.perpus.lock().unwrap_or_else(|x| x.into_inner())
    }

    fn alamat(&self) -> Hasil<String> {
        Ok(self.perpus().setelan("sumber")?.unwrap_or_else(|| SUMBER_UTAMA.into()))
    }

    fn sumber(&self) -> Hasil<Sumber> {
        Sumber::web(&self.alamat()?)
    }

    fn bawaan(&self) -> Sumber {
        Sumber::Folder(self.bawaan.clone())
    }

    /// Katalog terakhir yang tersimpan; bila belum ada, katalog bawaan aplikasi.
    fn katalog(&self) -> Hasil<Katalog> {
        if let Some(k) = self.perpus().setelan("katalog")? {
            return Katalog::urai(k.as_bytes());
        }
        Katalog::urai(&self.bawaan().katalog()?)
    }
}

#[derive(Serialize)]
struct Keadaan {
    katalog: Katalog,
    terpasang: Vec<Value>,
    sumber: String,
    sumber_utama: bool,
    versi: &'static str,
}

fn keadaan(a: &Aplikasi) -> Hasil<Keadaan> {
    // Tiap baris memegang lalu melepas kunci perpus; jangan digabung dalam satu ekspresi (saling menunggu).
    let katalog = a.katalog()?;
    let terpasang = a.perpus().terpasang()?;
    let sumber = a.alamat()?;
    let sumber_utama = sumber == SUMBER_UTAMA;
    Ok(Keadaan { katalog, terpasang, sumber, sumber_utama, versi: env!("CARGO_PKG_VERSION") })
}

#[tauri::command(async)]
fn muat(a: State<Aplikasi>) -> Hasil<Keadaan> {
    keadaan(&a)
}

/// Ambil katalog terbaru dari sumber unduhan.
#[tauri::command(async)]
fn segarkan(a: State<Aplikasi>) -> Hasil<Keadaan> {
    let teks = a.sumber()?.katalog()?;
    Katalog::urai(&teks)?;
    a.perpus().simpan_setelan("katalog", Some(&String::from_utf8_lossy(&teks)))?;
    keadaan(&a)
}

/// Ganti alamat katalog; kosong = kembali ke alamat utama. Alamat baru hanya disimpan bila katalognya terbaca.
#[tauri::command(async)]
fn atur_sumber(a: State<Aplikasi>, alamat: String) -> Hasil<Keadaan> {
    let alamat = alamat.trim();
    if alamat.is_empty() || alamat == SUMBER_UTAMA {
        a.perpus().simpan_setelan("sumber", None)?;
        a.perpus().simpan_setelan("katalog", None)?;
    } else {
        let teks = Sumber::web(alamat)?.katalog()?;
        Katalog::urai(&teks)?;
        let p = a.perpus();
        p.simpan_setelan("sumber", Some(alamat))?;
        p.simpan_setelan("katalog", Some(&String::from_utf8_lossy(&teks)))?;
    }
    keadaan(&a)
}

#[derive(Clone, Serialize)]
struct Kemajuan<'a> {
    selesai: usize,
    jumlah: usize,
    slug: &'a str,
    byte_selesai: u64,
    byte_jumlah: u64,
}

#[tauri::command]
fn batal_unduh(a: State<Aplikasi>) {
    a.batal_unduh.store(true, Ordering::SeqCst);
}

/// Unduh dan pasang beberapa peraturan. Yang sudah berhasil tetap terpasang walau yang berikutnya gagal,
/// dan berkas yang terputus disimpan sementara (.part) supaya bisa dilanjutkan lewat HTTP Range.
#[tauri::command(async)]
fn unduh(app: tauri::AppHandle, a: State<Aplikasi>, slug: Vec<String>) -> Hasil<Keadaan> {
    a.batal_unduh.store(false, Ordering::SeqCst);
    let (sumber, bawaan, kat) = (a.sumber()?, a.bawaan(), a.katalog()?);
    let mut gagal: Vec<String> = Vec::new();
    for (i, s) in slug.iter().enumerate() {
        if a.batal_unduh.load(Ordering::SeqCst) {
            return Err("Unduhan dibatalkan. Peraturan yang sudah selesai dan bagian yang terunduh tetap tersimpan.".into());
        }
        let e = match kat.cari(s) {
            Some(e) => e,
            None if slug.len() == 1 => return Err(format!("{s} tidak ada di katalog.")),
            None => {
                gagal.push(s.clone());
                continue;
            }
        };
        let _ = app.emit(
            "kemajuan",
            Kemajuan { selesai: i, jumlah: slug.len(), slug: s, byte_selesai: 0, byte_jumlah: e.ukuran },
        );
        let mut terakhir = 0u64;
        let hasil = sumber
            .berkas_dengan(e, Some(&a.cache_unduh), Some(&a.batal_unduh), &mut |done, total| {
                if done == total || done.saturating_sub(terakhir) >= 32 * 1024 {
                    terakhir = done;
                    let _ = app.emit(
                        "kemajuan",
                        Kemajuan { selesai: i, jumlah: slug.len(), slug: s, byte_selesai: done, byte_jumlah: total },
                    );
                }
            })
            .or_else(|galat| {
                if a.batal_unduh.load(Ordering::SeqCst) {
                    Err(galat)
                } else {
                    // Tanpa internet, pakai salinan yang ikut di aplikasi bila isinya sama persis dengan katalog.
                    bawaan.berkas(e).map_err(|_| galat)
                }
            });
        match hasil {
            Ok(isi) => a.perpus().pasang(e, &isi)?,
            Err(galat) => {
                if a.batal_unduh.load(Ordering::SeqCst) {
                    return Err("Unduhan dibatalkan. Peraturan yang sudah selesai dan bagian yang terunduh tetap tersimpan.".into());
                }
                if slug.len() == 1 {
                    return Err(galat);
                }
                gagal.push(s.clone());
            }
        }
    }
    if !gagal.is_empty() {
        let cuplikan: Vec<&str> = gagal.iter().take(5).map(|x| x.as_str()).collect();
        let sisa = if gagal.len() > 5 { format!(" dan {} lainnya", gagal.len() - 5) } else { String::new() };
        return Err(format!(
            "{} dari {} dokumen gagal diunduh ({}{}). Yang berhasil sudah terpasang dan sisanya bisa dilanjutkan.",
            gagal.len(),
            slug.len(),
            cuplikan.join(", "),
            sisa
        ));
    }
    keadaan(&a)
}

#[tauri::command(async)]
fn hapus(a: State<Aplikasi>, slug: Vec<String>) -> Hasil<Keadaan> {
    {
        let mut p = a.perpus();
        for s in &slug {
            p.hapus(s)?;
        }
        if p.terpasang()?.is_empty() {
            p.padatkan()?;
        }
    }
    keadaan(&a)
}

/// Pasang dari berkas .hukumapa (zip berisi katalog.json + berkas peraturan), misalnya dari flashdisk.
#[tauri::command(async)]
fn pasang_berkas(a: State<Aplikasi>, request: tauri::ipc::Request) -> Hasil<usize> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Berkas tidak terkirim.".into());
    };
    let mut z = zip::ZipArchive::new(Cursor::new(data.as_slice()))
        .map_err(|_| "Berkas ini bukan paket .hukumapa.".to_string())?;
    let mut ambil = |nama: &str, maks: u64| -> Hasil<Vec<u8>> {
        let f = z.by_name(nama).map_err(|_| format!("Paket tidak memuat {nama}."))?;
        let mut b = Vec::new();
        f.take(maks + 1).read_to_end(&mut b).map_err(|x| x.to_string())?;
        Ok(b)
    };
    let kat = Katalog::urai(&ambil("katalog.json", 16 << 20)?)?;
    for e in kat.semua() {
        let b = ambil(&e.berkas, e.ukuran)?;
        katalog::periksa(e, &b)?;
        a.perpus().pasang(e, &katalog::buka_gzip(&b)?)?;
    }
    Ok(kat.semua().count())
}

#[tauri::command(async)]
fn baca(a: State<Aplikasi>, slug: String) -> Hasil<tauri::ipc::Response> {
    // Dikirim sebagai teks JSON mentah supaya peraturan besar tidak diurai dua kali.
    Ok(tauri::ipc::Response::new(a.perpus().baca(&slug)?))
}

#[tauri::command(async)]
fn cari(
    a: State<Aplikasi>,
    teks: String,
    batas: u32,
    berlaku: bool,
    jenis: Option<String>,
    tahun: Option<i64>,
) -> Hasil<HasilCari> {
    a.perpus().cari_saring(&teks, batas.min(200), berlaku, jenis.as_deref(), tahun)
}

#[derive(Serialize)]
struct InfoMcp {
    perintah: String,
    konfigurasi: String,
}

/// Kembalikan jalur biner HukumApa dan contoh konfigurasi JSON MCP yang siap disalin.
#[tauri::command]
fn info_mcp() -> InfoMcp {
    let perintah = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "hukumapa".to_string());
    let konfigurasi = serde_json::to_string_pretty(&serde_json::json!({
        "mcpServers": {
            "hukumapa": {
                "command": perintah,
                "args": ["--mcp"]
            }
        }
    }))
    .unwrap_or_default();
    InfoMcp { perintah, konfigurasi }
}

/// Buka PDF resmi di peramban pengguna. Hanya alamat situs resmi yang diterima.
#[tauri::command(async)]
fn buka_resmi(alamat: String) -> Hasil<()> {
    if alamat != KODE_SUMBER && alamat != PANDUAN && !katalog::tautan_resmi(&alamat) {
        return Err("Alamat ini bukan situs sumber resmi.".into());
    }
    buka(alamat.as_ref()).map_err(|x| format!("Peramban tidak bisa dibuka: {x}"))
}

/// Pembesaran seluruh halaman, dari Setelan "Ukuran huruf".
#[tauri::command]
fn perbesar(jendela: tauri::WebviewWindow, faktor: f64) -> Hasil<()> {
    jendela.set_zoom(faktor.clamp(0.5, 3.0)).map_err(|x| x.to_string())
}

/// Buka halaman laporan baru di GitHub yang sudah terisi. Tidak ada yang terkirim dari sini: pengguna memeriksa isinya
/// lalu mengirimnya sendiri dengan akun GitHub-nya.
#[tauri::command(async)]
fn buka_laporan(judul: String, isi: String) -> Hasil<()> {
    buka(alamat_laporan(&judul, &isi)?.as_ref()).map_err(|x| format!("Peramban tidak bisa dibuka: {x}"))
}

fn alamat_laporan(judul: &str, isi: &str) -> Hasil<String> {
    let u = url::Url::parse_with_params(LAPORAN_BARU, [("title", judul), ("body", isi)]).map_err(|x| x.to_string())?;
    // GitHub menolak alamat yang terlalu panjang.
    if u.as_str().len() > 7500 {
        return Err("Isiannya terlalu panjang untuk dibuka di GitHub. Ringkas dulu, sisanya bisa ditambahkan di sana.".into());
    }
    Ok(u.into())
}

#[tauri::command(async)]
fn catatan(a: State<Aplikasi>) -> Hasil<Vec<Catatan>> {
    a.perpus().catatan()
}

#[tauri::command(async)]
fn simpan_catatan(a: State<Aplikasi>, slug: String, anchor: String, isi: Option<Value>) -> Hasil<()> {
    a.perpus().simpan_catatan(&slug, &anchor, isi.as_ref())
}

#[tauri::command(async)]
fn hapus_semua_catatan(a: State<Aplikasi>) -> Hasil<()> {
    a.perpus().hapus_semua_catatan()
}

/// Simpan catatan pengguna sebagai berkas teks di folder Unduhan.
#[tauri::command(async)]
fn ekspor_catatan(app: tauri::AppHandle, teks: String) -> Hasil<String> {
    let folder = app.path().download_dir().map_err(|x| x.to_string())?;
    let gagal = |x: std::io::Error| format!("Catatan tidak bisa disimpan di {}: {x}", folder.display());
    std::fs::create_dir_all(&folder).map_err(gagal)?;
    let berkas = simpan_baru(&folder, "Catatan HukumApa.txt", teks.as_bytes()).map_err(gagal)?;
    tunjukkan(&berkas);
    Ok(berkas.file_name().unwrap_or_default().to_string_lossy().into_owned())
}

/// Buka alamat atau berkas dengan aplikasi bawaan komputer.
fn buka(apa: &std::ffi::OsStr) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut c = std::process::Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut c = {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(target_os = "linux")]
    let mut c = std::process::Command::new("xdg-open");
    c.arg(apa).spawn().map(|_| ())
}

/// Tunjukkan berkas di Finder atau File Explorer. Gagal di sini tidak penting: berkasnya sudah tersimpan.
fn tunjukkan(berkas: &std::path::Path) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("/usr/bin/open").arg("-R").arg(berkas).spawn();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // explorer membaca tanda kutipnya sendiri, jadi argumennya tidak boleh dikutip ulang oleh Rust.
        let _ = std::process::Command::new("explorer").raw_arg(format!("/select,\"{}\"", berkas.display())).spawn();
    }
    #[cfg(target_os = "linux")]
    let _ = buka(berkas.parent().unwrap_or(berkas).as_os_str());
}

#[derive(Serialize)]
struct Berkas {
    nama: String,
    halaman: usize,
}

/// Jadikan peraturan yang terpasang PDF. Unduh: disimpan ke folder Unduhan. Cetak: dibuka di aplikasi PDF komputer.
#[tauri::command(async)]
fn buat_pdf(app: tauri::AppHandle, a: State<Aplikasi>, slug: String, pasal: Option<String>, penjelasan: bool, tanggal: String, cetak: bool) -> Hasil<Berkas> {
    let teks = a.perpus().baca(&slug)?;
    let d: Value = serde_json::from_str(&teks).map_err(|x| x.to_string())?;
    let nama = cetak::nama_berkas(&d, pasal.as_deref());
    let (isi, halaman) = cetak::pdf(&d, &cetak::Pilihan { pasal, penjelasan, tanggal })?;
    let folder = if cetak { app.path().app_cache_dir().map(|f| f.join("cetak")) } else { app.path().download_dir() };
    let folder = folder.map_err(|x| x.to_string())?;
    let gagal = |x: std::io::Error| format!("PDF tidak bisa disimpan di {}: {x}", folder.display());
    std::fs::create_dir_all(&folder).map_err(gagal)?;
    if cetak {
        // Berkas sementara dari pencetakan sebelumnya; yang masih dibuka aplikasi lain dibiarkan.
        for f in std::fs::read_dir(&folder).map_err(gagal)?.flatten() {
            let _ = std::fs::remove_file(f.path());
        }
    }
    let berkas = simpan_baru(&folder, &nama, &isi).map_err(gagal)?;
    if cetak {
        buka(berkas.as_os_str()).map_err(|x| format!("Aplikasi PDF tidak bisa dibuka: {x}"))?;
    } else {
        tunjukkan(&berkas);
    }
    Ok(Berkas { nama: berkas.file_name().unwrap_or_default().to_string_lossy().into_owned(), halaman })
}

/// Simpan tanpa menimpa berkas yang sudah ada: "nama.pdf", "nama (2).pdf", dan seterusnya.
fn simpan_baru(folder: &std::path::Path, nama: &str, isi: &[u8]) -> std::io::Result<PathBuf> {
    let (dasar, akhiran) = nama.rsplit_once('.').unwrap_or((nama, ""));
    let mut n = 1;
    loop {
        let berkas = folder.join(if n == 1 { nama.to_string() } else { format!("{dasar} ({n}).{akhiran}") });
        match std::fs::File::create_new(&berkas) {
            Ok(mut f) => {
                std::io::Write::write_all(&mut f, isi)?;
                return Ok(berkas);
            }
            Err(x) if x.kind() == std::io::ErrorKind::AlreadyExists => n += 1,
            Err(x) => return Err(x),
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--mcp") {
        let db_path = args
            .windows(2)
            .find(|w| w[0] == "--db")
            .map(|w| PathBuf::from(&w[1]));
        if let Err(err) = mcp::jalankan_stdio(db_path.as_deref()) {
            eprintln!("HukumApa MCP gagal dijalankan: {err}");
            std::process::exit(1);
        }
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(pembaruan::Tersedia::default())
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            std::fs::create_dir_all(&folder)?;
            let cache_unduh = app.path().app_cache_dir()?.join("unduhan");
            app.manage(Aplikasi {
                perpus: Mutex::new(Perpus::buka(&folder.join("perpustakaan.sqlite"))?),
                bawaan: app.path().resource_dir()?.join("paket"),
                cache_unduh,
                batal_unduh: AtomicBool::new(false),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            muat, segarkan, atur_sumber, unduh, batal_unduh, hapus, pasang_berkas, baca, cari, info_mcp, buka_resmi, perbesar, buat_pdf,
            buka_laporan, catatan, simpan_catatan, hapus_semua_catatan, ekspor_catatan,
            pembaruan::periksa_aplikasi, pembaruan::perbarui_aplikasi
        ])
        .run(tauri::generate_context!())
        .expect("HukumApa gagal dijalankan");
}

#[cfg(test)]
mod uji {
    use super::*;

    #[test]
    fn laporan_hanya_ke_github_hukumapa() {
        let a = alamat_laporan("Salah teks & \"x\"", "baris 1\nbaris 2 #1").unwrap();
        let u = url::Url::parse(&a).unwrap();
        assert!(a.starts_with(LAPORAN_BARU) && !a.contains(['"', ' ', '\n']));
        assert_eq!(u.query_pairs().map(|(_, v)| v.into_owned()).collect::<Vec<_>>(), ["Salah teks & \"x\"", "baris 1\nbaris 2 #1"]);
        assert!(alamat_laporan("x", &"y".repeat(8000)).is_err());
    }

    /// Butuh internet: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn unduh_dari_github() {
        let s = Sumber::web(SUMBER_UTAMA).unwrap();
        let k = Katalog::urai(&s.katalog().unwrap()).unwrap();
        let berkas = std::env::temp_dir().join(format!("hukumapa-uji-{}.sqlite", std::process::id()));
        let mut p = Perpus::buka(&berkas).unwrap();
        for e in k.semua() {
            p.pasang(e, &s.berkas(e).unwrap()).unwrap();
        }
        println!("{} peraturan dari GitHub, {} pasal memuat 'pencurian'", k.peraturan.len(), p.cari("pencurian", 1, false).unwrap().jumlah);
        drop(p);
        for akhiran in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{akhiran}", berkas.display()));
        }
    }
}
