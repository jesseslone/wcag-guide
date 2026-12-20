import test from "node:test";
import assert from "node:assert/strict";

import { createAccessControl } from "../src/app/sharing.js";

function clock(start = 1_000_000) {
  let time = start;
  return { now: () => time, advance: (ms) => { time += ms; } };
}

test("an invite link joins and yields a session the server accepts", () => {
  const access = createAccessControl({ secret: "s".repeat(32) });
  const invite = access.createInvite();

  const joined = access.join({ code: invite.code, client: "10.0.0.5" });

  assert.equal(joined.ok, true);
  assert.equal(access.verifySession(joined.session), true);
  assert.equal(access.verifySession("forged.token"), false);
  assert.equal(access.verifySession(undefined), false);
});

test("the invite's PIN joins too, and a wrong PIN does not", () => {
  const access = createAccessControl({ secret: "s".repeat(32) });
  const invite = access.createInvite();

  assert.match(invite.pin, /^\d{6}$/);
  assert.equal(access.join({ pin: "000000" === invite.pin ? "111111" : "000000", client: "10.0.0.5" }).ok, false);
  assert.equal(access.join({ pin: invite.pin, client: "10.0.0.5" }).ok, true);
});

test("invites expire after 24 hours", () => {
  const time = clock();
  const access = createAccessControl({ secret: "s".repeat(32), now: time.now });
  const invite = access.createInvite();

  time.advance(24 * 60 * 60 * 1000 + 1);

  assert.equal(access.join({ code: invite.code, client: "10.0.0.5" }).ok, false);
  assert.equal(access.join({ pin: invite.pin, client: "10.0.0.5" }).ok, false);
});

test("a client that keeps guessing PINs is locked out, even with the right one", () => {
  const time = clock();
  const access = createAccessControl({ secret: "s".repeat(32), now: time.now });
  const invite = access.createInvite();
  const wrong = invite.pin === "000000" ? "111111" : "000000";

  for (let i = 0; i < 5; i += 1) {
    access.join({ pin: wrong, client: "10.0.0.9" });
  }

  const blocked = access.join({ pin: invite.pin, client: "10.0.0.9" });
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /too many/i);
  assert.equal(access.join({ pin: invite.pin, client: "10.0.0.5" }).ok, true);

  time.advance(15 * 60 * 1000 + 1);
  assert.equal(access.join({ pin: invite.pin, client: "10.0.0.9" }).ok, true);
});

test("sessions expire", () => {
  const time = clock();
  const access = createAccessControl({ secret: "s".repeat(32), now: time.now });
  const { session } = access.join({ code: access.createInvite().code, client: "10.0.0.5" });

  time.advance(12 * 60 * 60 * 1000 + 1);

  assert.equal(access.verifySession(session), false);
});
