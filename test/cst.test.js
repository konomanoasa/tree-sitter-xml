import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import xml from "@konomanoasa/tree-sitter-xml";
import Parser from "tree-sitter";
import { buildParser, createTreeSitter } from "../scripts/tree-sitter.js";

function issueDetails(root) {
  return root
    .descendantsOfType("syntax_issue")
    .map((node) => [
      node.parent?.type,
      node.firstNamedChild?.firstNamedChild?.type,
      node.text,
    ]);
}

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

test("Markup delimiters occupy one anonymous leaf per character across a surrogate pair", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const source =
    "<!DOCTYPE html><?p?><html><svg><![CDATA[😀]]><g/></svg></html>";
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false, root.toString());
  for (const match of source.matchAll(/[<>!?/[\]]/g)) {
    const start = match.index;
    const leaf = root.descendantForIndex(start, start + 1);
    assert.deepEqual(
      [leaf.type, leaf.isNamed, leaf.startIndex, leaf.endIndex],
      [match[0], false, start, start + 1],
    );
  }
});

test("Only a complete DTD comment opener groups the opening punctuation", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, owner, expected } of [
    {
      source: "<!DOCTYPE r [<!-",
      owner: "invalid_dtd_keyword",
      expected: ["<", "!", "-"],
    },
    {
      source: "<!DOCTYPE r [<!-x>]><r/>",
      owner: "invalid_markup",
      expected: ["<", "!", "-", ">"],
    },
    {
      source: "<!DOCTYPE r [<!--x-->]><r/>",
      owner: "comment",
      expected: ["<!--", "-->"],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const node = root.descendantsOfType(owner)[0];
    assert.ok(node, source);
    assert.deepEqual(
      node.children.filter((n) => !n.isNamed).map((n) => n.type),
      expected,
      source,
    );
  }
});

test("Invalid markup leaves cover the entire issue without crossing input failures or delimiters", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, expected } of [
    {
      source: "<r><![C\0DATA[x]]></r>",
      expected: ["<", "!", "[C", "\0", "DATA[x]]", ">"],
    },
    {
      source: "<r><!x\0y></r>",
      expected: ["<", "!", "x", "\0", "y", ">"],
    },
    {
      source: "<\ud800!😀><r/>",
      expected: ["<", "\ud800", "!", "😀", ">"],
    },
    {
      source: "<!DOCTYPE r [<!BOGUS r>]><r/>",
      expected: ["<", "!", "BOGUS r", ">"],
    },
    {
      source: "<!DOCTYPE r [<!ENTIT-->]><r/>",
      expected: ["<", "!", "ENTIT--", ">"],
    },
    {
      source: "<!DOCTYPE r [<!N\0ON n SYSTEM 's'>]><r/>",
      expected: ["<", "!", "N", "\0", "ON n SYSTEM ", "'", "s", "'", ">"],
    },
    {
      source: "<!DOCTYPE r [<!X 'a\0>b'<!ELEMENT r EMPTY>]><r/>",
      expected: ["<", "!", "X ", "'", "a", "\0", ">b", "'"],
    },
    {
      source: "<!DOCTYPE r [<\0EN 'a>b'<!ELEMENT r EMPTY>]><r/>",
      expected: ["<", "\0", "EN ", "'", "a>b", "'"],
    },
    {
      source: "<r><!-",
      expected: ["<", "!", "-"],
    },
  ]) {
    const root = parser.parse(source, null, { bufferSize: 2 }).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const nodes = root.descendantsOfType("invalid_markup");
    assert.deepEqual(
      nodes.map((node) => node.text),
      [expected.join("")],
      source,
    );
    const [node] = nodes;
    let offset = node.startIndex;
    for (const text of expected) {
      const end = offset + text.length;
      const leaf = node.descendantForIndex(offset, end);
      assert.deepEqual(
        [leaf.childCount, leaf.startIndex, leaf.endIndex, leaf.text],
        [0, offset, end, text],
        source,
      );
      offset = end;
    }
    assert.equal(offset, node.endIndex, source);
  }
});

test("Input decoding, NUL and literal replacement characters are distinct, and adjacent decoding failures form one issue", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [input, reason] of [
    ["\u0000", "invalid_character"],
    ["\ud800", "invalid_encoding"],
    ["\ud800\ud800", "invalid_encoding"],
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
      reason ? [[reason, 3, 3 + input.length]] : [],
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
  for (const [pattern, owner, ...fragments] of [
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
    ["<@!--a>b--><r/>", "comment"],
    ["<r><!@--<a/>--></r>", "comment"],
    ["<!DOCTYPE r [<!-@-a>b-->]><r/>", "comment"],
    ["<r><@![CDATA[a<b]]></r>", "cdata_section"],
    ["<r><!@[CDATA[&x;]]></r>", "cdata_section"],
    ["<r><![@CDATA[x]]></r>", "cdata_section"],
    ["<r><![CDATA@[x]]></r>", "cdata_section"],
    ["<?xml@-stylesheet data?><r/>", "processing_target"],
    ["<?pi@ data?><r/>", "processing_instruction"],
    ["<?pi data?@><r/>", "processing_instruction"],
    ["<@?xml version='1.0'?><r/>", "xml_declaration"],
    ["<?@xml version='1.0'?><r/>", "xml_declaration"],
    ["<?x@ml version='1.0'?><r/>", "xml_declaration", "x", "ml"],
    ["<?xml @version='1.0'?><r/>", "xml_declaration"],
    ["<?xml ver@sion='1.0'?><r/>", "version_info", "ver", "sion"],
    ["<?xml version@='1.0'?><r/>", "version_info"],
    ["<?xml version=@ '1.0'?><r/>", "version_info"],
    ["<?xml version='1.0' @ encoding='UTF-8'?><r/>", "xml_declaration"],
    ["<?xml version='1.0'?@><r/>", "xml_declaration"],
    ["<@!DOCTYPE r><r/>", "doctype"],
    ["<!@DOCTYPE r><r/>", "doctype"],
    ["<!DOC@TYPE r><r/>", "doctype", "DOC", "TYPE"],
    ["<!DOCTYPE r @ [ ]><r/>", "doctype"],
    ["<!DOCTYPE r SYST@EM 'id'><r/>", "external_id", "SYST", "EM"],
    ["<!DOCTYPE r SYSTEM@'id'><r/>", "external_id"],
    ["<!DOCTYPE r [@<!ELEMENT r EMPTY>]><r/>", "internal_subset"],
    ["<!DOCTYPE r [<!@ELEMENT r ANY>]><r/>", "element_decl"],
    ["<!DOCTYPE r [<!E@NTITY e 'x'>]><r/>", "entity_decl", "E", "NTITY"],
    ["<!DOCTYPE r [<!ATT@LIST r>]><r/>", "attlist_decl", "ATT", "LIST"],
    [
      "<!DOCTYPE r [<!NO@TATION n SYSTEM 'x'>]><r/>",
      "notation_decl",
      "NO",
      "TATION",
    ],
    ["<!DOCTYPE r [<!EL@EMENT r ANY>]><r/>", "element_decl", "EL", "EMENT"],
    ["<!DOCTYPE r [<!ELEMENT r (a,@b)>]><r/>", "sequence"],
    ["<!DOCTYPE r [<!ELEMENT r (a@|b)>]><r/>", "choice"],
    ["<!DOCTYPE r [<!ELEMENT r (a@+,b)>]><r/>", "particle"],
    ["<!DOCTYPE r [<!ELEMENT r (a,b)@*>]><r/>", "children"],
    ["<!DOCTYPE r [<!ELEMENT r (#PCDATA|@b)*>]><r/>", "mixed"],
    ["<!DOCTYPE r [<!ATTLIST r a CDATA #FIXED@'v'>]><r/>", "default_decl"],
    [
      "<!DOCTYPE r [<!ATTLIST r a ID #IMPLIED@x ID #REQUIRED>]><r/>",
      "attlist_decl",
    ],
    ["<!DOCTYPE r [<!ENTITY e SYSTEM 's' NDATA@n>]><r/>", "entity_decl"],
    [
      "<!DOCTYPE r [<!ATTLIST r a ID@REF #IMPLIED>]><r/>",
      "attribute_type",
      "ID",
      "REF",
    ],
    ["<!DOCTYPE r [<!ATTLIST r a (x@y|z) 'z'>]><r/>", "nmtoken"],
    ["<!DOCTYPE r [<!NOTATION x@y PUBLIC 'id'>]><r/>", "notation_name"],
    ["<r>&x@y;</r>", "entity_name"],
    ["<r>&@x;</r>", "entity_reference"],
    ["<r>&@#65;</r>", "character_reference"],
    ["<r>&#@x41;</r>", "character_reference"],
    ["<r a='&@#x41;'/>", "character_reference"],
    ["<!DOCTYPE r [<!ENTITY e '&#@x41;'>]><r/>", "character_reference"],
    ["<r>&#@65;</r>", "character_reference"],
    ["<r>&#x41@;</r>", "character_reference"],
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
      assert.deepEqual(
        root.descendantsOfType("keyword_fragment").map((n) => n.text),
        fragments,
        pattern,
      );
      assert.equal(node.firstNamedChild?.type, "invalid_syntax");
      assert.equal(node.firstNamedChild?.firstNamedChild?.type, reason);
      assert.deepEqual([node.startIndex, node.endIndex], [start, start + 1]);
    }
  }
});

test("An interrupted markup prefix at EOF is incomplete only where it can be finished", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [source, outcome, fragment, text] of [
    ["<\0!x", "invalid_syntax", "markup_fragment", "x"],
    ["<\0!DOC", "incomplete_syntax", "keyword_fragment", "DOC"],
    ["<r/><\0!DOC", "invalid_syntax", "keyword_fragment", "DOC"],
    ["<r><\0![CD", "incomplete_syntax", "keyword_fragment", "CD"],
    ["<\0![CD", "invalid_syntax", "keyword_fragment", "CD"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const [markup] = root.descendantsOfType("invalid_markup");
    assert.equal(markup.parent?.type, outcome, source);
    assert.equal(markup.childForFieldName("issue")?.text, "\0", source);
    assert.equal(markup.lastChild?.type, fragment, source);
    assert.equal(markup.lastChild?.text, text, source);
  }
});

test("Input problems before EOF leave a token unfinished until another character ends it", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const outcomes = (source) => {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    return root
      .descendantsOfType("syntax_issue")
      .map((node) => [
        node.parent?.type,
        node.firstNamedChild?.type,
        node.firstNamedChild?.firstNamedChild?.type,
        node.startIndex,
        node.endIndex,
      ]);
  };
  for (const { source, ending, owner, start, end, reason, ended = reason } of [
    {
      source: "<r x='1' x\0",
      ending: " ",
      owner: "attribute",
      reason: "duplicate_attribute",
      start: 9,
      end: 10,
    },
    {
      source: "<r xmlns:p='1' xmlns:p\0",
      ending: "=",
      owner: "namespace_declaration",
      reason: "duplicate_attribute",
      start: 15,
      end: 22,
    },
    {
      source: "<r>&#6\0",
      ending: ";",
      owner: "character_reference",
      reason: "invalid_character_reference",
      start: 5,
      end: 6,
    },
    {
      source: "<r/><?xml\0",
      ending: " ",
      owner: "processing_instruction",
      reason: "reserved_pi_target",
      start: 6,
      end: 9,
    },
    {
      source: "<?xml ver\0",
      ending: "=",
      owner: "version_info",
      reason: "invalid_declaration_keyword",
      start: 6,
      end: 9,
    },
    {
      source: "<?xml version='1.0' e\0nc\0",
      ending: "=",
      owner: "encoding_decl",
      reason: "invalid_declaration_keyword",
      start: 20,
      end: 24,
    },
    {
      source: "<!DOCTYPE r [<!E\0NT\0",
      ending: ">",
      owner: "internal_subset",
      reason: "invalid_dtd_keyword",
      ended: "invalid_markup",
      start: 13,
      end: 20,
    },
    {
      source: "<!DOCTYPE r [<!-\0",
      ending: ">",
      owner: "internal_subset",
      reason: "invalid_dtd_keyword",
      ended: "invalid_markup",
      start: 13,
      end: 17,
    },
  ]) {
    assert.deepEqual(
      outcomes(source).find((issue) => issue[0] === owner),
      [owner, "incomplete_syntax", reason, start, end],
      source,
    );
    assert.deepEqual(
      outcomes(source + ending)
        .find((issue) => issue[0] === owner)
        ?.slice(0, 4),
      [owner, "invalid_syntax", ended, start],
      source + ending,
    );
  }
  for (const { source, expected } of [
    {
      source: "<abc></x\0",
      expected: [["end_tag", "incomplete_syntax", "missing_tag_close", 9, 9]],
    },
    {
      source: "<b><a></b\0",
      expected: [
        ["element", "incomplete_syntax", "missing_end_tag", 6, 6],
        ["end_tag", "incomplete_syntax", "missing_tag_close", 10, 10],
      ],
    },
    {
      source: "<abc></x\0>",
      expected: [
        ["element", "invalid_syntax", "unexpected_end_tag", 5, 10],
        ["element", "incomplete_syntax", "missing_end_tag", 10, 10],
      ],
    },
    {
      source: "<b><a></b\0>",
      expected: [["element", "invalid_syntax", "missing_end_tag", 6, 6]],
    },
  ])
    assert.deepEqual(
      outcomes(source).filter((issue) => issue[2] !== "invalid_character"),
      expected,
      source,
    );
});

test("Split character reference openers preserve digits and independent errors", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse("<r>&\0#\ud800xD800;&#\0x;&\0#65</r>").rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(
    root
      .descendantsOfType("character_reference")
      .map((n) => n.childForFieldName("digits")?.text),
    [undefined, undefined, "65"],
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
      ["invalid_character", 4, 5],
      ["invalid_encoding", 6, 7],
      ["invalid_character_reference", 8, 12],
      ["invalid_character", 15, 16],
      ["missing_reference_digits", 17, 17],
      ["invalid_character", 19, 20],
      ["missing_semicolon", 23, 23],
    ],
  );
});

test("Split reference digits retain their spelling without assigning a character value", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r [<!ENTITY e '&#x0\u0000D8\ud80000;'>]><r a='&#65\0;'>&#6\u00005;</r>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(
    root
      .descendantsOfType("character_reference")
      .map((ref) => [
        ref.text,
        ref.childForFieldName("digits")?.text,
        ref.children
          .filter((n) => n.type === "reference_digit_fragment")
          .map((n) => n.text),
        ref.childrenForFieldName("issue").map((n) => n.text),
      ]),
    [
      ["&#x0\u0000D8\ud80000;", undefined, ["0", "D8", "00"], ["\0", "\ud800"]],
      ["&#65\0;", "65", [], ["\0"]],
      ["&#6\u00005;", undefined, ["6", "5"], ["\0"]],
    ],
  );
  assert.deepEqual(issueDetails(root), [
    ["character_reference", "invalid_character", "\0"],
    ["character_reference", "invalid_encoding", "\ud800"],
    ["character_reference", "invalid_character", "\0"],
    ["character_reference", "invalid_character", "\0"],
  ]);
});

test("Repeated input failures separated by whitespace keep the following quoted values", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<?xml version=\0 \ud800'1.0'?><r x=\ud800 \0'v'/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(
    root
      .descendantsOfType("syntax_issue")
      .map((node) => [
        node.parent?.type,
        node.firstNamedChild?.firstNamedChild?.type,
      ]),
    [
      ["version_info", "invalid_character"],
      ["version_info", "invalid_encoding"],
      ["attribute", "invalid_encoding"],
      ["attribute", "invalid_character"],
    ],
  );
  assert.equal(root.descendantsOfType("version_number")[0].text, "1.0");
  assert.equal(root.descendantsOfType("attribute_value")[0].text, "'v'");
});

test("Unexpected tag text stops at input failures, whitespace and delimiters", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse("<r><a?&\0!/\ud800xy z></r/\0??>").rootNode;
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
    [
      ["empty_element_tag", "unexpected_tag_content", 5, 7],
      ["empty_element_tag", "invalid_character", 7, 8],
      ["empty_element_tag", "unexpected_tag_content", 8, 9],
      ["empty_element_tag", "invalid_encoding", 10, 11],
      ["empty_element_tag", "unexpected_empty_close_content", 11, 13],
      ["empty_element_tag", "space_in_empty_close", 13, 14],
      ["empty_element_tag", "unexpected_empty_close_content", 14, 15],
      ["end_tag", "unexpected_end_tag_content", 19, 20],
      ["end_tag", "invalid_character", 20, 21],
      ["end_tag", "unexpected_end_tag_content", 21, 23],
    ],
  );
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

test("Damaged extra name parts stay inside both tag names and a namespace declaration", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<a:b:\0c xmlns:x:y\ud800z='u' k='v'></a:b:\0c>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["tag_name", "extra_colon", ":"],
    ["tag_name", "invalid_character", "\0"],
    ["attribute_name", "extra_colon", ":"],
    ["attribute_name", "invalid_encoding", "\ud800"],
    ["tag_name", "extra_colon", ":"],
    ["tag_name", "invalid_character", "\0"],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType(["tag_name", "attribute_name"])
      .map((name) => [
        name.parent?.type,
        name.text,
        name.childForFieldName("local")?.text,
        name.descendantsOfType("name_fragment").map((part) => part.text),
      ]),
    [
      ["start_tag", "a:b:\0c", "b", ["c"]],
      ["namespace_declaration", "xmlns:x:y\ud800z", "x", ["y", "z"]],
      ["attribute", "k", "k", []],
      ["end_tag", "a:b:\0c", "b", ["c"]],
    ],
  );
});

test("Split qualified names diagnose only the start of each component", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<1b\0c:y p:.\ud800d='v' xmlns:\0-abc='u' a\0-b='w'></x:-\0a>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["tag_name", "invalid_name_start", "1b"],
    ["tag_name", "invalid_character", "\0"],
    ["attribute_name", "invalid_name_start", "."],
    ["attribute_name", "invalid_encoding", "\ud800"],
    ["attribute_name", "invalid_character", "\0"],
    ["attribute_name", "invalid_name_start", "-abc"],
    ["attribute_name", "invalid_character", "\0"],
    ["tag_name", "invalid_name_start", "-"],
    ["tag_name", "invalid_character", "\0"],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType(["tag_name", "attribute_name"])
      .map((name) => [
        name.parent?.type,
        name.childForFieldName("prefix")?.text,
        name.childForFieldName("local")?.text,
        name.descendantsOfType("name_fragment").map((part) => part.text),
      ]),
    [
      ["start_tag", undefined, "y", ["c"]],
      ["attribute", "p", undefined, ["d"]],
      ["namespace_declaration", "xmlns", undefined, []],
      ["attribute", undefined, undefined, ["a", "-b"]],
      ["end_tag", "x", undefined, ["a"]],
    ],
  );
});

test("Input damage between a question mark and new markup does not start instruction data", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, instruction, expected } of [
    {
      source: "<?p?\0<r/>",
      instruction: "<?p?\0",
      expected: [
        ["processing_instruction", "invalid_character", "\0"],
        ["processing_instruction", "missing_pi_close", ""],
      ],
    },
    {
      source: "<?p\0?\0<r/>",
      instruction: "<?p\0?\0",
      expected: [
        ["processing_instruction", "invalid_character", "\0"],
        ["processing_instruction", "invalid_character", "\0"],
        ["processing_instruction", "missing_pi_close", ""],
      ],
    },
    {
      source: "<?p?\0x<r/>?><r/>",
      instruction: "<?p?\0x<r/>?>",
      expected: [
        ["processing_instruction", "missing_pi_separator", ""],
        ["processing_instruction", "invalid_character", "\0"],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const [node] = root.descendantsOfType("processing_instruction");
    assert.equal(node.text, instruction, source);
    assert.equal(root.childForFieldName("root")?.text, "<r/>", source);
    assert.deepEqual(issueDetails(root), expected, source);
  }
});

test("Input damage inside an entity, notation or target name does not hide its illegal start or colon", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, owner, reason, type, name } of [
    {
      source: "<r>&-\0a;</r>",
      owner: "entity_reference",
      reason: "invalid_entity_name",
      type: "entity_name",
      name: ["-", "\0", "a"],
    },
    {
      source: "<r a='&a\0b\0:c;'/>",
      owner: "entity_reference",
      reason: "invalid_entity_name",
      type: "entity_name",
      name: ["a", "\0", "b", "\0", ":c"],
    },
    {
      source: "<!DOCTYPE r [%1\0a;]><r/>",
      owner: "parameter_entity_reference",
      reason: "invalid_entity_name",
      type: "entity_name",
      name: ["1", "\0", "a"],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY a:b\0c 'v'>]><r/>",
      owner: "entity_decl",
      reason: "invalid_entity_name",
      type: "entity_name",
      name: ["a:b", "\0", "c"],
    },
    {
      source: "<!DOCTYPE r [<!NOTATION .\0a SYSTEM 's'>]><r/>",
      owner: "notation_decl",
      reason: "invalid_notation_name",
      type: "notation_name",
      name: [".", "\0", "a"],
    },
    {
      source: "<?a\0:b?><r/>",
      owner: "processing_instruction",
      reason: "invalid_pi_target",
      type: "processing_target",
      name: ["a", "\0", ":b"],
    },
    {
      source: "<r/><?x\0ml?>",
      owner: "processing_instruction",
      reason: null,
      type: "processing_target",
      name: ["x", "\0", "ml"],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const [node] = root.descendantsOfType(type);
    assert.deepEqual(
      node.children.map((child) => child.text),
      name,
      source,
    );
    const damage = name
      .filter((text) => text === "\0")
      .map((text) => [type, "invalid_character", text]);
    assert.deepEqual(
      issueDetails(root),
      reason ? [[owner, reason, name.join("")], ...damage] : damage,
      source,
    );
  }
});

test("A leading colon before damaged input stays in the name-start issue instead of a fragment", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const source =
    "<!DOCTYPE :a\0b [<!ELEMENT r (:\0c,d)>]><:\0:e :\0='v'></:\0:e>";
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["tag_name", "invalid_name_start", ":a"],
    ["tag_name", "invalid_character", "\0"],
    ["tag_name", "invalid_name_start", ":"],
    ["tag_name", "invalid_character", "\0"],
    ["tag_name", "invalid_name_start", ":"],
    ["tag_name", "invalid_character", "\0"],
    ["tag_name", "extra_colon", ":"],
    ["attribute_name", "invalid_name_start", ":"],
    ["attribute", "invalid_character", "\0"],
    ["tag_name", "invalid_name_start", ":"],
    ["tag_name", "invalid_character", "\0"],
    ["tag_name", "extra_colon", ":"],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType(["name_fragment", "name_part", "local_name"])
      .map((part) => [part.type, part.text]),
    [
      ["name_fragment", "b"],
      ["local_name", "r"],
      ["name_fragment", "c"],
      ["local_name", "d"],
      ["name_part", "e"],
      ["name_part", "e"],
    ],
  );
});

test("Extra colons in DTD names keep the same particle across split prefixes and local names", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const model of [
    "(a:b:c,p\0q:d:\0:e,f:\0g:h)",
    "(#PCDATA|a:b:c|p\0q:d:\0:e|f:\0g:h)*",
  ]) {
    const source = `<!DOCTYPE r [<!ELEMENT r ${model}>]><r/>`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const content = root
      .descendantsOfType("element_decl")[0]
      .childForFieldName("content");
    assert.ok(content, source);
    assert.deepEqual(
      content
        .descendantsOfType("tag_name")
        .map((name) => [
          name.text,
          name.childForFieldName("prefix")?.text,
          name.childForFieldName("local")?.text,
          name
            .descendantsOfType(["name_part", "name_fragment"])
            .map((part) => part.text),
        ]),
      [
        ["a:b:c", "a", "b", ["c"]],
        ["p\0q:d:\0:e", undefined, "d", ["p", "q", "e"]],
        ["f:\0g:h", "f", undefined, ["g", "h"]],
      ],
      source,
    );
    assert.deepEqual(
      issueDetails(root),
      [
        ["tag_name", "extra_colon", ":"],
        ["tag_name", "invalid_character", "\0"],
        ["tag_name", "extra_colon", ":"],
        ["tag_name", "invalid_character", "\0"],
        ["tag_name", "extra_colon", ":"],
        ["tag_name", "invalid_character", "\0"],
        ["tag_name", "extra_colon", ":"],
      ],
      source,
    );
  }
});

test("Missing syntax follows input failures owned by the same construct", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, expected } of [
    {
      source: "<p:\0/>",
      expected: [
        ["tag_name", "invalid_character", 3, 4],
        ["tag_name", "missing_local_name", 4, 4],
      ],
    },
    {
      source: "<r><p:\ud800 a='1'/></r>",
      expected: [
        ["tag_name", "invalid_encoding", 6, 7],
        ["tag_name", "missing_local_name", 7, 7],
      ],
    },
    {
      source: "<r a:\0='1'/>",
      expected: [
        ["attribute_name", "invalid_character", 5, 6],
        ["attribute_name", "missing_local_name", 6, 6],
      ],
    },
    {
      source: "<r x\0/>",
      expected: [
        ["attribute", "missing_assignment", 4, 4],
        ["empty_element_tag", "invalid_character", 4, 5],
      ],
    },
    {
      source: "<?xml  ?><r/>",
      expected: [["xml_declaration", "missing_version", 5, 5]],
    },
    {
      source: "<?xml\0?><r/>",
      expected: [
        ["xml_declaration", "invalid_character", 5, 6],
        ["xml_declaration", "missing_version", 6, 6],
      ],
    },
    {
      source: "<?xml \0 \ud800  encoding='UTF-8'?><r/>",
      expected: [
        ["xml_declaration", "invalid_character", 6, 7],
        ["xml_declaration", "invalid_encoding", 8, 9],
        ["xml_declaration", "missing_version", 9, 9],
      ],
    },
    {
      source: "<?xml foo='a'\0standalone='yes'?><r/>",
      expected: [
        ["xml_declaration", "unknown_declaration_item", 6, 13],
        ["xml_declaration", "invalid_character", 13, 14],
        ["xml_declaration", "missing_version", 14, 14],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source + root.toString());
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((n) => [
          n.parent?.type,
          n.firstNamedChild?.firstNamedChild?.type,
          n.startIndex,
          n.endIndex,
        ]),
      expected,
      source,
    );
  }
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

test("Extra DTD text stops at whitespace, invalid input and the next declaration", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r [<!ENTITY e 'a'xx\0y \ud800z<!ELEMENT r EMPTY>]><r/>",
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
    [
      ["entity_decl", "unexpected_dtd_content", 27, 29],
      ["entity_decl", "invalid_character", 29, 30],
      ["entity_decl", "unexpected_dtd_content", 30, 31],
      ["entity_decl", "invalid_encoding", 32, 33],
      ["entity_decl", "unexpected_dtd_content", 33, 34],
      ["entity_decl", "missing_markup_close", 34, 34],
    ],
  );
  assert.equal(root.descendantsOfType("entity_value")[0].text, "'a'");
  assert.equal(
    root.descendantsOfType("element_decl")[0].childForFieldName("content")
      ?.text,
    "EMPTY",
  );
});

test("Extra text after an entity value is invalid at EOF even before the quote closes", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const extra of ["'x", "'x'"]) {
    const root = parser.parse(`<!DOCTYPE r [<!ENTITY e 'v' ${extra}`).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const entity = root.descendantsOfType("entity_decl")[0];
    assert.equal(entity.descendantsOfType("entity_value")[0].text, "'v'");
    assert.deepEqual(
      entity
        .childrenForFieldName("issue")
        .map((node) => [
          node.firstNamedChild?.type,
          node.firstNamedChild?.firstNamedChild?.type,
          node.text,
        ]),
      [
        ["invalid_syntax", "unexpected_dtd_content", extra],
        ["incomplete_syntax", "missing_markup_close", ""],
      ],
    );
  }
});

test("Quoted text before the doctype name keeps input issues inside the quotes", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    '<!DOCTYPE %p; "a\0[b]\ud800c" r SYSTEM "s"><r/>',
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["doctype", "parameter_reference_in_declaration", "%p;"],
    ["doctype", "unexpected_dtd_content", '"a\0[b]\ud800c"'],
    ["unexpected_dtd_content", "invalid_character", "\0"],
    ["unexpected_dtd_content", "invalid_encoding", "\ud800"],
  ]);
  const doctype = root.descendantsOfType("doctype")[0];
  assert.equal(doctype.childForFieldName("name")?.text, "r");
  assert.deepEqual(
    doctype.descendantsOfType("literal_text").map((node) => node.text),
    ["a", "[b]", "c", "s"],
  );
});

test("Quoted text before a DTD declaration name leaves the name, body and following declarations intact", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r [<!NOTATION 'v' n SYSTEM 's'>" +
      '<!ELEMENT "x\0y" r EMPTY>' +
      "<!ATTLIST 'two words' r a ID #IMPLIED>" +
      "<!ENTITY 'value'>]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["notation_decl", "unexpected_dtd_content", "'v'"],
    ["element_decl", "unexpected_dtd_content", '"x\0y"'],
    ["unexpected_dtd_content", "invalid_character", "\0"],
    ["attlist_decl", "unexpected_dtd_content", "'two words'"],
    ["entity_decl", "missing_dtd_name", ""],
  ]);
  const subset = root.descendantsOfType("internal_subset")[0];
  assert.deepEqual(
    subset.namedChildren.map((node) => [
      node.type,
      node.childForFieldName("name")?.text,
    ]),
    [
      ["notation_decl", "n"],
      ["element_decl", "r"],
      ["attlist_decl", "r"],
      ["entity_decl", undefined],
    ],
  );
  assert.deepEqual(
    subset
      .descendantsOfType([
        "external_id",
        "attribute_definition",
        "entity_value",
      ])
      .map((node) => node.text),
    ["SYSTEM 's'", "a ID #IMPLIED", "'value'"],
  );
  assert.equal(root.childForFieldName("root")?.text, "<r/>");
});

function elementDeclarations(root) {
  const subset = root.descendantsOfType("internal_subset")[0];
  return subset
    .descendantsOfType("element_decl")
    .map((node) => [
      node.childForFieldName("name")?.text,
      node.childForFieldName("content")?.text,
    ]);
}

test("Punctuation between element names and models preserves keywords, groups and later declarations", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE e [<!ELEMENT e ,EMPTY><!ELEMENT a@ANY><!ELEMENT b+!E\0MPTY>" +
      "<!ELEMENT c @\ud800,(a,b)><!ELEMENT %p;@(#PCDATA)><!ELEMENT d,EMPTYx EMPTY>]><e/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["element_decl", "unexpected_dtd_content", ","],
    ["element_decl", "unexpected_dtd_content", "@"],
    ["element_decl", "unexpected_dtd_content", "+!"],
    ["element_decl", "invalid_character", "\0"],
    ["element_decl", "unexpected_dtd_content", "@"],
    ["element_decl", "invalid_encoding", "\ud800"],
    ["element_decl", "unexpected_dtd_content", ","],
    ["element_decl", "parameter_reference_in_declaration", "%p;"],
    ["element_decl", "unexpected_dtd_content", "@"],
    ["element_decl", "unexpected_dtd_content", ",EMPTYx"],
  ]);
  assert.deepEqual(elementDeclarations(root), [
    ["e", "EMPTY"],
    ["a", "ANY"],
    ["b", undefined],
    ["c", "(a,b)"],
    [undefined, "(#PCDATA)"],
    ["d", "EMPTY"],
  ]);
  assert.deepEqual(
    root.descendantsOfType("keyword_fragment").map((node) => node.text),
    ["E", "MPTY"],
  );
  assert.equal(root.childForFieldName("root")?.text, "<e/>");
});

test("Quoted text in a split ELEMENT declaration leaves the following declaration in the subset", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE e [<!E\0LEMENT e 'v'><!ELEMENT a %p; \"x\0y\ud800z\"@EMPTY>]><e/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["element_decl", "invalid_character", "\0"],
    ["element_decl", "unexpected_dtd_content", "'v'"],
    ["element_decl", "missing_content_spec", ""],
    ["element_decl", "parameter_reference_in_declaration", "%p;"],
    ["element_decl", "unexpected_dtd_content", '"x\0y\ud800z"'],
    ["unexpected_dtd_content", "invalid_character", "\0"],
    ["unexpected_dtd_content", "invalid_encoding", "\ud800"],
    ["element_decl", "unexpected_dtd_content", "@"],
  ]);
  assert.deepEqual(elementDeclarations(root), [
    ["e", undefined],
    ["a", "EMPTY"],
  ]);
  assert.equal(root.childForFieldName("root")?.text, "<e/>");
});

test("A second hash behind NUL stays outside the keyword at the head of mixed content", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE e [<!ELEMENT e (#\0#|a)*>]><e/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["mixed", "invalid_dtd_keyword", "#"],
    ["mixed", "invalid_character", "\0"],
    ["mixed", "unexpected_dtd_content", "#"],
  ]);
  const mixed = root.descendantsOfType("mixed")[0];
  assert.deepEqual(
    mixed
      .descendantsOfType(["keyword_fragment", "tag_name"])
      .map((n) => n.text),
    ["#", "a"],
  );
});

test("DTD punctuation runs stop at names, input failures and opening delimiters", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE#r ×PUBLIC=@'id' 's' [<!ELEMENT,@\u0001@r EMPTY><!ATTLIST r a NOTATION\0# (n) #FIXED@,\ud800#'x' b ID #IMPLIED>]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["doctype", "unexpected_dtd_content", "#"],
    ["doctype", "unexpected_dtd_content", "×"],
    ["external_id", "unexpected_dtd_content", "=@"],
    ["element_decl", "unexpected_dtd_content", ",@"],
    ["element_decl", "invalid_character", "\u0001"],
    ["element_decl", "unexpected_dtd_content", "@"],
    ["attribute_type", "invalid_character", "\0"],
    ["attribute_type", "unexpected_dtd_content", "#"],
    ["default_decl", "unexpected_dtd_content", "@,"],
    ["default_decl", "invalid_encoding", "\ud800"],
    ["default_decl", "unexpected_dtd_content", "#"],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType([
        "pubid_literal",
        "system_literal",
        "attribute_name",
        "notation_name",
        "attribute_value",
      ])
      .map((n) => n.text),
    ["'id'", "'s'", "a", "n", "'x'", "b"],
  );
});

test("Extra words before DTD literals and lists leave the required items intact", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r PUBLIC #IMPLIED 'id' 's' [<!ATTLIST r a NOTATION #IMPLIED(n) #FIXED #I\0MPLIED'x' b NOTATION #REQUIRED>]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["external_id", "unexpected_dtd_content", "#IMPLIED"],
    ["attribute_type", "unexpected_dtd_content", "#IMPLIED"],
    ["default_decl", "unexpected_dtd_content", "#I"],
    ["default_decl", "invalid_character", "\0"],
    ["default_decl", "unexpected_dtd_content", "MPLIED"],
    ["attribute_type", "missing_notation_list", ""],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType([
        "pubid_literal",
        "system_literal",
        "notation_name",
        "attribute_value",
        "default_decl",
      ])
      .map((node) => node.text),
    ["'id'", "'s'", "n", "#FIXED #I\0MPLIED'x'", "'x'", "#REQUIRED"],
  );
});

test("Forbidden NDATA owns clause issues while its reference and notation name keep their own issues", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const clause = "N\0DATA\ud800# %z n\0m";
  const root = parser.parse(
    `<!DOCTYPE r [<!ENTITY % e SYSTEM 's' ${clause}>]><r/>`,
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["entity_decl", "ndata_in_parameter_entity", clause],
    ["ndata_in_parameter_entity", "invalid_character", "\0"],
    ["ndata_in_parameter_entity", "invalid_encoding", "\ud800"],
    ["ndata_in_parameter_entity", "unexpected_dtd_content", "#"],
    ["ndata_in_parameter_entity", "parameter_reference_in_declaration", "%z"],
    ["parameter_entity_reference", "missing_semicolon", ""],
    ["notation_name", "invalid_character", "\0"],
  ]);
  const [ndata] = root.descendantsOfType("ndata_in_parameter_entity");
  assert.deepEqual(
    ndata.childrenForFieldName("issue").map((node) => node.text),
    ["\0", "\ud800", "#", "%z"],
  );
  assert.equal(ndata.descendantsOfType("notation_name")[0].text, "n\0m");
});

test("An unfinished NDATA keyword is incomplete only where the clause is allowed", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { declaration, outcome } of [
    { declaration: "<!ENTITY e SYSTEM 's' ND", outcome: "incomplete_syntax" },
    { declaration: "<!ENTITY % e SYSTEM 's' ND", outcome: "invalid_syntax" },
    { declaration: "<!ENTITY % e SYSTEM 's' N\0", outcome: "invalid_syntax" },
    { declaration: "<!ENTITY % e 'v'NDAT", outcome: "invalid_syntax" },
  ]) {
    const root = parser.parse(`<!DOCTYPE r [${declaration}`).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const [keyword] = root.descendantsOfType("invalid_dtd_keyword");
    assert.equal(keyword.parent?.type, outcome, declaration);
    assert.equal(
      keyword.parent?.parent?.parent?.type,
      "entity_decl",
      declaration,
    );
  }
});

test("An unquoted system identifier continues behind input damage until space, a quote or the end of the declaration", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, value, expected } of [
    {
      source: "<!DOCTYPE r [<!ENTITY e SYSTEM a\0Nb>]><r/>",
      value: ["a", "\0", "Nb"],
      expected: [],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY e SYSTEM a\0NDATA n>]><r/>",
      value: ["a", "\0", "NDATA"],
      expected: [["entity_decl", "unexpected_dtd_content", "n"]],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY e SYSTEM a\0 NDATA n>]><r/>",
      value: ["a", "\0"],
      expected: [],
    },
    {
      source: "<!DOCTYPE r SYSTEM a\0%b\0><r/>",
      value: ["a", "\0", "%b", "\0"],
      expected: [],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY e SYSTEM %p;N\0N>]><r/>",
      value: ["N", "\0", "N"],
      expected: [["external_id", "parameter_reference_in_declaration", "%p;"]],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const [literal] = root.descendantsOfType("unquoted_system_literal");
    assert.deepEqual(
      literal.children.map((node) => node.text),
      value,
      source,
    );
    assert.deepEqual(
      issueDetails(root).filter(
        ([, reason]) =>
          !["unquoted_system_literal", "invalid_character"].includes(reason),
      ),
      expected,
      source,
    );
  }
});

test("A number sign inside a content model starts a keyword only at the head of mixed content or before name characters", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { model, expected } of [
    { model: "(#)", expected: [["mixed", "invalid_dtd_keyword", "#"]] },
    {
      model: "(#PCDATA*)",
      expected: [["mixed", "unexpected_dtd_content", "*"]],
    },
    {
      model: "%p; # ANY",
      expected: [
        ["element_decl", "parameter_reference_in_declaration", "%p;"],
        ["element_decl", "unexpected_dtd_content", "#"],
      ],
    },
    {
      model: "(a,#(b))",
      expected: [["sequence", "unexpected_dtd_content", "#"]],
    },
    {
      model: "(a # b)",
      expected: [
        ["sequence", "unexpected_dtd_content", "#"],
        ["sequence", "missing_group_separator", ""],
      ],
    },
    {
      model: "(#PCDATA|#)*",
      expected: [
        ["mixed", "unexpected_dtd_content", "#"],
        ["mixed", "missing_group_item", ""],
      ],
    },
    { model: "(a,#b)", expected: [["sequence", "invalid_dtd_keyword", "#b"]] },
    {
      model: "(a,#\0b)",
      expected: [
        ["sequence", "invalid_dtd_keyword", "#\0b"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
      ],
    },
  ]) {
    const root = parser.parse(
      `<!DOCTYPE r [<!ELEMENT e ${model}>]><r/>`,
    ).rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(issueDetails(root), expected, model);
  }
});

test("A number sign in stray text attached to an element name starts a keyword only before name characters, even behind input damage", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { suffix, expected } of [
    {
      suffix: "@b#\0PCDATA",
      expected: [
        ["element_decl", "unexpected_dtd_content", "@b"],
        ["element_decl", "missing_dtd_separator", ""],
        ["element_decl", "misplaced_pcdata", "#\0PCDATA"],
        ["misplaced_pcdata", "invalid_character", "\0"],
      ],
    },
    {
      suffix: "@b#\0(a)",
      expected: [
        ["element_decl", "unexpected_dtd_content", "@b#"],
        ["element_decl", "invalid_character", "\0"],
      ],
    },
    {
      suffix: "@b#\ud800(a)",
      expected: [
        ["element_decl", "unexpected_dtd_content", "@b#"],
        ["element_decl", "invalid_encoding", "\ud800"],
      ],
    },
  ]) {
    const root = parser.parse(
      `<!DOCTYPE r [<!ELEMENT e${suffix}>]><r/>`,
    ).rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(issueDetails(root), expected, JSON.stringify(suffix));
  }
});

test("Punctuation and parameter references before a notation list preserve the list and default", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r [<!ATTLIST r a NOTATION , %p;@(m) #IMPLIED b NOTATION %q;#REQUIRED>]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["attribute_type", "unexpected_dtd_content", ","],
    ["attribute_type", "parameter_reference_in_declaration", "%p;"],
    ["attribute_type", "unexpected_dtd_content", "@"],
    ["attribute_type", "parameter_reference_in_declaration", "%q;"],
    ["attribute_definition", "missing_dtd_separator", ""],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType(["notation_name", "default_decl"])
      .map((n) => n.text),
    ["m", "#IMPLIED", "#REQUIRED"],
  );
});

test("White space after a parameter reference removes only the missing separator", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { before, after, items, separator, other = [] } of [
    {
      before: "<!ELEMENT %p;",
      after: "EMPTY>",
      items: ["EMPTY"],
      separator: "element_decl",
    },
    {
      before: "<!ELEMENT %p;",
      after: "#n EMPTY>",
      items: ["n", "EMPTY"],
      other: [["element_decl", "unexpected_dtd_content", "#"]],
    },
    {
      before: "<!ELEMENT r %p;",
      after: "[EMPTY>",
      items: ["r", "EMPTY"],
      other: [["element_decl", "unexpected_dtd_content", "["]],
    },
    {
      before: "<!ATTLIST %p;",
      after: "a ID #IMPLIED>",
      items: ["aID#IMPLIED"],
      separator: "attlist_decl",
    },
    {
      before: "<!ATTLIST %p;",
      after: "n a ID #IMPLIED>",
      items: ["n", "aID#IMPLIED"],
    },
    {
      before: "<!ATTLIST %p;",
      after: "'two words'n a ID #IMPLIED>",
      items: ["n", "aID#IMPLIED"],
      other: [["attlist_decl", "unexpected_dtd_content", "'two words'"]],
    },
    {
      before: "<!ATTLIST %p;",
      after: "'two words'a ID #IMPLIED>",
      items: ["aID#IMPLIED"],
      other: [["attlist_decl", "unexpected_dtd_content", "'two words'"]],
    },
    {
      before: "<!ATTLIST r a ID %p;",
      after: "b ID #IMPLIED>",
      items: ["r", "aID%p;", "bID#IMPLIED"],
      separator: "attlist_decl",
    },
    {
      before: "<!ATTLIST r a ID %p;",
      after: "x>",
      items: ["r", "aID%p;x"],
      other: [["default_decl", "invalid_dtd_keyword", "x"]],
    },
    {
      before: "<!ATTLIST r a ID %p;",
      after: "b BAD>",
      items: ["r", "aID%p;", "bBAD"],
      separator: "attlist_decl",
      other: [
        ["attribute_type", "invalid_dtd_keyword", "BAD"],
        ["attribute_definition", "missing_default_decl", ""],
      ],
    },
    {
      before: "<!ATTLIST r a ID %p;",
      after: "b CDATA x>",
      items: ["r", "aID%p;", "bCDATAx"],
      separator: "attlist_decl",
      other: [["default_decl", "invalid_dtd_keyword", "x"]],
    },
    {
      before: "<!ATTLIST r a ID %p;",
      after: "'v'x>",
      items: ["r", "aID%p;'v'", "x"],
      other: [
        ["attlist_decl", "missing_dtd_separator", ""],
        ["attribute_definition", "missing_attribute_type", ""],
        ["attribute_definition", "missing_default_decl", ""],
      ],
    },
    {
      before: "<!ATTLIST r a %p;",
      after: "x>",
      items: ["r", "a%p;x"],
      other: [
        ["attribute_type", "invalid_dtd_keyword", "x"],
        ["attribute_definition", "missing_default_decl", ""],
      ],
    },
    {
      before: "<!ATTLIST r a %p;",
      after: "[ID #IMPLIED>",
      items: ["r", "a%p;[ID#IMPLIED"],
      other: [["attribute_definition", "unexpected_dtd_content", "["]],
    },
    {
      before: "<!ATTLIST r a %p;",
      after: "x b ID 'v'>",
      items: ["r", "a%p;x", "bID'v'"],
      separator: "attribute_definition",
      other: [["default_decl", "invalid_dtd_keyword", "x"]],
    },
    {
      before: "<!ATTLIST r a %p;",
      after: "#IMPLIED #IMPLIED>",
      items: ["r", "a%p;#IMPLIED"],
      separator: "attribute_definition",
      other: [["attlist_decl", "unexpected_dtd_content", "#IMPLIED"]],
    },
    {
      before: "<!ENTITY %p;",
      after: "SYSTEM 's'>",
      items: ["SYSTEM's'"],
      separator: "entity_decl",
    },
    {
      before: "<!ENTITY %p;",
      after: "#n 's'>",
      items: ["n", "'s'"],
      other: [["entity_decl", "unexpected_dtd_content", "#"]],
    },
    {
      before: "<!ENTITY e SYSTEM %p;",
      after: "NDATA n>",
      items: ["e", "SYSTEM%p;", "NDATA", "n"],
      separator: "entity_decl",
    },
    {
      before: "<!ENTITY e PUBLIC %p;",
      after: "%q;>",
      items: ["e", "PUBLIC%p;%q;"],
      separator: "external_id",
      other: [["external_id", "parameter_reference_in_declaration", "%q;"]],
    },
    {
      before: "<!NOTATION %p;",
      after: "SYSTEM 's'>",
      items: ["SYSTEM's'"],
      separator: "notation_decl",
    },
    {
      before: "<!NOTATION %p;",
      after: "n SYSTEM 's'>",
      items: ["n", "SYSTEM's'"],
    },
    {
      before: "<!NOTATION %p;",
      after: "%q;>",
      items: [],
      separator: "notation_decl",
      other: [["notation_decl", "parameter_reference_in_declaration", "%q;"]],
    },
    {
      before: "<!DOCTYPE %p;",
      after: "SYSTEM 's'>",
      items: ["SYSTEM's'"],
      separator: "doctype",
    },
  ]) {
    for (const space of ["", " "]) {
      const text = before + space + after;
      const doctype = before.startsWith("<!DOCTYPE");
      const root = parser.parse(
        doctype ? `${text}<r/>` : `<!DOCTYPE r [${text}]><r/>`,
      ).rootNode;
      assert.equal(root.hasError, false, text);
      const [reference, ...others] = issueDetails(root);
      assert.deepEqual(
        reference.slice(1),
        ["parameter_reference_in_declaration", "%p;"],
        text,
      );
      const gap =
        separator && !space ? [[separator, "missing_dtd_separator", ""]] : [];
      assert.deepEqual(others, [...gap, ...other], text);
      const declaration = doctype
        ? root.firstNamedChild
        : root.descendantsOfType("internal_subset")[0].firstNamedChild;
      assert.deepEqual(
        declaration?.children
          .slice(3, -1)
          .filter((node) => node.type !== "syntax_issue")
          .map((node) => node.text.replaceAll(" ", "")),
        items,
        text,
      );
    }
  }
});

test("A stray symbol before any declaration item leaves every item in place", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const structure = (node) => [
    node.type,
    node.childCount
      ? node.children
          .filter((child) => child.type !== "syntax_issue")
          .map(structure)
      : node.text,
  ];
  for (const items of [
    ["<!ELEMENT", "r", "(a,b)*", ">"],
    ["<!ELEMENT", "r", "EMPTY", ">"],
    [
      "<!ATTLIST",
      "r",
      "a",
      "CDATA",
      "#FIXED",
      "'v'",
      "b",
      "NOTATION",
      "(n)",
      "#IMPLIED",
      ">",
    ],
    ["<!ATTLIST", "r", "a", "(x)", "'x'", ">"],
    ["<!ENTITY", "e", "PUBLIC", "'p' 's'", "NDATA", "n", ">"],
    ["<!ENTITY", "%", "e", "'v'", ">"],
    ["<!NOTATION", "n", "SYSTEM 's'", ">"],
    ["<!DOCTYPE", "r", "SYSTEM 's'", "[ ]", ">"],
  ]) {
    const parse = (text) => {
      const source = text.startsWith("<!DOCTYPE")
        ? `${text}<r/>`
        : `<!DOCTYPE r [${text}]><r/>`;
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      return root;
    };
    const expected = parse(items.join(" "));
    assert.deepEqual(issueDetails(expected), []);
    for (let i = 1; i < items.length; i++)
      for (const symbol of ["@", "\u{f0000}"])
        for (const space of ["", " "]) {
          const before = items.slice(0, i).join(" ");
          const after = items.slice(i).join(" ");
          const text = `${before}${space}${symbol} ${after}`;
          const root = parse(text);
          assert.deepEqual(
            issueDetails(root).map(([, reason, text]) => [reason, text]),
            [["unexpected_dtd_content", symbol]],
            text,
          );
          assert.deepEqual(structure(root), structure(expected), text);
        }
  }
});

test("The end of a declaration does not change how the items before it are read", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [source, type, text, tails] of [
    ["<!ELEMENT r (a)\0+", "children", "(a)\0+", ["@", " @"]],
    ["<!ELEMENT r (#PCDATA)\0*", "mixed", "(#PCDATA)\0*", ["@", " @"]],
    ["<!ELEMENT r (a\0+@", "particle", "a\0+", ["@", ")"]],
    ["<!ELEMENT r %p;/b", "invalid_content_spec", "b", ["/", " @"]],
    ["<!ENTITY e SYSTEM 's' N n", "notation_name", "n", ["@", " @", " n"]],
    ["<!ENTITY e PUBLIC %p; 'v'", "system_literal", "'v'", ["%p;", " %p;"]],
    ["<!NOTATION %p;SYSTEM PUBLIC%p;", "notation_name", "SYSTEM", [" @"]],
    ["<!ATTLIST r a x (b)", "attribute_type", "x (b)", ["@", "(b)", " (b)"]],
    ["<!ATTLIST r a %p; x y z", "default_decl", "x", ["@", " @"]],
    ["<!ATTLIST r a %p;x%p;", "attribute_type", "x", ["@", "%p;"]],
    ["<!ATTLIST r a %p;@x%p;", "attribute_type", "x", ["@", "%p;"]],
  ])
    for (const tail of ["", " ", ...tails])
      for (const end of [">]><r/>", "<!---->]><r/>", ""]) {
        const root = parser.parse(
          `<!DOCTYPE d [${source}${tail}${end}`,
        ).rootNode;
        assert.equal(root.hasError, false);
        const nodes = root
          .descendantsOfType("internal_subset")[0]
          .descendantsOfType(type);
        assert.deepEqual(
          nodes.map((node) => node.text),
          [text],
          `${source}${tail}${end}`,
        );
      }
});

test("A broken keyword and unknown declarations stop at their own boundaries", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r [<!BAD 'a\0>b' \"c>d\"><!X\ud800<!ELEMENT r E\0MP><!Y]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["internal_subset", "invalid_markup", "<!BAD 'a\0>b' \"c>d\">"],
    ["invalid_markup", "invalid_character", "\0"],
    ["internal_subset", "invalid_markup", "<!X\ud800"],
    ["invalid_markup", "invalid_encoding", "\ud800"],
    ["element_decl", "invalid_dtd_keyword", "E\0MP"],
    ["invalid_dtd_keyword", "invalid_character", "\0"],
    ["internal_subset", "invalid_markup", "<!Y"],
  ]);
  assert.deepEqual(
    root.descendantsOfType("keyword_fragment").map((n) => n.text),
    ["E", "MP"],
  );
  assert.equal(root.childForFieldName("root")?.text, "<r/>");
});

test("Name characters across an input failure extend the DTD keyword without consuming the following value", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [pattern, word, owner, ...values] of [
    ["<!DOCTYPE r @ 's'><r/>", "SYSTEM", "external_id", "'s'"],
    ["<!DOCTYPE r @ 'p' 's'><r/>", "PUBLIC", "external_id", "'p'", "'s'"],
    [
      "<!DOCTYPE r [<!ATTLIST r a CDATA @ 'v'>]><r/>",
      "#FIXED",
      "default_decl",
      "'v'",
    ],
    ["<!DOCTYPE r [<!ATTLIST r a @ #IMPLIED>]><r/>", "IDREF", "attribute_type"],
    ["<!DOCTYPE r [<!ELEMENT r @>]><r/>", "EMPTY", "element_decl"],
    ["<!DOCTYPE r [<!ELEMENT r (@|a)*>]><r/>", "#PCDATA", "mixed"],
  ]) {
    for (const [bad, reason] of [
      ["\0", "invalid_character"],
      ["\ud800", "invalid_encoding"],
    ]) {
      const spelling = `${word}${bad}x`;
      const source = pattern.replace("@", spelling);
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        issueDetails(root),
        [
          [owner, "invalid_dtd_keyword", spelling],
          ["invalid_dtd_keyword", reason, bad],
        ],
        source,
      );
      assert.deepEqual(
        root.descendantsOfType("keyword_fragment").map((n) => n.text),
        [word, "x"],
        source,
      );
      assert.deepEqual(
        root
          .descendantsOfType([
            "pubid_literal",
            "system_literal",
            "attribute_value",
          ])
          .map((n) => n.text),
        values,
        source,
      );
    }
  }
});

test("Split declaration keywords stop before the name even when the separator is missing", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [source, owner, first, last, name] of [
    ["<!DOCTYP\0ED><D/>", "doctype", "DOCTYP", "E", "D"],
    [
      "<!DOCTYPE r [<!ELEM\0ENTID EMPTY>]><r/>",
      "element_decl",
      "ELEM",
      "ENT",
      "ID",
    ],
    ["<!DOCTYPE r [<!ATTLIS\0TTL>]><r/>", "attlist_decl", "ATTLIS", "T", "TL"],
    ["<!DOCTYPE r [<!ENTIT\0YY 's'>]><r/>", "entity_decl", "ENTIT", "Y", "Y"],
    [
      "<!DOCTYPE r [<!NOTATIO\0NO SYSTEM 's'>]><r/>",
      "notation_decl",
      "NOTATIO",
      "N",
      "O",
    ],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      issueDetails(root),
      [
        [owner, "invalid_character", "\0"],
        [owner, "missing_dtd_separator", ""],
      ],
      source,
    );
    const [declaration] = root.descendantsOfType(owner);
    assert.equal(declaration.childForFieldName("name")?.text, name, source);
    assert.deepEqual(
      declaration.descendantsOfType("keyword_fragment").map((n) => n.text),
      [first, last],
      source,
    );
  }
});

test("Incomplete DTD keywords retain every fragment and stop before the value", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [source, type, value, ...parts] of [
    ["<!DOCTYPE r S\0Y\0S\0 's'><r/>", "system_literal", "'s'", "S", "Y", "S"],
    [
      "<!DOCTYPE r [<!ATTLIST r a CDATA #F\0I\ud800X\0E 'v'>]><r/>",
      "attribute_value",
      "'v'",
      "#F",
      "I",
      "X",
      "E",
    ],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [word] = root.descendantsOfType("invalid_dtd_keyword");
    assert.deepEqual(
      word.descendantsOfType("keyword_fragment").map((n) => n.text),
      parts,
      source,
    );
    assert.deepEqual(
      root.descendantsOfType(type).map((n) => n.text),
      [value],
      source,
    );
  }
});

test("An attribute definition with missing items leaves the next definition or the default whole", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const type = "missing_attribute_type";
  const list = "missing_notation_list";
  const defaultDecl = "missing_default_decl";
  const value = "missing_default_value";
  for (const { body, items, missing } of [
    {
      body: "a CDATA b ID 'v'",
      items: ["a", "CDATA", "b", "ID", "'v'"],
      missing: [[defaultDecl, 7]],
    },
    {
      body: "a CDATA ( b @ ID 'v'",
      items: ["a", "CDATA", "b", "ID", "'v'"],
      missing: [[defaultDecl, 7]],
    },
    {
      body: "a (x|y)~b ID #IMPLIED",
      items: ["a", "(x|y)", "b", "ID", "#IMPLIED"],
      missing: [[defaultDecl, 7]],
    },
    {
      body: "a CDATA b (x|y) 'x'",
      items: ["a", "CDATA", "b", "(x|y)", "'x'"],
      missing: [[defaultDecl, 7]],
    },
    {
      body: "a CDATA x b ID 'v'",
      items: ["a", "CDATA", "x", "b", "ID", "'v'"],
      missing: [],
    },
    {
      body: "a b ID 'v'",
      items: ["a", "b", "ID", "'v'"],
      missing: [
        [type, 1],
        [defaultDecl, 1],
      ],
    },
    {
      body: "a::~ b ID 'v'",
      items: ["a::", "b", "ID", "'v'"],
      missing: [
        [type, 3],
        [defaultDecl, 3],
      ],
    },
    {
      body: "a %p; b ID 'v'",
      items: ["a", "b", "ID", "'v'"],
      missing: [[defaultDecl, 5]],
    },
    {
      body: "a CDATA #FIXED b ID #IMPLIED",
      items: ["a", "CDATA", "#FIXED", "b", "ID", "#IMPLIED"],
      missing: [[value, 14]],
    },
    {
      body: "a CDATA #FIXED x@b ID 'v'",
      items: ["a", "CDATA", "#FIXED x", "b", "ID", "'v'"],
      missing: [[value, 16]],
    },
    {
      body: "a CDATA #FIXED #x b ID 'v'",
      items: ["a", "CDATA", "#FIXED #x", "b", "ID", "'v'"],
      missing: [[value, 17]],
    },
    {
      body: "a NOTATION b ID #IMPLIED",
      items: ["a", "NOTATION", "b", "ID", "#IMPLIED"],
      missing: [
        [list, 10],
        [defaultDecl, 10],
      ],
    },
    {
      body: "a NOTATION # b ID 'v'",
      items: ["a", "NOTATION", "#", "b", "ID", "'v'"],
      missing: [[list, 10]],
    },
    {
      body: "a NOTATION'v'",
      items: ["a", "NOTATION", "'v'"],
      missing: [[list, 10]],
    },
    {
      body: "a NOTATION x#IMPLIED",
      items: ["a", "NOTATION x", "#IMPLIED"],
      missing: [[list, 12]],
    },
    {
      body: "a NOTATION #IMPLIED %p;",
      items: ["a", "NOTATION", "#IMPLIED"],
      missing: [[list, 10]],
    },
    {
      body: "a NOTATION #IMPLIED @ (n) #REQUIRED",
      items: ["a", "NOTATION #IMPLIED @ (n)", "#REQUIRED"],
      missing: [],
    },
    {
      body: "a CDATA 'v' @b @ ID 'w'",
      items: ["a", "CDATA", "'v'", "b", "ID", "'w'"],
      missing: [],
    },
  ]) {
    const prefix = "<!DOCTYPE r [<!ATTLIST r ";
    const source = `${prefix}${body.replace("~", "\0")}>]><r/>`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, body);
    assert.deepEqual(
      root
        .descendantsOfType(["attribute_name", "attribute_type", "default_decl"])
        .map((node) => node.text),
      items,
      body,
    );
    assert.deepEqual(
      root
        .descendantsOfType([type, list, defaultDecl, value])
        .map((node) => [node.type, node.startIndex - prefix.length]),
      missing,
      body,
    );
  }
});

test("A list after a malformed attribute type is kept whether or not space precedes it or a parenthesis closes it", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { list, names, expected } of [
    { list: "(n|m) 'n'>", names: ["n", "m"], expected: [] },
    {
      list: "(n>",
      names: ["n"],
      expected: [
        ["attribute_type", "missing_group_close"],
        ["attribute_definition", "missing_default_decl"],
      ],
    },
    {
      list: "(>",
      names: [],
      expected: [
        ["attribute_type", "missing_group_item"],
        ["attribute_type", "missing_group_close"],
        ["attribute_definition", "missing_default_decl"],
      ],
    },
    {
      list: "(",
      names: [],
      expected: [
        ["attribute_type", "missing_group_item"],
        ["attribute_type", "missing_group_close"],
        ["attribute_definition", "missing_default_decl"],
        ["attlist_decl", "missing_markup_close"],
      ],
    },
  ]) {
    for (const space of ["", " ", "\n "]) {
      const source = `<!DOCTYPE r [<!ATTLIST r a NOTATIO${space}${list}`;
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, root.toString());
      const [type] = root.descendantsOfType("attribute_type");
      assert.deepEqual(
        type.descendantsOfType("notation_name").map((node) => node.text),
        names,
        source,
      );
      const [declaration] = root.descendantsOfType("attlist_decl");
      assert.deepEqual(
        issueDetails(declaration).map(([owner, reason]) => [owner, reason]),
        [
          ["attribute_type", "invalid_dtd_keyword"],
          ...(space ? [] : [["attribute_type", "missing_dtd_separator"]]),
          ...expected,
        ],
        source,
      );
      assert.deepEqual(
        declaration.descendantsOfType("incomplete_syntax").length,
        list.endsWith(">") ? 0 : expected.length,
        source,
      );
    }
  }
});

test("A split DTD word ends at a separator and prefers the longest matching keyword", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, expected } of [
    {
      source: "<!DOCTYPE r SYSTEM\0 x><r/>",
      expected: [
        ["external_id", "invalid_character", "\0"],
        ["external_id", "unquoted_system_literal", "x"],
      ],
    },
    {
      source: "<!DOCTYPE r SYS\0TEM\ud800x\0 's'><r/>",
      expected: [
        ["external_id", "invalid_dtd_keyword", "SYS\0TEM\ud800x"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
        ["invalid_dtd_keyword", "invalid_encoding", "\ud800"],
        ["external_id", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r x I\0D\0REF\0S #IMPLIED>]><r/>",
      expected: [
        ["attribute_type", "invalid_character", "\0"],
        ["attribute_type", "invalid_character", "\0"],
        ["attribute_type", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r a NOTATIO\0NO (x) #IMPLIED>]><r/>",
      expected: [
        ["attribute_type", "invalid_dtd_keyword", "NOTATIO\0NO"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r a ENTIT\0Y\0x #IMPLIED>]><r/>",
      expected: [
        ["attribute_type", "invalid_dtd_keyword", "ENTIT\0Y\0x"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r SYS\0\ud800 's'><r/>",
      expected: [
        ["external_id", "invalid_dtd_keyword", "SYS"],
        ["external_id", "invalid_character", "\0"],
        ["external_id", "invalid_encoding", "\ud800"],
      ],
    },
    {
      source: "<!DOCTYPE r SYS\0\ud800TEM 's'><r/>",
      expected: [
        ["external_id", "invalid_character", "\0"],
        ["external_id", "invalid_encoding", "\ud800"],
      ],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT r EMP\ud800\0TY>]><r/>",
      expected: [
        ["element_decl", "invalid_encoding", "\ud800"],
        ["element_decl", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r S\0Y\0STEM 's'><r/>",
      expected: [
        ["external_id", "invalid_character", "\0"],
        ["external_id", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r S\0Y\0 's'><r/>",
      expected: [
        ["external_id", "invalid_dtd_keyword", "S\0Y"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
        ["external_id", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r S\0Y\0STEMx 's'><r/>",
      expected: [
        ["external_id", "invalid_dtd_keyword", "S\0Y\0STEMx"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT r E\0M\0X>]><r/>",
      expected: [
        ["element_decl", "invalid_dtd_keyword", "E\0M\0X"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r x B\0AD #IMPLIED>]><r/>",
      expected: [
        ["attribute_type", "invalid_dtd_keyword", "B\0AD"],
        ["invalid_dtd_keyword", "invalid_character", "\0"],
      ],
    },
    {
      source: "<!DOCTYPE r [<!A\0T\0X r>]><r/>",
      expected: [
        ["internal_subset", "invalid_markup", "<!A\0T\0X r>"],
        ["invalid_markup", "invalid_character", "\0"],
        ["invalid_markup", "invalid_character", "\0"],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source + root.toString());
    assert.deepEqual(issueDetails(root), expected, source);
  }
});

test("A wrong word divided by input damage is the same declaration item as in one piece", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { declaration, item, word, issues } of [
    {
      declaration: "<!ENTITY %p;S~a>",
      item: "entity_name",
      word: "S~a",
      issues: [["entity_decl", "missing_entity_definition"]],
    },
    {
      declaration: "<!NOTATION %p; SYSTEM~a>",
      item: "notation_name",
      word: "SYSTEM~a",
      issues: [["notation_decl", "missing_external_id"]],
    },
    {
      declaration: "<!ELEMENT %p; EMPTY~a>",
      item: "tag_name",
      word: "EMPTY~a",
      issues: [["element_decl", "missing_content_spec"]],
    },
    {
      declaration: "<!ATTLIST e a@I~D #IMPLIED>",
      item: "attribute_type",
      word: "I~D",
      issues: [["attribute_definition", "unexpected_dtd_content"]],
    },
  ]) {
    for (const damage of ["", "\0", "\udc00"]) {
      const source = `<!DOCTYPE r [${declaration.replace("~", damage)}]><r/>`;
      const spelling = word.replace("~", damage);
      const message = JSON.stringify(source);
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, message);
      assert.ok(
        root.descendantsOfType(item).some((node) => node.text === spelling),
        message,
      );
      assert.deepEqual(
        issueDetails(root)
          .map(([owner, reason]) => [owner, reason])
          .filter(
            ([, reason]) =>
              ![
                "invalid_character",
                "invalid_encoding",
                "parameter_reference_in_declaration",
              ].includes(reason ?? ""),
          ),
        issues,
        message,
      );
    }
  }
});

test("Stray symbols and references behind a wrong keyword leave its literal, list or notation name in place", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { declaration, operands, expected } of [
    {
      declaration: "<!ENTITY e SYS @ 's'>",
      operands: [["system_literal", "'s'"]],
      expected: [
        ["external_id", "invalid_dtd_keyword", "SYS"],
        ["external_id", "unexpected_dtd_content", "@"],
      ],
    },
    {
      declaration: "<!ENTITY e PUB'p'%p;'s'>",
      operands: [
        ["pubid_literal", "'p'"],
        ["system_literal", "'s'"],
      ],
      expected: [
        ["external_id", "invalid_dtd_keyword", "PUB"],
        ["external_id", "missing_dtd_separator", ""],
        ["external_id", "missing_dtd_separator", ""],
        ["external_id", "parameter_reference_in_declaration", "%p;"],
      ],
    },
    {
      declaration: "<!ENTITY e SYSTEM 's' NDA # n>",
      operands: [["notation_name", "n"]],
      expected: [
        ["entity_decl", "invalid_dtd_keyword", "NDA"],
        ["entity_decl", "unexpected_dtd_content", "#"],
      ],
    },
    {
      declaration: "<!NOTATION n PUBLIC 'p' @ 's'>",
      operands: [
        ["pubid_literal", "'p'"],
        ["system_literal", "'s'"],
      ],
      expected: [["external_id", "unexpected_dtd_content", "@"]],
    },
    {
      declaration: "<!ATTLIST r a NOT @ (n) #IMPLIED>",
      operands: [
        ["notation_name", "n"],
        ["default_decl", "#IMPLIED"],
      ],
      expected: [
        ["attribute_type", "invalid_dtd_keyword", "NOT"],
        ["attribute_type", "unexpected_dtd_content", "@"],
      ],
    },
    {
      declaration: "<!ATTLIST r a CDATA fixed %p; 'v'>",
      operands: [["attribute_value", "'v'"]],
      expected: [
        ["default_decl", "invalid_dtd_keyword", "fixed"],
        ["default_decl", "parameter_reference_in_declaration", "%p;"],
      ],
    },
    {
      declaration: "<!ATTLIST r a NOT #(n) #IMPLIED>",
      operands: [
        ["notation_name", "n"],
        ["default_decl", "#IMPLIED"],
      ],
      expected: [
        ["attribute_type", "invalid_dtd_keyword", "NOT"],
        ["attribute_type", "unexpected_dtd_content", "#"],
      ],
    },
    {
      declaration: "<!ATTLIST r a CDATA #FI #'v'>",
      operands: [["attribute_value", "'v'"]],
      expected: [
        ["default_decl", "invalid_dtd_keyword", "#FI"],
        ["default_decl", "unexpected_dtd_content", "#"],
      ],
    },
    {
      declaration: "<!NOTATION n PUB @>",
      operands: [],
      expected: [
        ["external_id", "invalid_dtd_keyword", "PUB"],
        ["notation_decl", "unexpected_dtd_content", "@"],
      ],
    },
  ]) {
    const root = parser.parse(`<!DOCTYPE r [${declaration}]><r/>`).rootNode;
    assert.equal(root.hasError, false, declaration + root.toString());
    for (const [type, text] of operands) {
      assert.ok(
        root.descendantsOfType(type).some((node) => node.text === text),
        `${declaration}: ${type}`,
      );
    }
    assert.deepEqual(issueDetails(root), expected, declaration);
  }
});

test("A word that is no keyword introduces a public identifier only before two literals", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const one = ["system_literal"];
  const two = ["pubid_literal", "system_literal"];
  for (const { declaration, word, types } of [
    { declaration: "<!DOCTYPE r public 'v'>", word: "public", types: one },
    { declaration: "<!DOCTYPE r public 'v' 's'>", word: "public", types: two },
    { declaration: "<!DOCTYPE r PUBLICx 's'>", word: "PUBLICx", types: one },
    { declaration: "<!DOCTYPE r x 'v' @ 's'>", word: "x", types: two },
    { declaration: "<!DOCTYPE r SYS~x 's'>", word: "SYS\0x", types: one },
    { declaration: "<!DOCTYPE r SYS~x 'v''s'>", word: "SYS\0x", types: two },
  ]) {
    const source = `${declaration.replaceAll("~", "\0")}<r/>`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, declaration);
    assert.deepEqual(
      root
        .descendantsOfType(["pubid_literal", "system_literal"])
        .map((node) => node.type),
      types,
      declaration,
    );
    assert.deepEqual(
      issueDetails(root).filter(
        ([, reason]) => reason === "invalid_dtd_keyword",
      ),
      [["external_id", "invalid_dtd_keyword", word]],
      declaration,
    );
  }
});

test("The words behind a parameter reference decide whether it precedes the name, whatever stray text is between them", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { declaration, items } of [
    { declaration: "<!ELEMENT %p; ANY @x>", items: ["ANY"] },
    { declaration: "<!ELEMENT %p; ANY @ x>", items: ["ANY"] },
    { declaration: "<!ELEMENT %p; ANY 'v' x>", items: ["ANY"] },
    {
      declaration: "<!ELEMENT %p; EMPTY 'v' (a)>",
      items: ["tag_name", "children"],
    },
    { declaration: "<!ELEMENT %p; e 'v' @ ANY>", items: ["tag_name", "ANY"] },
    { declaration: "<!ELEMENT %p; \"'v' ANY>", items: ["ANY"] },
    { declaration: "<!ELEMENT %p; \"'v' e ANY>", items: ["tag_name", "ANY"] },
    {
      declaration: "<!ENTITY %p; e @ 'v'>",
      items: ["entity_name", "entity_value"],
    },
    {
      declaration: "<!ENTITY %p; SYS @ 's'>",
      items: ["entity_name", "entity_value"],
    },
    { declaration: "<!ENTITY %p; @ SYSTEM 's'>", items: ["external_id"] },
    { declaration: "<!NOTATION %p; n 's'>", items: ["notation_name"] },
    { declaration: "<!NOTATION %p; n %p; 's'>", items: ["notation_name"] },
    { declaration: "<!NOTATION %p; SYS @ 's'>", items: ["external_id"] },
    {
      declaration: "<!NOTATION %p; SYSTEM @ SYSTEM 's'>",
      items: ["notation_name", "external_id"],
    },
    { declaration: "<!DOCTYPE %p; SYS @ 's'>", items: ["tag_name"] },
    { declaration: "<!DOCTYPE %p; @ SYSTEM 's'>", items: ["external_id"] },
  ]) {
    const source = declaration.startsWith("<!DOCTYPE")
      ? `${declaration}<r/>`
      : `<!DOCTYPE r [${declaration}]><r/>`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [reason] = root.descendantsOfType(
      "parameter_reference_in_declaration",
    );
    assert.deepEqual(
      reason.parent?.parent?.parent?.children
        .filter((node) => node.startIndex > reason.startIndex)
        .map((node) => node.type)
        .filter((type) => !["syntax_issue", ">"].includes(type)),
      items,
      source,
    );
  }
});

test("A parameter reference stands for a literal unless the text behind it is that literal, with or without space", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { declaration, literals, missing = [] } of [
    {
      declaration: "<!ENTITY e SYSTEM %p;%p;@NDATA>",
      literals: [["unquoted_system_literal", "@NDATA"]],
    },
    { declaration: "<!ENTITY e SYSTEM %p; NDATA'v'NDATA>", literals: [] },
    {
      declaration: "<!ENTITY e PUBLIC %p; ['v'>",
      literals: [],
      missing: ["missing_system_literal"],
    },
    {
      declaration: "<!ENTITY e PUBLIC %p; 'v'>",
      literals: [["system_literal", "'v'"]],
    },
    {
      declaration: "<!ENTITY e PUBLIC %p;'v'@NDATA>",
      literals: [
        ["pubid_literal", "'v'"],
        ["unquoted_system_literal", "@NDATA"],
      ],
    },
    {
      declaration: "<!ENTITY e PUBLIC %p; 'v' @NDATA>",
      literals: [
        ["pubid_literal", "'v'"],
        ["unquoted_system_literal", "@NDATA"],
      ],
    },
    { declaration: "<!NOTATION n PUBLIC %p; [ 'p'>", literals: [] },
    {
      declaration: "<!ATTLIST r a CDATA #FIXED %p; 'v'b CDATA #IMPLIED>",
      literals: [["attribute_value", "'v'"]],
    },
    {
      declaration: "<!ATTLIST r a CDATA #FIXED %p; 'v' b CDATA #IMPLIED>",
      literals: [["attribute_value", "'v'"]],
    },
  ]) {
    const root = parser.parse(`<!DOCTYPE r [${declaration}]><r/>`).rootNode;
    assert.equal(root.hasError, false, declaration);
    assert.deepEqual(
      root
        .descendantsOfType([
          "pubid_literal",
          "system_literal",
          "unquoted_system_literal",
          "attribute_value",
        ])
        .map((node) => [node.type, node.text]),
      literals,
      declaration,
    );
    assert.deepEqual(
      issueDetails(root)
        .map(([, reason]) => reason)
        .filter((reason) => /^missing_(?!dtd_separator)/.test(reason ?? "")),
      missing,
      declaration,
    );
  }
});

test("A missing separator at the end of input is incomplete while more text can give the parameter reference before it another role", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const prefix = "<!DOCTYPE r [";
  for (const { declaration, separators, text, remaining } of [
    {
      declaration: "<!ELEMENT %p;EMPTY",
      separators: [["incomplete_syntax", 13]],
      text: " ANY>",
      remaining: [],
    },
    {
      declaration: "<!ELEMENT %p;EMP ",
      separators: [["incomplete_syntax", 13]],
      text: "ANY>",
      remaining: [],
    },
    {
      declaration: "<!ELEMENT%p;%q;",
      separators: [
        ["invalid_syntax", 9],
        ["incomplete_syntax", 12],
      ],
      text: "e ANY>",
      remaining: [["invalid_syntax", 9]],
    },
    {
      declaration: "<!ELEMENT %p;(a",
      separators: [["invalid_syntax", 13]],
      text: ")>",
      remaining: [["invalid_syntax", 13]],
    },
    {
      declaration: "<!NOTATION %p;SYSTEM%q;",
      separators: [
        ["incomplete_syntax", 14],
        ["invalid_syntax", 20],
      ],
      text: " SYSTEM 's'>",
      remaining: [["invalid_syntax", 20]],
    },
    {
      declaration: "<!NOTATION %p;SYSTEM SYS'v'",
      separators: [["invalid_syntax", 14]],
      text: ">",
      remaining: [["invalid_syntax", 14]],
    },
    {
      declaration: "<!ENTITY e PUBLIC%p;'p'",
      separators: [
        ["invalid_syntax", 17],
        ["incomplete_syntax", 20],
      ],
      text: " 's'>",
      remaining: [["invalid_syntax", 17]],
    },
    {
      declaration: "<!ATTLIST%p;a ID",
      separators: [
        ["invalid_syntax", 9],
        ["incomplete_syntax", 12],
      ],
      text: "x ID 'v'>",
      remaining: [["invalid_syntax", 9]],
    },
    {
      declaration: "<!ATTLIST %p;@a%q;ID",
      separators: [["invalid_syntax", 18]],
      text: "x ID 'v'>",
      remaining: [["invalid_syntax", 18]],
    },
    {
      declaration: "<!ATTLIST r a%p;%q;",
      separators: [
        ["invalid_syntax", 13],
        ["incomplete_syntax", 16],
      ],
      text: "ID 'v'>",
      remaining: [["invalid_syntax", 13]],
    },
    {
      declaration: "<!ATTLIST r a ID %p;b",
      separators: [["invalid_syntax", 20]],
      text: " ID 'v'>",
      remaining: [["invalid_syntax", 20]],
    },
  ]) {
    for (const { source, expected } of [
      { source: declaration, expected: separators },
      { source: declaration + text, expected: remaining },
    ]) {
      const root = parser.parse(prefix + source).rootNode;
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        root
          .descendantsOfType("missing_dtd_separator")
          .map((node) => [node.parent?.type, node.startIndex - prefix.length]),
        expected,
        source,
      );
    }
  }
});

test("An unfinished keyword at the end of input settles the items before it like the whole keyword", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { items, keyword, rest, names } of [
    {
      items: "<!ELEMENT %p; ANY ",
      keyword: "EMP",
      rest: "TY>",
      names: ["ANY"],
    },
    {
      items: "<!NOTATION %p; SYSTEM ",
      keyword: "PUB",
      rest: "LIC 'p'>",
      names: ["SYSTEM"],
    },
    {
      items: "<!DOCTYPE %p; PUBLIC ",
      keyword: "SYS",
      rest: "TEM 's'>",
      names: ["PUBLIC"],
    },
    {
      items: "<!ATTLIST r a ID b ",
      keyword: "I",
      rest: "D 'v'>",
      names: ["r", "a", "b"],
    },
    {
      items: "<!ATTLIST r a b%p;",
      keyword: "C",
      rest: "DATA 'v'>",
      names: ["r", "a", "b"],
    },
    {
      items: "<!ATTLIST %p; a %q; ",
      keyword: "NM",
      rest: "TOKEN 'v'>",
      names: ["a"],
    },
  ]) {
    const prefix = items.startsWith("<!DOCTYPE") ? "" : "<!DOCTYPE r [";
    for (const { source, unfinished } of [
      { source: items + keyword, unfinished: [keyword] },
      { source: items + keyword + rest, unfinished: [] },
    ]) {
      const root = parser.parse(prefix + source).rootNode;
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        root
          .descendantsOfType(["tag_name", "notation_name", "attribute_name"])
          .filter((node) => node.startIndex > prefix.length)
          .map((node) => node.text),
        names,
        source,
      );
      assert.deepEqual(
        root
          .descendantsOfType("invalid_dtd_keyword")
          .map((node) => [node.parent?.type, node.text]),
        unfinished.map((text) => ["incomplete_syntax", text]),
        source,
      );
    }
  }
});

test("A divided keyword behind a parameter reference stays as unfinished at the end of input as the whole keyword", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, expected } of [
    {
      source: "<!DOCTYPE r [<!ELEMENT %p;E\0MP ",
      expected: [
        ["missing_dtd_separator", "incomplete_syntax", 26],
        ["invalid_dtd_keyword", "incomplete_syntax", 26],
      ],
    },
    {
      source: "<!DOCTYPE %p;P\0UBLIC%",
      expected: [
        ["missing_dtd_separator", "incomplete_syntax", 13],
        ["missing_dtd_separator", "incomplete_syntax", 20],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType(["missing_dtd_separator", "invalid_dtd_keyword"])
        .map((node) => [node.type, node.parent?.type, node.startIndex]),
      expected,
      source,
    );
  }
});

test("Only a parameter reference inside a declaration has an issue", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [declaration, owner] of [
    ["<!ELEMENT r %p;>", "element_decl"],
    ["<!ELEMENT %p; EMPTY>", "element_decl"],
    ["<!ELEMENT r (a %p; , b)>", "sequence"],
    ["<!ELEMENT r (a|%p;*)>", "particle"],
    ["<!ELEMENT r (#PCDATA|%p;)*>", "mixed"],
    ["<!ATTLIST r a %p; #REQUIRED>", "attribute_definition"],
    ["<!ATTLIST r a (%p;|x) #IMPLIED>", "attribute_type"],
    ["<!ATTLIST r a NOTATION %p;(n) #IMPLIED>", "attribute_type"],
    ["<!ATTLIST r a ID %p; b CDATA 'v'>", "attribute_definition"],
    ["<!ATTLIST r a CDATA #FIXED %p;>", "default_decl"],
    ["<!ENTITY %p; 's'>", "entity_decl"],
    ["<!ENTITY % n %p;>", "entity_decl"],
    ["<!ENTITY e SYSTEM 'u' %p; NDATA n>", "entity_decl"],
    ["<!NOTATION n %p;>", "notation_decl"],
    ["<!NOTATION n SYSTEM %p;>", "external_id"],
  ]) {
    const source = `<!DOCTYPE r [%p;${declaration}]><r/>`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const refs = root.descendantsOfType("parameter_entity_reference");
    assert.deepEqual(
      refs.map((n) => n.text),
      ["%p;", "%p;"],
      source,
    );
    assert.equal(refs[0].parent?.type, "internal_subset");
    const issues = root.descendantsOfType("syntax_issue");
    assert.equal(issues.length, 1, source);
    const issue = issues[0];
    assert.equal(issue.parent?.type, owner, source);
    assert.equal(issue.text, "%p;");
    const reason = issue.firstNamedChild?.firstNamedChild;
    assert.equal(reason?.type, "parameter_reference_in_declaration");
    assert.equal(reason?.firstNamedChild?.id, refs[1].id);
  }
  const literal = parser.parse(
    "<!DOCTYPE r [<!ENTITY % p PUBLIC '%p;' '%p;'><!ATTLIST r a CDATA '%p;'><!--%p;--><?pi %p;?>]><r/>",
  ).rootNode;
  assert.equal(literal.hasError, false);
  assert.deepEqual(
    literal.descendantsOfType(["parameter_entity_reference", "syntax_issue"]),
    [],
  );
});

test("A parameter reference before a literal preserves its role in each PUBLIC declaration", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r [<!NOTATION n PUBLIC #IMPLIED %p; 'id'><!ENTITY e PUBLIC %q; 's' NDATA n>]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["notation_decl", "unexpected_dtd_content", "#IMPLIED"],
    ["notation_decl", "parameter_reference_in_declaration", "%p;"],
    ["external_id", "parameter_reference_in_declaration", "%q;"],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType(["pubid_literal", "system_literal", "notation_name"])
      .map((node) => [node.type, node.text]),
    [
      ["notation_name", "n"],
      ["pubid_literal", "'id'"],
      ["system_literal", "'s'"],
      ["notation_name", "n"],
    ],
  );
});

test("A parameter reference between items leaves the first explicit separator in control", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { model, owner, names } of [
    { model: "(a %sep; b)", owner: "sequence", names: ["a", "b"] },
    { model: "(a %sep; b|c)", owner: "choice", names: ["a", "b", "c"] },
    { model: "(#PCDATA%sep;b)*", owner: "mixed", names: ["b"] },
  ]) {
    const root = parser.parse(
      `<!DOCTYPE r [<!ELEMENT r ${model}>]><r/>`,
    ).rootNode;
    assert.equal(root.hasError, false, model);
    const group = root.descendantsOfType(owner)[0];
    assert.deepEqual(
      group.descendantsOfType("tag_name").map((n) => n.text),
      names,
    );
    assert.deepEqual(issueDetails(root), [
      [owner, "parameter_reference_in_declaration", "%sep;"],
    ]);
  }
});

test("DTD literals resume after illegal characters and decoding failures", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE a PUBLIC 'x&\t\0日\ud800\ud800😀y' 'a\ud800b&c' [<!ENTITY e \"a\u0001b&amp;\">]><a/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["pubid_literal", "invalid_pubid_character", "&\t"],
    ["pubid_literal", "invalid_character", "\0"],
    ["pubid_literal", "invalid_pubid_character", "日"],
    ["pubid_literal", "invalid_encoding", "\ud800\ud800"],
    ["pubid_literal", "invalid_pubid_character", "😀"],
    ["system_literal", "invalid_encoding", "\ud800"],
    ["entity_value", "invalid_character", "\u0001"],
  ]);
  assert.deepEqual(
    root.descendantsOfType("literal_text").map((node) => node.text),
    ["x", "y", "a", "b&c", "a", "b"],
  );
  assert.equal(root.descendantsOfType("entity_reference")[0].text, "&amp;");
  assert.equal(root.childForFieldName("root")?.text, "<a/>");
});

test("XML declaration issues stop before the next item or terminator", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, expected } of [
    {
      source: '<?xml version=="1.0"" ?x?><r/>',
      expected: [
        ["version_info", "unexpected_declaration_content", "="],
        ["xml_declaration", "unexpected_declaration_content", '"'],
        ["xml_declaration", "unexpected_declaration_content", "?x"],
      ],
    },
    {
      source: '<?xml version"="1.0" ?encoding = "UTF-8"?><r/>',
      expected: [
        ["version_info", "unexpected_declaration_content", '"'],
        ["xml_declaration", "unexpected_declaration_content", "?"],
      ],
    },
    {
      source:
        '<?xml version="1.\'0" encoding=\'UT"F-8\' standalone="y\'es"?><r/>',
      expected: [
        ["version_info", "invalid_version", "1.'0"],
        ["encoding_decl", "invalid_encoding_name", 'UT"F-8'],
        ["standalone_decl", "invalid_standalone", "y'es"],
      ],
    },
    {
      source: '<?xml version="1.0" ext? " ="abc" encoding="UTF-8"?><r/>',
      expected: [
        ["xml_declaration", "unknown_declaration_item", 'ext? " ="abc"'],
        ["unknown_declaration_item", "unexpected_declaration_content", "?"],
        ["unknown_declaration_item", "unexpected_declaration_content", '"'],
      ],
    },
    {
      source: "<?xml version=\"1.0'?><r/>",
      expected: [
        ["version_info", "invalid_version", "1.0'"],
        ["version_info", "missing_declaration_quote", ""],
      ],
    },
    {
      source: '<?xml version="1.?><r/>',
      expected: [
        ["version_info", "invalid_version", "1."],
        ["version_info", "missing_declaration_quote", ""],
      ],
    },
    {
      source: "<?xml @?\0 version==?\0 '1.0'?\0?><r/>",
      expected: [
        ["xml_declaration", "unexpected_declaration_content", "@?"],
        ["xml_declaration", "invalid_character", "\0"],
        ["version_info", "unexpected_declaration_content", "=?"],
        ["version_info", "invalid_character", "\0"],
        ["xml_declaration", "unexpected_declaration_content", "?"],
        ["xml_declaration", "invalid_character", "\0"],
      ],
    },
    {
      source: '<?xml version="1.0" a\0-1="x"?><r/>',
      expected: [
        ["xml_declaration", "unknown_declaration_item", 'a\0-1="x"'],
        ["unknown_declaration_item", "invalid_character", "\0"],
      ],
    },
    {
      source: '<?xml fo\0o="ab\ud800cd" version="1.0"?\0x?><r/>',
      expected: [
        ["xml_declaration", "unknown_declaration_item", 'fo\0o="ab\ud800cd"'],
        ["unknown_declaration_item", "invalid_character", "\0"],
        ["unknown_declaration_item", "invalid_encoding", "\ud800"],
        ["xml_declaration", "unexpected_declaration_content", "?"],
        ["xml_declaration", "invalid_character", "\0"],
        ["xml_declaration", "unknown_declaration_item", "x"],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(issueDetails(root), expected, source);
    assert.equal(root.childForFieldName("root")?.text, "<r/>");
  }
});

test("A name behind stray declaration text is an item only as a keyword or with an equals sign", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const stray = ["xml_declaration", "unexpected_declaration_content", "@"];
  for (const { source, expected } of [
    { source: "<?xml @version = '1.0'?><r/>", expected: [stray] },
    { source: "<?xml@version='1.0'?><r/>", expected: [stray] },
    {
      source: "<?xml @ver\0sion='1.0'?><r/>",
      expected: [stray, ["version_info", "invalid_character", "\0"]],
    },
    {
      source: "<?xml @encoding='x'?><r/>",
      expected: [stray, ["xml_declaration", "missing_version", ""]],
    },
    {
      source: "<?xml @x ='y' version='1.0'?><r/>",
      expected: [
        stray,
        ["xml_declaration", "unknown_declaration_item", "x ='y'"],
      ],
    },
    {
      source: "<?xml version='1.0' @x\0y@\0='z'?><r/>",
      expected: [
        stray,
        ["xml_declaration", "unknown_declaration_item", "x\0y@\0='z'"],
        ["unknown_declaration_item", "invalid_character", "\0"],
        ["unknown_declaration_item", "unexpected_declaration_content", "@"],
        ["unknown_declaration_item", "invalid_character", "\0"],
      ],
    },
    {
      source: "<?xml version='1.0' @x@y z='1'?><r/>",
      expected: [
        ["xml_declaration", "unexpected_declaration_content", "@x@y"],
        ["xml_declaration", "unknown_declaration_item", "z='1'"],
      ],
    },
    {
      source: "<?xml 1version='1.0'?><r/>",
      expected: [
        ["xml_declaration", "unexpected_declaration_content", "1version='1.0'"],
        ["xml_declaration", "missing_version", ""],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(issueDetails(root), expected, source);
    assert.equal(root.childForFieldName("root")?.text, "<r/>", source);
  }
});

test("An open declaration value stops before a split closing delimiter", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, value, expected } of [
    {
      source: "<?xml version='1.0?\0><r/>",
      value: ["version_number", "1.0"],
      expected: [
        ["version_info", "missing_declaration_quote", ""],
        ["xml_declaration", "invalid_character", "\0"],
      ],
    },
    {
      source: "<?xml version='1.0' x='a?\ud800><r/>",
      value: ["declaration_fragment", "a"],
      expected: [
        ["xml_declaration", "unknown_declaration_item", "x='a"],
        ["unknown_declaration_item", "missing_declaration_quote", ""],
        ["xml_declaration", "invalid_encoding", "\ud800"],
      ],
    },
    {
      source: "<?xml version='1.0' encoding='x?\0y'?><r/>",
      value: ["declaration_fragment", "x?"],
      expected: [["encoding_decl", "invalid_character", "\0"]],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(issueDetails(root), expected, source);
    assert.equal(root.descendantsOfType(value[0])[0]?.text, value[1], source);
    const tail = root.childForFieldName("root");
    assert.equal(tail?.text, "<r/>", source);
  }
});

test("Only an unknown item can still close its quote behind a question mark at EOF", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, outcome, position } of [
    {
      source: "<?xml version='1.0' x='a?",
      outcome: "incomplete_syntax",
      position: 24,
    },
    {
      source: "<?xml version='1.0' x='?\0",
      outcome: "incomplete_syntax",
      position: 23,
    },
    {
      source: "<?xml version='1.0' x='a?>",
      outcome: "invalid_syntax",
      position: 24,
    },
    { source: "<?xml version='1.0?", outcome: "invalid_syntax", position: 18 },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("missing_declaration_quote")
        .map((node) => [node.parent?.type, node.startIndex, node.endIndex]),
      [[outcome, position, position]],
      source,
    );
  }
});

test("Split XML declaration names match a keyword, its prefix or no known item", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { name, item, expected } of [
    {
      name: "ver\0sion",
      item: "version_info",
      expected: [["version_info", "invalid_character", "\0"]],
    },
    {
      name: "ver\0s",
      item: "version_info",
      expected: [
        ["version_info", "invalid_declaration_keyword", "ver\0s"],
        ["invalid_declaration_keyword", "invalid_character", "\0"],
      ],
    },
    {
      name: "ver\0sion\0x",
      item: "unknown_declaration_item",
      expected: [
        ["xml_declaration", "unknown_declaration_item", "ver\0sion\0x='1.0'"],
        ["unknown_declaration_item", "invalid_character", "\0"],
        ["unknown_declaration_item", "invalid_character", "\0"],
        ["xml_declaration", "missing_version", ""],
      ],
    },
  ]) {
    const source = `<?xml ${name}='1.0'?><r/>`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(issueDetails(root), expected, source);
    assert.deepEqual(
      root
        .descendantsOfType(item)[0]
        .descendantsOfType("keyword_fragment")
        .map((node) => node.text),
      name.split("\0"),
      source,
    );
  }
});

test("Whitespace, stray symbols and declaration boundaries determine where an equals sign is missing", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, outcome, position } of [
    {
      source: "<?xml version encoding='x'?>",
      outcome: "invalid_syntax",
      position: 13,
    },
    { source: "<?xml version ?>", outcome: "invalid_syntax", position: 14 },
    {
      source: "<?xml version  '1.0'?>",
      outcome: "invalid_syntax",
      position: 15,
    },
    { source: "<?xml version ", outcome: "incomplete_syntax", position: 14 },
    {
      source: "<?xml version='1.0' encoding standalone='yes'?>",
      outcome: "invalid_syntax",
      position: 28,
    },
    {
      source: "<?xml version='1.0' encoding ?>",
      outcome: "invalid_syntax",
      position: 29,
    },
    { source: "<?xml version@", outcome: "incomplete_syntax", position: 13 },
    { source: "<?xml version? ", outcome: "incomplete_syntax", position: 13 },
    { source: "<?xml version?", outcome: "invalid_syntax", position: 13 },
    { source: "<?xml version@?\0", outcome: "invalid_syntax", position: 13 },
    { source: "<?xml version@ x", outcome: "invalid_syntax", position: 13 },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("missing_declaration_equals")
        .map((node) => [node.parent?.type, node.startIndex, node.endIndex]),
      [[outcome, position, position]],
      source,
    );
  }
});

test("Input damage after a PI question mark distinguishes data from the closing delimiter", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const [bad, reason] of [
    ["\0", "invalid_character"],
    ["\ud800", "invalid_encoding"],
  ]) {
    const source = `<?p!?${bad}x?${bad}><r/>`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, root.toString());
    const pi = root.descendantsOfType("processing_instruction")[0];
    assert.deepEqual(
      pi
        .childrenForFieldName("issue")
        .map((n) => [
          n.firstNamedChild?.firstNamedChild?.type,
          n.startIndex,
          n.endIndex,
        ]),
      [
        ["missing_pi_separator", 3, 3],
        [reason, 5, 6],
        [reason, 8, 9],
      ],
    );
    assert.deepEqual(
      pi.descendantsOfType("processing_data").map((n) => n.text),
      ["!?", "x"],
    );
    assert.equal(root.childForFieldName("root")?.text, "<r/>");
  }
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

test("Input problems without a value leave the value missing and later items intact", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, owner, start, values = [] } of [
    { source: "<r x=\0/>", owner: "attribute", start: 6 },
    {
      source: "<r x=\0 y='1'/>",
      owner: "attribute",
      start: 6,
      values: ["'1'"],
    },
    { source: "<r xmlns:p=\0", owner: "namespace_declaration", start: 12 },
    { source: "<r x=\0 ", owner: "attribute", start: 7 },
    { source: "<?xml version=\0?><r/>", owner: "version_info", start: 15 },
    {
      source: "<?xml version=\0 encoding='x'?><r/>",
      owner: "version_info",
      start: 15,
      values: ["x"],
    },
    { source: "<?xml version=\0", owner: "version_info", start: 15 },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const reason =
      owner === "version_info"
        ? "missing_declaration_value"
        : "missing_attribute_value";
    assert.deepEqual(
      issueDetails(root).slice(0, 2),
      [
        [owner, "invalid_character", "\0"],
        [owner, reason, ""],
      ],
      source,
    );
    const [, missing] = root.descendantsOfType("syntax_issue");
    assert.equal(missing.startIndex, start, source);
    assert.deepEqual(
      root
        .descendantsOfType(["attribute_value", "encoding_name"])
        .map((node) => node.text),
      values,
      source,
    );
  }
  for (const source of [
    "<r x=\0 'v'/>",
    "<?xml x=\0 'v' version='1.0'?><r/>",
    "<?xml version=\0 '1.0'?><r/>",
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      issueDetails(root).map(([, reason]) => reason),
      source.includes(" x=\0 'v' v")
        ? ["unknown_declaration_item", "invalid_character"]
        : ["invalid_character"],
      source,
    );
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

test("XML versions expose the dot and CDATA stops at the first complete closer", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    '<?xml version="1.2"?><a><![CDATA[a]]b]]><![CDATA[a]]]></a>',
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("version_number")[0].children.map((n) => n.text),
    ["1", ".", "2"],
  );
  assert.deepEqual(
    root.descendantsOfType("cdata_text").map((n) => n.text),
    ["a]]b", "a]"],
  );
});

test("UTF-16 buffer boundaries preserve supplementary characters and their diagnostics", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, text, issues } of [
    { source: "<a><![CDATA[a]]😀b]]></a>", text: "a]]😀b", issues: [] },
    { source: "<?p 😀?><r/>", text: "😀", issues: [] },
    { source: "<?😀?><r/>", text: "😀", issues: [] },
    {
      source: "<?xml😀?x?><r/>",
      text: "xml😀",
      issues: ["missing_pi_separator"],
    },
    { source: "<?p?😀?><r/>", text: "?😀", issues: ["missing_pi_separator"] },
    {
      source: "<!DOCTYPE r PUBLIC 'a&😀b' 's'><r/>",
      text: "&😀",
      issues: ["invalid_pubid_character"],
    },
    { source: "<a😀b c😀d='😀'/>", text: "a😀b", issues: [] },
    { source: "<!--😀--><r/>", text: "😀", issues: [] },
    { source: "😀<r/>", text: "😀", issues: ["text_outside_root"] },
    {
      source: "<?xml version='1.0' encoding='😀'?><r/>",
      text: "😀",
      issues: ["invalid_encoding_name"],
    },
    {
      source: "<!DOCTYPE r SYSTEM😀 's'><r/>",
      text: "SYSTEM😀",
      issues: ["invalid_dtd_keyword"],
    },
    {
      source: "<!DOCTYPE r SYSTEM\0😀 's'><r/>",
      text: "😀",
      issues: ["invalid_dtd_keyword", "invalid_character"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r x CDATA #FIXED😀 'v'>]><r/>",
      text: "#FIXED😀",
      issues: ["invalid_dtd_keyword"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r x CDATA #IMPLIED😀>]><r/>",
      text: "😀",
      issues: [
        "missing_dtd_separator",
        "missing_attribute_type",
        "missing_default_decl",
      ],
    },
    {
      source:
        "<!DOCTYPE r [<!ATTLIST r a CDATA #IMPLI\0ED😀 ID #IMPLIED>]><r/>",
      text: "😀",
      issues: ["invalid_character", "missing_dtd_separator"],
    },
    {
      source:
        "<!DOCTYPE r [<!ATTLIST r a CDATA #\0RE\0QUIRED😀 ID #IMPLIED>]><r/>",
      text: "😀",
      issues: [
        "invalid_character",
        "invalid_character",
        "missing_dtd_separator",
      ],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY e SYSTEM 's' NDAT\0A😀>]><r/>",
      text: "😀",
      issues: ["invalid_character", "missing_dtd_separator"],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT r (#IMPLIED😀)>]><r/>",
      text: "#IMPLIED😀",
      issues: ["invalid_dtd_keyword"],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT r (a)😀>]><r/>",
      text: "😀",
      issues: ["unexpected_dtd_content"],
    },
    {
      source: "<!DOCTYPE r [😀x%p;]><r/>",
      text: "😀x",
      issues: ["unexpected_dtd_content"],
    },
    {
      source: "<!DOCTYPE r []]😀><r/>",
      text: "]😀",
      issues: ["unexpected_dtd_content"],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT a,😀 EMPTY>]><r/>",
      text: ",😀",
      issues: ["unexpected_dtd_content"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r @😀>]><r/>",
      text: "@😀",
      issues: ["unexpected_dtd_content"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r #😀 ID #IMPLIED>]><r/>",
      text: "#😀",
      issues: ["unexpected_dtd_content", "missing_attribute_type"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r a CDATA #FIXED %p;😀'v'>]><r/>",
      text: "😀",
      issues: [
        "parameter_reference_in_declaration",
        "missing_dtd_separator",
        "missing_dtd_separator",
        "missing_attribute_type",
      ],
    },
    {
      source: "<!DOCTYPE r SYSTEM x\0😀y[]><r/>",
      text: "😀y",
      issues: ["unquoted_system_literal", "invalid_character"],
    },
    {
      source: "<!DOCTYPE r SYS\udc00😀 's'><r/>",
      text: "😀",
      issues: ["invalid_dtd_keyword", "invalid_encoding"],
    },
  ]) {
    const index = source.indexOf("😀");
    for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        root
          .descendantsOfType("syntax_issue")
          .map((node) => node.firstNamedChild?.firstNamedChild?.type),
        issues,
        source,
      );
      assert.equal(
        root.descendantForIndex(index, index + "😀".length).text,
        text,
        source,
      );
    }
  }
});

test("Field lookups return a direct child, never an issue inside a lone child or a damaged name", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const metadata = JSON.parse(
    readFileSync(new URL("../src/node-types.json", import.meta.url), "utf8"),
  );
  const fields = new Set(
    metadata.flatMap(({ fields = {} }) => Object.keys(fields)),
  );
  for (const source of [
    "<!--a--b--><r/>",
    "<?XML ?><r/>",
    "<!DOCTYPE r><!--a--b--><r/>",
    "<r/><!--a--b-->",
    "<r><a><b></a></r>",
    "<r>&a</r>",
    "<r>&#;</r>",
    "<r><![CDATA[\0]]></r>",
    "<r><!--a--b--></r>",
    "<r><?XML?></r>",
    "<r a='&;'/>",
    "<r a='&#;'/>",
    "<!DOCTYPE r [<!--a--b-->]><r/>",
    "<!DOCTYPE r [<?XML?>]><r/>",
    "<!DOCTYPE r [<!ELEMENT\0r EMPTY>]><r/>",
    "<!DOCTYPE r [<!ATTLIST\0r>]><r/>",
    "<!DOCTYPE r [<!ENTITY\0e 'v'>]><r/>",
    "<!DOCTYPE r [<!NOTATION\0n SYSTEM 's'>]><r/>",
    "<!DOCTYPE r [<!ENTITY e '&;'>]><r/>",
    "<!DOCTYPE r [<!ENTITY e '&#;'>]><r/>",
    "<!DOCTYPE r [<!NOTATION n SYSTEM\0's'>]><r/>",
    "<!DOCTYPE r [<!NOTATION a\0b SYSTEM 's'>]><r/>",
    "<!DOCTYPE r [<!ENTITY a\0b 'v'>]><r/>",
    "<!DOCTYPE r [%a\0b;]><r/>",
    "<!DOCTYPE r [<!ATTLIST r a (b\0c) #IMPLIED>]><r/>",
    "<!DOCTYPE r [<!ATTLIST r a NOTATION (b\0c) #IMPLIED>]><r/>",
    "<r>&a\0b;</r>",
    "<?a\0b?><r/>",
    "<!x\0y><r/>",
    "<!\0",
    "<r a=b\0c/>",
    "<?xml version=1\0?><r/>",
  ]) {
    const nodes = [parser.parse(source).rootNode];
    assert.equal(nodes[0].hasError, false, source);
    for (const node of nodes) {
      nodes.push(...node.children);
      for (const field of fields) {
        const direct = node.children.find(
          (_, index) => node.fieldNameForChild(index) === field,
        );
        assert.equal(
          node.childForFieldName(field)?.id,
          direct?.id,
          `${node.type}.${field} in ${JSON.stringify(source)}`,
        );
      }
    }
  }
});
