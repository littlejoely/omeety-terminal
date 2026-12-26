// IME 诊断 + 回归电池：CDP 直连无头 Chrome（原生 WebSocket，无第三方依赖）。
// 场景编号与修复规格对应：
//   T1 (G)   中文状态按 \ → 恰好上屏「、」一次，不发 \
//   T2 (H)   中文状态标点键全集合（含 Shift）→ 恰好上屏一次
//   T3 (I)   英文状态标点键全集合（含 Shift）→ 恰好发对应 ASCII 一次
//   T4 (J)   回归电池：字母/数字/空格/回车/方向键/Home/End/PgUp/PgDn/Delete/Tab/
//            Ctrl+字母/Alt/Meta 组合/Shift+Enter/Ctrl+Enter/粘贴/Ctrl+F/Ctrl+C 复制选区
//   T5 (C/E) 拼音组合不泄漏半截拼音、取消不发送
//   T6 (K)   punctCompat 对 T1/T2 发出的字符仍生效
//   T7 (G/H) 补发后 helper textarea 必须为空；G2 验证后续组合不重复发送/不泄漏
// 事件序依据（真机抓包，macOS + 自带简体拼音）：
//   · 中文状态标点键：keydown{key:"\\", keyCode:220, code:"Backslash", isComposing:false}
//     → 无 keypress/input/composition（这些键码不是 229，keydown 时刻无法区分中英文）。
//     本 harness 用 rawKeyDown(裸键码) + Input.insertText(上屏字符) + keyUp 模拟。
//   · 英文直打：keydown → keypress → input(insertText)。CDP 用 type:"keyDown" 且带 text
//     才生成 keypress/input；keydown 被 preventDefault 则 keypress/input 被抑制，与真实浏览器一致。
//   · Windows/iOS IME 直接转换：keydown(229,"Process") → input(insertText) → keyUp（场景 B/B2/D）。
//   · 拼音组合：compositionstart/update/end + insertCompositionText，提交用 insertText+compositionend（场景 C）。
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = pathToFileURL(join(HERE, "ime-cdp.html")).href;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// 独立端口：避免撞上残留的旧调试实例而驱动到过期页面
const PORT = 9230 + Math.floor(Math.random() * 60);
// 临时 profile：mktemp 现建、用完即删。父目录可用 IME_TMPROOT 覆盖（默认系统临时目录）。
const TMPROOT = process.env.IME_TMPROOT || tmpdir();

const userDir = mkdtempSync(join(TMPROOT, "ime-cdp-profile-"));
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
const events = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  } else if (msg.method) events.push(msg.params ?? msg);
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const cdp = async (method, params) => {
  const r = await send(method, params);
  if (r?.exceptionDetails) {
    console.log("[cdp 异常]", method, r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  }
  events.length = 0;
  return r;
};
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (r?.exceptionDetails) {
    throw new Error("evalJs 失败: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result?.value;
};

// 任何退出路径都要：杀掉自己启动的 Chrome + 等它真正退出 + 删掉临时 profile。
// 两个坑：① rmSync 和关闭中的 Chrome 竞态会留下半个 profile 目录；② process.exit 会把
// unref 定时器和 exit 监听一起带走，Chrome 只收到 SIGTERM 没人善后 —— 所以退出前必须 await。
let exited = false;
const rmProfile = () => { try { rmSync(userDir, { recursive: true, force: true }); } catch { /* best effort */ } };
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
  rmProfile();
};
process.on("exit", () => { try { chrome.kill("SIGKILL"); } catch { /* already gone */ } });
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });
process.on("uncaughtException", async (e) => { console.error("[未捕获]", e); await cleanup(); process.exit(1); });
process.on("unhandledRejection", async (e) => { console.error("[未处理拒绝]", e); await cleanup(); process.exit(1); });

await send("Runtime.enable");
await send("Page.enable");
// 等页面就绪
for (let i = 0; i < 40; i++) {
  const r = await send("Runtime.evaluate", { expression: "window.__ready === true", returnByValue: true });
  if (r.result?.value === true) break;
  await sleep(250);
}
// 必须确认驱动的是带模拟助手的新版页面，绝不驱动过期实例
{
  const r = await send("Runtime.evaluate", { expression: "typeof window.__imeKeydown229", returnByValue: true });
  if (r.result?.value !== "function") {
    throw new Error("页面缺少 IME 模拟助手（疑似驱动了过期实例）");
  }
}
await sleep(300);

const snap = () => send("Runtime.evaluate", {
  expression: "JSON.stringify({delivered:window.__delivered, events:window.__events, ta:window.__ta.value})",
  returnByValue: true,
}).then((r) => JSON.parse(r.result.value));
const reset = () => send("Runtime.evaluate", {
  expression: "window.__delivered=[];window.__events=[];window.__ta.value='';true",
});
const focus = async () => {
  await send("Runtime.evaluate", { expression: "window.__ta.focus()" });
  await sleep(60);
};

// —— 键盘/输入注入辅助 ——
const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const modsOf = (m = []) => m.reduce((a, k) => a | MOD[k], 0);
const keyDown = (o) => cdp("Input.dispatchKeyEvent", {
  type: o.raw ? "rawKeyDown" : "keyDown",
  modifiers: modsOf(o.mods),
  windowsVirtualKeyCode: o.vk,
  nativeVirtualKeyCode: o.vk,
  code: o.code,
  key: o.key,
  ...(o.text ? { text: o.text, unmodifiedText: o.unmodifiedText ?? o.text } : {}),
});
const keyUp = (o) => cdp("Input.dispatchKeyEvent", {
  type: "keyUp",
  modifiers: modsOf(o.mods),
  windowsVirtualKeyCode: o.vk,
  nativeVirtualKeyCode: o.vk,
  code: o.code,
  key: o.key,
});
const imeCommit = async (code, vk, ch, mods = []) => {
  // 中文状态标点键的 macOS 真实事件序：裸 keydown（非 229、无文本）→ IME 上屏 → keyup
  await keyDown({ raw: true, code, vk, key: ch.base ?? ch.from });
  await cdp("Input.insertText", { text: ch.to });
  await keyUp({ code, vk, key: ch.base ?? ch.from, mods });
};
const enKey = async (code, vk, base, out, mods = []) => {
  // 英文直打：CDP keyDown 带 text → 浏览器生成 keypress + input（keydown 未被放行拦截时）
  await keyDown({ code, vk, key: out, mods, text: out, unmodifiedText: base });
  await keyUp({ code, vk, key: out, mods });
};

// —— 断言/记录 ——
const results = [];
const expectEq = (id, got, expect, extra = {}) => {
  const okSeq = JSON.stringify(got) === JSON.stringify(expect);
  const okTa = extra.taEmpty ? extra.ta === "" : true;
  const okExtra = extra.checks ? extra.checks.every((c) => c.ok) : true;
  const ok = okSeq && okTa && okExtra;
  results.push({ id, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}`);
  console.log(`      expect   : ${JSON.stringify(expect)}`);
  console.log(`      delivered: ${JSON.stringify(got)}  count=${got.length}  ta=${JSON.stringify(extra.ta ?? "")}`);
  if (!okSeq) console.log(`      ❌ 序列不符`);
  if (!okTa) console.log(`      ❌ textarea 未清空: ${JSON.stringify(extra.ta)}`);
  for (const c of extra.checks || []) if (!c.ok) console.log(`      ❌ ${c.name}`);
  return ok;
};

// 键码 → [code, vk, 底键(shift 前), 输出字符(英文)]
const PUNCT = [
  ["Backslash", 220, "\\", "\\"],
  ["Comma", 188, ",", ","],
  ["Period", 190, ".", "."],
  ["Semicolon", 186, ";", ";"],
  ["Quote", 222, "'", "'"],
  ["BracketLeft", 219, "[", "["],
  ["BracketRight", 221, "]", "]"],
  ["Minus", 189, "-", "-"],
  ["Equal", 187, "=", "="],
  ["Backquote", 192, "`", "`"],
  ["Slash", 191, "/", "/"],
];
const PUNCT_SHIFT = [
  ["Backslash", 220, "\\", "|"],
  ["Comma", 188, ",", "<"],
  ["Period", 190, ".", ">"],
  ["Semicolon", 186, ";", ":"],
  ["Quote", 222, "'", '"'],
  ["BracketLeft", 219, "[", "{"],
  ["BracketRight", 221, "]", "}"],
  ["Minus", 189, "-", "_"],
  ["Equal", 187, "=", "+"],
  ["Backquote", 192, "`", "~"],
  ["Slash", 191, "/", "?"],
];
// 对应的中文上屏字符（模拟 macOS 简体拼音的输出，具体映射以输入法为准，本测只关心「单发+清空」）
const CN = {
  ",": "，", ".": "。", ";": "；", "'": "‘", "[": "「", "]": "」", "-": "–", "=": "＝",
  "`": "『", "/": "／", "\\": "、",
  "<": "《", ">": "》", ":": "：", '"': "“", "{": "【", "}": "】", "_": "—", "+": "＋",
  "~": "～", "?": "？", "|": "｜",
};

await focus();

// ---------- A. 真实键盘英文 Shift+Quote（CDP keyDown + text，走 keypress 交付） ----------
{
  await reset();
  await focus();
  await enKey("Quote", 222, "'", '"', ["shift"]);
  await sleep(200);
  const s = await snap();
  expectEq("A 英文 Shift+Quote（keydown→keypress 交付）", s.delivered, ['"'], { taEmpty: true, ta: s.ta });
}

// ---------- B. IME 直接转换：顿号「、」（Windows/iOS 真实事件序 229） ----------
{
  await reset();
  await focus();
  await keyDown({ raw: true, code: "Backslash", vk: 229, key: "Process" });
  await cdp("Input.insertText", { text: "、" });
  await keyUp({ code: "Backslash", vk: 229, key: "Process" });
  await sleep(200);
  const s = await snap();
  expectEq("B IME 直接转换(229)「、」", s.delivered, ["、"], { taEmpty: true, ta: s.ta });
}

// ---------- B2. IME 直接转换：中文弯引号「“」（229） ----------
{
  await reset();
  await focus();
  await keyDown({ raw: true, code: "Quote", vk: 229, key: "Process" });
  await cdp("Input.insertText", { text: "“" });
  await keyUp({ code: "Quote", vk: 229, key: "Process" });
  await sleep(200);
  const s = await snap();
  expectEq("B2 IME 直接转换(229)「“」", s.delivered, ["“"], { taEmpty: true, ta: s.ta });
}

// ---------- C. 拼音组合（nihao→你好，composition 事件序） ----------
const pinyinCommit = async () => {
  await evalJs(`
    window.__imeKeydown229('KeyN');
    window.__imeStart();
    window.__imeUpdate('n');
    window.__imeKeyup229('KeyN');
    window.__imeKeydown229('KeyI');
    window.__imeUpdate('ni');
    window.__imeKeyup229('KeyI');
    window.__imeKeydown229('KeyI');
    window.__imeUpdate('你好');
    window.__imeKeyup229('KeyI');
    window.__imeKeydown229('Digit2');
    window.__imeCommit('你好');
    window.__imeKeyup229('Digit2');
    true`);
  await sleep(400);
};
{
  await reset();
  await focus();
  await pinyinCommit();
  const s = await snap();
  // 注：组合提交后 xterm 本身不清 textarea（残留「你好」由下一次 compositionstart 的
  // selectionStart 偏移吸收），这里只断言交付序列。
  expectEq("C 拼音组合→你好（单发）", s.delivered, ["你好"], { ta: s.ta });
}

// ---------- C2. 组合进行中光标/候选框定位（上游 #4486 场景 10：光标稳定器不受影响） ----------
{
  await reset();
  await focus();
  // 先来一次「标点放行 + 补发」，确认光标稳定器标记仍在、textarea 锚点功能仍在
  await imeCommit("Backslash", 220, { base: "\\", to: "、" });
  await sleep(150);
  const stabilizerOk = await evalJs(`
    document.getElementById('t').dataset.omeetyCursorGuard === 'stabilizer-v2' &&
    typeof window.__api.term._core._compositionHelper.updateCompositionElements === 'function' &&
    typeof window.__api.term._core._syncTextArea === 'function'
  `);
  // 组合进行中：候选窗激活、helper textarea 被锚定到像素坐标、交付仍单发
  await reset();
  await evalJs(`
    window.__imeKeydown229('KeyN');
    window.__imeStart();
    window.__imeUpdate('ni');
    true`);
  await sleep(250);
  const during = await evalJs(`(function(){
    const cv = document.querySelector('.composition-view');
    return JSON.stringify({
      compActive: !!(cv && cv.classList.contains('active')),
      compText: cv ? cv.textContent : null,
      taLeftPx: /px$/.test(window.__ta.style.left || ''),
      taTopPx: /px$/.test(window.__ta.style.top || ''),
    });
  })()`);
  await evalJs(`
    window.__imeUpdate('你好');
    window.__imeKeydown229('Digit2');
    window.__imeCommit('你好');
    window.__imeKeyup229('Digit2');
    true`);
  await sleep(400);
  const s = await snap();
  const after = await evalJs(`!(document.querySelector('.composition-view')||{}).classList?.contains('active')`);
  const d = JSON.parse(during);
  expectEq("C2 组合中候选框/锚点定位正常（光标稳定器不受影响）", s.delivered, ["你好"], {
    ta: s.ta,
    checks: [
      { name: "光标稳定器标记在位", ok: stabilizerOk === true },
      { name: "候选窗激活且有内容", ok: d.compActive === true && (d.compText || "").includes("ni") },
      { name: "helper textarea 锚定到像素坐标", ok: d.taLeftPx === true && d.taTopPx === true },
      { name: "组合结束后候选窗关闭", ok: after === true },
    ],
  });
}

// ---------- G. T1：中文状态按 \（macOS 真实序：裸 220 keydown → 上屏 、） ----------
// ---------- G2. T7：G 之后不 reset，直接打拼音组合，断言无重复/无泄漏 ----------
{
  await reset();
  await focus();
  await imeCommit("Backslash", 220, { base: "\\", to: "、" });
  await sleep(200);
  const s1 = await snap();
  expectEq("G T1 中文状态按\\ →「、」单发", s1.delivered, ["、"], { taEmpty: true, ta: s1.ta });
  // G2：继续拼音组合（不清 delivered，专测残留泄漏；组合提交后 ta 留「你好」是 xterm 原行为）
  await pinyinCommit();
  const s2 = await snap();
  expectEq("G2 T7 同一会话后续拼音组合无泄漏", s2.delivered, ["、", "你好"], { ta: s2.ta });
}

// ---------- H. T2：中文标点键全集合（含 Shift），逐键断言单发 + textarea 清空 ----------
{
  await reset();
  await focus();
  const seqCn = [];
  let okAll = true;
  for (const [code, vk, base] of PUNCT) {
    const to = CN[base];
    await imeCommit(code, vk, { base, to });
    await sleep(90);
    const s = await snap();
    const ok = s.delivered.length === 1 && s.delivered[0] === to && s.ta === "";
    okAll = okAll && ok;
    if (!ok) console.log(`      ❌ ${code}: delivered=${JSON.stringify(s.delivered)} ta=${JSON.stringify(s.ta)}`);
    seqCn.push(to);
    await reset();
    await focus();
  }
  for (const [code, vk, base] of PUNCT_SHIFT) {
    const to = CN[base];
    await imeCommit(code, vk, { base, to }, ["shift"]);
    await sleep(90);
    const s = await snap();
    const ok = s.delivered.length === 1 && s.delivered[0] === to && s.ta === "";
    okAll = okAll && ok;
    if (!ok) console.log(`      ❌ Shift+${code}: delivered=${JSON.stringify(s.delivered)} ta=${JSON.stringify(s.ta)}`);
    seqCn.push(to);
    await reset();
    await focus();
  }
  results.push({ id: "H T2 中文标点全集合（含 Shift）逐键单发+清空", ok: okAll });
  console.log(`${okAll ? "PASS" : "FAIL"}  H T2 中文标点全集合（含 Shift）逐键单发+清空`);
  console.log(`      全部期望字符: ${JSON.stringify(seqCn)}`);
}

// ---------- I. T3：英文标点键全集合（含 Shift），逐键断言 ASCII 单发 ----------
{
  await reset();
  await focus();
  let okAll = true;
  const gotAll = [];
  for (const [code, vk, base, out] of [...PUNCT, ...PUNCT_SHIFT]) {
    // 按位移关系判定：out 与 base 不同即带 Shift
    const useShift = out !== base;
    await enKey(code, vk, base, out, useShift ? ["shift"] : []);
    await sleep(90);
    const s = await snap();
    const ok = s.delivered.length === 1 && s.delivered[0] === out && s.ta === "";
    okAll = okAll && ok;
    if (!ok) console.log(`      ❌ ${useShift ? "Shift+" : ""}${code}: delivered=${JSON.stringify(s.delivered)} ta=${JSON.stringify(s.ta)}`);
    gotAll.push(s.delivered.join(""));
    await reset();
    await focus();
  }
  results.push({ id: "I T3 英文标点全集合（含 Shift）ASCII 单发", ok: okAll });
  console.log(`${okAll ? "PASS" : "FAIL"}  I T3 英文标点全集合（含 Shift）ASCII 单发`);
  console.log(`      逐键实际发出: ${JSON.stringify(gotAll.join(""))}`);
}

// ---------- J. T4：回归电池 ----------
{
  const items = [
    { id: "J01 字母 a", down: { code: "KeyA", key: "a", vk: 65, text: "a" }, expect: ["a"] },
    { id: "J02 Shift+a", down: { code: "KeyA", key: "A", vk: 65, mods: ["shift"], text: "A", unmodifiedText: "a" }, expect: ["A"] },
    { id: "J03 数字 1", down: { code: "Digit1", key: "1", vk: 49, text: "1" }, expect: ["1"] },
    { id: "J04 空格", down: { code: "Space", key: " ", vk: 32, text: " " }, expect: [" "] },
    { id: "J05 回车", down: { code: "Enter", key: "Enter", vk: 13, text: "\r" }, expect: ["\r"] },
    { id: "J06 Shift+回车(Ctrl+J 重放)", down: { code: "Enter", key: "Enter", vk: 13, mods: ["shift"], text: "\r" }, expect: ["\n"] },
    { id: "J07 Ctrl+回车(Ctrl+J 重放)", down: { code: "Enter", key: "Enter", vk: 13, mods: ["ctrl"], text: "\r" }, expect: ["\n"] },
    { id: "J08 Tab", down: { code: "Tab", key: "Tab", vk: 9, text: "\t" }, expect: ["\t"] },
    { id: "J09 Backspace", down: { code: "Backspace", key: "Backspace", vk: 8 }, expect: ["\x7f"] },
    { id: "J10 Delete", down: { code: "Delete", key: "Delete", vk: 46 }, expect: ["\x1b[3~"] },
    { id: "J11 ↑", down: { code: "ArrowUp", key: "ArrowUp", vk: 38 }, expect: ["\x1b[A"] },
    { id: "J12 ↓", down: { code: "ArrowDown", key: "ArrowDown", vk: 40 }, expect: ["\x1b[B"] },
    { id: "J13 ←", down: { code: "ArrowLeft", key: "ArrowLeft", vk: 37 }, expect: ["\x1b[D"] },
    { id: "J14 →", down: { code: "ArrowRight", key: "ArrowRight", vk: 39 }, expect: ["\x1b[C"] },
    { id: "J15 Home", down: { code: "Home", key: "Home", vk: 36 }, expect: ["\x1b[H"] },
    { id: "J16 End", down: { code: "End", key: "End", vk: 35 }, expect: ["\x1b[F"] },
    { id: "J17 PgUp（本版 xterm 发字节 \\x1b[5~）", down: { code: "PageUp", key: "PageUp", vk: 33 }, expect: ["\x1b[5~"] },
    { id: "J18 PgDn（本版 xterm 发字节 \\x1b[6~）", down: { code: "PageDown", key: "PageDown", vk: 34 }, expect: ["\x1b[6~"] },
    { id: "J19 Ctrl+a", down: { code: "KeyA", key: "a", vk: 65, mods: ["ctrl"] }, expect: ["\x01"] },
    { id: "J20 Alt+b（Mac 三级移位 → keypress 交付）", down: { code: "KeyB", key: "b", vk: 66, mods: ["alt"], text: "b" }, expect: ["b"] },
    { id: "J21 Cmd+a（基线行为）", down: { code: "KeyA", key: "a", vk: 65, mods: ["meta"] }, expect: [] },
    { id: "J22 Ctrl+C 无选区 → ^C", down: { code: "KeyC", key: "c", vk: 67, mods: ["ctrl"] }, expect: ["\x03"], pre: `window.__api.term.clearSelection(); true` },
  ];
  for (const it of items) {
    await reset();
    await focus();
    if (it.pre) await evalJs(it.pre);
    await keyDown(it.down);
    await keyUp(it.down);
    await sleep(it.id.includes("回车") ? 320 : 160);
    const s = await snap();
    const expect = it.expect ?? s.delivered; // null = 记录基线
    expectEq(it.id, s.delivered, expect, { taEmpty: false, ta: s.ta });
  }
  // J23 Ctrl+C 复制选区：有选区 → 拦截，不发 ^C，闪「已复制」
  await reset();
  await focus();
  await evalJs(`window.__api.term.selectAll(); true`);
  await keyDown({ code: "KeyC", key: "c", vk: 67, mods: ["ctrl"] });
  await keyUp({ code: "KeyC", key: "c", vk: 67, mods: ["ctrl"] });
  await sleep(200);
  {
    const s = await snap();
    const badge = await evalJs(`!!document.querySelector('.omeety-copied-badge.show')`);
    expectEq("J23 Ctrl+C 有选区 → 复制不发 ^C", s.delivered, [], {
      ta: s.ta,
      checks: [{ name: "已复制 badge 显示", ok: badge === true }],
    });
    await evalJs(`window.__api.term.clearSelection(); true`);
  }
  // J24 Ctrl+F 搜索条
  await reset();
  await focus();
  await keyDown({ code: "KeyF", key: "f", vk: 70, mods: ["ctrl"] });
  await keyUp({ code: "KeyF", key: "f", vk: 70, mods: ["ctrl"] });
  await sleep(160);
  {
    const s = await snap();
    const shown = await evalJs(`document.querySelector('.omeety-search').hidden === false`);
    expectEq("J24 Ctrl+F 打开搜索条", s.delivered, [], {
      ta: s.ta,
      checks: [{ name: "搜索条显示", ok: shown === true }],
    });
    await evalJs(`
      const inp = document.querySelector('.omeety-search input');
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      true`);
    await sleep(100);
    const hiddenAgain = await evalJs(`document.querySelector('.omeety-search').hidden === true`);
    if (!hiddenAgain) console.log("      ❌ Esc 未关闭搜索条");
    else console.log("      ✓ Esc 关闭搜索条");
  }
  // J25 Ctrl+V 粘贴（无头环境无剪贴板权限 → 读到空串 → 不发，基线一致）
  await reset();
  await focus();
  await keyDown({ code: "KeyV", key: "v", vk: 86, mods: ["ctrl"] });
  await keyUp({ code: "KeyV", key: "v", vk: 86, mods: ["ctrl"] });
  await sleep(300);
  {
    const s = await snap();
    expectEq("J25 Ctrl+V 粘贴（无头读不到剪贴板 → 不发）", s.delivered, [], { ta: s.ta });
  }
  // J26 Cmd+V
  await reset();
  await focus();
  await keyDown({ code: "KeyV", key: "v", vk: 86, mods: ["meta"] });
  await keyUp({ code: "KeyV", key: "v", vk: 86, mods: ["meta"] });
  await sleep(300);
  {
    const s = await snap();
    expectEq("J26 Cmd+V 粘贴（同上）", s.delivered, [], { ta: s.ta });
  }
  // J27 Ctrl+Shift+C（复制快捷键，无选区 → 不发）
  await reset();
  await focus();
  await keyDown({ code: "KeyC", key: "c", vk: 67, mods: ["ctrl", "shift"] });
  await keyUp({ code: "KeyC", key: "c", vk: 67, mods: ["ctrl", "shift"] });
  await sleep(160);
  {
    const s = await snap();
    expectEq("J27 Ctrl+Shift+C（无选区 → 不发）", s.delivered, [], { ta: s.ta });
  }
  // J28 Ctrl+Shift+A 全选
  await reset();
  await focus();
  await keyDown({ code: "KeyA", key: "a", vk: 65, mods: ["ctrl", "shift"] });
  await keyUp({ code: "KeyA", key: "a", vk: 65, mods: ["ctrl", "shift"] });
  await sleep(160);
  {
    const s = await snap();
    const sel = await evalJs(`window.__api.term.hasSelection() === true`);
    expectEq("J28 Ctrl+Shift+A 全选", s.delivered, [], {
      ta: s.ta,
      checks: [{ name: "hasSelection()", ok: sel === true }],
    });
    await evalJs(`window.__api.term.clearSelection(); true`);
  }
  // J29 Ctrl+Alt+T（sidepanel tab 快捷键 → 拦截不发）
  await reset();
  await focus();
  await keyDown({ code: "KeyT", key: "t", vk: 84, mods: ["ctrl", "alt"] });
  await keyUp({ code: "KeyT", key: "t", vk: 84, mods: ["ctrl", "alt"] });
  await sleep(160);
  {
    const s = await snap();
    expectEq("J29 Ctrl+Alt+T 拦截", s.delivered, [], { ta: s.ta });
  }
}

// ---------- E. 组合中途 Esc（取消组合，无 insertText） ----------
{
  await reset();
  await focus();
  await evalJs(`
    window.__imeKeydown229('KeyN');
    window.__imeStart();
    window.__imeUpdate('n');
    window.__imeCancel();
    window.__imeKeyup229('KeyN');
    true`);
  await sleep(300);
  const s = await snap();
  expectEq("E 组合取消不发送", s.delivered, [], { ta: s.ta });
}

// ---------- D. IME 直接转换连续两键（、和，）（229 序） ----------
{
  await reset();
  await focus();
  for (const ch of ["、", "，"]) {
    await keyDown({ raw: true, code: "Backslash", vk: 229, key: "Process" });
    await cdp("Input.insertText", { text: ch });
    await keyUp({ code: "Backslash", vk: 229, key: "Process" });
    await sleep(80);
  }
  await sleep(200);
  const s = await snap();
  expectEq("D 连续两个直接转换标点", s.delivered, ["、", "，"], { taEmpty: true, ta: s.ta });
}

// ---------- F/K. T6：punctCompat 对 T1/T2 发出的字符仍生效 ----------
{
  // K1: punctCompat 开 + 220 序直接转换“ → 应转成 ASCII "
  await reset();
  await focus();
  await evalJs(`window.__api.setPunctCompat(true); true`);
  await imeCommit("Quote", 222, { base: "'", to: "“" }, ["shift"]);
  await sleep(200);
  {
    const s = await snap();
    expectEq("K1 punctCompat+中文Shift+' →「“」转 ASCII\"", s.delivered, ['"'], { taEmpty: true, ta: s.ta });
  }
  // K2: punctCompat 开 + 220 序中文单引号‘ → 转 ASCII '
  await reset();
  await focus();
  await imeCommit("Quote", 222, { base: "'", to: "‘" });
  await sleep(200);
  {
    const s = await snap();
    expectEq("K2 punctCompat+中文' →「‘」转 ASCII '", s.delivered, ["'"], { taEmpty: true, ta: s.ta });
  }
  // K3: punctCompat 开 + 顿号「、」（不在映射表 → 原样透传，恰好一次）
  await reset();
  await focus();
  await imeCommit("Backslash", 220, { base: "\\", to: "、" });
  await sleep(200);
  {
    const s = await snap();
    expectEq("K3 punctCompat+顿号（无映射 → 原样单发）", s.delivered, ["、"], { taEmpty: true, ta: s.ta });
  }
  // K4: punctCompat 关 + “ → 原样
  await reset();
  await focus();
  await evalJs(`window.__api.setPunctCompat(false); true`);
  await imeCommit("Quote", 222, { base: "'", to: "“" }, ["shift"]);
  await sleep(200);
  {
    const s = await snap();
    expectEq("K4 punctCompat 关 +「“」原样单发", s.delivered, ["“"], { taEmpty: true, ta: s.ta });
  }
}

// ---------- H2. T7 延伸：英文直打标点（keypress 路径）后 textarea 也必须为空 ----------
{
  await reset();
  await focus();
  await enKey("Quote", 222, "'", '"', ["shift"]);
  await enKey("Backslash", 220, "\\", "\\");
  await sleep(200);
  const s = await snap();
  expectEq("H2 英文标点 keypress 交付后 textarea 清空", s.delivered, ['"', "\\"], { taEmpty: true, ta: s.ta });
  // 再打拼音组合，验证无残留泄漏（组合提交后 ta 留「你好」是 xterm 原行为，不断言清空）
  await pinyinCommit();
  const s2 = await snap();
  expectEq("H2b 英文标点后拼音组合无泄漏", s2.delivered, ['"', "\\", "你好"], { ta: s2.ta });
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
