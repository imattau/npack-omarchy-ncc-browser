#!/usr/bin/env python3
"""
Nostr Navigator (ncc-browser) MCP Bridge & Controller for Omarchy Shell.
Discovers running and configured Nostr Navigator MCP endpoints, manages per-agent
Nostr identities in automation-settings.json, wires Omarchy coding agents (Claude Code,
Codex, OpenCode, Antigravity) to the MCP endpoint, and launches browser/agent sessions.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

HOME = Path(os.environ.get("HOME", str(Path.home())))
CONFIG_HOME = Path(os.environ.get("XDG_CONFIG_HOME", str(HOME / ".config")))
STATE_HOME = Path(os.environ.get("XDG_STATE_HOME", str(HOME / ".local/state")))
DEFAULT_WORKSPACE = HOME / "workspace" / "ncc-browser"
DEFAULT_PROFILE = CONFIG_HOME / "NCC Browser"
DEFAULT_PORT = 47821
DEFAULT_URL = f"http://127.0.0.1:{DEFAULT_PORT}/mcp"
PLUGIN_DIR = Path(__file__).resolve().parent
NSITE_CLI = PLUGIN_DIR / "agent_nsite.mjs"
SKILL_SOURCE = PLUGIN_DIR / "skill" / "nsite-agent-studio"
NSITE_CACHE_FILE = STATE_HOME / "omarchy" / "nsites" / "agent_status_cache.json"

AGENT_SPECS = [
    {
        "id": "claude",
        "name": "Claude Code",
        "identityName": "Claude Code",
        "binary": "claude",
        "configPath": "~/.claude.json",
    },
    {
        "id": "codex",
        "name": "Codex",
        "identityName": "Codex",
        "binary": "codex",
        "configPath": "~/.codex/config.toml",
    },
    {
        "id": "opencode",
        "name": "OpenCode",
        "identityName": "Opencode",
        "binary": "opencode",
        "configPath": "~/.config/opencode/opencode.json",
    },
    {
        "id": "agy",
        "name": "Antigravity",
        "identityName": "Antigravity",
        "binary": "agy",
        "configPath": "~/.gemini/config/mcp_config.json",
    },
]


def safe_str(val, max_len=240):
    if val is None:
        return ""
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", str(val)).strip()
    return s[:max_len]


def atomic_write_json(path: Path, data, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent), text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        try:
            os.chmod(tmp_path, mode)
        except OSError:
            pass
        os.replace(tmp_path, str(path))
    finally:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def atomic_write_text(path: Path, content: str, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent), text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
            if not content.endswith("\n"):
                f.write("\n")
        try:
            os.chmod(tmp_path, mode)
        except OSError:
            pass
        os.replace(tmp_path, str(path))
    finally:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def detect_default_agent() -> str:
    try:
        res = subprocess.run(
            ["omarchy-default-agent"],
            capture_output=True,
            text=True,
            timeout=2,
        )
        out = res.stdout.strip()
        if out:
            return safe_str(out, 32)
    except Exception:
        pass
    return "agy"


def is_agent_installed(binary: str) -> bool:
    if shutil.which(binary):
        return True
    for candidate in (
        HOME / ".local" / "bin" / binary,
        HOME / ".local" / "share" / "mise" / "command-wrappers" / "bin" / binary,
        HOME / ".local" / "share" / "mise" / "shims" / binary,
    ):
        if candidate.exists():
            return True
    return False


def discover_browser_processes():
    """Return running ncc-browser / electron processes and any custom user-data-dir."""
    running = False
    user_data_dirs = []
    try:
        res = subprocess.run(
            ["ps", "-eo", "pid,args"],
            capture_output=True,
            text=True,
            timeout=2,
        )
        for line in res.stdout.splitlines():
            if "ncc-browser" in line or "nostr-navigator" in line:
                if "ncc_mcp.py" in line or "grep" in line:
                    continue
                if "electron" in line or "/ncc-browser" in line or "nostr-navigator" in line:
                    running = True
                    m = re.search(r"--user-data-dir=([^\s]+)", line)
                    if m:
                        p = Path(m.group(1))
                        if p not in user_data_dirs:
                            user_data_dirs.append(p)
    except Exception:
        pass
    return running, user_data_dirs


def find_active_automation_info(extra_dirs=None):
    """Locate a live automation.json from the default profile or active dev profiles."""
    candidates = [DEFAULT_PROFILE / "automation.json"]
    if extra_dirs:
        for d in extra_dirs:
            candidates.insert(0, Path(d) / "automation.json")
    for tmp_cand in sorted(Path("/tmp").glob("ncc*/automation.json"), key=lambda p: p.stat().st_mtime if p.exists() else 0, reverse=True):
        if tmp_cand not in candidates:
            candidates.append(tmp_cand)

    for info_file in candidates:
        if info_file.is_file():
            try:
                data = json.loads(info_file.read_text(encoding="utf-8"))
                url = safe_str(data.get("url"), 128)
                agents = data.get("agents") if isinstance(data.get("agents"), list) else []
                if re.match(r"^http://(127\.0\.0\.1|localhost):\d{2,5}/mcp$", url):
                    return {
                        "infoFile": str(info_file),
                        "profileDir": str(info_file.parent),
                        "url": url,
                        "agents": agents,
                    }
            except Exception:
                pass
    return None


def probe_mcp_server(url: str, nsec: str):
    """Ping the MCP server and query open tab count if reachable."""
    if not url or not nsec:
        return False, 0
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {nsec}",
        "Host": url.split("//", 1)[-1].split("/", 1)[0],
    }
    try:
        req = urllib.request.Request(
            url,
            data=json.dumps({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": "tabs_list", "arguments": {}},
            }).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=1.2) as resp:
            if resp.status == 200:
                body = json.loads(resp.read().decode("utf-8", errors="replace"))
                tab_count = 0
                try:
                    content = body.get("result", {}).get("content", [])
                    if content and isinstance(content[0].get("text"), str):
                        parsed_text = json.loads(content[0]["text"])
                        if isinstance(parsed_text, list):
                            tab_count = len(parsed_text)
                        elif isinstance(parsed_text, dict) and isinstance(parsed_text.get("tabs"), list):
                            tab_count = len(parsed_text["tabs"])
                except Exception:
                    pass
                return True, tab_count
    except urllib.error.HTTPError as e:
        # Even a 401/403/405 proves the HTTP server is listening on that port
        if e.code in (400, 401, 403, 405):
            return True, 0
    except Exception:
        pass
    return False, 0


def generate_nostr_identity(workspace_dir: Path):
    """Generate a valid Nostr keypair (nsec, pubkey, npub) using ncc-browser's nostr-tools."""
    node_bin = shutil.which("node")
    if node_bin and (workspace_dir / "node_modules" / "nostr-tools").is_dir():
        script = (
            "const { generateSecretKey, getPublicKey, nip19 } = require('./node_modules/nostr-tools');"
            "const sk = generateSecretKey();"
            "const pk = getPublicKey(sk);"
            "console.log(JSON.stringify({nsec: nip19.nsecEncode(sk), pubkey: pk, npub: nip19.npubEncode(pk)}));"
        )
        try:
            res = subprocess.run(
                [node_bin, "-e", script],
                cwd=str(workspace_dir),
                capture_output=True,
                text=True,
                timeout=4,
            )
            if res.returncode == 0 and res.stdout.strip():
                data = json.loads(res.stdout.strip().splitlines()[-1])
                if data.get("nsec", "").startswith("nsec1"):
                    return data
        except Exception:
            pass
    # Fallback 64-hex secret token if node is unavailable
    raw_hex = os.urandom(32).hex()
    return {"nsec": raw_hex, "pubkey": None, "npub": None}


def load_automation_settings(profile_dir: Path):
    settings_path = profile_dir / "automation-settings.json"
    if settings_path.is_file():
        try:
            data = json.loads(settings_path.read_text(encoding="utf-8"))
            enabled = data.get("enabled") is True
            agents = data.get("agents") if isinstance(data.get("agents"), list) else []
            return {"enabled": enabled, "agents": agents}, settings_path
        except Exception:
            pass
    return {"enabled": True, "agents": []}, settings_path


def ensure_agent_identity(settings_data: dict, name: str, workspace_dir: Path):
    """Find or create a named agent identity in automation-settings.json."""
    agents = settings_data.setdefault("agents", [])
    target_lower = name.strip().lower()
    for agent in agents:
        if str(agent.get("name", "")).strip().lower() == target_lower:
            return agent, False
    # Also check prefix match (e.g. "Claude" -> "Claude Code")
    for agent in agents:
        aname = str(agent.get("name", "")).strip().lower()
        if target_lower in aname or aname in target_lower:
            return agent, False

    ident = generate_nostr_identity(workspace_dir)
    new_agent = {
        "id": str(uuid.uuid4()),
        "name": name.strip() or "Agent",
        "nsec": ident["nsec"],
        "pubkey": ident.get("pubkey"),
        "npub": ident.get("npub"),
        "passwordEntryId": None,
        "createdAt": int(time.time()),
    }
    agents.append(new_agent)
    return new_agent, True


def read_claude_mcp_status(expected_url: str, expected_nsec: str):
    path = HOME / ".claude.json"
    if not path.is_file():
        return False, False
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        # Check top-level mcpServers and project-level mcpServers
        servers = []
        top = data.get("mcpServers", {})
        if isinstance(top, dict) and "ncc-browser" in top:
            servers.append(top["ncc-browser"])
        projects = data.get("projects", {})
        if isinstance(projects, dict):
            for proj in projects.values():
                if isinstance(proj, dict):
                    pmcp = proj.get("mcpServers", {})
                    if isinstance(pmcp, dict) and "ncc-browser" in pmcp:
                        servers.append(pmcp["ncc-browser"])
        if not servers:
            return False, False
        for srv in servers:
            url = srv.get("url", "")
            auth = srv.get("headers", {}).get("Authorization", "")
            if url == expected_url and auth == f"Bearer {expected_nsec}":
                return True, True
        return True, False
    except Exception:
        return False, False


def write_claude_mcp_config(url: str, nsec: str, workspace_dir: Path):
    path = HOME / ".claude.json"
    data = {}
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            data = {}
    entry = {
        "type": "http",
        "url": url,
        "headers": {
            "Authorization": f"Bearer {nsec}",
        },
    }
    if not isinstance(data.get("mcpServers"), dict):
        data["mcpServers"] = {}
    data["mcpServers"]["ncc-browser"] = entry

    if isinstance(data.get("projects"), dict):
        for proj_key in (str(workspace_dir), str(HOME / "Work")):
            if proj_key in data["projects"] and isinstance(data["projects"][proj_key], dict):
                if not isinstance(data["projects"][proj_key].get("mcpServers"), dict):
                    data["projects"][proj_key]["mcpServers"] = {}
                data["projects"][proj_key]["mcpServers"]["ncc-browser"] = entry

    atomic_write_json(path, data, mode=0o600)


def read_codex_mcp_status(expected_url: str, expected_nsec: str):
    path = HOME / ".codex" / "config.toml"
    if not path.is_file():
        return False, False
    try:
        text = path.read_text(encoding="utf-8")
        if "[mcp_servers.ncc_browser]" not in text and "[mcp_servers.ncc-browser]" not in text:
            return False, False
        url_ok = f'url = "{expected_url}"' in text
        auth_ok = f'Authorization = "Bearer {expected_nsec}"' in text
        return True, (url_ok and auth_ok)
    except Exception:
        return False, False


def write_codex_mcp_config(url: str, nsec: str):
    path = HOME / ".codex" / "config.toml"
    text = path.read_text(encoding="utf-8") if path.is_file() else ""
    # Remove existing [mcp_servers.ncc_browser] and [mcp_servers.ncc_browser.http_headers] sections
    pattern = re.compile(
        r"^\[mcp_servers\.ncc[_-]browser(?:\.http_headers)?\]\n(?:(?!\[).*\n?)*",
        re.MULTILINE,
    )
    cleaned = pattern.sub("", text).rstrip()
    block = (
        f'\n\n[mcp_servers.ncc_browser]\n'
        f'url = "{url}"\n\n'
        f'[mcp_servers.ncc_browser.http_headers]\n'
        f'Authorization = "Bearer {nsec}"\n'
    )
    atomic_write_text(path, (cleaned + block).lstrip("\n"), mode=0o600)


def read_opencode_mcp_status(expected_url: str, expected_nsec: str):
    path = CONFIG_HOME / "opencode" / "opencode.json"
    if not path.is_file():
        return False, False
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        srv = data.get("mcp", {}).get("servers", {}).get("ncc-browser")
        if not isinstance(srv, dict):
            return False, False
        url = srv.get("url", "")
        auth = srv.get("headers", {}).get("Authorization", "")
        return True, (url == expected_url and auth == f"Bearer {expected_nsec}")
    except Exception:
        return False, False


def write_opencode_mcp_config(url: str, nsec: str):
    path = CONFIG_HOME / "opencode" / "opencode.json"
    data = {"$schema": "https://opencode.ai/config.json"}
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    if not isinstance(data.get("mcp"), dict):
        data["mcp"] = {}
    if not isinstance(data["mcp"].get("servers"), dict):
        data["mcp"]["servers"] = {}
    data["mcp"]["servers"]["ncc-browser"] = {
        "type": "remote",
        "url": url,
        "oauth": False,
        "headers": {
            "Authorization": f"Bearer {nsec}",
        },
    }
    atomic_write_json(path, data, mode=0o600)


def read_agy_mcp_status(expected_url: str, expected_nsec: str):
    path = HOME / ".gemini" / "config" / "mcp_config.json"
    if not path.is_file():
        return False, False
    try:
        raw = path.read_text(encoding="utf-8").strip()
        if not raw:
            return False, False
        data = json.loads(raw)
        srv = data.get("mcpServers", {}).get("ncc-browser")
        if not isinstance(srv, dict):
            return False, False
        url = srv.get("url", "")
        auth = srv.get("headers", {}).get("Authorization", "")
        return True, (url == expected_url and auth == f"Bearer {expected_nsec}")
    except Exception:
        return False, False


def write_agy_mcp_config(url: str, nsec: str):
    path = HOME / ".gemini" / "config" / "mcp_config.json"
    data = {}
    if path.is_file():
        try:
            raw = path.read_text(encoding="utf-8").strip()
            if raw:
                data = json.loads(raw)
        except Exception:
            data = {}
    if not isinstance(data.get("mcpServers"), dict):
        data["mcpServers"] = {}
    data["mcpServers"]["ncc-browser"] = {
        "url": url,
        "headers": {
            "Authorization": f"Bearer {nsec}",
        },
    }
    atomic_write_json(path, data, mode=0o600)


def any_mcp_status(reader_fn, mcp_url: str, acceptable_nsecs: set):
    if not acceptable_nsecs:
        return reader_fn(mcp_url, "")
    any_conn = False
    for nsec in acceptable_nsecs:
        conn, sync = reader_fn(mcp_url, nsec)
        if conn:
            any_conn = True
        if conn and sync:
            return True, True
    return any_conn, False


def format_connect_command(agent_id: str, url: str, nsec: str, masked=False) -> str:
    token = f"{nsec[:9]}••••••••" if (masked and len(nsec) > 12) else nsec
    if agent_id == "claude":
        return f'claude mcp add --transport http ncc-browser {url} --header "Authorization: Bearer {token}"'
    if agent_id == "codex":
        return f'codex mcp add ncc_browser --url {url} --header "Authorization: Bearer {token}"'
    if agent_id == "opencode":
        return f'opencode mcp add ncc-browser {url} --header "Authorization: Bearer {token}"'
    return f'claude mcp add --transport http ncc-browser {url} --header "Authorization: Bearer {token}"'


def ensure_skill_links() -> bool:
    if not (SKILL_SOURCE / "SKILL.md").is_file():
        return False
    linked = False
    for target_root in (
        HOME / ".agents" / "skills",
        HOME / ".claude" / "skills",
        HOME / ".codex" / "skills",
        HOME / ".gemini" / "config" / "skills",
    ):
        try:
            target_root.mkdir(parents=True, exist_ok=True)
            link_path = target_root / "nsite-agent-studio"
            if link_path.is_symlink() or not link_path.exists():
                if link_path.is_symlink() and link_path.resolve() == SKILL_SOURCE.resolve():
                    linked = True
                    continue
                if link_path.is_symlink():
                    link_path.unlink()
                link_path.symlink_to(SKILL_SOURCE)
                linked = True
        except Exception:
            pass
    return linked


def load_nsite_cache():
    if NSITE_CACHE_FILE.is_file():
        try:
            return json.loads(NSITE_CACHE_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_nsite_cache(cache_data: dict):
    try:
        atomic_write_json(NSITE_CACHE_FILE, cache_data, mode=0o600)
    except Exception:
        pass


def build_status(workspace_dir: Path, feedback: str = ""):
    skill_installed = ensure_skill_links()
    nsite_cache = load_nsite_cache()
    proc_running, extra_dirs = discover_browser_processes()
    active_info = find_active_automation_info(extra_dirs)

    profile_dir = Path(active_info["profileDir"]) if active_info else DEFAULT_PROFILE
    settings_data, settings_path = load_automation_settings(profile_dir)

    # Also merge default profile agents if currently running a temporary dev profile
    default_settings, default_settings_path = load_automation_settings(DEFAULT_PROFILE)

    mcp_url = active_info["url"] if active_info else DEFAULT_URL
    m = re.search(r":(\d{2,5})/mcp$", mcp_url)
    port = int(m.group(1)) if m else DEFAULT_PORT

    # Probe live HTTP MCP endpoint
    probe_nsec = ""
    if active_info and active_info.get("agents"):
        probe_nsec = str(active_info["agents"][0].get("nsec", ""))
    elif settings_data.get("agents"):
        probe_nsec = str(settings_data["agents"][0].get("nsec", ""))
    elif default_settings.get("agents"):
        probe_nsec = str(default_settings["agents"][0].get("nsec", ""))

    live, tab_count = probe_mcp_server(mcp_url, probe_nsec)
    enabled = settings_data.get("enabled") is True or default_settings.get("enabled") is True or live

    default_agent = detect_default_agent()

    # Ensure we know the identity mapping for each Omarchy agent
    # Combine active profile agents and default profile agents for lookup, deduplicating by name
    all_identities = []
    seen_names = set()
    for b_agent in list(settings_data.get("agents", [])) + list(default_settings.get("agents", [])):
        bname_key = str(b_agent.get("name", "")).strip().lower()
        if bname_key and bname_key not in seen_names:
            seen_names.add(bname_key)
            all_identities.append(b_agent)

    active_live_nsec = ""
    if active_info and active_info.get("agents") and len(active_info["agents"]) == 1 and str(profile_dir).startswith("/tmp"):
        active_live_nsec = str(active_info["agents"][0].get("nsec", ""))

    omarchy_agents = []
    for spec in AGENT_SPECS:
        aid = spec["id"]
        installed = is_agent_installed(spec["binary"])
        # Match browser identity by name or fallback to first available
        matched = None
        for b_agent in all_identities:
            bname = str(b_agent.get("name", "")).strip().lower()
            if bname == spec["identityName"].lower() or aid in bname:
                matched = b_agent
                break
        if not matched and all_identities:
            matched = all_identities[0]

        expected_nsec = str(matched.get("nsec", "")) if matched else ""
        acceptable_nsecs = {s for s in (expected_nsec, active_live_nsec) if s}
        npub = str(matched.get("npub") or "") if matched else ""
        b_id = str(matched.get("id") or "") if matched else ""

        if aid == "claude":
            connected, in_sync = any_mcp_status(read_claude_mcp_status, mcp_url, acceptable_nsecs)
        elif aid == "codex":
            connected, in_sync = any_mcp_status(read_codex_mcp_status, mcp_url, acceptable_nsecs)
        elif aid == "opencode":
            connected, in_sync = any_mcp_status(read_opencode_mcp_status, mcp_url, acceptable_nsecs)
        elif aid == "agy":
            connected, in_sync = any_mcp_status(read_agy_mcp_status, mcp_url, acceptable_nsecs)
        else:
            connected, in_sync = False, False

        cached_entry = nsite_cache.get(npub) or nsite_cache.get(aid) or {}
        local_nsite_dir = STATE_HOME / "omarchy" / "nsites" / spec["identityName"].lower().replace(" ", "-")
        has_local_nsite = (local_nsite_dir / "index.html").is_file()
        nsite_addr = cached_entry.get("nsiteAddress") or (f"nsite://{npub}/" if (has_local_nsite and npub) else "")

        omarchy_agents.append({
            "id": aid,
            "name": spec["name"],
            "installed": installed,
            "connected": connected,
            "inSync": connected and in_sync and bool(expected_nsec),
            "isDefault": (aid == default_agent),
            "npub": safe_str(npub, 90),
            "browserAgentId": safe_str(b_id, 64),
            "configPath": spec["configPath"],
            "connectCommand": format_connect_command(aid, mcp_url, expected_nsec, masked=True) if expected_nsec else "",
            "hasProfile": bool(cached_entry.get("hasProfile") or has_local_nsite),
            "hasPicture": bool(cached_entry.get("hasPicture") or has_local_nsite),
            "hasNsite": bool(cached_entry.get("hasNsite") or has_local_nsite),
            "nsiteAddress": safe_str(nsite_addr, 128),
        })

    browser_identities = []
    for b_agent in all_identities[:16]:
        b_nsec = str(b_agent.get("nsec", ""))
        browser_identities.append({
            "id": safe_str(b_agent.get("id"), 64),
            "name": safe_str(b_agent.get("name", "Agent"), 64),
            "npub": safe_str(b_agent.get("npub") or "", 90),
            "maskedCommand": format_connect_command("claude", mcp_url, b_nsec, masked=True),
        })

    profile_label = "Dev Profile" if str(profile_dir).startswith("/tmp") else "NCC Browser"

    return {
        "live": live,
        "browserRunning": proc_running or live,
        "enabled": enabled,
        "skillInstalled": skill_installed,
        "mode": "live" if live else ("ready" if enabled else "offline"),
        "mcpUrl": mcp_url,
        "port": port,
        "profileLabel": profile_label,
        "tabCount": tab_count,
        "defaultAgent": default_agent,
        "omarchyAgents": omarchy_agents,
        "browserIdentities": browser_identities,
        "feedback": safe_str(feedback, 200),
    }


def cmd_connect_agent(target_id: str, workspace_dir: Path):
    """Ensure browser automation is enabled, create/find agent identity, and wire MCP config."""
    _, extra_dirs = discover_browser_processes()
    active_info = find_active_automation_info(extra_dirs)
    profile_dir = Path(active_info["profileDir"]) if active_info else DEFAULT_PROFILE
    mcp_url = active_info["url"] if active_info else DEFAULT_URL

    # Update both the active profile and the default profile so credentials persist
    profiles_to_update = [DEFAULT_PROFILE]
    if profile_dir != DEFAULT_PROFILE and profile_dir.is_dir():
        profiles_to_update.insert(0, profile_dir)

    targets = [s for s in AGENT_SPECS if target_id in ("all", s["id"])]
    if not targets:
        targets = AGENT_SPECS

    synced_names = []
    for spec in targets:
        aid = spec["id"]
        chosen_agent = None
        for pdir in profiles_to_update:
            s_data, s_path = load_automation_settings(pdir)
            s_data["enabled"] = True
            agent_rec, _ = ensure_agent_identity(s_data, spec["identityName"], workspace_dir)
            if chosen_agent is None:
                chosen_agent = agent_rec
            else:
                # Keep the same nsec/npub across profiles if we just created it
                agent_rec["nsec"] = chosen_agent["nsec"]
                agent_rec["npub"] = chosen_agent.get("npub")
                agent_rec["pubkey"] = chosen_agent.get("pubkey")
            atomic_write_json(s_path, s_data, mode=0o600)

        # If an active automation.json exists and corresponds to a live server, use its agent nsec if only 1 exists
        nsec = chosen_agent["nsec"]
        if active_info and active_info.get("agents"):
            active_list = active_info["agents"]
            matched_active = next((a for a in active_list if a.get("id") == chosen_agent.get("id")), None)
            if not matched_active and str(profile_dir).startswith("/tmp") and len(active_list) == 1:
                # Temporary dev profile with a single ephemeral agent
                nsec = active_list[0].get("nsec", nsec)

        if aid == "claude":
            write_claude_mcp_config(mcp_url, nsec, workspace_dir)
        elif aid == "codex":
            write_codex_mcp_config(mcp_url, nsec)
        elif aid == "opencode":
            write_opencode_mcp_config(mcp_url, nsec)
        elif aid == "agy":
            write_agy_mcp_config(mcp_url, nsec)
        synced_names.append(spec["name"])

    msg = f"Synced MCP ({mcp_url}) to {', '.join(synced_names)}"
    print(json.dumps(build_status(workspace_dir, feedback=msg)))


def cmd_toggle_enabled(enable: bool, workspace_dir: Path):
    s_data, s_path = load_automation_settings(DEFAULT_PROFILE)
    s_data["enabled"] = enable
    if enable and not s_data.get("agents"):
        for spec in AGENT_SPECS:
            ensure_agent_identity(s_data, spec["identityName"], workspace_dir)
    atomic_write_json(s_path, s_data, mode=0o600)
    state_label = "enabled" if enable else "disabled"
    print(json.dumps(build_status(workspace_dir, feedback=f"Agent control {state_label} in profile")))


def cmd_copy_command(target_id: str, workspace_dir: Path):
    _, extra_dirs = discover_browser_processes()
    active_info = find_active_automation_info(extra_dirs)
    mcp_url = active_info["url"] if active_info else DEFAULT_URL
    profile_dir = Path(active_info["profileDir"]) if active_info else DEFAULT_PROFILE
    s_data, s_path = load_automation_settings(profile_dir)

    if target_id == "url":
        copy_to_clipboard(mcp_url)
        print(json.dumps(build_status(workspace_dir, feedback=f"Copied {mcp_url}")))
        return

    # Find matching agent or browser identity
    nsec = ""
    label = target_id
    for b_agent in s_data.get("agents", []):
        if b_agent.get("id") == target_id or str(b_agent.get("name", "")).lower() == target_id.lower():
            nsec = str(b_agent.get("nsec", ""))
            label = str(b_agent.get("name", target_id))
            break

    if not nsec:
        spec = next((s for s in AGENT_SPECS if s["id"] == target_id), None)
        ident_name = spec["identityName"] if spec else "Agent"
        agent_rec, created = ensure_agent_identity(s_data, ident_name, workspace_dir)
        if created:
            s_data["enabled"] = True
            atomic_write_json(s_path, s_data, mode=0o600)
        nsec = str(agent_rec.get("nsec", ""))
        label = spec["name"] if spec else ident_name

    cmd_str = format_connect_command(target_id, mcp_url, nsec, masked=False)
    copy_to_clipboard(cmd_str)
    print(json.dumps(build_status(workspace_dir, feedback=f"Copied MCP command for {label}")))


def copy_to_clipboard(text: str):
    try:
        subprocess.run(["wl-copy"], input=text, text=True, timeout=2)
    except Exception:
        pass


def cmd_launch_browser(mode: str, workspace_dir: Path):
    """Launch Nostr Navigator with NCC_AUTOMATION=1."""
    # Ensure automation is enabled and agents are synced first
    s_data, s_path = load_automation_settings(DEFAULT_PROFILE)
    s_data["enabled"] = True
    for spec in AGENT_SPECS:
        ensure_agent_identity(s_data, spec["identityName"], workspace_dir)
    atomic_write_json(s_path, s_data, mode=0o600)

    env = dict(os.environ, NCC_AUTOMATION="1")
    installed_bin = HOME / ".local" / "bin" / "ncc-browser"

    if mode == "dev" or (mode == "auto" and not installed_bin.is_file()):
        if (workspace_dir / "package.json").is_file():
            subprocess.Popen(
                ["npm", "run", "dev"],
                cwd=str(workspace_dir),
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            msg = "Launching ncc-browser dev server with NCC_AUTOMATION=1"
        else:
            msg = f"Workspace not found at {workspace_dir}"
    else:
        cmd = [str(installed_bin)] if installed_bin.is_file() else ["ncc-browser"]
        subprocess.Popen(
            cmd,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        msg = "Launching Nostr Navigator with MCP server enabled"

    print(json.dumps(build_status(workspace_dir, feedback=msg)))


def launch_agent_with_prompt(agent_id: str, prompt: str, workspace_dir: Path):
    if agent_id in ("", "default"):
        agent_id = detect_default_agent()

    old_stdout = sys.stdout
    try:
        sys.stdout = open(os.devnull, "w")
        cmd_connect_agent(agent_id, workspace_dir)
    finally:
        sys.stdout.close()
        sys.stdout = old_stdout

    status = build_status(workspace_dir)
    cwd = str(workspace_dir) if workspace_dir.is_dir() else str(HOME)
    if agent_id == status["defaultAgent"] and shutil.which("omarchy-agent-prompt"):
        subprocess.Popen(
            ["omarchy-agent-prompt", prompt],
            cwd=cwd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    else:
        if agent_id == "claude":
            argv = ["omarchy-launch-tui", "--app-id=org.omarchy.agent", "claude", "--permission-mode", "auto", "--", prompt]
        elif agent_id == "codex":
            argv = ["omarchy-launch-tui", "--app-id=org.omarchy.agent", "codex", "--approve-for-me", "--", prompt]
        elif agent_id == "opencode":
            argv = ["omarchy-launch-tui", "--app-id=org.omarchy.agent", "opencode", "--auto", "--prompt", prompt]
        elif agent_id == "agy":
            argv = ["omarchy-launch-tui", "--app-id=org.omarchy.agent", "agy", "--dangerously-skip-permissions", "--prompt-interactive", prompt]
        else:
            argv = ["omarchy-agent-prompt", prompt]
        subprocess.Popen(
            argv,
            cwd=cwd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    return agent_id


def cmd_launch_agent(agent_id: str, workspace_dir: Path):
    """Sync the agent's MCP config, then launch the agent in an Omarchy TUI terminal."""
    status = build_status(workspace_dir)
    mcp_url = status["mcpUrl"]
    prompt = (
        f"You are connected to Nostr Navigator (ncc-browser) via its built-in MCP server at {mcp_url}. "
        f"First call tabs_list to inspect open tabs (or tab_new to open a tab bound to your Nostr identity), "
        f"then let me know you are ready to browse or drive Nostr sites."
    )
    resolved_id = launch_agent_with_prompt(agent_id, prompt, workspace_dir)
    print(json.dumps(build_status(workspace_dir, feedback=f"Launched {resolved_id} connected to Nostr Navigator MCP")))


def cmd_studio_agent(agent_id: str, workspace_dir: Path):
    """Launch the agent pre-prompted with the nsite-agent-studio skill to build its nsite & profile."""
    if agent_id in ("", "default"):
        agent_id = detect_default_agent()
    status = build_status(workspace_dir)
    mcp_url = status["mcpUrl"]
    agent_info = next((a for a in status["omarchyAgents"] if a["id"] == agent_id), None)
    agent_name = agent_info["name"] if agent_info else agent_id
    npub = agent_info["npub"] if agent_info else ""
    skill_md = SKILL_SOURCE / "SKILL.md"
    prompt = (
        f"Activate and read the `nsite-agent-studio` skill ({skill_md}). "
        f"You are {agent_name} (Nostr identity: {npub}), connected to Nostr Navigator's MCP server at {mcp_url}. "
        f"1) Complete your Nostr kind-0 profile (name, display_name, rich bio, website) and design/upload a custom SVG avatar to Blossom using `{NSITE_CLI}`. "
        f"2) Design and publish a visually engaging, interactive root nsite (`nsite://{npub}/`) showcasing your capabilities, live Nostr WebSocket dispatches, and custom vector artwork. "
        f"3) Open `nsite://{npub}/` in Nostr Navigator via the `tab_new` MCP tool and verify its layout and console logs."
    )
    resolved_id = launch_agent_with_prompt(agent_id, prompt, workspace_dir)
    print(json.dumps(build_status(workspace_dir, feedback=f"Launched {resolved_id} Nsite & Profile Studio")))


def cmd_bootstrap_nsite(agent_id: str, workspace_dir: Path):
    """Run agent_nsite.mjs bootstrap to immediately publish the agent's avatar, kind-0 profile, and root nsite."""
    targets = [s["id"] for s in AGENT_SPECS] if agent_id == "all" else [agent_id if agent_id != "default" else detect_default_agent()]
    cache = load_nsite_cache()
    published = []
    for aid in targets:
        spec = next((s for s in AGENT_SPECS if s["id"] == aid), None)
        ident_name = spec["identityName"] if spec else aid
        try:
            res = subprocess.run(
                ["node", str(NSITE_CLI), "bootstrap", ident_name],
                cwd=str(workspace_dir),
                capture_output=True,
                text=True,
                timeout=35,
            )
            if res.returncode == 0 and res.stdout.strip():
                out = json.loads(res.stdout.strip())
                npub = out.get("npub", "")
                addr = out.get("address", f"nsite://{npub}/" if npub else "")
                entry = {
                    "hasProfile": True,
                    "hasPicture": True,
                    "hasNsite": True,
                    "nsiteAddress": addr,
                }
                if npub:
                    cache[npub] = entry
                cache[aid] = entry
                published.append(f"{ident_name} ({addr})")
        except Exception:
            pass
    save_nsite_cache(cache)
    msg = f"Published nsite & profile for {', '.join(published)}" if published else "Could not bootstrap nsite (check relay/Blossom connectivity)"
    print(json.dumps(build_status(workspace_dir, feedback=msg)))


def cmd_open_nsite(agent_id: str, workspace_dir: Path):
    """Open the agent's nsite in Nostr Navigator (via MCP tab_new if live, else launch browser with URL)."""
    if agent_id in ("", "default"):
        agent_id = detect_default_agent()
    status = build_status(workspace_dir)
    agent_info = next((a for a in status["omarchyAgents"] if a["id"] == agent_id), None)
    npub = agent_info["npub"] if agent_info else ""
    nsite_url = (agent_info.get("nsiteAddress") if agent_info else "") or (f"nsite://{npub}/" if npub else "")
    if not nsite_url:
        print(json.dumps(build_status(workspace_dir, feedback="No npub found for agent; sync agents first")))
        return

    # Ensure the nsite is bootstrapped if it hasn't been yet
    spec = next((s for s in AGENT_SPECS if s["id"] == agent_id), None)
    ident_name = spec["identityName"] if spec else agent_id
    local_nsite_dir = STATE_HOME / "omarchy" / "nsites" / ident_name.lower().replace(" ", "-")
    if not (local_nsite_dir / "index.html").is_file():
        old_stdout = sys.stdout
        try:
            sys.stdout = open(os.devnull, "w")
            cmd_bootstrap_nsite(agent_id, workspace_dir)
        finally:
            sys.stdout.close()
            sys.stdout = old_stdout

    # Try opening via live MCP tab_new first
    if status["live"]:
        _, extra_dirs = discover_browser_processes()
        active_info = find_active_automation_info(extra_dirs)
        s_data, _ = load_automation_settings(Path(active_info["profileDir"]) if active_info else DEFAULT_PROFILE)
        nsec = ""
        for a in s_data.get("agents", []):
            if str(a.get("name", "")).lower() == ident_name.lower():
                nsec = str(a.get("nsec", ""))
                break
        if not nsec and active_info and active_info.get("agents"):
            nsec = str(active_info["agents"][0].get("nsec", ""))
        if nsec:
            try:
                req = urllib.request.Request(
                    status["mcpUrl"],
                    data=json.dumps({
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/call",
                        "params": {"name": "tab_new", "arguments": {"url": nsite_url}},
                    }).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {nsec}",
                        "Host": status["mcpUrl"].split("//", 1)[-1].split("/", 1)[0],
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=3.0) as resp:
                    if resp.status == 200:
                        print(json.dumps(build_status(workspace_dir, feedback=f"Opened {nsite_url} in Nostr Navigator")))
                        return
            except Exception:
                pass

    # Fallback: launch ncc-browser with the startup nsite URL
    installed_bin = HOME / ".local" / "bin" / "ncc-browser"
    cmd = [str(installed_bin), nsite_url] if installed_bin.is_file() else ["ncc-browser", nsite_url]
    subprocess.Popen(
        cmd,
        env=dict(os.environ, NCC_AUTOMATION="1"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    print(json.dumps(build_status(workspace_dir, feedback=f"Launching Nostr Navigator at {nsite_url}")))


def main():
    args = sys.argv[1:]
    workspace_dir = Path(os.environ.get("NCC_BROWSER_WORKSPACE", str(DEFAULT_WORKSPACE))).expanduser()
    cmd = args[0] if args else "status"

    if cmd == "status":
        print(json.dumps(build_status(workspace_dir)))
    elif cmd == "connect" and len(args) >= 2:
        cmd_connect_agent(args[1], workspace_dir)
    elif cmd == "toggle" and len(args) >= 2:
        cmd_toggle_enabled(args[1].lower() in ("1", "true", "on", "yes"), workspace_dir)
    elif cmd == "copy" and len(args) >= 2:
        cmd_copy_command(args[1], workspace_dir)
    elif cmd == "launch-browser":
        mode = args[1] if len(args) >= 2 else "auto"
        cmd_launch_browser(mode, workspace_dir)
    elif cmd == "launch-agent":
        target = args[1] if len(args) >= 2 else "default"
        cmd_launch_agent(target, workspace_dir)
    elif cmd == "studio-agent":
        target = args[1] if len(args) >= 2 else "default"
        cmd_studio_agent(target, workspace_dir)
    elif cmd == "bootstrap-nsite":
        target = args[1] if len(args) >= 2 else "default"
        cmd_bootstrap_nsite(target, workspace_dir)
    elif cmd == "open-nsite":
        target = args[1] if len(args) >= 2 else "default"
        cmd_open_nsite(target, workspace_dir)
    else:
        print(
            "Usage: ncc_mcp.py [status | connect <agent|all> | toggle <on|off> | copy <agent|url> | launch-browser [auto|installed|dev] | launch-agent [agent] | studio-agent [agent] | bootstrap-nsite [agent|all] | open-nsite [agent]]",
            file=sys.stderr,
        )
        sys.exit(2)


if __name__ == "__main__":
    main()
