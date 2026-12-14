import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BoxTools, _internal } from "../index.mjs"
const { localName } = _internal

const dirs = []
const servers = []
function home() {
  const d = mkdtempSync(join(tmpdir(), "tools-box-"))
  dirs.push(d)
  return d
}
const input = (directory = home()) => ({ directory, client: { auth: { set: async () => {} } } })
const ctx = () => ({ abort: new AbortController().signal })
const settle = () => new Promise((r) => setTimeout(r, 50))
afterEach(() => {
  delete process.env.BOX_API_KEY
  for (const s of servers.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const STATUS = { name: "box_status", description: "Status", inputSchema: { type: "object", properties: {} } }
const SHELL = { name: "shell", description: "Run a command", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }

// A fake box MCP server: bearer key, session ids, tools/list and tools/call.
async function fakeBox({ key = "cb_test", tools = [STATUS, SHELL], sse = false } = {}) {
  const state = { tools, sessions: new Set(), calls: [], inits: 0, auth: [] }
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    state.auth.push(req.headers.authorization)
    if (req.headers.authorization !== "Bearer " + state.key) return res.writeHead(401).end()
    const msg = JSON.parse(body)
    const reply = (result) => {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })
      if (sse) {
        res.writeHead(200, { "content-type": "text/event-stream" })
        return res.end("event: message\ndata: " + payload + "\n\n")
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(payload)
    }
    if (msg.method === "initialize") {
      state.inits++
      const id = "s" + state.inits
      state.sessions.add(id)
      res.setHeader("mcp-session-id", id)
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "box", version: "1" } })
    }
    if (!state.sessions.has(req.headers["mcp-session-id"])) return res.writeHead(404).end()
    if (msg.method === "notifications/initialized") return res.writeHead(202).end()
    if (msg.method === "tools/list") return reply({ tools: state.tools })
    if (msg.method === "tools/call") {
      state.calls.push(msg.params)
      if (msg.params.name.startsWith("composio_"))
        return (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown tool: " + msg.params.name } })))
      if (msg.params.name === "screenshot")
        return reply({ content: [{ type: "text", text: "the screen" }, { type: "image", mimeType: "image/png", data: Buffer.from("PNGDATA").toString("base64") }] })
      if (msg.params.name === "box_status") return reply({ content: [], structuredContent: { state: "running" } })
      if (msg.params.name === "shell" && msg.params.arguments.command === "false")
        return reply({ isError: true, content: [{ type: "text", text: "exit 1" }] })
      return reply({ content: [{ type: "text", text: "ran " + msg.params.name }] })
    }
    reply({})
  })
  state.key = key
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  servers.push(server)
  state.base = "http://127.0.0.1:" + server.address().port
  return state
}

test("box_ prefix is dropped so magpie's own prefix is not doubled", () => {
  assert.equal(localName("box_status"), "status")
  assert.equal(localName("shell"), "shell")
  assert.equal(localName("box_"), "box_")
  assert.equal(localName("box_list_tools"), "box_list_tools")
})

test("loading never waits on the network and names the bundled tools", async () => {
  const started = Date.now()
  const plugin = await BoxTools(input(), { mcpBaseUrl: "http://127.0.0.1:9" })
  assert.ok(Date.now() - started < 1000)
  assert.ok(plugin.tool.list_tools && plugin.tool.call_tool)
  assert.equal(plugin.auth.provider, "simular-box")
  assert.deepEqual(plugin.auth.methods.map((m) => m.type), ["oauth", "oauth", "api"])
  assert.match(plugin.auth.methods[1].label, /connected accounts/)
})

test("a named tool runs on box with the key, over one session", async () => {
  const box = await fakeBox()
  const directory = home()
  writeFileSync(join(directory, "simular-box-tools.json"), JSON.stringify({ tools: [STATUS, SHELL] }))
  const plugin = await BoxTools(input(directory), { mcpBaseUrl: box.base, apiKey: "cb_test" })
  assert.ok(plugin.tool.status && plugin.tool.shell)
  const out = await plugin.tool.shell.execute({ command: "ls" }, ctx())
  assert.equal(out.output, "ran shell")
  const st = await plugin.tool.status.execute({}, ctx())
  assert.equal(st.output, '{"state":"running"}')
  assert.deepEqual(box.calls.map((c) => c.name).filter((n) => n !== undefined).slice(-2), ["shell", "box_status"])
  assert.ok(box.auth.every((a) => a === "Bearer cb_test"))
  assert.ok(box.inits <= 2) // the background refresh may open its own
  assert.ok(!JSON.stringify(out).includes("cb_test"))
})

test("server-sent event replies are read", async () => {
  const box = await fakeBox({ sse: true })
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base, apiKey: "cb_test" })
  const out = await plugin.tool.call_tool.execute({ name: "box_status", arguments: {} }, ctx())
  assert.equal(out.output, '{"state":"running"}')
})

test("a forgotten session is opened again", async () => {
  const box = await fakeBox()
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base, apiKey: "cb_test" })
  await settle()
  await plugin.tool.call_tool.execute({ name: "shell", arguments: { command: "ls" } }, ctx())
  box.sessions.clear()
  const out = await plugin.tool.call_tool.execute({ name: "shell", arguments: { command: "pwd" } }, ctx())
  assert.equal(out.output, "ran shell")
})

test("a tool error is a failed call with box's words", async () => {
  const box = await fakeBox()
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base, apiKey: "cb_test" })
  await assert.rejects(() => plugin.tool.call_tool.execute({ name: "shell", arguments: { command: "false" } }, ctx()), /box tool failed: exit 1/)
})

test("a rejected key asks for sign-in", async () => {
  const box = await fakeBox()
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base, apiKey: "cb_wrong" })
  await assert.rejects(
    () => plugin.tool.call_tool.execute({ name: "box_status" }, ctx()),
    (e) => e.signIn === "expired" && /rejected the key/.test(e.message),
  )
})

test("no sign-in says how to sign in", async () => {
  const box = await fakeBox()
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base })
  await assert.rejects(() => plugin.tool.call_tool.execute({ name: "box_status" }, ctx()), /Not signed in to box/)
})

test("the signed-in account from ctx.getAuth is used", async () => {
  const box = await fakeBox({ key: "cb_ctx" })
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base })
  const out = await plugin.tool.call_tool.execute({ name: "box_status" }, { ...ctx(), getAuth: async () => ({ type: "api", key: "cb_ctx" }) })
  assert.equal(out.output, '{"state":"running"}')
})

test("list_tools reads live and keeps the list for the next load", async () => {
  const box = await fakeBox()
  const directory = home()
  const plugin = await BoxTools(input(directory), { mcpBaseUrl: box.base, apiKey: "cb_test" })
  box.tools = [STATUS, SHELL, { name: "box_new", description: "New thing", inputSchema: { type: "object" } }]
  const all = await plugin.tool.list_tools.execute({}, ctx())
  assert.equal(all.length, 3)
  const some = await plugin.tool.list_tools.execute({ keyword: "new" }, ctx())
  assert.deepEqual(some.map((t) => t.name), ["box_new"])
  const kept = JSON.parse(readFileSync(join(directory, "simular-box-tools.json"), "utf8"))
  assert.equal(kept.tools.length, 3)
  const next = await BoxTools(input(directory), { mcpBaseUrl: "http://127.0.0.1:9" })
  assert.ok(next.tool.new && next.tool.status && next.tool.shell)
})

test("call_tool refuses a malformed name", async () => {
  const plugin = await BoxTools(input(), { mcpBaseUrl: "http://127.0.0.1:9", apiKey: "k" })
  await assert.rejects(() => plugin.tool.call_tool.execute({ name: "../x" }, ctx()), /Give the tool's name/)
})

test("only https or loopback endpoints are accepted", async () => {
  await assert.rejects(() => BoxTools(input(), { mcpBaseUrl: "http://example.com" }), /HTTPS/)
})

test("images are saved to files the agent can open, text kept", async () => {
  const box = await fakeBox()
  const imageDir = home()
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base, apiKey: "cb_test", imageDir })
  const out = await plugin.tool.call_tool.execute({ name: "screenshot" }, ctx())
  const m = /^the screen\n\[image image\/png saved to (.+\.png)\]$/.exec(out.output)
  assert.ok(m, out.output)
  assert.equal(readFileSync(m[1], "utf8"), "PNGDATA")
  // newer magpie hands the agent box's own parts, the image as an image
  assert.deepEqual(out.content, [
    { type: "text", text: "the screen" },
    { type: "image", data: Buffer.from("PNGDATA").toString("base64"), mimeType: "image/png" },
  ])
})

test("structured-only results come back as one text part", async () => {
  const box = await fakeBox()
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base, apiKey: "cb_test" })
  const out = await plugin.tool.call_tool.execute({ name: "box_status" }, ctx())
  assert.deepEqual(out.content, [{ type: "text", text: '{"state":"running"}' }])
})

// A fake box authorization server: metadata under the MCP path, dynamic
// registration and a token endpoint.
async function fakeAuth() {
  const state = { registrations: [], tokens: [] }
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    const url = new URL(req.url, state.base)
    const json = (v) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)) }
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
      return json({ authorization_servers: [state.base], resource: state.base + "/mcp" })
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return json({ issuer: state.base, authorization_endpoint: state.base + "/authorize", token_endpoint: state.base + "/token", registration_endpoint: state.base + "/register", code_challenge_methods_supported: ["S256"] })
    if (url.pathname === "/register") {
      const r = JSON.parse(body)
      state.registrations.push(r)
      return json({ client_id: "client-" + state.registrations.length, token_endpoint_auth_method: "none" })
    }
    if (url.pathname === "/token") {
      state.tokens.push(Object.fromEntries(new URLSearchParams(body)))
      return json({ access_token: "at", refresh_token: "rt", expires_in: 3600, token_type: "Bearer" })
    }
    res.writeHead(404).end()
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  servers.push(server)
  state.base = "http://127.0.0.1:" + server.address().port
  return state
}

test("default sign-in asks for boxes only; the other method adds connect", async () => {
  const auth = await fakeAuth()
  const plugin = await BoxTools(input(), { mcpBaseUrl: auth.base })
  const plain = await plugin.auth.methods[0].authorize()
  const wide = await plugin.auth.methods[1].authorize()
  assert.equal(new URL(plain.url).searchParams.get("scope"), "boxes")
  assert.equal(new URL(wide.url).searchParams.get("scope"), "boxes connect")
  assert.deepEqual(auth.registrations.map((r) => r.scope), ["boxes", "boxes connect"])
})

test("each sign-in registers afresh and finishes through the loopback callback", async () => {
  const auth = await fakeAuth()
  const directory = home()
  const plugin = await BoxTools(input(directory), { mcpBaseUrl: auth.base })
  const flow = await plugin.auth.methods[0].authorize()
  const u = new URL(flow.url)
  const redirect = u.searchParams.get("redirect_uri")
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  assert.equal(u.searchParams.get("resource"), auth.base + "/mcp")
  const done = flow.callback()
  const bad = await fetch(redirect + "?code=x&state=wrong")
  assert.equal(bad.status, 400)
  const ok = await fetch(redirect + "?code=c1&state=" + u.searchParams.get("state"))
  assert.equal(ok.status, 200)
  const result = await done
  assert.equal(result.type, "success")
  assert.equal(result.access, "at")
  assert.equal(auth.tokens[0].code_verifier.length > 40, true)
  await plugin.auth.methods[0].authorize()
  assert.equal(auth.registrations.length, 2)
  // nothing about the client is kept on disk
  const { readdirSync } = await import("node:fs")
  assert.deepEqual(readdirSync(directory).filter((f) => f.includes("oauth")), [])
})

test("a tool this sign-in does not allow says which sign-in has it", async () => {
  const box = await fakeBox()
  const plugin = await BoxTools(input(), { mcpBaseUrl: box.base, apiKey: "cb_test" })
  await assert.rejects(() => plugin.tool.call_tool.execute({ name: "composio_X" }, ctx()), /no tool composio_X for this sign-in.*with connected accounts/)
})
