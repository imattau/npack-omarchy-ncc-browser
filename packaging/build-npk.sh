#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: packaging/build-npk.sh VERSION PUBLISHER OUTPUT_DIR" >&2
  exit 2
fi

version=$1
publisher=$2
output_dir=$(mkdir -p "$3" && cd "$3" && pwd)
repo_root=$(cd "$(dirname "$0")/.." && pwd)
npack_bin=${NPACK_BIN:-$(command -v npack || true)}

[[ -n "$npack_bin" && -x "$npack_bin" ]] || { echo "npack executable not found; set NPACK_BIN" >&2; exit 1; }
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

work=$(mktemp -d)
cleanup() { rm -rf -- "$work"; }
trap cleanup EXIT

root="$work/root"
mkdir -p "$root/bin" "$root/share/npack-omarchy-ncc-browser/plugin/i18n" \
  "$root/share/npack-omarchy-ncc-browser/plugin/skill/nsite-agent-studio" \
  "$root/share/icons/hicolor/scalable/apps"

install -m 0755 "$repo_root/packaging/activate-plugin.sh" "$root/bin/npack-omarchy-ncc-browser-activate"
install -m 0755 "$repo_root/packaging/post-install.sh" "$root/share/npack-omarchy-ncc-browser/post-install.sh"
install -m 0755 "$repo_root/ncc_mcp.py" "$root/share/npack-omarchy-ncc-browser/plugin/ncc_mcp.py"
install -m 0755 "$repo_root/agent_nsite.mjs" "$root/share/npack-omarchy-ncc-browser/plugin/agent_nsite.mjs"
install -m 0644 \
  "$repo_root/manifest.json" \
  "$repo_root/Panel.qml" \
  "$repo_root/NccIcon.qml" \
  "$repo_root/Model.js" \
  "$repo_root/Model.test.js" \
  "$repo_root/LICENSE" \
  "$repo_root/README.md" \
  "$root/share/npack-omarchy-ncc-browser/plugin/"
install -m 0644 "$repo_root/i18n/en.json" "$root/share/npack-omarchy-ncc-browser/plugin/i18n/"
install -m 0644 "$repo_root/skill/nsite-agent-studio/SKILL.md" \
  "$root/share/npack-omarchy-ncc-browser/plugin/skill/nsite-agent-studio/SKILL.md"
install -m 0644 "$repo_root/packaging/npack-omarchy-ncc-browser.svg" \
  "$root/share/icons/hicolor/scalable/apps/npack-omarchy-ncc-browser.svg"

manifest="$work/npack-omarchy-ncc-browser.json"
jq -n \
  --arg publisher "$publisher" \
  --arg version "$version" \
  --arg artifact "npack-omarchy-ncc-browser-${version}-linux-any.npk" \
  --arg date "$(date -u +%F)" \
  '{publisher:$publisher,name:"npack-omarchy-ncc-browser",version:$version,
    artifact:$artifact,sha256:"",dependencies:[],conflicts:[],os:"linux",arch:"any",format:"npk",
    runtime_requires:[],provides:[],
    post_install:[{action:"run-script",path:"share/npack-omarchy-ncc-browser/post-install.sh"}],
    app:{summary:"Connect Omarchy coding agents to Nostr Navigator MCP and Nsite Studio",
      description:"An Omarchy tray and bar plugin that connects Omarchy coding agents (Claude Code, Codex, OpenCode, Antigravity) to Nostr Navigator’s built-in Streamable HTTP MCP server, ships the nsite-agent-studio skill and agent_nsite.mjs CLI so agents can design and publish visually engaging NIP-5A nsites, Blossom avatars, and kind-0 profiles, and launches browser or agent sessions. Requires npack 0.13.0 or newer. Install with npack --user and allow post-install-script to add and enable the widget automatically. A system install or a pre-existing unmanaged copy needs npack-omarchy-ncc-browser-activate.",
      homepage:"https://github.com/imattau/npack-omarchy-ncc-browser",license:"MIT",
      categories:["Omarchy-Plugins","Development","Network"],
      icon:"share/icons/hicolor/scalable/apps/npack-omarchy-ncc-browser.svg",
      release_date:$date}}' > "$manifest"

mkdir -p "$root/.npack"
cp "$manifest" "$root/.npack/manifest.json"
cat > "$root/.npack/path-allow.txt" <<'ALLOW'
/tmp
ALLOW

"$npack_bin" pack "$root" --output "$output_dir/npack-omarchy-ncc-browser-${version}-linux-any.npk" --strict
"$npack_bin" manifest "$output_dir/npack-omarchy-ncc-browser-${version}-linux-any.npk" \
  --output "$output_dir/npack-omarchy-ncc-browser-${version}.manifest.json"
(
  cd "$output_dir"
  sha256sum "npack-omarchy-ncc-browser-${version}-linux-any.npk" > SHA256SUMS
)
