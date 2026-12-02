// Retro98 storage worker: all writes to the Origin Private File System (OPFS)
// go through here, because iOS Safari only allows synchronous file writes in workers.
importScripts("lib/pako_inflate.min.js");

let lastProgress = 0;
function progress(id, frac, text) {
  const now = Date.now();
  if (now - lastProgress < 150 && frac < 1) return;
  lastProgress = now;
  postMessage({ id, progress: frac, text });
}

async function root() {
  return navigator.storage.getDirectory();
}

async function openSync(name) {
  const d = await root();
  const fh = await d.getFileHandle(name, { create: true });
  return fh.createSyncAccessHandle();
}

async function remove(name) {
  const d = await root();
  try { await d.removeEntry(name); } catch (e) { /* not there */ }
}

async function bytes(file, start, end) {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

// ---------- raw copy (.img / .iso / anything not qcow2) ----------
async function copyRaw(id, file, target) {
  await remove(target);
  const h = await openSync(target);
  try {
    h.truncate(0);
    const CH = 8 << 20;
    const size = file.size;
    for (let off = 0; off < size; off += CH) {
      const buf = await bytes(file, off, Math.min(size, off + CH));
      h.write(buf, { at: off });
      progress(id, off / size, "复制中");
    }
    // disk images must be a whole number of 512-byte sectors
    const padded = Math.ceil(size / 512) * 512;
    if (padded !== size) h.truncate(padded);
    h.flush();
    return { size: padded, format: "raw" };
  } finally {
    h.close();
  }
}

// ---------- qcow2 -> raw (UTM disk images) ----------
async function convertQcow2(id, file, target) {
  const hb = await bytes(file, 0, 512);
  const h = new DataView(hb.buffer);
  const version = h.getUint32(4);
  if (version !== 2 && version !== 3) throw new Error("不认识的 qcow2 版本: " + version);
  if (h.getBigUint64(8) !== 0n) throw new Error("这个 qcow2 依赖另一个“后备文件”（快照链），没法单独转换");
  const clusterBits = h.getUint32(20);
  const size = Number(h.getBigUint64(24));
  if (h.getUint32(32) !== 0) throw new Error("这个 qcow2 是加密的，不支持");
  const l1Size = h.getUint32(36);
  const l1Off = Number(h.getBigUint64(40));
  if (version === 3) {
    const incompat = h.getBigUint64(72);
    if (incompat & 4n) throw new Error("这个 qcow2 使用外部数据文件，不支持");
    if (incompat & 16n) throw new Error("这个 qcow2 使用扩展 L2 表，不支持");
    const headerLen = h.getUint32(100);
    if (headerLen > 104 && hb[104] === 1) throw new Error("这个 qcow2 使用 zstd 压缩，不支持");
  }

  const cs = 1 << clusterBits;
  const perL2 = cs / 8;
  const OFF_MASK = 0x00fffffffffffe00n;
  const x = 62 - (clusterBits - 8);
  const cOffMask = (1n << BigInt(x)) - 1n;
  const cSecMask = (1n << BigInt(clusterBits - 8)) - 1n;
  const totalClusters = Math.ceil(size / cs);

  await remove(target);
  const out = await openSync(target);
  try {
    out.truncate(0);
    out.truncate(size);
    const l1 = new DataView((await bytes(file, l1Off, l1Off + l1Size * 8)).buffer);
    for (let i = 0; i < l1Size; i++) {
      const l2Off = Number(l1.getBigUint64(i * 8) & OFF_MASK);
      if (!l2Off) continue;
      const l2 = new DataView((await bytes(file, l2Off, l2Off + cs)).buffer);
      for (let j = 0; j < perL2; j++) {
        const cluster = i * perL2 + j;
        const guest = cluster * cs;
        if (guest >= size) break;
        const ent = l2.getBigUint64(j * 8);
        if (ent === 0n) continue;
        const want = Math.min(cs, size - guest);
        let data;
        if (ent & (1n << 62n)) {
          // compressed cluster (zlib/deflate)
          const hostOff = Number(ent & cOffMask);
          const extra = Number((ent >> BigInt(x)) & cSecMask);
          const len = (extra + 1) * 512 - (hostOff & 511);
          const comp = await bytes(file, hostOff, Math.min(file.size, hostOff + len));
          const inf = new pako.Inflate({ raw: true });
          inf.push(comp, true);
          if (!inf.result || !inf.result.length) throw new Error("解压失败（第 " + cluster + " 簇）");
          data = inf.result.subarray(0, want);
        } else {
          if (ent & 1n) continue; // reads as zeros
          const off = Number(ent & OFF_MASK);
          if (!off) continue;
          data = await bytes(file, off, off + want);
        }
        out.write(data, { at: guest });
      }
      progress(id, Math.min(1, ((i + 1) * perL2) / totalClusters), "转换 qcow2 中");
    }
    out.flush();
    return { size, format: "qcow2" };
  } finally {
    out.close();
  }
}

async function importFile(id, file, target) {
  const head = await bytes(file, 0, 4);
  if (head[0] === 0x51 && head[1] === 0x46 && head[2] === 0x49 && head[3] === 0xfb) {
    return convertQcow2(id, file, target);
  }
  return copyRaw(id, file, target);
}

const handlers = {
  async import(m) { return importFile(m.id, m.file, m.target); },

  async blank(m) {
    await remove(m.target);
    const h = await openSync(m.target);
    try { h.truncate(0); h.truncate(m.size); h.flush(); } finally { h.close(); }
    return { size: m.size };
  },

  async write(m) {
    await remove(m.name);
    const h = await openSync(m.name);
    try {
      h.truncate(0);
      const u8 = new Uint8Array(m.buf);
      const CH = 16 << 20;
      for (let off = 0; off < u8.length; off += CH) {
        h.write(u8.subarray(off, Math.min(u8.length, off + CH)), { at: off });
      }
      h.flush();
    } finally { h.close(); }
    return { size: m.buf.byteLength };
  },

  // write changed disk blocks back into the image: segments = [{off, data}]
  async patch(m) {
    const h = await openSync(m.name);
    try {
      let n = 0;
      for (const s of m.segments) {
        h.write(new Uint8Array(s.data), { at: s.off });
        progress(m.id, ++n / m.segments.length, "写入硬盘");
      }
      h.flush();
    } finally { h.close(); }
    return { segments: m.segments.length };
  },

  async remove(m) { await remove(m.name); return true; },
};

onmessage = async (e) => {
  const m = e.data;
  try {
    const result = await handlers[m.cmd](m);
    postMessage({ id: m.id, ok: true, result });
  } catch (err) {
    postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
};
