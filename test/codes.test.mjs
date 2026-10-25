import assert from "node:assert/strict";
import test from "node:test";
import { ALPHABET, generateCode, generateJoinCode, hashCode, normalizeCode, verifyCode } from "../lib/codes.mjs";

test("generateCode is eight safe characters in two groups", () => {
  for (let i = 0; i < 200; i += 1) {
    const code = generateCode();
    assert.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    for (const ch of code.replace("-", "")) assert.ok(ALPHABET.includes(ch), ch);
  }
});

test("generateJoinCode is six safe characters", () => {
  for (let i = 0; i < 100; i += 1) {
    const code = generateJoinCode();
    assert.match(code, /^[0-9A-Z]{6}$/);
  }
});

test("normalizeCode accepts dashes, spaces and lower case", () => {
  assert.equal(normalizeCode("abcd-2345"), "ABCD-2345");
  assert.equal(normalizeCode(" abcd 2345 "), "ABCD-2345");
  assert.equal(normalizeCode("ABCD2345"), "ABCD-2345");
});

test("normalizeCode maps the lookalikes a human types", () => {
  assert.equal(normalizeCode("I234-O567"), "1234-0567");
  assert.equal(normalizeCode("l234-o567"), "1234-0567");
});

test("normalizeCode rejects the wrong length or unknown letters", () => {
  assert.equal(normalizeCode("ABC"), null);
  assert.equal(normalizeCode("ABCD-23456"), null);
  assert.equal(normalizeCode("ABCD-234U"), null);
  assert.equal(normalizeCode(""), null);
});

test("the hash matches only the same code, case and dash insensitive", () => {
  const code = generateCode();
  const hash = hashCode(code);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(verifyCode(code, hash), true);
  assert.equal(verifyCode(code.toLowerCase().replace("-", " "), hash), true);
  assert.equal(verifyCode("ZZZZ-ZZZZ", hash), false);
  assert.equal(verifyCode(code, null), false);
});

test("codes do not repeat across a demo-sized batch", () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i += 1) seen.add(generateCode());
  assert.ok(seen.size > 1990);
});

test("hashCode refuses malformed input", () => {
  assert.equal(hashCode("nope"), null);
});
