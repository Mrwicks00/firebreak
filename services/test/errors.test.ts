import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GUARD_ERRORS, guardCodeFromTxError, guardError } from "../lib/errors.ts";

test("error table equals the table in docs/03", () => {
  const doc = readFileSync(new URL("../../docs/03-PROGRAM-SPEC.md", import.meta.url), "utf8");
  const spec = [...doc.matchAll(/^\| (\d{4}) \| (\w+)/gm)].map((m) => [Number(m[1]), m[2]]);
  assert.deepEqual(GUARD_ERRORS.map((e) => [e.code, e.name]), spec);
  for (const e of GUARD_ERRORS) assert.ok(e.explain.length > 10);
});

test("guard codes are picked out of RPC transaction errors", () => {
  assert.equal(guardCodeFromTxError({ InstructionError: [1, { Custom: 6006 }] }), 6006);
  assert.equal(guardCodeFromTxError({ InstructionError: [0, { Custom: 12289 }] }), undefined, "Phoenix's code is not ours");
  assert.equal(guardCodeFromTxError({ InstructionError: [0, "InvalidAccountData"] }), undefined);
  assert.equal(guardCodeFromTxError(null), undefined);
  assert.equal(guardError(6013)?.retryable, true);
  assert.equal(guardError(7001)?.retryable, false);
});
