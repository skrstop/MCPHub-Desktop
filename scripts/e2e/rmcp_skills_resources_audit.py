#!/usr/bin/env python3
"""Skills/resources connectivity audit (live MCP surface).

Covers:
- resources/list on /mcp (builtin scope) — must return a valid list.
- tools/list on /mcp — skill tools (skill_list / skill_get /
  skill_get_file) presence check. By design (#1587) they ride GROUP
  endpoints when skillsDelivery is tools/both; on the bare builtin scope they
  are expected absent — the script reports the actual state.
- resources/directory/read unauthenticated direct request — must not 5xx;
  unauth access is answered with a JSON-RPC error or empty result, never a
  panic/500.
Run against a running desktop HTTP server (default 127.0.0.1:23333).
"""
import json, http.client, os, sys

BASE_HOST, BASE_PORT = "127.0.0.1", int(os.environ.get("MCPHUB_PORT", "23333"))
VERSION = "2025-06-18"
PASS = FAIL = 0
FAILURES = []

def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"PASS {name}")
    else:
        FAIL += 1
        FAILURES.append((name, detail))
        print(f"FAIL {name}: {detail}")

def parse(raw):
    for line in raw.splitlines():
        if line.startswith("data:"):
            try:
                return json.loads(line[5:].strip())
            except Exception:
                pass
    try:
        return json.loads(raw)
    except Exception:
        return None

def init():
    conn = http.client.HTTPConnection(BASE_HOST, BASE_PORT, timeout=20)
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                       "params": {"protocolVersion": VERSION, "capabilities": {},
                                  "clientInfo": {"name": "skills-audit", "version": "1"}}})
    conn.request("POST", "/mcp", body, {"Content-Type": "application/json",
                                        "Accept": "application/json, text/event-stream"})
    resp = conn.getresponse()
    sid = resp.getheader("mcp-session-id")
    resp.read()
    conn.close()
    return sid

def post(session, method, params, extra_headers=None):
    conn = http.client.HTTPConnection(BASE_HOST, BASE_PORT, timeout=30)
    body = json.dumps({"jsonrpc": "2.0", "id": 2, "method": method, "params": params})
    h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
         "MCP-Protocol-Version": VERSION}
    if session:
        h["mcp-session-id"] = session
    if extra_headers:
        h.update(extra_headers)
    conn.request("POST", "/mcp", body, h)
    resp = conn.getresponse()
    raw = resp.read().decode("utf-8", "replace")
    conn.close()
    return resp.status, parse(raw)

def main():
    sid = init()
    check("initialize returns session", bool(sid), f"sid={sid!r}")

    # --- item 9: resources/list ---
    status, r = post(sid, "resources/list", {})
    resources = (r or {}).get("result", {}).get("resources")
    check("resources/list returns 200", status == 200, f"status={status}")
    check("resources/list returns a list payload", isinstance(resources, list),
          f"resp={json.dumps(r, ensure_ascii=False)[:200] if r else r}")
    if isinstance(resources, list):
        check("resources/list entries have uri/name",
              all(("uri" in x and "name" in x) for x in resources),
              f"sample={json.dumps(resources[:2], ensure_ascii=False)[:200]}")

    # --- item 6: skill tools on the builtin / bare scope ---
    status, r = post(sid, "tools/list", {})
    tools = (r or {}).get("result", {}).get("tools") or []
    names = [t.get("name") for t in tools]
    SKILL_TOOLS = ["skill_list", "skill_get", "skill_get_file"]
    present = [n for n in SKILL_TOOLS if n in names]
    print(f"INFO tools/list count={len(tools)} skillToolsPresent={present}")
    check("tools/list returns 200 with tool array", status == 200 and isinstance(tools, list),
          f"status={status}")
    # Design intent (#1587): skill tools ride group endpoints, not the bare
    # builtin scope. Absence here is expected; presence is also fine.
    check("tools/list schema valid (name+inputSchema)",
          all("name" in t and "inputSchema" in t for t in tools), "missing fields")

    # --- item 15: unauthenticated direct resources/directory/read ---
    status, r = post(None, "resources/directory/read", {"uri": "skill://mcphub-desktop/"},
                     extra_headers={"mcp-session-id": sid} if sid else None)
    # Unauth direct request must be answered safely: either a JSON-RPC error
    # object or a valid result — never a transport-level 5xx/panic.
    check("resources/directory/read unauth: no 5xx", status < 500, f"status={status}")
    check("resources/directory/read unauth: jsonrpc envelope",
          r is None or "jsonrpc" in r or "error" in r or "result" in r,
          f"resp={json.dumps(r, ensure_ascii=False)[:200] if r else r}")
    if r and r.get("error"):
        print(f"INFO unauth directory/read error code={r['error'].get('code')} msg={r['error'].get('message')}")
    # Also probe the bare route without any session at all
    status2, r2 = post(None, "resources/directory/read", {"uri": "skill://x/"})
    check("resources/directory/read no-session: no 5xx", status2 < 500, f"status={status2}")

    print(f"\n{PASS} passed, {FAIL} failed")
    if FAILURES:
        for n, d in FAILURES:
            print(f"  FAILED: {n} — {d}")
    sys.exit(1 if FAIL else 0)

if __name__ == "__main__":
    main()
