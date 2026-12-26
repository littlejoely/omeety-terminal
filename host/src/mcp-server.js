// MCP HTTP 服务：Streamable HTTP /mcp（当前 agent）+ legacy SSE /sse（兼容旧客户端）。
import express from "express"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { TOOLS } from "./tools.meta.js"
import { relayCall } from "./relay.js"
import { log } from "./log.js"
import { DownloadManager } from "./download-manager.js"
import { BrowserCore } from "./browser-core/index.js"

function safeStr(v) {
  try {
    return typeof v === "string" ? v : JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export function makeToolContent(result) {
  const images = []
  const visit = (value) => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== "object") return value
    const copy = {}
    for (const [key, child] of Object.entries(value)) {
      if (key === "dataUrl" && typeof child === "string") {
        const match = child.match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i)
        if (match) {
          images.push({ type: "image", mimeType: match[1], data: match[2] })
          copy[key] = `[returned as MCP image content #${images.length}]`
          continue
        }
      }
      copy[key] = visit(child)
    }
    return copy
  }
  const textResult = visit(result)
  return [{ type: "text", text: safeStr(textResult) }, ...images]
}

function makeServer(nmSend, downloadManager, browserCore) {
  const server = new Server({ name: "omeety-terminal", version: "1.0.0" }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params
    try {
      if (downloadManager.isDownloadTool(name)) {
        const result = await downloadManager.handleTool(name, args || {})
        return { content: makeToolContent(result) }
      }
      const r = await browserCore.call(name, args || {})
      return r.ok
        ? { content: makeToolContent(r.result) }
        : { isError: true, content: [{ type: "text", text: String(r.error) }] }
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: String(error?.message || error) }] }
    }
  })
  return server
}

export function startMcpHttp({ port, nmSend }) {
  const app = express()
  app.use(express.json({ limit: "10mb" }))

  const downloadManager = new DownloadManager({
    confirm: async ({ message, detail }) => {
      // 侧栏确认自身 60 秒超时；给 native 往返留出余量，避免边界上先报 relay timeout。
      const response = await relayCall(nmSend, "omeety_request_user_confirmation", { message, detail }, 65000)
      return Boolean(response.ok && response.result?.approved)
    },
  })
  const browserCore = new BrowserCore({
    dispatch: (name, args) => relayCall(nmSend, name, args),
  })
  let resumedDownloads = false

  const sessions = new Map() // sessionId -> { transport, server }

  // Stateless Streamable HTTP：URL 型 Codex MCP 配置会向同一地址 POST initialize/tools 请求。
  // 每个请求使用独立 server/transport，不需要维护 session，也不会和 legacy SSE 会话串线。
  app.post("/mcp", async (req, res) => {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    const server = makeServer(nmSend, downloadManager, browserCore)
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      try { transport.close() } catch { /* ignore */ }
      try { server.close() } catch { /* ignore */ }
    }
    res.once("finish", close)
    res.once("close", close)
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch (e) {
      log("mcp streamable http error", e?.stack || String(e))
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: String(e?.message || e) },
          id: null,
        })
      }
    }
  })

  // MCP 规范（Streamable HTTP）：服务器对 GET /mcp（客户端探测 SSE stream）和 DELETE /mcp
  //（客户端结束 session）MUST 返回 405 Method Not Allowed + Allow: POST。
  // 不能让 Express 默认回 404——否则客户端（Kimi Code / Claude Code 等）会在 initialize 之前
  // 把 404 当"端点无效"而放弃握手，MCP 工具永不挂载、且日志无痕。stateless 模式不提供
  // stream/session，故统一回 405，让客户端退回纯 POST 模式正常握手。
  app.get("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").end()
  })
  app.delete("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").end()
  })

  app.get("/sse", async (_req, res) => {
    const transport = new SSEServerTransport("/messages", res)
    const server = makeServer(nmSend, downloadManager, browserCore)
    sessions.set(transport.sessionId, { transport, server })
    log("mcp /sse new session", transport.sessionId)
    res.on("close", () => {
      try {
        server.close()
      } catch {
        /* ignore */
      }
      sessions.delete(transport.sessionId)
    })
    try {
      await server.connect(transport)
    } catch (e) {
      log("mcp sse connect error", e?.stack || String(e))
    }
  })

  app.post("/messages", async (req, res) => {
    const sid = req.query.sessionId
    const s = sessions.get(sid)
    if (!s) {
      res.status(400).send("no session")
      return
    }
    try {
      await s.transport.handlePostMessage(req, res, req.body)
    } catch (e) {
      log("mcp post error", e?.stack || String(e))
      // handlePostMessage 抛错前可能没回响应 → 不兜底会让 agent 的 fetch 挂起到超时。
      if (!res.headersSent) {
        try { res.status(500).json({ error: String(e?.message || e) }) } catch { /* ignore */ }
      }
    }
  })

  // SW 回收窗口期：旧 host 可能还没退出（看门狗会在 25s 内让它退），此时绑端口会 EADDRINUSE。
  // 不能 exit（会连 PTY 一起杀，终端就废了）→ 过 2s 重试，直到旧 host 退掉抢到端口。PTY 始终活着。
  // 端口也可能被第三方长期占用（如 tailscaled 抓了本地口）→ 前 15 次（30s，盖住 25s 看门狗）守原端口，
  // 之后每 5 次偏移 +1 逃生，最多 +7；绑定成功按实际端口上报。
  const attemptPort = (n) => port + Math.max(0, Math.min(7, Math.ceil((n - 14) / 5)))
  function listenWithRetry(attempt = 0) {
    const tryPort = attemptPort(attempt)
    const server = app.listen(tryPort, "127.0.0.1", () => {
      log("mcp listening", tryPort, attempt > 0 ? "(retry#" + attempt + ")" : "")
      console.error(`[mcp] HTTP on http://127.0.0.1:${tryPort}/mcp (legacy SSE: /sse)`)
      // 只有真正抢到 MCP 端口的 host 才恢复任务。扩展热重载时新旧 host 会短暂并存，
      // 若在 listen 前恢复，两边会同时写同一批分块文件。
      if (!resumedDownloads) {
        resumedDownloads = true
        void downloadManager.resumeInterrupted().catch((error) => log("download resume failed", error?.stack || String(error)))
      }
    })
    server.on("error", (e) => {
      log("mcp listen ERROR", e?.code, "port=" + tryPort, "attempt=" + attempt)
      console.error(`[mcp] listen error: ${e.code} — ${e.message}`)
      if (e?.code === "EADDRINUSE" && attempt < 50) {
        setTimeout(() => listenWithRetry(attempt + 1), 2000)
      }
    })
  }
  listenWithRetry()
  return { downloadManager, browserCore }
}
