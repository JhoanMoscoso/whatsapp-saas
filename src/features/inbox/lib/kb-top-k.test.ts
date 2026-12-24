import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveKbTopK } from "./kb-top-k.ts";
import { WORKSPACE_WHATSAPP_SETTINGS } from "../services/whatsapp-provider.ts";

test("defaults to 6 when the config or the value is absent", () => {
  assert.equal(resolveKbTopK(undefined), 6);
  assert.equal(resolveKbTopK(null), 6);
  assert.equal(resolveKbTopK({}), 6);
  assert.equal(resolveKbTopK({ kb_top_k: null }), 6);
});

test("defaults to 6 when the value is not a finite number", () => {
  for (const kb_top_k of ["abc", "", "  ", true, [], {}, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(resolveKbTopK({ kb_top_k }), 6, String(kb_top_k));
  }
});

test("keeps a value within range, numeric strings included", () => {
  assert.equal(resolveKbTopK({ kb_top_k: 3 }), 3);
  assert.equal(resolveKbTopK({ kb_top_k: 8 }), 8);
  assert.equal(resolveKbTopK({ kb_top_k: "8" }), 8);
  assert.equal(resolveKbTopK({ kb_top_k: 10 }), 10);
});

test("clamps to [3, 10] and drops decimals", () => {
  assert.equal(resolveKbTopK({ kb_top_k: 0 }), 3);
  assert.equal(resolveKbTopK({ kb_top_k: -4 }), 3);
  assert.equal(resolveKbTopK({ kb_top_k: 50 }), 10);
  assert.equal(resolveKbTopK({ kb_top_k: 4.7 }), 4);
});

test("kb_top_k survives a WhatsApp provider switch", () => {
  assert.ok((WORKSPACE_WHATSAPP_SETTINGS as readonly string[]).includes("kb_top_k"));
});
