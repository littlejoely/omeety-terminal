// macOS Native Messaging Host 守护。
//
// Chrome 必须直接启动 manifest 里的 stdio 程序。若该程序是 Node，macOS 会把
// Node 及其动态原生模块归责给 Chrome，继而反复触发 App Data / Gatekeeper。
// 安装器因此只让 Chrome 启动系统 nc；nc 把原始 Native Messaging 字节流转发到
// 本 Unix socket。真正的 Node Host 由这个 launchd 进程创建，责任链与浏览器隔离。
import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const sourceDir = path.dirname(fileURLToPath(import.meta.url))
const hostDir = path.resolve(sourceDir, "..")
const bootstrap = process.env.OMEETY_HOSTD_BOOTSTRAP || path.join(sourceDir, "bootstrap.cjs")
const omeetyDir = path.join(os.homedir(), ".omeety")
const socketPath = process.env.OMEETY_HOSTD_SOCK || path.join(omeetyDir, "hostd.sock")
const logPath = process.env.OMEETY_HOSTD_LOG || path.join(omeetyDir, "hostd.log")
const maxConnections = Math.max(1, Number(process.env.OMEETY_HOSTD_MAX_CONNECTIONS) || 8)
const connections = new Set()

function log(...parts) {
  try {
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] pid=${process.pid} ${parts.join(" ")}\n`)
  } catch {
    /* 日志不能影响 Native Messaging */
  }
}

function cleanChildEnvironment() {
  const env = { ...process.env, TERM_PROGRAM: "Omeety" }
  for (const key of [
    "__CFBundleIdentifier",
    "CFBundleIdentifier",
    "XPC_SERVICE_NAME",
    "XPC_FLAGS",
    "COMMAND_MODE",
    "SECURITYSESSIONID",
    "MACH_PORT_RENDEZVOUS_PEER_VALDATION",
    "CHROME_CRASHPAD_PIPE_NAME",
  ]) delete env[key]
  return env
}

function closeConnection(state, signal = "SIGTERM") {
  if (state.closed) return
  state.closed = true
  connections.delete(state)
  try { state.socket.unpipe(state.child.stdin) } catch { /* already closed */ }
  try { state.child.stdout.unpipe(state.socket) } catch { /* already closed */ }
  try { state.child.stdin.end() } catch { /* already closed */ }
  if (state.child.exitCode === null && !state.child.signalCode) {
    try { state.child.kill(signal) } catch { /* already exited */ }
  }
  try { state.socket.destroy() } catch { /* already closed */ }
  log("connection closed", `child=${state.child.pid || "--"}`, `live=${connections.size}`)
}

function accept(socket) {
  if (connections.size >= maxConnections) {
    log("connection rejected", "limit reached")
    socket.destroy()
    return
  }

  const child = spawn(process.execPath, [bootstrap], {
    cwd: hostDir,
    env: cleanChildEnvironment(),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  const state = { socket, child, closed: false }
  connections.add(state)
  socket.setNoDelay(true)
  socket.pipe(child.stdin)
  child.stdout.pipe(socket)
  child.stderr.on("data", (chunk) => log("host stderr", String(chunk).trim().slice(0, 2000)))
  child.stdin.on("error", () => closeConnection(state))
  child.stdout.on("error", () => closeConnection(state))
  child.on("error", (error) => {
    log("host spawn failed", error?.stack || String(error))
    closeConnection(state)
  })
  child.on("exit", (code, signal) => {
    log("host exit", `child=${child.pid || "--"}`, `code=${code}`, `signal=${signal || "--"}`)
    closeConnection(state)
  })
  socket.on("error", () => closeConnection(state))
  socket.on("close", () => closeConnection(state))
  log("connection open", `child=${child.pid || "--"}`, `live=${connections.size}`)
}

function shutdown(code = 0) {
  for (const state of [...connections]) closeConnection(state, "SIGTERM")
  try { server.close() } catch { /* already closed */ }
  try { fs.unlinkSync(socketPath) } catch { /* absent */ }
  log("exit", code)
  process.exit(code)
}

fs.mkdirSync(omeetyDir, { recursive: true, mode: 0o700 })
try { fs.chmodSync(omeetyDir, 0o700) } catch { /* best effort */ }
try { fs.unlinkSync(socketPath) } catch { /* stale socket absent */ }

const server = net.createServer(accept)
server.listen(socketPath, () => {
  try { fs.chmodSync(socketPath, 0o600) } catch { /* best effort */ }
  log("listening", socketPath)
})
server.on("error", (error) => {
  log("server error", error?.stack || String(error))
  shutdown(1)
})

process.on("SIGTERM", () => shutdown(0))
process.on("SIGINT", () => shutdown(0))
process.on("uncaughtException", (error) => {
  log("UNCAUGHT", error?.stack || String(error))
  shutdown(1)
})
process.on("unhandledRejection", (error) => log("UNHANDLED", error?.stack || String(error)))
