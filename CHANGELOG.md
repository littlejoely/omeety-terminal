# Changelog / 更新日志

All notable public changes to Omeety Terminal are recorded here.

Omeety Terminal 的重要公开变更记录在此处。

## [Unreleased]

### Added / 新增

- Paste keys now pass clipboard images through to the running program: when the clipboard holds only an image (no `text/plain`), Ctrl+V / Cmd+V / Ctrl+Shift+V / Shift+Insert send a single `0x16` (`^V`) to the PTY so programs like Claude Code can read and paste the image themselves. Text, empty clipboard, and any clipboard-read failure all fall back to the existing text-paste path unchanged. Per-tab toggle「Cmd+V 粘贴剪贴板图片」in the tab context menu, on by default; regression battery in `_test/paste-image-cdp.mjs` (21 checks, incl. byte-for-byte comparisons against the pre-change build).
- 粘贴键现在能把剪贴板图片直通给运行中的程序：剪贴板里只有图片（没有 `text/plain`）时，Ctrl+V / Cmd+V / Ctrl+Shift+V / Shift+Insert 改为向 PTY 发一个 `0x16`（`^V`），由 Claude Code 这类程序自己去读系统剪贴板贴图。有文字、空剪贴板、读剪贴板失败一律静默退回原有文字粘贴路径，行为逐字节不变。tab 右键菜单新增 per-tab 开关「Cmd+V 粘贴剪贴板图片」，默认开；回归测试在 `_test/paste-image-cdp.mjs`（21 项，含与改动前构建的逐字节对比）。
- The Windows installer now also binds Claude Code's image-paste action (`chat:imagePaste`) to `ctrl+v` in `~/.claude/keybindings.json` via a standalone `installer/configure-claude-paste-key.cjs` (called from `configure-agents.cjs`, Windows only): native Windows Claude Code defaults that action to Alt+V, and Alt+V never reaches the program through omeety's ConPTY input (only Ctrl+V's `0x16` does). The script backs up before writing, replaces atomically, preserves every other key, never overwrites an existing `ctrl+v` binding unless `OMEETY_CLAUDE_PASTE_KEY_FORCE=1`, never prints file contents, and can be reverted with `node installer/configure-claude-paste-key.cjs --uninstall`.
- Windows 安装器现在会顺带把 Claude Code 的贴图动作（`chat:imagePaste`）绑到 `ctrl+v`（独立脚本 `installer/configure-claude-paste-key.cjs`，由 `configure-agents.cjs` 仅在 Windows 上调用）：原生 Windows 上这个动作默认只认 Alt+V，而 Alt+V 在 omeety 的 ConPTY 输入里根本传不到程序（能传进去的只有 Ctrl+V 的 `0x16`）。脚本写 `~/.claude/keybindings.json` 前先备份、原子替换、其余键原样保留；`ctrl+v` 已绑其它动作时默认不覆盖（确认覆盖设 `OMEETY_CLAUDE_PASTE_KEY_FORCE=1`）；绝不打印文件内容；撤销运行 `node installer/configure-claude-paste-key.cjs --uninstall`。
- Right-click paste (no selection) now goes through the same routing as the paste keys: an image-only clipboard sends the single `^V` when the toggle is on, otherwise text pastes as before. The toggle (and its tooltip / status toast) now shows the platform key — Cmd+V on Mac, Ctrl+V everywhere else.
- 右键粘贴（无选中）现在与粘贴键走同一套分流：开关开启且剪贴板只有图片时发那一个 `^V`，其余照旧贴文字。开关文案（含悬浮提示与点按后的状态提示）按平台显示——Mac 上是 Cmd+V，其它平台是 Ctrl+V。
- `omeety_hover` now auto-detects menus/tooltips that appear on hover: after dispatching hover events it waits ~220ms, diffs interactive elements before/after, and returns the newly-revealed items with center coordinates, so the agent can click them directly without an extra `get_page_snapshot`.
- `omeety_navigate` accepts an optional `waitUntil: "load"`: when set, it polls `chrome.tabs.status` until `complete` (browser-native load detection, no CDP attach needed), so the agent can navigate and continue without a separate `wait_for`.
- `omeety_hover` 自动探测 hover 才出现的菜单/提示：发完 hover 事件后等待约 220ms，对比前后可交互元素，把新浮现的项（带中心坐标）直接返回，agent 无需再额外 `get_page_snapshot`。
- `omeety_navigate` 新增可选 `waitUntil: "load"`：传入则轮询 `chrome.tabs.status` 至 `complete`（浏览器原生 load 判定，无需 attach CDP），agent 导航后可直接继续，省一次 `wait_for`。
- Omeety now scopes all browser automation to the window its side panel opens in. Snapshots, navigation, clicks, `open_tab`, and the 选取 picker act only on that window; new pages open there too — work in another window is never disturbed. No UI, no toggle: open the side panel in a window and omeety works there, period. The side panel auto-reconnects on SW restart and re-reports its window. With no panel reporting a window it falls back to the old "follow focus" behavior.
- omeety 现在只在「侧栏所在窗口」干活——快照、导航、点击、`open_tab`、选取都只作用该窗口，新页面也只开到该窗口，另一个窗口的工作不受打扰。无按钮、无切换：侧栏开在哪，omeety 就在哪干。侧栏断线/SW 重启会自动重连并重新上报所在窗口。没有任何侧栏上报窗口时回退到原来的「跟随焦点」行为。
- The macOS installer now also sets up an optional Claude Code status line via a standalone `installer/install-statusline.sh` (skippable with `OMEETY_NO_STATUSLINE=1`, removable with `--uninstall`): it installs `~/.claude/statusline.sh` (line 1: model · dot progress bar + percentage; line 2: project · git branch; requires `jq`) and merges a `statusLine` entry into `~/.claude/settings.json`, preserving all other keys with a timestamped backup and never printing the file's contents; an existing `statusLine` pointing at another command is left alone unless `OMEETY_STATUSLINE_FORCE=1`.
- macOS 安装器现在会顺带装一个可选的 Claude Code 状态栏，由独立的 `installer/install-statusline.sh` 完成（`OMEETY_NO_STATUSLINE=1` 跳过，`--uninstall` 卸载）：安装 `~/.claude/statusline.sh`（第一行：模型 · 圆点进度条 百分比；第二行：项目 · git 分支；依赖 `jq`），并把 `statusLine` 合并进 `~/.claude/settings.json`——其余键原样保留、改动前生成带时间戳的备份、绝不打印文件内容；已有 `statusLine` 指向其它命令时默认不动，确认替换设 `OMEETY_STATUSLINE_FORCE=1`。

### Performance / 性能

- Snapshot element collection (`forms`/`buttons`/`inputs`/`links`/`tables`) now batches all selectors into a single shadow/iframe root traversal (`queryAllDeepBatch`), replacing five separate `querySelectorAll("*")` full-document walks — fewer repeated scans on shadow-DOM-heavy pages (Feishu/POM).
- `sinceSnapshotId` digest now covers only stable fields (url + interactive uid/role/text), excluding scroll/selection/visibleText. Previously the digest changed on every scroll so the `unchanged` fast path never hit; now it actually returns `unchanged` when the page hasn't changed, saving a full snapshot round-trip.
- 快照元素采集（`forms`/`buttons`/`inputs`/`links`/`tables`）改为一次遍历 shadow/iframe 根批量查询（`queryAllDeepBatch`），替代原先五次各自 `querySelectorAll("*")` —— 在飞书/POM 这类 shadow DOM 重的页面减少重复全文档扫描。
- `sinceSnapshotId` 摘要改为只覆盖稳定字段（url + interactive 的 uid/role/text），排除 scroll/selection/visibleText。此前摘要随滚动就变，`unchanged` 快路径永不命中；现在页面没变时真能返回 `unchanged`，省一整次快照往返。

### Fixed / 修复

- The per-tab「粘贴剪贴板图片」toggle now survives closing and reopening the side panel: the host's session metadata (used to restore tabs) previously ignored the `pasteImage` field, so a tab switched to "off" came back on after a panel restart. It is now accepted in `hello` / `session_meta`, persisted with the session, returned in `sessions_list`, and defaults to on.
- per-tab 的「粘贴剪贴板图片」开关现在能在侧栏重开后保留：host 用于恢复 Tab 的会话元数据过去不认识 `pasteImage` 字段，关掉的 tab 重开面板后又变回开。现在 `hello` / `session_meta` 会接收该字段、随会话持久化，并在 `sessions_list` 里回传；默认仍为开。

- Chinese punctuation via macOS Pinyin now actually commits in the terminal: pressing
  `\` `,` `.` `;` `'` `[` `]` `-` `=` `` ` `` `/` (with or without Shift) in Chinese
  mode used to emit the raw ASCII symbol because these keydowns carry the real
  keyCode (220/188/…) instead of 229, so keydown could not tell IME state apart and
  xterm delivered + preventDefault'ed before the IME ever saw the key. The custom
  key handler now passes bare Shift-only punctuation keydowns through. English mode
  delivers via the normal keypress path; in Chinese mode the browser dispatches a
  keypress that already carries the converted character, which xterm delivers the same
  way, and the fallback listener then clears xterm's hidden textarea so leftover text
  can no longer corrupt the next composition's insertion offset (seen in the regression
  harness as 你好 committed as 好) or be re-emitted by textarea-diff paths. All key paths
  byte-identical to before (letters, digits, Enter, arrows, Home/End/PgUp/PgDn,
  Delete, Tab, Ctrl/Alt/Meta combos, Shift/Ctrl+Enter replay, search, copy,
  punct-compat) per the extended CDP harness (46 scenarios). Verified on a real Mac
  with the built-in Simplified Pinyin; Windows, iOS and other IMEs are not yet
  verified on devices.
- macOS 简体拼音的中文标点现在真的能上屏：中文状态下按 `\` `,` `.` `;` `'` `[` `]` `-`
  `=` `` ` `` `/`（含 Shift 组合）过去会把 ASCII 原样发进 PTY——这些键的 keydown 带
  真实键码（220/188/…）而非 229，keydown 时刻无法区分中英文，xterm 在输入法拿到键之前
  就交付并 preventDefault，输入法被整体跳过。现把这些「仅 Shift 修饰」的标点 keydown
  一律放行：英文状态走原有 keypress 交付；中文状态下浏览器会派发一个已经带着转换后字符的
  keypress，xterm 按原路径交付，兜底监听随后清空隐藏 textarea，残留字符不再污染下一次
  组合的上屏定位（回归测试里表现为「你好」被截成「好」），也不会被 textarea 差值路径
  重复发出。回归电池（字母/数字/回车/方向键/Home/End/PgUp/PgDn/Delete/Tab/Ctrl/Alt/Meta
  组合/Shift、Ctrl+Enter 重放/搜索/复制/标点兼容）逐字节与改前一致，CDP 场景 46 个。
  已在 Mac 上用系统自带的简体拼音真机验证；Windows、iOS 和其它输入法尚未真机验证。
- When the bound window momentarily has no active tab (race during window close), `resolveToolTab` returns null instead of falling back to the last-focused window — refusing to touch the user's work window rather than risk operating it by mistake.
- 绑定窗口瞬间无活动标签（关闭窗口的竞态）时，`resolveToolTab` 改为返回 null，不再回退到最后聚焦窗口——宁可报"没有活动标签"也不误操作用户的工作窗口。
- Reconnect backoff now actually accumulates instead of being reset on every attempt (the side panel auto-reconnects on SW restart and re-reports its window).
- 侧栏断线自动重连的指数退避现在能真正累加（之前每次尝试都被重置成 500ms），SW 重启后会自动重连并重新上报所在窗口。
- Switch terminal tabs only after the target renderer and scrollbar metrics have
  settled off-screen, preventing the terminal content from briefly filling the panel
  and then shrinking a few pixels.
- 切换终端 Tab 时，先在后台完成目标终端的渲染器恢复与滚动条尺寸计算，再一次性显示，
  避免终端内容先铺满侧栏、随后横向收缩几个像素。
- Reject stale UID actions before dispatch when the remembered tab, document
  epoch, origin, or document ID no longer matches the current page.
- Verify normalized `contenteditable` text, expose icon-only SVG semantics, and
  support target-level selected/class/text postconditions for SPA workflows.
- 在派发动作前校验旧 UID 的标签页、文档代次、origin 与 document ID，阻止跨页面误点击。
- 修复 `contenteditable` 验证假失败，补充纯图标控件语义与 SPA 目标级状态校验。
- Keep the visible terminal cursor on the real input column while narrow Agent TUI
  layouts (including Codex and Claude Code) redraw elapsed time, token usage, the composer, and status animations;
  vertical composer movement stays responsive and typed input retains its fast path.
- 修复窄侧栏中 Agent 重绘运行时间、Token、输入框和状态动画时，终端光标在多行之间
  来回跳动的问题；输入框纵向移动仍保持顺滑，用户键入继续走低延迟通道。
- IME direct-conversion punctuation whose keydown reports keyCode 229 (no composition
  session) is no longer silently dropped. Root cause: xterm's `_inputEvent` rejects real
  `insertText` input events (composed=true while keydown seen), and the keyCode-229
  guard disabled xterm's own textarea-diff fallback. A guarded fallback listener now
  delivers only the events no other path handled; composition, English typing,
  cancellation, and the codex punctuation-compat conversion are unchanged. On its own
  this did not fix the macOS built-in Pinyin, whose punctuation keydowns do not report
  229; that case is handled by the entry above.
- 输入法「直接转换」（不经组合过程直接上屏）、且 keydown 报键码 229 的标点不再静默丢失。
  根因是 xterm 的 `_inputEvent` 拒收真实 insertText input 事件（composed=true 且 keydown
  已见），而 229 守卫又关掉了 xterm 自身的 textarea 差值兜底。现补一个带守卫的兜底监听，
  只接手没有任何路径处理过的事件；拼音组合、英文直打、取消组合、codex 标点兼容转换行为
  全部不变。单靠这一条修不了 macOS 自带拼音（它的标点键不报 229），那种情况由上面一条解决。
- Terminal search bar (Ctrl+F) and inline tab rename no longer treat IME composition
  Enter/Escape as search or rename actions; incremental search skips half-typed pinyin
  and re-runs once the composition commits.
- 终端搜索条（Ctrl+F）与 tab 内联重命名不再把输入法组合中的 Enter/Esc 当成搜索或重命名
  动作；组合中的半截拼音不作增量搜索词，组合提交后再搜一次。

## [0.2.0] - 2026-07-30

Browser Core v2, durable browser actions, and cross-frame reliability / Browser Core v2、可靠浏览器操作与跨 Frame 能力。

### Added / 新增

- Add Browser Core v2 in the existing Native Host: a tab/Target/Frame registry,
  policy engine, high-level tool mapping, runtime metrics, and redacted rotating audit.
- Add seven compatible `omeety_browser_*` high-level tools for observe, query,
  action, transaction, wait, tab management, and status; all 31 existing browser
  tools remain available.
- Add an extension Browser Adapter that recursively auto-attaches CDP targets and
  merges DOMSnapshot, Accessibility, and frame topology across out-of-process iframes.
- Recover stale element UIDs with composite role/label/text/attribute/parent/geometry
  locators, bounded retry, ambiguity rejection, and recovery metrics.
- Add side-panel read/act/submit permission modes, plus
  Browser Core health and target status through MCP.
- Add deterministic Host tests and a real Chromium/OOPIF regression. The controlled
  rerender fixture improves stale-reference hits from 0/100 to 100/100; see
  `docs/browser-core-v2.md` for the complete before/after report.
- Add durable action completion levels (`dispatched`, `applied`, `committed`),
  optional post-reload verification, modifier-key chords, and inactive-tab CDP capture.

### Fixed / 修复

- Promote matched text leaves to likely clickable parent cards and use compact
  query/snapshot payloads, improving SPA contact/menu accuracy while reducing transfer work.
- Gate navigation and reload postconditions on a new document epoch so text left in
  the old document cannot produce a false success.
- Make the macOS offline installer reuse bundled dependencies and clear the
  browser quarantine attribute from bundled `node-pty` binaries before launch.
- Preserve terminal sessions when browser background scheduling or system sleep
  delays extension heartbeats; Native Messaging EOF/error now owns disconnect
  detection, while ping/pong reports health without terminating live PTYs.

- Let browser tools pin an explicit `tabId`, so a user's mid-task tab switch no
  longer redirects a pending action or wait to the wrong page.
- Extend `omeety_act_and_verify` with 1-20 step transactions. Click, trusted
  input, navigation, reload, wait, and JavaScript assertions can now run in one
  MCP round trip with fail-fast semantics and per-step results.
- Verify editor clearing instead of treating one Backspace as success. Omeety
  now establishes a DOM selection, dispatches trusted deletion, reads the active
  editor back, and safely falls back to bounded per-character Backspace.
- Count timeouts, failed postconditions, and incomplete transactions as semantic
  failures in runtime reliability metrics.
- Make trusted CDP editing reliable in Canvas and controlled grids: printable
  ASCII/numeric input now uses correct `KeyA`/`Digit1` key codes and full
  keydown/char/keyup sequences, transient editors can retain focus with
  `refocus:false`, and `commitKey` can finish an edit atomically.
- Use Cmd+A when clearing an editor on macOS and Ctrl+A on other platforms;
  `clickCount` now supports double-click entry into grid editors.

## [0.1.2] - 2026-07-26

Browser intelligence, terminal session, and resource lifecycle / 浏览器智能、终端会话与资源生命周期优化。

### Added / 新增

- Add Context Bundle v1 with target semantics, nearby controls, iframe/Shadow
  DOM context, diagnostics, and a cropped screenshot returned as MCP image content.
- Add `omeety_act_and_verify` for action + navigation-resilient postcondition transactions.
- Add incremental light snapshots and `omeety_get_runtime_metrics` latency/reliability reporting.
- Three MCP-first persistent download tools (`start`, `status`, and `cancel`)
  backed by one Native Host download core, with explicit side-panel approval,
  direct/proxy probing, ranged concurrency, retry/resume, optional SHA-256
  verification, atomic publishing, and a thin `omeety download` CLI wrapper.
- Continuous multi-element picking with stable `pick-1..N` references,
  `omeety_get_user_picks`, and safe no-Enter context injection into the active
  terminal/Agent input line.
- Add a real Edge/Native Messaging/ConPTY/WebGL performance baseline covering
  idle main-thread cost, output throughput, heap/DOM size, and terminal-tab cleanup.
- Restore every live terminal tab from the Native Host after reopening the side panel.
- Add configurable per-tab scrollback: 3,000 / 5,000 / 10,000 / 20,000 lines.
- Add side-panel close policies: keep indefinitely, reclaim after 30 idle
  minutes, or end immediately.
- Add a supported `npm test` entry with a 30-second hard timeout and guaranteed
  Host/PTY cleanup.

### Changed / 优化

- Keep WebGL only on the active terminal tab; inactive tabs continue running
  while releasing their GPU renderer.
- Change the default per-tab scrollback from 10,000 to 5,000 lines.
- Rotate Host diagnostics as three capped 20 MB files and omit heartbeat and
  high-frequency dynamic-title metadata traffic.
- Reconnect the offscreen keepalive port after every service-worker restart,
  including repeated disconnects.
- Traverse open Shadow DOM and same-origin iframes when collecting visible text,
  controls, UIDs, and compound wait conditions.
- Replace replay-buffer `Array.shift()` eviction with an amortized O(1) bounded queue.
- Limit picker hit-testing and layout reads to once per animation frame and
  remove lagging highlight-position transitions.

### Fixed / 修复

- Prevent hidden PTYs from becoming unreachable after a multi-tab side panel is closed and reopened.
- Clean up PTYs on Host signals and test interruption/timeout.
- Avoid treating shutdown of an already-exited tab as a request to terminate the entire Host.
- Deliver Cmd+V, Ctrl+V, Shift+Insert, and right-click through xterm's canonical
  paste path so Codex can collapse long pasted content instead of rendering it inline.
- Prevent a browser-launcher `NO_COLOR` value from leaking into PTYs; advertise
  xterm-256color/truecolor and Omeety as the terminal so Codex keeps its color UI.
- Commit the final WebGL cursor model and IME textarea anchor when an xterm
  synchronized-output transaction ends; the buffer no longer advances while
  the rendered cursor remains at its pre-transaction position.

## [0.1.1] - 2026-07-26

macOS Chrome support / macOS Chrome 支持。

### Added / 新增

- Verified macOS support in Google Chrome with a real zsh PTY.
- Added macOS install and uninstall scripts that register Native Messaging for
  Chrome, Edge, or Chromium and configure Codex CLI, Claude Code, and Kimi Code.
- Added automatic shell selection plus zsh, bash, fish, and custom executable
  choices on macOS.
- Added macOS PATH discovery for Homebrew, local user tools, Cargo, and Kimi.
- Added macOS Developer Tools permission guidance for the native `node-pty`
  module.

### Fixed / 修复

- Repair the executable bit of `node-pty`'s macOS `spawn-helper` after npm
  installation when required.
- Preserve existing LF or CRLF line endings when writing Agent TOML configs.
- Use the user's home directory as the PTY working directory on macOS.
- Avoid manifest references to icon files that are not present in the public
  repository.

### Compatibility / 兼容性

- Verified on Windows 11 + Microsoft Edge and macOS + Google Chrome.
- Safari is not included in this release because it requires a separate macOS
  container app and browser adapter.

## [0.1.0] - 2026-07-26

First public beta / 首个公开测试版。

### Highlights / 主要能力

- Real Windows ConPTY terminal in the Edge/Chrome side panel.
- Agent-neutral browser-control MCP server with 28 tools.
- Automatic MCP configuration for Codex CLI, Claude Code, and Kimi Code.
- Multiple terminal tabs, session keepalive, recent-output replay, search,
  OSC 52 clipboard, link opening, font scaling, and configurable shells.
- Page snapshots with stable element UIDs, element picker, screenshots,
  Console/exception capture, navigation-resilient waits, CDP input, file
  upload, reversible preview patches, and confirmation gates for dangerous
  browser actions.
- Streamable HTTP at `/mcp`, with legacy SSE compatibility at `/sse`.
- Bilingual documentation, reproducible demo, MIT license, security policy,
  and headed Edge regression probes.

### Fixes / 修复

- Guard xterm's WebGL cursor during synchronized output redraws.
- Preserve modified-Enter and IME composition behavior through terminal input.
- Keep Native Messaging, PTYs, and limited output replay alive while the side
  panel is closed.
- Make Settings shell changes use an atomic PTY restart instead of disconnecting
  the panel communication port.
- Restore the Settings toggle from `×` to `⚙` after saving or leaving Settings.
- Preserve custom shell executable paths after the panel reloads.
- Report shell spawn failures as failures instead of also emitting a false
  “connected” state.

### Known limitations / 已知限制

- Verified on Windows 11 with Microsoft Edge; Chrome is supported by the
  installer but has less real-world coverage.
- macOS and Linux need a platform shell-selection adapter.
- Codex cursor and Chinese IME punctuation compatibility in browser-hosted
  terminals is tracked in [openai/codex#35438](https://github.com/openai/codex/issues/35438).

[0.1.1]: https://github.com/littlejoely/omeety-terminal/releases/tag/v0.1.1
[0.1.0]: https://github.com/littlejoely/omeety-terminal/releases/tag/v0.1.0
[0.1.2]: https://github.com/littlejoely/omeety-terminal/releases/tag/v0.1.2
[0.2.0]: https://github.com/littlejoely/omeety-terminal/releases/tag/v0.2.0
