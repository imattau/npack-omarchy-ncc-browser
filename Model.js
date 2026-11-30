function clamp(value, min, max) {
  var n = Number(value)
  if (!isFinite(n)) return min
  return Math.max(min, Math.min(max, n))
}

function clampIndex(index, length) {
  if (length <= 0) return 0
  return Math.max(0, Math.min(length - 1, index))
}

// Neutralize HTML/rich-text markup in untrusted strings before passing to shared
// Omarchy components or notification/tooltip sinks.
function neutralizeMarkup(raw, maxLen) {
  var limit = Number(maxLen) > 0 ? Number(maxLen) : 240
  return String(raw === undefined || raw === null ? "" : raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .slice(0, limit)
}

// Bound and sanitize plain display strings without double-escaping HTML entities
// for QML Text elements that already enforce `textFormat: Text.PlainText`.
function sanitizePlain(raw, maxLen) {
  var limit = Number(maxLen) > 0 ? Number(maxLen) : 160
  return String(raw === undefined || raw === null ? "" : raw)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .trim()
    .slice(0, limit)
}

function shortenNpub(npub) {
  var s = sanitizePlain(npub, 128)
  if (!s) return ""
  if (s.length <= 20) return s
  return s.slice(0, 12) + "…" + s.slice(-6)
}

function validateMcpUrl(rawUrl) {
  var s = sanitizePlain(rawUrl, 256)
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}\/mcp$/.test(s)) return s
  return "http://127.0.0.1:47821/mcp"
}

function validateNsiteUrl(rawUrl) {
  var s = sanitizePlain(rawUrl, 256)
  if (/^nsite:\/\/(npub1[a-z0-9]+|[0-9a-f]{64})(\/[a-z0-9-]*)?\/?$/i.test(s)) return s
  return ""
}

function portFromUrl(rawUrl) {
  var url = validateMcpUrl(rawUrl)
  var m = url.match(/:(\d{2,5})\/mcp$/)
  return m ? Number(m[1]) : 47821
}

function normalizeStatusPayload(raw) {
  var data = raw && typeof raw === "object" ? raw : {}
  var mcpUrl = validateMcpUrl(data.mcpUrl || "http://127.0.0.1:47821/mcp")
  var port = Number(data.port) > 0 ? Number(data.port) : portFromUrl(mcpUrl)
  var live = data.live === true
  var browserRunning = data.browserRunning === true
  var enabled = data.enabled === true
  var skillInstalled = data.skillInstalled !== false
  var mode = sanitizePlain(data.mode || (live ? "live" : (enabled ? "ready" : "offline")), 32)
  var profileLabel = sanitizePlain(data.profileLabel || "NCC Browser", 80)
  var tabCount = clamp(Number(data.tabCount) || 0, 0, 999)
  var defaultAgent = sanitizePlain(data.defaultAgent || "agy", 32)

  var rawAgents = Array.isArray(data.omarchyAgents) ? data.omarchyAgents.slice(0, 16) : []
  var omarchyAgents = []
  for (var i = 0; i < rawAgents.length; i++) {
    var a = rawAgents[i] || {}
    var nsiteAddr = validateNsiteUrl(a.nsiteAddress || "")
    omarchyAgents.push({
      id: sanitizePlain(a.id, 32),
      name: sanitizePlain(a.name, 48),
      installed: a.installed === true,
      connected: a.connected === true,
      inSync: a.inSync === true,
      isDefault: a.isDefault === true,
      npub: sanitizePlain(a.npub, 90),
      shortNpub: shortenNpub(a.npub),
      browserAgentId: sanitizePlain(a.browserAgentId, 64),
      configPath: sanitizePlain(a.configPath, 180),
      connectCommand: sanitizePlain(a.connectCommand, 360),
      hasProfile: a.hasProfile === true,
      hasPicture: a.hasPicture === true,
      hasNsite: Boolean(nsiteAddr) || a.hasNsite === true,
      nsiteAddress: nsiteAddr || (a.npub ? "nsite://" + sanitizePlain(a.npub, 90) + "/" : "")
    })
  }

  var rawIdentities = Array.isArray(data.browserIdentities) ? data.browserIdentities.slice(0, 24) : []
  var browserIdentities = []
  for (var j = 0; j < rawIdentities.length; j++) {
    var b = rawIdentities[j] || {}
    browserIdentities.push({
      id: sanitizePlain(b.id, 64),
      name: sanitizePlain(b.name, 64),
      npub: sanitizePlain(b.npub, 90),
      shortNpub: shortenNpub(b.npub),
      maskedCommand: sanitizePlain(b.maskedCommand, 360)
    })
  }

  return {
    live: live,
    browserRunning: browserRunning,
    enabled: enabled,
    skillInstalled: skillInstalled,
    mode: mode,
    mcpUrl: mcpUrl,
    port: port,
    profileLabel: profileLabel,
    tabCount: tabCount,
    defaultAgent: defaultAgent,
    omarchyAgents: omarchyAgents,
    browserIdentities: browserIdentities,
    feedback: sanitizePlain(data.feedback || "", 200)
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    clamp: clamp,
    clampIndex: clampIndex,
    neutralizeMarkup: neutralizeMarkup,
    sanitizePlain: sanitizePlain,
    shortenNpub: shortenNpub,
    validateMcpUrl: validateMcpUrl,
    validateNsiteUrl: validateNsiteUrl,
    portFromUrl: portFromUrl,
    normalizeStatusPayload: normalizeStatusPayload
  }
}
