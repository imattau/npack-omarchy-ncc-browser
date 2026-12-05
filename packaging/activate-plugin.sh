#!/usr/bin/env bash
set -euo pipefail

plugin_id="lostcause.ncc-browser"
source_dir="$(dirname "$(readlink -f "$0")")/../share/npack-omarchy-ncc-browser/plugin"
plugins_dir="${HOME:?HOME is not set}/.config/omarchy/plugins"
target="$plugins_dir/$plugin_id"

if ! command -v omarchy >/dev/null 2>&1; then
  echo "omarchy is not installed or omarchy is not on PATH" >&2
  exit 1
fi
if [[ ! -d "$source_dir" ]]; then
  echo "npack plugin payload is missing: $source_dir" >&2
  exit 1
fi
if [[ -e "$target" || -L "$target" ]]; then
  if [[ -f "$target/.npack-managed" || "${1:-}" == "--force" ]]; then
    rm -rf -- "$target"
  else
    echo "$target already exists and is not npack-managed; remove or rename it (or pass --force) before activating this npack copy" >&2
    exit 1
  fi
fi

mkdir -p "$plugins_dir"
stage=$(mktemp -d "$plugins_dir/.npack-activate.XXXXXX")
cleanup() { rm -rf -- "$stage"; }
trap cleanup EXIT
cp -a "$source_dir/." "$stage/"
: > "$stage/.npack-managed"
chmod +x "$stage/ncc_mcp.py" "$stage/agent_nsite.mjs" 2>/dev/null || true
omarchy plugin validate "$stage"
mv -- "$stage" "$target"
trap - EXIT

for skill_dir in "$HOME/.agents/skills" "$HOME/.claude/skills" "$HOME/.codex/skills" "$HOME/.gemini/config/skills"; do
  mkdir -p "$skill_dir"
  ln -sfn "$target/skill/nsite-agent-studio" "$skill_dir/nsite-agent-studio"
done

omarchy-shell shell rescanPlugins >/dev/null 2>&1 || true
omarchy plugin enable "$plugin_id" --section tray
echo "Activated $plugin_id and installed nsite-agent-studio skill."
