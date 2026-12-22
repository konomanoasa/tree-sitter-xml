import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-xml";
import Parser from "tree-sitter";

test("Node.js captures written tag names and exposes node metadata", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);
  const source = "<p>text</p>";
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "document");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.equal(root.descendantsOfType("syntax_issue").length, 0);
  assert.ok(
    language.nodeTypeInfo.some(
      (node) => node.type === "document" && node.named,
    ),
  );
  const tags = new Parser.Query(language, language.HIGHLIGHTS_QUERY)
    .captures(root)
    .filter((capture) => capture.name === "tag");
  assert.deepEqual(
    tags.map((capture) => capture.node.text),
    ["p", "p"],
  );
});
