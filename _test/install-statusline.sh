#!/bin/bash
# installer/install-statusline.sh 的回归测试（bash）。
# 所有场景都在 mktemp -d 的临时假主目录下跑，OMEETY_HOME 和 HOME 都指向同一个目录；
# 绝不触碰真实的 ~/.claude / ~/.omeety，结束时清理自己建的临时目录。
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
INSTALLER="${ROOT}/installer/install-statusline.sh"
SOURCE_SCRIPT="${ROOT}/installer/claude-statusline.sh"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/omeety-statusline-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0

pass() { PASS=$((PASS + 1)); printf 'PASS  %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'FAIL  %s%s\n' "$1" "${2:+ —— $2}"; }

# run_case <假主目录> <输出名> [环境赋值...] -- [安装器参数...]
# 在假主目录下运行安装器，stdout/stderr/退出码分别落盘。
run_case() {
  local home="$1" name="$2"; shift 2
  local -a pre=() post=()
  while [[ $# -gt 0 && "${1:-}" != "--" ]]; do pre+=("$1"); shift; done
  if [[ $# -gt 0 ]]; then shift; fi
  if [[ $# -gt 0 ]]; then post=("$@"); fi
  ( cd "$WORK" && env OMEETY_HOME="$home" HOME="$home" \
      ${pre[@]+"${pre[@]}"} bash "$INSTALLER" ${post[@]+"${post[@]}"} ) \
    >"$WORK/$name.out" 2>"$WORK/$name.err"
  printf '%s' "$?" >"$WORK/$name.rc"
}

rc_of() { cat "$WORK/$1.rc"; }
out_of() { cat "$WORK/$1.out"; }
err_of() { cat "$WORK/$1.err"; }
hash_of() { md5 -q "$1" 2>/dev/null || md5sum "$1" | awk '{print $1}'; }
mode_of() { stat -f '%Lp' "$1" 2>/dev/null; }
# 输出里不允许出现 settings 内容（含密钥）
assert_no_leak() { # $1=输出名 $2=标记串
  if grep -qF "$2" "$WORK/$1.out" "$WORK/$1.err" 2>/dev/null; then return 1; fi
  return 0
}

command -v jq >/dev/null 2>&1 || { echo "本机缺少 jq，测试无法进行"; exit 1; }

# ---- 场景 1：settings.json 不存在 → 创建，权限 600，内容只有 statusLine ----
FAKE="$WORK/h1"; mkdir -p "$FAKE"
run_case "$FAKE" s1
rc="$(rc_of s1)"
if [[ "$rc" == "0" ]] &&
  [[ -f "$FAKE/.claude/statusline.sh" ]] &&
  [[ "$(mode_of "$FAKE/.claude/statusline.sh")" == "755" ]] &&
  [[ "$(mode_of "$FAKE/.claude/settings.json")" == "600" ]] &&
  jq -e '.statusLine.type == "command" and .statusLine.command == "~/.claude/statusline.sh" and .statusLine.padding == 2' \
    "$FAKE/.claude/settings.json" >/dev/null &&
  jq -e 'keys_unsorted == ["statusLine"]' "$FAKE/.claude/settings.json" >/dev/null &&
  cmp -s "$SOURCE_SCRIPT" "$FAKE/.claude/statusline.sh"; then
  pass "1) settings.json 不存在 → 创建，权限 600，内容只有 statusLine，脚本 755"
else
  fail "1) settings.json 不存在 → 创建" "rc=$rc $(out_of s1) $(err_of s1)"
fi

# ---- 场景 2：已有其它键 + 嵌套 env，无 statusLine → 合并后其它键值逐一相等 ----
FAKE="$WORK/h2"; mkdir -p "$FAKE/.claude"
ORIG="$WORK/orig-settings.json"
cat > "$FAKE/.claude/settings.json" <<'JSON'
{
  "env": { "MAX_THINKING_TOKENS": "9598320", "API_HELPER": "/usr/bin/true" },
  "permissions": { "allow": ["Bash(ls:*)"] },
  "model": "opus",
  "includeCoAuthoredBy": false
}
JSON
cp "$FAKE/.claude/settings.json" "$ORIG"
run_case "$FAKE" s2
rc="$(rc_of s2)"
jq -S 'del(.statusLine)' "$ORIG" >"$WORK/h2-a.json" 2>/dev/null
jq -S 'del(.statusLine)' "$FAKE/.claude/settings.json" >"$WORK/h2-b.json" 2>/dev/null
want_keys="$(jq -r 'keys_unsorted | join(",")' "$ORIG"),statusLine"
got_keys="$(jq -r 'keys_unsorted | join(",")' "$FAKE/.claude/settings.json")"
if [[ "$rc" == "0" ]] &&
  cmp -s "$WORK/h2-a.json" "$WORK/h2-b.json" &&
  [[ "$got_keys" == "$want_keys" ]] &&
  [[ "$(jq -r '.env.MAX_THINKING_TOKENS' "$FAKE/.claude/settings.json")" == "9598320" ]] &&
  jq -e '.statusLine.command == "~/.claude/statusline.sh"' "$FAKE/.claude/settings.json" >/dev/null; then
  pass "2) 已有其它键+嵌套 env → 合并后其它键值逐一相等，键序保留（statusLine 追加在末尾）"
else
  fail "2) 已有其它键+嵌套 env → 合并" "rc=$rc keys=$got_keys want=$want_keys"
fi

# ---- 场景 3：已有完全相同的 statusLine → settings.json 不被改写 ----
FAKE="$WORK/h3"; mkdir -p "$FAKE/.claude"
jq -n --argjson sl '{"type":"command","command":"~/.claude/statusline.sh","padding":2}' \
  '{statusLine: $sl, model: "opus"}' >"$FAKE/.claude/settings.json" 2>/dev/null
run_case "$FAKE" s3-first
S_BEFORE="$(hash_of "$FAKE/.claude/settings.json")"
M_BEFORE="$(stat -f '%m' "$FAKE/.claude/settings.json")"
sleep 1
run_case "$FAKE" s3
rc="$(rc_of s3)"
S_AFTER="$(hash_of "$FAKE/.claude/settings.json")"
M_AFTER="$(stat -f '%m' "$FAKE/.claude/settings.json")"
BAKS="$(ls "$FAKE/.claude"/settings.json.bak-omeety-* 2>/dev/null | wc -l | tr -d ' ')"
if [[ "$rc" == "0" ]] && [[ "$S_BEFORE" == "$S_AFTER" ]] && [[ "$M_BEFORE" == "$M_AFTER" ]] &&
  [[ "$BAKS" == "0" ]] && grep -q "未改动" "$WORK/s3.out"; then
  pass "3) 已有完全相同的 statusLine → settings.json 不被改写（内容与 mtime 均不变，无备份）"
else
  fail "3) 已有相同 statusLine → 不改写" "rc=$rc same=$([[ "$S_BEFORE" == "$S_AFTER" ]] && echo y || echo n) mtime_same=$([[ "$M_BEFORE" == "$M_AFTER" ]] && echo y || echo n) baks=$BAKS"
fi

# ---- 场景 4：statusLine 指向其它命令 → 默认不覆盖；FORCE=1 → 覆盖且有备份 ----
FAKE="$WORK/h4"; mkdir -p "$FAKE/.claude"
cat > "$FAKE/.claude/settings.json" <<'JSON'
{
  "statusLine": { "type": "command", "command": "/usr/local/bin/other-statusline.sh", "padding": 0 },
  "env": { "KEEP_ME": "yes" }
}
JSON
cp "$FAKE/.claude/settings.json" "$WORK/h4-before.json"
S_BEFORE="$(hash_of "$FAKE/.claude/settings.json")"
run_case "$FAKE" s4-default
rc="$(rc_of s4-default)"
S_AFTER="$(hash_of "$FAKE/.claude/settings.json")"
BAKS="$(ls "$FAKE/.claude"/settings.json.bak-omeety-* 2>/dev/null | wc -l | tr -d ' ')"
OK_DEFAULT=0
[[ "$rc" == "0" ]] && [[ "$S_BEFORE" == "$S_AFTER" ]] && [[ "$BAKS" == "0" ]] &&
  grep -q "OMEETY_STATUSLINE_FORCE" "$WORK/s4-default.out" && OK_DEFAULT=1

run_case "$FAKE" s4-force OMEETY_STATUSLINE_FORCE=1
rc="$(rc_of s4-force)"
BAKS="$(ls "$FAKE/.claude"/settings.json.bak-omeety-* 2>/dev/null | wc -l | tr -d ' ')"
OK_FORCE=0
[[ "$rc" == "0" ]] && [[ "$BAKS" == "1" ]] &&
  jq -e '.statusLine.command == "~/.claude/statusline.sh" and .statusLine.padding == 2 and .env.KEEP_ME == "yes"' \
    "$FAKE/.claude/settings.json" >/dev/null && OK_FORCE=1

if [[ "$OK_DEFAULT" == "1" && "$OK_FORCE" == "1" ]]; then
  pass "4) 指向其它命令 → 默认不覆盖并提示 FORCE；FORCE=1 → 覆盖且有备份，其它键保留"
else
  fail "4) 指向其它命令 → 默认/FORCE 行为" "default_ok=$OK_DEFAULT force_ok=$OK_FORCE default_rc=$(rc_of s4-default) force_rc=$rc baks=$BAKS"
fi

# ---- 场景 5：settings.json 不是合法 JSON → 不动、有提示、内容不外泄 ----
FAKE="$WORK/h5"; mkdir -p "$FAKE/.claude"
printf '{ "api_key": "PLACEHOLDER-NOT-A-REAL-KEY-12345", broken\n' >"$FAKE/.claude/settings.json"
S_BEFORE="$(hash_of "$FAKE/.claude/settings.json")"
run_case "$FAKE" s5
rc="$(rc_of s5)"
S_AFTER="$(hash_of "$FAKE/.claude/settings.json")"
LEAK=0
assert_no_leak s5 "PLACEHOLDER-NOT-A-REAL-KEY-12345" && assert_no_leak s5 "api_key" || LEAK=1
HINT=0
grep -q "不是合法 JSON" "$WORK/s5.out" && HINT=1
if [[ "$rc" == "1" ]] && [[ "$S_BEFORE" == "$S_AFTER" ]] && [[ "$LEAK" == "0" ]] && [[ "$HINT" == "1" ]]; then
  pass "5) 非法 JSON → 不动文件、有提示、文件内容（含密钥标记）不出现在任何输出"
else
  fail "5) 非法 JSON → 不动" "rc=$rc unchanged=$([[ "$S_BEFORE" == "$S_AFTER" ]] && echo y || echo n) leak=$LEAK hint=$HINT"
fi

# ---- 场景 6：原 settings.json 权限 600 → 安装后仍是 600 ----
FAKE="$WORK/h6"; mkdir -p "$FAKE/.claude"
printf '{\n  "model": "opus"\n}\n' >"$FAKE/.claude/settings.json"
chmod 600 "$FAKE/.claude/settings.json"
run_case "$FAKE" s6
rc="$(rc_of s6)"
if [[ "$rc" == "0" ]] && [[ "$(mode_of "$FAKE/.claude/settings.json")" == "600" ]] &&
  jq -e '.statusLine.command == "~/.claude/statusline.sh"' "$FAKE/.claude/settings.json" >/dev/null; then
  pass "6) 原权限 600 → 安装后仍是 600"
else
  fail "6) 权限保持 600" "rc=$rc mode=$(mode_of "$FAKE/.claude/settings.json")"
fi

# ---- 场景 7：前提不满足（PATH 无 jq）→ 提示、rc 0、什么都没写 ----
FAKEBIN="$WORK/fakebin-nojq"; mkdir -p "$FAKEBIN"
for c in dirname bash git; do
  src="$(command -v "$c" 2>/dev/null)" && ln -s "$src" "$FAKEBIN/$c"
done
FAKE="$WORK/h7"; mkdir -p "$FAKE/.claude"
printf '{\n  "model": "opus"\n}\n' >"$FAKE/.claude/settings.json"
S_BEFORE="$(hash_of "$FAKE/.claude/settings.json")"
run_case "$FAKE" s7 PATH="$FAKEBIN"
rc="$(rc_of s7)"
S_AFTER="$(hash_of "$FAKE/.claude/settings.json")"
WROTE=0
[[ -e "$FAKE/.claude/statusline.sh" ]] && WROTE=1
ls "$FAKE/.claude"/settings.json.bak-omeety-* >/dev/null 2>&1 && WROTE=1
if [[ "$rc" == "0" ]] && [[ -s "$WORK/s7.out" ]] && [[ "$S_BEFORE" == "$S_AFTER" ]] && [[ "$WROTE" == "0" ]] &&
  grep -q "跳过状态栏" "$WORK/s7.out"; then
  pass "7) 无 jq → 打印提示、退出码 0、未写任何文件"
else
  fail "7) 无 jq → 跳过" "rc=$rc wrote=$WROTE unchanged=$([[ "$S_BEFORE" == "$S_AFTER" ]] && echo y || echo n)"
fi

# ---- 场景 7b：有 jq 但既没有 .claude 目录也没有 claude 命令 → 同样跳过 ----
FAKEBIN="$WORK/fakebin-nojq2"; mkdir -p "$FAKEBIN"
for c in dirname jq bash git; do
  src="$(command -v "$c" 2>/dev/null)" && ln -s "$src" "$FAKEBIN/$c"
done
FAKE="$WORK/h7b"; mkdir -p "$FAKE"
run_case "$FAKE" s7b PATH="$FAKEBIN"
rc="$(rc_of s7b)"
if [[ "$rc" == "0" ]] && [[ ! -e "$FAKE/.claude" ]] && grep -q "跳过状态栏" "$WORK/s7b.out"; then
  pass "7b) 无 .claude 目录且无 claude 命令 → 跳过，rc 0，未创建 .claude"
else
  fail "7b) 无 Claude Code 痕迹 → 跳过" "rc=$rc claude_dir_exists=$([[ -e "$FAKE/.claude" ]] && echo y || echo n)"
fi

# ---- 场景 8：卸载——指向本脚本 → 移除 statusLine 键并删除脚本与备份 ----
FAKE="$WORK/h8"; mkdir -p "$FAKE/.claude"
run_case "$FAKE" s8-install
jq '.extra_key = "keep-me"' "$FAKE/.claude/settings.json" >"$WORK/h8-add.json" 2>/dev/null &&
  mv "$WORK/h8-add.json" "$FAKE/.claude/settings.json"
chmod 600 "$FAKE/.claude/settings.json"
touch "$FAKE/.claude/statusline.sh.bak-20260101-000000"
run_case "$FAKE" s8-uninstall -- --uninstall
rc="$(rc_of s8-uninstall)"
BAKS="$(ls "$FAKE/.claude"/statusline.sh.bak-* 2>/dev/null | wc -l | tr -d ' ')"
SBUPS="$(ls "$FAKE/.claude"/settings.json.bak-omeety-* 2>/dev/null | wc -l | tr -d ' ')"
if [[ "$rc" == "0" ]] &&
  jq -e 'keys_unsorted == ["extra_key"] and .extra_key == "keep-me"' "$FAKE/.claude/settings.json" >/dev/null &&
  [[ ! -e "$FAKE/.claude/statusline.sh" ]] && [[ "$BAKS" == "0" ]] && [[ "$SBUPS" == "1" ]]; then
  pass "8) 卸载：指向本脚本 → statusLine 键移除、脚本与 statusline.sh.bak-* 删除、settings 有备份、其它键保留"
else
  fail "8) 卸载：指向本脚本" "rc=$rc script_exists=$([[ -e "$FAKE/.claude/statusline.sh" ]] && echo y || echo n) baks=$BAKS sbups=$SBUPS"
fi

# ---- 场景 8b：卸载——statusLine 指向别的命令 → 不动 ----
FAKE="$WORK/h8b"; mkdir -p "$FAKE/.claude"
cat > "$FAKE/.claude/settings.json" <<'JSON'
{
  "statusLine": { "type": "command", "command": "/usr/local/bin/other-statusline.sh", "padding": 0 },
  "env": { "KEEP_ME": "yes" }
}
JSON
printf '#!/bin/bash\necho decoy\n' >"$FAKE/.claude/statusline.sh"
S_BEFORE="$(hash_of "$FAKE/.claude/settings.json")"
run_case "$FAKE" s8b -- --uninstall
rc="$(rc_of s8b)"
S_AFTER="$(hash_of "$FAKE/.claude/settings.json")"
if [[ "$rc" == "0" ]] && [[ "$S_BEFORE" == "$S_AFTER" ]] &&
  [[ "$(cat "$FAKE/.claude/statusline.sh")" == '#!/bin/bash
echo decoy' ]] &&
  grep -q "指向其它命令" "$WORK/s8b.out"; then
  pass "8b) 卸载：指向别的命令 → settings 与脚本都不动"
else
  fail "8b) 卸载：指向别的命令 → 不动" "rc=$rc unchanged=$([[ "$S_BEFORE" == "$S_AFTER" ]] && echo y || echo n)"
fi

# ---- 场景 8c：卸载——什么都没装 → rc 0，不创建任何东西 ----
FAKE="$WORK/h8c"; mkdir -p "$FAKE"
run_case "$FAKE" s8c -- --uninstall
rc="$(rc_of s8c)"
if [[ "$rc" == "0" ]] && [[ ! -e "$FAKE/.claude" ]]; then
  pass "8c) 卸载：什么都没装 → rc 0，未创建任何文件"
else
  fail "8c) 卸载：空环境" "rc=$rc claude_dir_exists=$([[ -e "$FAKE/.claude" ]] && echo y || echo n)"
fi

# ---- 场景 9：把模拟输入喂给装好的状态栏脚本 → 正好两行、rc 0；缺字段也 rc 0 ----
FAKE="$WORK/h9"; mkdir -p "$FAKE"
run_case "$FAKE" s9-install
TARGET="$FAKE/.claude/statusline.sh"
JSON_FULL="{\"model\":{\"display_name\":\"Opus\"},\"context_window\":{\"used_percentage\":42.6},\"workspace\":{\"current_dir\":\"$WORK\",\"project_dir\":\"$WORK\"},\"cwd\":\"$WORK\"}"
printf '%s' "$JSON_FULL" | bash "$TARGET" >"$WORK/s9-full.txt" 2>/dev/null
rc_full=$?
lines_full="$(wc -l <"$WORK/s9-full.txt" | tr -d ' ')"
printf '%s' '{}' | bash "$TARGET" >"$WORK/s9-empty.txt" 2>/dev/null
rc_empty=$?
lines_empty="$(wc -l <"$WORK/s9-empty.txt" | tr -d ' ')"
if [[ "$rc_full" == "0" ]] && [[ "$lines_full" == "2" ]] && [[ -s "$WORK/s9-full.txt" ]] &&
  [[ "$rc_empty" == "0" ]] && [[ "$lines_empty" == "2" ]]; then
  pass "9) 状态栏脚本：完整输入 → 两行 rc 0；空 JSON → 仍两行 rc 0"
else
  fail "9) 状态栏脚本输出" "rc_full=$rc_full lines_full=$lines_full rc_empty=$rc_empty lines_empty=$lines_empty"
fi

printf '\n合计：%d 通过，%d 失败\n' "$PASS" "$FAIL"
[[ "$FAIL" == "0" ]] || exit 1
exit 0
