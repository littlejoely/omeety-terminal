// 性能观察（只读不改）：无头 Chrome 里量终端的输出吞吐与输入延迟。
// 指标：
//   1) 纯文本大量输出：5MB / 64KB 分片 write，全部完成（末片回调）的耗时
//   2) TUI 重绘型输出（CUP 光标寻址密集，触发光标稳定器 pin 逻辑）：2MB 耗时
//   3) 输入延迟：keydown('a') 派发 → onData 交付（20 次取中位/最大）
//   4) JS 堆用量（performance.memory，近似值）
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = pathToFileURL(join(HERE, "ime-cdp.html")).href;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9300 + Math.floor(Math.random() * 60);
const TMPROOT = "/Users/openclaw/.claude/jobs/4d44713b/tmp/agents-20261226/E-omeety";
const userDir = mkdtempSync(join(TMPROOT, "perf-cdp-profile-"));

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userDir}`,
  "--headless=new", "--no-first-run", "--allow-file-access-from-files",
  "--enable-precise-memory-info",
  "--window-size=900,700", PAGE,
], { stdio: ["ignore", "ignore", "ignore"] });

let exited = false;
const cleanup = () => {
  if (exited) return;
  exited = true;
  try { chrome.kill("SIGKILL"); } catch { /* gone */ }
  try { rmSync(userDir, { recursive: true, force: true }); } catch { /* best effort */ }
};
process.on("exit", cleanup);
process.on("unhandledRejection", (e) => { console.error("[未处理拒绝]", e); cleanup(); process.exit(1); });
process.on("uncaughtException", (e) => { console.error("[未捕获]", e); cleanup(); process.exit(1); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = tabs.find((t) => t.type === "page" && t.url.startsWith("file:"));
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up */ }
    await sleep(250);
  }
  throw new Error("Chrome CDP 未就绪");
}

const ws = new WebSocket(await getWsUrl());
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
const evalPage = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "evaluate failed");
  return r.result.value;
};

for (let i = 0; i < 40; i++) {
  if ((await evalPage("window.__ready === true")) === true) break;
  await sleep(250);
}
await sleep(300);

// 注入写量工具：term.write 分片，返回全部完成的 Promise + 耗时
await evalPage(`
  window.__bench = async (chunkText, chunks) => {
    const t0 = performance.now();
    let done = 0;
    const all = new Promise((res) => {
      const step = () => {
        if (done >= chunks) { res(); return }
        window.__api.term.write(chunkText, step);
        done++;
      };
      step();
    });
    await all;
    return performance.now() - t0;
  };
  true`);

// 1) 纯文本 5MB：64KB × 80 片（模拟 claude 启动瀑布 / 高频工具输出）
const plainChunk = "x".repeat(64 * 1024);
const tPlain = await evalPage(`window.__bench(${JSON.stringify(plainChunk)}, 80)`);

// 2) 重绘型 2MB：每 200 字符一个 CUP（\x1b[10;20H），模拟 codex/claude TUI 刷新
const cupChunk = "\x1b[10;20H" + "y".repeat(200);
const chunks2 = Math.ceil(2 * 1024 * 1024 / 200);
const tCup = await evalPage(`window.__bench(${JSON.stringify(cupChunk)}, ${chunks2})`);

// 3) 输入延迟：keydown('a') → onData 交付（页面内同步计时），20 次
const lat = [];
for (let i = 0; i < 20; i++) {
  lat.push(await evalPage(`window.__keyA()`));
}
lat.sort((a, b) => a - b);

// 4) 堆用量
const heap = await evalPage(`performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null`);

// 滚动流畅度粗测：50MB/s 级输出下 rAF 是否还能跑（1 秒内 rAF 次数，空闲应 ≈60）
await evalPage(`window.__bench(${JSON.stringify(plainChunk)}, 1)`);
const rafIdle = await evalPage(`(async () => {
  let n = 0; let stop = false;
  const tick = () => { if (stop) return; n++; requestAnimationFrame(tick) };
  requestAnimationFrame(tick);
  await new Promise((r) => setTimeout(r, 1000));
  stop = true;
  return n;
})()`);

console.log("=== 性能观察（无头 Chrome，DOM 渲染器，无 GPU/WebGL）===");
console.log(`纯文本输出 5MB（64KB×80 片，合并 write）：${tPlain.toFixed(0)} ms（≈${(5 / (tPlain / 1000)).toFixed(1)} MB/s）`);
console.log(`重绘型输出 2MB（CUP 每 200 字符，×${chunks2} 片）：${tCup.toFixed(0)} ms（≈${(2 / (tCup / 1000)).toFixed(1)} MB/s）`);
console.log(`输入延迟 keydown→交付：中位 ${lat[10].toFixed(1)} ms / p95 ${lat[18].toFixed(1)} ms / 最大 ${lat[19].toFixed(1)} ms（20 次）`);
console.log(`空闲 rAF：${rafIdle} 次/秒`);
console.log(`JS 堆：used=${((heap?.used || 0) / 1048576).toFixed(1)} MB / total=${((heap?.total || 0) / 1048576).toFixed(1)} MB（5MB 输出压过后）`);

cleanup();
process.exit(0);
