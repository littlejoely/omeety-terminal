import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"

const root = await mkdtemp(path.join(os.tmpdir(), "omeety-hostd-test-"))
const socketPath = path.join(root, "hostd.sock")
const logPath = path.join(root, "hostd.log")
const envPath = path.join(root, "child-env.json")
const fixture = path.join(root, "echo-host.cjs")
await writeFile(fixture, `
const fs = require("node:fs")
fs.writeFileSync(process.env.OMEETY_HOSTD_TEST_ENV_FILE, JSON.stringify({
  bundle: process.env.__CFBundleIdentifier || null,
  xpc: process.env.XPC_SERVICE_NAME || null,
  crashpad: process.env.CHROME_CRASHPAD_PIPE_NAME || null,
  term: process.env.TERM_PROGRAM || null,
}))
process.stdin.pipe(process.stdout)
`)

const daemon = spawn(process.execPath, [new URL("../host/src/hostd.js", import.meta.url).pathname], {
  stdio: "ignore",
  env: {
    ...process.env,
    OMEETY_HOSTD_SOCK: socketPath,
    OMEETY_HOSTD_LOG: logPath,
    OMEETY_HOSTD_BOOTSTRAP: fixture,
    OMEETY_HOSTD_TEST_ENV_FILE: envPath,
    __CFBundleIdentifier: "com.google.Chrome",
    XPC_SERVICE_NAME: "application.com.google.Chrome.test",
    CHROME_CRASHPAD_PIPE_NAME: "test-pipe",
  },
})

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await delay(50)
  }
  return false
}

test.after(async () => {
  daemon.kill("SIGTERM")
  await rm(root, { recursive: true, force: true })
})

test("hostd proxies the byte-exact Native Messaging stream through a clean child", async () => {
  assert.ok(await waitFor(() => stat(socketPath).then(() => true, () => false)), "hostd socket should become ready")
  const socket = net.connect(socketPath)
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve)
    socket.once("error", reject)
  })

  const body = Buffer.from(JSON.stringify({ type: "ping", marker: "字节流" }), "utf8")
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length)
  const expected = Buffer.concat([header, body])
  const chunks = []
  socket.on("data", (chunk) => chunks.push(chunk))
  socket.write(expected)
  assert.ok(await waitFor(() => Buffer.concat(chunks).length >= expected.length), "proxy should echo a complete frame")
  assert.deepEqual(Buffer.concat(chunks).subarray(0, expected.length), expected)

  assert.ok(await waitFor(() => stat(envPath).then(() => true, () => false)), "child should report its environment")
  const childEnv = JSON.parse(await readFile(envPath, "utf8"))
  assert.deepEqual(childEnv, { bundle: null, xpc: null, crashpad: null, term: "Omeety" })
  socket.end()
})
