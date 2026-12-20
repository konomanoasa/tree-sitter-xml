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
      expected: ["<", "!", "-"],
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
    ["<!DOCTYPE r [@<!ELEMENT r EMPTY>]><r/>", "internal_subset"],
    ["<!DOCTYPE r [<!@ELEMENT r ANY>]><r/>", "element_decl"],
    ["<!DOCTYPE r [<!EL@EMENT r ANY>]><r/>", "element_decl", "EL", "EMENT"],
    ["<!DOCTYPE r [<!ELEMENT r (a,@b)>]><r/>", "sequence"],
    ["<!DOCTYPE r [<!ELEMENT r (a@|b)>]><r/>", "choice"],
    ["<!DOCTYPE r [<!ELEMENT r (a@+,b)>]><r/>", "particle"],
    ["<!DOCTYPE r [<!ELEMENT r (a,b)@*>]><r/>", "children"],
    ["<!DOCTYPE r [<!ELEMENT r (#PCDATA|@b)*>]><r/>", "mixed"],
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

test("A prefix followed only by input failures reports the missing local name after them", () => {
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

test("A broken keyword and unknown declarations stop at their own boundaries", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE r [<!BAD 'a\0>b' \"c>d\"><!X\ud800<!ELEMENT r E\0MP><!Y]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(
    root
      .descendantsOfType("syntax_issue")
      .map((n) => [
        n.parent?.type,
        n.firstNamedChild?.firstNamedChild?.type,
        n.text,
      ]),
    [
      ["internal_subset", "invalid_markup", "<!BAD 'a\0>b' \"c>d\">"],
      ["invalid_markup", "invalid_character", "\0"],
      ["internal_subset", "invalid_markup", "<!X\ud800"],
      ["invalid_markup", "invalid_encoding", "\ud800"],
      ["element_decl", "invalid_dtd_keyword", "E\0MP"],
      ["invalid_dtd_keyword", "invalid_character", "\0"],
      ["internal_subset", "invalid_markup", "<!Y"],
    ],
  );
  assert.deepEqual(
    root.descendantsOfType("keyword_fragment").map((n) => n.text),
    ["E", "MP"],
  );
  assert.equal(root.childForFieldName("root")?.text, "<r/>");
});

test("Input failures after a DTD keyword prefix or unknown word end it unless a name continues it", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  for (const { source, expected } of [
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
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((n) => [
          n.parent?.type,
          n.firstNamedChild?.firstNamedChild?.type,
          n.text,
        ]),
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
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((n) => [
          n.parent?.type,
          n.firstNamedChild?.firstNamedChild?.type,
          n.text,
        ]),
      [[owner, "parameter_reference_in_declaration", "%sep;"]],
    );
  }
});

test("DTD literals resume after illegal characters and decoding failures", () => {
  const parser = new Parser();
  parser.setLanguage(xml);
  const root = parser.parse(
    "<!DOCTYPE a PUBLIC 'x&\t\0日\ud800\ud800😀y' 'a\ud800b&c' [<!ENTITY e \"a\u0001b&amp;\">]><a/>",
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
      ["pubid_literal", "invalid_pubid_character", "&\t"],
      ["pubid_literal", "invalid_character", "\0"],
      ["pubid_literal", "invalid_pubid_character", "日"],
      ["pubid_literal", "invalid_encoding", "\ud800\ud800"],
      ["pubid_literal", "invalid_pubid_character", "😀"],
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
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((node) => [
          node.parent?.type,
          node.firstNamedChild?.firstNamedChild?.type,
          node.text,
        ]),
      expected,
      source,
    );
    assert.equal(root.childForFieldName("root")?.text, "<r/>");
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
