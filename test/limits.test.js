import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

test("A deeply nested element releases its name state before the next sibling", () => {
  const parser = createParser();
  const depth = 1200;
  const attributeCount = 1024;
  const nested = "<b>".repeat(depth) + "</b>".repeat(depth);
  const attrs = Array.from(
    { length: attributeCount },
    (_, i) => ` k${i}='v'`,
  ).join("");
  const source = `<root>${nested}<a${attrs} k0='v'/><x></X></x></root>`;
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  assert.equal(root.endIndex, source.length);
  assert.deepEqual(
    root.descendantsOfType("syntax_issue").map((n) => n.text),
    ["k0", "</X>"],
  );
});
