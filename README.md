# HukumApa

Perpustakaan peraturan perundang-undangan dan putusan MK untuk komputer. Isinya dibaca sebagai teks, bisa dicari, dan tetap terbuka tanpa internet.

## Unduh aplikasi

| Komputer | Berkas |
| --- | --- |
| Windows 64-bit | [HukumApa-windows-setup.exe](unduh/HukumApa-windows-setup.exe?raw=true) (13 MB) |
| Mac Intel, macOS 11 ke atas | [HukumApa-mac-intel.zip](unduh/HukumApa-mac-intel.zip?raw=true) (15 MB) |

Versi 0.4.8, masih prototipe. Sidik berkas ada di [SHA256SUMS.txt](unduh/SHA256SUMS.txt).

Aplikasi ini belum ditandatangani secara digital, jadi komputer akan menampilkan peringatan saat pertama dibuka. Lanjutkan hanya bila berkasnya kamu unduh dari halaman ini.

- **Windows:** klik **More info**, lalu **Run anyway**. Pasang saat ada internet, karena pemasang mengunduh Microsoft WebView2 bila belum ada.
- **Mac:** buka berkas zip, coba buka HukumApa sekali, lalu masuk ke **System Settings > Privacy & Security** dan klik **Open Anyway**.

Mulai versi 0.3.0, aplikasi memeriksa versi baru sendiri dan menawarkan tombol **Perbarui**. Tidak ada yang diunduh sebelum tombol itu ditekan, dan pembaruan yang tanda tangannya tidak cocok ditolak. Versi yang lebih lama perlu dipasang ulang sekali dari halaman ini. Di Mac, pindahkan HukumApa ke folder **Applications** dulu supaya bisa diperbarui.

Di dalam aplikasi, buka **Unduh paket** dan pilih peraturan yang diperlukan. Bila ada aturan baru atau perubahan, aplikasi memberi tahu saat ada internet.

Putusan MK ada di bagian **Putusan MK** di halaman awal. Yang sudah dimuat: Nomor 112/PUU-XXIII/2025 tentang proyek strategis nasional dalam UU Cipta Kerja, serta Nomor 197/PUU-XXIII/2025 dan Nomor 238/PUU-XXIII/2025 tentang UU TNI.

Peraturan yang sedang dibaca bisa disimpan sebagai PDF atau dicetak lewat **Unduh / Cetak**, seluruhnya atau satu pasal saja. Tiap halamannya diberi label kecil berisi asal unduhan dan tautan ke PDF resmi.

## Fitur pencarian dan riset

- **Pencarian lintas pasal dengan saringan:** mendukung peringkat relevansi BM25, saringan status berlaku, jenis peraturan (`UUD`, `UU`, `Perppu`, `PP`, `Perpres`), dan tahun pengundangan. Di dalam halaman baca, tekan `Ctrl+K` (atau `⌘+K`) lalu ketik nomor pasal (misalnya `27A`) dan tekan `Enter` untuk melompat langsung.
- **Tautan silang dan pratinjau melayang:** rujukan antar-pasal dan antar-peraturan (misalnya `Pasal 27A` atau `UU Nomor 1 Tahun 2023`) otomatis menjadi tautan halus. Arahkan kursor untuk mengintip bunyi pasal tanpa pindah halaman.
- **Perbandingan perubahan tingkat kata:** pada pasal yang memiliki riwayat versi, tekan tombol **Bandingkan** untuk menyorot kata yang dihapus dan ditambahkan dibandingkan versi sebelumnya.
- **Catatan berlabel dan salin sitasi:** tombol **Salin** di tiap pasal menyertakan rujukan peraturan beserta perubahan terakhirnya, dan catatan lokal bisa dikelompokkan dengan **Label / perkara**.
- **Saringan Putusan MK dan tampilan Per UU:** daftar Putusan MK bisa disaring menurut amar dan tahun, atau dikelompokkan berdasarkan undang-undang yang diuji lewat tampilan **Per UU**.

## Integrasi AI lokal (MCP)

HukumApa menyediakan server Model Context Protocol (MCP) baca-saja lewat `hukumapa --mcp` agar perpustakaan SQLite lokal bisa dibaca langsung oleh aplikasi AI seperti Claude Desktop, Cursor, atau Antigravity tanpa internet. Konfigurasi JSON-nya bisa disalin langsung dari halaman **Setelan** di dalam aplikasi. Panduan teknis lengkap ada di [MCP.md](MCP.md).

## Bukan naskah resmi

Teks di sini diolah dari PDF, sebagian lewat pengenalan huruf otomatis, dan digabung dengan perubahannya agar mudah dibaca. Isinya bisa memuat kesalahan. Untuk keperluan hukum, periksa PDF resmi yang ditautkan di setiap peraturan. Asal teksnya dijelaskan di [Sumber dan cara pengolahan](SUMBER.md).

## Data paket

- `paket/katalog.json`: daftar paket, peraturan, dan putusan, nomor versi, ukuran, sidik SHA-256, dan tautan PDF resmi.
- `paket/<nama>-v<versi>.json.gz`: teks satu peraturan per pasal, penjelasan, dan riwayat perubahannya.
- `pembaruan/`: berkas pembaruan aplikasi yang sudah ditandatangani, dibaca oleh aplikasi.
- [`semua.hukumapa`](semua.hukumapa?raw=true): semuanya dalam satu berkas, untuk dipasang tanpa internet lewat **Pasang dari berkas**.

Bila isi peraturan berubah, nomor versinya naik dan berkas barunya ditambahkan di samping yang lama. Berkas lama jangan dihapus atau ditimpa, karena aplikasi yang belum memuat katalog terbaru masih memakainya.

## Kode aplikasi

HukumApa open source. Kode programnya ada di folder [`aplikasi/`](aplikasi/) dan berlisensi [GPL-3.0](aplikasi/LICENSE): siapa pun boleh memakai, mempelajari, dan mengubahnya, dan versi ubahan yang disebarkan wajib tetap terbuka dengan lisensi yang sama. Cara membangunnya ada di [README kode](aplikasi/README.md).

Lisensi itu berlaku untuk isi folder `aplikasi/`. Huruf di dalamnya berlisensi SIL Open Font License.

## Hak cipta

© 2026 KP-Alternatif, AKL Aby, ibnuasyi, dan Novalino, untuk aplikasi HukumApa: program, rancangan tampilan, dan ringkasan yang kami tulis. Naskah peraturan dan putusan adalah dokumen resmi negara dan bukan milik HukumApa.
