// Access control for the shared (network-facing) entrance. A person joins with
// an invite link or its 6-digit PIN and gets a signed session cookie. Everyone
// who joins is an operator. Invites live in memory and expire after 24 hours.

import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_PIN_FAILURES = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;

export const sessionCookieName = "wguide_session";

export function createAccessControl({ secret = randomBytes(32).toString("hex"), now = () => Date.now() } = {}) {
  const invites = new Map();
  const failures = new Map();

  function sign(value) {
    return createHmac("sha256", secret).update(value).digest("base64url");
  }

  function liveInvite(predicate) {
    for (const [code, invite] of invites) {
      if (invite.expiresAt <= now()) {
        invites.delete(code);
      } else if (predicate(invite)) {
        return invite;
      }
    }
    return null;
  }

  function issueSession() {
    const expires = String(now() + SESSION_TTL_MS);
    return `${expires}.${sign(expires)}`;
  }

  function lockedOut(client) {
    const record = failures.get(client);
    if (record == null) return false;
    if (record.until != null && record.until <= now()) {
      failures.delete(client);
      return false;
    }
    return record.until != null;
  }

  function recordFailure(client) {
    const record = failures.get(client) ?? { count: 0, until: null };
    record.count += 1;
    if (record.count >= MAX_PIN_FAILURES) {
      record.until = now() + PIN_LOCKOUT_MS;
    }
    failures.set(client, record);
  }

  return {
    createInvite() {
      let pin;
      do {
        pin = String(randomInt(0, 1_000_000)).padStart(6, "0");
      } while (liveInvite((invite) => invite.pin === pin));
      const invite = { code: randomBytes(18).toString("base64url"), pin, expiresAt: now() + INVITE_TTL_MS };
      invites.set(invite.code, invite);
      return { ...invite };
    },

    join({ code, pin, client = "unknown" }) {
      if (code != null) {
        return liveInvite((invite) => invite.code === code)
          ? { ok: true, session: issueSession() }
          : { ok: false, reason: "This invite link has expired or is not valid. Ask for a new one." };
      }
      if (lockedOut(client)) {
        return { ok: false, reason: "Too many wrong PINs. Try again in 15 minutes." };
      }
      if (pin != null && liveInvite((invite) => invite.pin === String(pin).trim())) {
        failures.delete(client);
        return { ok: true, session: issueSession() };
      }
      recordFailure(client);
      return { ok: false, reason: "That PIN is not valid or has expired." };
    },

    verifySession(token) {
      if (typeof token !== "string") return false;
      const [expires, signature] = token.split(".");
      if (!expires || !signature || Number(expires) <= now()) return false;
      const expected = Buffer.from(sign(expires));
      const actual = Buffer.from(signature);
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    }
  };
}

function readCookie(request, name) {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

function clientOf(request) {
  return request.socket?.remoteAddress ?? "unknown";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
}

export function renderJoinPage(message = "") {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Join WCAG-Guide</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 4rem auto; padding: 0 1rem; color: #1a1a1a; }
  label { display: block; font-weight: 600; margin-bottom: .25rem; }
  input { font: inherit; font-size: 1.5rem; letter-spacing: .3em; width: 9ch; padding: .25rem .5rem; }
  button { font: inherit; margin-left: .5rem; padding: .4rem 1rem; }
  .error { color: #9c2f23; font-weight: 600; }
</style>
</head>
<body>
<main>
  <h1>Join WCAG-Guide</h1>
  <p>Open the invite link you were sent, or enter its 6-digit PIN.</p>
  ${message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : ""}
  <form method="post" action="/join">
    <label for="pin">PIN</label>
    <input id="pin" name="pin" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
    <button type="submit">Join</button>
  </form>
</main>
</body>
</html>`;
}

function sendJoinPage(response, status, message) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(renderJoinPage(message));
}

function startSession(response, session) {
  response.writeHead(302, {
    location: "/dashboard",
    "set-cookie": `${sessionCookieName}=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`
  });
  response.end();
}

async function readForm(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
    if (chunks.reduce((n, c) => n + c.length, 0) > 4096) break;
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export function hasSession(access, request) {
  return access.verifySession(readCookie(request, sessionCookieName));
}

// Handles /join and /invites. Returns true when it answered the request.
export async function handleSharingRoute(request, response, { access, shareUrl, requireSession }) {
  const url = new URL(request.url, "http://localhost");

  if (url.pathname === "/join" && request.method === "GET") {
    const code = url.searchParams.get("code");
    if (code == null) {
      sendJoinPage(response, 200);
      return true;
    }
    const joined = access.join({ code, client: clientOf(request) });
    if (joined.ok) startSession(response, joined.session);
    else sendJoinPage(response, 401, joined.reason);
    return true;
  }

  if (url.pathname === "/join" && request.method === "POST") {
    const form = await readForm(request);
    const joined = access.join({ pin: form.get("pin") ?? "", client: clientOf(request) });
    if (joined.ok) startSession(response, joined.session);
    else sendJoinPage(response, 401, joined.reason);
    return true;
  }

  if (url.pathname === "/invites" && request.method === "POST") {
    if (requireSession && !hasSession(access, request)) return false;
    const invite = access.createInvite();
    // Without SHARE_URL, use the name the person opened the dashboard by:
    // if that is a network name, a colleague can reach it too.
    const openedAs = (request.headers.host ?? "localhost").replace(/:\d+$/, "");
    const link = new URL("/join", shareUrl ?? `https://${openedAs}:${process.env.SHARE_PORT || 8443}`);
    link.searchParams.set("code", invite.code);
    const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(link.hostname);
    response.writeHead(201, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify({
      link: link.toString(), pin: invite.pin, expires_at: new Date(invite.expiresAt).toISOString(),
      ...(loopback ? { warning: `This link only opens on this computer, because it uses ${link.hostname}. Open the dashboard by this computer's network name (the name colleagues use to reach it) or start it with ./scripts/dev/up.sh --share, then invite again.` } : {})
    }));
    return true;
  }

  return false;
}

// What the shared entrance does with a request that has no session.
export function refuseWithoutSession(request, response) {
  const wantsPage = request.method === "GET" && (request.headers.accept ?? "").includes("text/html");
  if (wantsPage) {
    response.writeHead(302, { location: "/join" });
    response.end();
    return;
  }
  response.writeHead(401, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { code: "unauthorized", message: "Join with an invite link or PIN first." } }));
}
