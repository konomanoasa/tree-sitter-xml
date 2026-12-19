import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import xml from "@konomanoasa/tree-sitter-xml";
import Parser from "tree-sitter";
import { buildParser, createTreeSitter } from "../scripts/tree-sitter.js";

function createUtf8Parser(t) {
  const runner = createTreeSitter();
  t.after(() => runner.close());
  const library = buildParser(runner);
  const file = join(runner.directory, "input.xml");
  return (bytes, edit = "") => {
    writeFileSync(file, bytes);
    const result = runner.run([
      "parse",
      "--encoding",
      "utf8",
      "--cst",
      "--lib-path",
      library,
      "--lang-name",
      "xml",
      file,
      ...(edit ? ["--edits", edit] : []),
    ]);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
}

test("Input decoding, NUL and literal replacement characters are distinct", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [input, reason] of [
    ["\u0000", "invalid_character"],
    ["\ud800", "invalid_encoding"],
    ["\ufffd", ""],
  ]) {
    const root = parser.parse(`<a>${input}ok</a>`).rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((n) => [
          n.firstNamedChild?.firstNamedChild?.type,
          n.startIndex,
          n.endIndex,
        ]),
      reason ? [[reason, 3, 4]] : [],
    );
    assert.equal(root.descendantsOfType("end_tag")[0].text, "</a>");
  }
});
test("Only a leading BOM is removed and newlines retain their original spelling", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse("\uFEFF<a>\r\n\uFEFF\r</a>").rootNode;
  assert.equal(root.firstNamedChild?.startIndex, 1);
  assert.equal(root.descendantsOfType("text")[0].text, "\r\n\uFEFF\r");
  assert.deepEqual(root.descendantsOfType("syntax_issue"), []);
});

test("Byte positions and UTF-16 offsets agree across a supplementary character", (t) => {
  const utf8 = createUtf8Parser(t);
  const before = "<a>𐐀";
  const after = "</a>";
  const cst = utf8(
    Buffer.concat([
      Buffer.from(before),
      Buffer.from([255, 0]),
      Buffer.from(after),
    ]),
  );
  assert.match(cst, /^0:7 +- 0:8 +invalid_encoding/m);
  assert.match(cst, /^0:8 +- 0:9 +invalid_character/m);
  assert.match(cst, /^0:9 +- 0:13 +end_tag: end_tag/m);
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(`${before}\ud800\0${after}`).rootNode;
  assert.deepEqual(
    root
      .descendantsOfType("syntax_issue")
      .map((n) => [n.startIndex, n.endIndex]),
    [
      [5, 6],
      [6, 7],
    ],
  );
});

test("Input problems in markup belong to the name or the syntax owning the gap", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [pattern, owner] of [
    ["<ab@cd/>", "tag_name"],
    ["<@r></r>", "start_tag"],
    ["<r x='1' @ y='2'/>", "empty_element_tag"],
    ["<r x='1'@y='2'></r>", "start_tag"],
    ["<r x @ = '1'/>", "attribute"],
    ["<r x= @ '1'/>", "attribute"],
    ["<r xmlns:p@q='u'/>", "attribute_name"],
    ["<r/@>", "empty_element_tag"],
    ["<r></r@>", "end_tag"],
    ["<r><@/r>", "end_tag"],
    ["<r></p:@r>", "tag_name"],
    ["<?xml@-stylesheet data?><r/>", "processing_target"],
    ["<?pi@ data?><r/>", "processing_instruction"],
    ["<?pi data?@><r/>", "processing_instruction"],
    ["<?x@ml version='1.0'?><r/>", "xml_declaration"],
    ["<?xml @version='1.0'?><r/>", "xml_declaration"],
    ["<?xml ver@sion='1.0'?><r/>", "version_info"],
    ["<?xml version@='1.0'?><r/>", "version_info"],
    ["<?xml version=@ '1.0'?><r/>", "version_info"],
    ["<?xml version='1.0' @ encoding='UTF-8'?><r/>", "xml_declaration"],
    ["<?xml version='1.0'?@><r/>", "xml_declaration"],
    ["<!DOC@TYPE r><r/>", "doctype"],
    ["<!DOCTYPE r @ [ ]><r/>", "doctype"],
    ["<!DOCTYPE r SYST@EM 'id'><r/>", "external_id"],
    ["<!DOCTYPE r [@<!ELEMENT r EMPTY>]><r/>", "internal_subset"],
    ["<!DOCTYPE r [<!EL@EMENT r ANY>]><r/>", "element_decl"],
    ["<!DOCTYPE r [<!ELEMENT r (a,@b)>]><r/>", "sequence"],
    ["<!DOCTYPE r [<!ELEMENT r (a@|b)>]><r/>", "choice"],
    ["<!DOCTYPE r [<!ELEMENT r (a@+,b)>]><r/>", "particle"],
    ["<!DOCTYPE r [<!ELEMENT r (a,b)@*>]><r/>", "children"],
    ["<!DOCTYPE r [<!ELEMENT r (#PCDATA|@b)*>]><r/>", "mixed"],
    ["<!DOCTYPE r [<!ATTLIST r a ID@REF #IMPLIED>]><r/>", "attribute_type"],
    ["<!DOCTYPE r [<!ATTLIST r a (x@y|z) 'z'>]><r/>", "nmtoken"],
    ["<!DOCTYPE r [<!NOTATION x@y PUBLIC 'id'>]><r/>", "notation_name"],
    ["<r>&x@y;</r>", "entity_name"],
    ["<r>&@x;</r>", "entity_reference"],
    ["<!DOCTYPE r [%x@;]><r/>", "parameter_entity_reference"],
  ]) {
    const start = pattern.indexOf("@");
    for (const [bad, reason] of [
      ["\0", "invalid_character"],
      ["\ud800", "invalid_encoding"],
    ]) {
      const source = pattern.replace("@", bad);
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, pattern + root.toString());
      assert.equal(root.endIndex, source.length);
      const issues = root.descendantsOfType("syntax_issue");
      assert.equal(issues.length, 1, pattern + root.toString());
      const node = issues[0];
      assert.equal(node.parent?.type, owner, pattern);
      assert.equal(node.parent?.childForFieldName("issue")?.id, node.id);
      assert.equal(node.firstNamedChild?.type, "invalid_syntax");
      assert.equal(node.firstNamedChild?.firstNamedChild?.type, reason);
      assert.deepEqual([node.startIndex, node.endIndex], [start, start + 1]);
    }
  }
});

test("Name fragments retain a known prefix and separate adjacent input failures by reason", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse("<p:ab\0\u0001\ud800\ud800\0cd\ufffd/>").rootNode;
  assert.equal(root.hasError, false, root.toString());
  const name = root.descendantsOfType("tag_name")[0];
  assert.equal(name.childForFieldName("prefix")?.text, "p");
  assert.equal(name.childForFieldName("local"), null);
  assert.deepEqual(
    name.children.map((n) => [n.type, n.text]),
    [
      ["prefix", "p"],
      [":", ":"],
      ["name_fragment", "ab"],
      ["syntax_issue", "\0\u0001"],
      ["syntax_issue", "\ud800\ud800"],
      ["syntax_issue", "\0"],
      ["name_fragment", "cd\ufffd"],
    ],
  );
  assert.deepEqual(
    name
      .childrenForFieldName("issue")
      .map((n) => n.firstNamedChild?.firstNamedChild?.type),
    ["invalid_character", "invalid_encoding", "invalid_character"],
  );
});

test("Broken UTF-8 inside a tag name does not consume the next attribute or end tag", (t) => {
  const utf8 = createUtf8Parser(t);
  const cst = utf8(
    Buffer.concat([
      Buffer.from("<ab"),
      Buffer.from([255, 254]),
      Buffer.from("cd x='v'></ok>"),
    ]),
  );
  assert.match(cst, /^0:1 +- 0:3 +name_fragment/m);
  assert.match(cst, /^0:3 +- 0:5 +invalid_encoding/m);
  assert.match(cst, /^0:5 +- 0:7 +name_fragment/m);
  assert.match(cst, /^0:8 +- 0:13 +attribute\b/m);
  assert.match(cst, /^0:14 +- 0:19 +end_tag: end_tag/m);
});

test("A complete ancestor takes precedence over an interrupted inner tag name", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse("<ab><a\0b></ab>").rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.equal(
    root.childForFieldName("root")?.childForFieldName("end_tag")?.text,
    "</ab>",
  );
  assert.deepEqual(
    root
      .descendantsOfType("syntax_issue")
      .map((n) => [
        n.firstNamedChild?.firstNamedChild?.type,
        n.startIndex,
        n.endIndex,
      ]),
    [
      ["invalid_character", 6, 7],
      ["missing_end_tag", 9, 9],
    ],
  );
});

test("A deeply nested element releases its name state before the next sibling", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const nested = "<b>".repeat(1200) + "</b>".repeat(1200);
  const attrs = Array.from({ length: 1024 }, (_, i) => ` k${i}='v'`).join("");
  const source = `<root>${nested}<a${attrs} k0='v'/><x></X></x></root>`;
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  assert.equal(root.endIndex, source.length);
  assert.deepEqual(
    root.descendantsOfType("syntax_issue").map((n) => n.text),
    ["k0", "</X>"],
  );
});

test("DTD literals resume after illegal characters and decoding failures", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE a PUBLIC 'x\0y' 'a\ud800b&c' [<!ENTITY e \"a\u0001b&amp;\">]><a/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(
    root
      .descendantsOfType("syntax_issue")
      .map((node) => [
        node.parent?.type,
        node.firstNamedChild?.firstNamedChild?.type,
        node.text,
      ]),
    [
      ["pubid_literal", "invalid_character", "\0"],
      ["system_literal", "invalid_encoding", "\ud800"],
      ["entity_value", "invalid_character", "\u0001"],
    ],
  );
  assert.deepEqual(
    root.descendantsOfType("literal_text").map((node) => node.text),
    ["x", "y", "a", "b&c", "a", "b"],
  );
  assert.equal(root.descendantsOfType("entity_reference")[0].text, "&amp;");
  assert.equal(root.childForFieldName("root")?.text, "<a/>");
});

test("Bad XML declaration input keeps both fragments and the following item", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [bad, reason] of [
    ["\0", "invalid_character"],
    ["\ud800", "invalid_encoding"],
  ]) {
    for (const { value, expected } of [
      { value: `'U${bad}TF-8'`, expected: [["encoding_decl", reason, 31, 32]] },
      {
        value: `U${bad}TF-8`,
        expected: [
          ["encoding_decl", "unquoted_declaration_value", 29, 35],
          ["unquoted_declaration_value", reason, 30, 31],
        ],
      },
    ]) {
      const root = parser.parse(
        `<?xml version='1.0' encoding=${value} standalone='yes'?><r/>`,
      ).rootNode;
      assert.equal(root.hasError, false, root.toString());
      assert.deepEqual(
        root
          .descendantsOfType("syntax_issue")
          .map((node) => [
            node.parent?.type,
            node.firstNamedChild?.firstNamedChild?.type,
            node.startIndex,
            node.endIndex,
          ]),
        expected,
      );
      assert.deepEqual(
        root.descendantsOfType("declaration_fragment").map((n) => n.text),
        ["U", "TF-8"],
      );
      assert.equal(root.descendantsOfType("standalone_value")[0].text, "yes");
      assert.equal(root.childForFieldName("root")?.text, "<r/>");
    }
  }
});

test("Input problems inside unquoted values and unrecognized markup stay inside their issue", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, expected } of [
    {
      source: "<a x=a\0b/>",
      expected: [
        ["attribute", "unquoted_attribute_value", 5, 8],
        ["unquoted_attribute_value", "invalid_character", 6, 7],
      ],
    },
    {
      source: '<a x=\ud800"q"/>',
      expected: [
        ["attribute", "unquoted_attribute_value", 5, 9],
        ["unquoted_attribute_value", "invalid_encoding", 5, 6],
      ],
    },
    {
      source: "<r><!x\0y></r>",
      expected: [
        ["element", "invalid_markup", 3, 9],
        ["invalid_markup", "invalid_character", 6, 7],
      ],
    },
    {
      source: "<!x\ud800y><r/>",
      expected: [
        ["document", "invalid_markup", 0, 6],
        ["invalid_markup", "invalid_encoding", 3, 4],
      ],
    },
    {
      source: "<r><!x>\0</r>",
      expected: [
        ["element", "invalid_markup", 3, 7],
        ["element", "invalid_character", 7, 8],
      ],
    },
    {
      source: "<?xml version=\ud800s?><r/>",
      expected: [
        ["version_info", "unquoted_declaration_value", 14, 16],
        ["unquoted_declaration_value", "invalid_encoding", 14, 15],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((node) => [
          node.parent?.type,
          node.firstNamedChild?.firstNamedChild?.type,
          node.startIndex,
          node.endIndex,
        ]),
      expected,
      source,
    );
  }
});
