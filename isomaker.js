"use strict";
/* Build a small ISO9660 CD image in the browser from files or a .zip,
   so drivers/tools downloaded on the host can be moved into Windows 98. */
(function () {
  const SEC = 2048;

  // ---- zip reading (stored + deflate) ----
  async function unzip(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const dv = new DataView(buf.buffer);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("不是有效的 zip 文件");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const out = [];
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("zip 目录损坏");
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (name.endsWith("/")) continue;
      const lnlen = dv.getUint16(lho + 26, true), lxlen = dv.getUint16(lho + 28, true);
      const start = lho + 30 + lnlen + lxlen;
      const raw = buf.subarray(start, start + csize);
      let data;
      if (method === 0) data = raw.slice();
      else if (method === 8) data = pako.inflateRaw(raw);
      else throw new Error("zip 里的 " + name + " 用了不支持的压缩方式");
      out.push({ path: name, data });
    }
    return out;
  }

  // ---- 8.3 names ----
  function clean(s) { return s.toUpperCase().replace(/[^A-Z0-9_]/g, "_"); }
  function shortName(name, isDir, used) {
    let base = name, ext = "";
    if (!isDir) { const i = name.lastIndexOf("."); if (i > 0) { base = name.slice(0, i); ext = name.slice(i + 1); } }
    base = clean(base).slice(0, 8) || "X"; ext = clean(ext).slice(0, 3);
    let cand = ext ? base + "." + ext : base, k = 1;
    while (used.has(cand)) {
      const suf = "~" + k++;
      const b = base.slice(0, 8 - suf.length) + suf;
      cand = ext ? b + "." + ext : b;
    }
    used.add(cand);
    return cand;
  }

  // ---- tree ----
  function buildTree(files) {
    const root = { name: "", dirs: new Map(), files: [], used: new Set() };
    for (const f of files) {
      const parts = f.path.split("/").filter(Boolean);
      let d = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const key = parts[i];
        if (!d.dirs.has(key)) d.dirs.set(key, { name: shortName(key, true, d.used), dirs: new Map(), files: [], used: new Set(), parent: d });
        d = d.dirs.get(key);
      }
      d.files.push({ name: shortName(parts[parts.length - 1], false, d.used), data: f.data });
    }
    return root;
  }

  function both32(dv, off, v) { dv.setUint32(off, v, true); dv.setUint32(off + 4, v, false); }
  function both16(dv, off, v) { dv.setUint16(off, v, true); dv.setUint16(off + 2, v, false); }
  const enc = (s) => new TextEncoder().encode(s);

  function dirRecord(name, lba, size, isDir) {
    const nb = typeof name === "string" ? enc(name) : name;
    let len = 33 + nb.length; if (len % 2) len++;
    const r = new Uint8Array(len), dv = new DataView(r.buffer);
    r[0] = len; both32(dv, 2, lba); both32(dv, 10, size);
    r[18] = 126; r[19] = 1; r[20] = 1; // date 2026-01-01
    r[25] = isDir ? 2 : 0; both16(dv, 28, 1); r[32] = nb.length; r.set(nb, 33);
    return r;
  }

  async function makeIso(fileList) {
    let files = [];
    for (const f of fileList) {
      if (/\.zip$/i.test(f.name)) files.push(...await unzip(f));
      else files.push({ path: f.name, data: new Uint8Array(await f.arrayBuffer()) });
    }
    if (!files.length) throw new Error("没有文件");
    const root = buildTree(files);

    // BFS order of directories
    const dirs = [root];
    for (let i = 0; i < dirs.length; i++) for (const c of [...dirs[i].dirs.values()].sort((a, b) => a.name < b.name ? -1 : 1)) dirs.push(c);
    dirs.forEach((d, i) => d.num = i + 1);

    // directory sizes (records may not cross sector boundaries)
    function recordsFor(d) {
      const recs = [{ name: new Uint8Array([0]), dir: d, isDir: true }, { name: new Uint8Array([1]), dir: d.parent || d, isDir: true }];
      const entries = [...[...d.dirs.values()].map((c) => ({ name: c.name, dir: c, isDir: true })), ...d.files.map((f) => ({ name: f.name + ";1", file: f, isDir: false }))];
      entries.sort((a, b) => a.name < b.name ? -1 : 1);
      return recs.concat(entries);
    }
    for (const d of dirs) {
      d.recs = recordsFor(d);
      let used = 0, secs = 1;
      for (const r of d.recs) {
        let len = 33 + (typeof r.name === "string" ? enc(r.name).length : 1); if (len % 2) len++;
        if (used + len > SEC) { secs++; used = 0; }
        used += len;
      }
      d.size = secs * SEC;
    }

    // path table
    const ptParts = dirs.map((d) => {
      const nb = d === root ? new Uint8Array([0]) : enc(d.name);
      return { d, nb, len: 8 + nb.length + (nb.length % 2) };
    });
    const ptSize = ptParts.reduce((a, b) => a + b.len, 0);
    const ptSecs = Math.ceil(ptSize / SEC);

    // layout
    let lba = 16 + 2; // PVD + terminator
    const ptL = lba; lba += ptSecs;
    const ptM = lba; lba += ptSecs;
    for (const d of dirs) { d.lba = lba; lba += d.size / SEC; }
    const allFiles = dirs.flatMap((d) => d.files);
    for (const f of allFiles) { f.lba = lba; lba += Math.max(1, Math.ceil(f.data.length / SEC)); }
    const total = lba;

    const img = new Uint8Array(total * SEC), dv = new DataView(img.buffer);

    // path tables
    let o = ptL * SEC, o2 = ptM * SEC;
    for (const p of ptParts) {
      img[o] = p.nb.length; dv.setUint32(o + 2, p.d.lba, true); dv.setUint16(o + 6, p.d.parent ? p.d.parent.num : 1, true); img.set(p.nb, o + 8); o += p.len;
      img[o2] = p.nb.length; dv.setUint32(o2 + 2, p.d.lba, false); dv.setUint16(o2 + 6, p.d.parent ? p.d.parent.num : 1, false); img.set(p.nb, o2 + 8); o2 += p.len;
    }

    // directories
    for (const d of dirs) {
      let off = d.lba * SEC, used = 0;
      for (const r of d.recs) {
        const rec = r.isDir ? dirRecord(r.name, r.dir.lba, r.dir.size, true) : dirRecord(r.name, r.file.lba, r.file.data.length, false);
        if (used + rec.length > SEC) { off += SEC - used; used = 0; }
        img.set(rec, off); off += rec.length; used += rec.length;
      }
    }
    // files
    for (const f of allFiles) img.set(f.data, f.lba * SEC);

    // primary volume descriptor
    const pv = 16 * SEC;
    img[pv] = 1; img.set(enc("CD001"), pv + 1); img[pv + 6] = 1;
    img.fill(0x20, pv + 8, pv + 72); img.set(enc("RETRO98FILES"), pv + 40);
    both32(dv, pv + 80, total);
    both16(dv, pv + 120, 1); both16(dv, pv + 124, 1); both16(dv, pv + 128, SEC);
    both32(dv, pv + 132, ptSize);
    dv.setUint32(pv + 140, ptL, true); dv.setUint32(pv + 148, ptM, false);
    img.set(dirRecord(new Uint8Array([0]), root.lba, root.size, true), pv + 156);
    img.fill(0x20, pv + 190, pv + 813);
    for (const k of [813, 830, 847, 864]) { img.fill(0x30, pv + k, pv + k + 16); }
    img[pv + 881] = 1;
    // terminator
    const t = 17 * SEC; img[t] = 255; img.set(enc("CD001"), t + 1); img[t + 6] = 1;

    return { blob: new Blob([img]), files: allFiles.length };
  }

  window.makeIso = makeIso;
})();
