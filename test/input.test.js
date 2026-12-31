import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildParser, createTreeSitter } from "../scripts/tree-sitter.js";
import { issueDetails, snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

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

test("Input decoding, NUL and literal replacement characters are distinct, and adjacent decoding failures form one issue", () => {
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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

test("Separate included ranges form one document whose positions stay those of the whole source", () => {
  const parser = createParser();
  const source = "<r--s a='1--2'>x<b></rs></c>";
  const includedRanges = [
    [0, 2],
    [4, 10],
    [12, 16],
    [19, 28],
  ].map(([startIndex, endIndex]) => ({
    startIndex,
    endIndex,
    startPosition: { row: 0, column: startIndex },
    endPosition: { row: 0, column: endIndex },
  }));
  const root = parser.parse(source, null, { includedRanges }).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(issueDetails(root), [
    ["document", "unexpected_end_tag", "</c>"],
  ]);
  assert.deepEqual(
    root
      .descendantsOfType(["local_name", "attribute_text", "text"])
      .map((node) => [node.type, node.startIndex, node.endIndex]),
    [
      ["local_name", 1, 5],
      ["local_name", 6, 7],
      ["attribute_text", 9, 13],
      ["text", 15, 16],
      ["local_name", 21, 23],
      ["local_name", 26, 27],
    ],
  );
});

test("Unexpected tag text stops at input failures, whitespace and delimiters", () => {
  const parser = createParser();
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

test("Input damage after a PI question mark distinguishes data from the closing delimiter", () => {
  const parser = createParser();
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

test("UTF-16 buffer boundaries preserve supplementary characters and their diagnostics", () => {
  const parser = createParser();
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
    const expectedTree = snapshot(parser.parse(source).rootNode);
    for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.deepEqual(
        snapshot(root),
        expectedTree,
        JSON.stringify({ source, bufferSize }),
      );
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

test("Input problems in markup belong to the name or the syntax owning the gap", () => {
  const parser = createParser();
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

test("Input problems before EOF leave a token unfinished until another character ends it", () => {
  const parser = createParser();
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

test("Repeated input failures separated by whitespace keep the following quoted values", () => {
  const parser = createParser();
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

test("Name fragments retain a known prefix and separate adjacent input failures by reason", () => {
  const parser = createParser();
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
  const parser = createParser();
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

test("Input damage between a question mark and new markup does not start instruction data", () => {
  const parser = createParser();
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
  const parser = createParser();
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

test("Missing syntax follows input failures owned by the same construct", () => {
  const parser = createParser();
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

test("DTD literals resume after illegal characters and decoding failures", () => {
  const parser = createParser();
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

test("Bad XML declaration input keeps both fragments and the following item", () => {
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
