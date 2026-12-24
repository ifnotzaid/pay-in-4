import { test } from "node:test";
import assert from "node:assert/strict";
import { partOf } from "../src/static.ts";

test("a browser can ask for part of a file", () => {
  assert.deepEqual(partOf("bytes=0-1", 1000), { start: 0, end: 1 });
  assert.deepEqual(partOf("bytes=500-", 1000), { start: 500, end: 999 });
  assert.deepEqual(partOf("bytes=-200", 1000), { start: 800, end: 999 });
  assert.deepEqual(partOf("bytes=-5000", 1000), { start: 0, end: 999 });
  assert.deepEqual(partOf("bytes=900-5000", 1000), { start: 900, end: 999 });
});

test("a part outside the file is refused, and a header we do not understand gets the whole file", () => {
  assert.equal(partOf("bytes=1000-", 1000), "bad");
  assert.equal(partOf("bytes=-0", 1000), "bad");
  for (const header of [undefined, "", "bytes=-", "bytes=5-2", "bytes=0-1,5-6", "lines=1-2"]) assert.equal(partOf(header, 1000), null);
});
