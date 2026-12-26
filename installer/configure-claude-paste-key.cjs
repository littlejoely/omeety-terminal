// 把 Claude Code 的贴图动作 chat:imagePaste 绑到 Ctrl+V（写入 ~/.claude/keybindings.json）。
// 为什么只绑 Ctrl+V：原生 Windows 上 Claude Code 的贴图默认只认 Alt+V，而 omeety 的终端
// 里 ConPTY 只把 0x16 解析成 Ctrl+V，「ESC + 字母」不会带 Alt 传进去——Alt+V 在 omeety
// 里根本送不到程序，所以必须给 Ctrl+V 也绑一份（omeety 发的正是 0x16）。
// 由 configure-agents.cjs 在 Windows 上调用（install）；也可直接运行：
//   node configure-claude-paste-key.cjs [--uninstall] [--force]
// 规矩：绝不打印文件内容；解析失败只给一句自己的提示；改前备份、临时文件 + rename 原子写。
const fs = require("fs")
const path = require("path")
const os = require("os")

const ACTION = "chat:imagePaste"

function ts() {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, "0")
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}
function safeHome(home) {
  return home || process.env.OMEETY_HOME || os.homedir()
}
function chmodQuiet(p, mode) {
  try {
    fs.chmodSync(p, mode)
  } catch {
    /* Windows 上部分权限位不可改，忽略 */
  }
}
function backupOf(target) {
  const bak = `${target}.bak-omeety-${ts()}`
  fs.copyFileSync(target, bak)
  chmodQuiet(bak, 0o600)
  return bak
}
// 临时文件 + rename 原子替换；临时文件从创建那一刻起就是 600；非 Windows 保留原文件权限。
function atomicWrite(target, text, originalMode) {
  const tmp = `${target}.tmp-omeety-${ts()}`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  chmodQuiet(tmp, 0o600)
  fs.renameSync(tmp, target)
  if (process.platform !== "win32" && originalMode) chmodQuiet(target, originalMode)
}
// 目标状态：bindings 数组里 context === "Chat" 的块，bindings["ctrl+v"] === "chat:imagePaste"
function freshDoc() {
  return {
    $schema: "https://www.schemastore.org/claude-code-keybindings.json",
    $docs: "https://code.claude.com/docs/en/keybindings",
    bindings: [{ context: "Chat", bindings: { "ctrl+v": ACTION } }],
  }
}
function skip(reason, extra = {}) {
  return { ok: true, changed: false, skipped: true, reason, backup: null, ...extra }
}
function findChatBlock(doc) {
  const list = Array.isArray(doc.bindings) ? doc.bindings : []
  return list.find((b) => b && typeof b === "object" && b.context === "Chat") || null
}

// 读取 + 校验。返回 { doc, text, mode } 或 { error: 中文原因 }（不改动、不打印原始报错）。
function loadDoc(file) {
  let text
  try {
    text = fs.readFileSync(file, "utf8")
  } catch {
    return { error: "keybindings.json 读不到，跳过（不改动）" }
  }
  let doc
  try {
    doc = JSON.parse(text)
  } catch {
    return { error: "keybindings.json 不是合法 JSON，跳过（不改动）" }
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { error: "keybindings.json 顶层不是 JSON 对象，跳过（不改动）" }
  }
  if (doc.bindings !== undefined && !Array.isArray(doc.bindings)) {
    return { error: "keybindings.json 的 bindings 不是数组，跳过（不改动）" }
  }
  let mode = null
  try {
    mode = fs.statSync(file).mode & 0o777
  } catch {
    /* ignore */
  }
  return { doc, text, mode }
}

// 达到「Chat 块 ctrl+v → chat:imagePaste」。返回结果对象：
// { ok, changed, skipped, reason?, backup?, path }
function install({ home, force } = {}) {
  const dir = path.join(safeHome(home), ".claude")
  const file = path.join(dir, "keybindings.json")
  if (!fs.existsSync(file)) {
    if (!fs.existsSync(dir)) {
      return skip(`未检测到 Claude Code（${dir} 不存在），不创建任何文件`, { path: file })
    }
    // 没有 keybindings.json 但 .claude 在：按官方格式新建一个只含这一条的文件
    atomicWrite(file, JSON.stringify(freshDoc(), null, 2) + "\n", 0o600)
    return { ok: true, changed: true, skipped: false, reason: "已新建 keybindings.json", backup: null, path: file }
  }
  const loaded = loadDoc(file)
  if (loaded.error) return skip(loaded.error, { path: file })
  const { doc, text, mode } = loaded
  if (!Array.isArray(doc.bindings)) doc.bindings = []
  let block = findChatBlock(doc)
  if (!block) {
    block = { context: "Chat", bindings: {} }
    doc.bindings.push(block)
  }
  if (!block.bindings || typeof block.bindings !== "object" || Array.isArray(block.bindings)) {
    return skip("Chat 块的 bindings 不是对象，跳过（不改动）", { path: file })
  }
  const cur = block.bindings["ctrl+v"]
  if (cur === ACTION) {
    return { ok: true, changed: false, skipped: false, reason: "ctrl+v 已绑定 chat:imagePaste，无需改动", backup: null, path: file }
  }
  if (cur !== undefined && !force) {
    return skip("ctrl+v 已绑定其它动作，默认不覆盖（确认覆盖请设 OMEETY_CLAUDE_PASTE_KEY_FORCE=1 或运行时加 --force）", { path: file })
  }
  const backup = backupOf(file)
  block.bindings["ctrl+v"] = ACTION
  atomicWrite(file, JSON.stringify(doc, null, 2) + "\n", mode)
  return { ok: true, changed: true, skipped: false, backup, path: file }
}

// 反安装：仅当 Chat 块 ctrl+v 的值正好是 chat:imagePaste 时移除该键；其它情况一律不动。
function uninstall({ home } = {}) {
  const file = path.join(safeHome(home), ".claude", "keybindings.json")
  if (!fs.existsSync(file)) {
    return skip("keybindings.json 不存在，无需还原", { path: file })
  }
  const loaded = loadDoc(file)
  if (loaded.error) return skip(loaded.error, { path: file })
  const { doc, mode } = loaded
  const block = findChatBlock(doc)
  if (!block) return skip("没有 context 为 Chat 的块，无需还原", { path: file })
  if (!block.bindings || typeof block.bindings !== "object" || Array.isArray(block.bindings)) {
    return skip("Chat 块的 bindings 不是对象，跳过（不改动）", { path: file })
  }
  if (!("ctrl+v" in block.bindings)) {
    return { ok: true, changed: false, skipped: false, reason: "Chat 块没有 ctrl+v 绑定，无需移除", backup: null, path: file }
  }
  if (block.bindings["ctrl+v"] !== ACTION) {
    return skip("ctrl+v 绑定的不是 chat:imagePaste，不是本脚本写的，不改动", { path: file })
  }
  const backup = backupOf(file)
  delete block.bindings["ctrl+v"]
  atomicWrite(file, JSON.stringify(doc, null, 2) + "\n", mode)
  return { ok: true, changed: true, skipped: false, backup, path: file }
}

function printResult(prefix, r) {
  const line = r.changed ? `${prefix}: ok -> ${r.reason || "已完成"}` : `${prefix}: ${r.reason || "无改动"}`
  if (r.backup) console.log(`${line}（备份：${path.basename(r.backup)}）`)
  else console.log(line)
}

module.exports = { install, uninstall }

// 直接运行：node configure-claude-paste-key.cjs [--uninstall] [--force]
if (require.main === module) {
  const args = process.argv.slice(2)
  try {
    if (args.includes("--uninstall")) {
      printResult("claude-paste-key", uninstall({ home: safeHome() }))
    } else {
      printResult("claude-paste-key", install({ home: safeHome(), force: args.includes("--force") || process.env.OMEETY_CLAUDE_PASTE_KEY_FORCE === "1" }))
    }
  } catch {
    console.log("claude-paste-key: 设置失败（不影响其它配置）")
    process.exitCode = 1
  }
}
