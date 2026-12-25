# Integrasi MCP (Model Context Protocol) HukumApa

HukumApa menyertakan server MCP lokal yang berjalan langsung dari biner aplikasi yang sama lewat argumen `--mcp`. Server ini memungkinkan aplikasi AI (seperti Claude Desktop, Cursor, Antigravity, atau klien MCP lainnya) mencari dan membaca naskah peraturan perundang-undangan serta Putusan MK yang sudah terpasang di komputer pengguna secara luring (*offline*).

## Prinsip kerja dan keamanan

- **100% lokal dan luring:** membaca langsung berkas `perpustakaan.sqlite` di komputer pengguna.
- **Baca-saja (*read-only*):** tidak bisa mengubah, menghapus, atau membaca catatan pribadi pengguna.
- **Tanpa port jaringan:** berkomunikasi lewat protokol JSON-RPC 2.0 pada `stdin`/`stdout`, sehingga tidak membuka server HTTP di komputer.

## Cara menghubungkan

Cara termudah adalah membuka halaman **Setelan** di HukumApa lalu menekan tombol **Salin konfigurasi MCP**. Jalur berkas aplikasi di komputer Anda akan terisi otomatis.

Contoh konfigurasi untuk **Claude Desktop**, **Cursor**, atau **Antigravity**:

### Windows
```json
{
  "mcpServers": {
    "hukumapa": {
      "command": "C:\\Users\\<NamaPengguna>\\AppData\\Local\\HukumApa\\hukumapa.exe",
      "args": ["--mcp"]
    }
  }
}
```

### macOS
```json
{
  "mcpServers": {
    "hukumapa": {
      "command": "/Applications/HukumApa.app/Contents/MacOS/hukumapa",
      "args": ["--mcp"]
    }
  }
}
```

Jika Anda menyimpan berkas `perpustakaan.sqlite` di lokasi khusus, tambahkan argumen `"--db"` diikuti jalur berkasnya:

```json
"args": ["--mcp", "--db", "D:\\Data\\perpustakaan.sqlite"]
```

## Daftar alat (*tools*) yang tersedia

| Nama alat | Fungsi | Parameter utama |
| --- | --- | --- |
| `cari_pasal` | Mencari pasal di seluruh peraturan terpasang menggunakan FTS5 + peringkat BM25. | `query` (wajib), `hanya_berlaku` (bawaan `true`), `jenis` (`UUD`/`UU`/`Perppu`/`PP`/`Perpres`), `tahun`, `batas` (1 sampai 50). |
| `baca_pasal` | Membaca bunyi lengkap satu pasal beserta penjelasan, riwayat perubahan, dan catatan Putusan MK. | `slug` (misalnya `kuhp`, `uud-1945`, `uu-27-2022`), `nomor_pasal` (misalnya `27A`, `28E`). |
| `daftar_peraturan` | Melihat daftar peraturan yang terpasang beserta status keberlakuannya. | `query`, `status` (`semua`/`berlaku`/`dicabut`), `jenis`, `batas` (1 sampai 200). |
| `cek_putusan_mk` | Mencari Putusan MK yang terpasang atau melihat pasal-pasal yang terdampak Putusan MK pada suatu UU. | `query`, `slug_uu` (misalnya `uu-7-2017`), `batas` (1 sampai 100). |

## Pengujian manual dari terminal

Anda bisa memastikan server MCP merespons dengan benar lewat terminal:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | hukumapa --mcp
```

Server akan membalas satu baris JSON berisi daftar empat alat di atas.
