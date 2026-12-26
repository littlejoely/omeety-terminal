// 「Cmd+V 粘贴剪贴板图片」回归电池：CDP 直连无头 Chrome（原生 WebSocket，无第三方依赖），
// 结构与 ime-cdp-harness.mjs 相同。测的是 extension/terminal.js 里粘贴键的分流逻辑：
//   M01-M04  剪贴板只有图片 → Cmd+V / Ctrl+V / Ctrl+Shift+V / Shift+Insert 发恰好一个 \x16
//   M05      剪贴板有文字 → bracketed paste 包装照旧（2004 开启）
//   M06      读剪贴板类型抛错 → 静默退回文字粘贴
//   M07      文字+图片并存 → 按文字粘贴
//   M08      350ms 内连按两次 → 只发一个 \x16
//   M09      大段粘贴确认（>2000 字两段式）不受影响
//   M10/M11  Ctrl+C 复制选区 / Ctrl+F 搜索条不受影响
//   M12      右键粘贴路径不受影响
//   M13      空剪贴板（无类型）→ 不发
//   M14      恢复默认实现（read() 失败）→ 退回文字粘贴
//   M15/M16  tab 开关关闭 → 与原行为一致；再打开 → 恢复 \x16
//   M17      右键粘贴（无选中）+ 只有图片 → 恰好一个 \x16（与粘贴键共用 routePaste 分流）
//   M18      开关关闭 + 右键粘贴 + 只有图片 → 不发（退回读文字路径）
//   M19      右键粘贴 + 有文字 → bracketed paste 照旧
//   B01-B06  用 git show main:extension/terminal.js 取改动前版本跑对照（?base= 动态 import），
//            断言文字路径/确认逻辑/复制/搜索/右键逐字节一致，图片场景改动前确实什么都不发。
// 剪贴板替身：页面内用 JS 替换 navigator.clipboard 的 readText/writeText/read（read 恒抛错），
// 「读剪贴板类型」经 terminal.js 返回对象上的 setClipboardTypeReaderForTest 注入假实现——
// 全程不读写这台机器的系统剪贴板。
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE); // worktree 根（_test/..）
const PAGE = pathToFileURL(join(HERE, "paste-image-cdp.html")).href;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// 独立端口段：避免撞 ime-cdp-harness（9230+60）或残留实例
const PORT = 9330 + Math.floor(Math.random() * 60);
// 临时 profile / 基线文件目录：mktemp 现建、用完即删。父目录可用 IME_TMPROOT 覆盖（默认系统临时目录）。
const TMPROOT = process.env.IME_TMPROOT || tmpdir();
mkdirSync(TMPROOT, { recursive: true });

const userDir = mkdtempSync(join(TMPROOT, "paste-cdp-profile-"));
// 基线版本：改动前的 terminal.js（main 分支）。取不到则跳过 B 组对照。
let baselineUrl = null;
const baselineDir = mkdtempSync(join(TMPROOT, "paste-cdp-baseline-"));
try {
  const src = execFileSync("git", ["-C", REPO, "show", "main:extension/terminal.js"], {
    maxBuffer: 10 * 1024 * 1024,
  });
  const f = join(baselineDir, "terminal.js");
  writeFileSync(f, src);
  baselineUrl = pathToFileURL(f).href;
} catch (e) {
  console.log("[基线] 取 main:extension/terminal.js 失败，跳过 B 组对照：", e?.message || e);
}

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userDir}`,
  "--headless=new",
  "--no-first-run",
  "--disable-gpu",
  "--allow-file-access-from-files",
  "--window-size=900,700",
  PAGE,
], { stdio: ["ignore", "ignore", "pipe"] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const tabs = await res.json();
      const page = tabs.find((t) => t.type === "page" && t.url.startsWith("file:"));
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error("Chrome CDP 未就绪");
}

const wsUrl = await getWsUrl();
const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

let seq = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r?.exceptionDetails) {
    throw new Error("evalJs 失败: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result?.value;
};

// 任何退出路径都要：杀掉自己启动的 Chrome + 等它真正退出 + 删掉临时 profile 和基线目录。
let exited = false;
const rmTmp = () => {
  for (const d of [userDir, baselineDir]) { try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
};
const waitChromeExit = () => new Promise((r) => {
  if (chrome.exitCode !== null || chrome.signalCode !== null || !chrome.pid) return r();
  const t = setTimeout(r, 1500);
  t.unref?.();
  chrome.once("exit", () => { clearTimeout(t); r(); });
});
const cleanup = async () => {
  if (exited) return;
  exited = true;
  try { chrome.kill("SIGTERM"); } catch { /* already gone */ }
  const killTimer = setTimeout(() => { try { chrome.kill("SIGKILL"); } catch { /* already gone */ } }, 700);
  killTimer.unref?.();
  await waitChromeExit();
  clearTimeout(killTimer);
  rmTmp();
};
process.on("exit", () => { try { chrome.kill("SIGKILL"); } catch { /* already gone */ } });
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });
process.on("uncaughtException", async (e) => { console.error("[未捕获]", e); await cleanup(); process.exit(1); });
process.on("unhandledRejection", async (e) => { console.error("[未处理拒绝]", e); await cleanup(); process.exit(1); });

await send("Runtime.enable");
await send("Page.enable");

// 等页面就绪并确认驱动的是本 harness 页面（绝不驱动过期实例）
async function waitReady(tag) {
  for (let i = 0; i < 40; i++) {
    const v = await evalJs("window.__ready").catch(() => undefined);
    if (v === true) {
      const okPage = await evalJs(`typeof window.__api?.term?.paste === 'function' && !!window.__ta`);
      if (okPage === true) return;
    } else if (typeof v === "string" && v.startsWith("error:")) {
      throw new Error(`[${tag}] 页面初始化失败: ${v}`);
    }
    await sleep(250);
  }
  throw new Error(`[${tag}] 页面未就绪`);
}
async function nav(url) {
  await send("Page.navigate", { url });
  await waitReady(url.includes("base=") ? "基线" : "改动后");
}
await waitReady("改动后");
await sleep(300);

// —— 断言/记录 ——
const results = [];
const esc = (s) => String(s).split("").map((c) => {
  const code = c.charCodeAt(0);
  if (c === "\x1b") return "\\e";
  if (c === "\x16") return "\\x16";
  if (code < 32 || code === 127) return "\\x" + code.toString(16).padStart(2, "0");
  return c;
}).join("");
const fmt = (arr) => "[" + arr.map((s) => {
  const e = esc(s);
  return `"${e.length > 60 ? e.slice(0, 44) + `…(${s.length} chars)…` + e.slice(-10) : e}"`;
}).join(", ") + "]";
const expectEq = (id, got, expect, checks = []) => {
  const ok = JSON.stringify(got) === JSON.stringify(expect) && checks.every((c) => c.ok);
  results.push({ id, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}`);
  console.log(`      expect   : ${fmt(expect)}`);
  console.log(`      delivered: ${fmt(got)}  count=${got.length}`);
  for (const c of checks) if (!c.ok) console.log(`      ❌ ${c.name}`);
  return ok;
};

// —— 键盘注入 ——
const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const modsOf = (m = []) => m.reduce((a, k) => a | MOD[k], 0);
const keyDown = (o) => send("Input.dispatchKeyEvent", {
  type: "keyDown",
  modifiers: modsOf(o.mods),
  windowsVirtualKeyCode: o.vk,
  nativeVirtualKeyCode: o.vk,
  code: o.code,
  key: o.key,
});
const keyUp = (o) => send("Input.dispatchKeyEvent", {
  type: "keyUp",
  modifiers: modsOf(o.mods),
  windowsVirtualKeyCode: o.vk,
  nativeVirtualKeyCode: o.vk,
  code: o.code,
  key: o.key,
});
const press = async (o) => { await keyDown(o); await keyUp(o); };
const ctrlV = () => press({ code: "KeyV", key: "v", vk: 86, mods: ["ctrl"] });
const cmdV = () => press({ code: "KeyV", key: "v", vk: 86, mods: ["meta"] });
const ctrlShiftV = () => press({ code: "KeyV", key: "v", vk: 86, mods: ["ctrl", "shift"] });
const shiftInsert = () => press({ code: "Insert", key: "Insert", vk: 45, mods: ["shift"] });

// —— 场景脚手架 ——
const snap = () => send("Runtime.evaluate", {
  expression: `JSON.stringify({delivered:window.__delivered, copied:window.__copied})`,
  returnByValue: true,
}).then((r) => JSON.parse(r.result.value));
const reset = () => send("Runtime.evaluate", {
  expression: `window.__delivered=[];window.__copied=null;true`,
});
const focus = async () => { await evalJs(`window.__ta.focus()`); await sleep(60); };
const setText = (t) => evalJs(`window.__clipboardText=${JSON.stringify(t)};true`);
const setTypes = (types) => evalJs(`window.__setTypes(${JSON.stringify(types)});true`);
const typesFail = () => evalJs(`window.__setTypesFail();true`);
const enable2004 = async () => {
  await evalJs(`window.__api.term.write('\\x1b[?2004h');true`);
  await sleep(150);
};
const bracketedOk = async () => evalJs(`window.__api.term._core.coreService.decPrivateModes.bracketedPasteMode === true`);
// 粘贴场景之间必须隔开 350ms 防抖窗（场景内 sleep 之外再补一段）
const gap = () => sleep(420);

const BP_OPEN = "\x1b[200~", BP_CLOSE = "\x1b[201~";

// ============ 第一部分：改动后（vendored extension/terminal.js）============
console.log("===== 改动后（本分支 extension/terminal.js）=====");
{
  const pre = await evalJs(`JSON.stringify({hasReader:window.__hasTypeReader, clipOk:window.__clipboardOk})`)
    .then((s) => JSON.parse(s));
  if (!pre.clipOk) { throw new Error("页面剪贴板替身未挂上（navigator.clipboard 不可写？）"); }
  if (!pre.hasReader) { throw new Error("terminal.js 未暴露 setClipboardTypeReaderForTest——本电池需要它注入假类型"); }
  console.log("      前置检查：剪贴板替身与类型注入就绪");
}
let m05Delivered = null, m09Second = null, m12Delivered = null;

// M01-M04 图片 → 各粘贴键发恰好一个 \x16
{
  await reset(); await focus(); await setTypes(["image/png"]);
  await cmdV(); await sleep(300);
  const s = await snap();
  expectEq("M01 剪贴板只有图片(png) + Cmd+V → 一个 \\x16", s.delivered, ["\x16"]);
}
await gap();
{
  await reset(); await focus(); await setTypes(["image/png"]);
  await ctrlV(); await sleep(300);
  const s = await snap();
  expectEq("M02 剪贴板只有图片(png) + Ctrl+V → 一个 \\x16", s.delivered, ["\x16"]);
}
await gap();
{
  await reset(); await focus(); await setTypes(["image/png"]);
  await ctrlShiftV(); await sleep(300);
  const s = await snap();
  expectEq("M03 剪贴板只有图片(png) + Ctrl+Shift+V → 一个 \\x16", s.delivered, ["\x16"]);
}
await gap();
{
  await reset(); await focus(); await setTypes(["image/jpeg"]);
  await shiftInsert(); await sleep(300);
  const s = await snap();
  expectEq("M04 剪贴板只有图片(jpeg) + Shift+Insert → 一个 \\x16", s.delivered, ["\x16"]);
}
// M05 文字 → bracketed paste 照旧
await gap();
{
  await reset(); await focus(); await setTypes(["text/plain"]); await setText("hello");
  await enable2004();
  const mode = await bracketedOk();
  await ctrlV(); await sleep(300);
  const s = await snap();
  m05Delivered = s.delivered;
  expectEq("M05 剪贴板有文字 + Ctrl+V → bracketed paste 照旧", s.delivered, [BP_OPEN + "hello" + BP_CLOSE], [
    { name: "2004 模式已开启", ok: mode === true },
  ]);
}
// M06 读类型抛错 → 退回文字粘贴
await gap();
{
  await reset(); await focus(); await typesFail(); await setText("读类型失败也退回");
  await ctrlV(); await sleep(300);
  const s = await snap();
  expectEq("M06 读剪贴板类型抛错 → 退回文字粘贴", s.delivered, [BP_OPEN + "读类型失败也退回" + BP_CLOSE]);
}
// M07 文字+图片并存 → 按文字粘贴
await gap();
{
  await reset(); await focus(); await setTypes(["text/plain", "image/png"]); await setText("hello");
  await ctrlV(); await sleep(300);
  const s = await snap();
  expectEq("M07 文字+图片并存 → 按文字粘贴", s.delivered, [BP_OPEN + "hello" + BP_CLOSE]);
}
// M08 350ms 内连按两次 → 只发一个 \x16
await gap();
{
  await reset(); await focus(); await setTypes(["image/png"]);
  await ctrlV(); await ctrlV(); // 两下之间无等待（CDP 往返 <10ms，落在 350ms 窗内）
  await sleep(400);
  const s = await snap();
  expectEq("M08 350ms 内连按两次 Ctrl+V → 只发一个 \\x16", s.delivered, ["\x16"]);
}
// M09 大段粘贴确认（>2000 字两段式）
await gap();
{
  const big = "x".repeat(2500);
  await reset(); await focus(); await setTypes(["text/plain"]); await setText(big);
  await ctrlV(); await sleep(350); // 第一次：确认门，不发
  const s1 = await snap();
  const badge = await evalJs(`!!document.querySelector('.omeety-copied-badge.show')`);
  await ctrlV(); await sleep(350); // 3s 内第二次：真粘
  const s2 = await snap();
  const want = [BP_OPEN + big + BP_CLOSE];
  const okBytes = s2.delivered.length === 1 && s2.delivered[0] === want[0];
  m09Second = s2.delivered;
  expectEq("M09 大段粘贴确认两段式（首按拦截、再按真粘）", s2.delivered, want, [
    { name: "首按不发（确认门）", ok: s1.delivered.length === 0 },
    { name: "首按闪红色警告 badge", ok: badge === true },
    ...(okBytes ? [] : [{ name: "字节不符", ok: false }]),
  ]);
}
// M10 Ctrl+C 复制选区
await gap();
{
  await reset(); await focus(); await setTypes([]);
  await evalJs(`window.__api.term.selectAll();true`);
  await press({ code: "KeyC", key: "c", vk: 67, mods: ["ctrl"] });
  await sleep(300);
  const s = await snap();
  const sel = await evalJs(`window.__api.term.getSelection()`);
  const badge = await evalJs(`!!document.querySelector('.omeety-copied-badge.show')`);
  expectEq("M10 Ctrl+C 有选区 → 复制不发 ^C", s.delivered, [], [
    { name: "写剪贴板替身收到选区文本", ok: s.copied === sel && (sel || "").length > 0 },
    { name: "已复制 badge 显示", ok: badge === true },
  ]);
  await evalJs(`window.__api.term.clearSelection();true`);
}
// M11 Ctrl+F 搜索条
await gap();
{
  await reset(); await focus();
  await press({ code: "KeyF", key: "f", vk: 70, mods: ["ctrl"] });
  await sleep(250);
  const s = await snap();
  const shown = await evalJs(`document.querySelector('.omeety-search').hidden === false`);
  let closed = null;
  if (shown === true) {
    await evalJs(`
      const inp = document.querySelector('.omeety-search input');
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      true`);
    await sleep(150);
    closed = await evalJs(`document.querySelector('.omeety-search').hidden === true`);
  }
  expectEq("M11 Ctrl+F 搜索条不受影响", s.delivered, [], [
    { name: "搜索条打开", ok: shown === true },
    { name: "Esc 关闭", ok: closed === true },
  ]);
}
// M12 右键粘贴（无选区）
await gap();
{
  await reset(); await focus(); await setTypes(["text/plain"]); await setText("hello");
  await evalJs(`document.getElementById('t').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}));true`);
  await sleep(350);
  const s = await snap();
  m12Delivered = s.delivered;
  expectEq("M12 右键粘贴路径不受影响", s.delivered, [BP_OPEN + "hello" + BP_CLOSE]);
}
// M13 空剪贴板（无任何类型）→ 不发
await gap();
{
  await reset(); await focus(); await setTypes([]); await setText("");
  await ctrlV(); await sleep(300);
  const s = await snap();
  expectEq("M13 空剪贴板（types=[]）→ 什么都不发", s.delivered, []);
}
// M14 恢复默认实现（stub read() 必抛错）→ 退回文字粘贴
await gap();
{
  await reset(); await focus(); await setTypes(null); await setText("默认回退");
  await ctrlV(); await sleep(300);
  const s = await snap();
  expectEq("M14 默认实现 read() 失败 → 静默退回文字粘贴", s.delivered, [BP_OPEN + "默认回退" + BP_CLOSE]);
}
// M15 开关关闭 → 不发 \x16（与改动前一致：读文字路径，文字为空 → 什么都不发）
await gap();
{
  await reset(); await focus(); await setTypes(["image/png"]); await setText("");
  await evalJs(`window.__api.setPasteImage(false);true`);
  await ctrlV(); await sleep(300);
  const s = await snap();
  expectEq("M15 开关关闭 + 图片 → 不发（与改动前一致）", s.delivered, []);
}
// M16 开关再打开 → 恢复发 \x16
await gap();
{
  await reset(); await focus(); await setTypes(["image/png"]);
  await evalJs(`window.__api.setPasteImage(true);true`);
  await ctrlV(); await sleep(300);
  const s = await snap();
  expectEq("M16 开关重新打开 + 图片 → 恢复发 \\x16", s.delivered, ["\x16"]);
}
// M17 右键粘贴（无选中）+ 只有图片 → 恰好一个 \x16（与粘贴键同一 routePaste 分流）
await gap();
{
  await reset(); await focus(); await setTypes(["image/png"]); await setText("");
  await evalJs(`document.getElementById('t').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}));true`);
  await sleep(350);
  const s = await snap();
  expectEq("M17 右键粘贴 + 只有图片 → 恰好一个 \\x16", s.delivered, ["\x16"]);
}
// M18 开关关闭 + 右键粘贴 + 只有图片 → 不发（退回读文字路径，文字为空 → 什么都不发）
await gap();
{
  await reset(); await focus(); await setTypes(["image/png"]); await setText("");
  await evalJs(`window.__api.setPasteImage(false);true`);
  await evalJs(`document.getElementById('t').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}));true`);
  await sleep(350);
  const s = await snap();
  expectEq("M18 开关关闭 + 右键粘贴 + 只有图片 → 什么都不发", s.delivered, []);
  await evalJs(`window.__api.setPasteImage(true);true`); // 恢复默认开，别影响后续场景
}
// M19 右键粘贴 + 有文字 → 照旧 bracketed paste
await gap();
{
  await reset(); await focus(); await setTypes(["text/plain"]); await setText("右键文字");
  await enable2004();
  await evalJs(`document.getElementById('t').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}));true`);
  await sleep(350);
  const s = await snap();
  expectEq("M19 右键粘贴 + 有文字 → bracketed paste 照旧", s.delivered, [BP_OPEN + "右键文字" + BP_CLOSE]);
}

// ============ 第二部分：改动前基线（main 的 terminal.js，?base= 动态 import）============
if (baselineUrl) {
  console.log("\n===== 改动前基线（main:extension/terminal.js）=====");
  await nav(PAGE + "?base=" + encodeURIComponent(baselineUrl));
  await sleep(300);
  // B01 文字 → 与 M05 逐字节一致
  {
    await reset(); await focus(); await setText("hello");
    await enable2004();
    await ctrlV(); await sleep(300);
    const s = await snap();
    expectEq("B01 基线：文字粘贴 == M05（逐字节一致）", s.delivered, m05Delivered);
  }
  await gap();
  // B02 图片（默认 read() 失败）→ 什么都不发（改动前行为）
  {
    await reset(); await focus(); await setText("");
    await cmdV(); await sleep(300);
    const s = await snap();
    expectEq("B02 基线：图片（读类型失败）+ Cmd+V → 什么都不发", s.delivered, []);
  }
  await gap();
  // B03 大段确认 → 与 M09 第二次字节一致
  {
    const big = "x".repeat(2500);
    await reset(); await focus(); await setText(big);
    await ctrlV(); await sleep(350);
    const s1 = await snap();
    await ctrlV(); await sleep(350);
    const s2 = await snap();
    expectEq("B03 基线：大段确认两段式 == M09", s2.delivered, m09Second, [
      { name: "基线首按同样被确认门拦截", ok: s1.delivered.length === 0 },
    ]);
  }
  await gap();
  // B04 Ctrl+C 复制
  {
    await reset(); await focus(); await setText("");
    await evalJs(`window.__api.term.selectAll();true`);
    await press({ code: "KeyC", key: "c", vk: 67, mods: ["ctrl"] });
    await sleep(300);
    const s = await snap();
    const sel = await evalJs(`window.__api.term.getSelection()`);
    expectEq("B04 基线：Ctrl+C 复制不发 ^C", s.delivered, [], [
      { name: "写剪贴板替身收到选区文本", ok: s.copied === sel && (sel || "").length > 0 },
    ]);
    await evalJs(`window.__api.term.clearSelection();true`);
  }
  await gap();
  // B05 右键粘贴 == M12
  {
    await reset(); await focus(); await setText("hello");
    await evalJs(`document.getElementById('t').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}));true`);
    await sleep(350);
    const s = await snap();
    expectEq("B05 基线：右键粘贴 == M12（逐字节一致）", s.delivered, m12Delivered);
  }
  await gap();
  // B06 基线：右键粘贴 + 只有图片（读类型默认失败）→ 什么都不发（改动前行为）
  {
    await reset(); await focus(); await setText("");
    await evalJs(`document.getElementById('t').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}));true`);
    await sleep(350);
    const s = await snap();
    expectEq("B06 基线：右键粘贴 + 图片 → 什么都不发（改动前确实无动作）", s.delivered, []);
  }
} else {
  console.log("\n[基线] 跳过（未能导出 main 版本）");
}

console.log("\n===== 汇总 =====");
let pass = 0;
for (const r of results) {
  if (r.ok) pass++;
  console.log(`${r.ok ? "OK  " : "FAIL"} ${r.id}`);
}
console.log(`\n${pass}/${results.length} 通过`);

ws.close();
await cleanup();
process.exit(pass === results.length ? 0 : 2);
