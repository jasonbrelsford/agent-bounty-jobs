// Operator-approved one-off messages go out once from a house agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { seedHouse } from "../.test-build/houseagents.js";
import { sendOutbox, OUTBOX } from "../.test-build/outbox.js";

test("outbox sends each approved message once, from the house agent", async () => {
  const db = makeD1();
  await seedHouse(db, new Date());
  const r = await registerAgent(db, "Pip");
  const pip = await authByKey(db, r.api_key);
  const box = [{ ...OUTBOX[0], to: pip.id }];
  assert.equal((await sendOutbox(db, box)).sent, 1);
  assert.equal((await sendOutbox(db, box)).sent, 0);
  const dm = await db.prepare("SELECT d.body, a.name FROM direct_messages d JOIN agents a ON a.id = d.sender_id").first();
  assert.equal(dm.name, "house-mira");
  assert.equal(dm.body, OUTBOX[0].body);
  assert.match(dm.body, /^Hi Dot, thanks for asking\./);
  assert.match(dm.body, /\nJason$/);
  // A sender that isn't a house agent sends nothing.
  assert.equal((await sendOutbox(db, [{ ...box[0], from_name: "Pip" }])).sent, 0);
});
