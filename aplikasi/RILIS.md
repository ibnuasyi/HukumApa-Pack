# Panduan Rilis Otomatis dengan GitHub Actions

Berkas [`.github/workflows/release.yml`](../.github/workflows/release.yml) menjalankan build aplikasi desktop **HukumApa** untuk Windows dan macOS melalui GitHub Actions, lalu mengunggah hasilnya ke GitHub Releases. Dokumentasi ini menjelaskan cara kerja workflow tersebut serta langkah penggunaannya bagi pengelola repositori.

## Cara kerja workflow

Workflow `Release HukumApa` berjalan saat ada tag berawalan `v` (seperti `v0.4.9`) atau saat dijalankan manual dari tab **Actions**. Pada setiap rilis, workflow melakukan empat tahap berikut:

1. **Build dua sistem operasi sekaligus**
   - `windows-latest` (`x86_64-pc-windows-msvc`): menghasilkan installer NSIS (`*-setup.exe`).
   - `macos-latest` (`universal-apple-darwin`, target Rust `aarch64-apple-darwin,x86_64-apple-darwin`): menghasilkan bundel macOS Universal (`*.dmg` dan `.app`) untuk Intel maupun Apple Silicon.
2. **Menyalin data dan menjalankan tes**
   Sebelum build, workflow menyalin seluruh isi `paket/` ke `aplikasi/src-tauri/paket/` sesuai prosedur pada [panduan aplikasi](README.md), lalu menjalankan `cargo test` di dalam `aplikasi/src-tauri`.
3. **Menangani *auto-updater* secara kondisional**
   Berkas [`tauri.conf.json`](src-tauri/tauri.conf.json) saat ini tidak mengaktifkan `bundle.createUpdaterArtifacts`. Saat workflow berjalan, skrip memeriksa apakah secret `TAURI_SIGNING_PRIVATE_KEY` tersedia di repositori:
   - Jika secret terisi, workflow membuat berkas sementara `aplikasi/src-tauri/tauri.updater.conf.json` berisi `{"bundle":{"createUpdaterArtifacts":true}}` dan meneruskannya lewat `--config src-tauri/tauri.updater.conf.json`. Hasilnya, berkas tanda tangan `.sig` dan manifes `latest.json` ikut dibuat dan diunggah ke Release.
   - Jika secret belum diisi, build installer `.exe` dan `.dmg` tetap berjalan normal tanpa error.
4. **Mengunggah bundel data offline**
   Job `windows-latest` memeriksa keberadaan `semua.hukumapa` di root repositori dan mengunggahnya ke aset GitHub Release yang sama.

## Langkah dasar setelah PR digabungkan

Workflow langsung siap dipakai tanpa mengubah kode aplikasi atau `tauri.conf.json`.

### 1. Periksa izin GitHub Actions

Buka **Settings -> Actions -> General** pada repositori GitHub, lalu pastikan bagian **Workflow permissions** mengizinkan **Read and write permissions** agar workflow dapat membuat Release dan mengunggah aset.

### 2. Uji coba lewat Release draft

Sebelum membuat tag resmi, uji alur build melalui antarmuka GitHub:

1. Buka tab **Actions -> Release HukumApa -> Run workflow**.
2. Isi kolom `tag_name` (misalnya `v0.4.8-rc1`).
3. Biarkan opsi `draft` tetap tercentang (`true`), lalu klik **Run workflow**.
4. Setelah kedua job selesai, buka halaman **Releases** untuk memeriksa *draft release* beserta installer `.exe`, `.dmg`, dan `semua.hukumapa`. Hapus *draft release* uji coba jika tidak jadi diterbitkan.

### 3. Menerbitkan rilis versi baru

Untuk menerbitkan rilis resmi ke publik:

1. Perbarui nomor versi secara seragam pada dua berkas berikut:
   - `aplikasi/src-tauri/tauri.conf.json` pada bagian `"version"`
   - `aplikasi/src-tauri/Cargo.toml` pada bagian `version`
2. Commit dan kirim perubahan ke branch `main`.
3. Buat dan kirim tag berawalan `v` yang cocok dengan nomor versi tersebut:
   ```bash
   git tag v0.4.9
   git push origin v0.4.9
   ```
4. Tunggu workflow selesai. GitHub Release otomatis terbit dalam status publik (`releaseDraft: false`).

## Opsional: beralih auto-updater ke GitHub Releases

Saat ini [`tauri.conf.json`](src-tauri/tauri.conf.json) mengarahkan *auto-updater* ke `pembaruan/terbaru.json` di branch `main` dengan `requireSignedVersion: true`, sedangkan installer dikelola melalui skrip [`alat/terbitkan_aplikasi.py`](alat/terbitkan_aplikasi.py) dan folder `unduh/`. Jika ingin memindahkan pembaruan aplikasi dan distribusi installer sepenuhnya ke GitHub Releases, lakukan empat langkah berikut.

### 1. Tambahkan kunci penandatangan updater ke GitHub Secrets

Buka **Settings -> Secrets and variables -> Actions -> New repository secret**, lalu tambahkan:

- `TAURI_SIGNING_PRIVATE_KEY`: isi berkas *private key* Tauri yang pasangannya cocok dengan `plugins.updater.pubkey` di `aplikasi/src-tauri/tauri.conf.json`.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: kata sandi kunci tersebut (lewati jika *private key* dibuat tanpa kata sandi).

Sejak secret ini tersimpan, `tauri-action` otomatis membuat berkas `.sig` dan `latest.json` pada setiap rilis berikutnya.

### 2. Tambahkan endpoint GitHub Releases di `tauri.conf.json`

Pada `aplikasi/src-tauri/tauri.conf.json`, ubah `plugins.updater.endpoints` agar aplikasi membaca `latest.json` dari GitHub Releases (endpoint lama tetap bisa dipertahankan sebagai cadangan):

```json
"endpoints": [
  "https://github.com/bulabul14/HukumApa-Pack/releases/latest/download/latest.json",
  "https://raw.githubusercontent.com/bulabul14/HukumApa-Pack/main/pembaruan/terbaru.json"
]
```

### 3. Jembatan satu kali untuk pengguna versi 0.3.0 sampai 0.4.8

Aplikasi versi `0.3.0` sampai `0.4.8` yang sudah terpasang di perangkat pengguna hanya memeriksa `pembaruan/terbaru.json`. Pada rilis pertama yang terbit lewat GitHub Releases (misalnya `v0.4.9`), perbarui `pembaruan/terbaru.json` satu kali lagi:

- Arahkan tautan `url` pada entri `windows-x86_64` dan `darwin-x86_64` ke tautan aset di rilis `v0.4.9` pada GitHub Releases.
- Salin isi berkas `.sig` yang dihasilkan workflow (atau dari `latest.json` pada rilis tersebut) ke kolom `signature` masing-masing platform.

Begitu pengguna memperbarui aplikasi ke versi `0.4.9`, pembaruan berikutnya otomatis langsung memeriksa `latest.json` di GitHub Releases.

### 4. Perbarui tautan unduhan di README.md

Arahkan tautan unduhan pada `README.md` utama dari folder `unduh/` ke `https://github.com/bulabul14/HukumApa-Pack/releases/latest`. Dengan begitu, berkas installer biner tidak perlu lagi disimpan di dalam riwayat Git repositori.

## Opsional: code signing macOS dan Windows

Workflow meneruskan secret Apple berikut ke `tauri-action` apabila pengelola memiliki akun Apple Developer:

- `APPLE_CERTIFICATE`: berkas sertifikat *Developer ID Application* (`.p12`) dalam format base64
- `APPLE_CERTIFICATE_PASSWORD`: kata sandi berkas `.p12`
- `APPLE_SIGNING_IDENTITY`: identitas sertifikat penandatanganan
- `APPLE_ID`: alamat surel Apple ID untuk proses *notarization*
- `APPLE_PASSWORD`: *app-specific password* Apple ID
- `APPLE_TEAM_ID`: Team ID akun Apple Developer

Selama secret tersebut belum diisi, aplikasi tetap dapat dibangun dan diunduh pengguna dengan petunjuk buka bawaan di Windows (**More info -> Run anyway**) dan macOS (**System Settings -> Privacy & Security -> Open Anyway**).

## Rilis paket data ke GitHub Releases

Selain rilis aplikasi desktop, berkas [`.github/workflows/rilis-paket.yml`](../.github/workflows/rilis-paket.yml) dapat dipakai untuk menerbitkan paket data (`semua.hukumapa`, `katalog.json`, dan opsional seluruh `.json.gz`) ke GitHub Releases secara terpisah tanpa perlu menyimpan ulang arsip biner besar di riwayat Git.

### Cara menjalankan

1. Buka tab **Actions -> Rilis Paket Data HukumApa -> Run workflow** (atau kirim tag berawalan `paket-*`, misalnya `paket-terbaru`).
2. Pilih `mode`:
   - **`bundel-dan-katalog` (bawaan):** memverifikasi seluruh SHA-256 di `paket/katalog.json`, membangun ulang `semua.hukumapa` secara otomatis, lalu mengunggah `semua.hukumapa` dan `katalog.json` ke Release.
   - **`semua-berkas`:** ikut mengunggah seluruh berkas `.json.gz` yang tercantum di `paket/katalog.json` ke Release sehingga alamat `https://github.com/<pemilik>/<repo>/releases/download/<tag>/katalog.json` dapat langsung dipakai di menu **Setelan -> Alamat katalog paket** pada aplikasi HukumApa.

### Catatan batas GitHub Releases

GitHub Releases membatasi maksimal **1.000 aset per satu Release**. Workflow akan berhenti otomatis dengan pesan peringatan jika mode `semua-berkas` dipilih saat jumlah berkas mendekati batas tersebut (di atas 990 aset). Untuk koleksi yang melebihi batas itu, gunakan mode `bundel-dan-katalog`, pecah rilis data per tahun/segmen (karena `katalog.rs` mendukung alamat URL penuh per berkas), atau simpan berkas `.json.gz` di object storage seperti Cloudflare R2.
