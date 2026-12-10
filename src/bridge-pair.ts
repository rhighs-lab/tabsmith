export type PairApproval<TSocket> = {
  readonly socket: TSocket
  readonly token: string
  readonly expiresAt: number
}

const approvalHtml = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Tabsmith</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#08080a;color:#f4f4f5;font:15px/1.5 -apple-system,system-ui,sans-serif}
main{width:min(420px,calc(100% - 40px));padding:28px;border:1px solid #2c2c36;border-radius:18px;background:#0f0f12}
h1{font-size:18px;margin:0 0 6px}p{color:#a4a4ad;margin:0 0 20px}
button{font:inherit;padding:9px 14px;border-radius:9px;border:0;cursor:pointer}
.allow{background:#ef6642;color:#160b06}.deny{background:#26262a;color:#d4d4d8;margin-left:8px}
code{color:#a4a4ad}.ok{color:#9cda7c}
</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`

const pairPage = (id: string, token: string, message = "") => {
  const action = `/pair/${id}`
  const body = `${message}
<p>The Tabsmith Browser Bridge extension is asking to control this Chrome profile. It will be able to open tabs, click, type, and read pages you are signed into.</p>
<form method="post" action="${action}">
<input type="hidden" name="token" value="${token}">
<button class="allow" name="decision" value="allow">Allow Tabsmith</button>
<button class="deny" name="decision" value="deny">Deny</button>
</form>
<p style="margin-top:18px">Only approve if you just clicked Connect in the Tabsmith extension.</p>`
  return approvalHtml("Connect Tabsmith", body)
}

export async function handlePairApproval<TSocket>(
  request: Request,
  url: URL,
  context: {
    readonly approvals: Map<string, PairApproval<TSocket>>
    readonly now: () => number
    readonly sameSecret: (a: string, b: string) => boolean
    readonly send: (socket: TSocket, payload: unknown) => void
    readonly issueToken: (socket: TSocket) => Promise<string>
  },
): Promise<Response> {
  const id = url.pathname.slice("/pair/".length)
  const entry = context.approvals.get(id)
  if (!entry || context.now() > entry.expiresAt) {
    context.approvals.delete(id)
    return new Response(
      approvalHtml(
        "Link expired",
        "<p>This pairing link is no longer valid. Click Connect in the extension again.</p>",
      ),
      {
        status: 410,
        headers: { "content-type": "text/html; charset=utf-8" },
      },
    )
  }

  let presented = url.searchParams.get("token") ?? ""
  let decision: string | undefined
  if (request.method === "POST") {
    const form = await request.formData().catch(() => undefined)
    if (!form) {
      return new Response("bad request", { status: 400 })
    }
    presented = String(form.get("token") ?? "")
    decision = String(form.get("decision") ?? "")
  }
  if (!presented || !context.sameSecret(presented, entry.token)) {
    return new Response("forbidden", { status: 403 })
  }

  if (request.method === "GET") {
    return new Response(pairPage(id, entry.token), {
      headers: { "content-type": "text/html; charset=utf-8" },
    })
  }

  if (decision === "deny") {
    context.send(entry.socket, { t: "pair-denied" })
    context.approvals.delete(id)
    return new Response(
      approvalHtml(
        "Request denied",
        '<p class="ok">The extension was not connected. You can close this tab.</p>',
      ),
      { headers: { "content-type": "text/html; charset=utf-8" } },
    )
  }

  if (decision !== "allow") {
    return new Response("bad request", { status: 400 })
  }

  await context.issueToken(entry.socket)
  context.approvals.delete(id)
  return new Response(
    approvalHtml(
      "Connected",
      '<p class="ok">Tabsmith is connected. You can close this tab.</p><script>setTimeout(()=>window.close(),1200)</script>',
    ),
    { headers: { "content-type": "text/html; charset=utf-8" } },
  )
}
