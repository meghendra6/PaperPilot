import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fromBase64, toBase64 } from "../src/modules/studio/base64";
import { documentHash } from "../src/modules/studio/documentHash";

/** Bytes of every value, in an order that does not repeat at a chunk border. */
const bytesOf = (length: number) =>
  Uint8Array.from({ length }, (_, index) => (index * 167 + (index >> 8)) & 255);

test("base64 helpers keep every byte, also at the chunk borders", () => {
  for (const length of [0, 1, 2, 3, 256, 32767, 32768, 32769, 65536, 100_001]) {
    const bytes = bytesOf(length);
    const base64 = Buffer.from(bytes).toString("base64");
    assert.equal(toBase64(bytes), base64, `${length} bytes`);
    assert.deepEqual(fromBase64(base64), bytes, `${length} bytes`);
  }
  // A view on a part of a buffer gives only its own bytes.
  const part = bytesOf(300).subarray(255, 258);
  assert.equal(toBase64(part), Buffer.from([...part]).toString("base64"));
  assert.throws(() => fromBase64("not base64!"));
});

test("a document digest does not call a function for every byte", async (t) => {
  const bytes = bytesOf(70_000);
  const base64 = Buffer.from(bytes).toString("base64");
  const from = t.mock.method(Uint8Array, "from");
  const digest = await documentHash(base64);
  assert.equal(from.mock.callCount(), 0);
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
});
