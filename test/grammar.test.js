import assert from "node:assert/strict";
import { test } from "node:test";
import { issueDetails } from "./support/cst.js";
import { createParser } from "./support/parser.js";

test("Markup delimiters occupy one anonymous leaf per character across a surrogate pair", () => {
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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

test("An interrupted markup prefix at EOF is incomplete only where it can be finished", () => {
  const parser = createParser();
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

test("Split character reference openers preserve digits and independent errors", () => {
  const parser = createParser();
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
  const parser = createParser();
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

test("Split qualified names diagnose only the start of each component", () => {
  const parser = createParser();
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

test("A leading colon before damaged input stays in the name-start issue instead of a fragment", () => {
  const parser = createParser();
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
  const parser = createParser();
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

test("A name in a content model continues behind input failures of both kinds in a row", () => {
  const root = createParser().parse(
    "<!DOCTYPE r [<!ELEMENT r (a\ud800\0b?,c)>]><r/>",
  ).rootNode;
  assert.equal(root.hasError, false, root.toString());
  assert.deepEqual(
    root.descendantsOfType("particle").map((node) => node.text),
    ["a\ud800\0b?", "c"],
  );
  assert.deepEqual(issueDetails(root), [
    ["tag_name", "invalid_encoding", "\ud800"],
    ["tag_name", "invalid_character", "\0"],
  ]);
});

test("A complete ancestor takes precedence over an interrupted inner tag name", () => {
  const parser = createParser();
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

test("Extra DTD text stops at whitespace, invalid input and the next declaration", () => {
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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

test("Only a name in one piece needs a separator behind it, not stray text attached to it or a missing item", () => {
  const parser = createParser();
  for (const { declaration, expected } of [
    {
      declaration: "<!ELEMENT e(c)>",
      expected: [["element_decl", "missing_dtd_separator", ""]],
    },
    {
      declaration: "<!ELEMENT e@b(c)>",
      expected: [["element_decl", "unexpected_dtd_content", "@b"]],
    },
    {
      declaration: "<!ELEMENT e#@b ANY>",
      expected: [["element_decl", "unexpected_dtd_content", "#@b"]],
    },
    {
      declaration: "<!ELEMENT e@b@EMPTY>",
      expected: [["element_decl", "unexpected_dtd_content", "@b@"]],
    },
    {
      declaration: "<!NOTATION n@%p;>",
      expected: [
        ["notation_decl", "unexpected_dtd_content", "@"],
        ["notation_decl", "parameter_reference_in_declaration", "%p;"],
      ],
    },
    {
      declaration: "<!ELEMENT(c)>",
      expected: [["element_decl", "missing_dtd_name", ""]],
    },
    {
      declaration: "<!ENTITY'v'>",
      expected: [["entity_decl", "missing_dtd_name", ""]],
    },
  ]) {
    const root = parser.parse(`<!DOCTYPE r [${declaration}]><r/>`).rootNode;
    assert.equal(root.hasError, false, declaration);
    assert.deepEqual(issueDetails(root), expected, declaration);
  }
});

test("Only the bracket that delimits the internal subset ends stray text and unquoted identifiers", () => {
  const parser = createParser();
  for (const { source, expected } of [
    {
      source: "<!DOCTYPE r@'x[' []><r/>",
      expected: [
        ["doctype", "unexpected_dtd_content", "@"],
        ["doctype", "unexpected_dtd_content", "'x['"],
      ],
    },
    {
      source: "<!DOCTYPE r SYSTEM ] 's' []><r/>",
      expected: [["external_id", "unexpected_dtd_content", "]"]],
    },
    {
      source: "<!DOCTYPE r SYSTEM a]b[]><r/>",
      expected: [["external_id", "unquoted_system_literal", "a]b"]],
    },
    {
      source: "<!DOCTYPE r PUBLIC [<!ENTITY e PUBLIC [ 'p' a[b>]><r/>",
      expected: [
        ["external_id", "missing_pubid_literal", ""],
        ["external_id", "missing_system_literal", ""],
        ["external_id", "unexpected_dtd_content", "["],
        ["external_id", "unquoted_system_literal", "a[b"],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(issueDetails(root), expected, source);
    assert.equal(root.childForFieldName("root")?.text, "<r/>", source);
  }
});

test("A second hash behind NUL stays outside the keyword at the head of mixed content", () => {
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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

test("NDATA and a name start the clause of an external entity even where its definition or literals are missing", () => {
  const parser = createParser();
  for (const { declaration, expected } of [
    {
      declaration: "<!ENTITY e SYSTEM NDATA n>",
      expected: [["external_id", "missing_system_literal", ""]],
    },
    {
      declaration: "<!ENTITY e PUBLIC 'p'N\0DATA n>",
      expected: [
        ["external_id", "missing_system_literal", ""],
        ["entity_decl", "invalid_character", "\0"],
      ],
    },
    {
      declaration: "<!ENTITY e PUBLIC x NDATA # %p; n>",
      expected: [
        ["external_id", "unexpected_dtd_content", "x"],
        ["external_id", "missing_pubid_literal", ""],
        ["external_id", "missing_system_literal", ""],
        ["entity_decl", "unexpected_dtd_content", "#"],
        ["entity_decl", "parameter_reference_in_declaration", "%p;"],
      ],
    },
    {
      declaration: "<!ENTITY e PUBLIC %p; NDATA n 'p' 's'>",
      expected: [
        ["external_id", "parameter_reference_in_declaration", "%p;"],
        ["external_id", "missing_system_literal", ""],
        ["entity_decl", "unexpected_dtd_content", "'p'"],
        ["entity_decl", "unexpected_dtd_content", "'s'"],
      ],
    },
    {
      declaration: "<!ENTITY % e NDATA n>",
      expected: [
        ["entity_decl", "missing_entity_definition", ""],
        ["entity_decl", "ndata_in_parameter_entity", "NDATA n"],
      ],
    },
    {
      declaration: "<!ENTITY e SYSTEM NDATA>",
      expected: [["external_id", "unquoted_system_literal", "NDATA"]],
    },
    {
      declaration: "<!ENTITY e PUBLIC NDATA 'p' 's'>",
      expected: [["external_id", "unexpected_dtd_content", "NDATA"]],
    },
    {
      declaration: "<!ENTITY e NDATA 's'>",
      expected: [["external_id", "invalid_dtd_keyword", "NDATA"]],
    },
    {
      declaration: "<!NOTATION n SYSTEM NDATA m>",
      expected: [
        ["external_id", "unquoted_system_literal", "NDATA"],
        ["notation_decl", "unexpected_dtd_content", "m"],
      ],
    },
  ]) {
    const root = parser.parse(`<!DOCTYPE r [${declaration}]><r/>`).rootNode;
    assert.equal(root.hasError, false, declaration);
    assert.deepEqual(issueDetails(root), expected, declaration);
  }
});

test("An unfinished NDATA keyword is incomplete only where the clause is allowed", () => {
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
  for (const { suffix, expected } of [
    {
      suffix: "@b#\0PCDATA",
      expected: [
        ["element_decl", "unexpected_dtd_content", "@b"],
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
  const parser = createParser();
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
  const parser = createParser();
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
      before: "<!ENTITY e %p;",
      after: "NDATA n>",
      items: ["e", "NDATA", "n"],
      separator: "entity_decl",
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
  const type = "missing_attribute_type";
  const list = "missing_notation_list";
  const defaultDecl = "missing_default_decl";
  const value = "missing_default_value";
  const separator = "missing_dtd_separator";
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
    {
      body: "a CDATA 'v' @x b %p; ID 'w'",
      items: ["a", "CDATA", "'v'", "b", "ID", "'w'"],
      missing: [],
    },
    {
      body: "a@x@y #IMPLIED",
      items: ["a", "y", "#IMPLIED"],
      missing: [],
    },
    { body: "a'v'", items: ["a", "'v'"], missing: [[type, 1]] },
    { body: "a#IMPLIED", items: ["a", "#IMPLIED"], missing: [[type, 1]] },
    {
      body: "a (n)b ID 'v'",
      items: ["a", "(n)", "b", "ID", "'v'"],
      missing: [[defaultDecl, 5]],
    },
    {
      body: "a %p;b%p;ID 'v'",
      items: ["a", "b", "ID", "'v'"],
      missing: [
        [defaultDecl, 5],
        [separator, 6],
      ],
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
        .descendantsOfType([type, list, defaultDecl, value, separator])
        .map((node) => [node.type, node.startIndex - prefix.length]),
      missing,
      body,
    );
  }
});

test("A list after a malformed attribute type is kept whether or not space precedes it or a parenthesis closes it", () => {
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
    {
      declaration: "<!ATTLIST e a@b@~ID 'v'>",
      item: "attribute_type",
      word: "ID",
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

test("A stray word divided by input damage starts no declaration item with any of its fragments", () => {
  const parser = createParser();
  for (const { source, owner, fragments } of [
    {
      source: "<!DOCTYPE r@b\0SYSTEM []><r/>",
      owner: "doctype",
      fragments: ["@b", "SYSTEM"],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT r@EMP\0T\0x ANY>]><r/>",
      owner: "element_decl",
      fragments: ["@EMP", "T", "x"],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY e@b\0SYSTEM 'v'>]><r/>",
      owner: "entity_decl",
      fragments: ["@b", "SYSTEM"],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY e PUBLIC ND\0NDATA 'p' 's'>]><r/>",
      owner: "external_id",
      fragments: ["ND", "NDATA"],
    },
    {
      source: "<!DOCTYPE r [<!ENTITY e SYSTEM 's' b\0NDATA>]><r/>",
      owner: "entity_decl",
      fragments: ["b", "NDATA"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r a@b\0c ID 'v'>]><r/>",
      owner: "attribute_definition",
      fragments: ["@b", "c"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r a ID 'v'@b\0c>]><r/>",
      owner: "attlist_decl",
      fragments: ["@b", "c"],
    },
    {
      source: "<!DOCTYPE r [<!ATTLIST r a ID 'v' #\0b>]><r/>",
      owner: "attlist_decl",
      fragments: ["#", "b"],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    const message = JSON.stringify(source);
    assert.equal(root.hasError, false, message);
    assert.deepEqual(
      issueDetails(root),
      fragments.flatMap((text, i) => [
        ...(i ? [[owner, "invalid_character", "\0"]] : []),
        [owner, "unexpected_dtd_content", text],
      ]),
      message,
    );
  }
});

test("Stray symbols and references behind a wrong keyword leave its literal, list or notation name in place", () => {
  const parser = createParser();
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
      declaration: "<!ENTITY e SYSTEM 's' ND'n'>",
      operands: [["notation_name", "n"]],
      expected: [
        ["entity_decl", "invalid_dtd_keyword", "ND"],
        ["entity_decl", "unexpected_dtd_content", "'"],
        ["entity_decl", "unexpected_dtd_content", "'"],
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
  const parser = createParser();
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
  const parser = createParser();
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
      declaration: "<!ENTITY %p; ( e @ 'v'>",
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
  const parser = createParser();
  for (const { declaration, literals } of [
    {
      declaration: "<!ENTITY e SYSTEM %p;%p;@NDATA>",
      literals: [["unquoted_system_literal", "@NDATA"]],
    },
    { declaration: "<!ENTITY e SYSTEM %p; NDATA'v'NDATA>", literals: [] },
    {
      declaration: "<!ENTITY e PUBLIC %p; (x 'p' 's'>",
      literals: [
        ["pubid_literal", "'p'"],
        ["system_literal", "'s'"],
      ],
    },
    {
      declaration: "<!ENTITY e PUBLIC %p; ['v'>",
      literals: [["system_literal", "'v'"]],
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
    {
      declaration: "<!NOTATION n PUBLIC %p; [ 'p'>",
      literals: [["pubid_literal", "'p'"]],
    },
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
      [],
      declaration,
    );
  }
});

test("A missing separator at the end of input is incomplete while more text can give the parameter reference before it another role", () => {
  const parser = createParser();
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
      declaration: "<!ENTITY e PUBLIC %p; x '><!ELEMENT%q;(a)>",
      separators: [
        ["invalid_syntax", 35],
        ["invalid_syntax", 38],
      ],
      text: "]><r/>",
      remaining: [
        ["invalid_syntax", 35],
        ["invalid_syntax", 38],
      ],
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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

test("A parameter reference with a quantifier is a particle at any place in a content model", () => {
  const parser = createParser();
  const reference = "parameter_reference_in_declaration";
  for (const { model, particles, expected } of [
    {
      model: "(a,%p;%q;*)",
      particles: ["a", "%q;*"],
      expected: [
        ["sequence", reference, "%p;"],
        ["particle", reference, "%q;"],
      ],
    },
    {
      model: "(a %p;\0* b)",
      particles: ["a", "%p;\0*", "b"],
      expected: [
        ["particle", reference, "%p;"],
        ["particle", "invalid_character", "\0"],
        ["sequence", "missing_group_separator", ""],
      ],
    },
    {
      model: "(a %p; *)",
      particles: ["a"],
      expected: [
        ["sequence", reference, "%p;"],
        ["sequence", "unexpected_dtd_content", "*"],
      ],
    },
  ]) {
    const root = parser.parse(
      `<!DOCTYPE r [<!ELEMENT r ${model}>]><r/>`,
    ).rootNode;
    assert.equal(root.hasError, false, model);
    assert.deepEqual(
      root.descendantsOfType("particle").map((node) => node.text),
      particles,
      model,
    );
    assert.deepEqual(issueDetails(root), expected, model);
  }
});

test("Mixed content lacks a star only behind a name or a separator, directly after its parenthesis", () => {
  const parser = createParser();
  const star = ["mixed", "missing_mixed_star", ""];
  const reference = ["mixed", "parameter_reference_in_declaration", "%p;"];
  for (const { model, expected } of [
    {
      model: "(#PCDATA #PCDATA)",
      expected: [
        ["mixed", "missing_group_separator", ""],
        ["mixed", "misplaced_pcdata", "#PCDATA"],
      ],
    },
    { model: "(#PCDATA %p;)", expected: [reference] },
    { model: "(#PCDATA|%p;)", expected: [reference, star] },
    {
      model: "(#PCDATA|a)\0",
      expected: [star, ["element_decl", "invalid_character", "\0"]],
    },
    {
      model: "(#PCDATA|a)\0*",
      expected: [["mixed", "invalid_character", "\0"]],
    },
  ]) {
    const root = parser.parse(
      `<!DOCTYPE r [<!ELEMENT r ${model}>]><r/>`,
    ).rootNode;
    assert.equal(root.hasError, false, model);
    assert.deepEqual(issueDetails(root), expected, model);
  }
});

test("XML declaration issues stop before the next item or terminator", () => {
  const parser = createParser();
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
      source: "<?xml version+\"1.0\" encoding @ 'x'?><r/>",
      expected: [
        ["version_info", "unexpected_declaration_content", "+"],
        ["version_info", "missing_declaration_equals", ""],
        ["encoding_decl", "unexpected_declaration_content", "@"],
        ["encoding_decl", "missing_declaration_equals", ""],
      ],
    },
    {
      source: "<?xml x=e\0y version='1.0'?><r/>",
      expected: [
        ["xml_declaration", "unknown_declaration_item", "x=e\0y"],
        ["unknown_declaration_item", "unquoted_declaration_value", "e\0y"],
        ["unquoted_declaration_value", "invalid_character", "\0"],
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
  const parser = createParser();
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
      source: "<?xml version='1.0' @x\0encoding?><r/>",
      expected: [
        ["xml_declaration", "unexpected_declaration_content", "@x"],
        ["xml_declaration", "invalid_character", "\0"],
        ["xml_declaration", "unexpected_declaration_content", "encoding"],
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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
  const parser = createParser();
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

test("XML versions expose the dot and CDATA stops at the first complete closer", () => {
  const parser = createParser();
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
