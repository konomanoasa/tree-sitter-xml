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

test("Names that do not fit in the saved state keep their ranges and suspend only their own checks", () => {
  const parser = createParser();
  const nameLength = 2000;
  const long = "n".repeat(nameLength);
  const tag = `p:${long}`;
  const inner = `<${tag} ${long}='1' ${long}='2' k='1' k='2'><b></c></${tag}>`;
  const source = `<r>${inner}<b></c></b></r>`;
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  assert.equal(root.endIndex, source.length);
  assert.deepEqual(
    root.descendantsOfType("syntax_issue").map((n) => n.text),
    ["k", "</c>"],
  );
  assert.deepEqual(
    root
      .descendantsOfType("local_name")
      .filter((n) => n.text === long)
      .map((n) => n.parent?.type),
    ["tag_name", "attribute_name", "attribute_name", "tag_name"],
  );
  const open = `<r><${long}><b>`;
  assert.deepEqual(
    parser
      .parse(open)
      .rootNode.descendantsOfType("missing_end_tag")
      .map((n) => n.startIndex),
    [open.length, open.length, open.length],
  );
});
