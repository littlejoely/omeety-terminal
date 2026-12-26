#!/bin/bash
# Omeety Terminal — Claude Code 状态栏独立安装器（可选组件）
#
# 只做两件事：
#   1) 把同目录的 claude-statusline.sh 装到 <主目录>/.claude/statusline.sh
#   2) 把 statusLine 配置合并进 <主目录>/.claude/settings.json
#
# 不碰 launchd、不碰 ~/.omeety、不做任何其它事。
# 主安装器 install.sh 会自动调用本脚本；设 OMEETY_NO_STATUSLINE=1 可跳过。
# 单独安装：./installer/install-statusline.sh
# 卸载：    ./installer/install-statusline.sh --uninstall
#
# 安全约定：本脚本绝不把 settings.json 的内容打印到终端或日志（文件里可能有
# 密钥）。所有 jq 的报错输出一律丢弃，终端上只出现本脚本自己写的提示。

set -u

# 临时文件和新建的 settings.json 里可能有密钥：创建的那一刻起就不让其他人读到
umask 077

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
user_home="${OMEETY_HOME:-${HOME}}"
claude_dir="${user_home}/.claude"
settings_file="${claude_dir}/settings.json"
target_script="${claude_dir}/statusline.sh"
source_script="${script_dir}/claude-statusline.sh"
statusline_command='~/.claude/statusline.sh'
statusline_json='{"type":"command","command":"~/.claude/statusline.sh","padding":2}'
tmp_settings="${settings_file}.tmp-$$"

say() { printf '%s\n' "$*"; }
timestamp() { date +%Y%m%d-%H%M%S; }

# 进程退出时清掉可能残留的临时文件（里面含 settings 内容，不能留在磁盘上）
trap 'rm -f "${tmp_settings}" 2>/dev/null' EXIT

# 读取 settings.json 的当前文件权限；取不到时按 600 处理
current_mode() {
  local m
  m="$(stat -f '%Lp' "$settings_file" 2>/dev/null)" ||
    m="$(stat -c '%a' "$settings_file" 2>/dev/null)" || m=""
  [[ "$m" =~ ^[0-7]{3,4}$ ]] || m="600"
  printf '%s' "$m"
}

# 备份 settings.json（权限固定 600），成功时输出备份路径
backup_settings() {
  local backup="${settings_file}.bak-omeety-$(timestamp)"
  cp "$settings_file" "$backup" 2>/dev/null || return 1
  chmod 600 "$backup" 2>/dev/null || true
  printf '%s' "$backup"
}

# 用 jq 过滤 settings.json 并原子写回（tmp + mv），内容绝不落终端
rewrite_settings() {
  local mode
  mode="$(current_mode)"
  if ! jq "$@" "$settings_file" >"$tmp_settings" 2>/dev/null; then
    rm -f "$tmp_settings" 2>/dev/null
    return 1
  fi
  chmod "$mode" "$tmp_settings" 2>/dev/null || chmod 600 "$tmp_settings" 2>/dev/null || true
  mv "$tmp_settings" "$settings_file" 2>/dev/null || { rm -f "$tmp_settings" 2>/dev/null; return 1; }
}

# 读取 statusLine.command（statusLine 缺失或不是对象时返回空串）
current_command() {
  jq -r 'if (.statusLine | type) == "object" then (.statusLine.command // "") else "" end' \
    "$settings_file" 2>/dev/null
}

install_script_file() {
  if [[ ! -f "$source_script" ]]; then
    say "安装包里缺少 claude-statusline.sh，状态栏已跳过。"
    return 1
  fi
  mkdir -p "$claude_dir" 2>/dev/null || { say "无法创建 ${claude_dir}，状态栏已跳过。"; return 1; }
  if [[ -f "$target_script" ]] && ! cmp -s "$source_script" "$target_script"; then
    local bak="${target_script}.bak-$(timestamp)"
    cp "$target_script" "$bak" 2>/dev/null || true
    chmod 755 "$bak" 2>/dev/null || true
    say "已有不同的 statusline.sh，原文件备份为 ${bak##*/}。"
  fi
  if cmp -s "$source_script" "$target_script"; then
    chmod 755 "$target_script" 2>/dev/null || true
    say "状态栏脚本已是最新：${target_script}"
  else
    cp "$source_script" "$target_script" 2>/dev/null || { say "无法写入 ${target_script}，状态栏已跳过。"; return 1; }
    chmod 755 "$target_script" 2>/dev/null || true
    say "已安装状态栏脚本：${target_script}"
  fi
}

main_install() {
  # 前提：需要 jq，且能看出这台机器有 Claude Code（.claude 目录或 claude 命令）
  if ! command -v jq >/dev/null 2>&1; then
    say "缺少 jq，已跳过状态栏；装好 jq 后可以单独运行 installer/install-statusline.sh。"
    return 0
  fi
  if [[ ! -d "$claude_dir" ]] && ! command -v claude >/dev/null 2>&1; then
    say "没检测到 Claude Code，已跳过状态栏；装好后可以单独运行 installer/install-statusline.sh。"
    return 0
  fi

  install_script_file || return 1

  if [[ ! -e "$settings_file" ]]; then
    if jq -n --argjson sl "$statusline_json" '{statusLine: $sl}' >"$tmp_settings" 2>/dev/null &&
      chmod 600 "$tmp_settings" 2>/dev/null &&
      mv "$tmp_settings" "$settings_file" 2>/dev/null; then
      say "已写入 Claude Code 状态栏配置（新建 settings.json，权限 600）。"
    else
      rm -f "$tmp_settings" 2>/dev/null
      say "无法创建 settings.json，状态栏配置未写入。"
      return 1
    fi
    return 0
  fi

  if ! jq empty "$settings_file" >/dev/null 2>&1; then
    say "settings.json 不是合法 JSON，已跳过状态栏配置（文件未改动），请手动修正后重跑本脚本。"
    return 1
  fi

  # 已经完全一致：不动 settings.json
  if jq -e --argjson want "$statusline_json" \
    'if (.statusLine | type) == "object" then (.statusLine == $want) else false end' \
    "$settings_file" >/dev/null 2>&1; then
    say "状态栏配置已存在且一致，settings.json 未改动。"
    return 0
  fi

  local cur_cmd backup has_sl
  has_sl="$(jq 'has("statusLine")' "$settings_file" 2>/dev/null)"
  cur_cmd="$(current_command)"
  if [[ "$has_sl" != "true" ]]; then
    # 没有 statusLine 键：正常合并进现有配置
    backup="$(backup_settings)" || { say "无法备份 settings.json，状态栏配置未改动。"; return 1; }
    if rewrite_settings --argjson sl "$statusline_json" '.statusLine = $sl'; then
      say "已把 statusLine 合并进 settings.json（原文件备份：${backup##*/}）。"
    else
      say "settings.json 更新失败，状态栏配置未改动（备份保留：${backup##*/}）。"
      return 1
    fi
  elif [[ "$cur_cmd" == "$statusline_command" ]]; then
    # 指向本脚本但配置内容不同：更新为本脚本的标准配置
    backup="$(backup_settings)" || { say "无法备份 settings.json，状态栏配置未改动。"; return 1; }
    if rewrite_settings --argjson sl "$statusline_json" '.statusLine = $sl'; then
      say "已更新状态栏配置（原文件备份：${backup##*/}）。"
    else
      say "settings.json 更新失败，状态栏配置未改动（备份保留：${backup##*/}）。"
      return 1
    fi
  elif [[ "${OMEETY_STATUSLINE_FORCE:-0}" == "1" ]]; then
    backup="$(backup_settings)" || { say "无法备份 settings.json，状态栏配置未改动。"; return 1; }
    if rewrite_settings --argjson sl "$statusline_json" '.statusLine = $sl'; then
      say "已覆盖 statusLine 指向本脚本的状态栏配置（原文件备份：${backup##*/}）。"
    else
      say "settings.json 更新失败，状态栏配置未改动（备份保留：${backup##*/}）。"
      return 1
    fi
  else
    say "检测到 statusLine 指向其它命令，未覆盖；确认要替换请设 OMEETY_STATUSLINE_FORCE=1 后重跑本脚本。"
  fi
}

main_uninstall() {
  if [[ -e "$settings_file" ]]; then
    if jq empty "$settings_file" >/dev/null 2>&1; then
      if jq -e 'has("statusLine")' "$settings_file" >/dev/null 2>&1; then
        local cur_cmd backup
        cur_cmd="$(current_command)"
        if [[ "$cur_cmd" == "$statusline_command" ]]; then
          backup="$(backup_settings)" || { say "无法备份 settings.json，statusLine 未移除。"; return 1; }
          if rewrite_settings 'del(.statusLine)'; then
            say "已从 settings.json 移除 statusLine（原文件备份：${backup##*/}）。"
          else
            say "settings.json 更新失败，statusLine 未移除（备份保留：${backup##*/}）。"
            return 1
          fi
          rm -f "$target_script" 2>/dev/null || true
          local f
          for f in "$claude_dir"/statusline.sh.bak-*; do
            [[ -e "$f" ]] && rm -f "$f" 2>/dev/null
          done
          say "已删除状态栏脚本及其备份。"
        else
          say "statusLine 指向其它命令，settings.json 与脚本均未改动。"
        fi
      else
        # 没有 statusLine 配置：只清理本脚本装上去的文件（内容与安装包一致才删）
        if [[ -f "$target_script" ]] && cmp -s "$source_script" "$target_script"; then
          rm -f "$target_script" 2>/dev/null || true
          local f
          for f in "$claude_dir"/statusline.sh.bak-*; do
            [[ -e "$f" ]] && rm -f "$f" 2>/dev/null
          done
          say "settings.json 没有 statusLine 配置，已删除状态栏脚本及其备份。"
        else
          say "未发现本脚本安装的状态栏。"
        fi
      fi
    else
      say "settings.json 不是合法 JSON，未改动；其中的 statusLine 配置请手动检查。"
    fi
  else
    if [[ -f "$target_script" ]] && cmp -s "$source_script" "$target_script"; then
      rm -f "$target_script" 2>/dev/null || true
      local f
      for f in "$claude_dir"/statusline.sh.bak-*; do
        [[ -e "$f" ]] && rm -f "$f" 2>/dev/null
      done
      say "未找到 settings.json，已删除状态栏脚本及其备份。"
    else
      say "未发现本脚本安装的状态栏。"
    fi
  fi
  return 0
}

case "${1:-}" in
  --uninstall)
    main_uninstall
    ;;
  ""|install)
    main_install
    ;;
  *)
    say "用法：install-statusline.sh [--uninstall]"
    exit 2
    ;;
esac
