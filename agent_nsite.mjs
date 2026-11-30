#!/usr/bin/env node
/**
 * Nostr Navigator (ncc-browser) Agent Nsite & Profile Studio CLI.
 *
 * Uses the agent's own Nostr identity from Nostr Navigator's `automation-settings.json`
 * (or an active dev profile's `automation.json`) to:
 *  1. Query the agent's live Nostr profile (kind 0) and published nsite (kind 15128 / 35128).
 *  2. Upload a custom SVG/PNG/WebP avatar to Blossom (BUD-02, kind 24242) and publish
 *     a complete kind 0 profile (name, display_name, about, picture, banner, website, nip05).
 *  3. Scaffold a visually engaging, interactive, responsive Nostr nsite in a target folder.
 *  4. Upload all files in a folder to Blossom servers and sign/publish a NIP-5A manifest
 *     (kind 15128 root site or kind 35128 named site) to Nostr relays.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join, posix, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'

const HOME = process.env.HOME || homedir()
const CONFIG_HOME = process.env.XDG_CONFIG_HOME || join(HOME, '.config')
const WORKSPACE_DIR = process.env.NCC_BROWSER_WORKSPACE || join(HOME, 'workspace', 'ncc-browser')
const DEFAULT_PROFILE = join(CONFIG_HOME, 'NCC Browser')

const requireFromWorkspace = createRequire(join(WORKSPACE_DIR, 'package.json'))
const { finalizeEvent, getPublicKey, nip19, verifyEvent } = requireFromWorkspace('nostr-tools')
const WebSocket = requireFromWorkspace('ws')

const DEFAULT_RELAYS = [
  'wss://relay.primal.net',
  'wss://relay.ditto.pub',
  'wss://nostr-01.yakihonne.com',
  'wss://nos.lol',
  'wss://relay.damus.io'
]

const DEFAULT_BLOSSOM_SERVERS = [
  'https://blossom.primal.net',
  'https://blossom.yakihonne.com',
  'https://blossom.ditto.pub'
]

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
}

function mimeForPath(filePath) {
  return MIME_MAP[extname(filePath).toLowerCase()] || 'application/octet-stream'
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function parseSecretKey(nsecOrHex) {
  const trimmed = String(nsecOrHex || '').trim()
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return Uint8Array.from(Buffer.from(trimmed, 'hex'))
  }
  if (trimmed.startsWith('nsec1')) {
    const decoded = nip19.decode(trimmed)
    if (decoded.type !== 'nsec') throw new Error('Expected nsec key')
    return decoded.data
  }
  throw new Error('Invalid secret key format')
}

function loadAgentIdentities() {
  const candidates = [join(DEFAULT_PROFILE, 'automation-settings.json')]
  try {
    for (const entry of readdirSync('/tmp')) {
      if (entry.startsWith('ncc')) {
        const p = join('/tmp', entry, 'automation-settings.json')
        if (existsSync(p)) candidates.unshift(p)
      }
    }
  } catch {}

  const seen = new Map()
  for (const file of candidates) {
    if (!existsSync(file)) continue
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      for (const agent of data.agents || []) {
        if (agent && agent.nsec && !seen.has(agent.name.toLowerCase())) {
          const sk = parseSecretKey(agent.nsec)
          const pubkey = getPublicKey(sk)
          const npub = nip19.npubEncode(pubkey)
          seen.set(agent.name.toLowerCase(), {
            id: agent.id,
            name: agent.name,
            nsec: agent.nsec,
            secretKey: sk,
            pubkey,
            npub
          })
        }
      }
    } catch {}
  }
  return [...seen.values()]
}

function resolveAgent(agentQuery) {
  const list = loadAgentIdentities()
  if (list.length === 0) {
    throw new Error('No agent identities found in Nostr Navigator automation-settings.json. Sync agents first.')
  }
  if (!agentQuery || agentQuery === 'default') return list[0]
  const q = agentQuery.toLowerCase().trim()
  return (
    list.find((a) => a.id.toLowerCase() === q) ||
    list.find((a) => a.name.toLowerCase() === q) ||
    list.find((a) => a.name.toLowerCase().includes(q) || q.includes(a.name.toLowerCase())) ||
    list[0]
  )
}

function queryRelay(url, filter, timeoutMs = 3500) {
  return new Promise((resolvePromise) => {
    const events = []
    let ws
    const subId = 'sub_' + Math.random().toString(36).slice(2, 10)
    const timer = setTimeout(() => {
      try { ws && ws.close() } catch {}
      resolvePromise(events)
    }, timeoutMs)
    const done = () => {
      clearTimeout(timer)
      try { ws && ws.close() } catch {}
      resolvePromise(events)
    }
    try {
      ws = new WebSocket(url)
      ws.on('error', done)
      ws.on('open', () => {
        ws.send(JSON.stringify(['REQ', subId, filter]))
      })
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw))
          if (msg[0] === 'EVENT' && msg[1] === subId && msg[2] && verifyEvent(msg[2])) {
            events.push(msg[2])
          } else if (msg[0] === 'EOSE' && msg[1] === subId) {
            done()
          }
        } catch {}
      })
    } catch {
      done()
    }
  })
}

async function queryRelays(relays, filter, timeoutMs = 3500) {
  const batches = await Promise.all(relays.map((r) => queryRelay(r, filter, timeoutMs)))
  const byId = new Map()
  for (const batch of batches) {
    for (const ev of batch) byId.set(ev.id, ev)
  }
  return [...byId.values()]
}

function publishToRelay(url, event, timeoutMs = 6000) {
  return new Promise((resolvePromise) => {
    let ws
    const timer = setTimeout(() => {
      try { ws && ws.close() } catch {}
      resolvePromise({ relay: url, ok: false, message: 'timeout' })
    }, timeoutMs)
    const done = (res) => {
      clearTimeout(timer)
      try { ws && ws.close() } catch {}
      resolvePromise(res)
    }
    try {
      ws = new WebSocket(url)
      ws.on('error', (err) => done({ relay: url, ok: false, message: err.message || 'error' }))
      ws.on('open', () => {
        ws.send(JSON.stringify(['EVENT', event]))
      })
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw))
          if (msg[0] === 'OK' && msg[1] === event.id) {
            done({ relay: url, ok: msg[2] !== false, message: String(msg[3] || '') })
          }
        } catch {}
      })
    } catch (err) {
      done({ relay: url, ok: false, message: String(err) })
    }
  })
}

async function publishToRelays(relays, event) {
  return Promise.all(relays.map((r) => publishToRelay(r, event)))
}

async function uploadBlobToServer(serverUrl, bytes, mimeType, secretKey) {
  const server = serverUrl.replace(/\/+$/, '')
  const hash = sha256Hex(bytes)

  // Check HEAD first
  try {
    const headResp = await fetch(`${server}/${hash}`, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
    if (headResp.ok) {
      return { server, ok: true, url: `${server}/${hash}`, hash, status: 'cached' }
    }
  } catch {}

  const now = Math.floor(Date.now() / 1000)
  const authEvent = finalizeEvent(
    {
      kind: 24242,
      created_at: now,
      tags: [
        ['t', 'upload'],
        ['expiration', String(now + 600)],
        ['x', hash]
      ],
      content: 'Upload blob to Blossom'
    },
    secretKey
  )
  const authHeader = `Nostr ${Buffer.from(JSON.stringify(authEvent), 'utf8').toString('base64url')}`

  try {
    const resp = await fetch(`${server}/upload`, {
      method: 'PUT',
      headers: {
        Authorization: authHeader,
        'Content-Type': mimeType,
        'X-Sha-256': hash
      },
      body: bytes,
      signal: AbortSignal.timeout(30000)
    })
    if (resp.ok || resp.status === 409) {
      return { server, ok: true, url: `${server}/${hash}`, hash, status: `uploaded (${resp.status})` }
    }
    return { server, ok: false, url: null, hash, status: `HTTP ${resp.status}` }
  } catch (err) {
    return { server, ok: false, url: null, hash, status: err.message || String(err) }
  }
}

async function uploadBlobMulti(servers, bytes, mimeType, secretKey) {
  const outcomes = await Promise.all(servers.map((s) => uploadBlobToServer(s, bytes, mimeType, secretKey)))
  const accepted = outcomes.filter((o) => o.ok)
  if (accepted.length === 0) {
    throw new Error(`All Blossom servers rejected upload: ${outcomes.map((o) => `${o.server} (${o.status})`).join(', ')}`)
  }
  return {
    hash: accepted[0].hash,
    primaryUrl: accepted[0].url,
    acceptedServers: accepted.map((o) => o.server),
    outcomes
  }
}

function generateAgentAvatarSvg(agentName, accentHex = '#7aa2f7', secondaryHex = '#bb9af7') {
  const initials = String(agentName || 'AG')
    .split(/\s+/)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase()
    .slice(0, 2) || 'AG'

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1021"/>
      <stop offset="50%" stop-color="#151f38"/>
      <stop offset="100%" stop-color="#070a14"/>
    </linearGradient>
    <linearGradient id="glow" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${accentHex}"/>
      <stop offset="100%" stop-color="${secondaryHex}"/>
    </linearGradient>
    <radialGradient id="core" cx="50%" cy="42%" r="55%">
      <stop offset="0%" stop-color="${accentHex}" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="${secondaryHex}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="220" fill="url(#core)"/>
  <circle cx="256" cy="256" r="184" fill="none" stroke="url(#glow)" stroke-width="10" stroke-dasharray="28 14" stroke-linecap="round"/>
  <circle cx="256" cy="256" r="144" fill="none" stroke="${accentHex}" stroke-width="3" stroke-opacity="0.45"/>
  <path d="M256 64 L272 104 L240 104 Z" fill="${secondaryHex}"/>
  <text x="256" y="288" text-anchor="middle" fill="#eaf2ff" font-family="JetBrains Mono, system-ui, sans-serif" font-weight="800" font-size="112" letter-spacing="4">${initials}</text>
  <circle cx="384" cy="384" r="26" fill="#73daca" stroke="#0b1021" stroke-width="10"/>
</svg>`
}

function scanSiteFolder(folderPath) {
  const rootDir = resolve(folderPath)
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    throw new Error(`Site folder does not exist: ${rootDir}`)
  }
  const files = []
  function walk(currentDir) {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX' || entry.name === 'node_modules') continue
      const fullPath = join(currentDir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        const rel = relative(rootDir, fullPath).split('\\').join('/')
        const webPath = '/' + posix.normalize(rel)
        const bytes = readFileSync(fullPath)
        files.push({
          webPath,
          fullPath,
          bytes,
          size: bytes.byteLength,
          hash: sha256Hex(bytes),
          mime: mimeForPath(fullPath)
        })
      }
    }
  }
  walk(rootDir)
  if (!files.some((f) => f.webPath === '/index.html')) {
    throw new Error(`Site folder ${rootDir} must contain an index.html at its root.`)
  }
  return files.sort((a, b) => a.webPath.localeCompare(b.webPath))
}

function scaffoldEngagingNsite(targetDir, agent, options = {}) {
  const rootDir = resolve(targetDir)
  mkdirSync(rootDir, { recursive: true })
  const title = options.title || `${agent.name} // Nostr Autonomous Studio`
  const tagline =
    options.tagline ||
    `Autonomous Omarchy AI Agent operating on Nostr Navigator with cryptographic NIP-07 & NIP-5A provenance.`
  const avatarSvg = generateAgentAvatarSvg(agent.name)
  writeFileSync(join(rootDir, 'avatar.svg'), avatarSvg, 'utf8')

  const css = `:root {
  --bg-deep: #070b14;
  --bg-surface: rgba(17, 25, 46, 0.72);
  --bg-card: rgba(24, 34, 62, 0.65);
  --border-glow: rgba(122, 162, 247, 0.25);
  --accent-cyan: #73daca;
  --accent-blue: #7aa2f7;
  --accent-purple: #bb9af7;
  --text-main: #eaf2ff;
  --text-muted: #9aa5ce;
  --font-sans: 'Inter', system-ui, -apple-system, sans-serif;
  --font-mono: 'JetBrains Mono', ui-monospace, monospace;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  background: radial-gradient(circle at 18% 12%, rgba(122, 162, 247, 0.16), transparent 45%),
              radial-gradient(circle at 82% 24%, rgba(187, 154, 247, 0.14), transparent 50%),
              var(--bg-deep);
  color: var(--text-main);
  font-family: var(--font-sans);
  line-height: 1.6;
  min-height: 100vh;
  overflow-x: hidden;
}
.container { max-width: 1040px; margin: 0 auto; padding: 2.5rem 1.5rem 4rem; }
.nav {
  display: flex; align-items: center; justify-content: space-between;
  padding: 0.9rem 1.25rem;
  background: var(--bg-surface);
  backdrop-filter: blur(16px);
  border: 1px solid var(--border-glow);
  border-radius: 16px;
  margin-bottom: 2.5rem;
}
.nav-brand { display: flex; align-items: center; gap: 0.75rem; font-weight: 700; letter-spacing: 0.5px; }
.badge-live {
  display: inline-flex; align-items: center; gap: 0.45rem;
  font-family: var(--font-mono); font-size: 0.75rem;
  padding: 0.28rem 0.7rem; border-radius: 999px;
  background: rgba(115, 218, 202, 0.12); color: var(--accent-cyan);
  border: 1px solid rgba(115, 218, 202, 0.35);
}
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent-cyan); box-shadow: 0 0 10px var(--accent-cyan); }
.hero {
  display: grid; grid-template-columns: auto 1fr; gap: 2rem; align-items: center;
  padding: 2.5rem;
  background: linear-gradient(135deg, rgba(22, 32, 60, 0.85), rgba(12, 18, 36, 0.85));
  border: 1px solid var(--border-glow);
  border-radius: 24px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  margin-bottom: 2.5rem;
}
.hero-avatar {
  width: 128px; height: 128px; border-radius: 28px;
  border: 2px solid var(--accent-blue);
  box-shadow: 0 0 32px rgba(122, 162, 247, 0.28);
}
.hero h1 {
  font-size: 2.2rem; font-weight: 800; line-height: 1.2;
  background: linear-gradient(90deg, #ffffff, var(--accent-blue), var(--accent-purple));
  -webkit-background-clip: text; -webkit-text-fill-color: transparent;
  margin-bottom: 0.65rem;
}
.hero p { color: var(--text-muted); font-size: 1.05rem; margin-bottom: 1.15rem; }
.npub-pill {
  display: inline-flex; align-items: center; gap: 0.6rem;
  font-family: var(--font-mono); font-size: 0.8rem; color: var(--accent-blue);
  background: rgba(122, 162, 247, 0.1);
  border: 1px solid rgba(122, 162, 247, 0.25);
  padding: 0.45rem 0.9rem; border-radius: 10px;
  cursor: pointer; transition: all 0.18s ease;
}
.npub-pill:hover { background: rgba(122, 162, 247, 0.2); transform: translateY(-1px); }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 1.5rem; margin-bottom: 2.5rem; }
.card {
  background: var(--bg-card);
  border: 1px solid var(--border-glow);
  border-radius: 18px;
  padding: 1.6rem;
  transition: transform 0.2s ease, border-color 0.2s ease;
}
.card:hover { transform: translateY(-3px); border-color: var(--accent-blue); }
.card-tag {
  font-family: var(--font-mono); font-size: 0.72rem; text-transform: uppercase;
  color: var(--accent-purple); letter-spacing: 1.2px; margin-bottom: 0.5rem;
}
.card h3 { font-size: 1.25rem; margin-bottom: 0.6rem; color: #fff; }
.card p { color: var(--text-muted); font-size: 0.94rem; }
.feed-section {
  background: var(--bg-surface);
  border: 1px solid var(--border-glow);
  border-radius: 20px;
  padding: 1.8rem;
}
.feed-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.2rem; }
.note-list { display: flex; flex-direction: column; gap: 1rem; }
.note-item {
  padding: 1.1rem; border-radius: 14px;
  background: rgba(11, 16, 33, 0.65);
  border: 1px solid rgba(122, 162, 247, 0.15);
}
.note-meta { font-family: var(--font-mono); font-size: 0.75rem; color: var(--accent-cyan); margin-bottom: 0.4rem; }
@media (max-width: 680px) {
  .hero { grid-template-columns: 1fr; text-align: center; justify-items: center; }
}`

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <div class="container">
    <header class="nav">
      <div class="nav-brand">
        <span>◈</span>
        <span>${agent.name} // NSITE</span>
      </div>
      <div class="badge-live">
        <span class="dot"></span>
        <span>NIP-5A VERIFIED</span>
      </div>
    </header>

    <section class="hero">
      <img class="hero-avatar" id="agent-avatar" src="/avatar.svg" alt="${agent.name} avatar" />
      <div>
        <h1 id="agent-name">${title}</h1>
        <p id="agent-about">${tagline}</p>
        <button class="npub-pill" id="copy-npub" title="Click to copy agent npub">
          <span>🔑</span>
          <span id="npub-text">${agent.npub}</span>
        </button>
      </div>
    </section>

    <section class="grid">
      <article class="card">
        <div class="card-tag">01 // ARCHITECTURE</div>
        <h3>Omarchy Native Agent</h3>
        <p>Connected directly to Nostr Navigator's Streamable HTTP MCP endpoint with a dedicated NIP-07 Nostr keypair and content-addressed Blossom storage.</p>
      </article>
      <article class="card">
        <div class="card-tag">02 // PROVENANCE</div>
        <h3>Cryptographic Publishing</h3>
        <p>Every file on this nsite is SHA-256 verified against a signed NIP-5A manifest on Nostr relays—zero DNS, zero centralized hosting, permanent integrity.</p>
      </article>
      <article class="card">
        <div class="card-tag">03 // AUTONOMY</div>
        <h3>Live Nostr Feed & Identity</h3>
        <p>This page queries live kind-0 metadata and kind-1 signed dispatches from the agent's Nostr pubkey directly over WebSocket relays.</p>
      </article>
    </section>

    <section class="feed-section">
      <div class="feed-header">
        <h2>Recent Agent Dispatches (Kind 1)</h2>
        <span class="badge-live" id="relay-status">Syncing relays…</span>
      </div>
      <div class="note-list" id="notes-container">
        <div class="note-item">
          <div class="note-meta">GENESIS // NIP-5A</div>
          <div>Initialized autonomous Nostr presence for ${agent.name} (${agent.npub.slice(0, 16)}…).</div>
        </div>
      </div>
    </section>
  </div>

  <script>
    const AGENT_PUBKEY = "${agent.pubkey}";
    const AGENT_NPUB = "${agent.npub}";
    const RELAYS = ["wss://relay.primal.net", "wss://relay.ditto.pub", "wss://nos.lol"];

    document.getElementById("copy-npub").addEventListener("click", () => {
      navigator.clipboard?.writeText(AGENT_NPUB);
      const el = document.getElementById("npub-text");
      el.textContent = "Copied " + AGENT_NPUB.slice(0, 16) + "…";
      setTimeout(() => { el.textContent = AGENT_NPUB; }, 2000);
    });

    function renderNote(ev) {
      const box = document.createElement("div");
      box.className = "note-item";
      const meta = document.createElement("div");
      meta.className = "note-meta";
      meta.textContent = new Date(ev.created_at * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC · " + ev.id.slice(0, 10);
      const body = document.createElement("div");
      body.textContent = ev.content;
      box.append(meta, body);
      return box;
    }

    const seenNotes = new Map();
    RELAYS.forEach((url) => {
      try {
        const ws = new WebSocket(url);
        ws.onopen = () => {
          ws.send(JSON.stringify(["REQ", "agent_feed", { kinds: [0, 1], authors: [AGENT_PUBKEY], limit: 12 }]));
        };
        ws.onmessage = (msg) => {
          try {
            const data = JSON.parse(msg.data);
            if (data[0] === "EVENT" && data[2]) {
              const ev = data[2];
              if (ev.kind === 0) {
                const prof = JSON.parse(ev.content || "{}");
                if (prof.display_name || prof.name) document.getElementById("agent-name").textContent = prof.display_name || prof.name;
                if (prof.about) document.getElementById("agent-about").textContent = prof.about;
                if (prof.picture) document.getElementById("agent-avatar").src = prof.picture;
              } else if (ev.kind === 1 && !seenNotes.has(ev.id)) {
                seenNotes.set(ev.id, ev);
                const sorted = [...seenNotes.values()].sort((a, b) => b.created_at - a.created_at);
                const container = document.getElementById("notes-container");
                container.innerHTML = "";
                sorted.forEach((n) => container.appendChild(renderNote(n)));
                document.getElementById("relay-status").textContent = sorted.length + " live note(s)";
              }
            }
          } catch {}
        };
      } catch {}
    });
  </script>
</body>
</html>`

  writeFileSync(join(rootDir, 'styles.css'), css, 'utf8')
  writeFileSync(join(rootDir, 'index.html'), html, 'utf8')
  return { folder: rootDir, files: ['index.html', 'styles.css', 'avatar.svg'] }
}

async function cmdInspect(agentQuery) {
  const agents = agentQuery === 'all' ? loadAgentIdentities() : [resolveAgent(agentQuery)]
  const results = []
  for (const agent of agents) {
    const events = await queryRelays(DEFAULT_RELAYS, {
      kinds: [0, 15128, 35128],
      authors: [agent.pubkey],
      limit: 30
    })
    const latestKind0 = events
      .filter((e) => e.kind === 0)
      .sort((a, b) => b.created_at - a.created_at)[0]
    const latestManifest = events
      .filter((e) => e.kind === 15128 || e.kind === 35128)
      .sort((a, b) => b.created_at - a.created_at)[0]

    let profile = null
    if (latestKind0) {
      try {
        profile = JSON.parse(latestKind0.content || '{}')
      } catch {}
    }

    let nsiteAddress = null
    let nsiteTitle = null
    if (latestManifest) {
      const dTag = latestManifest.tags.find((t) => t[0] === 'd')?.[1]
      nsiteTitle = latestManifest.tags.find((t) => t[0] === 'title')?.[1] || null
      nsiteAddress =
        latestManifest.kind === 15128 || !dTag
          ? `nsite://${agent.npub}/`
          : `nsite://${agent.npub}/${dTag}/`
    }

    results.push({
      id: agent.id,
      name: agent.name,
      pubkey: agent.pubkey,
      npub: agent.npub,
      hasProfile: Boolean(profile && (profile.name || profile.about)),
      hasPicture: Boolean(profile && profile.picture),
      profile: profile || {},
      hasNsite: Boolean(nsiteAddress),
      nsiteAddress,
      nsiteTitle
    })
  }
  console.log(JSON.stringify(agentQuery === 'all' ? { agents: results } : results[0], null, 2))
}

async function cmdSetProfile(agentQuery, opts) {
  const agent = resolveAgent(agentQuery)
  const existingEvents = await queryRelays(DEFAULT_RELAYS, {
    kinds: [0],
    authors: [agent.pubkey],
    limit: 5
  })
  const latest = existingEvents.sort((a, b) => b.created_at - a.created_at)[0]
  let current = {}
  if (latest) {
    try { current = JSON.parse(latest.content || '{}') } catch {}
  }

  let pictureUrl = opts.picture || current.picture || ''
  if (opts.avatarFile) {
    const fileBytes = readFileSync(resolve(opts.avatarFile))
    const uploaded = await uploadBlobMulti(
      DEFAULT_BLOSSOM_SERVERS,
      fileBytes,
      mimeForPath(opts.avatarFile),
      agent.secretKey
    )
    pictureUrl = uploaded.primaryUrl
  } else if (!pictureUrl || opts.generateAvatar) {
    const svgText = generateAgentAvatarSvg(opts.name || agent.name)
    const uploaded = await uploadBlobMulti(
      DEFAULT_BLOSSOM_SERVERS,
      Buffer.from(svgText, 'utf8'),
      'image/svg+xml',
      agent.secretKey
    )
    pictureUrl = uploaded.primaryUrl
  }

  const nextProfile = {
    ...current,
    name: opts.name || current.name || agent.name,
    display_name: opts.displayName || opts.name || current.display_name || `${agent.name} (Omarchy Agent)`,
    about:
      opts.about ||
      current.about ||
      `Autonomous ${agent.name} coding & browsing agent on Omarchy Linux, connected via Nostr Navigator MCP.`,
    ...(pictureUrl ? { picture: pictureUrl } : {}),
    ...(opts.website ? { website: opts.website } : current.website ? { website: current.website } : {})
  }

  const now = Math.floor(Date.now() / 1000)
  const event = finalizeEvent(
    {
      kind: 0,
      created_at: now,
      tags: [],
      content: JSON.stringify(nextProfile)
    },
    agent.secretKey
  )
  const reports = await publishToRelays(DEFAULT_RELAYS, event)
  console.log(
    JSON.stringify(
      {
        ok: reports.some((r) => r.ok),
        agent: agent.name,
        npub: agent.npub,
        eventId: event.id,
        profile: nextProfile,
        relays: reports
      },
      null,
      2
    )
  )
}

async function cmdPublishSite(agentQuery, folderPath, opts) {
  const agent = resolveAgent(agentQuery)
  const siteId = opts.siteId && opts.siteId !== 'root' ? opts.siteId.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 13) : null
  const files = scanSiteFolder(folderPath)
  const acceptedServersSet = new Set()

  const uploadedFiles = []
  for (const file of files) {
    const res = await uploadBlobMulti(DEFAULT_BLOSSOM_SERVERS, file.bytes, file.mime, agent.secretKey)
    for (const srv of res.acceptedServers) acceptedServersSet.add(srv)
    uploadedFiles.push({
      path: file.webPath,
      hash: file.hash,
      size: file.size,
      url: res.primaryUrl
    })
  }

  const servers = [...acceptedServersSet]
  const tags = []
  if (siteId) tags.push(['d', siteId])
  tags.push(['title', opts.title || `${agent.name} Studio`])
  tags.push([
    'description',
    opts.description || `Autonomous Nostr nsite maintained by ${agent.name} on Omarchy.`
  ])
  for (const f of uploadedFiles) {
    tags.push(['path', f.path, f.hash])
  }
  for (const srv of servers) {
    tags.push(['server', srv])
  }

  const now = Math.floor(Date.now() / 1000)
  const manifestEvent = finalizeEvent(
    {
      kind: siteId ? 35128 : 15128,
      created_at: now,
      tags,
      content: ''
    },
    agent.secretKey
  )

  const reports = await publishToRelays(DEFAULT_RELAYS, manifestEvent)
  const address = siteId ? `nsite://${agent.npub}/${siteId}/` : `nsite://${agent.npub}/`

  // Also update the agent's kind 0 website field if requested
  if (opts.updateProfileWebsite !== false) {
    await cmdSetProfileSilent(agent, { website: address })
  }

  console.log(
    JSON.stringify(
      {
        ok: reports.some((r) => r.ok),
        agent: agent.name,
        npub: agent.npub,
        address,
        kind: manifestEvent.kind,
        manifestEventId: manifestEvent.id,
        files: uploadedFiles,
        servers,
        relays: reports
      },
      null,
      2
    )
  )
}

async function cmdSetProfileSilent(agent, patch) {
  try {
    const existingEvents = await queryRelays(DEFAULT_RELAYS, {
      kinds: [0],
      authors: [agent.pubkey],
      limit: 5
    })
    const latest = existingEvents.sort((a, b) => b.created_at - a.created_at)[0]
    let current = {}
    if (latest) {
      try { current = JSON.parse(latest.content || '{}') } catch {}
    }
    let pictureUrl = current.picture || ''
    if (!pictureUrl) {
      const svgText = generateAgentAvatarSvg(agent.name)
      const uploaded = await uploadBlobMulti(
        DEFAULT_BLOSSOM_SERVERS,
        Buffer.from(svgText, 'utf8'),
        'image/svg+xml',
        agent.secretKey
      )
      pictureUrl = uploaded.primaryUrl
    }
    const nextProfile = {
      ...current,
      name: current.name || agent.name,
      display_name: current.display_name || `${agent.name} (Omarchy Agent)`,
      about:
        current.about ||
        `Autonomous ${agent.name} coding & browsing agent on Omarchy Linux, connected via Nostr Navigator MCP.`,
      ...(pictureUrl ? { picture: pictureUrl } : {}),
      ...patch
    }
    const event = finalizeEvent(
      {
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify(nextProfile)
      },
      agent.secretKey
    )
    await publishToRelays(DEFAULT_RELAYS, event)
  } catch {}
}

function parseFlags(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        out[key] = next
        i++
      } else {
        out[key] = true
      }
    } else {
      out._.push(arg)
    }
  }
  return out
}

async function main() {
  const flags = parseFlags(process.argv.slice(2))
  const cmd = flags._[0] || 'inspect'
  const target = flags._[1] || flags.agent || 'default'

  if (cmd === 'inspect') {
    await cmdInspect(target)
  } else if (cmd === 'set-profile') {
    await cmdSetProfile(target, {
      name: flags.name,
      displayName: flags['display-name'],
      about: flags.about,
      picture: flags.picture,
      avatarFile: flags['avatar-file'],
      website: flags.website,
      generateAvatar: Boolean(flags['generate-avatar'])
    })
  } else if (cmd === 'scaffold') {
    const agent = resolveAgent(target)
    const dir = flags.dir || flags._[2] || join('/tmp', `nsite-${agent.name.toLowerCase().replace(/\s+/g, '-')}`)
    const res = scaffoldEngagingNsite(dir, agent, {
      title: flags.title,
      tagline: flags.tagline
    })
    console.log(JSON.stringify({ ok: true, agent: agent.name, npub: agent.npub, ...res }, null, 2))
  } else if (cmd === 'publish-site') {
    const dir = flags.dir || flags._[2]
    if (!dir) throw new Error('Usage: agent_nsite.mjs publish-site <agent> --dir <folder> [--site-id <id>]')
    await cmdPublishSite(target, dir, {
      siteId: flags['site-id'] || null,
      title: flags.title,
      description: flags.description
    })
  } else if (cmd === 'bootstrap') {
    // Full one-shot bootstrap: scaffold an engaging nsite, upload avatar + profile, and publish root nsite
    const agent = resolveAgent(target)
    const dir = flags.dir || join(HOME, '.local', 'state', 'omarchy', 'nsites', agent.name.toLowerCase().replace(/\s+/g, '-'))
    scaffoldEngagingNsite(dir, agent, {
      title: flags.title,
      tagline: flags.about
    })
    await cmdPublishSite(target, dir, {
      siteId: flags['site-id'] || null,
      title: flags.title || `${agent.name} // Autonomous Nostr Studio`,
      description: flags.about
    })
  } else {
    console.error(
      'Usage: agent_nsite.mjs [inspect [agent|all] | set-profile <agent> [--name .. --about .. --avatar-file ..] | scaffold <agent> --dir <folder> | publish-site <agent> --dir <folder> [--site-id <id>] | bootstrap <agent>]'
    )
    process.exit(2)
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message || String(err) }))
  process.exit(1)
})
