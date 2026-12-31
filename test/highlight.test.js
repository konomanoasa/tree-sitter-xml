import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import xml from "@konomanoasa/tree-sitter-xml";
import Parser from "tree-sitter";
import { createTreeSitter, root } from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";

function captures(source) {
  const parser = createParser();
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false, root.toString());
  return new Parser.Query(xml, xml.HIGHLIGHTS_QUERY)
    .captures(root)
    .map(({ name, node }) => {
      assert.equal(node.childCount, 0, node.type);
      assert.ok(node.startIndex < node.endIndex);
      return [name, node.text];
    });
}
test("Names retain their roles inside a duplicate attribute issue", () => {
  assert.deepEqual(captures('<p:a x="1" x="&amp;"/>'), [
    ["tag.delimiter", "<"],
    ["module", "p"],
    ["punctuation.delimiter", ":"],
    ["tag", "a"],
    ["tag.attribute", "x"],
    ["operator", "="],
    ["punctuation.delimiter", '"'],
    ["string", "1"],
    ["punctuation.delimiter", '"'],
    ["tag.attribute", "x"],
    ["operator", "="],
    ["punctuation.delimiter", '"'],
    ["character.special", "&"],
    ["character.special", "amp"],
    ["character.special", ";"],
    ["punctuation.delimiter", '"'],
    ["tag.delimiter", "/"],
    ["tag.delimiter", ">"],
  ]);
});
test("Name parts after extra colons keep the tag or attribute capture", () => {
  assert.deepEqual(
    captures("<a:b:c d:e:f='v'/>").filter(([, text]) => /^[a-f:]$/.test(text)),
    [
      ["module", "a"],
      ["punctuation.delimiter", ":"],
      ["tag", "b"],
      ["tag", "c"],
      ["module", "d"],
      ["punctuation.delimiter", ":"],
      ["tag.attribute", "e"],
      ["tag.attribute", "f"],
    ],
  );
});

test("Only written name fragments receive the original name's capture", () => {
  const input =
    "<?a\0b?><!DOCTYPE r [<!ENTITY c\0d ''><!NOTATION e\0f SYSTEM ''><!ATTLIST r k (g\0h|j) 'j'>]><i\0j k\0l='v'>&m\0n;</r>";
  const names = captures(input).filter(([, text]) => /^[a-n]$/.test(text));
  assert.deepEqual(names, [
    ["keyword", "a"],
    ["keyword", "b"],
    ["constant", "c"],
    ["constant", "d"],
    ["constant", "e"],
    ["constant", "f"],
    ["tag.attribute", "k"],
    ["constant", "g"],
    ["constant", "h"],
    ["constant", "j"],
    ["string", "j"],
    ["tag", "i"],
    ["tag", "j"],
    ["tag.attribute", "k"],
    ["tag.attribute", "l"],
    ["character.special", "m"],
    ["character.special", "n"],
  ]);
});

test("XML and DTD opening punctuation is separate from each keyword", () => {
  const source =
    "<?xml version='1.0'?><!DOCTYPE r [<!ELEMENT r EMPTY><!ATTLIST r><!ENTITY e ''><!NOTATION n PUBLIC 'p'>]><r/>";
  assert.deepEqual(
    captures(source).filter(
      ([name, text]) =>
        name === "keyword" ||
        (name === "punctuation.delimiter" && ["<", "!", "?"].includes(text)),
    ),
    [
      ["punctuation.delimiter", "<"],
      ["punctuation.delimiter", "?"],
      ["keyword", "xml"],
      ["punctuation.delimiter", "?"],
      ["punctuation.delimiter", "<"],
      ["punctuation.delimiter", "!"],
      ["keyword", "DOCTYPE"],
      ["punctuation.delimiter", "<"],
      ["punctuation.delimiter", "!"],
      ["keyword", "ELEMENT"],
      ["keyword", "EMPTY"],
      ["punctuation.delimiter", "<"],
      ["punctuation.delimiter", "!"],
      ["keyword", "ATTLIST"],
      ["punctuation.delimiter", "<"],
      ["punctuation.delimiter", "!"],
      ["keyword", "ENTITY"],
      ["punctuation.delimiter", "<"],
      ["punctuation.delimiter", "!"],
      ["keyword", "NOTATION"],
      ["keyword", "PUBLIC"],
    ],
  );
});

test("Unknown markup captures delimiters without highlighting fragments or input failures", () => {
  assert.deepEqual(captures("<!x\0y><r/>"), [
    ["punctuation.delimiter", "<"],
    ["punctuation.delimiter", "!"],
    ["punctuation.delimiter", ">"],
    ["tag.delimiter", "<"],
    ["tag", "r"],
    ["tag.delimiter", "/"],
    ["tag.delimiter", ">"],
  ]);
});

test("An unfinished markup opener colors the bracket but leaves the hyphen uncolored", () => {
  assert.deepEqual(captures("<!-"), [
    ["punctuation.delimiter", "<"],
    ["punctuation.delimiter", "!"],
  ]);
  assert.deepEqual(captures("<!["), [
    ["punctuation.delimiter", "<"],
    ["punctuation.delimiter", "!"],
    ["punctuation.delimiter", "["],
  ]);
});

test("Unclosed CDATA keeps its opening punctuation and keyword", () => {
  assert.deepEqual(captures("<a><![CDATA[&amp;"), [
    ["tag.delimiter", "<"],
    ["tag", "a"],
    ["tag.delimiter", ">"],
    ["punctuation.delimiter", "<"],
    ["punctuation.delimiter", "!"],
    ["punctuation.delimiter", "["],
    ["keyword", "CDATA"],
    ["punctuation.delimiter", "["],
  ]);
});
test("Entity names and parameter markers distinguish declarations from references", () => {
  assert.deepEqual(
    captures(
      '<!DOCTYPE a [<!ENTITY b "text"><!ENTITY % p "">%p;]><a>&b;</a>',
    ).filter(([, text]) => ["b", "%", "p"].includes(text)),
    [
      ["constant", "b"],
      ["punctuation.delimiter", "%"],
      ["constant", "p"],
      ["character.special", "%"],
      ["character.special", "p"],
      ["character.special", "b"],
    ],
  );
});

test("Malformed entity names keep their declaration and reference captures", () => {
  assert.deepEqual(
    captures(
      '<!DOCTYPE r [<!ENTITY a:b ""><!ENTITY % c:d "">%c:d;]><r>&a:b;</r>',
    ).filter(([, text]) => text.includes(":")),
    [
      ["constant", "a:b"],
      ["constant", "c:d"],
      ["character.special", "c:d"],
      ["character.special", "a:b"],
    ],
  );
});

test("Fragments of a malformed entity name keep its capture without the damage between them", () => {
  assert.deepEqual(
    captures("<!DOCTYPE r [<!ENTITY 1\0a ''>%2\0b;]><r>&3\0c;</r>").filter(
      ([, text]) => /^[1-3a-c\0]+$/.test(text),
    ),
    [
      ["constant", "1"],
      ["constant", "a"],
      ["character.special", "2"],
      ["character.special", "b"],
      ["character.special", "3"],
      ["character.special", "c"],
    ],
  );
});
test("the CLI validates capture names and renders tag delimiters while leaving body text uncolored", () => {
  using runner = createTreeSitter();
  const captures = join(runner.directory, "captures.txt");
  const { valid_captures } = JSON.parse(
    readFileSync(join(root, ".tsqueryrc.json"), "utf8"),
  );
  const names = Object.keys(valid_captures.highlights);
  writeFileSync(captures, `${names.join("\n")}\n`);
  const firstThemeColor = 17;
  const config = JSON.parse(readFileSync(runner.configPath, "utf8"));
  config.theme = Object.fromEntries(
    names.map((name, index) => [name, index + firstThemeColor]),
  );
  writeFileSync(runner.configPath, JSON.stringify(config));
  const result = runner.run(
    [
      "highlight",
      "--check",
      "--captures-path",
      captures,
      "--config-path",
      runner.configPath,
      "--html",
      "--layout",
      "fragment",
      "--style",
      "classes",
      "--scope",
      "text.xml",
    ],
    {
      input: "<p>x</p>\n",
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const code = result.stdout.match(/<pre><code>(.*?)<[/]code><[/]pre>/s);
  assert.ok(code, result.stdout);
  const spans = code[1].matchAll(
    /<span class='([^']+)'>([^<]+)<[/]span>|([^<]+)/g,
  );
  assert.deepEqual(
    Array.from(spans, ([, classes = "", text, plain]) => [
      classes.replaceAll(" ", "."),
      (text ?? plain)
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&"),
    ]),
    [
      ["tag.delimiter", "<"],
      ["tag", "p"],
      ["tag.delimiter", ">"],
      ["", "x"],
      ["tag.delimiter", "<"],
      ["tag.delimiter", "/"],
      ["tag", "p"],
      ["tag.delimiter", ">"],
    ],
  );
});

test("Interrupted delimiters and digits retain their roles without capturing the intervening character", () => {
  assert.deepEqual(captures("<\0!-\0-a>b--><r>&\0#65;&#\0x41;&\0#x4\0F;</r>"), [
    ["comment", "<"],
    ["comment", "!"],
    ["comment", "-"],
    ["comment", "-"],
    ["comment", "a>b"],
    ["comment", "-->"],
    ["tag.delimiter", "<"],
    ["tag", "r"],
    ["tag.delimiter", ">"],
    ["character.special", "&"],
    ["character.special", "#"],
    ["character.special", "65"],
    ["character.special", ";"],
    ["character.special", "&#"],
    ["character.special", "x"],
    ["character.special", "41"],
    ["character.special", ";"],
    ["character.special", "&"],
    ["character.special", "#x"],
    ["character.special", "4"],
    ["character.special", "F"],
    ["character.special", ";"],
    ["tag.delimiter", "<"],
    ["tag.delimiter", "/"],
    ["tag", "r"],
    ["tag.delimiter", ">"],
  ]);
  assert.deepEqual(captures("<\0?p?\0><r><\0/r>"), [
    ["punctuation.delimiter", "<"],
    ["punctuation.delimiter", "?"],
    ["keyword", "p"],
    ["punctuation.delimiter", "?"],
    ["punctuation.delimiter", ">"],
    ["tag.delimiter", "<"],
    ["tag", "r"],
    ["tag.delimiter", ">"],
    ["tag.delimiter", "<"],
    ["tag.delimiter", "/"],
    ["tag", "r"],
    ["tag.delimiter", ">"],
  ]);
});

test("Partial closing delimiters keep their capture within their owner", () => {
  assert.deepEqual(captures("<!--x--"), [
    ["comment", "<!--"],
    ["comment", "x"],
    ["comment", "--"],
  ]);
  assert.deepEqual(captures("<?p?"), [
    ["punctuation.delimiter", "<"],
    ["punctuation.delimiter", "?"],
    ["keyword", "p"],
    ["punctuation.delimiter", "?"],
  ]);
});

test("Brackets around DTD structures differ from the brackets of a CDATA section", () => {
  assert.deepEqual(
    captures(
      "<!DOCTYPE r [<!ELEMENT r (a,(b))><!ELEMENT s (#PCDATA)><!ATTLIST r k (x) #IMPLIED l NOTATION (n) #IMPLIED>]><r><![CDATA[]]></r>",
    ).filter(([, text]) => /^[()[\]]$/.test(text)),
    [
      ["punctuation.bracket", "["],
      ["punctuation.bracket", "("],
      ["punctuation.bracket", "("],
      ["punctuation.bracket", ")"],
      ["punctuation.bracket", ")"],
      ["punctuation.bracket", "("],
      ["punctuation.bracket", ")"],
      ["punctuation.bracket", "("],
      ["punctuation.bracket", ")"],
      ["punctuation.bracket", "("],
      ["punctuation.bracket", ")"],
      ["punctuation.bracket", "]"],
      ["punctuation.delimiter", "["],
      ["punctuation.delimiter", "["],
      ["punctuation.delimiter", "]"],
      ["punctuation.delimiter", "]"],
    ],
  );
});

test("DTD separators and quantifiers retain their roles in valid and recovered groups", () => {
  const symbols = (source) =>
    captures(source).filter(([, text]) => /^[?,|+*]$/.test(text));
  assert.deepEqual(
    symbols(
      "<!DOCTYPE r [<!ELEMENT r (a?,(b|c)+)*><!ELEMENT s (d|e)?><!ELEMENT t (#PCDATA|a)*><!ATTLIST r k (x|y) #IMPLIED>]><r/>",
    ),
    [
      ["operator", "?"],
      ["punctuation.delimiter", ","],
      ["punctuation.delimiter", "|"],
      ["operator", "+"],
      ["operator", "*"],
      ["punctuation.delimiter", "|"],
      ["operator", "?"],
      ["punctuation.delimiter", "|"],
      ["operator", "*"],
      ["punctuation.delimiter", "|"],
    ],
  );
  assert.deepEqual(
    symbols("<!DOCTYPE r [<!ELEMENT r (a,b|c)><!ELEMENT s (#PCDATA|a)?>]><r/>"),
    [
      ["punctuation.delimiter", ","],
      ["punctuation.delimiter", "|"],
      ["punctuation.delimiter", "|"],
      ["operator", "?"],
    ],
  );
});

test("The closing angle stays with its instruction when the question mark is absent", () => {
  assert.deepEqual(captures("<?pi><r/>"), [
    ["punctuation.delimiter", "<"],
    ["punctuation.delimiter", "?"],
    ["keyword", "pi"],
    ["punctuation.delimiter", ">"],
    ["tag.delimiter", "<"],
    ["tag", "r"],
    ["tag.delimiter", "/"],
    ["tag.delimiter", ">"],
  ]);
});
