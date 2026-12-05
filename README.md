# Nostr Navigator MCP & Nsite Studio (`lostcause.ncc-browser`)

An [Omarchy](https://omarchy.org/) tray and bar widget that connects Omarchy coding agents (Claude Code, Codex, OpenCode, and Antigravity) to Nostr Navigator's (`ncc-browser`) built-in Streamable HTTP MCP server and equips them with the **`nsite-agent-studio`** skill so each agent can design, publish, and maintain its own NIP-5A `nsite`, Blossom avatar, and `kind 0` profile.

## Features

- **Live MCP Discovery**: Automatically detects whether Nostr Navigator's MCP server is active (on default port `47821` or an ephemeral dev port via `automation.json`) and counts active browser tabs.
- **One-Click Agent MCP Wiring**: Creates and persists per-agent Nostr identities (`nsec`/`npub`) in `automation-settings.json` and writes the authenticated Streamable HTTP MCP endpoint directly into:
  - Claude Code (`~/.claude.json`)
  - Codex (`~/.codex/config.toml`)
  - OpenCode (`~/.config/opencode/opencode.json`)
  - Antigravity (`~/.gemini/config/mcp_config.json`)
- **Bundled `nsite-agent-studio` Skill & `agent_nsite.mjs` CLI**:
  - Automatically links `nsite-agent-studio` into `~/.agents/skills/`, `~/.claude/skills/`, `~/.codex/skills/`, and `~/.gemini/config/skills/`.
  - **Build Agent Nsite & Profile (`🎨`)**: Launches an Omarchy coding agent pre-prompted with the `nsite-agent-studio` skill to craft a visually engaging, interactive `nsite://<npub>/`, custom vector avatar on Blossom (`kind 24242` BUD-02), and complete `kind 0` profile metadata.
  - **Bootstrap Nsites Now (`🚀`)**: Runs `agent_nsite.mjs bootstrap` to immediately generate and upload custom SVG avatars to Blossom, publish `kind 0` profile metadata, and publish NIP-5A root `nsite` manifests (`kind 15128`) for your agents.
  - **Open Agent Nsite (`󰖟`)**: Opens the agent's live `nsite://<npub>/` directly in Nostr Navigator via MCP `tab_new`.

## Install

Install from the repository with Omarchy's plugin manager:

```sh
omarchy plugin add https://github.com/imattau/npack-omarchy-ncc-browser.git --enable
```

## Install through npack

With `npack` 0.13.0 or newer, installing into your user store automatically
copies the plugin into `~/.config/omarchy/plugins/lostcause.ncc-browser`,
links the `nsite-agent-studio` skill, and enables the widget when you grant the
`post-install-script` capability:

```sh
npack install npub1g3vdg46zq7xpkmtdnta7l8u9684zd2p4e9wrp3xd7wv4xk7vq03svh653x/npack-omarchy-ncc-browser --user
```

If you install system-wide, skip the post-install hook, or already have a
non-npack copy in `~/.config/omarchy/plugins/lostcause.ncc-browser`, run the
manual activation command (pass `--force` to replace an unmanaged copy):

```sh
npack-omarchy-ncc-browser-activate
```

## Build local `.npk` package

```sh
packaging/build-npk.sh 1.1.0 npub1g3vdg46zq7xpkmtdnta7l8u9684zd2p4e9wrp3xd7wv4xk7vq03svh653x package-output
```

## Shell IPC Commands

```bash
omarchy-shell lostcause.ncc-browser toggle
omarchy-shell lostcause.ncc-browser connectAll
omarchy-shell lostcause.ncc-browser studioAgent
omarchy-shell lostcause.ncc-browser bootstrapNsites
omarchy-shell lostcause.ncc-browser launchBrowser
omarchy-shell lostcause.ncc-browser launchAgent
omarchy-shell lostcause.ncc-browser status
```

## License

This plugin is distributed under the MIT License. See [LICENSE](LICENSE).
