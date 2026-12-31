import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

function parameterReferenceIssue(owner, start, end) {
  return [
    owner,
    "invalid_syntax",
    "parameter_reference_in_declaration",
    start,
    end,
  ];
}

function checkEdits(source, edits) {
  const parser = createParser();
  let tree = parser.parse(source);
  for (const { startIndex, remove, insert, issues } of edits) {
    const oldEndIndex = startIndex + remove.length;
    const newEndIndex = startIndex + insert.length;
    assert.equal(source.slice(startIndex, oldEndIndex), remove);
    const after =
      source.slice(0, startIndex) + insert + source.slice(oldEndIndex);
    tree.edit({
      startIndex,
      oldEndIndex,
      newEndIndex,
      startPosition: point(source, startIndex),
      oldEndPosition: point(source, oldEndIndex),
      newEndPosition: point(after, newEndIndex),
    });
    source = after;
    tree = parser.parse(source, tree);
    const root = tree.rootNode;
    assert.equal(root.hasError, false, root.toString());
    assert.deepEqual(
      snapshot(root),
      snapshot(parser.parse(source).rootNode),
      source,
    );
    assert.deepEqual(
      root.descendantsOfType("syntax_issue").map((node) => {
        const outcome = node.firstNamedChild;
        assert.ok(node.parent && outcome?.firstNamedChild);
        return [
          node.parent.type,
          outcome.type,
          outcome.firstNamedChild.type,
          node.startIndex,
          node.endIndex,
        ];
      }),
      issues,
      source,
    );
  }
  return tree.rootNode;
}

test("Editing both sides of a slash changes the diagnostic without changing the element stack", () => {
  checkEdits("<r><a/></r>", [
    {
      startIndex: 5,
      remove: "",
      insert: "&",
      issues: [
        ["empty_element_tag", "invalid_syntax", "unexpected_tag_content", 5, 6],
      ],
    },
    {
      startIndex: 5,
      remove: "&/",
      insert: '/"',
      issues: [
        [
          "empty_element_tag",
          "invalid_syntax",
          "unexpected_empty_close_content",
          6,
          7,
        ],
      ],
    },
    { startIndex: 6, remove: '"', insert: "", issues: [] },
    {
      startIndex: 10,
      remove: "",
      insert: "/",
      issues: [
        ["end_tag", "invalid_syntax", "unexpected_end_tag_content", 10, 11],
      ],
    },
    { startIndex: 10, remove: "/", insert: "", issues: [] },
  ]);
});

test("Inserting an attribute name after punctuation moves the issue out of the assignment", () => {
  checkEdits("<a x?='v'/>", [
    {
      startIndex: 5,
      remove: "",
      insert: "y",
      issues: [
        ["attribute", "invalid_syntax", "missing_assignment", 4, 4],
        ["empty_element_tag", "invalid_syntax", "unexpected_tag_content", 4, 5],
      ],
    },
    {
      startIndex: 5,
      remove: "y",
      insert: "",
      issues: [["attribute", "invalid_syntax", "unexpected_tag_content", 4, 5]],
    },
    { startIndex: 4, remove: "?", insert: "", issues: [] },
  ]);
});

test("Splitting and repairing a name invalidates tag matching and duplicate detection", () => {
  checkEdits("<ab><c/></ab>", [
    {
      startIndex: 2,
      remove: "",
      insert: "\0",
      issues: [["tag_name", "invalid_syntax", "invalid_character", 2, 3]],
    },
    { startIndex: 2, remove: "\0", insert: "", issues: [] },
    {
      startIndex: 11,
      remove: "",
      insert: "\ud800",
      issues: [["tag_name", "invalid_syntax", "invalid_encoding", 11, 12]],
    },
    { startIndex: 11, remove: "\ud800", insert: "", issues: [] },
  ]);
  checkEdits("<r ab='1' ab='2'/>", [
    {
      startIndex: 4,
      remove: "",
      insert: "\0",
      issues: [["attribute_name", "invalid_syntax", "invalid_character", 4, 5]],
    },
    {
      startIndex: 4,
      remove: "\0",
      insert: "",
      issues: [["attribute", "invalid_syntax", "duplicate_attribute", 10, 12]],
    },
  ]);
});

test("Splitting and rejoining an invalid name start updates its range", () => {
  const start = (from, to) => [
    "tag_name",
    "invalid_syntax",
    "invalid_name_start",
    from,
    to,
  ];
  const damage = (at) => [
    "tag_name",
    "invalid_syntax",
    "invalid_character",
    at,
    at + 1,
  ];
  checkEdits("<-a/>", [
    {
      startIndex: 2,
      remove: "",
      insert: "\0",
      issues: [start(1, 2), damage(2)],
    },
    { startIndex: 1, remove: "", insert: "x", issues: [damage(3)] },
    {
      startIndex: 1,
      remove: "x",
      insert: "p:",
      issues: [start(3, 4), damage(4)],
    },
    {
      startIndex: 3,
      remove: "-\0",
      insert: "\0-",
      issues: [damage(3), start(4, 6)],
    },
    { startIndex: 3, remove: "\0", insert: "", issues: [start(3, 5)] },
    { startIndex: 3, remove: "-", insert: "", issues: [] },
  ]);
});

test("Editing the character after NUL moves the issue between a qualified name and its container", () => {
  for (const [source, name, container] of [
    ["<a:b:c/>", "tag_name", "empty_element_tag"],
    ["<r a:b:c='v'/>", "attribute_name", "attribute"],
  ]) {
    const index = source.lastIndexOf(":");
    const colon = [name, "invalid_syntax", "extra_colon", index, index + 1];
    const damage = (owner, start) => [
      owner,
      "invalid_syntax",
      "invalid_character",
      start,
      start + 1,
    ];
    checkEdits(source, [
      {
        startIndex: index + 1,
        remove: "",
        insert: "\0",
        issues: [colon, damage(name, index + 1)],
      },
      {
        startIndex: index + 2,
        remove: "c",
        insert: "",
        issues: [colon, damage(container, index + 1)],
      },
      {
        startIndex: index + 1,
        remove: "",
        insert: "c",
        issues: [colon, damage(container, index + 2)],
      },
      {
        startIndex: index + 3,
        remove: "",
        insert: "d",
        issues: [colon, damage(name, index + 2)],
      },
      { startIndex: index, remove: ":c\0d", insert: "", issues: [] },
    ]);
  }
});

test("An inserted space breaks a markup opener until its leaves are adjacent again", () => {
  for (const [source, startIndex, owner, reason, start, end] of [
    [
      "<?xml version='1.0'?><r/>",
      2,
      "processing_instruction",
      "missing_pi_target",
      2,
      2,
    ],
    ["<!DOCTYPE r><r/>", 2, "document", "invalid_markup", 0, 13],
    [
      "<!DOCTYPE r [<!ELEMENT r ANY>]><r/>",
      15,
      "internal_subset",
      "invalid_markup",
      13,
      30,
    ],
    ["<r><![CDATA[x]]></r>", 6, "element", "invalid_markup", 3, 17],
    ["<r><![CDATA[x]]></r>", 11, "element", "invalid_markup", 3, 17],
  ]) {
    checkEdits(source, [
      {
        startIndex,
        remove: "",
        insert: " ",
        issues: [[owner, "invalid_syntax", reason, start, end]],
      },
      { startIndex, remove: " ", insert: "", issues: [] },
    ]);
  }
});

test("An interrupted comment or CDATA opener still determines the body and the missing close", () => {
  for (const [open, close, owner, reason] of [
    ["<!--", "-->", "comment", "missing_comment_close"],
    ["<![CDATA[", "]]>", "cdata_section", "missing_cdata_close"],
  ]) {
    const suffix = `a<b>c${close}</r>`;
    const end = 4 + open.length;
    const damage = [owner, "invalid_syntax", "invalid_character", 4, 5];
    checkEdits(`<r>${open}${suffix}`, [
      { startIndex: 4, remove: "", insert: "\0", issues: [damage] },
      {
        startIndex: end,
        remove: suffix,
        insert: "",
        issues: [
          damage,
          [owner, "incomplete_syntax", reason, end, end],
          ["element", "incomplete_syntax", "missing_end_tag", end, end],
        ],
      },
      { startIndex: end, remove: "", insert: suffix, issues: [damage] },
      { startIndex: 4, remove: "\0", insert: "", issues: [] },
    ]);
  }
});

test("Editing a split reference opener switches between entity, decimal and hexadecimal forms", () => {
  const issues = [
    ["character_reference", "invalid_syntax", "invalid_character", 4, 5],
  ];
  checkEdits("<r>&\0x41;</r>", [
    { startIndex: 5, remove: "", insert: "#", issues },
    { startIndex: 6, remove: "x", insert: "", issues },
    { startIndex: 6, remove: "", insert: "x", issues },
    { startIndex: 4, remove: "\0", insert: "", issues: [] },
  ]);
});

test("Editing the radix or the next digit changes where a split character reference ends", () => {
  const damage = [
    "character_reference",
    "invalid_syntax",
    "invalid_character",
    6,
    7,
  ];
  checkEdits("<r>&#65;</r>", [
    { startIndex: 6, remove: "", insert: "\0", issues: [damage] },
    {
      startIndex: 8,
      remove: ";</r>",
      insert: "",
      issues: [
        damage,
        ["character_reference", "incomplete_syntax", "missing_semicolon", 8, 8],
        ["element", "incomplete_syntax", "missing_end_tag", 8, 8],
      ],
    },
    {
      startIndex: 7,
      remove: "5",
      insert: "A;</r>",
      issues: [
        [
          "character_reference",
          "invalid_syntax",
          "invalid_character_reference",
          5,
          6,
        ],
        damage,
        ["character_reference", "invalid_syntax", "missing_semicolon", 7, 7],
      ],
    },
    {
      startIndex: 5,
      remove: "",
      insert: "x",
      issues: [
        ["character_reference", "invalid_syntax", "invalid_character", 7, 8],
      ],
    },
    { startIndex: 7, remove: "\0", insert: "", issues: [] },
  ]);
});

test("Breaking and repairing a CDATA or DTD opener replaces the invalid markup fragments", () => {
  checkEdits("<r><![CDATA[x]]></r>", [
    {
      startIndex: 7,
      remove: "",
      insert: "\0",
      issues: [
        ["element", "invalid_syntax", "invalid_markup", 3, 17],
        ["invalid_markup", "invalid_syntax", "invalid_character", 7, 8],
      ],
    },
    { startIndex: 7, remove: "\0", insert: "", issues: [] },
  ]);
  checkEdits('<!DOCTYPE r [<!ENTITY e "x">]><r/>', [
    {
      startIndex: 20,
      remove: 'Y e "x"',
      insert: "--",
      issues: [["internal_subset", "invalid_syntax", "invalid_markup", 13, 23]],
    },
    { startIndex: 20, remove: "--", insert: 'Y e "x"', issues: [] },
  ]);
});

test("Pairing a stray quote before the doctype name changes the name into quoted text", () => {
  const quote = ["doctype", "invalid_syntax", "unexpected_dtd_content", 9, 10];
  checkEdits("<!DOCTYPE r><r/>", [
    { startIndex: 9, remove: " ", insert: "'", issues: [quote] },
    {
      startIndex: 11,
      remove: "",
      insert: "'",
      issues: [
        ["doctype", "invalid_syntax", "unexpected_dtd_content", 9, 12],
        ["doctype", "invalid_syntax", "missing_doctype_name", 12, 12],
      ],
    },
    {
      startIndex: 10,
      remove: "r'><r/>",
      insert: "",
      issues: [
        quote,
        ["doctype", "incomplete_syntax", "missing_doctype_name", 10, 10],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 10, 10],
        ["document", "incomplete_syntax", "missing_root_element", 10, 10],
      ],
    },
    { startIndex: 9, remove: "'", insert: " r><r/>", issues: [] },
  ]);
});

test("Editing quotes before a notation name keeps the system literal and the next declaration", () => {
  const stray = (end) => [
    ["notation_decl", "invalid_syntax", "unexpected_dtd_content", 24, end],
  ];
  const root = checkEdits(
    "<!DOCTYPE r [<!NOTATION n SYSTEM 's'><!ELEMENT r EMPTY>]><r/>",
    [
      { startIndex: 24, remove: "", insert: '"', issues: stray(25) },
      { startIndex: 25, remove: "", insert: 'v" ', issues: stray(27) },
      { startIndex: 24, remove: '"v"', insert: "'v'", issues: stray(27) },
      { startIndex: 24, remove: "'v' ", insert: "", issues: [] },
    ],
  );
  assert.equal(root.childForFieldName("root")?.text, "<r/>");
});

test("Changing whitespace around a stray comma keeps it separate from the content model", () => {
  const spaced = [
    "element_decl",
    "invalid_syntax",
    "unexpected_dtd_content",
    25,
    26,
  ];
  const adjacent = [
    "element_decl",
    "invalid_syntax",
    "unexpected_dtd_content",
    24,
    25,
  ];
  checkEdits("<!DOCTYPE e [<!ELEMENT e EMPTY><!ELEMENT a ANY>]><e/>", [
    { startIndex: 25, remove: "", insert: ",", issues: [spaced] },
    { startIndex: 26, remove: "", insert: " ", issues: [spaced] },
    { startIndex: 24, remove: " ", insert: "", issues: [adjacent] },
    { startIndex: 25, remove: " ", insert: "", issues: [adjacent] },
    {
      startIndex: 25,
      remove: "EMPTY",
      insert: "(#PCDATA)",
      issues: [adjacent],
    },
    {
      startIndex: 24,
      remove: ",",
      insert: "",
      issues: [
        ["element_decl", "invalid_syntax", "missing_dtd_separator", 24, 24],
      ],
    },
    { startIndex: 24, remove: "", insert: " ", issues: [] },
  ]);
});

test("Typing a symbol between a name and its content model replaces the missing separator", () => {
  checkEdits("<!DOCTYPE r [<!ELEMENT r(a)>]><r/>", [
    {
      startIndex: 24,
      remove: "",
      insert: "@",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 24, 25],
      ],
    },
    {
      startIndex: 25,
      remove: "",
      insert: "b",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 24, 26],
      ],
    },
    {
      startIndex: 24,
      remove: "@",
      insert: "",
      issues: [
        ["element_decl", "invalid_syntax", "missing_dtd_separator", 25, 25],
      ],
    },
  ]);
});

test("Closing a quote around EMPTY leaves the next content model available", () => {
  const quoted = [
    "element_decl",
    "invalid_syntax",
    "unexpected_dtd_content",
    25,
    32,
  ];
  checkEdits("<!DOCTYPE e [<!ELEMENT e EMPTY>]><e/>", [
    {
      startIndex: 25,
      remove: "",
      insert: "'",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 25, 26],
      ],
    },
    {
      startIndex: 31,
      remove: "",
      insert: "'",
      issues: [
        quoted,
        ["element_decl", "invalid_syntax", "missing_content_spec", 32, 32],
      ],
    },
    { startIndex: 32, remove: "", insert: "(#PCDATA)", issues: [quoted] },
    { startIndex: 25, remove: "'EMPTY'", insert: "", issues: [] },
  ]);
});

test("A reference touching the element name can take its place when the name is deleted", () => {
  const reference = parameterReferenceIssue("element_decl", 23, 26);
  checkEdits("<!DOCTYPE e [<!ELEMENT %p;e 'v' EMPTY>]><e/>", [
    {
      startIndex: 26,
      remove: "e 'v' ",
      insert: "",
      issues: [
        reference,
        ["element_decl", "invalid_syntax", "missing_dtd_separator", 26, 26],
      ],
    },
    {
      startIndex: 26,
      remove: "",
      insert: "@",
      issues: [
        reference,
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 26, 27],
      ],
    },
    {
      startIndex: 26,
      remove: "@EMPTY",
      insert: "# )",
      issues: [
        reference,
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 26, 27],
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 28, 29],
        ["element_decl", "invalid_syntax", "missing_content_spec", 29, 29],
      ],
    },
    {
      startIndex: 26,
      remove: "# )",
      insert: "e'v'",
      issues: [
        reference,
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 27, 30],
        ["element_decl", "invalid_syntax", "missing_content_spec", 30, 30],
      ],
    },
    {
      startIndex: 27,
      remove: "'v'",
      insert: " 'v' EMPTY",
      issues: [
        reference,
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 28, 31],
      ],
    },
  ]);
});

test("Editing a group after a stray hash keeps the element name and the content model", () => {
  const root = checkEdits("<!DOCTYPE r [<!ELEMENT r#(a)>]><r/>", [
    {
      startIndex: 26,
      remove: "a",
      insert: "a|b",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 24, 25],
      ],
    },
    { startIndex: 24, remove: "#", insert: " ", issues: [] },
  ]);
  assert.deepEqual(
    root.descendantsOfType("choice").map((node) => node.text),
    ["(a|b)"],
  );
});

test("Extending a word after a stray symbol gives the run to the element name after another edit", () => {
  const root = checkEdits("<!DOCTYPE r [<!ELEMENT e@EMPTY'v'>]><r/>", [
    {
      startIndex: 33,
      remove: "",
      insert: "@",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 24, 25],
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 30, 34],
      ],
    },
    {
      startIndex: 30,
      remove: "'v'@",
      insert: "x",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 24, 31],
        ["element_decl", "invalid_syntax", "missing_content_spec", 31, 31],
      ],
    },
  ]);
  assert.deepEqual(
    root.descendantsOfType("tag_name").map((node) => node.text),
    ["r", "e", "r"],
  );
});

test("Deleting and restoring mandatory DTD whitespace keeps each following component under its owner", () => {
  for (const [pattern, owner] of [
    ["<!DOCTYPE@r><r/>", "doctype"],
    ["<!DOCTYPE r SYSTEM@'id'><r/>", "external_id"],
    ["<!DOCTYPE r PUBLIC@'a' 's'><r/>", "external_id"],
    ["<!DOCTYPE r PUBLIC 'a'@'s'><r/>", "external_id"],
    ["<!DOCTYPE r [<!ELEMENT@r EMPTY>]><r/>", "element_decl"],
    ["<!DOCTYPE r [<!ELEMENT r@(a,b)>]><r/>", "element_decl"],
    ["<!DOCTYPE r [<!ATTLIST@r x ID #REQUIRED>]><r/>", "attlist_decl"],
    [
      "<!DOCTYPE r [<!ATTLIST r x CDATA 'a'@y ID #REQUIRED>]><r/>",
      "attlist_decl",
    ],
    [
      "<!DOCTYPE r [<!ATTLIST r x ID #IMPLIED@y ID #REQUIRED>]><r/>",
      "attlist_decl",
    ],
    ["<!DOCTYPE r [<!ATTLIST r x@(a|b) 'a'>]><r/>", "attribute_definition"],
    ["<!DOCTYPE r [<!ATTLIST r x ID@#IMPLIED>]><r/>", "attribute_definition"],
    ["<!DOCTYPE r [<!ATTLIST r x (a|b)@'a'>]><r/>", "attribute_definition"],
    [
      "<!DOCTYPE r [<!ATTLIST r x NOTATION@(n|m) #IMPLIED>]><r/>",
      "attribute_type",
    ],
    ["<!DOCTYPE r [<!ATTLIST r x CDATA #FIXED@'a'>]><r/>", "default_decl"],
    ["<!DOCTYPE r [<!ENTITY@e 'v'>]><r/>", "entity_decl"],
    ["<!DOCTYPE r [<!ENTITY@% e 'v'>]><r/>", "entity_decl"],
    ["<!DOCTYPE r [<!ENTITY %@e 'v'>]><r/>", "entity_decl"],
    ["<!DOCTYPE r [<!ENTITY e@'v'>]><r/>", "entity_decl"],
    ["<!DOCTYPE r [<!ENTITY e SYSTEM 'id'@NDATA n>]><r/>", "entity_decl"],
    ["<!DOCTYPE r [<!ENTITY e SYSTEM 'id' NDATA@n>]><r/>", "entity_decl"],
    ["<!DOCTYPE r [<!NOTATION@n PUBLIC 'p'>]><r/>", "notation_decl"],
    ["<!DOCTYPE r [<!NOTATION n PUBLIC@'p'>]><r/>", "notation_decl"],
    ["<!DOCTYPE r [<!NOTATION n PUBLIC 'p'@'s'>]><r/>", "external_id"],
    ["<!DOCTYPE r [<!NOTATION n SYSTEM@'s'>]><r/>", "external_id"],
  ]) {
    const startIndex = pattern.indexOf("@");
    checkEdits(pattern.replace("@", " "), [
      {
        startIndex,
        remove: " ",
        insert: "",
        issues: [
          [
            owner,
            "invalid_syntax",
            "missing_dtd_separator",
            startIndex,
            startIndex,
          ],
        ],
      },
      { startIndex, remove: "", insert: "\t", issues: [] },
    ]);
  }
});

test("Deleting and restoring a group separator keeps the items under the first written separator's group", () => {
  for (const [pattern, separator, owner] of [
    ["<!ELEMENT r (a @b|c)>", "|", "choice"],
    ["<!ELEMENT r (a* @(b|c))>", ",", "sequence"],
    ["<!ELEMENT r (#PCDATA @a|b)*>", "|", "mixed"],
    ["<!ATTLIST r x (a @b) #IMPLIED>", "|", "attribute_type"],
    ["<!ATTLIST r x NOTATION (n @m) #IMPLIED>", "|", "attribute_type"],
  ]) {
    const source = `<!DOCTYPE r [${pattern}]><r/>`;
    const startIndex = source.indexOf("@");
    checkEdits(source.replace("@", separator), [
      {
        startIndex,
        remove: separator,
        insert: "",
        issues: [
          [
            owner,
            "invalid_syntax",
            "missing_group_separator",
            startIndex,
            startIndex,
          ],
        ],
      },
      { startIndex, remove: "", insert: separator, issues: [] },
    ]);
  }
});

test("Removing quotes and then the system identifier keeps the following internal subset", () => {
  checkEdits("<!DOCTYPE r SYSTEM 'x'[<!ELEMENT r EMPTY>]><r/>", [
    {
      startIndex: 19,
      remove: "'x'",
      insert: "x",
      issues: [
        ["external_id", "invalid_syntax", "unquoted_system_literal", 19, 20],
      ],
    },
    {
      startIndex: 19,
      remove: "x",
      insert: "",
      issues: [
        ["external_id", "invalid_syntax", "missing_system_literal", 19, 19],
      ],
    },
    { startIndex: 19, remove: "", insert: "'x'", issues: [] },
  ]);
});

test("Typing brackets into an unquoted doctype identifier ends it only where the subset opens", () => {
  checkEdits("<!DOCTYPE r SYSTEM ab><r/>", [
    {
      startIndex: 20,
      remove: "",
      insert: "]",
      issues: [
        ["external_id", "invalid_syntax", "unquoted_system_literal", 19, 22],
      ],
    },
    {
      startIndex: 20,
      remove: "",
      insert: "[",
      issues: [
        ["external_id", "invalid_syntax", "unquoted_system_literal", 19, 20],
        ["doctype", "invalid_syntax", "unexpected_dtd_content", 22, 23],
      ],
    },
  ]);
});

test("Edits to a parameter entity opener and name leave its value and the next declaration intact", () => {
  checkEdits("<!DOCTYPE r [<!ENTITY % n 'v'><!ELEMENT r EMPTY>]><r/>", [
    {
      startIndex: 14,
      remove: "!",
      insert: "",
      issues: [["internal_subset", "invalid_syntax", "invalid_markup", 13, 29]],
    },
    { startIndex: 14, remove: "", insert: "!", issues: [] },
    {
      startIndex: 24,
      remove: "n ",
      insert: "",
      issues: [["entity_decl", "invalid_syntax", "missing_dtd_name", 24, 24]],
    },
    { startIndex: 24, remove: "", insert: "n ", issues: [] },
  ]);
});

test("Adding a system literal moves the reference after PUBLIC into the external identifier", () => {
  checkEdits("<!DOCTYPE r [<!NOTATION n PUBLIC 'p' ><!ELEMENT r ANY>]><r/>", [
    {
      startIndex: 32,
      remove: "",
      insert: "%",
      issues: [
        ["notation_decl", "invalid_syntax", "missing_dtd_separator", 32, 32],
        parameterReferenceIssue("notation_decl", 32, 33),
        [
          "parameter_entity_reference",
          "invalid_syntax",
          "missing_entity_name",
          33,
          33,
        ],
        [
          "parameter_entity_reference",
          "invalid_syntax",
          "missing_semicolon",
          33,
          33,
        ],
      ],
    },
    {
      startIndex: 32,
      remove: "%",
      insert: " %p;",
      issues: [parameterReferenceIssue("notation_decl", 33, 36)],
    },
    {
      startIndex: 40,
      remove: "",
      insert: " 's'",
      issues: [parameterReferenceIssue("external_id", 33, 36)],
    },
  ]);
});

test("A trailing hash stays separate from an item following a parameter reference", () => {
  for (const { source, startIndex, issues } of [
    {
      source: "<!DOCTYPE r [<!ENTITY e %p; 'v'><!ELEMENT r ANY>]><r/>",
      startIndex: 31,
      issues: [
        parameterReferenceIssue("entity_decl", 24, 27),
        ["entity_decl", "invalid_syntax", "unexpected_dtd_content", 31, 32],
      ],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT r %p; a><!ELEMENT r ANY>]><r/>",
      startIndex: 30,
      issues: [
        parameterReferenceIssue("element_decl", 25, 28),
        ["element_decl", "invalid_syntax", "invalid_content_spec", 29, 30],
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 30, 31],
      ],
    },
  ]) {
    checkEdits(source, [{ startIndex, remove: "", insert: "#", issues }]);
  }
});

test("Parameter references can precede the notation name or occupy both declaration items", () => {
  const reference = parameterReferenceIssue("notation_decl", 24, 27);
  checkEdits("<!DOCTYPE r [<!NOTATION n x#><!ELEMENT r ANY>]><r/>", [
    {
      startIndex: 24,
      remove: "",
      insert: "%p; ",
      issues: [
        reference,
        ["external_id", "invalid_syntax", "invalid_dtd_keyword", 30, 31],
        ["notation_decl", "invalid_syntax", "unexpected_dtd_content", 31, 32],
      ],
    },
    {
      startIndex: 28,
      remove: "n x#",
      insert: "%q;",
      issues: [reference, parameterReferenceIssue("notation_decl", 28, 31)],
    },
  ]);
});

test("Replacing an entity name with a reference keeps SYSTEM as the external identifier keyword", () => {
  const root = checkEdits(
    "<!DOCTYPE r [<!ENTITY e SYSTEM 's' ><!ELEMENT r ANY>]><r/>",
    [
      {
        startIndex: 22,
        remove: "e",
        insert: "%p;",
        issues: [parameterReferenceIssue("entity_decl", 22, 25)],
      },
    ],
  );
  assert.deepEqual(
    root
      .descendantsOfType(["system_literal", "entity_value"])
      .map((node) => [node.type, node.text]),
    [["system_literal", "'s'"]],
  );
});

test("Completing NDATA after a reference keeps the reference in the system identifier slot", () => {
  const reference = parameterReferenceIssue("external_id", 31, 34);
  checkEdits("<!DOCTYPE r [<!ENTITY e SYSTEM %p; 's'><!ELEMENT r ANY>]><r/>", [
    {
      startIndex: 35,
      remove: "'s'",
      insert: "N ",
      issues: [
        reference,
        ["entity_decl", "invalid_syntax", "invalid_dtd_keyword", 35, 36],
      ],
    },
    {
      startIndex: 36,
      remove: "",
      insert: "DATA",
      issues: [
        reference,
        ["entity_decl", "invalid_syntax", "missing_dtd_name", 41, 41],
      ],
    },
    { startIndex: 41, remove: "", insert: "n", issues: [reference] },
  ]);
});

test("NDATA in front of a name starts the clause after other edits behind the identifier keyword", () => {
  checkEdits("<!DOCTYPE r [<!ENTITY e SYSTEM NDATAxyz>]><r/>", [
    {
      startIndex: 39,
      remove: "",
      insert: " n",
      issues: [
        ["external_id", "invalid_syntax", "unquoted_system_literal", 31, 39],
        ["entity_decl", "invalid_syntax", "unexpected_dtd_content", 40, 41],
      ],
    },
    {
      startIndex: 36,
      remove: "xyz",
      insert: "",
      issues: [
        ["external_id", "invalid_syntax", "missing_system_literal", 31, 31],
      ],
    },
    {
      startIndex: 37,
      remove: "n",
      insert: "'n'",
      issues: [
        ["external_id", "invalid_syntax", "unquoted_system_literal", 31, 36],
        ["entity_decl", "invalid_syntax", "unexpected_dtd_content", 37, 40],
      ],
    },
    {
      startIndex: 24,
      remove: "SYSTEM",
      insert: "PUBLIC",
      issues: [
        ["external_id", "invalid_syntax", "unexpected_dtd_content", 31, 36],
        ["external_id", "invalid_syntax", "missing_system_literal", 40, 40],
      ],
    },
    {
      startIndex: 37,
      remove: "'n'",
      insert: "n",
      issues: [
        ["external_id", "invalid_syntax", "missing_pubid_literal", 31, 31],
        ["external_id", "invalid_syntax", "missing_system_literal", 31, 31],
      ],
    },
  ]);
});

test("Editing a public identifier splits and joins issues independently of a missing quote", () => {
  checkEdits('<!DOCTYPE r PUBLIC "ab" "s"><r/>', [
    {
      startIndex: 21,
      remove: "",
      insert: "&z日",
      issues: [
        ["pubid_literal", "invalid_syntax", "invalid_pubid_character", 21, 22],
        ["pubid_literal", "invalid_syntax", "invalid_pubid_character", 23, 24],
      ],
    },
    {
      startIndex: 22,
      remove: "z",
      insert: "",
      issues: [
        ["pubid_literal", "invalid_syntax", "invalid_pubid_character", 21, 23],
      ],
    },
    {
      startIndex: 23,
      remove: 'b" "s"><r/>',
      insert: "",
      issues: [
        ["pubid_literal", "invalid_syntax", "invalid_pubid_character", 21, 23],
        ["pubid_literal", "incomplete_syntax", "missing_literal_quote", 23, 23],
        ["external_id", "incomplete_syntax", "missing_system_literal", 23, 23],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 23, 23],
        ["document", "incomplete_syntax", "missing_root_element", 23, 23],
      ],
    },
    { startIndex: 21, remove: "&日", insert: 'b" "s"><r/>', issues: [] },
  ]);
});

test("Completing a DTD keyword at EOF or before a delimiter changes only the relevant issues", () => {
  checkEdits("<!DOCTYPE r [<!ELEMENT r EMPTY>]><r/>", [
    {
      startIndex: 28,
      remove: "TY>]><r/>",
      insert: "",
      issues: [
        ["element_decl", "incomplete_syntax", "invalid_dtd_keyword", 25, 28],
        ["element_decl", "incomplete_syntax", "missing_markup_close", 28, 28],
        [
          "internal_subset",
          "incomplete_syntax",
          "missing_subset_close",
          28,
          28,
        ],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 28, 28],
        ["document", "incomplete_syntax", "missing_root_element", 28, 28],
      ],
    },
    {
      startIndex: 28,
      remove: "",
      insert: ">]><r/>",
      issues: [
        ["element_decl", "invalid_syntax", "invalid_dtd_keyword", 25, 28],
      ],
    },
    {
      startIndex: 28,
      remove: "",
      insert: "ire",
      issues: [
        ["element_decl", "invalid_syntax", "invalid_content_spec", 25, 31],
      ],
    },
    { startIndex: 28, remove: "ire", insert: "TY", issues: [] },
  ]);
});

test("Appending after input damage at EOF completes the interrupted token", () => {
  const damage = (owner, start) => [
    owner,
    "invalid_syntax",
    "invalid_character",
    start,
    start + 1,
  ];
  for (const { source, edits } of [
    {
      source: "<abc></a\0",
      edits: [
        { insert: "bc>", issues: [damage("tag_name", 8)] },
        {
          remove: "bc",
          insert: "",
          issues: [
            ["element", "invalid_syntax", "unexpected_end_tag", 5, 10],
            damage("end_tag", 8),
            ["element", "incomplete_syntax", "missing_end_tag", 10, 10],
          ],
        },
      ],
    },
    {
      source: "<r x=\0",
      edits: [
        {
          insert: "/>",
          issues: [
            damage("attribute", 5),
            ["attribute", "invalid_syntax", "missing_attribute_value", 6, 6],
          ],
        },
        {
          insert: "1",
          issues: [
            ["attribute", "invalid_syntax", "unquoted_attribute_value", 5, 7],
            damage("unquoted_attribute_value", 5),
          ],
        },
        {
          remove: "1",
          insert: " '1'",
          issues: [damage("attribute", 5)],
        },
      ],
    },
    {
      source: "<!DOCTYPE r [<!E\0",
      edits: [
        {
          insert: "NT\0",
          issues: [
            [
              "internal_subset",
              "incomplete_syntax",
              "invalid_dtd_keyword",
              13,
              20,
            ],
            damage("invalid_dtd_keyword", 16),
            damage("invalid_dtd_keyword", 19),
            [
              "internal_subset",
              "incomplete_syntax",
              "missing_subset_close",
              20,
              20,
            ],
            ["doctype", "incomplete_syntax", "missing_doctype_close", 20, 20],
            ["document", "incomplete_syntax", "missing_root_element", 20, 20],
          ],
        },
        {
          at: 20,
          insert: "ITY e 'v'>]><r/>",
          issues: [damage("entity_decl", 16), damage("entity_decl", 19)],
        },
      ],
    },
    {
      source: "<!DOCTYPE r [<!ELEMENT r (#PCDATA|a)",
      edits: [
        {
          insert: "\0",
          issues: [
            ["mixed", "incomplete_syntax", "missing_mixed_star", 36, 36],
            damage("element_decl", 36),
            [
              "element_decl",
              "incomplete_syntax",
              "missing_markup_close",
              37,
              37,
            ],
            [
              "internal_subset",
              "incomplete_syntax",
              "missing_subset_close",
              37,
              37,
            ],
            ["doctype", "incomplete_syntax", "missing_doctype_close", 37, 37],
            ["document", "incomplete_syntax", "missing_root_element", 37, 37],
          ],
        },
        { at: 37, insert: "*>]><r/>", issues: [damage("mixed", 36)] },
      ],
    },
    {
      source: "<?xml version@",
      edits: [
        {
          insert: "='1.0'?><r/>",
          issues: [
            [
              "version_info",
              "invalid_syntax",
              "unexpected_declaration_content",
              13,
              14,
            ],
          ],
        },
      ],
    },
  ])
    checkEdits(
      source,
      edits.map(({ at = source.length, remove = "", insert, issues }) => ({
        startIndex: at,
        remove,
        insert,
        issues,
      })),
    );
});

test("Typing after a parameter reference turns a name at EOF into an attribute definition", () => {
  const reference = parameterReferenceIssue("attribute_definition", 33, 36);
  const open = (end) => [
    ["attlist_decl", "incomplete_syntax", "missing_markup_close", end, end],
    ["internal_subset", "incomplete_syntax", "missing_subset_close", end, end],
    ["doctype", "incomplete_syntax", "missing_doctype_close", end, end],
    ["document", "incomplete_syntax", "missing_root_element", end, end],
  ];
  const missing = (part, end) => [
    "attribute_definition",
    "incomplete_syntax",
    `missing_${part}`,
    end,
    end,
  ];
  checkEdits("<!DOCTYPE r [<!ATTLIST r a CDATA %p; ", [
    {
      startIndex: 37,
      remove: "",
      insert: "b",
      issues: [
        reference,
        missing("attribute_type", 38),
        missing("default_decl", 38),
        ...open(38),
      ],
    },
    {
      startIndex: 38,
      remove: "",
      insert: " ID",
      issues: [reference, missing("default_decl", 41), ...open(41)],
    },
    {
      startIndex: 41,
      remove: "",
      insert: " #IMPLIED>]><r/>",
      issues: [reference],
    },
  ]);
});

test("Edits after parameter references keep the roles of the other attribute list items", () => {
  const issue = (owner, reason, start, end) => [
    owner,
    "invalid_syntax",
    reason,
    start,
    end,
  ];
  checkEdits("<!DOCTYPE r [<!ATTLIST r a%p; %p;ID #IMPLIED@b (c)>]><r/>", [
    {
      startIndex: 47,
      remove: "(c)",
      insert: "@",
      issues: [
        issue("attribute_definition", "missing_dtd_separator", 26, 26),
        parameterReferenceIssue("attribute_definition", 26, 29),
        parameterReferenceIssue("attribute_definition", 30, 33),
        issue("attlist_decl", "unexpected_dtd_content", 44, 46),
        issue("attlist_decl", "unexpected_dtd_content", 47, 48),
      ],
    },
  ]);
  checkEdits("<!DOCTYPE r [<!ATTLIST r a %p; x@x x'v' %p;>]><r/>", [
    {
      startIndex: 36,
      remove: "",
      insert: " %p;",
      issues: [
        parameterReferenceIssue("attribute_definition", 27, 30),
        issue("default_decl", "invalid_dtd_keyword", 31, 32),
        issue("attlist_decl", "unexpected_dtd_content", 32, 33),
        issue("attribute_type", "invalid_dtd_keyword", 35, 36),
        parameterReferenceIssue("attribute_definition", 37, 40),
        parameterReferenceIssue("attlist_decl", 44, 47),
      ],
    },
  ]);
});

test("Editing the type of the next attribute moves a missing value behind the last stray word", () => {
  const value = "missing_default_value";
  const stray = "unexpected_dtd_content";
  const invalid = "invalid_syntax";
  const list = ["attlist_decl", invalid, stray, 41, 42];
  const word = ["default_decl", invalid, stray, 40, 41];
  checkEdits("<!DOCTYPE r [<!ATTLIST r a CDATA #FIXED x@b IM 'v'>]><r/>", [
    {
      startIndex: 45,
      remove: "M",
      insert: "D",
      issues: [word, ["default_decl", invalid, value, 41, 41], list],
    },
    {
      startIndex: 45,
      remove: "D",
      insert: "M",
      issues: [
        ["default_decl", invalid, stray, 40, 43],
        ["default_decl", invalid, stray, 44, 46],
      ],
    },
    {
      startIndex: 41,
      remove: "@",
      insert: " ",
      issues: [
        word,
        ["default_decl", invalid, stray, 42, 43],
        ["default_decl", invalid, stray, 44, 46],
      ],
    },
    {
      startIndex: 45,
      remove: "M",
      insert: "D",
      issues: [word, ["default_decl", invalid, value, 41, 41]],
    },
  ]);
});

test("Breaking the type in front of another type starts a new attribute after an earlier edit behind it", () => {
  checkEdits("<!DOCTYPE r [<!ATTLIST r x CDATA I>]><r/>", [
    {
      startIndex: 34,
      remove: "",
      insert: "D",
      issues: [
        ["default_decl", "invalid_syntax", "invalid_dtd_keyword", 33, 35],
      ],
    },
    {
      startIndex: 31,
      remove: "A",
      insert: "",
      issues: [
        [
          "attribute_definition",
          "invalid_syntax",
          "missing_attribute_type",
          26,
          26,
        ],
        [
          "attribute_definition",
          "invalid_syntax",
          "missing_default_decl",
          26,
          26,
        ],
        [
          "attribute_definition",
          "invalid_syntax",
          "missing_default_decl",
          34,
          34,
        ],
      ],
    },
  ]);
});

test("Items missing between a trailing colon and NUL stay in place after an edit of the next attribute", () => {
  const invalid = "invalid_syntax";
  checkEdits("<!DOCTYPE r [<!ATTLIST r a::\0 b ID#>]><r/>", [
    {
      startIndex: 34,
      remove: "#",
      insert: "@",
      issues: [
        ["attribute_name", invalid, "missing_local_name", 27, 27],
        ["attribute_name", invalid, "extra_colon", 27, 28],
        ["attribute_definition", invalid, "missing_attribute_type", 28, 28],
        ["attribute_definition", invalid, "missing_default_decl", 28, 28],
        ["attlist_decl", invalid, "invalid_character", 28, 29],
        ["attribute_definition", invalid, "unexpected_dtd_content", 34, 35],
        ["attribute_definition", invalid, "missing_default_decl", 35, 35],
      ],
    },
  ]);
});

test("Stray text after quoted text in an attribute list survives an edit behind it", () => {
  const issues = [
    parameterReferenceIssue("attlist_decl", 23, 26),
    ["attlist_decl", "invalid_syntax", "unexpected_dtd_content", 26, 29],
  ];
  checkEdits("<!DOCTYPE r [<!ATTLIST %p;'v'e#IMPLIED>]><r/>", [
    {
      startIndex: 38,
      remove: "",
      insert: " ",
      issues: [
        ...issues,
        ["attlist_decl", "invalid_syntax", "unexpected_dtd_content", 29, 38],
      ],
    },
    { startIndex: 30, remove: "", insert: " ID ", issues },
  ]);
});

test("The last fragment of a stray word starts the next item only when a space replaces the input damage", () => {
  const text = ["entity_decl", "invalid_syntax", "unexpected_dtd_content"];
  const content = [
    "xml_declaration",
    "invalid_syntax",
    "unexpected_declaration_content",
  ];
  checkEdits("<!DOCTYPE r [<!ENTITY e@bSYSTEM 's'>]><r/>", [
    {
      startIndex: 25,
      remove: "",
      insert: "\0",
      issues: [
        [...text, 23, 25],
        ["entity_decl", "invalid_syntax", "invalid_character", 25, 26],
        [...text, 26, 32],
      ],
    },
    { startIndex: 25, remove: "\0", insert: " ", issues: [[...text, 23, 25]] },
    { startIndex: 25, remove: " ", insert: "", issues: [[...text, 23, 31]] },
  ]);
  checkEdits("<?xml version='1.0' @xencoding?><r/>", [
    {
      startIndex: 22,
      remove: "",
      insert: "\0",
      issues: [
        [...content, 20, 22],
        ["xml_declaration", "invalid_syntax", "invalid_character", 22, 23],
        [...content, 23, 31],
      ],
    },
    {
      startIndex: 22,
      remove: "\0",
      insert: " ",
      issues: [
        [...content, 20, 22],
        [
          "encoding_decl",
          "invalid_syntax",
          "missing_declaration_equals",
          31,
          31,
        ],
      ],
    },
    { startIndex: 22, remove: " ", insert: "", issues: [[...content, 20, 30]] },
  ]);
});

test("Editing the final declaration fragment separates the notation name from invalid markup", () => {
  checkEdits("<!DOCTYPE r [<!NOTATIO\0N O SYSTEM 's'>]><r/>", [
    {
      startIndex: 24,
      remove: " ",
      insert: "",
      issues: [
        ["notation_decl", "invalid_syntax", "invalid_character", 22, 23],
        ["notation_decl", "invalid_syntax", "missing_dtd_separator", 24, 24],
      ],
    },
    {
      startIndex: 23,
      remove: "N",
      insert: "",
      issues: [
        ["internal_subset", "invalid_syntax", "invalid_markup", 13, 36],
        ["invalid_markup", "invalid_syntax", "invalid_character", 22, 23],
      ],
    },
    {
      startIndex: 23,
      remove: "",
      insert: "N ",
      issues: [
        ["notation_decl", "invalid_syntax", "invalid_character", 22, 23],
      ],
    },
    { startIndex: 22, remove: "\0", insert: "", issues: [] },
  ]);
});

test("A split keyword prefix can be completed at EOF or rejected before a literal", () => {
  const inside = [
    ["invalid_dtd_keyword", "invalid_syntax", "invalid_character", 13, 14],
    ["invalid_dtd_keyword", "invalid_syntax", "invalid_character", 15, 16],
  ];
  checkEdits("<!DOCTYPE r S\0Y\0S\0TEM 's'><r/>", [
    {
      startIndex: 18,
      remove: "TEM 's'><r/>",
      insert: "",
      issues: [
        ["external_id", "incomplete_syntax", "invalid_dtd_keyword", 12, 17],
        ...inside,
        ["doctype", "invalid_syntax", "invalid_character", 17, 18],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 18, 18],
        ["document", "incomplete_syntax", "missing_root_element", 18, 18],
      ],
    },
    {
      startIndex: 18,
      remove: "",
      insert: " 's'><r/>",
      issues: [
        ["external_id", "invalid_syntax", "invalid_dtd_keyword", 12, 17],
        ...inside,
        ["external_id", "invalid_syntax", "invalid_character", 17, 18],
      ],
    },
    {
      startIndex: 18,
      remove: "",
      insert: "TEM",
      issues: [
        ["external_id", "invalid_syntax", "invalid_character", 13, 14],
        ["external_id", "invalid_syntax", "invalid_character", 15, 16],
        ["external_id", "invalid_syntax", "invalid_character", 17, 18],
      ],
    },
  ]);
});

test("Repairing a DTD keyword keeps its following literals and names intact", () => {
  for (const [pattern, word, owner] of [
    ["<!DOCTYPE r @ 'p' 's'><r/>", "PUBLIC", "external_id"],
    ["<!DOCTYPE r [<!ENTITY e @ 's' NDATA n>]><r/>", "SYSTEM", "external_id"],
    ["<!DOCTYPE r [<!ENTITY e SYSTEM 's' @ n>]><r/>", "NDATA", "entity_decl"],
    ["<!DOCTYPE r [<!ELEMENT r (@|a)*>]><r/>", "#PCDATA", "mixed"],
    [
      "<!DOCTYPE r [<!ATTLIST r id @ #IMPLIED>]><r/>",
      "IDREF",
      "attribute_type",
    ],
    [
      "<!DOCTYPE r [<!ATTLIST r x @ (n|m) #REQUIRED>]><r/>",
      "NOTATION",
      "attribute_type",
    ],
    ["<!DOCTYPE r [<!ATTLIST r x CDATA @ 'v'>]><r/>", "#FIXED", "default_decl"],
  ]) {
    const start = pattern.indexOf("@");
    const startIndex = start + word.length - 1;
    const last = word.slice(-1);
    checkEdits(pattern.replace("@", word), [
      {
        startIndex,
        remove: last,
        insert: "",
        issues: [
          [owner, "invalid_syntax", "invalid_dtd_keyword", start, startIndex],
        ],
      },
      { startIndex, remove: "", insert: last, issues: [] },
    ]);
  }
});

test("Typing a name after a damaged keyword boundary moves the input issue into the word", () => {
  for (const [pattern, word, owner] of [
    ["<!DOCTYPE r @ 's'><r/>", "SYSTEM", "external_id"],
    ["<!DOCTYPE r [<!ATTLIST r x CDATA @ 'v'>]><r/>", "#FIXED", "default_decl"],
  ]) {
    const start = pattern.indexOf("@");
    const end = start + word.length;
    checkEdits(pattern.replace("@", word), [
      {
        startIndex: end,
        remove: " ",
        insert: "\0",
        issues: [[owner, "invalid_syntax", "invalid_character", end, end + 1]],
      },
      {
        startIndex: end + 1,
        remove: "",
        insert: "x ",
        issues: [
          [owner, "invalid_syntax", "invalid_dtd_keyword", start, end + 2],
          [
            "invalid_dtd_keyword",
            "invalid_syntax",
            "invalid_character",
            end,
            end + 1,
          ],
        ],
      },
      { startIndex: end, remove: "\0x", insert: "", issues: [] },
    ]);
  }
});

test("Typing a letter after a split attribute type extends the keyword", () => {
  checkEdits("<!DOCTYPE r [<!ATTLIST r x \0 ID\0ID>]><r/>", [
    {
      startIndex: 34,
      remove: "",
      insert: "x",
      issues: [
        ["attribute_definition", "invalid_syntax", "invalid_character", 27, 28],
        ["attribute_type", "invalid_syntax", "invalid_dtd_keyword", 29, 35],
        ["invalid_dtd_keyword", "invalid_syntax", "invalid_character", 31, 32],
        [
          "attribute_definition",
          "invalid_syntax",
          "missing_default_decl",
          35,
          35,
        ],
      ],
    },
  ]);
});

test("Changing the first separator reclassifies the group without moving its particles", () => {
  checkEdits("<!DOCTYPE r [<!ELEMENT r (a|b|c)>]><r/>", [
    {
      startIndex: 27,
      remove: "|",
      insert: ",",
      issues: [
        ["sequence", "invalid_syntax", "inconsistent_group_separator", 29, 30],
      ],
    },
    { startIndex: 29, remove: "|", insert: ",", issues: [] },
    {
      startIndex: 26,
      remove: "a,b,c",
      insert: "#PCDATA,c",
      issues: [
        ["mixed", "invalid_syntax", "invalid_mixed_separator", 33, 34],
        ["mixed", "invalid_syntax", "missing_mixed_star", 36, 36],
      ],
    },
    {
      startIndex: 36,
      remove: "",
      insert: "+",
      issues: [
        ["mixed", "invalid_syntax", "invalid_mixed_separator", 33, 34],
        ["mixed", "invalid_syntax", "invalid_mixed_quantifier", 36, 37],
      ],
    },
    { startIndex: 33, remove: ",c)+", insert: "|c)*", issues: [] },
  ]);
});

test("Changing a general entity into a parameter entity diagnoses the entire NDATA clause", () => {
  checkEdits("<!DOCTYPE r [<!ENTITY p SYSTEM 's' NDATA n>]><r/>", [
    {
      startIndex: 22,
      remove: "",
      insert: "% ",
      issues: [
        ["entity_decl", "invalid_syntax", "ndata_in_parameter_entity", 37, 44],
      ],
    },
    {
      startIndex: 26,
      remove: "SYSTEM ",
      insert: "",
      issues: [
        ["entity_decl", "invalid_syntax", "ndata_in_parameter_entity", 30, 37],
      ],
    },
    { startIndex: 29, remove: " NDATA n", insert: "", issues: [] },
    { startIndex: 22, remove: "% ", insert: "", issues: [] },
  ]);
});

test("Adding and removing the parameter marker moves notation issues between the NDATA clause and declaration", () => {
  const owner = "ndata_in_parameter_entity";
  for (const { clause, reason, start, end } of [
    { clause: "NDATA", reason: "missing_dtd_name", start: 40, end: 40 },
    { clause: "NDATAn", reason: "missing_dtd_separator", start: 40, end: 40 },
    {
      clause: "NDATA a:b",
      reason: "invalid_notation_name",
      start: 41,
      end: 44,
    },
  ]) {
    checkEdits(`<!DOCTYPE r [<!ENTITY p SYSTEM 's' ${clause}>]><r/>`, [
      {
        startIndex: 22,
        remove: "",
        insert: "% ",
        issues: [
          ["entity_decl", "invalid_syntax", owner, 37, 37 + clause.length],
          [owner, "invalid_syntax", reason, start + 2, end + 2],
        ],
      },
      {
        startIndex: 22,
        remove: "% ",
        insert: "",
        issues: [["entity_decl", "invalid_syntax", reason, start, end]],
      },
    ]);
  }
});

test("Editing the notation list changes whether #IMPLIED starts a default declaration", () => {
  checkEdits("<!DOCTYPE r [<!ATTLIST r a NOTATION (n) #IMPLIED>]><r/>", [
    {
      startIndex: 36,
      remove: "(n) ",
      insert: "",
      issues: [
        ["attribute_type", "invalid_syntax", "missing_notation_list", 35, 35],
      ],
    },
    {
      startIndex: 44,
      remove: "",
      insert: " (m) #REQUIRED",
      issues: [
        ["attribute_type", "invalid_syntax", "unexpected_dtd_content", 36, 44],
      ],
    },
    {
      startIndex: 36,
      remove: "#IMPLIED ",
      insert: "%p;",
      issues: [parameterReferenceIssue("attribute_type", 36, 39)],
    },
    { startIndex: 36, remove: "%p;", insert: "", issues: [] },
  ]);
});

test("Punctuation after NDATA stays separate from a missing or restored notation name", () => {
  const punctuation = [
    ["entity_decl", "invalid_syntax", "invalid_character", 40, 41],
    ["entity_decl", "invalid_syntax", "unexpected_dtd_content", 41, 42],
  ];
  checkEdits("<!DOCTYPE r [<!ENTITY e SYSTEM 's' NDATA n>]><r/>", [
    {
      startIndex: 40,
      remove: " n>]><r/>",
      insert: "\0#",
      issues: [
        ...punctuation,
        ["entity_decl", "incomplete_syntax", "missing_dtd_name", 42, 42],
        ["entity_decl", "incomplete_syntax", "missing_markup_close", 42, 42],
        [
          "internal_subset",
          "incomplete_syntax",
          "missing_subset_close",
          42,
          42,
        ],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 42, 42],
        ["document", "incomplete_syntax", "missing_root_element", 42, 42],
      ],
    },
    {
      startIndex: 42,
      remove: "",
      insert: ">]><r/>",
      issues: [
        ...punctuation,
        ["entity_decl", "invalid_syntax", "missing_dtd_name", 42, 42],
      ],
    },
    { startIndex: 42, remove: "", insert: "n", issues: punctuation },
    { startIndex: 40, remove: "\0#", insert: " ", issues: [] },
  ]);
});

test("Editing trailing entity text into an NDATA clause changes its diagnostics", () => {
  checkEdits("<!DOCTYPE r [<!ENTITY e SYSTEM 'id' NDATA n>]><r/>", [
    {
      startIndex: 35,
      remove: " NDATA n",
      insert: "Name",
      issues: [
        ["entity_decl", "invalid_syntax", "unexpected_dtd_content", 35, 39],
      ],
    },
    {
      startIndex: 35,
      remove: "Name",
      insert: "NDATAn",
      issues: [
        ["entity_decl", "invalid_syntax", "missing_dtd_separator", 35, 35],
        ["entity_decl", "invalid_syntax", "missing_dtd_separator", 40, 40],
      ],
    },
    { startIndex: 35, remove: "NDATAn", insert: " NDATA n", issues: [] },
  ]);
});

test("Editing a quantifier moves an input issue between the particle and the sequence", () => {
  checkEdits("<!DOCTYPE r [<!ELEMENT r (a+,b)>]><r/>", [
    {
      startIndex: 27,
      remove: "",
      insert: "\0",
      issues: [["particle", "invalid_syntax", "invalid_character", 27, 28]],
    },
    {
      startIndex: 28,
      remove: "+",
      insert: "",
      issues: [["sequence", "invalid_syntax", "invalid_character", 27, 28]],
    },
    { startIndex: 27, remove: "\0", insert: "", issues: [] },
  ]);
});

test("Repairing a split version keyword restores the declaration item", () => {
  checkEdits("<?xml version='1.0'?><r/>", [
    {
      startIndex: 9,
      remove: "",
      insert: "\0",
      issues: [["version_info", "invalid_syntax", "invalid_character", 9, 10]],
    },
    { startIndex: 9, remove: "\0", insert: "", issues: [] },
  ]);
});

test("An unmatched end name can still grow into an ancestor name at EOF", () => {
  const unfinished = (outcome, end) => [
    ["element", outcome, "unexpected_end_tag", 8, end],
    ["end_tag", "incomplete_syntax", "missing_tag_close", end, end],
    ["element", "incomplete_syntax", "missing_end_tag", end, end],
    ["element", "incomplete_syntax", "missing_end_tag", end, end],
  ];
  checkEdits("<abc><x></abc>", [
    {
      startIndex: 11,
      remove: "bc>",
      insert: "",
      issues: unfinished("incomplete_syntax", 11),
    },
    {
      startIndex: 1,
      remove: "a",
      insert: "A",
      issues: unfinished("invalid_syntax", 11),
    },
    {
      startIndex: 1,
      remove: "A",
      insert: "a",
      issues: unfinished("incomplete_syntax", 11),
    },
    {
      startIndex: 11,
      remove: "",
      insert: " ",
      issues: unfinished("invalid_syntax", 12),
    },
    {
      startIndex: 11,
      remove: " ",
      insert: "bc>",
      issues: [["element", "invalid_syntax", "missing_end_tag", 8, 8]],
    },
    { startIndex: 8, remove: "", insert: "</x>", issues: [] },
  ]);
});

test("Removing the inner end tag preserves the ancestor and repairing it clears the issue", () => {
  checkEdits("<a><b></b></a>", [
    {
      startIndex: 6,
      remove: "</b>",
      insert: "",
      issues: [["element", "invalid_syntax", "missing_end_tag", 6, 6]],
    },
    { startIndex: 6, remove: "", insert: "</b>", issues: [] },
  ]);
});
test("Changing the first attribute reclassifies an untouched later name", () => {
  checkEdits('<a x="1" x="2"/>', [
    { startIndex: 3, remove: "x", insert: "y", issues: [] },
    {
      startIndex: 3,
      remove: "y",
      insert: "x",
      issues: [["attribute", "invalid_syntax", "duplicate_attribute", 9, 10]],
    },
  ]);
});
test("Attribute matching follows case changes in the current tag only", () => {
  checkEdits('<a x="1" X="2"/>', [
    {
      startIndex: 9,
      remove: "X",
      insert: "x",
      issues: [["attribute", "invalid_syntax", "duplicate_attribute", 9, 10]],
    },
    { startIndex: 9, remove: "x", insert: "X", issues: [] },
  ]);
});
test("Removing and restoring a CDATA close changes the following end tag to text and back", () => {
  checkEdits("<a><![CDATA[x]]></a>", [
    {
      startIndex: 13,
      remove: "]]>",
      insert: "",
      issues: [
        ["cdata_section", "incomplete_syntax", "missing_cdata_close", 17, 17],
        ["element", "incomplete_syntax", "missing_end_tag", 17, 17],
      ],
    },
    { startIndex: 13, remove: "", insert: "]]>", issues: [] },
  ]);
});
test("Deleting the root promotes the next retained element", () => {
  checkEdits("<a/><b/>", [
    { startIndex: 0, remove: "<a/>", insert: "", issues: [] },
    {
      startIndex: 0,
      remove: "",
      insert: "<a/>",
      issues: [["document", "invalid_syntax", "multiple_root_elements", 4, 8]],
    },
  ]);
});
test("An open entity literal absorbs delimiters until repaired", () => {
  checkEdits('<!DOCTYPE a [<!ENTITY e "x>y">]><a>&e;</a>', [
    {
      startIndex: 28,
      remove: '"',
      insert: "",
      issues: [
        ["entity_value", "incomplete_syntax", "missing_literal_quote", 41, 41],
        ["entity_decl", "incomplete_syntax", "missing_markup_close", 41, 41],
        [
          "internal_subset",
          "incomplete_syntax",
          "missing_subset_close",
          41,
          41,
        ],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 41, 41],
        ["document", "incomplete_syntax", "missing_root_element", 41, 41],
      ],
    },
    { startIndex: 28, remove: "", insert: '"', issues: [] },
    {
      startIndex: 30,
      remove: "]",
      insert: "",
      issues: [
        ["internal_subset", "invalid_syntax", "missing_subset_close", 30, 30],
      ],
    },
    { startIndex: 30, remove: "", insert: "]", issues: [] },
  ]);
});
test("Changing document edges keeps unaffected references after CRLF and Unicode edits", () => {
  const declaration = '<?xml version="1.0"?>';
  const prefix = `${declaration}\r\n<a>𐐀&amp;`;
  checkEdits(`${prefix}<b/></a>`, [
    {
      startIndex: prefix.length + 3,
      remove: ">",
      insert: "",
      issues: [
        [
          "empty_element_tag",
          "invalid_syntax",
          "missing_tag_close",
          prefix.length + 3,
          prefix.length + 3,
        ],
      ],
    },
    { startIndex: prefix.length + 3, remove: "", insert: ">", issues: [] },
    {
      startIndex: declaration.length,
      remove: "\r\n",
      insert: "\n",
      issues: [],
    },
    { startIndex: 0, remove: "", insert: "\ufeff", issues: [] },
    { startIndex: 0, remove: "\ufeff", insert: "", issues: [] },
  ]);
});

test("Completing an XML declaration distinguishes prefixes and closed invalid values", () => {
  checkEdits("<?xml", [
    {
      startIndex: 5,
      remove: "",
      insert: " ",
      issues: [
        ["xml_declaration", "incomplete_syntax", "missing_version", 5, 5],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          6,
          6,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 6, 6],
      ],
    },
    {
      startIndex: 6,
      remove: "",
      insert: "version='1.",
      issues: [
        ["version_info", "incomplete_syntax", "invalid_version", 15, 17],
        [
          "version_info",
          "incomplete_syntax",
          "missing_declaration_quote",
          17,
          17,
        ],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          17,
          17,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 17, 17],
      ],
    },
    {
      startIndex: 17,
      remove: "",
      insert: "0' standalone='ye",
      issues: [
        ["standalone_decl", "incomplete_syntax", "invalid_standalone", 32, 34],
        [
          "standalone_decl",
          "incomplete_syntax",
          "missing_declaration_quote",
          34,
          34,
        ],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          34,
          34,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 34, 34],
      ],
    },
    {
      startIndex: 34,
      remove: "",
      insert: "'?><r/>",
      issues: [
        ["standalone_decl", "invalid_syntax", "invalid_standalone", 32, 34],
      ],
    },
    { startIndex: 34, remove: "", insert: "s", issues: [] },
    {
      startIndex: 18,
      remove: "",
      insert: "extra",
      issues: [["version_info", "invalid_syntax", "invalid_version", 15, 23]],
    },
    { startIndex: 18, remove: "extra", insert: "", issues: [] },
  ]);
});

test("Editing a processing target reclassifies its prefix without losing the data", () => {
  checkEdits("<a/>", [
    {
      startIndex: 4,
      remove: "",
      insert: "<?xMl",
      issues: [
        [
          "processing_instruction",
          "incomplete_syntax",
          "reserved_pi_target",
          6,
          9,
        ],
        [
          "processing_instruction",
          "incomplete_syntax",
          "missing_pi_close",
          9,
          9,
        ],
      ],
    },
    {
      startIndex: 9,
      remove: "",
      insert: ":test data?>",
      issues: [
        [
          "processing_instruction",
          "invalid_syntax",
          "invalid_pi_target",
          6,
          14,
        ],
      ],
    },
    { startIndex: 9, remove: ":", insert: "-", issues: [] },
  ]);
});

test("PI edits distinguish a missing separator from an unfinished closing delimiter", () => {
  const close = (at) => [
    ["processing_instruction", "invalid_syntax", "missing_pi_close", at, at],
  ];
  const separator = [
    ["processing_instruction", "invalid_syntax", "missing_pi_separator", 3, 3],
  ];
  checkEdits("<?p?><r/>", [
    { startIndex: 3, remove: "?", insert: "", issues: close(3) },
    { startIndex: 3, remove: ">", insert: "", issues: close(3) },
    { startIndex: 3, remove: "", insert: "?", issues: close(4) },
    { startIndex: 4, remove: "", insert: "x?>", issues: separator },
    { startIndex: 3, remove: "", insert: " ", issues: [] },
    { startIndex: 3, remove: " ?x", insert: "=1", issues: separator },
    { startIndex: 3, remove: "", insert: "\t", issues: [] },
    { startIndex: 3, remove: "\t=1", insert: "", issues: [] },
  ]);
});

test("A missing final angle bracket leaves the written delimiter available for repair", () => {
  for (const [prefix, owner, reason] of [
    ["<r/><!--x--", "comment", "missing_comment_close"],
    ["<r/><?p?", "processing_instruction", "missing_pi_close"],
    ["<r/><?p data?", "processing_instruction", "missing_pi_close"],
  ]) {
    const at = prefix.length;
    checkEdits(`${prefix}>`, [
      {
        startIndex: at,
        remove: ">",
        insert: "",
        issues: [[owner, "incomplete_syntax", reason, at, at]],
      },
      { startIndex: at, remove: "", insert: ">", issues: [] },
    ]);
  }
  checkEdits("<?xml version='1.0'?><r/>", [
    {
      startIndex: 20,
      remove: "><r/>",
      insert: "",
      issues: [
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          20,
          20,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 20, 20],
      ],
    },
    { startIndex: 20, remove: "", insert: "><r/>", issues: [] },
  ]);
});

test("A question mark before damaged input at EOF still starts the closing delimiter", () => {
  for (const [prefix, owner, reason, preceding] of [
    ["<?p?", "processing_instruction", "missing_pi_close", []],
    [
      "<?xml\0?",
      "xml_declaration",
      "missing_declaration_close",
      [
        ["xml_declaration", "invalid_syntax", "invalid_character", 5, 6],
        ["xml_declaration", "invalid_syntax", "missing_version", 6, 6],
      ],
    ],
  ]) {
    const at = prefix.length;
    const damage = [owner, "invalid_syntax", "invalid_character", at, at + 1];
    checkEdits(prefix, [
      {
        startIndex: at,
        remove: "",
        insert: "\0",
        issues: [
          ...preceding,
          damage,
          [owner, "incomplete_syntax", reason, at + 1, at + 1],
          [
            "document",
            "incomplete_syntax",
            "missing_root_element",
            at + 1,
            at + 1,
          ],
        ],
      },
      {
        startIndex: at + 1,
        remove: "",
        insert: "><r/>",
        issues: [...preceding, damage],
      },
    ]);
  }
});

test("Appending after a damaged closing delimiter at EOF turns its question mark into data", () => {
  const issues = (end) => [
    ["processing_instruction", "invalid_syntax", "invalid_character", 5, 6],
    [
      "processing_instruction",
      "incomplete_syntax",
      "missing_pi_close",
      end,
      end,
    ],
    ["document", "incomplete_syntax", "missing_root_element", end, end],
  ];
  const root = checkEdits("<? ?\0", [
    { startIndex: 2, remove: "", insert: "p", issues: issues(6) },
    { startIndex: 6, remove: "", insert: "x", issues: issues(7) },
  ]);
  assert.deepEqual(
    root.descendantsOfType("processing_data").map((node) => node.text),
    ["?", "x"],
  );
});

test("An extra hyphen leaves the following sibling outside the comment", () => {
  checkEdits("<r><!--x--><a/></r>", [
    {
      startIndex: 8,
      remove: "",
      insert: "-",
      issues: [["comment", "invalid_syntax", "double_hyphen_in_comment", 8, 9]],
    },
    { startIndex: 8, remove: "-", insert: "", issues: [] },
  ]);
});

test("Whitespace after an attribute name still allows assignment at EOF", () => {
  checkEdits("<r x = '1'/>", [
    {
      startIndex: 5,
      remove: "= '1'/>",
      insert: "",
      issues: [
        ["attribute", "incomplete_syntax", "missing_assignment", 4, 4],
        ["start_tag", "incomplete_syntax", "missing_tag_close", 5, 5],
      ],
    },
    {
      startIndex: 5,
      remove: "",
      insert: "/>",
      issues: [["attribute", "invalid_syntax", "missing_assignment", 4, 4]],
    },
    { startIndex: 5, remove: "", insert: "= '1'", issues: [] },
  ]);
});

test("A missing version stays after input damage as encoding is typed", () => {
  const damage = [
    "xml_declaration",
    "invalid_syntax",
    "invalid_character",
    6,
    7,
  ];
  const missing = [
    "xml_declaration",
    "invalid_syntax",
    "missing_version",
    7,
    7,
  ];
  checkEdits("<?xml ", [
    {
      startIndex: 6,
      remove: "",
      insert: "\0",
      issues: [
        damage,
        ["xml_declaration", "incomplete_syntax", "missing_version", 7, 7],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          7,
          7,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 7, 7],
      ],
    },
    {
      startIndex: 7,
      remove: "",
      insert: " e",
      issues: [
        damage,
        missing,
        [
          "encoding_decl",
          "incomplete_syntax",
          "invalid_declaration_keyword",
          8,
          9,
        ],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          9,
          9,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 9, 9],
      ],
    },
    {
      startIndex: 9,
      remove: "",
      insert: "ncoding='u'?><r/>",
      issues: [damage, missing],
    },
    { startIndex: 7, remove: "", insert: "version='1.0'", issues: [damage] },
    { startIndex: 6, remove: "\0", insert: "", issues: [] },
  ]);
});

test("Extending or misspelling version preserves one unknown item until repaired", () => {
  checkEdits("<?xml version='1.0'?><r/>", [
    {
      startIndex: 13,
      remove: "",
      insert: "x",
      issues: [
        [
          "xml_declaration",
          "invalid_syntax",
          "unknown_declaration_item",
          6,
          20,
        ],
        ["xml_declaration", "invalid_syntax", "missing_version", 20, 20],
      ],
    },
    {
      startIndex: 7,
      remove: "ersion",
      insert: "",
      issues: [
        [
          "xml_declaration",
          "invalid_syntax",
          "unknown_declaration_item",
          6,
          14,
        ],
        ["xml_declaration", "invalid_syntax", "missing_version", 14, 14],
      ],
    },
    { startIndex: 7, remove: "x", insert: "ersion", issues: [] },
  ]);
});

test("A value typed behind a mistyped equals sign belongs to the declaration item", () => {
  const equals = [
    "version_info",
    "invalid_syntax",
    "missing_declaration_equals",
  ];
  const content = ["invalid_syntax", "unexpected_declaration_content"];
  checkEdits("<?xml version+?><r/>", [
    {
      startIndex: 14,
      remove: "",
      insert: "'1.0'",
      issues: [
        ["version_info", ...content, 13, 14],
        [...equals, 14, 14],
      ],
    },
    {
      startIndex: 14,
      remove: "'1.0'",
      insert: "@",
      issues: [
        [...equals, 13, 13],
        ["xml_declaration", ...content, 13, 15],
      ],
    },
    { startIndex: 13, remove: "+@", insert: "='1.0'", issues: [] },
  ]);
});

test("A stray quote after xml opens a declaration while a longer target keeps a PI", () => {
  checkEdits("<?xmlx?><r/>", [
    {
      startIndex: 5,
      remove: "x?><r/>",
      insert: '"',
      issues: [
        [
          "xml_declaration",
          "invalid_syntax",
          "unexpected_declaration_content",
          5,
          6,
        ],
        ["xml_declaration", "incomplete_syntax", "missing_version", 6, 6],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          6,
          6,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 6, 6],
      ],
    },
    { startIndex: 5, remove: '"', insert: " version='1.0'?><r/>", issues: [] },
    {
      startIndex: 19,
      remove: "",
      insert: "?x",
      issues: [
        [
          "xml_declaration",
          "invalid_syntax",
          "unexpected_declaration_content",
          19,
          21,
        ],
      ],
    },
    { startIndex: 19, remove: "?x", insert: "", issues: [] },
    { startIndex: 5, remove: "", insert: "-stylesheet", issues: [] },
  ]);
});

test("Replacing a literal with a reference keeps a cut keyword between references as the notation name", () => {
  checkEdits("<!DOCTYPE r [<!NOTATION%p;PUB%p;'v'>#>]><r/>", [
    {
      startIndex: 32,
      remove: "'v'",
      insert: "%p;",
      issues: [
        ["notation_decl", "invalid_syntax", "missing_dtd_separator", 23, 23],
        [
          "notation_decl",
          "invalid_syntax",
          "parameter_reference_in_declaration",
          23,
          26,
        ],
        ["notation_decl", "invalid_syntax", "missing_dtd_separator", 29, 29],
        [
          "notation_decl",
          "invalid_syntax",
          "parameter_reference_in_declaration",
          29,
          32,
        ],
        [
          "notation_decl",
          "invalid_syntax",
          "parameter_reference_in_declaration",
          32,
          35,
        ],
        ["internal_subset", "invalid_syntax", "unexpected_dtd_content", 36, 37],
        ["internal_subset", "invalid_syntax", "missing_subset_close", 37, 37],
        ["document", "invalid_syntax", "text_outside_root", 38, 40],
      ],
    },
  ]);
});

test("Separating a word from a damaged hash after another edit makes the hash stray", () => {
  checkEdits("<!DOCTYPE r [<!ELEMENT e@#\0\0a >]><r/>", [
    {
      startIndex: 30,
      remove: "",
      insert: ",",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 24, 25],
        ["element_decl", "invalid_syntax", "invalid_dtd_keyword", 25, 29],
        ["invalid_dtd_keyword", "invalid_syntax", "invalid_character", 26, 28],
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 30, 31],
      ],
    },
    {
      startIndex: 28,
      remove: "",
      insert: " ",
      issues: [
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 24, 26],
        ["element_decl", "invalid_syntax", "invalid_character", 26, 28],
        ["element_decl", "invalid_syntax", "invalid_content_spec", 29, 30],
        ["element_decl", "invalid_syntax", "unexpected_dtd_content", 31, 32],
      ],
    },
  ]);
});

test("Appending after a damaged closing delimiter at EOF turns its question mark into value text", () => {
  checkEdits("<?xml version=?\0", [
    {
      startIndex: 13,
      remove: "",
      insert: " ",
      issues: [
        ["version_info", "invalid_syntax", "missing_declaration_value", 15, 15],
        ["xml_declaration", "invalid_syntax", "invalid_character", 16, 17],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          17,
          17,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 17, 17],
      ],
    },
    {
      startIndex: 17,
      remove: "",
      insert: "x",
      issues: [
        [
          "version_info",
          "invalid_syntax",
          "unexpected_declaration_content",
          15,
          16,
        ],
        [
          "version_info",
          "invalid_syntax",
          "unquoted_declaration_value",
          16,
          18,
        ],
        [
          "unquoted_declaration_value",
          "invalid_syntax",
          "invalid_character",
          16,
          17,
        ],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          18,
          18,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 18, 18],
      ],
    },
  ]);
});

test("An unfinished XML declaration keyword becomes invalid only at a boundary", () => {
  checkEdits("<?xml version='1.0'?><r/>", [
    {
      startIndex: 8,
      remove: "rsion='1.0'?><r/>",
      insert: "",
      issues: [
        [
          "version_info",
          "incomplete_syntax",
          "invalid_declaration_keyword",
          6,
          8,
        ],
        [
          "xml_declaration",
          "incomplete_syntax",
          "missing_declaration_close",
          8,
          8,
        ],
        ["document", "incomplete_syntax", "missing_root_element", 8, 8],
      ],
    },
    {
      startIndex: 8,
      remove: "",
      insert: "='1.0'?><r/>",
      issues: [
        ["version_info", "invalid_syntax", "invalid_declaration_keyword", 6, 8],
      ],
    },
    { startIndex: 8, remove: "", insert: "rsion", issues: [] },
    {
      startIndex: 19,
      remove: "?",
      insert: "",
      issues: [
        [
          "xml_declaration",
          "invalid_syntax",
          "missing_declaration_close",
          19,
          19,
        ],
      ],
    },
    { startIndex: 19, remove: "", insert: "?", issues: [] },
  ]);
});

test("Closing and repairing a partial DTD group changes missing items at the same position", () => {
  const prefix = "<!DOCTYPE r [<!ELEMENT r (a,";
  checkEdits(`${prefix}b)>]><r/>`, [
    {
      startIndex: 28,
      remove: "b)>]><r/>",
      insert: "",
      issues: [
        ["sequence", "incomplete_syntax", "missing_group_item", 28, 28],
        ["sequence", "incomplete_syntax", "missing_group_close", 28, 28],
        ["element_decl", "incomplete_syntax", "missing_markup_close", 28, 28],
        [
          "internal_subset",
          "incomplete_syntax",
          "missing_subset_close",
          28,
          28,
        ],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 28, 28],
        ["document", "incomplete_syntax", "missing_root_element", 28, 28],
      ],
    },
    {
      startIndex: 28,
      remove: "",
      insert: ")>]><r/>",
      issues: [["sequence", "invalid_syntax", "missing_group_item", 28, 28]],
    },
    { startIndex: 28, remove: "", insert: "b", issues: [] },
  ]);
  checkEdits("<!DOCTYPE r [<!ELEMENT r (#PCDATA|b)*>]><r/>", [
    {
      startIndex: 34,
      remove: "b)*>]><r/>",
      insert: "",
      issues: [
        ["mixed", "incomplete_syntax", "missing_group_item", 34, 34],
        ["mixed", "incomplete_syntax", "missing_group_close", 34, 34],
        ["mixed", "incomplete_syntax", "missing_mixed_star", 34, 34],
        ["element_decl", "incomplete_syntax", "missing_markup_close", 34, 34],
        [
          "internal_subset",
          "incomplete_syntax",
          "missing_subset_close",
          34,
          34,
        ],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 34, 34],
        ["document", "incomplete_syntax", "missing_root_element", 34, 34],
      ],
    },
    {
      startIndex: 34,
      remove: "",
      insert: "b)",
      issues: [
        ["mixed", "incomplete_syntax", "missing_mixed_star", 36, 36],
        ["element_decl", "incomplete_syntax", "missing_markup_close", 36, 36],
        [
          "internal_subset",
          "incomplete_syntax",
          "missing_subset_close",
          36,
          36,
        ],
        ["doctype", "incomplete_syntax", "missing_doctype_close", 36, 36],
        ["document", "incomplete_syntax", "missing_root_element", 36, 36],
      ],
    },
    { startIndex: 36, remove: "", insert: "*>]><r/>", issues: [] },
  ]);
});

test("A parse resumed after any cancellation gives the tree of an uninterrupted parse", () => {
  const parser = createParser();
  for (const { prefix, unit, suffix } of [
    { prefix: "<r>", unit: "a\0", suffix: "</r>" },
    { prefix: "<r><![CDATA[", unit: "a\0", suffix: "]]></r>" },
    { prefix: "<?p ", unit: "a\0", suffix: "?><r/>" },
    { prefix: "<r a='", unit: "a\0", suffix: "'/>" },
    { prefix: "<!DOCTYPE r [", unit: "<!ELEMENT a ANY>\0", suffix: "]><r/>" },
    { prefix: "<!DOCTYPE r [<!ENTITY e '", unit: "a\0", suffix: "'>]><r/>" },
  ]) {
    for (let units = 20; units < 30; units++) {
      for (let comments = 0; comments < 10; comments++) {
        const source =
          prefix + unit.repeat(units) + suffix + "<!---->".repeat(comments);
        let calls = 0;
        const progressCallback = () => ++calls === 0;
        const expected = parser
          .parse(source, null, { progressCallback })
          .rootNode.toString();
        const steps = calls;
        for (let stop = 1; stop <= steps; stop++) {
          calls = -stop;
          assert.equal(parser.parse(source, null, { progressCallback }), null);
          assert.equal(
            parser.parse(source).rootNode.toString(),
            expected,
            `${JSON.stringify(source)} cancelled at ${stop}`,
          );
        }
      }
    }
  }
});
