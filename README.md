# Nostr Navigator MCP (`lostcause.ncc-browser`)

An [Omarchy](https://omarchy.org/) tray and bar widget that connects Omarchy coding agents (Claude Code, Codex, OpenCode, and Antigravity) to Nostr Navigator's (`ncc-browser`) built-in Streamable HTTP MCP server, distributed via [npack](https://github.com/imattau/npack).

## Features

- **Live MCP Discovery**: Automatically detects whether Nostr Navigator's MCP server is active (on default port `47821` or an ephemeral dev port via `automation.json`) and counts active browser tabs.
- **One-Click Agent MCP Wiring**: Creates and persists per-agent Nostr identities (`nsec`/`npub`) in `automation-settings.json` and writes the authenticated Streamable HTTP MCP endpoint directly into:
  - Claude Code (`~/.claude.json`)
  - Codex (`~/.codex/config.toml`)
  - OpenCode (`~/.config/opencode/opencode.json`)
  - Antigravity (`~/.gemini/config/mcp_config.json`)
- **Launch & Drive**:
  - **Sync All Agents**: Wires every installed Omarchy coding agent to the active Nostr Navigator MCP server.
  - **Drive with Default Agent**: Syncs MCP credentials and opens an Omarchy agent terminal pre-prompted to inspect and drive Nostr Navigator tabs.
  - **Launch Browser (MCP)**: Starts Nostr Navigator with `NCC_AUTOMATION=1` so the MCP server is online immediately.
- **Keyboard & Tray Native**: Built on `qs.Ui`'s `KeyboardPanel`, `PanelHero`, `PanelKeyCatcher`, and `Commons.Translations` with full keyboard navigation (`j`/`k`, arrows, `Enter`, `s` to sync all, `b` to launch browser, `d` to drive with default agent).

## Install

Install from the repository with Omarchy's plugin manager:

```sh
omarchy plugin add https://github.com/imattau/npack-omarchy-ncc-browser.git --enable
```

## Install through npack

Install the package from your configured npack publisher and then activate it in Omarchy:

```sh
npack install npub1g3vdg46zq7xpkmtdnta7l8u9684zd2p4e9wrp3xd7wv4xk7vq03svh653x/npack-omarchy-ncc-browser --user
npack-omarchy-ncc-browser-activate
```

The activation command copies the plugin into Omarchy's user plugin directory (`~/.config/omarchy/plugins/lostcause.ncc-browser`) and enables it in the tray drawer. To remove the active plugin, run `omarchy plugin remove lostcause.ncc-browser` before removing the npack package.

## Build local `.npk` package

```sh
packaging/build-npk.sh 1.0.0 npub1g3vdg46zq7xpkmtdnta7l8u9684zd2p4e9wrp3xd7wv4xk7vq03svh653x package-output
```

## Shell IPC Commands

```bash
omarchy-shell lostcause.ncc-browser toggle
omarchy-shell lostcause.ncc-browser connectAll
omarchy-shell lostcause.ncc-browser launchBrowser
omarchy-shell lostcause.ncc-browser launchAgent
omarchy-shell lostcause.ncc-browser status
```

## License

This plugin is distributed under the MIT License. See [LICENSE](LICENSE).
