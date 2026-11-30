const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Model = require("./Model.js");

// 1. Markup neutralization for shared Omarchy tooltip/hero sinks
const malicious = '<img src="https://example.invalid/tracker" onerror="alert(1)"> & "quote" \'single\'';
const safe = Model.neutralizeMarkup(malicious);
assert(!safe.includes("<"), "Must strip/escape <");
assert(!safe.includes(">"), "Must strip/escape >");
assert(safe.includes("&lt;img"), "Must escape <img");
assert(safe.includes("&quot;quote&quot;"), "Must escape quotes");

// 2. Loopback-only MCP URL validation
assert.strictEqual(
  Model.validateMcpUrl("http://127.0.0.1:38293/mcp"),
  "http://127.0.0.1:38293/mcp"
);
assert.strictEqual(
  Model.validateMcpUrl("https://evil.example.com/mcp"),
  "http://127.0.0.1:47821/mcp",
  "Must reject non-loopback or non-standard MCP URLs"
);
assert.strictEqual(Model.portFromUrl("http://127.0.0.1:38293/mcp"), 38293);

// 3. Bounds & normalization on untrusted status payload
const untrustedPayload = {
  live: true,
  browserRunning: true,
  enabled: true,
  mcpUrl: "http://127.0.0.1:47821/mcp",
  tabCount: 99999,
  profileLabel: "<b>Injected Profile</b>\x00\x07",
  omarchyAgents: [
    {
      id: "claude",
      name: "Claude <script>evil()</script>",
      installed: true,
      connected: true,
      inSync: true,
      npub: "npub1asrvnfcr2lj0jeuahwxxnp6qll7qnvv7rff2xkf8h5j3zmshpgjqhapq6c"
    }
  ],
  browserIdentities: Array.from({ length: 50 }, (_, i) => ({
    id: "id-" + i,
    name: "Agent " + i,
    npub: "npub1sgzw8eh8yudvh9hwrqc5xz08296u99z6nc5s76uawhvpcxkw4asqmqpvxs"
  }))
};

const norm = Model.normalizeStatusPayload(untrustedPayload);
assert.strictEqual(norm.tabCount, 999, "Tab count must be bounded");
assert(!norm.profileLabel.includes("\x00"), "Control chars must be stripped");
assert.strictEqual(norm.browserIdentities.length, 24, "Identities collection must be bounded to 24");
assert.strictEqual(norm.omarchyAgents[0].shortNpub, "npub1asrvnfc…hapq6c");

// 4. Static QML audit: every Text element in Panel.qml and NccIcon.qml must set textFormat: Text.PlainText
for (const qmlFile of ["Panel.qml", "NccIcon.qml"]) {
  const src = fs.readFileSync(path.join(__dirname, qmlFile), "utf8");
  const textBlocks = src.match(/\bText\s*\{[\s\S]*?\}/g) || [];
  for (const block of textBlocks) {
    assert(
      block.includes("textFormat: Text.PlainText"),
      `${qmlFile} has a Text block without textFormat: Text.PlainText:\n${block}`
    );
  }
}

console.log("All Model.js unit & QML UI safety regression tests passed!");
