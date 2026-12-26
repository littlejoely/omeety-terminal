// configure-claude-paste-key.cjs 回归电池：全部在假主目录（mkdtemp）下跑，
// 绝不读写真实的 ~/.claude / ~/.omeety。临时根可用 OMEETY_TEST_TMPROOT 覆盖
//（默认系统临时目录）。
// 覆盖：install 的每条规则（不存在/新建/非法 JSON/顶层非对象/bindings 非数组/无 Chat 块/
// Chat 块 bindings 非对象/缺 ctrl+v/已绑定/冲突不覆盖 + force）、uninstall 的各种情况、
// CLI 入口（--uninstall / --force）、以及在非 Windows 平台上跑 configure-agents.cjs
// 不会创建或改动 keybindings.json（预放标记串，断言输出里也不出现）。
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = dirname(HERE)
const BASE = process.env.OMEETY_TEST_TMPROOT || os.tmpdir()
mkdirSync(BASE, { recursive: true })
const require = createRequire(import.meta.url)
const { install, uninstall } = require(join(REPO, "installer", "configure-claude-paste-key.cjs"))

const CREATED_DOC = {
  $schema: "https://www.schemastore.org/claude-code-keybindings.json",
  $docs: "https://code.claude.com/docs/en/keybindings",
  bindings: [{ context: "Chat", bindings: { "ctrl+v": "chat:imagePaste" } }],
}

let homes = []
function makeHome() {
  const h = mkdtempSync(join(BASE, "paste-key-home-"))
  homes.push(h)
  return h
}
function kb(home) {
  return join(home, ".claude", "keybindings.json")
}
function readJson(home) {
  return JSON.parse(readFileSync(kb(home), "utf8"))
}
function chatOf(doc) {
  return doc.bindings.find((b) => b && b.context === "Chat")
}

test.after(() => {
  for (const h of homes) {
    try { rmSync(h, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

// ---------- install ----------

test("install: 文件和 .claude 目录都不存在 → 跳过且什么都不创建", () => {
  const home = makeHome()
  const r = install({ home })
  assert.equal(r.ok, true)
  assert.equal(r.changed, false)
  assert.equal(r.skipped, true)
  assert.match(r.reason, /未检测到 Claude Code/)
  assert.equal(existsSync(join(home, ".claude")), false, "不应创建 .claude 目录")
})

test("install: .claude 存在但文件不存在 → 按官方格式新建（权限 600、无备份）", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  const r = install({ home })
  assert.equal(r.changed, true)
  assert.equal(r.skipped, false)
  assert.equal(r.backup, null)
  const doc = readJson(home)
  assert.deepEqual(chatOf(doc).bindings, { "ctrl+v": "chat:imagePaste" })
  assert.equal(doc.$schema, CREATED_DOC.$schema)
  assert.equal(doc.$docs, CREATED_DOC.$docs)
  if (process.platform !== "win32") {
    assert.equal(statMode(kb(home)) & 0o777, 0o600, "新文件应为 600")
  }
})

test("install: 文件是非法 JSON → 跳过且原样保留", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), "{ This is not json !!\n")
  const before = readFileSync(kb(home), "utf8")
  const r = install({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /不是合法 JSON/)
  assert.equal(readFileSync(kb(home), "utf8"), before)
  assert.equal(readdirSync(join(home, ".claude")).length, 1, "不应产生备份或临时文件")
})

test("install: 顶层不是对象（数组）→ 跳过", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), '["bindings"]\n')
  const r = install({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /顶层不是 JSON 对象/)
  assert.equal(readFileSync(kb(home), "utf8"), '["bindings"]\n')
})

test("install: bindings 不是数组 → 跳过", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), '{"bindings": {"context": "Chat"}}\n')
  const r = install({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /bindings 不是数组/)
})

test("install: 没有 Chat 块 → 在数组末尾追加，其它块与键原样保留", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  const other = { context: "Input", bindings: { "ctrl+e": "chat:externalEditor" } }
  writeFileSync(kb(home), JSON.stringify({ $schema: "s", note: "keep", bindings: [other] }, null, 2))
  const r = install({ home })
  assert.equal(r.changed, true)
  const doc = readJson(home)
  assert.equal(doc.note, "keep")
  assert.equal(doc.$schema, "s")
  assert.equal(doc.bindings.length, 2)
  assert.deepEqual(doc.bindings[0], other)
  assert.deepEqual(chatOf(doc).bindings, { "ctrl+v": "chat:imagePaste" })
})

test("install: Chat 块的 bindings 不是对象 → 跳过", () => {
  for (const bad of [null, "oops"]) {
    const home = makeHome()
    mkdirSync(join(home, ".claude"))
    writeFileSync(kb(home), JSON.stringify({ bindings: [{ context: "Chat", bindings: bad }] }))
    const r = install({ home })
    assert.equal(r.skipped, true, `bindings=${JSON.stringify(bad)} 应跳过`)
    assert.match(r.reason, /Chat 块的 bindings 不是对象/)
  }
})

test("install: Chat 块缺 ctrl+v → 补上，块内其它键保留", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), JSON.stringify({ bindings: [{ context: "Chat", bindings: { "ctrl+s": null, "ctrl+e": "chat:externalEditor" } }] }))
  const r = install({ home })
  assert.equal(r.changed, true)
  const chat = chatOf(readJson(home))
  assert.equal(chat.bindings["ctrl+v"], "chat:imagePaste")
  assert.equal(chat.bindings["ctrl+s"], null)
  assert.equal(chat.bindings["ctrl+e"], "chat:externalEditor")
})

test("install: ctrl+v 已是 chat:imagePaste → 不改写文件（字节不变）", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  // 故意用紧凑格式：只要内容已达标，就绝不应该重排/重写
  writeFileSync(kb(home), '{"bindings":[{"context":"Chat","bindings":{"ctrl+v":"chat:imagePaste"}}]}')
  const before = readFileSync(kb(home), "utf8")
  const r = install({ home })
  assert.equal(r.changed, false)
  assert.equal(r.skipped, false)
  assert.match(r.reason, /无需改动/)
  assert.equal(readFileSync(kb(home), "utf8"), before, "不应重写文件")
})

test("install: ctrl+v 绑了其它动作 → 默认不覆盖；force 才覆盖", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), JSON.stringify({ bindings: [{ context: "Chat", bindings: { "ctrl+v": "chat:externalEditor" } }] }))
  const r = install({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /默认不覆盖/)
  assert.equal(readJson(home).bindings[0].bindings["ctrl+v"], "chat:externalEditor")

  const rf = install({ home, force: true })
  assert.equal(rf.changed, true)
  assert.ok(rf.backup, "覆盖前应有备份")
  assert.equal(chatOf(readJson(home)).bindings["ctrl+v"], "chat:imagePaste")
  const bak = JSON.parse(readFileSync(rf.backup, "utf8"))
  assert.equal(bak.bindings[0].bindings["ctrl+v"], "chat:externalEditor", "备份里是覆盖前的内容")
})

test("install: ctrl+v 是 null → 默认不覆盖；force 才覆盖", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), JSON.stringify({ bindings: [{ context: "Chat", bindings: { "ctrl+v": null } }] }))
  const r = install({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /默认不覆盖/)
  const rf = install({ home, force: true })
  assert.equal(rf.changed, true)
  assert.equal(chatOf(readJson(home)).bindings["ctrl+v"], "chat:imagePaste")
})

test("install: 原文件权限保留、临时文件不残留", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), '{"bindings":[]}')
  if (process.platform !== "win32") chmodSync(kb(home), 0o644)
  const r = install({ home, force: true })
  assert.equal(r.changed, true)
  if (process.platform !== "win32") {
    assert.equal(statMode(kb(home)) & 0o777, 0o644, "应保留原文件权限")
    assert.equal(statMode(r.backup) & 0o777, 0o600, "备份应为 600")
  }
  const names = readdirSync(join(home, ".claude")).filter((n) => n.includes("tmp-omeety"))
  assert.deepEqual(names, [], "不应残留临时文件")
})

// ---------- uninstall ----------

test("uninstall: ctrl+v 正好是 chat:imagePaste → 移除该键并备份", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), JSON.stringify({ note: "n", bindings: [{ context: "Chat", bindings: { "ctrl+v": "chat:imagePaste", "ctrl+e": "chat:externalEditor" } }] }))
  const r = uninstall({ home })
  assert.equal(r.changed, true)
  assert.ok(r.backup)
  const chat = chatOf(readJson(home))
  assert.equal("ctrl+v" in chat.bindings, false)
  assert.equal(chat.bindings["ctrl+e"], "chat:externalEditor")
  assert.equal(readJson(home).note, "n")
})

test("uninstall: ctrl+v 是别的动作 → 不动", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), '{"bindings":[{"context":"Chat","bindings":{"ctrl+v":"chat:externalEditor"}}]}')
  const before = readFileSync(kb(home), "utf8")
  const r = uninstall({ home })
  assert.equal(r.changed, false)
  assert.equal(r.skipped, true)
  assert.match(r.reason, /不是本脚本写的|不是 chat:imagePaste/)
  assert.equal(readFileSync(kb(home), "utf8"), before)
})

test("uninstall: Chat 块没有 ctrl+v → 不动、无备份", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), '{"bindings":[{"context":"Chat","bindings":{"ctrl+s":null}}]}')
  const r = uninstall({ home })
  assert.equal(r.changed, false)
  assert.equal(r.skipped, false)
  assert.match(r.reason, /无需移除/)
  assert.equal(r.backup, null)
})

test("uninstall: 没有 Chat 块 / 文件不存在 / 目录不存在 / 非法 JSON → 都不动", () => {
  let home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), '{"bindings":[{"context":"Input","bindings":{}}]}')
  let r = uninstall({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /没有 context 为 Chat 的块/)

  home = makeHome()
  mkdirSync(join(home, ".claude"))
  r = uninstall({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /不存在/)

  home = makeHome()
  r = uninstall({ home })
  assert.equal(r.skipped, true)

  home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), "not json")
  r = uninstall({ home })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /不是合法 JSON/)
  assert.equal(readFileSync(kb(home), "utf8"), "not json")
})

// ---------- CLI ----------

function runCli(args, home) {
  return spawnSync(process.execPath, [join(REPO, "installer", "configure-claude-paste-key.cjs"), ...args], {
    env: { ...process.env, OMEETY_HOME: home, HOME: home },
    encoding: "utf8",
  })
}

test("CLI: 无参数 = 安装（新建场景），输出为中文且不打印文件内容", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  const r = runCli([], home)
  assert.equal(r.status, 0, r.stderr || r.stdout)
  assert.equal(chatOf(readJson(home)).bindings["ctrl+v"], "chat:imagePaste")
  assert.match(r.stdout, /claude-paste-key/)
  assert.match(r.stdout, /已新建|已完成|绑定/)
  assert.doesNotMatch(r.stdout, /schemastore/)
})

test("CLI: --uninstall 移除；--force 覆盖冲突绑定", () => {
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  writeFileSync(kb(home), JSON.stringify({ bindings: [{ context: "Chat", bindings: { "ctrl+v": "chat:imagePaste" } }] }))
  let r = runCli(["--uninstall"], home)
  assert.equal(r.status, 0, r.stderr || r.stdout)
  assert.equal("ctrl+v" in chatOf(readJson(home)).bindings, false)

  const home2 = makeHome()
  mkdirSync(join(home2, ".claude"))
  writeFileSync(kb(home2), '{"bindings":[{"context":"Chat","bindings":{"ctrl+v":"chat:externalEditor"}}]}')
  let r2 = runCli([], home2)
  assert.equal(r2.status, 0)
  assert.equal(readJson(home2).bindings[0].bindings["ctrl+v"], "chat:externalEditor", "默认不覆盖")
  r2 = runCli(["--force"], home2)
  assert.equal(r2.status, 0, r2.stderr || r2.stdout)
  assert.equal(chatOf(readJson(home2)).bindings["ctrl+v"], "chat:imagePaste")
})

test("CLI: .claude 不存在 → 退出码 0、只提示跳过、不创建", () => {
  const home = makeHome()
  const r = runCli([], home)
  assert.equal(r.status, 0)
  assert.equal(existsSync(join(home, ".claude")), false)
  assert.match(r.stdout, /未检测到 Claude Code/)
})

test("configure-agents.cjs 在非 Windows 平台不创建也不改动 keybindings.json", () => {
  if (process.platform === "win32") return // 此断言只对非 Windows 有意义
  const home = makeHome()
  mkdirSync(join(home, ".claude"))
  const marker = "__OMEETY_PASTE_KEY_MARKER_DO_NOT_TOUCH__"
  writeFileSync(kb(home), JSON.stringify({ note: marker, bindings: [{ context: "Chat", bindings: { "ctrl+v": marker } }] }))
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: {} }))
  const r = spawnSync(process.execPath, [join(REPO, "installer", "configure-agents.cjs"), "http://127.0.0.1:1/mcp"], {
    env: { ...process.env, OMEETY_HOME: home, HOME: home },
    encoding: "utf8",
  })
  assert.equal(r.status, 0, r.stderr || r.stdout)
  const before = JSON.parse(readFileSync(kb(home), "utf8"))
  assert.equal(before.bindings[0].bindings["ctrl+v"], marker, "keybindings.json 不应被改动")
  assert.equal(before.note, marker)
  const out = (r.stdout || "") + (r.stderr || "")
  assert.ok(!out.includes(marker), "所有输出里都不应出现标记串")
  assert.match(out, /claude:/, "configure-agents 应照常完成 MCP 配置")
  assert.ok(!out.includes("claude-paste-key"), "非 Windows 上不应出现贴图键配置输出")
})

function statMode(p) {
  return require("node:fs").statSync(p).mode
}
