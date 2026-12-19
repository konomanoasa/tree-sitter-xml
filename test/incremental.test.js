import assert from "node:assert/strict";
import { test } from "node:test";
import xml from "@konomanoasa/tree-sitter-xml";
import Parser from "tree-sitter";

function snapshot(node) {
  const result = [
    node.type,
    node.isNamed,
    node.startIndex,
    node.endIndex,
    node.startPosition,
    node.endPosition,
  ];
  if (!node.childCount) return [...result, node.text];
  return [
    ...result,
    ...node.children.map((child, index) => [
      node.fieldNameForChild(index),
      snapshot(child),
    ]),
  ];
}

function position(text, index) {
  const lines = text.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

function checkEdits(source, edits) {
  const parser = new Parser();
  parser.setLanguage(xml);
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
      startPosition: position(source, startIndex),
      oldEndPosition: position(source, oldEndIndex),
      newEndPosition: position(after, newEndIndex),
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
}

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

test("Closing and repairing a partial DTD sequence changes missing items at the same position", () => {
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
});
