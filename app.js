"use strict";
/* Retro98 — mobile-friendly launcher for Windows 98 games on v86. */

const $ = (id) => document.getElementById(id);
const HDA = "hda.img", CD = "cdrom.iso";
const MEMORY = 64 * 1024 * 1024;
const VGA_MEMORY = 8 * 1024 * 1024;

/* ---------------- metadata (localStorage) ---------------- */
let meta = {};
try { meta = JSON.parse(localStorage.getItem("retro98") || "{}"); } catch (e) { meta = {}; }
function saveMeta() { try { localStorage.setItem("retro98", JSON.stringify(meta)); } catch (e) {} }
if (meta.sens === undefined) meta.sens = 1.2;
if (meta.autoResume === undefined) meta.autoResume = true;

/* ---------------- storage worker ---------------- */
const worker = new Worker("fsworker.js");
let reqId = 0;
const pending = new Map();
worker.onmessage = (e) => {
  const m = e.data, p = pending.get(m.id);
  if (!p) return;
  if (m.progress !== undefined) { busy(m.text || "处理中", m.progress); return; }
  pending.delete(m.id);
  m.ok ? p.resolve(m.result) : p.reject(new Error(m.error));
};
function call(cmd, args = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, ...args }, transfer);
  });
}
async function getFile(name) {
  try {
    const d = await navigator.storage.getDirectory();
    const fh = await d.getFileHandle(name);
    return await fh.getFile();
  } catch (e) { return null; }
}

/* ---------------- ui helpers ---------------- */
function busy(text, frac) {
  $("busy").classList.add("show");
  $("busyText").textContent = text + (frac !== undefined ? " " + Math.round(frac * 100) + "%" : "");
  $("busyBar").style.width = frac !== undefined ? (frac * 100) + "%" : "100%";
}
function unbusy() { $("busy").classList.remove("show"); }
let toastTimer;
function toast(t, ms = 2500) {
  const el = $("toast"); el.textContent = t; el.style.display = "block";
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.style.display = "none", ms);
}
function mb(n) { return n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + " GB" : Math.round(n / (1 << 20)) + " MB"; }
function when(t) { const d = new Date(t); return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }

/* force landscape: rotate stage in portrait */
let rotated = false;
function layout() {
  const w = window.innerWidth, h = window.innerHeight;
  document.documentElement.style.setProperty("--w", w + "px");
  document.documentElement.style.setProperty("--h", h + "px");
  rotated = h > w;
  document.body.classList.toggle("portrait", rotated);
}
window.addEventListener("resize", layout);
window.addEventListener("orientationchange", () => setTimeout(layout, 300));
layout();

async function refreshHome() {
  let hda = await getFile(HDA), cd = await getFile(CD);
  if (hda && (!hda.size || !meta.hda)) hda = null;
  if (cd && (!cd.size || !meta.cd)) cd = null;
  if (!hda && meta.hda) { meta.hda = null; meta.state = null; saveMeta(); }
  if (!cd && meta.cd) { meta.cd = null; saveMeta(); }
  $("sHda").textContent = meta.hda ? `${meta.hda.name}（${mb(hda.size)}）` : "未导入";
  $("sCd").textContent = meta.cd ? `${meta.cd.name}（${mb(cd.size)}）` : "无";
  $("sState").textContent = meta.state ? when(meta.state.time) : "无";
  $("cBootCd").checked = !!meta.bootCd;
  try {
    const est = await navigator.storage.estimate();
    $("sQuota").textContent = `已用 ${mb(est.usage || 0)} / 可用 ${mb(est.quota || 0)}`;
  } catch (e) {}
  const canStart = !!hda || (!!cd && meta.bootCd);
  $("bStart").disabled = !canStart;
  $("bStart").textContent = meta.state ? "▶ 继续游戏" : "⏻ 开机";
  $("bColdBoot").disabled = !canStart || !meta.state;
  let tip = "";
  if (!navigator.storage || !navigator.storage.getDirectory) tip = "这个浏览器不支持本地文件存储，请用 iOS 16.4 以上的 Safari。";
  else if (!hda) tip = "第一步：导入一个装好 Win98 和游戏的硬盘镜像。UTM 的虚拟机硬盘（.qcow2）也可以直接导入。";
  $("tip").textContent = tip;
}

/* ---------------- import ---------------- */
async function doImport(file, target) {
  try {
    busy("准备导入", 0);
    const r = await call("import", { file, target });
    return r;
  } finally { unbusy(); }
}
$("bImportHda").onclick = () => {
  if (meta.state && !confirm("换硬盘会删除当前存档，继续吗？")) return;
  $("fHda").value = ""; $("fHda").click();
};
$("fHda").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const r = await doImport(f, HDA);
    meta.hda = { name: f.name, size: r.size, format: r.format };
    meta.state = null; saveMeta();
    toast(r.format === "qcow2" ? "已从 UTM 格式转换完成" : "硬盘已导入");
  } catch (err) {
    await call("remove", { name: HDA }).catch(() => {});
    meta.hda = null; meta.state = null; saveMeta();
    alert("导入失败（可能是空间不够或文件格式不对）：" + err.message);
  }
  refreshHome();
};
$("bImportCd").onclick = () => { $("fCd").value = ""; $("fCd").click(); };
$("fCd").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    await doImport(f, CD);
    meta.cd = { name: f.name }; saveMeta();
    toast("光盘已导入");
  } catch (err) {
    await call("remove", { name: CD }).catch(() => {});
    meta.cd = null; saveMeta();
    alert("导入失败：" + err.message);
  }
  refreshHome();
};
$("cAuto").checked = !!meta.autoResume;
$("cAuto").onchange = (e) => { meta.autoResume = e.target.checked; saveMeta(); };
$("cBootCd").onchange = (e) => { meta.bootCd = e.target.checked; saveMeta(); refreshHome(); };
$("bBlank").onclick = async () => {
  if (!confirm("新建一个 1 GB 空白硬盘？现有硬盘和存档都会被删除。")) return;
  busy("创建中");
  try {
    await call("blank", { target: HDA, size: 1024 * 1024 * 1024 });
    meta.hda = { name: "空白硬盘", size: 1024 * 1024 * 1024, format: "raw" };
    meta.state = null; meta.bootCd = true; saveMeta();
    toast("已创建，记得导入 Win98 安装光盘");
  } catch (err) {
    await call("remove", { name: HDA }).catch(() => {});
    meta.hda = null; saveMeta();
    alert("创建失败（可能是空间不够）：" + err.message);
  }
  unbusy(); refreshHome();
};
$("bExport").onclick = async () => {
  const hda = meta.hda ? await getFile(HDA) : null;
  if (!hda || !hda.size) { alert("还没有硬盘镜像"); return; }
  if (meta.state && !confirm("你有存档，存档里这段时间对硬盘的修改还没写进镜像，导出的会是旧的。\n\n建议先：继续游戏 → 在 Win98 里关机 → ☰ → 合并硬盘修改，然后再导出。\n\n仍然现在导出吗？")) return;
  const url = URL.createObjectURL(hda);
  const a = document.createElement("a");
  a.href = url; a.download = "retro98-hda.img";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast("开始下载 retro98-hda.img（" + mb(hda.size) + "）", 4000);
};
$("bEjectCd").onclick = async () => { await call("remove", { name: CD }); meta.cd = null; saveMeta(); refreshHome(); };
$("bDelState").onclick = async () => {
  if (!confirm("删除存档？下次会重新开机。")) return;
  await deleteStates(); refreshHome();
};
$("bDelAll").onclick = async () => {
  if (!confirm("删除硬盘、光盘和存档？")) return;
  for (const n of [HDA, CD, "state0.bin", "state1.bin"]) await call("remove", { name: n });
  meta = { sens: meta.sens }; saveMeta(); refreshHome();
};
async function deleteStates() {
  await call("remove", { name: "state0.bin" });
  await call("remove", { name: "state1.bin" });
  meta.state = null; saveMeta();
}

/* ---------------- fast disk buffer ----------------
   v86's built-in AsyncFileBuffer does one FileReader call per disk request,
   which makes Windows (lots of small reads) very slow. This reads 1 MB chunks,
   keeps a small cache, and stores written 256-byte blocks in memory exactly
   like AsyncFileBuffer (same save-state format). */
const BS = 256, CHUNK = 1 << 20;
function ChunkedFileBuffer(file, maxChunks) {
  this.file = file;
  this.byteLength = file.size;
  this.maxChunks = maxChunks || 48;
  this.chunks = new Map();
  this.pending = new Map();
  this.block_cache = new Map();
  this.block_cache_is_write = new Set();
  this.onload = undefined;
  this.onprogress = undefined;
}
ChunkedFileBuffer.prototype.load = function () { this.onload && this.onload(Object.create(null)); };
ChunkedFileBuffer.prototype._chunk = function (i) {
  const c = this.chunks.get(i);
  if (c) { this.chunks.delete(i); this.chunks.set(i, c); return c; }
  let p = this.pending.get(i);
  if (!p) {
    p = this.file.slice(i * CHUNK, Math.min(this.byteLength, (i + 1) * CHUNK)).arrayBuffer().then((b) => {
      const u = new Uint8Array(b);
      this.pending.delete(i);
      this.chunks.set(i, u);
      while (this.chunks.size > this.maxChunks) this.chunks.delete(this.chunks.keys().next().value);
      return u;
    });
    this.pending.set(i, p);
  }
  return p;
};
ChunkedFileBuffer.prototype._assemble = function (offset, len, parts, first) {
  const out = new Uint8Array(len);
  for (let k = 0; k < parts.length; k++) {
    const cStart = (first + k) * CHUNK, c = parts[k];
    const s = Math.max(offset, cStart), e = Math.min(offset + len, cStart + c.length);
    if (e > s) out.set(c.subarray(s - cStart, e - cStart), s - offset);
  }
  if (this.block_cache.size) {
    const b0 = offset / BS, n = len / BS;
    for (let i = 0; i < n; i++) {
      const blk = this.block_cache.get(b0 + i);
      if (blk) out.set(blk, i * BS);
    }
  }
  return out;
};
ChunkedFileBuffer.prototype.get = function (offset, len, fn) {
  const first = Math.floor(offset / CHUNK), last = Math.floor((offset + len - 1) / CHUNK);
  const parts = [];
  let sync = true;
  for (let i = first; i <= last; i++) { const c = this._chunk(i); parts.push(c); if (c instanceof Promise) sync = false; }
  // prefetch the next chunk for sequential reads
  if (last + 1 < Math.ceil(this.byteLength / CHUNK) && !this.chunks.has(last + 1)) this._chunk(last + 1);
  if (sync) { fn(this._assemble(offset, len, parts, first)); return; }
  Promise.all(parts).then((ps) => fn(this._assemble(offset, len, ps, first)));
};
ChunkedFileBuffer.prototype.set = function (start, data, fn) {
  const b0 = start / BS, n = data.length / BS;
  for (let i = 0; i < n; i++) {
    const blk = this.block_cache.get(b0 + i);
    if (blk) blk.set(data.subarray(i * BS, (i + 1) * BS));
    else this.block_cache.set(b0 + i, data.slice(i * BS, (i + 1) * BS));
    this.block_cache_is_write.add(b0 + i);
  }
  fn();
};
// same as v86's AsyncXHRBuffer: starter.js caches the MBR so the IDE code can read the disk geometry
ChunkedFileBuffer.prototype.get_and_cache = function (offset, len, fn) {
  this.get(offset, len, (block) => {
    const b0 = offset / BS, n = len / BS;
    for (let i = 0; i < n; i++) if (!this.block_cache.has(b0 + i)) this.block_cache.set(b0 + i, block.slice(i * BS, (i + 1) * BS));
    fn(block);
  });
};
ChunkedFileBuffer.prototype.get_from_cache = function (offset, len) {
  const b0 = offset / BS, n = len / BS, out = new Uint8Array(len);
  for (let i = 0; i < n; i++) {
    const blk = this.block_cache.get(b0 + i);
    if (!blk) return undefined;
    out.set(blk, i * BS);
  }
  return out;
};
ChunkedFileBuffer.prototype.get_state = function () {
  const list = [];
  for (const [i, b] of this.block_cache) if (this.block_cache_is_write.has(i)) list.push([i, b]);
  return [list];
};
ChunkedFileBuffer.prototype.set_state = function (state) {
  this.block_cache.clear(); this.block_cache_is_write.clear();
  for (const [i, b] of state[0]) { this.block_cache.set(i, b); this.block_cache_is_write.add(i); }
};
ChunkedFileBuffer.prototype.get_buffer = function (fn) { fn(); };

/* ---------------- emulator ---------------- */
let emu = null, running = false;

async function start(resume) {
  let hda = meta.hda ? await getFile(HDA) : null;
  let cd = meta.cd ? await getFile(CD) : null;
  if (hda && !hda.size) hda = null;
  if (cd && !cd.size) cd = null;
  if (navigator.storage.persist) navigator.storage.persist().catch(() => {});
  busy("启动中");
  document.body.classList.add("running");
  layout();
  const opts = {
    wasm_path: "lib/v86.wasm",
    bios: { url: "bios/seabios.bin" },
    vga_bios: { url: "bios/vgabios.bin" },
    memory_size: MEMORY,
    vga_memory_size: VGA_MEMORY,
    screen_container: $("screen_container"),
    disable_mouse: true,
    acpi: false,
    autostart: false,
  };
  if (hda) opts.hda = new ChunkedFileBuffer(hda, 64);
  if (cd) opts.cdrom = new ChunkedFileBuffer(cd, 32);
  if (meta.bootCd && cd) opts.boot_order = 0x123;
  emu = new V86(opts);
  emu.add_listener("emulator-loaded", async () => {
    try {
      if (resume && meta.state) {
        busy("读取存档");
        const f = await getFile(`state${meta.state.slot}.bin`);
        if (!f) throw new Error("找不到存档文件");
        await emu.restore_state(await f.arrayBuffer());
      }
      emu.run();
      running = true;
      unbusy();
      toast(resume && meta.state ? "已回到上次的进度" : "开机中…第一次启动会比较慢");
    } catch (err) {
      unbusy();
      if (confirm("读取存档失败（" + err.message + "）。要重新开机吗？")) { emu.run(); running = true; }
      else quit();
    }
  });
}

async function saveState(silent) {
  if (!emu) return;
  const wasRunning = running;
  if (!silent) busy("存档中");
  try {
    await emu.stop(); running = false;
    const buf = await emu.save_state();
    const slot = meta.state ? meta.state.slot ^ 1 : 0;
    await call("write", { name: `state${slot}.bin`, buf }, [buf]);
    meta.state = { slot, time: Date.now() }; saveMeta();
    if (!silent) toast("已存档");
  } catch (err) {
    if (!silent) alert("存档失败：" + err.message);
  } finally {
    if (!silent) unbusy();
    if (wasRunning && emu) { emu.run(); running = true; }
  }
}

async function quit() {
  running = false;
  if (emu) { try { await emu.destroy(); } catch (e) {} emu = null; }
  $("panel").classList.remove("show");
  document.body.classList.remove("running");
  // v86 rewrites the screen container; reset it
  $("screen_container").innerHTML = "<div></div><canvas></canvas>";
  refreshHome();
}

$("bStart").onclick = () => start(true);
$("bColdBoot").onclick = () => { if (confirm("不读存档、重新开机？（存档会保留，直到你下次存档覆盖它）")) start(false); };
$("pSave").onclick = () => { $("panel").classList.remove("show"); saveState(false); };
$("pExit").onclick = async () => { $("panel").classList.remove("show"); await saveState(false); quit(); };
$("pQuit").onclick = () => { if (confirm("不存档退出？这次开机后的进度会丢失。")) quit(); };

$("pCommit").onclick = async () => {
  if (!emu) return;
  if (!confirm("把这段时间对硬盘的修改写进镜像，并删除存档。\n\n请先在 Win98 里“开始 → 关闭系统”，等它关机后再点确定。")) return;
  busy("整理修改");
  try {
    await emu.stop(); running = false;
    const buf = emu.v86.cpu.devices.ide.primary.master.buffer;
    const idx = [...buf.block_cache_is_write].sort((a, b) => a - b);
    const segments = [];
    let i = 0;
    while (i < idx.length) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1] === idx[j] + 1 && j - i < 16383) j++;
      const data = new Uint8Array((j - i + 1) * 256);
      for (let k = i; k <= j; k++) data.set(buf.block_cache.get(idx[k]), (k - i) * 256);
      segments.push({ off: idx[i] * 256, data: data.buffer });
      i = j + 1;
    }
    await emu.destroy(); emu = null;
    await call("patch", { name: HDA, segments }, segments.map((s) => s.data));
    await deleteStates();
    unbusy();
    toast("已写入硬盘镜像");
    quit();
  } catch (err) { unbusy(); alert("合并失败：" + err.message); }
};

/* change CD while running */
$("pCd").onclick = () => { $("fCd2").value = ""; $("fCd2").click(); };
$("fCd2").onchange = async (e) => {
  const f = e.target.files[0]; if (!f || !emu) return;
  try {
    await doImport(f, CD);
    meta.cd = { name: f.name }; saveMeta();
    const cd = await getFile(CD);
    const b = new ChunkedFileBuffer(cd, 32);
    emu.v86.cpu.devices.cdrom.set_cdrom(b);
    toast("已插入光盘：" + f.name);
  } catch (err) { alert("换光盘失败：" + err.message); }
};

/* temporary CD built from host files (not saved; re-insert the imported CD afterwards) */
$("pFiles").onclick = () => { $("panel").classList.remove("show"); $("fFiles").value = ""; $("fFiles").click(); };
$("fFiles").onchange = async (e) => {
  const fl = [...e.target.files]; if (!fl.length || !emu) return;
  busy("制作光盘");
  try {
    const r = await makeIso(fl);
    emu.v86.cpu.devices.cdrom.set_cdrom(new ChunkedFileBuffer(r.blob, 64));
    toast("已插入临时光盘（" + r.files + " 个文件），在 Win98 的“我的电脑”里打开光驱", 4000);
  } catch (err) { alert("制作失败：" + err.message); }
  unbusy();
};
$("pCdBack").onclick = async () => {
  $("panel").classList.remove("show");
  const cd = meta.cd ? await getFile(CD) : null;
  if (!cd || !emu) { toast("还没有导入过光盘"); return; }
  emu.v86.cpu.devices.cdrom.set_cdrom(new ChunkedFileBuffer(cd, 32));
  toast("已插回：" + meta.cd.name);
};

/* pause + save when the app goes to the background */
document.addEventListener("visibilitychange", () => {
  if (!emu) return;
  if (document.hidden) { if (running) saveState(true); }
});

/* speed readout */
let lastIns = 0, lastT = 0;
setInterval(() => {
  if (!emu || !running || !$("panel").classList.contains("show")) return;
  const ins = emu.get_instruction_counter(), t = performance.now();
  if (lastT) {
    let d = ins - lastIns; if (d < 0) d += 0x100000000;
    $("pInfo").textContent = "模拟速度 " + (d / ((t - lastT) / 1000) / 1e6).toFixed(0) + " MIPS";
  }
  lastIns = ins; lastT = t;
}, 1000);

/* ---------------- toolbar ---------------- */
let rightMode = false;
$("tMenu").onclick = () => { $("panel").classList.toggle("show"); lastT = 0; };
$("tRight").onclick = () => { rightMode = !rightMode; $("tRight").classList.toggle("on", rightMode); };
$("tKbd").onclick = () => {
  const k = $("kbd");
  if (document.activeElement === k) { k.blur(); $("tKbd").classList.remove("on"); }
  else { k.focus(); $("tKbd").classList.add("on"); }
};
$("kbd").addEventListener("blur", () => $("tKbd").classList.remove("on"));
$("pSens").value = meta.sens; $("pSensV").textContent = meta.sens;
$("pSens").oninput = (e) => { meta.sens = +e.target.value; $("pSensV").textContent = meta.sens; saveMeta(); };

const SC = {
  esc: [0x01], enter: [0x1c], space: [0x39], tab: [0x0f], f1: [0x3b],
  up: [0xe0, 0x48], down: [0xe0, 0x50], left: [0xe0, 0x4b], right: [0xe0, 0x4d],
};
function press(codes) {
  const up = codes.length === 2 ? [codes[0], codes[1] | 0x80] : [codes[0] | 0x80];
  emu.keyboard_send_scancodes([...codes, ...up]);
}
document.querySelectorAll("#panel .keys button").forEach((b) => {
  b.onclick = () => {
    if (!emu) return;
    const k = b.dataset.k;
    if (k === "alttab") emu.keyboard_send_scancodes([0x38, 0x0f, 0x8f, 0xb8]);
    else if (k === "altf4") emu.keyboard_send_scancodes([0x38, 0x3e, 0xbe, 0xb8]);
    else if (k === "cad") emu.keyboard_send_scancodes([0x1d, 0x38, 0xe0, 0x53, 0xe0, 0xd3, 0xb8, 0x9d]);
    else press(SC[k]);
  };
});

/* ---------------- touch → mouse (trackpad style) ---------------- */
function audioKick() {
  try { const ac = emu && emu.speaker_adapter && emu.speaker_adapter.audio_context; if (ac && ac.state !== "running") ac.resume(); } catch (e) {}
}
function scaleFactor() {
  const c = $("screen_container").querySelector("canvas");
  const sw = $("screen_container").clientWidth, sh = $("screen_container").clientHeight;
  if (!c || !c.width || !sw) return 1;
  const shown = Math.min(sw, sh * c.width / c.height); // css px of displayed image width
  return c.width / shown;
}
let accX = 0, accY = 0;
function moveBy(sdx, sdy) {
  if (!emu || !running) return;
  // convert screen deltas to stage deltas when the stage is rotated
  let dx = sdx, dy = sdy;
  if (rotated) { dx = sdy; dy = -sdx; }
  const k = scaleFactor() * meta.sens;
  accX += dx * k; accY += dy * k;
  const ix = Math.trunc(accX), iy = Math.trunc(accY);
  if (ix || iy) {
    accX -= ix; accY -= iy;
    emu.bus.send("mouse-delta", [ix, -iy]);
  }
}
function buttonsNow(l, r) { if (emu && running) emu.bus.send("mouse-click", [l, false, r]); }
function buttons(l, r) {
  if (typeof enqueue === "function") return enqueue(async () => { buttonsNow(l, r); await new Promise((res) => setTimeout(res, 15)); });
  buttonsNow(l, r);
}
function click(right) {
  buttons(!right, right);
  if (typeof enqueue === "function") enqueue(() => new Promise((res) => setTimeout(res, 60)));
  else return setTimeout(() => buttonsNow(false, false), 60);
  buttons(false, false);
}

const ov = $("touch");
if (!meta.ctrl) meta.ctrl = "tap";
if (!meta.fit) meta.fit = "contain";

/* ---- direct-tap mode: the guest cursor jumps to where you touch ----
   PS/2 mice only report relative movement, so each tap first pushes the
   cursor into the top-left corner and then moves it by the exact distance.
   This needs Windows mouse acceleration off (see "optimise mouse"). */
let gx = 0, gy = 0; // where we believe the guest cursor is
function guestSize() {
  const c = $("screen_container").querySelector("canvas");
  // text mode hides the canvas (and an unused canvas is 300x150): assume 4:3
  if (!c || !c.width || c.style.display === "none" || (c.width === 300 && c.height === 150)) return { w: 640, h: 480 };
  return { w: c.width, h: c.height };
}
function toGuest(clientX, clientY) {
  // screen point -> stage point (undo the 90° rotation in portrait)
  let sx = clientX, sy = clientY;
  if (rotated) { sx = clientY; sy = window.innerWidth - clientX; }
  const box = $("screen_container");
  const SW = box.clientWidth, SH = box.clientHeight;
  const { w, h } = guestSize();
  let kx, ky, ox, oy;
  if (meta.fit === "fill") { kx = SW / w; ky = SH / h; ox = 0; oy = 0; }
  else { kx = ky = Math.min(SW / w, SH / h); ox = (SW - w * kx) / 2; oy = (SH - h * ky) / 2; }
  return {
    x: Math.max(0, Math.min(w - 1, Math.round((sx - ox) / kx))),
    y: Math.max(0, Math.min(h - 1, Math.round((sy - oy) / ky))),
  };
}
// Win98 drops PS/2 packets that arrive in a burst, so packets are paced
// through a queue; button presses go through the same queue to keep order.
let mq = Promise.resolve();
const pace = () => new Promise((r) => setTimeout(r, 9));
function enqueue(fn) { mq = mq.then(fn).catch(() => {}); return mq; }
function sendRel(dx, dy) {
  const pk = [];
  while (dx || dy) {
    const sx = Math.max(-100, Math.min(100, dx)), sy = Math.max(-100, Math.min(100, dy));
    pk.push([sx, -sy]); dx -= sx; dy -= sy;
  }
  return enqueue(async () => {
    for (const p of pk) { if (!emu || !running) return; emu.bus.send("mouse-delta", p); await pace(); }
  });
}
/* big cute pointer drawn by the launcher at the guest cursor position */
if (meta.handV2 === undefined) { meta.hand = false; meta.handV2 = true; } // game draws its own cursor

function guestToStage(x, y) {
  const box = $("screen_container");
  const SW = box.clientWidth, SH = box.clientHeight;
  const { w, h } = guestSize();
  let kx, ky, ox, oy;
  if (meta.fit === "fill") { kx = SW / w; ky = SH / h; ox = 0; oy = 0; }
  else { kx = ky = Math.min(SW / w, SH / h); ox = (SW - w * kx) / 2; oy = (SH - h * ky) / 2; }
  return { x: ox + x * kx, y: oy + y * ky };
}
function placeBar() {
  const box = $("screen_container");
  const { w, h } = guestSize();
  const margin = meta.fit === "fill" ? 0 : (box.clientWidth - w * Math.min(box.clientWidth / w, box.clientHeight / h)) / 2;
  $("bar").classList.toggle("tight", margin < 56);
}
window.addEventListener("resize", () => setTimeout(placeBar, 60));
setInterval(() => { if (running) placeBar(); }, 2000);
function showHand() {
  const el = $("hand");
  if (!meta.hand || !lastMove) { el.style.display = "none"; return; }
  const p = guestToStage(gx, gy);
  el.style.left = p.x + "px"; el.style.top = p.y + "px"; el.style.display = "block";
}
function ripple() {
  const p = guestToStage(gx, gy), r = document.createElement("div");
  r.className = "ripple"; r.style.left = p.x + "px"; r.style.top = p.y + "px";
  $("run").appendChild(r); setTimeout(() => r.remove(), 500);
  if (meta.hand) $("hand").classList.add("press"); setTimeout(() => $("hand").classList.remove("press"), 120);
}
window.addEventListener("resize", () => setTimeout(showHand, 50));

let lastMove = 0;
function moveTo(x, y, rehome) {
  if (!emu || !running) return mq;
  // re-sync in the corner unless we moved very recently (keeps double-taps fast)
  if (rehome && performance.now() - lastMove > 1500) { sendRel(-2000, -2000); gx = 0; gy = 0; }
  lastMove = performance.now();
  const p = sendRel(x - gx, y - gy);
  gx = x; gy = y;
  showHand();
  return p;
}

let tp = null, lastTap = 0, dragging = false, longTimer = null;
ov.addEventListener("touchstart", (e) => {
  e.preventDefault(); audioKick();
  $("panel").classList.remove("show");
  if (true) {
    if (!tp) {
      const t = e.changedTouches[0];
      const g = toGuest(t.clientX, t.clientY);
      tp = { id: t.identifier, x0: t.clientX, y0: t.clientY, t0: performance.now(), moved: 0, fingers: e.touches.length, long: false };
      moveTo(g.x, g.y, true);
      clearTimeout(longTimer);
      longTimer = setTimeout(() => { if (tp && !dragging && tp.moved < 12 && tp.fingers === 1) { tp.long = true; click(true); if (navigator.vibrate) navigator.vibrate(15); } }, 550);
    }
    tp.fingers = Math.max(tp.fingers, e.touches.length);
    return;
  }
  if (!tp) {
    const t = e.changedTouches[0];
    tp = { id: t.identifier, x: t.clientX, y: t.clientY, t0: performance.now(), moved: 0, fingers: e.touches.length };
    if (performance.now() - lastTap < 280 && e.touches.length === 1) { dragging = true; buttons(true, false); }
  }
  tp.fingers = Math.max(tp.fingers, e.touches.length);
}, { passive: false });

ov.addEventListener("touchmove", (e) => {
  e.preventDefault();
  if (!tp) return;
  for (const t of e.changedTouches) {
    if (t.identifier !== tp.id) continue;
    if (true) {
      tp.moved = Math.abs(t.clientX - tp.x0) + Math.abs(t.clientY - tp.y0);
      if (tp.fingers > 1 || tp.long) continue;
      const g = toGuest(t.clientX, t.clientY);
      if (!dragging && tp.moved >= 12) { dragging = true; clearTimeout(longTimer); buttons(true, false); }
      if (dragging) moveTo(g.x, g.y, false);
      continue;
    }
    const dx = t.clientX - tp.x, dy = t.clientY - tp.y;
    tp.x = t.clientX; tp.y = t.clientY;
    tp.moved += Math.abs(dx) + Math.abs(dy);
    if (tp.fingers === 1 || dragging) moveBy(dx, dy);
  }
}, { passive: false });

function touchEnd(e) {
  e.preventDefault();
  if (!tp || e.touches.length) return;
  const dt = performance.now() - tp.t0;
  clearTimeout(longTimer);
  if (true) {
    if (dragging) { buttons(false, false); dragging = false; }
    else if (tp.fingers >= 2) { if (dt < 400) click(true); }
    else if (!tp.long) {
      ripple();
      if (rightMode) { click(true); rightMode = false; $("tRight").classList.remove("on"); }
      else click(false);
    }
    tp = null;
    return;
  }
  if (dragging) {
    buttons(false, false); dragging = false; lastTap = 0;
  } else if (tp.fingers >= 2) {
    if (dt < 400 && tp.moved < 30) click(true);
    lastTap = 0;
  } else if (dt < 250 && tp.moved < 12) {
    if (rightMode) { click(true); rightMode = false; $("tRight").classList.remove("on"); lastTap = 0; }
    else { click(false); lastTap = performance.now(); }
  } else lastTap = 0;
  tp = null;
}
ov.addEventListener("touchend", touchEnd, { passive: false });
ov.addEventListener("touchcancel", touchEnd, { passive: false });

/* ---- joystick mode: stick moves the cursor, A = left button, B = right click.
   Tapping the picture still works like direct-tap mode. ---- */
let stickVec = null, stickTimer = null;
function stickLoop() {
  if (!stickVec || !emu || !running) return;
  const { w, h } = guestSize();
  const m = Math.hypot(stickVec.x, stickVec.y);
  const speed = 2 + 10 * m * m; // gentle near centre, fast at the edge
  const dx = Math.round(stickVec.x * speed), dy = Math.round(stickVec.y * speed);
  const nx = Math.max(0, Math.min(w - 1, gx + dx)), ny = Math.max(0, Math.min(h - 1, gy + dy));
  if (nx !== gx || ny !== gy) { emu.bus.send("mouse-delta", [nx - gx, -(ny - gy)]); gx = nx; gy = ny; lastMove = performance.now(); showHand(); }
}
// The stick measures from where the thumb lands, so a quick tap on the knob
// clicks without moving; holding still for a moment presses the button (drag).
let st = null;
function stickTouch(e) {
  e.preventDefault(); e.stopPropagation(); audioKick();
  const t = e.targetTouches[0];
  if (!t) {
    if (st) {
      clearTimeout(st.hold);
      if (st.holding) { buttons(false, false); $("knob").classList.remove("grab"); }
      else if (performance.now() - st.t0 < 300 && st.max < 10) {
        ripple();
        if (rightMode) { click(true); rightMode = false; $("tRight").classList.remove("on"); } else click(false);
      }
    }
    st = null; stickVec = null; $("knob").style.transform = ""; clearInterval(stickTimer); stickTimer = null;
    return;
  }
  let x = t.clientX, y = t.clientY;
  if (rotated) { const ox = x; x = y; y = -ox; }
  if (!st || e.type === "touchstart") {
    st = { x0: x, y0: y, t0: performance.now(), max: 0, holding: false };
    if (!lastMove) { const g = guestSize(); moveTo(g.w >> 1, g.h >> 1, true); }
    st.hold = setTimeout(() => {
      if (st && st.max < 10) { st.holding = true; buttons(true, false); $("knob").classList.add("grab"); if (navigator.vibrate) navigator.vibrate(20); }
    }, 420);
  }
  const dx = x - st.x0, dy = y - st.y0, dist = Math.hypot(dx, dy);
  st.max = Math.max(st.max, dist);
  const R = 55, m = Math.min(1, dist / R), a = Math.atan2(dy, dx);
  stickVec = dist < 8 ? { x: 0, y: 0 } : { x: Math.cos(a) * m, y: Math.sin(a) * m };
  $("knob").style.transform = dist < 1 ? "" : `translate(${Math.cos(a) * m * 36}px, ${Math.sin(a) * m * 36}px)`;
  if (!stickTimer) stickTimer = setInterval(stickLoop, 30);
}
for (const ev of ["touchstart", "touchmove", "touchend", "touchcancel"]) $("stick").addEventListener(ev, stickTouch, { passive: false });
function padBtn(id, right) {
  const el = $(id);
  el.addEventListener("touchstart", (e) => {
    e.preventDefault(); e.stopPropagation(); audioKick(); el.classList.add("down"); ripple();
    let r = right;
    if (!r && rightMode) { r = true; rightMode = false; $("tRight").classList.remove("on"); } // 右键 toggle in the toolbar
    buttons(!r, r);
  }, { passive: false });
  const up = (e) => { e.preventDefault(); e.stopPropagation(); el.classList.remove("down"); buttons(false, false); };
  el.addEventListener("touchend", up, { passive: false });
  el.addEventListener("touchcancel", up, { passive: false });
}
padBtn("btnA", false); padBtn("btnB", true);

/* trackpad zone (kept away from the screen edges so iOS swipe gestures don't fire) */
let tz = null;
function tpadPoint(t) { let x = t.clientX, y = t.clientY; if (rotated) { const ox = x; x = y; y = -ox; } return { x, y }; }
$("tpad").addEventListener("touchstart", (e) => {
  e.preventDefault(); e.stopPropagation(); audioKick();
  const t = e.changedTouches[0], p = tpadPoint(t);
  if (!lastMove) { const g = guestSize(); moveTo(g.w >> 1, g.h >> 1, true); }
  tz = { id: t.identifier, x: p.x, y: p.y, t0: performance.now(), moved: 0 };
}, { passive: false });
$("tpad").addEventListener("touchmove", (e) => {
  e.preventDefault(); e.stopPropagation();
  if (!tz) return;
  for (const t of e.changedTouches) {
    if (t.identifier !== tz.id) continue;
    const p = tpadPoint(t), dx = p.x - tz.x, dy = p.y - tz.y;
    tz.x = p.x; tz.y = p.y; tz.moved += Math.abs(dx) + Math.abs(dy);
    const { w, h } = guestSize(), k = 1.6 * meta.sens;
    const nx = Math.max(0, Math.min(w - 1, Math.round(gx + dx * k))), ny = Math.max(0, Math.min(h - 1, Math.round(gy + dy * k)));
    if (nx !== gx || ny !== gy) { emu.bus.send("mouse-delta", [nx - gx, -(ny - gy)]); gx = nx; gy = ny; lastMove = performance.now(); showHand(); }
  }
}, { passive: false });
const tpadEnd = (e) => {
  e.preventDefault(); e.stopPropagation();
  if (tz && performance.now() - tz.t0 < 250 && tz.moved < 10) { ripple(); click(false); }
  tz = null;
};
$("tpad").addEventListener("touchend", tpadEnd, { passive: false });
$("tpad").addEventListener("touchcancel", tpadEnd, { passive: false });

/* ---- control mode / screen fit toggles ---- */
const CTRL_NAMES = { tap: "👆 点哪里点哪里", stick: "🕹 摇杆 + 按钮", pad: "🖐 触控板" };
function syncModes() {
  $("pCtrl").textContent = "操作方式：" + CTRL_NAMES[meta.ctrl] + "（点击切换）";
  document.body.classList.toggle("stickmode", meta.ctrl === "stick");
  document.body.classList.toggle("padmode", meta.ctrl === "pad");
  document.body.classList.toggle("leftstick", !!meta.leftStick);
  $("pSide").textContent = meta.leftStick ? "↔ 摇杆在左边（点击换到右边）" : "↔ 摇杆在右边（点击换到左边）";
  $("pHand").textContent = meta.hand ? "👆 大号可爱指针：开" : "👆 大号可爱指针：关";
  showHand();
  $("pFit").textContent = meta.fit === "fill" ? "🖼 画面：拉伸填满（切换到保持比例）" : "🖼 画面：保持比例（切换到拉伸填满）";
  $("screen_container").classList.toggle("fill", meta.fit === "fill");
  placeBar();
}
$("pCtrl").onclick = () => { meta.ctrl = meta.ctrl === "tap" ? "stick" : meta.ctrl === "stick" ? "pad" : "tap"; saveMeta(); syncModes(); };
$("pSide").onclick = () => { meta.leftStick = !meta.leftStick; saveMeta(); syncModes(); };
$("pHand").onclick = () => { meta.hand = !meta.hand; saveMeta(); syncModes(); };
$("pFit").onclick = () => { meta.fit = meta.fit === "fill" ? "contain" : "fill"; saveMeta(); syncModes(); };
syncModes();

/* ---- one-time Windows 98 mouse setup: turn off pointer acceleration ---- */
$("pMouseFix").onclick = async () => {
  $("panel").classList.remove("show");
  if (!emu || !running) return;
  if (!confirm("在 Win98 里关闭鼠标加速，让“点哪里点哪里”变准。\n\n请先回到 Win98 桌面（退出游戏）。完成后 Win98 会自动重启一次。\n\n继续吗？")) return;
  const reg = "REGEDIT4\r\n\r\n" +
    "[HKEY_CURRENT_USER\\Control Panel\\Mouse]\r\n\"MouseSpeed\"=\"0\"\r\n\"MouseThreshold1\"=\"0\"\r\n\"MouseThreshold2\"=\"0\"\r\n\r\n" +
    "[HKEY_USERS\\.DEFAULT\\Control Panel\\Mouse]\r\n\"MouseSpeed\"=\"0\"\r\n\"MouseThreshold1\"=\"0\"\r\n\"MouseThreshold2\"=\"0\"\r\n\r\n";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const winR = async (cmd) => {
    emu.keyboard_send_scancodes([0xe0, 0x5b, 0x13, 0x93, 0xe0, 0xdb]); await wait(2500);
    await emu.keyboard_send_text(cmd, 25); await wait(800);
    emu.keyboard_send_scancodes([0x1c, 0x9c]);
  };
  busy("设置鼠标");
  try {
    const iso = await makeIso([new File([reg], "MOUSE.REG")]);
    emu.v86.cpu.devices.cdrom.set_cdrom(new ChunkedFileBuffer(iso.blob, 8));
    await wait(4000);
    await winR("regedit /s D:\\MOUSE.REG");
    await wait(6000);
    const cd = meta.cd ? await getFile(CD) : null;
    if (cd) emu.v86.cpu.devices.cdrom.set_cdrom(new ChunkedFileBuffer(cd, 32));
    await wait(3000);
    meta.mouseFixed = true; saveMeta();
    await winR("rundll32 shell32.dll,SHExitWindowsEx 2");
    unbusy();
    toast("已设置，Win98 正在重启", 4000);
  } catch (err) { unbusy(); alert("设置失败：" + err.message); }
};

/* real mouse / trackpad (iPad) */
let mLast = null;
ov.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse") return;
  audioKick();
  if (ov.requestPointerLock && document.pointerLockElement !== ov) { try { ov.requestPointerLock(); } catch (err) {} }
  buttons(!!(e.buttons & 1), !!(e.buttons & 2));
});
ov.addEventListener("pointerup", (e) => { if (e.pointerType === "mouse") buttons(!!(e.buttons & 1), !!(e.buttons & 2)); });
ov.addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse") return;
  let dx, dy;
  if (document.pointerLockElement === ov) { dx = e.movementX; dy = e.movementY; }
  else { dx = mLast ? e.clientX - mLast.x : 0; dy = mLast ? e.clientY - mLast.y : 0; mLast = { x: e.clientX, y: e.clientY }; }
  moveBy(dx, dy);
});
ov.addEventListener("contextmenu", (e) => e.preventDefault());

/* ---------------- boot ---------------- */
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
refreshHome().then(async () => {
  // open straight into the saved game
  if (meta.autoResume && meta.state && meta.hda && !emu) {
    const hda = await getFile(HDA);
    if (hda && hda.size) start(true);
  }
});
