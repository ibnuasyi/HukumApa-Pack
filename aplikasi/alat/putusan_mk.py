#!/usr/bin/env python3
"""Mengubah PDF putusan MK (berlapis teks, bukan pindaian) menjadi data putusan HukumApa.

Pakai: putusan_mk.py <putusan.pdf> <info.json> <keluar.json>        (butuh PyMuPDF)

info.json memuat keterangan yang ditulis dan diperiksa manusia: slug, nomor, judul, tanggal, amar ringkas, url PDF.
Tiap paragraf bernomor "[3.14]" menjadi satu butir. Duduk perkara yang panjang dibagi per beberapa halaman PDF,
supaya hasil pencarian menunjuk ke halaman yang bisa dicocokkan. Alamat rumah para pemohon tidak dimuat.
"""
import json, re, sys
import pymupdf

TEPI = 127.6            # tepi kiri badan putusan, dalam titik
LEBAR_ISI = 546.0
POTONG = 5              # duduk perkara dibagi tiap sekian halaman
NOMOR = re.compile(r"^\[(\d+(?:\.\d+)+)\]\s*(.*)$", re.S)
LABEL = re.compile(r"^(\(?(?:\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)]|\d+(?:\.\d+)+\.?|[-•●–➢✓▪o]|\uf0b7|\uf0a7|\uf0d8|\uf0fc|\uf02d)$")
AWALAN = re.compile(r"^(\(?(?:\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)]|\d+(?:\.\d+)+\.?|[•●➢▪])\s+(?=\S)")
RUJUKAN = re.compile(r"\b(ayat|ayat \([0-9a-z]+\)|Pasal|angka|huruf|Nomor|No\.|butir|poin|hlm\.|dan|atau|dengan|sampai)[,]?$", re.I)
SIMBOL = {"\uf0b7": "•", "\uf0a7": "•", "\uf0d8": "•", "\uf0fc": "•", "\uf02d": "–", "o": "•", "➢": "•", "✓": "•", "▪": "•", "●": "•"}
GANTI = {"\uf0b7": "•", "\uf0a7": "•", "\uf0d8": "•", "\uf0fc": "•", "\uf02d": "–", "●": "•", "\u00ad": "", "\u200b": "", "\ufeff": "", "\u00a0": " ", "\t": " "}
rapi = lambda s: re.sub(r"\s+", " ", "".join(GANTI.get(c, c) for c in s)).strip()


def baris_halaman(p):
    """Baris visual satu halaman: (dasar, x, x akhir, label, teks, tebal). Tabel menjadi satu baris khusus."""
    tabel = []
    if len(p.get_drawings()) > 4:
        tabel = [t for t in p.find_tables().tables if t.row_count * t.col_count >= 2]
    di_tabel = lambda x, y: any(t.bbox[0] - 2 <= x <= t.bbox[2] + 2 and t.bbox[1] - 1 <= y <= t.bbox[3] + 1 for t in tabel)
    span = []
    for b in p.get_text("dict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                x, y = s["origin"]
                if not s["text"].strip() or (y < 80 and s["text"].strip().isdigit()) or di_tabel(x, (s["bbox"][1] + s["bbox"][3]) / 2):
                    continue
                span.append((y, x, s["bbox"][2], s["text"], "Bold" in s["font"] or "Black" in s["font"]))
    span.sort()
    grup = []
    for s in span:
        if grup and s[0] - grup[-1][0][0] < 4:
            grup[-1].append(s)
        else:
            grup.append([s])
    out = []
    for g in grup:
        g.sort(key=lambda s: s[1])
        teks = ""
        akhir = g[0][1]
        for s in g:
            if teks and s[1] - akhir > 1.5 and not teks.endswith(" "):
                teks += " "
            teks += s[3]
            akhir = s[2] - (len(s[3]) - len(s[3].rstrip())) * 3
        label, x = "", g[0][1]
        if len(g) > 1 and LABEL.match(g[0][3].strip()) and g[1][1] - g[0][2] > -3:
            label, x = g[0][3].strip(), g[1][1]
            teks = teks.lstrip()[len(label):]
            label = SIMBOL.get(label, label)
        elif m := AWALAN.match(rapi(teks)):
            label, teks = m[1], rapi(teks)[m.end():]
            label = SIMBOL.get(label, label)
            x = g[0][1] + 18
        elif len(g) > 1 and NOMOR.match(teks.strip()):
            x = g[1][1]
        n = sum(len(s[3].strip()) for s in g)
        tebal = sum(len(s[3].strip()) for s in g if s[4]) > 0.85 * n
        out.append({"y": g[0][0], "x0": g[0][1], "x": x, "akhir": akhir, "label": label, "teks": rapi(teks), "tebal": tebal})
    for t in tabel:
        isi = [[rapi(c or "") for c in r] for r in t.extract()]
        pakai = [i for i in range(len(isi[0])) if any(r[i] for r in isi)]
        isi = [[r[i] for i in pakai] for r in isi if any(r)]
        if isi:
            out.append({"y": t.bbox[1], "tabel": isi})
    return sorted(out, key=lambda b: b["y"])


def sambung(a, b):
    if a.endswith("-") and not a.endswith(" -") and b[:1].isalnum():
        return a + b
    if a.endswith("/") and b[:1].isalnum():
        return a + b
    return a + " " + b


def blok_dari(halaman):
    """Baris menjadi alinea. Alinea baru: ada label, menjorok, sesudah baris pendek, sesudah jarak lebar, atau ganti tebal."""
    out, kini, lalu = [], None, None
    for no, baris in halaman:
        pertama = True
        for b in baris:
            if "tabel" in b:
                out.append({"hal": no, "tabel": b["tabel"]}); kini = lalu = None; pertama = False
                continue
            penuh = lalu is not None and lalu["akhir"] > LEBAR_ISI - 60
            # Alinea menggantung: "Kedua, dari 14 …" lalu baris berikutnya masuk ke dalam.
            gantung = kini is not None and penuh and kini["n"] == 1 and not pertama and lalu["teks"][-1:] not in ".:;" and 0 < b["x0"] - lalu["x"] < 90
            lanjut = kini is not None and penuh and not kini["tengah"] and (gantung or abs(b["x0"] - lalu["x"]) < 3)
            tengah = (not b["label"] and not lanjut and b["x0"] > TEPI + 45 and abs((b["x0"] + b["akhir"]) / 2 - 337) < 14
                      and b["akhir"] < LEBAR_ISI - 45 and (b["tebal"] or b["teks"].isupper()))
            nomor = b["x0"] < TEPI + 30 and NOMOR.match(b["teks"])
            # "… Pasal 47 ayat" lalu "(2) UU TNI" di baris berikutnya: itu rujukan, bukan label.
            if b["label"] and penuh and RUJUKAN.search(lalu["teks"]) and b["label"][-1] in ")." and b["x0"] - lalu["x"] < 14:
                b = {**b, "teks": b["label"] + " " + b["teks"], "label": "", "x": b["x0"]}
            # Daftar nama: "… Alghifari, S.H.," lalu "M. Nabil Hafizhurrahman, S.H." itu inisial, bukan label.
            elif penuh and re.match(r"[A-Z]\.$", b["label"]) and lalu["teks"].endswith(("S.H.,", "M.H.,")) and abs(b["x0"] - lalu["x"]) < 14:
                b = {**b, "teks": b["label"] + " " + b["teks"], "label": "", "x": b["x0"]}
            loncat = 0 if pertama or lalu is None else b["y"] - lalu["y"]
            baru = bool(kini is None or b["label"] or nomor or b["tebal"] != lalu["tebal"] or tengah != lalu["tengah"]
                        or not penuh
                        or (lalu["teks"][-1:] in ";:." and lalu["akhir"] < LEBAR_ISI - 6 and b["teks"][:1].isupper())
                        or loncat > 22.5 or (lalu["jarak"] and loncat > lalu["jarak"] * 1.32)
                        or (b["x0"] - lalu["x"] > 14 and not gantung)
                        or (kini["n"] > 1 and lalu["x"] - b["x0"] > 14))
            # Judul yang tebal boleh berlanjut ke baris berikutnya.
            if (baru and kini and b["teks"] and not b["label"] and not nomor and b["tebal"] and lalu["tebal"] and tengah == lalu["tengah"]
                    and not pertama and loncat < 22.5 and len(kini["teks"]) < 160
                    and (tengah or (abs(b["x0"] - lalu["x"]) < 3 and lalu["akhir"] > LEBAR_ISI - 90))):
                baru = False
            if baru:
                kini = {"hal": no, "x": b["x"], "x0": b["x0"], "label": b["label"], "teks": b["teks"], "tebal": b["tebal"], "tengah": tengah, "n": 1}
                out.append(kini)
            else:
                kini["teks"] = sambung(kini["teks"], b["teks"])
                kini["n"] += 1
                # Hanya baris pertamanya yang menjorok: letak alinea mengikuti baris kedua.
                if kini["n"] == 2 and not kini["label"] and kini["x0"] - b["x0"] > 14:
                    kini["x0"] = b["x0"]
            lalu = {**b, "tengah": tengah, "jarak": 0 if baru else loncat}
            pertama = False
    return out


def sederhana(b):
    if "tabel" in b:
        return {"tabel": b["tabel"], "hal": b["hal"]}
    o = {"teks": b["teks"]}
    if b["label"]:
        o["label"] = b["label"]
    inden = max(0, min(8, round((b["x0"] - TEPI) / 20)))
    if b["tengah"]:
        o["tengah"] = True
    elif inden:
        o["inden"] = inden
    if b["tebal"]:
        o["tebal"] = True
    return o


def main():
    pdf, info, keluar = sys.argv[1:4]
    info = json.load(open(info, encoding="utf-8"))
    d = pymupdf.open(pdf)
    blok = blok_dari([(i + 1, baris_halaman(p)) for i, p in enumerate(d)])

    judul = {"identitas": "Identitas perkara", "duduk": "Duduk perkara", "pertimbangan": "Pertimbangan hukum",
             "konklusi": "Konklusi", "amar": "Amar putusan", "berbeda": "Pendapat berbeda", "penutup": "Penutup"}
    batas = [("duduk", r"^(2\. )?DUDUK PERKARA$"), ("pertimbangan", r"^(3\. )?PERTIMBANGAN HUKUM$"), ("konklusi", r"^(4\. )?KONKLUSI$"),
             ("amar", r"^(5\. )?AMAR PUTUSAN$"), ("berbeda", r"^(6\. )?(PENDAPAT|ALASAN) BERBEDA.*"), ("penutup", r"^\*\*\*$")]
    bab = {k: [] for k in judul}
    kini, sisa = "identitas", list(batas)
    for b in blok:
        t = (b.get("label", "") + " " + b.get("teks", "")).strip()
        kena = next((i for i, (_, r) in enumerate(sisa) if re.match(r, t) and (b.get("tengah") or i or True) and "tabel" not in b), None)
        if kena is not None:
            kini = sisa[kena][0]; sisa = sisa[kena + 1:]
            continue
        bab[kini].append(b)

    # Tanpa pendapat berbeda, putusan tidak memakai "***": penutup langsung menyusul amar.
    if not bab["penutup"] and not bab["berbeda"]:
        i = next((i for i, b in enumerate(bab["amar"]) if b.get("teks", "").startswith("Demikian diputus")), None)
        if i is None:
            sys.exit("Penutup (Demikian diputus …) tidak ditemukan sesudah amar; periksa batas bagian.")
        bab["amar"], bab["penutup"] = bab["amar"][:i], bab["amar"][i:]

    isi, dipakai = [], {}
    def butir(nomor, id_, blok_):
        dipakai[id_] = dipakai.get(id_, 0) + 1
        if dipakai[id_] > 1:
            id_ += f"-{dipakai[id_]}"
        return {"jenis": "pasal", "nomor": nomor, "id": id_, "hal": blok_[0]["hal"], "blok": [sederhana(b) for b in blok_ if b.get("teks") or "tabel" in b]}

    for k, daftar in bab.items():
        if not daftar:
            continue
        anak, kini_no, isi_kini, sub = [], None, [], []
        def tutup():
            nonlocal isi_kini, sub
            # Judul kecil di ujung butir ("Kedudukan Hukum Pemohon") milik butir berikutnya.
            ekor = []
            if k in ("pertimbangan", "berbeda"):
                while isi_kini and isi_kini[-1].get("tebal") and len(isi_kini[-1]["teks"]) < 160:
                    ekor.insert(0, isi_kini.pop())
            if k == "identitas" and not kini_no:
                ekor, isi_kini = isi_kini, []
            if isi_kini:
                if k == "duduk" and isi_kini[-1]["hal"] - isi_kini[0]["hal"] >= POTONG:
                    potong, awal = [[]], isi_kini[0]["hal"]
                    for b in isi_kini:
                        if b["hal"] >= awal + POTONG:
                            potong.append([]); awal = b["hal"]
                        potong[-1].append(b)
                    bag = [butir(f"[{kini_no}] hlm. {p[0]['hal']}" + (f"–{p[-1]['hal']}" if p[-1]['hal'] != p[0]['hal'] else ""), f"p-{kini_no.replace('.', '-')}-h{p[0]['hal']}", p) for p in potong]
                    anak.append({"jenis": "kelompok", "id": "k-" + kini_no.replace(".", "-"), "judul": f"[{kini_no}] " + info["sub"].get(kini_no, ""), "isi": bag})
                else:
                    anak.append(butir(f"[{kini_no}]" if kini_no else judul[k], f"p-{kini_no.replace('.', '-')}" if kini_no else k, isi_kini))
            isi_kini = ekor
        for b in daftar:
            m = "teks" in b and b["x0"] < TEPI + 4 and NOMOR.match(b["teks"])
            if m and (k == "konklusi" or re.match(r"(Menimbang|Bahwa|Yang mengadili|Membaca)", m[2])) and (k != "duduk" or m[1].startswith("2.") and m[1].count(".") == 1):
                tutup(); kini_no = m[1]
                b["teks"] = m[2]
            isi_kini.append(b)
        tutup()
        isi.append({"jenis": "aturan", "id": "b-" + k, "judul": judul[k], "isi": anak})

    # Bagian yang tata letaknya bukan alinea (daftar pemohon, tanda tangan) ditulis di info.json.
    awal = isi[0]["isi"][0]["blok"]
    sisa_awal = next(i for i, b in enumerate(awal) if b["teks"].startswith("Berdasarkan Surat Kuasa"))
    mulai = 1 + next(i for i, b in enumerate(awal) if b["teks"].startswith("Yang mengadili"))
    awal[mulai:sisa_awal] = [{"label": f"{i}.", "teks": t} for i, t in enumerate(info["pemohon"], 1)] + [{"teks": "(Alamat para pemohon tidak dimuat di sini. Lihat PDF resmi.)"}]
    isi[-1]["isi"][0]["blok"][1:] = [{"teks": t} for t in info["tanda_tangan"]]
    for x in isi:
        for n in x["isi"]:
            for b in n.get("blok", []):
                if "teks" in b:
                    b["teks"] = re.sub(r"\s*-{4,}(\s*-{4,})*\s*", " ", b["teks"]).strip()
            if "blok" in n:
                n["blok"] = [b for b in n["blok"] if b.get("teks") or "tabel" in b]

    keluar_data = {**{k: v for k, v in info.items() if k not in ("sub", "pemohon", "tanda_tangan")}, "isi": isi, "halaman_pdf": len(d)}
    json.dump(keluar_data, open(keluar, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
