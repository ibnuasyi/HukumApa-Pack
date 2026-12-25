//! Server MCP (Model Context Protocol) baca-saja lewat stdio (JSON-RPC 2.0).
//! Dipakai dengan menjalankan `hukumapa --mcp` (opsional: `--db <jalur-sqlite>`).
//! Tidak membuka port jaringan dan hanya membaca perpustakaan SQLite lokal.

use crate::katalog::Hasil;
use crate::perpus::Perpus;
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

const IDENTIFIER: &str = "id.hukumapa.perpustakaan";
const PROTOCOL_VERSION: &str = "2024-11-05";

/// Lokasi bawaan `perpustakaan.sqlite` sesuai `app_data_dir()` Tauri v2.
pub fn lokasi_db_bawaan() -> Hasil<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("APPDATA").ok_or("Variabel lingkungan APPDATA tidak ditemukan.")?;
        Ok(PathBuf::from(base).join(IDENTIFIER).join("perpustakaan.sqlite"))
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").ok_or("Variabel lingkungan HOME tidak ditemukan.")?;
        Ok(PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join(IDENTIFIER)
            .join("perpustakaan.sqlite"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let base = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| {
            std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share"))
        });
        let base = base.ok_or("Folder data lokal tidak ditemukan.")?;
        Ok(base.join(IDENTIFIER).join("perpustakaan.sqlite"))
    }
}

/// Jalankan server MCP lewat stdin/stdout sampai EOF.
pub fn jalankan_stdio(db_path: Option<&Path>) -> Hasil<()> {
    let jalur = match db_path {
        Some(p) => p.to_path_buf(),
        None => lokasi_db_bawaan()?,
    };
    if let Some(parent) = jalur.parent() {
        std::fs::create_dir_all(parent).map_err(|x| x.to_string())?;
    }
    let perpus = Perpus::buka(&jalur)?;
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();

    for baris in stdin.lock().lines() {
        let baris = match baris {
            Ok(b) => b,
            Err(_) => break,
        };
        let trimmed = baris.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("JSON tidak valid: {err}") }
                });
                let _ = writeln!(stdout, "{resp}");
                let _ = stdout.flush();
                continue;
            }
        };
        if let Some(resp) = tangani_pesan(&perpus, &req) {
            let _ = writeln!(stdout, "{resp}");
            let _ = stdout.flush();
        }
    }
    Ok(())
}

/// Proses satu pesan JSON-RPC 2.0. Mengembalikan `None` untuk notifikasi (tanpa `id`).
pub fn tangani_pesan(perpus: &Perpus, req: &Value) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifikasi (tanpa id) tidak dibalas menurut spesifikasi JSON-RPC 2.0.
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let id = id.unwrap();

    let hasil = match method {
        "initialize" => Ok(json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": { "tools": {} },
            "serverInfo": {
                "name": "hukumapa",
                "version": env!("CARGO_PKG_VERSION")
            },
            "instructions": "Server baca-saja untuk perpustakaan peraturan perundang-undangan Indonesia dan Putusan MK lokal HukumApa."
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(daftar_alat()),
        "tools/call" => panggil_alat(perpus, &params),
        _ => Err((-32601, format!("Metode tidak dikenal: {method}"))),
    };

    Some(match hasil {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message }
        }),
    })
}

fn daftar_alat() -> Value {
    json!({
        "tools": [
            {
                "name": "cari_pasal",
                "description": "Cari pasal di seluruh peraturan perundang-undangan yang terpasang di HukumApa lokal (memakai FTS5 + BM25).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Kata kunci atau nomor pasal (mis. 'pencurian', 'pasal 28E', 'pasal 476 kuhp')." },
                        "hanya_berlaku": { "type": "boolean", "description": "Lewati peraturan/pasal yang sudah dicabut atau dibatalkan MK (bawaan: true)." },
                        "jenis": { "type": "string", "description": "Saring jenis peraturan: UUD, UU, Perppu, PP, atau Perpres." },
                        "tahun": { "type": "integer", "description": "Saring tahun pengundangan peraturan (mis. 2023)." },
                        "batas": { "type": "integer", "description": "Jumlah hasil maksimal (1-50, bawaan: 10)." }
                    },
                    "required": ["query"]
                }
            },
            {
                "name": "baca_pasal",
                "description": "Baca bunyi lengkap satu pasal beserta penjelasan, riwayat perubahan, dan catatan Putusan MK dari peraturan yang terpasang.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "slug": { "type": "string", "description": "Slug peraturan di katalog HukumApa (mis. 'kuhp', 'uud-1945', 'uu-27-2022')." },
                        "nomor_pasal": { "type": "string", "description": "Nomor pasal yang dicari (mis. '1', '27A', '28E')." }
                    },
                    "required": ["slug", "nomor_pasal"]
                }
            },
            {
                "name": "daftar_peraturan",
                "description": "Lihat daftar peraturan perundang-undangan yang terpasang di perpustakaan lokal HukumApa.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Saring berdasarkan judul, singkatan, nomor, atau slug." },
                        "status": { "type": "string", "description": "Saring status: 'semua', 'berlaku', atau 'dicabut'." },
                        "jenis": { "type": "string", "description": "Saring jenis: UUD, UU, Perppu, PP, atau Perpres." },
                        "batas": { "type": "integer", "description": "Jumlah hasil maksimal (1-200, bawaan: 30)." }
                    }
                }
            },
            {
                "name": "cek_putusan_mk",
                "description": "Cari Putusan MK yang terpasang atau cek Putusan MK yang berdampak pada suatu UU.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Kata kunci nomor perkara, judul, atau UU yang diuji (mis. 'UU 7/2017' atau '112/PUU')." },
                        "slug_uu": { "type": "string", "description": "Slug UU tertentu (mis. 'uu-7-2017') untuk membaca semua catatan Putusan MK di pasal-pasalnya." },
                        "batas": { "type": "integer", "description": "Jumlah putusan maksimal (1-100, bawaan: 25)." }
                    }
                }
            }
        ]
    })
}

fn panggil_alat(perpus: &Perpus, params: &Value) -> Result<Value, (i32, String)> {
    let nama = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or((-32602, "Parameter 'name' wajib diisi.".to_string()))?;
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    let hasil = match nama {
        "cari_pasal" => alat_cari_pasal(perpus, &args),
        "baca_pasal" => alat_baca_pasal(perpus, &args),
        "daftar_peraturan" => alat_daftar_peraturan(perpus, &args),
        "cek_putusan_mk" => alat_cek_putusan_mk(perpus, &args),
        _ => return Err((-32602, format!("Alat tidak dikenal: {nama}"))),
    };

    match hasil {
        Ok(teks) => Ok(json!({
            "content": [{ "type": "text", "text": teks }],
            "isError": false
        })),
        Err(err) => Ok(json!({
            "content": [{ "type": "text", "text": err }],
            "isError": true
        })),
    }
}

fn alat_cari_pasal(perpus: &Perpus, args: &Value) -> Hasil<String> {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Parameter 'query' tidak boleh kosong.")?;
    let berlaku = args.get("hanya_berlaku").and_then(Value::as_bool).unwrap_or(true);
    let jenis = args.get("jenis").and_then(Value::as_str);
    let tahun = args.get("tahun").and_then(Value::as_i64);
    let batas = args.get("batas").and_then(Value::as_u64).unwrap_or(10).clamp(1, 50) as u32;

    let res = perpus.cari_saring(query, batas, berlaku, jenis, tahun)?;
    serde_json::to_string_pretty(&res).map_err(|x| x.to_string())
}

fn alat_baca_pasal(perpus: &Perpus, args: &Value) -> Hasil<String> {
    let slug = args
        .get("slug")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Parameter 'slug' wajib diisi.")?;
    let nomor = args
        .get("nomor_pasal")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Parameter 'nomor_pasal' wajib diisi.")?;
    let nomor_bersih = nomor.strip_prefix("Pasal ").or_else(|| nomor.strip_prefix("pasal ")).unwrap_or(nomor).trim();

    let raw = perpus.baca(slug)?;
    let doc: Value = serde_json::from_str(&raw).map_err(|x| x.to_string())?;

    let mut ketemu: Option<Value> = None;
    cari_pasal_dalam(&doc["batang"], nomor_bersih, &mut ketemu);
    if ketemu.is_none() {
        cari_pasal_dalam(&doc["isi"], nomor_bersih, &mut ketemu);
    }
    let pasal = ketemu.ok_or_else(|| format!("Pasal {nomor_bersih} tidak ditemukan di {slug}."))?;
    let out = json!({
        "slug": slug,
        "singkatan": doc.get("singkatan").or_else(|| doc.get("judul")),
        "judul": doc.get("judul"),
        "status_peraturan": doc.get("status"),
        "pasal": pasal
    });
    serde_json::to_string_pretty(&out).map_err(|x| x.to_string())
}

fn cari_pasal_dalam(node: &Value, target: &str, out: &mut Option<Value>) {
    if out.is_some() {
        return;
    }
    let Some(arr) = node.as_array() else {
        return;
    };
    for item in arr {
        let nomor_str = match &item["nomor"] {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        };
        let is_pasal = item.get("jenis").and_then(Value::as_str) == Some("pasal")
            || item.get("ayat").is_some()
            || item.get("versi").is_some();
        if is_pasal && nomor_str.eq_ignore_ascii_case(target) {
            *out = Some(item.clone());
            return;
        }
        if let Some(anak) = item.get("isi") {
            cari_pasal_dalam(anak, target, out);
            if out.is_some() {
                return;
            }
        }
    }
}

fn alat_daftar_peraturan(perpus: &Perpus, args: &Value) -> Hasil<String> {
    let query = args.get("query").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    let status = args.get("status").and_then(Value::as_str).unwrap_or("semua").trim().to_lowercase();
    let jenis = args.get("jenis").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    let batas = args.get("batas").and_then(Value::as_u64).unwrap_or(30).clamp(1, 200) as usize;

    let semua = perpus.terpasang()?;
    let mut cocok = Vec::new();
    for item in semua {
        if item.get("jenis_dokumen").is_some() {
            continue;
        }
        let st = item.get("status").and_then(Value::as_str).unwrap_or("").to_lowercase();
        let mati = st.starts_with("dicabut") || st.starts_with("dibatalkan");
        if status == "berlaku" && mati {
            continue;
        }
        if status == "dicabut" && !mati {
            continue;
        }
        if !jenis.is_empty() && jenis != "semua" {
            let j = item.get("jenis").and_then(Value::as_str).unwrap_or("").to_lowercase();
            let j_cocok = match jenis.as_str() {
                "uud" => j.contains("undang-undang dasar") || j.contains("perubahan uud"),
                "uu" => j == "undang-undang",
                "perppu" | "perpu" => j.contains("pengganti undang-undang"),
                "pp" => j == "peraturan pemerintah",
                "perpres" => j == "peraturan presiden",
                lain => j.contains(lain),
            };
            if !j_cocok {
                continue;
            }
        }
        if !query.is_empty() {
            let hay = format!(
                "{} {} {} {} {}",
                item.get("slug").and_then(Value::as_str).unwrap_or(""),
                item.get("singkatan").and_then(Value::as_str).unwrap_or(""),
                item.get("judul").and_then(Value::as_str).unwrap_or(""),
                item.get("nomor").and_then(Value::as_str).unwrap_or(""),
                item.get("tahun").map(|v| v.to_string()).unwrap_or_default(),
            )
            .to_lowercase();
            if !query.split_whitespace().all(|tok| hay.contains(tok)) {
                continue;
            }
        }
        cocok.push(json!({
            "slug": item.get("slug"),
            "singkatan": item.get("singkatan"),
            "judul": item.get("judul"),
            "jenis": item.get("jenis"),
            "tahun": item.get("tahun"),
            "status": item.get("status"),
            "perubahan": item.get("perubahan"),
            "pasal": item.get("pasal")
        }));
    }
    let total = cocok.len();
    cocok.truncate(batas);
    serde_json::to_string_pretty(&json!({ "total_cocok": total, "peraturan": cocok }))
        .map_err(|x| x.to_string())
}

fn alat_cek_putusan_mk(perpus: &Perpus, args: &Value) -> Hasil<String> {
    let query = args.get("query").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    let slug_uu = args.get("slug_uu").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let batas = args.get("batas").and_then(Value::as_u64).unwrap_or(25).clamp(1, 100) as usize;

    let mut hasil_uu = Vec::new();
    if let Some(s) = slug_uu {
        let raw = perpus.baca(s)?;
        let doc: Value = serde_json::from_str(&raw).map_err(|x| x.to_string())?;
        kumpulkan_mk_pasal(&doc["batang"], &mut hasil_uu);
        kumpulkan_mk_pasal(&doc["isi"], &mut hasil_uu);
    }

    let semua = perpus.terpasang()?;
    let mut putusan = Vec::new();
    for item in semua {
        if !matches!(item.get("jenis_dokumen").and_then(Value::as_str), Some("putusan-mk" | "putusan_mk")) {
            continue;
        }
        if !query.is_empty() {
            let hay = format!(
                "{} {} {} {} {}",
                item.get("slug").and_then(Value::as_str).unwrap_or(""),
                item.get("singkatan").and_then(Value::as_str).unwrap_or(""),
                item.get("judul").and_then(Value::as_str).unwrap_or(""),
                item.get("hasil").and_then(Value::as_str).unwrap_or(""),
                item.get("tanggal").and_then(Value::as_str).unwrap_or(""),
            )
            .to_lowercase();
            if !query.split_whitespace().all(|tok| hay.contains(tok)) {
                continue;
            }
        }
        putusan.push(json!({
            "slug": item.get("slug"),
            "singkatan": item.get("singkatan"),
            "judul": item.get("judul"),
            "tanggal": item.get("tanggal"),
            "hasil": item.get("hasil")
        }));
    }
    let total_putusan = putusan.len();
    putusan.truncate(batas);

    serde_json::to_string_pretty(&json!({
        "slug_uu": slug_uu,
        "pasal_terdampak_mk": hasil_uu,
        "total_putusan_cocok": total_putusan,
        "putusan_mk": putusan
    }))
    .map_err(|x| x.to_string())
}

fn kumpulkan_mk_pasal(node: &Value, out: &mut Vec<Value>) {
    let Some(arr) = node.as_array() else {
        return;
    };
    for item in arr {
        if let Some(riw) = item.get("riwayat").and_then(Value::as_array) {
            let mk_list: Vec<&Value> = riw.iter().filter(|r| r.get("efek").is_some()).collect();
            if !mk_list.is_empty() {
                out.push(json!({
                    "pasal": item.get("nomor"),
                    "anchor": item.get("id"),
                    "putusan": mk_list
                }));
            }
        }
        if let Some(anak) = item.get("isi") {
            kumpulkan_mk_pasal(anak, out);
        }
    }
}

#[cfg(test)]
mod uji {
    use super::*;
    use crate::katalog::{Katalog, Sumber};

    fn perpus_uji() -> Perpus {
        let s = Sumber::Folder(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("paket"));
        let k = Katalog::urai(&s.katalog().unwrap()).unwrap();
        let mut p = Perpus::buka(Path::new(":memory:")).unwrap();
        for slug in ["uud-1945", "kuhp", "uu-7-2017", "uu-27-2022"] {
            if let Some(e) = k.cari(slug) {
                p.pasang(e, &s.berkas(e).unwrap()).unwrap();
            }
        }
        p
    }

    #[test]
    fn protokol_mcp_dasar_dan_alat() {
        let p = perpus_uji();

        let init = tangani_pesan(&p, &json!({"jsonrpc": "2.0", "id": 1, "method": "initialize"})).unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "hukumapa");
        assert!(tangani_pesan(&p, &json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).is_none());

        let list = tangani_pesan(&p, &json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})).unwrap();
        assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 4);

        let cari = tangani_pesan(
            &p,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "cari_pasal", "arguments": { "query": "data pribadi", "jenis": "UU", "tahun": 2022 } }
            }),
        )
        .unwrap();
        assert_eq!(cari["result"]["isError"], false);
        assert!(cari["result"]["content"][0]["text"].as_str().unwrap().contains("uu-27-2022"));

        let baca = tangani_pesan(
            &p,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "baca_pasal", "arguments": { "slug": "uud-1945", "nomor_pasal": "28E" } }
            }),
        )
        .unwrap();
        assert_eq!(baca["result"]["isError"], false);
        assert!(baca["result"]["content"][0]["text"].as_str().unwrap().contains("28E"));

        let mk = tangani_pesan(
            &p,
            &json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "cek_putusan_mk", "arguments": { "slug_uu": "uu-7-2017" } }
            }),
        )
        .unwrap();
        assert_eq!(mk["result"]["isError"], false);
        assert!(mk["result"]["content"][0]["text"].as_str().unwrap().contains("222"));
    }
}
