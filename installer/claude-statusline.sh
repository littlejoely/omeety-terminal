#!/bin/bash
# Claude Code 状态栏 — 两行极简
# 行1：模型 · ●○进度条 百分比
# 行2：项目[/相对路径] · git 分支
# 依赖：bash + jq + git；任何字段缺失安静降级；不读任何设置文件

input=$(cat)

# 一次 jq 取全部字段，每行一个值（空字段保留为空行）
parsed=$(printf '%s' "$input" | jq -r '[
  (.model.display_name // "Claude"),
  ((.context_window.used_percentage // "") | tostring),
  ((.workspace.current_dir // .cwd // "") | gsub("/$"; "")),
  ((.workspace.project_dir // "") | gsub("/$"; ""))
] | .[]' 2>/dev/null)

{ read -r model
  read -r pct
  read -r cur
  read -r proj
} <<EOF
$parsed
EOF

model=${model:-Claude}

# 百分比四舍五入成整数（容错）
pct_r=$(printf '%.0f' "${pct:-0}" 2>/dev/null)
case "$pct_r" in ''|*[!0-9]*) pct_r=0 ;; esac
(( pct_r > 100 )) && pct_r=100
(( pct_r < 0 )) && pct_r=0

filled=$(( (pct_r + 5) / 10 ))   # 四舍五入到 10 格
(( filled > 10 )) && filled=10
(( filled < 0 )) && filled=0
empty=$(( 10 - filled ))

# 颜色：淡科技蓝 + 暗灰 + 中性灰
BLUE=$'\033[38;5;75m'
DIM=$'\033[38;5;240m'
GRAY=$'\033[38;5;245m'
RST=$'\033[0m'

# 行1：模型 · 圆点进度条 百分比（无中文标签）
bar=""
if (( filled > 0 )); then
  bar="${BLUE}"
  for ((i=0; i<filled; i++)); do bar+='●'; done
  bar+="${RST}"
fi
if (( empty > 0 )); then
  bar+="${DIM}"
  for ((i=0; i<empty; i++)); do bar+='○'; done
  bar+="${RST}"
fi
printf '%s\n' "${BLUE}${model}${RST} ${GRAY}·${RST} ${bar} ${GRAY}${pct_r}%${RST}"

# 行2：项目[/相对路径] · 分支
#  cur==proj            → 目录名 · 分支
#  cur 在 proj 内(子目录)→ 项目名/相对路径 · 分支
#  两者无关             → 目录名 · 分支（按当前目录所在仓库取分支）
dir_name=${cur##*/}
line2=""
if [[ -n "$cur" && -n "$proj" && "$cur" != "$proj" && "$cur/" == "$proj"/* ]]; then
  rel=${cur#"$proj"/}
  proj_name=${proj##*/}
  [[ -n "$rel" ]] && line2="${GRAY}${proj_name}/${rel}${RST}" || line2="${GRAY}${proj_name}${RST}"
elif [[ -n "$dir_name" ]]; then
  line2="${GRAY}${dir_name}${RST}"
fi

# 分支：只在当前目录存在时调一次 git；游离 HEAD 时为空则不显示
branch=""
[[ -n "$cur" && -d "$cur" ]] && branch=$(git -C "$cur" branch --show-current 2>/dev/null)
[[ -n "$branch" && -n "$line2" ]] && line2="${line2} ${GRAY}· ${branch}${RST}"
printf '%s\n' "$line2"
exit 0
