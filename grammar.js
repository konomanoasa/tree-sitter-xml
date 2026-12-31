const missingParts = [
  "tag_name",
  "tag_close",
  "local_name",
  "assignment",
  "attribute_value",
  "entity_name",
  "reference_digits",
  "semicolon",
  "pi_target",
  "pi_close",
  "version",
  "declaration_close",
  "doctype_close",
  "subset_close",
  "markup_close",
  "group_item",
  "mixed_star",
  "doctype_name",
  "dtd_name",
  "content_spec",
  "entity_definition",
  "external_id",
  "attribute_type",
  "default_decl",
  "notation_list",
  "default_value",
  "system_literal",
  "pubid_literal",
  "group_close",
];
// The scanner treats keys through notation_name as declaration names.
const requiredItems = {
  doctype_name: ["doctype_name", "unquoted", "separator"],
  element_name: ["dtd_name", "unquoted", "separator"],
  entity_name: ["dtd_name", "dtd", "separator"],
  notation_name: ["dtd_name", "unquoted", "separator"],
  content_spec: ["content_spec", "unquoted", "stray"],
  external_id: ["external_id", "unquoted", "stray"],
  entity_definition: ["entity_definition", "dtd", "stray"],
  notation: ["dtd_name", "dtd", "separator"],
  list: ["notation_list", "dtd", "separator"],
  value: ["default_value", "dtd", "separator"],
  literal: ["pubid_literal", "dtd", "separator"],
  public_id: ["pubid_literal", "dtd", "separator"],
  system_id: ["system_literal", "system", "separator"],
  attribute_type: ["attribute_type", "dtd", "stray"],
  default_decl: ["default_decl", "dtd", "separator"],
};
const attributeTypes = [
  "CDATA",
  "ID",
  "IDREF",
  "IDREFS",
  "ENTITY",
  "ENTITIES",
  "NMTOKEN",
  "NMTOKENS",
];
const dtdMarkup = ["ELEMENT", "ATTLIST", "ENTITY", "NOTATION"];
const dtdKeywords = {
  content: ["EMPTY", "ANY"],
  mixed: ["#PCDATA"],
  system: ["SYSTEM"],
  public: ["PUBLIC"],
  ndata: ["NDATA"],
  type: [...attributeTypes, "NOTATION"],
  default: ["#REQUIRED", "#IMPLIED", "#FIXED"],
};
const followedByName = new Set(["NDATA", "#REQUIRED", "#IMPLIED"]);
const nameChars =
  "a-zA-Z0-9_.:\\u00b7\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u037d\\u037f-\\u1fff" +
  "\\u200c\\u200d\\u203f\\u2040\\u2070-\\u218f\\u2c00-\\u2fef\\u3001-\\ud7ff" +
  "\\uf900-\\ufdcf\\ufdf0-\\ufffd\\u{10000}-\\u{effff}-";
const nameRun = new RegExp(`[${nameChars}]+`, "u");

function keyword($, word) {
  return $[`_word_${word}`];
}

function boundedKeyword($, word) {
  return seq($[`_bounded_${word}`], $._dtd_keyword_end);
}

function keywordSpelling($, word, whole, beforeName = false) {
  const forms = [whole];
  for (let i = 1; i < word.length; i++) {
    const rest = word.slice(i);
    forms.push(
      seq(
        $[`_prefix_${word.slice(0, i)}`],
        $._dtd_keyword_damage,
        $._damage,
        alias(beforeName ? token(prec(1, rest)) : rest, $.keyword_fragment),
      ),
    );
  }
  return choice(...forms);
}

function keywordRules() {
  const beforeName = ["DOCTYPE", ...dtdMarkup, ...followedByName];
  const keywords = ["xml", "version", "encoding", "standalone", ...beforeName];
  const bounded = Object.values(dtdKeywords)
    .flat()
    .filter((word) => !followedByName.has(word));
  const prefixes = new Set([
    ...keywordPrefixes([...keywords, ...bounded]),
    ...bounded,
  ]);
  return Object.fromEntries([
    ...keywords.map((word) => [
      `_word_${word}`,
      ($) => keywordSpelling($, word, word, beforeName.includes(word)),
    ]),
    ...bounded.map((word) => [
      `_bounded_${word}`,
      ($) =>
        keywordSpelling(
          $,
          word,
          dtdKeywords.content.includes(word) ? field("content", word) : word,
        ),
    ]),
    ...Array.from(prefixes, (word) => [
      `_prefix_${word}`,
      ($) => keywordSpelling($, word, alias(word, $.keyword_fragment)),
    ]),
  ]);
}

function keywordPrefixes(words) {
  const prefixes = new Set();
  for (const word of words) {
    for (let i = 1; i < word.length; i++) {
      const prefix = word.slice(0, i);
      if (!words.includes(prefix)) prefixes.add(prefix);
    }
  }
  return Array.from(prefixes);
}

function badWord($) {
  return choice(
    alias(nameRun, $.keyword_fragment),
    alias($._supplementary_word, $.keyword_fragment),
  );
}

function partialKeyword($, words) {
  return choice(...keywordPrefixes(words).map((word) => $[`_prefix_${word}`]));
}

function dividedWord($, words) {
  const bounded = words.filter((word) => !followedByName.has(word));
  return seq(
    choice(
      partialKeyword($, words),
      ...bounded.map((word) => $[`_prefix_${word}`]),
    ),
    $._extra_keyword_text,
  );
}

function wrongWord($, key, ...families) {
  return choice(
    issue($, key),
    ...families.map((family) => issue($, `dtd_${family}_divided`)),
  );
}

function dtdKeywordIssue($, key, prefix = `dtd_${key}_prefix`) {
  return choice(issue($, prefix), issue($, `dtd_${key}_invalid`));
}

function atEof($) {
  return $._at_eof;
}

function measuredText($) {
  return $._measured_text;
}

const problems = {
  ...Object.fromEntries(
    missingParts.flatMap((part) => [
      [`no_${part}`, ["invalid_syntax", `missing_${part}`]],
      [`eof_${part}`, ["incomplete_syntax", `missing_${part}`, atEof]],
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(dtdKeywords).flatMap(([key, words]) => [
      [
        `dtd_${key}_prefix`,
        [
          "incomplete_syntax",
          "invalid_dtd_keyword",
          ($) => seq(partialKeyword($, words), $._at_eof),
        ],
      ],
      [
        `dtd_${key}_invalid`,
        [
          "invalid_syntax",
          "invalid_dtd_keyword",
          ($) => seq(partialKeyword($, words), $._dtd_keyword_end),
        ],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ["content", "mixed", "system", "public", "type", "default"].map((key) => [
      `dtd_${key}_divided`,
      [
        "invalid_syntax",
        "invalid_dtd_keyword",
        ($) => dividedWord($, dtdKeywords[key]),
      ],
    ]),
  ),
  bad_dtd_word: [
    "invalid_syntax",
    "invalid_dtd_keyword",
    ($) => seq(badWord($), $._bad_word_rest),
  ],
  bad_dtd_hash: [
    "invalid_syntax",
    "invalid_dtd_keyword",
    ($) =>
      seq(
        choice(
          alias(token(seq("#", optional(nameRun))), $.keyword_fragment),
          alias($._supplementary_hash, $.keyword_fragment),
        ),
        $._bad_word_rest,
      ),
  ],
  bare_content: [
    "invalid_syntax",
    "invalid_content_spec",
    ($) => seq($._content_name, $.tag_name),
  ],
  dtd_markup_prefix: [
    "incomplete_syntax",
    "invalid_dtd_keyword",
    ($) =>
      choice(
        seq("<", optional($._damage), $._at_eof),
        seq(
          $._markup_open,
          optional(seq($._comment_start, "-", optional($._damage))),
          $._at_eof,
        ),
        prec.right(
          seq(
            $._markup_open,
            partialKeyword($, dtdMarkup),
            $._at_eof,
            optional($._damage),
          ),
        ),
      ),
  ],
  unknown_dtd_markup: [
    "invalid_syntax",
    "invalid_markup",
    ($) =>
      unknownMarkup(
        $,
        choice(
          seq($._markup_open, choice("-", $._unknown_dtd_markup)),
          seq("<", optional($._damage), $._bad_dtd_open),
        ),
        $._dtd_markup_rest,
        $._dtd_markup_literal,
      ),
  ],
  sequence_bar: ["invalid_syntax", "inconsistent_group_separator", () => "|"],
  choice_comma: ["invalid_syntax", "inconsistent_group_separator", () => ","],
  misplaced_pcdata_prefix: [
    "invalid_syntax",
    "invalid_dtd_keyword",
    ($) => seq(partialKeyword($, dtdKeywords.mixed), $._at_eof),
  ],
  misplaced_ndata_prefix: [
    "invalid_syntax",
    "invalid_dtd_keyword",
    ($) => seq(partialKeyword($, dtdKeywords.ndata), $._at_eof),
  ],
  misplaced_pcdata: [
    "invalid_syntax",
    "misplaced_pcdata",
    ($) => boundedKeyword($, "#PCDATA"),
  ],
  mixed_comma: ["invalid_syntax", "invalid_mixed_separator", () => ","],
  mixed_quantifier: [
    "invalid_syntax",
    "invalid_mixed_quantifier",
    () => choice("+", "?"),
  ],
  no_type_before_default: ["invalid_syntax", "missing_attribute_type"],
  no_list_before_default: ["invalid_syntax", "missing_notation_list"],
  no_default_before_definition: ["invalid_syntax", "missing_default_decl"],
  ...Object.fromEntries(
    ["dtd_gap", "attdef_gap"].flatMap((gap) => [
      [gap, ["invalid_syntax", "missing_dtd_separator"]],
      [`open_${gap}`, ["incomplete_syntax", "missing_dtd_separator"]],
    ]),
  ),
  ndata_gap: ["invalid_syntax", "missing_dtd_separator"],
  operand_gap: ["invalid_syntax", "missing_dtd_separator"],
  group_gap: ["invalid_syntax", "missing_group_separator"],
  mixed_gap: ["invalid_syntax", "missing_group_separator"],
  list_gap: ["invalid_syntax", "missing_group_separator"],
  no_name_before_value: ["invalid_syntax", "missing_dtd_name"],
  no_name_before_model: ["invalid_syntax", "missing_dtd_name"],
  no_definition_before_ndata: ["invalid_syntax", "missing_entity_definition"],
  no_pubid_before_ndata: ["invalid_syntax", "missing_pubid_literal"],
  no_system_before_ndata: ["invalid_syntax", "missing_system_literal"],
  bare_system: [
    "invalid_syntax",
    "unquoted_system_literal",
    ($) => {
      const text = alias($._system_text, $.literal_text);
      return prec.right(
        seq(
          $._system_text_start,
          text,
          repeat(choice(text, ...inputProblems($))),
        ),
      );
    },
  ],
  subset_content: ["invalid_syntax", "unexpected_dtd_content"],
  dtd_text: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => prec.right(repeat1($._dtd_char)),
  ],
  dtd_brackets: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => prec.right(repeat1($._dtd_bracket)),
  ],
  last_dtd_text: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => seq(repeat($._dtd_char), $._last_word_start, $._measured_text),
  ],
  attlist_text: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => prec.right(repeat1(choice($._dtd_char, $._stray_hash_start))),
  ],
  dtd_quote: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) =>
      choice(
        $._stray_dtd_quote,
        literal($, $._system_double, $._system_single),
      ),
  ],
  dtd_suffix: ["invalid_syntax", "unexpected_dtd_content", measuredText],
  decl_no_assignment: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_equals: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_value: ["invalid_syntax", "missing_declaration_value"],
  decl_no_quote: ["invalid_syntax", "missing_declaration_quote"],
  decl_gap: ["invalid_syntax", "missing_declaration_separator"],
  decl_punctuation: ["invalid_syntax", "unexpected_declaration_content"],
  decl_content: [
    "invalid_syntax",
    "unexpected_declaration_content",
    measuredText,
  ],
  decl_unknown_item: [
    "invalid_syntax",
    "unknown_declaration_item",
    ($) =>
      seq(
        repeat(seq(alias($._split_name, $.keyword_fragment), $._damage)),
        choice(
          alias($._decl_unknown_bare, $.keyword_fragment),
          seq(
            alias($._decl_unknown, $.keyword_fragment),
            optional($._layout),
            $._decl_assignment,
            $._unknown_value,
          ),
        ),
      ),
  ],
  decl_bare: [
    "invalid_syntax",
    "unquoted_declaration_value",
    ($) => {
      const fragment = alias($._decl_bare, $.declaration_fragment);
      const damage = choice(...inputProblems($));
      return prec.right(
        choice(
          $._decl_bare,
          seq(
            choice(seq(fragment, damage), seq($._damage, fragment)),
            repeat(choice(fragment, damage)),
          ),
        ),
      );
    },
  ],
  ...Object.fromEntries(
    ["version", "encoding", "standalone"].flatMap((item) => [
      [
        `bad_${item}_keyword`,
        [
          "invalid_syntax",
          "invalid_declaration_keyword",
          ($) =>
            choice(
              $[`_bad_${item}_keyword`],
              seq(partialKeyword($, [item]), $._dtd_keyword_end),
            ),
        ],
      ],
      [
        `short_${item}`,
        [
          "incomplete_syntax",
          "invalid_declaration_keyword",
          ($) =>
            choice(
              $[`_short_${item}`],
              seq(partialKeyword($, [item]), $._at_eof),
            ),
        ],
      ],
    ]),
  ),
  decl_equals_eof: ["incomplete_syntax", "missing_declaration_equals", atEof],
  decl_value_eof: ["incomplete_syntax", "missing_declaration_value", atEof],
  empty_decl_value: ["invalid_syntax", "missing_declaration_value"],
  decl_quote_eof: ["incomplete_syntax", "missing_declaration_quote", atEof],
  decl_open_quote: ["incomplete_syntax", "missing_declaration_quote"],
  no_attr_name: ["invalid_syntax", "missing_attribute_name"],
  tag_content: ["invalid_syntax", "unexpected_tag_content"],
  empty_close_content: [
    "invalid_syntax",
    "unexpected_empty_close_content",
    ($) => $._close_content,
  ],
  end_tag_content: [
    "invalid_syntax",
    "unexpected_end_tag_content",
    ($) => $._close_content,
  ],
  slash_space: ["invalid_syntax", "space_in_empty_close"],
  unknown_markup: [
    "invalid_syntax",
    "invalid_markup",
    ($) =>
      unknownMarkup(
        $,
        seq($._unknown_markup, "<", optional($._damage), "!"),
        $._markup_rest,
      ),
  ],
  markup_prefix: [
    "incomplete_syntax",
    "invalid_markup",
    ($) =>
      seq(
        $._markup_prefix,
        $._markup_open,
        optional(seq("-", optional($._damage))),
        $._at_eof,
      ),
  ],
  doctype_prefix: ["incomplete_syntax", "invalid_markup", doctypePrefix],
  bad_doctype_prefix: ["invalid_syntax", "invalid_markup", doctypePrefix],
  cdata_prefix: ["incomplete_syntax", "invalid_markup", cdataPrefix],
  outside_cdata_prefix: ["invalid_syntax", "invalid_markup", cdataPrefix],
  literal_eof: ["incomplete_syntax", "missing_literal_quote", atEof],
  bad_doctype: ["invalid_syntax", "misplaced_doctype", ($) => $.doctype],
  parameter_ndata: [
    "invalid_syntax",
    "ndata_in_parameter_entity",
    ($) => $._ndata_clause,
  ],
  illegal_pe: [
    "invalid_syntax",
    "parameter_reference_in_declaration",
    ($) => $.parameter_entity_reference,
  ],
  misplaced_version: [
    "invalid_syntax",
    "unexpected_declaration_item",
    ($) => $.version_info,
  ],
  misplaced_encoding: [
    "invalid_syntax",
    "unexpected_declaration_item",
    ($) => $.encoding_decl,
  ],
  misplaced_standalone: [
    "invalid_syntax",
    "unexpected_declaration_item",
    ($) => $.standalone_decl,
  ],
  outside: ["invalid_syntax", "text_outside_root", "text"],
  bad_version: ["invalid_syntax", "invalid_version", measuredText],
  bad_encoding: ["invalid_syntax", "invalid_encoding_name", measuredText],
  bad_standalone: ["invalid_syntax", "invalid_standalone", measuredText],
  bad_number: [
    "invalid_syntax",
    "invalid_character_reference",
    "reference_digits",
  ],
  number_prefix: [
    "incomplete_syntax",
    "invalid_character_reference",
    "reference_digits",
  ],
  bad_entity: [
    "invalid_syntax",
    "invalid_entity_name",
    ($) => badName($, $.entity_name),
  ],
  bad_notation: [
    "invalid_syntax",
    "invalid_notation_name",
    ($) => badName($, $.notation_name),
  ],
  pi_gap: ["invalid_syntax", "missing_pi_separator"],
  bad_target: [
    "invalid_syntax",
    "invalid_pi_target",
    ($) => badName($, $.processing_target),
  ],
  reserved_prefix: [
    "incomplete_syntax",
    "reserved_pi_target",
    "processing_target",
  ],
  version_prefix: ["incomplete_syntax", "invalid_version", measuredText],
  standalone_prefix: ["incomplete_syntax", "invalid_standalone", measuredText],
  reserved_target: [
    "invalid_syntax",
    "reserved_pi_target",
    "processing_target",
  ],
  close_in_text: ["invalid_syntax", "cdata_close_in_text"],
  double_hyphen: [
    "invalid_syntax",
    "double_hyphen_in_comment",
    ($) => prec.right(repeat1($._double_hyphen)),
  ],
  comment_eof: ["incomplete_syntax", "missing_comment_close", atEof],
  cdata_eof: ["incomplete_syntax", "missing_cdata_close", atEof],
  outside_cdata: [
    "invalid_syntax",
    "cdata_outside_root",
    ($) => $.cdata_section,
  ],
  partial_tag: ["incomplete_syntax", "missing_tag_close"],
  bad_start: ["invalid_syntax", "invalid_name_start"],
  bad_prefix: ["invalid_syntax", "invalid_name_start"],
  split_start: ["invalid_syntax", "invalid_name_start"],
  split_leading_colon: ["invalid_syntax", "invalid_name_start"],
  colon: ["invalid_syntax", "extra_colon"],
  inner_colon: ["invalid_syntax", "extra_colon"],
  gap: ["invalid_syntax", "missing_attribute_separator"],
  no_equals: ["invalid_syntax", "missing_equals"],
  quote_eof: ["incomplete_syntax", "missing_attribute_quote", atEof],
  less: ["invalid_syntax", "less_than_in_attribute"],
  bare: [
    "invalid_syntax",
    "unquoted_attribute_value",
    ($) => {
      const text = alias($._bare, $.attribute_text);
      return prec.right(
        seq(
          optional($._damage),
          text,
          repeat(choice(text, ...inputProblems($))),
        ),
      );
    },
  ],
  no_value_after_damage: ["invalid_syntax", "missing_attribute_value"],
  decl_no_value_after_damage: [
    "invalid_syntax",
    "missing_declaration_value",
    ($) => $._no_value_after_damage,
  ],
  bad_pubid_char: ["invalid_syntax", "invalid_pubid_character"],
  bad_char: ["invalid_syntax", "invalid_character"],
  decode: ["invalid_syntax", "invalid_encoding"],
  duplicate_prefix: [
    "incomplete_syntax",
    "duplicate_attribute",
    ($) => seq($._duplicate_prefix, $.attribute_name),
  ],
  repeated_ns_prefix: [
    "incomplete_syntax",
    "duplicate_attribute",
    ($) => seq($._repeated_ns_prefix, $.attribute_name),
  ],
  no_root: ["incomplete_syntax", "missing_root_element"],
  extra_root: ["invalid_syntax", "multiple_root_elements", ($) => $.element],
  extra_root_prefix: [
    "incomplete_syntax",
    "multiple_root_elements",
    ($) => seq($._extra_root_prefix, $.element),
  ],
  unclosed: ["incomplete_syntax", "missing_end_tag"],
  interrupted: ["invalid_syntax", "missing_end_tag"],
  stray: [
    "invalid_syntax",
    "unexpected_end_tag",
    ($) => seq($._stray, $.end_tag),
  ],
  stray_prefix: [
    "incomplete_syntax",
    "unexpected_end_tag",
    ($) => seq($._stray_prefix, $.end_tag),
  ],
  duplicate: [
    "invalid_syntax",
    "duplicate_attribute",
    ($) => seq($._duplicate, $.attribute_name),
  ],
  repeated_ns: [
    "invalid_syntax",
    "duplicate_attribute",
    ($) => seq($._repeated_ns, $.attribute_name),
  ],
};

const contents = {
  prolog: [miscellaneous, ($) => [$._misc_issue, issue($, "doctype_prefix")]],
  after_doctype: [
    miscellaneous,
    ($) => [$._misc_issue, ...misplacedDoctype($)],
  ],
  after_root: [
    miscellaneous,
    ($) => [
      $._misc_issue,
      issue($, "extra_root"),
      issue($, "extra_root_prefix"),
      ...misplacedDoctype($),
    ],
  ],
  element: [
    ($) => [
      $.element,
      $._text,
      $.cdata_section,
      $.character_reference,
      $.entity_reference,
      $.comment,
      $.processing_instruction,
    ],
    ($) => [
      ...markupIssues($),
      issue($, "stray_prefix"),
      issue($, "close_in_text"),
      issue($, "cdata_prefix"),
      ...misplacedDoctype($),
    ],
  ],
  subset: [
    ($) => [
      $._s,
      $.element_decl,
      $.attlist_decl,
      $.entity_decl,
      $.notation_decl,
      seq($.parameter_entity_reference, $._reference_end),
      $.comment,
      $.processing_instruction,
    ],
    ($) => [
      ...inputProblems($),
      issue($, "dtd_markup_prefix"),
      issue($, "unknown_dtd_markup"),
      issue($, "subset_content"),
    ],
  ],
  ...referenceContents("attribute", "attribute_text", ($) => issue($, "less")),
  ...referenceContents("entity", "literal_text", illegalReference),
};

function referenceContents(kind, text, other) {
  return Object.fromEntries(
    [`${kind}_double`, `${kind}_single`].map((name) => [
      name,
      [
        ($) => [
          alias($[`_${name}`], $[text]),
          $.character_reference,
          $.entity_reference,
        ],
        ($) => [...inputProblems($), other($)],
      ],
    ]),
  );
}

function contentRules() {
  return Object.fromEntries(
    Object.entries(contents).map(([name, [nodes, issues]]) => [
      `_${name}_run`,
      ($) => seq(repeat(choice(...nodes($))), choice(...issues($))),
    ]),
  );
}

function contentOf($, name) {
  const [nodes] = contents[name];
  return seq(repeat($[`_${name}_run`]), repeat(choice(...nodes($))));
}

function miscellaneous($) {
  return [alias($._s, $.whitespace), $.comment, $.processing_instruction];
}

function illegalReference($) {
  return seq(issue($, "illegal_pe"), $._reference_end);
}

function issue($, key) {
  return field("issue", alias($[`_${key}_issue`], $.syntax_issue));
}

function problemRules(key, spec) {
  const [outcome, reason, content] = spec;
  const token = `_${key}`;
  return {
    [`_${key}_issue`]: ($) => alias($[`_${key}_outcome`], $[outcome]),
    [`_${key}_outcome`]: ($) =>
      alias($[content ? `${key}_reason` : token], $[reason]),
    ...(content && {
      [`${key}_reason`]:
        typeof content === "string"
          ? ($) => alias($[token], $[content])
          : content,
    }),
  };
}

function missing($, part) {
  return choice(issue($, `no_${part}`), issue($, `eof_${part}`));
}
function closing($, delimiter, part) {
  return choice(delimiter, missing($, part));
}
function inputProblems($) {
  return [issue($, "bad_char"), issue($, "decode")];
}
function unknownMarkup($, open, text, ...other) {
  return prec.right(
    seq(
      open,
      repeat(
        choice(alias(text, $.markup_fragment), ...inputProblems($), ...other),
      ),
      optional(alias($._markup_close, ">")),
    ),
  );
}
function doctypePrefix($) {
  return seq(
    $._doctype_prefix,
    $._markup_open,
    alias($._markup_rest, $.keyword_fragment),
    repeat(seq($._damage, alias($._markup_rest, $.keyword_fragment))),
    optional($._damage),
    $._at_eof,
  );
}
function cdataPrefix($) {
  return seq(
    $._cdata_prefix,
    $._markup_open,
    "[",
    optional($._damage),
    optional(
      seq(alias($._markup_rest, $.keyword_fragment), optional($._damage)),
    ),
    $._at_eof,
  );
}
function misplacedDoctype($) {
  return [issue($, "bad_doctype"), issue($, "bad_doctype_prefix")];
}
function markupIssues($) {
  return [
    ...inputProblems($),
    issue($, "stray"),
    issue($, "unknown_markup"),
    issue($, "markup_prefix"),
  ];
}
function nameToken($, name) {
  return choice(name, alias($.damaged_name, name));
}

function badName($, name) {
  return choice(alias($._bad_name, name), alias($.bad_damaged_name, name));
}

function splitNameIssue($, key, ...rest) {
  return prec.right(
    seq(issue($, key), $._damage, optional($._part_after_damage), ...rest),
  );
}

function qualifiedName($) {
  return choice(
    field("local", $.local_name),
    seq(issue($, "bad_start"), repeat($._extra_name_part)),
    splitNameIssue($, "split_leading_colon", repeat($._extra_name_part)),
    seq($._split_initial_part, optional($._local_part)),
    seq(
      choice(field("prefix", $.prefix), issue($, "bad_prefix")),
      $._local_part,
    ),
  );
}

function attribute($, start, duplicate, ...nameless) {
  return seq(
    choice(
      ...nameless,
      seq(start, field("name", $.attribute_name)),
      issue($, duplicate),
      issue($, `${duplicate}_prefix`),
    ),
    choice(
      missing($, "assignment"),
      seq(
        optional(seq($._before_equals, $._tag_layout)),
        choice(
          seq(issue($, "no_equals"), field("value", $.attribute_value)),
          seq(
            "=",
            optional($._s),
            choice(
              issue($, "bare"),
              issue($, "no_attribute_value"),
              quotedValue(
                $,
                field("value", $.attribute_value),
                issue($, "eof_attribute_value"),
                issue($, "no_value_after_damage"),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function quotedValue($, value, eof, missing) {
  return choice(
    seq(optional($._quoted_gap), choice(value, eof)),
    seq($._damage, choice(eof, missing)),
  );
}

function reference($, open, body) {
  return seq(open, optional($._damage), body, optional($._damage));
}

function referenceDigits($, digits) {
  const fragment = $.reference_digit_fragment;
  return choice(
    field("digits", alias(digits, $.reference_digits)),
    seq(
      repeat1(seq(alias($._split_digits, fragment), $._damage)),
      alias(choice(digits, $._bad_number, $._number_prefix), fragment),
    ),
    issue($, "bad_number"),
    issue($, "number_prefix"),
    missing($, "reference_digits"),
  );
}

function entityReference($, marker) {
  return reference($, marker, choice($._entity, missing($, "entity_name")));
}

function declarationValue($, literal) {
  return choice(
    issue($, "decl_bare"),
    issue($, "decl_no_value"),
    quotedValue(
      $,
      literal,
      issue($, "decl_value_eof"),
      issue($, "decl_no_value_after_damage"),
    ),
  );
}

function declarationLiteral($, content, ...unclosed) {
  return quoted("double", "single", (quote, name) =>
    seq(
      quote,
      content($[`_decl_${name}_fragments`]),
      choice(
        quote,
        issue($, "decl_quote_eof"),
        issue($, "decl_no_quote"),
        ...unclosed,
      ),
    ),
  );
}

function knownLiteral($, value) {
  return declarationLiteral($, (fragments) =>
    choice(
      seq(value, optional(fragments)),
      fragments,
      issue($, "empty_decl_value"),
      issue($, "decl_value_eof"),
    ),
  );
}

function declarationFragmentRules(quote) {
  const fragment = `_decl_${quote}_fragment`;
  return {
    [`${fragment}s`]: ($) => repeat1(choice($[fragment], ...inputProblems($))),
    [fragment]: ($) =>
      seq(
        $[`_decl_${quote}_start`],
        alias($._measured_text, $.declaration_fragment),
      ),
  };
}

function badValue($, item) {
  return seq($._bad_value_start, issue($, `bad_${item}`));
}

function valuePrefix($, item) {
  return seq($._value_prefix_start, issue($, `${item}_prefix`));
}

function declarationPart($, item, value) {
  return choice(
    prec.right(seq(issue($, `short_${item}`), optional($._damage))),
    seq(
      choice(keyword($, item), issue($, `bad_${item}_keyword`)),
      optional($._decl_name_layout),
      choice(
        issue($, "decl_equals_eof"),
        issue($, "decl_no_assignment"),
        seq(
          choice(
            $._decl_assignment,
            seq(
              optional($._decl_text_before_quote),
              issue($, "decl_no_equals"),
            ),
          ),
          value,
        ),
      ),
    ),
  );
}

function declarationIssue($, ...items) {
  return choice(
    issue($, "decl_unknown_item"),
    ...items.map((item) => issue($, `misplaced_${item}`)),
  );
}

function declarationIssues($, ...items) {
  return repeat(seq($._decl_separator, declarationIssue($, ...items)));
}

function instructionClose($, part) {
  return choice(
    seq(
      "?",
      optional($._damage),
      choice(alias($._instruction_angle, ">"), missing($, part)),
    ),
    issue($, `eof_${part}`),
    seq(issue($, `no_${part}`), optional(alias($._instruction_angle, ">"))),
  );
}

function strayLayout($, ...keys) {
  return choice($._s, ...inputProblems($), ...keys.map((key) => issue($, key)));
}

function gapIssue($, key) {
  return choice(issue($, key), issue($, `open_${key}`));
}

function dtdItemRules(kind, ...strays) {
  return {
    [`_${kind}_stray`]: ($) => repeat1(strayLayout($, ...strays)),
    [`_${kind}_separator`]: ($) =>
      choice($[`_${kind}_stray`], gapIssue($, "dtd_gap")),
    [`_${kind}_layout`]: ($) =>
      repeat1(choice(strayLayout($, ...strays), illegalReference($))),
  };
}

function spaceBefore($, item) {
  const [, kind, space] = requiredItems[item];
  const rule = $[`_${kind}_${space}`];
  return space === "stray" ? optional(rule) : rule;
}

function requiredItem($, item, body, ...end) {
  const [part, , space] = requiredItems[item];
  const before = $[`_before_${item}`];
  return choice(
    seq(space === "stray" ? optional(before) : before, body),
    seq(spaceBefore($, item), illegalReference($), $._no_item_ahead, ...end),
    seq(optional(spaceBefore($, item)), missing($, part)),
  );
}

function beforeItemRules() {
  return Object.fromEntries(
    Object.entries(requiredItems).map(([item, [, kind, space]]) => [
      `_before_${item}`,
      ($) =>
        choice(
          $[`_${kind}_stray`],
          ...(space === "separator" ? [gapIssue($, "dtd_gap")] : []),
          seq(
            spaceBefore($, item),
            illegalReference($),
            $[`_${item}_ahead`],
            optional($[`_${kind}_layout`]),
          ),
        ),
    ]),
  );
}

function attdefOperand($, word, item, body) {
  const [part] = requiredItems[item];
  return seq(
    boundedKeyword($, word),
    optional($._no_definition_ahead),
    choice(
      requiredItem($, item, body),
      seq($._last_separator, issue($, `no_${part}`)),
    ),
  );
}

function operandSeparator($, separator) {
  return seq(
    separator,
    optional(seq(illegalReference($), optional($._dtd_layout))),
  );
}

function operand($, kind, ...items) {
  const separator =
    kind === "notation" ? $._notation_separator : $._operand_separator;
  return choice(
    seq($[`_${kind}_ahead`], separator, ...items),
    $._no_operand_ahead,
  );
}

function withSuffix($, name, ...gap) {
  return seq(name, optional(choice($._dtd_suffix, ...gap)));
}

function strayTextRules(key) {
  return {
    [`_${key}`]: ($) =>
      seq($[`_${key}_start`], issue($, key), repeat($[`_${key}_rest`])),
    [`_${key}_rest`]: ($) => seq($._text_split, $._damage, issue($, key)),
  };
}

function group($, item, tail) {
  return seq("(", optional($._group_layout), item, tail, $._group_close);
}

function groupTail($, separator, item) {
  return seq(separator, optional($._group_layout), item);
}

function quantifier($, ...symbols) {
  const symbol = choice(...symbols);
  return choice(symbol, seq($._quantifier_ahead, $._damage, symbol));
}

function groupReferences($, reference) {
  return prec.right(
    seq(reference, repeat(choice(strayLayout($, "dtd_text"), reference))),
  );
}

function groupSlot($, items, references = $._group_references) {
  return choice(
    seq(optional(references), items),
    references,
    missing($, "group_item"),
  );
}

function listSlot($, value) {
  const item = seq(value, optional($._group_layout));
  const separator = choice($._group_references, issue($, "list_gap"));
  return groupSlot(
    $,
    seq(item, repeat(seq(separator, item)), optional($._group_references)),
  );
}

function mixedItem($, item) {
  return seq(
    choice($._group_references, issue($, "mixed_gap")),
    item,
    optional($._group_layout),
  );
}

function particleTail($, separator, wrongSeparator) {
  const tail = (mark) => groupTail($, mark, $._group_particle);
  return seq(
    tail(separator),
    repeat(tail(choice(separator, issue($, wrongSeparator)))),
  );
}

function enumeration($, item) {
  return group($, item, repeat(groupTail($, "|", item)));
}

function ndata($, clause, prefix) {
  return choice(
    seq($._ndata_start, clause),
    seq(
      $._ndata_prefix,
      dtdKeywordIssue($, "ndata", prefix),
      operand($, "notation", $._notation),
    ),
  );
}

function quoted(double, single, body) {
  return choice(body('"', double), body("'", single));
}

function literal($, double, single, ...issues) {
  return quoted(double, single, (quote, text) =>
    seq(
      quote,
      repeat(
        choice(alias(text, $.literal_text), ...inputProblems($), ...issues),
      ),
      choice(quote, issue($, "literal_eof")),
    ),
  );
}

function literalWithReferences($, kind, eof) {
  return quoted(`${kind}_double`, `${kind}_single`, (quote, name) =>
    seq(quote, contentOf($, name), choice(quote, issue($, eof))),
  );
}

export default grammar({
  name: "xml",
  extras: () => [],
  inline: ($) => [$._mixed_item],
  externals: ($) => [
    $._open,
    $._start_close,
    $._match,
    $._stray,
    $._stray_prefix,
    $._unclosed,
    $._interrupted,
    $._no_root,
    $._attribute,
    $._namespace,
    $._duplicate,
    $._repeated_ns,
    $.prefix,
    $.local_name,
    $._split_name,
    $.name_fragment,
    $._text_start,
    $._measured_text,
    $._text_split,
    $._attribute_single,
    $._attribute_double,
    $.name_part,
    $._bad_start,
    $._bad_prefix,
    $._split_start,
    $._split_leading_colon,
    $._prefix_colon,
    $._colon,
    $._inner_colon,
    $._gap,
    $._before_equals,
    $._no_equals,
    $._bare,
    $._no_value_after_damage,
    $._less,
    $._bad_char,
    $._decode,
    $._duplicate_prefix,
    $._repeated_ns_prefix,
    $._partial_tag,
    ...missingParts.map((part) => $[`_no_${part}`]),
    $._comment_start,
    $.comment_text,
    $._cdata_text_start,
    $.processing_target,
    $._pi_gap,
    $._pi_data_start,
    $.entity_name,
    $._reference_hash,
    $._reference_hex,
    $._reference_x,
    $._decimal,
    $._hex,
    $._split_digits,
    $._bad_number,
    $._number_prefix,
    $._reserved_target,
    $._reserved_prefix,
    $._bad_name,
    $._bad_split_name,
    $._close_in_text,
    $._double_hyphen,
    $._declaration,
    $._version_start,
    $._version_damage,
    $._outside,
    $.notation_name,
    $.nmtoken,
    $._system_double,
    $._system_single,
    $._pubid_double,
    $._pubid_single,
    $._bad_pubid_char,
    $._entity_double,
    $._entity_single,
    $._slash,
    $._slash_space,
    $._tag_content,
    $._close_content,
    $._no_attr_name,
    $._unknown_markup,
    $._markup_rest,
    $._markup_close,
    $._markup_prefix,
    $._doctype_prefix,
    $._cdata_prefix,
    $._extra_root_prefix,
    $._instruction_angle,
    $._decl_no_assignment,
    $._decl_no_equals,
    $._decl_no_value,
    $._decl_no_quote,
    $._decl_open_quote,
    $._decl_gap,
    $._decl_bare,
    $._decl_double_start,
    $._decl_single_start,
    $._decl_layout_start,
    $._decl_before_equals,
    $._decl_before_quote,
    $._decl_punctuation,
    $._decl_before_value_start,
    $._decl_content_start,
    $._decl_unknown,
    $._decl_unknown_bare,
    $._version_number_ahead,
    $._encoding_name_start,
    $._standalone_value_ahead,
    $._bad_value_start,
    $._value_prefix_start,
    $._bad_version_keyword,
    $._bad_encoding_keyword,
    $._bad_standalone_keyword,
    $._short_version,
    $._short_encoding,
    $._short_standalone,
    $._empty_decl_value,
    $._at_eof,
    $._dtd_keyword_end,
    $._dtd_keyword_damage,
    $._operand_gap,
    $._unknown_dtd_markup,
    $._bad_dtd_open,
    $._dtd_markup_rest,
    $._dtd_markup_double,
    $._dtd_markup_single,
    $._content_name,
    $._subset_start,
    $._subset_end,
    $._subset_content,
    $._stray_dtd_quote,
    $._dtd_suffix_start,
    $._system_text_start,
    $._system_text,
    $._no_name_before_value,
    $._no_name_before_model,
    $._no_definition_before_ndata,
    $._no_pubid_before_ndata,
    $._no_system_before_ndata,
    $._no_list_before_default,
    $._no_default_before_definition,
    $._quantifier_ahead,
    $._no_quantifier_ahead,
    $._mixed_start,
    $._group_gap,
    $._mixed_gap,
    $._list_gap,
    $._no_type_before_default,
    $._dtd_gap,
    $._open_dtd_gap,
    $._attdef_gap,
    $._open_attdef_gap,
    $._attdef_start,
    $._literal_pair_ahead,
    ...Object.keys(requiredItems).map((item) => $[`_${item}_ahead`]),
    $._attlist_name_ahead,
    $._no_item_ahead,
    $._no_operand_ahead,
    $._no_definition_ahead,
    $._ndata_gap,
    $._ndata_start,
    $._ndata_prefix,
    $._parameter_marker,
    $._supplementary_word,
    $._supplementary_hash,
    $._default_without_value,
    $._stray_symbol_start,
    $._stray_name_start,
    $._last_word_start,
    $._stray_hash_start,
    $._reference_end,
    $._error_sentinel,
  ],
  rules: {
    document: ($) =>
      seq(
        optional($.xml_declaration),
        contentOf($, "prolog"),
        optional(seq($.doctype, contentOf($, "after_doctype"))),
        choice(issue($, "no_root"), $._root),
      ),
    _root: ($) => seq(field("root", $.element), contentOf($, "after_root")),
    ...dtdItemRules("dtd", "dtd_text"),
    ...dtdItemRules("unquoted", "dtd_text", "dtd_quote"),
    ...dtdItemRules("system", "dtd_brackets"),
    ...beforeItemRules(),
    ...strayTextRules("dtd_suffix"),
    ...strayTextRules("decl_content"),
    _last_separator: ($) =>
      seq(optional($._dtd_stray), issue($, "last_dtd_text")),
    _dtd_char: ($) =>
      choice(
        token(prec(-1, choice('"', "'", "("))),
        $._stray_name_start,
        $._dtd_bracket,
        token(prec(-1, /[%#|,)?*+]/)),
        token(
          prec(
            -1,
            new RegExp(
              `[^\\u0000- <>"'()\\[\\]%#|,?*+${nameChars}\\ufffe\\uffff]+`,
              "u",
            ),
          ),
        ),
        $._stray_symbol_start,
        $._measured_text,
      ),
    _dtd_bracket: () => token(prec(-1, choice("[", "]"))),
    _dtd_tail: ($) =>
      choice(seq($._layout, optional($._dtd_leftover)), $._dtd_leftover),
    _dtd_leftover: ($) =>
      seq(
        choice(illegalReference($), issue($, "dtd_text")),
        repeat(choice(strayLayout($, "dtd_text"), illegalReference($))),
      ),
    _markup_open: ($) =>
      seq("<", optional($._damage), "!", optional($._damage)),
    _dtd_markup_literal: ($) =>
      quoted($._dtd_markup_double, $._dtd_markup_single, (quote, text) =>
        prec.right(
          seq(
            quote,
            repeat(choice(alias(text, $.markup_fragment), ...inputProblems($))),
            optional(quote),
          ),
        ),
      ),
    _markup_end: ($) =>
      seq(optional($._dtd_tail), closing($, ">", "markup_close")),
    doctype: ($) => seq($._doctype_head, closing($, ">", "doctype_close")),
    _doctype_head: ($) =>
      seq(
        $._markup_open,
        keyword($, "DOCTYPE"),
        $._doctype_name,
        optional($._unquoted_layout),
        optional(seq($.external_id, optional($._dtd_tail))),
        optional(seq($.internal_subset, optional($._dtd_tail))),
      ),
    _doctype_name: ($) =>
      requiredItem(
        $,
        "doctype_name",
        withSuffix($, field("name", $.tag_name)),
        optional(gapIssue($, "dtd_gap")),
      ),
    internal_subset: ($) =>
      seq(
        alias($._subset_start, "["),
        contentOf($, "subset"),
        closing($, alias($._subset_end, "]"), "subset_close"),
      ),
    external_id: ($) =>
      choice(
        $._invalid_external_id,
        seq(boundedKeyword($, "SYSTEM"), $._system_id),
        seq(boundedKeyword($, "PUBLIC"), $._public_id, $._system_id),
      ),
    _invalid_external_id: ($) => {
      const word = wrongWord($, "bad_dtd_word", "system", "public");
      return choice(
        seq(choice(dtdKeywordIssue($, "system"), word), $._optional_system_id),
        seq(
          dtdKeywordIssue($, "public"),
          operand($, "literal", $.pubid_literal, $._optional_system_id),
        ),
        seq(
          word,
          $._literal_pair_ahead,
          $._operand_separator,
          $.pubid_literal,
          $._optional_system_id,
        ),
      );
    },
    _operand_separator: ($) =>
      operandSeparator($, choice($._dtd_stray, issue($, "operand_gap"))),
    _notation_separator: ($) => operandSeparator($, $._dtd_separator),
    _public_id: ($) => requiredItem($, "public_id", $.pubid_literal),
    _system_id: ($) =>
      requiredItem(
        $,
        "system_id",
        choice($.system_literal, issue($, "bare_system")),
      ),
    _following_system_id: ($) =>
      seq($._literal_ahead, $._operand_separator, $.system_literal),
    _optional_system_id: ($) =>
      choice($._following_system_id, $._no_operand_ahead),
    notation_external_id: ($) =>
      choice(
        $._invalid_external_id,
        seq(boundedKeyword($, "SYSTEM"), $._system_id),
        seq(
          boundedKeyword($, "PUBLIC"),
          $._before_literal,
          $.pubid_literal,
          $._following_system_id,
        ),
      ),
    system_literal: ($) => literal($, $._system_double, $._system_single),
    pubid_literal: ($) =>
      literal($, $._pubid_double, $._pubid_single, issue($, "bad_pubid_char")),
    element_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ELEMENT"),
        $._element_name,
        $._element_content,
        $._markup_end,
      ),
    _element_content: ($) =>
      requiredItem(
        $,
        "content_spec",
        choice(
          field("content", choice($.mixed, $.children)),
          ...dtdKeywords.content.map((word) => boundedKeyword($, word)),
          dtdKeywordIssue($, "content"),
          wrongWord($, "bare_content", "content"),
          $._unexpected_pcdata,
        ),
      ),
    _element_name: ($) =>
      choice(
        requiredItem(
          $,
          "element_name",
          withSuffix($, field("name", $.tag_name), gapIssue($, "dtd_gap")),
          optional(gapIssue($, "dtd_gap")),
        ),
        seq(optional($._unquoted_separator), issue($, "no_name_before_model")),
      ),
    children: ($) =>
      seq(
        choice($.choice, $.sequence),
        optional(choice($._quantifier, $._no_quantifier_ahead)),
      ),
    _quantifier: ($) => quantifier($, "?", "*", "+"),
    _mixed_quantifier: ($) => quantifier($, "*", issue($, "mixed_quantifier")),
    choice: ($) =>
      group($, $._group_particle, particleTail($, "|", "choice_comma")),
    sequence: ($) =>
      group(
        $,
        $._group_particle,
        optional(particleTail($, ",", "sequence_bar")),
      ),
    _group_layout: ($) => repeat1(strayLayout($, "dtd_text")),
    _group_references: ($) => groupReferences($, illegalReference($)),
    _group_reference: ($) =>
      seq(illegalReference($), optional($._no_quantifier_ahead)),
    _group_particle: ($) =>
      groupSlot($, $._group_particles, groupReferences($, $._group_reference)),
    _group_particles: ($) => {
      const references = groupReferences($, $._group_reference);
      const separator = choice(references, issue($, "group_gap"));
      const item = seq(
        choice(
          $.particle,
          seq($._unexpected_pcdata, optional($._no_quantifier_ahead)),
        ),
        optional($._group_layout),
      );
      const reference = seq(
        alias($.reference_particle, $.particle),
        optional($._group_layout),
      );
      return seq(
        choice(item, reference),
        repeat(choice(seq(separator, choice(item, reference)), reference)),
        optional(references),
      );
    },
    _unexpected_pcdata: ($) =>
      choice(
        issue($, "misplaced_pcdata"),
        issue($, "misplaced_pcdata_prefix"),
        $._invalid_pcdata,
      ),
    _invalid_pcdata: ($) =>
      choice(
        issue($, "dtd_mixed_invalid"),
        wrongWord($, "bad_dtd_hash", "mixed"),
      ),
    particle: ($) =>
      choice(
        seq(
          choice($.tag_name, $.choice, $.sequence),
          optional(choice($._quantifier, $._no_quantifier_ahead)),
        ),
        seq($._unexpected_pcdata, $._quantifier),
      ),
    reference_particle: ($) => seq(illegalReference($), $._quantifier),
    _group_close: ($) => closing($, ")", "group_close"),
    mixed: ($) =>
      seq(
        "(",
        optional($._group_layout),
        $._mixed_start,
        $._mixed_keyword,
        optional($._group_layout),
        repeat(mixedItem($, $._unexpected_pcdata)),
        choice($._mixed_text, $._mixed_names),
      ),
    _mixed_text: ($) =>
      seq(
        optional($._group_references),
        $._group_close,
        optional(choice($._mixed_quantifier, $._no_quantifier_ahead)),
      ),
    _mixed_names: ($) =>
      seq(
        $._mixed_first_name,
        repeat($._mixed_tail),
        $._group_close,
        choice($._mixed_quantifier, missing($, "mixed_star")),
      ),
    _mixed_first_name: ($) =>
      choice(
        seq(optional($._group_references), $._mixed_tail),
        seq(mixedItem($, $.tag_name), optional($._mixed_items)),
      ),
    _mixed_keyword: ($) =>
      choice(
        boundedKeyword($, "#PCDATA"),
        issue($, "dtd_mixed_prefix"),
        $._invalid_pcdata,
      ),
    _mixed_items: ($) =>
      choice(
        seq(
          repeat1(mixedItem($, $._mixed_item)),
          optional($._group_references),
        ),
        $._group_references,
      ),
    _mixed_item: ($) => choice($.tag_name, $._unexpected_pcdata),
    _mixed_tail: ($) =>
      groupTail(
        $,
        choice("|", issue($, "mixed_comma")),
        groupSlot(
          $,
          seq(
            $._mixed_item,
            optional($._group_layout),
            optional($._mixed_items),
          ),
        ),
      ),
    _attlist_name: ($) => {
      const name = withSuffix($, field("name", $.tag_name));
      const ahead = seq($._attlist_name_ahead, optional($._dtd_layout));
      const strayQuote = seq(ahead, issue($, "dtd_quote"));
      return seq(
        choice(
          seq($._unquoted_separator, name),
          seq(
            $._unquoted_separator,
            illegalReference($),
            choice(
              seq(repeat(strayQuote), ahead, name),
              $._no_item_ahead,
              seq(
                repeat1(strayQuote),
                $._no_item_ahead,
                optional($._adjacent_attdef),
              ),
            ),
          ),
          seq(optional($._unquoted_separator), missing($, "dtd_name")),
        ),
        optional($._attlist_stray),
      );
    },
    attlist_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ATTLIST"),
        $._attlist_name,
        repeat(
          choice(
            seq(
              choice(
                seq(
                  choice($._layout, gapIssue($, "attdef_gap")),
                  $._attribute_definitions,
                ),
                seq(optional($._layout), illegalReference($)),
              ),
              optional($._attlist_stray),
            ),
            seq($._layout, $._attlist_stray),
          ),
        ),
        optional($._layout),
        closing($, ">", "markup_close"),
      ),
    _adjacent_attdef: ($) => seq($._attdef_start, $._attribute_definitions),
    _attlist_stray: ($) =>
      seq(
        issue($, "attlist_text"),
        repeat(seq($._adjacent_attdef, issue($, "attlist_text"))),
        optional($._adjacent_attdef),
      ),
    _attlist_type: ($) => requiredItem($, "attribute_type", $.attribute_type),
    _attlist_default: ($) => requiredItem($, "default_decl", $.default_decl),
    _declared_attribute: ($) =>
      withSuffix($, field("name", $.attribute_name), gapIssue($, "dtd_gap")),
    attribute_definition: ($) =>
      seq(
        $._declared_attribute,
        optional($._no_definition_ahead),
        choice(
          seq(
            $._attlist_type,
            optional($._no_definition_ahead),
            $._attlist_default,
          ),
          seq(
            optional($._before_attribute_type),
            alias($.type_without_list, $.attribute_type),
            $.default_decl,
          ),
          seq(
            optional($._dtd_stray),
            issue($, "no_type_before_default"),
            $.default_decl,
          ),
        ),
      ),
    definition_without_default: ($) =>
      seq(
        $._declared_attribute,
        optional($._no_definition_ahead),
        $._attlist_type,
        issue($, "no_default_before_definition"),
      ),
    _attribute_definitions: ($) =>
      choice(
        $.attribute_definition,
        seq(
          alias($.definition_without_default, $.attribute_definition),
          $._attribute_definitions,
        ),
      ),
    type_without_list: ($) =>
      seq(
        boundedKeyword($, "NOTATION"),
        optional($._no_definition_ahead),
        optional($._last_separator),
        issue($, "no_list_before_default"),
      ),
    attribute_type: ($) =>
      choice(
        ...attributeTypes.map((word) => boundedKeyword($, word)),
        seq(
          choice(
            dtdKeywordIssue($, "type"),
            wrongWord($, "bad_dtd_word", "type"),
          ),
          operand($, "list", $._notation_list),
        ),
        attdefOperand($, "NOTATION", "list", $._notation_list),
        enumeration($, $._enumeration_item),
      ),
    _enumeration_item: ($) => listSlot($, nameToken($, $.nmtoken)),
    _notation_item: ($) => listSlot($, $._notation),
    _notation_list: ($) => enumeration($, $._notation_item),
    default_decl: ($) =>
      choice(
        seq(
          $._default_without_value,
          choice(keyword($, "#REQUIRED"), keyword($, "#IMPLIED")),
        ),
        seq(
          choice(
            dtdKeywordIssue($, "default"),
            wrongWord($, "bad_dtd_hash", "default"),
            issue($, "bad_dtd_word"),
          ),
          operand($, "value", $.attribute_value),
        ),
        attdefOperand($, "#FIXED", "value", $.attribute_value),
        $.attribute_value,
      ),
    _entity: ($) =>
      choice(
        field("name", nameToken($, $.entity_name)),
        issue($, "bad_entity"),
      ),
    _entity_decl_name: ($) =>
      choice(
        requiredItem(
          $,
          "entity_name",
          withSuffix($, $._entity, gapIssue($, "dtd_gap")),
          optional(gapIssue($, "dtd_gap")),
        ),
        seq(optional($._dtd_separator), issue($, "no_name_before_value")),
      ),
    entity_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ENTITY"),
        choice($._general_entity, $._parameter_entity),
      ),
    _general_entity: ($) =>
      seq(
        $._entity_decl_name,
        choice(
          $._internal_definition,
          seq($._external_definition, optional($._ndata)),
          seq($._definition_before_ndata, $._ndata_clause),
        ),
        $._markup_end,
      ),
    _parameter_entity: ($) =>
      seq(
        $._dtd_separator,
        alias($._parameter_marker, "%"),
        $._entity_decl_name,
        choice(
          seq(
            choice($._internal_definition, $._external_definition),
            optional($._parameter_ndata),
          ),
          seq($._definition_before_ndata, issue($, "parameter_ndata")),
        ),
        $._markup_end,
      ),
    _internal_definition: ($) =>
      seq(optional($._before_entity_definition), $.entity_value),
    _external_definition: ($) =>
      requiredItem($, "entity_definition", $.external_id),
    _definition_before_ndata: ($) =>
      seq(
        optional($._before_entity_definition),
        choice(
          alias($.external_id_without_system, $.external_id),
          issue($, "no_definition_before_ndata"),
        ),
      ),
    external_id_without_system: ($) =>
      seq(
        choice(
          seq(boundedKeyword($, "SYSTEM"), optional($._before_system_id)),
          seq(
            boundedKeyword($, "PUBLIC"),
            choice(
              seq($._public_id, optional($._before_system_id)),
              seq(optional($._dtd_stray), issue($, "no_pubid_before_ndata")),
            ),
          ),
        ),
        issue($, "no_system_before_ndata"),
      ),
    _ndata: ($) =>
      seq(
        choice($._dtd_tail, issue($, "ndata_gap")),
        ndata($, $._ndata_clause),
      ),
    _parameter_ndata: ($) =>
      seq(
        optional(choice($._dtd_tail, $._ndata_gap)),
        ndata($, issue($, "parameter_ndata"), "misplaced_ndata_prefix"),
      ),
    _ndata_clause: ($) =>
      seq(keyword($, "NDATA"), requiredItem($, "notation", $._notation)),
    entity_value: ($) => literalWithReferences($, "entity", "literal_eof"),
    parameter_entity_reference: ($) =>
      seq($._parameter_reference_head, closing($, ";", "semicolon")),
    _parameter_reference_head: ($) => entityReference($, "%"),
    _notation: ($) =>
      choice(nameToken($, $.notation_name), issue($, "bad_notation")),
    _notation_decl_name: ($) =>
      requiredItem(
        $,
        "notation_name",
        withSuffix(
          $,
          choice(
            field("name", nameToken($, $.notation_name)),
            issue($, "bad_notation"),
          ),
          gapIssue($, "dtd_gap"),
        ),
        optional(gapIssue($, "dtd_gap")),
      ),
    notation_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "NOTATION"),
        $._notation_decl_name,
        $._notation_definition,
        $._markup_end,
      ),
    _notation_definition: ($) =>
      requiredItem(
        $,
        "external_id",
        choice(
          alias($.notation_external_id, $.external_id),
          $._notation_public_id,
        ),
      ),
    _notation_public_id: ($) =>
      seq(
        boundedKeyword($, "PUBLIC"),
        requiredItem($, "literal", seq($.pubid_literal, $._no_operand_ahead)),
      ),
    _misc_issue: ($) =>
      choice(
        ...markupIssues($),
        issue($, "outside"),
        issue($, "outside_cdata"),
        issue($, "outside_cdata_prefix"),
      ),
    xml_declaration: ($) =>
      seq(
        $._declaration,
        $._pi_open,
        optional($._damage),
        keyword($, "xml"),
        repeat($._leading_item),
        $._declaration_items,
      ),
    _declaration_items: ($) =>
      choice(
        seq(
          choice(
            seq($._leading_separator, $.version_info),
            missing($, "version"),
          ),
          choice(
            $._declaration_close,
            seq($._decl_separator, $._after_version),
          ),
        ),
        seq(
          choice(
            seq($._leading_contents, repeat($._leading_damage)),
            repeat1($._leading_damage),
          ),
          missing($, "version"),
          choice($._declaration_close, seq(optional($._s), $._after_version)),
        ),
      ),
    _declaration_close: ($) =>
      seq(optional($._decl_layout), instructionClose($, "declaration_close")),
    _after_version: ($) =>
      seq(
        repeat(seq($._after_version_issue, $._decl_separator)),
        choice(
          seq($._after_version_issue, $._declaration_close),
          seq(
            $.encoding_decl,
            declarationIssues($, "version", "encoding"),
            choice(
              $._declaration_close,
              seq($._decl_separator, $._standalone_tail),
            ),
          ),
          $._standalone_tail,
        ),
      ),
    _after_version_issue: ($) => declarationIssue($, "version"),
    _standalone_tail: ($) =>
      seq(
        $.standalone_decl,
        declarationIssues($, "version", "encoding", "standalone"),
        $._declaration_close,
      ),
    _leading_item: ($) =>
      seq($._leading_separator, issue($, "decl_unknown_item")),
    _leading_separator: ($) =>
      choice(
        seq($._version_start, choice($._layout, issue($, "decl_gap"))),
        seq($._leading_contents, $._version_start, optional($._layout)),
      ),
    _leading_contents: ($) =>
      repeat1(seq($._version_start, optional($._layout), $._decl_content)),
    _leading_damage: ($) =>
      seq($._version_damage, optional($._s), choice(...inputProblems($))),
    _unknown_value: ($) => declarationValue($, $._unknown_literal),
    _unknown_literal: ($) =>
      declarationLiteral($, optional, issue($, "decl_open_quote")),
    ...declarationFragmentRules("double"),
    ...declarationFragmentRules("single"),
    _decl_separator: ($) => choice($._decl_layout, issue($, "decl_gap")),
    _decl_layout: ($) =>
      repeat1(choice($._s, ...inputProblems($), $._decl_content)),
    _decl_name_layout: ($) =>
      choice(
        $._damage,
        seq(optional($._damage), $._decl_layout_start, $._layout),
      ),
    _decl_text_before_quote: ($) =>
      seq(
        $._decl_before_quote,
        repeat(choice($._s, ...inputProblems($), issue($, "decl_punctuation"))),
      ),
    _decl_assignment: ($) =>
      seq(
        optional(
          seq(
            $._decl_before_equals,
            issue($, "decl_punctuation"),
            repeat(
              choice($._s, ...inputProblems($), issue($, "decl_punctuation")),
            ),
          ),
        ),
        "=",
        optional($._s),
        repeat(
          seq(
            $._decl_before_value_start,
            issue($, "decl_content"),
            optional($._s),
          ),
        ),
      ),
    version_info: ($) => declarationPart($, "version", $._version_value),
    encoding_decl: ($) => declarationPart($, "encoding", $._encoding_value),
    standalone_decl: ($) =>
      declarationPart($, "standalone", $._standalone_value),
    _version_value: ($) => declarationValue($, $._version_literal),
    _version_literal: ($) => knownLiteral($, $._quoted_version),
    _quoted_version: ($) =>
      choice(
        seq($._version_number_ahead, field("value", $.version_number)),
        badValue($, "version"),
        valuePrefix($, "version"),
      ),
    version_number: ($) => seq($.decimal_digits, ".", $.decimal_digits),
    decimal_digits: () => /[0-9]+/,
    _encoding_value: ($) => declarationValue($, $._encoding_literal),
    _encoding_literal: ($) => knownLiteral($, $._quoted_encoding),
    _quoted_encoding: ($) =>
      choice(
        seq(
          $._encoding_name_start,
          field("value", alias($._measured_text, $.encoding_name)),
        ),
        badValue($, "encoding"),
      ),
    _standalone_value: ($) => declarationValue($, $._standalone_literal),
    _standalone_literal: ($) => knownLiteral($, $._quoted_standalone),
    _quoted_standalone: ($) =>
      choice(
        seq($._standalone_value_ahead, field("value", $.standalone_value)),
        badValue($, "standalone"),
        valuePrefix($, "standalone"),
      ),
    standalone_value: () => choice("yes", "no"),
    _damage: ($) => repeat1(choice(...inputProblems($))),
    _extra_keyword_text: ($) =>
      seq(
        repeat1(seq($._dtd_keyword_damage, $._damage, badWord($))),
        $._dtd_keyword_end,
      ),
    _bad_word_rest: ($) => choice($._dtd_keyword_end, $._extra_keyword_text),
    _quoted_gap: ($) => seq($._damage, repeat1(seq($._s, optional($._damage)))),
    _layout: ($) => repeat1(choice($._s, ...inputProblems($))),
    _s: () => /[ \t\r\n]+/,
    element: ($) =>
      choice(
        field("empty_element_tag", $.empty_element_tag),
        field("start_tag", alias($.partial_tag, $.start_tag)),
        seq(
          field("start_tag", $.start_tag),
          contentOf($, "element"),
          choice(
            seq($._match, field("end_tag", $.end_tag)),
            issue($, "unclosed"),
            issue($, "interrupted"),
          ),
        ),
      ),
    _text: ($) => seq($._text_start, alias($._measured_text, $.text)),
    _tag_layout: ($) =>
      repeat1(choice($._s, issue($, "tag_content"), ...inputProblems($))),
    _tag_head: ($) =>
      seq(
        $._open,
        "<",
        optional($._damage),
        choice(field("name", $.tag_name), missing($, "tag_name")),
        repeat(
          seq(
            choice($._tag_layout, issue($, "gap")),
            choice($.attribute, $.namespace_declaration),
          ),
        ),
        optional($._tag_layout),
      ),
    start_tag: ($) =>
      seq(
        $._tag_head,
        choice(alias($._start_close, ">"), issue($, "no_tag_close")),
      ),
    partial_tag: ($) => seq($._tag_head, issue($, "partial_tag")),
    empty_element_tag: ($) =>
      seq(
        $._tag_head,
        alias($._slash, "/"),
        repeat(
          choice(
            issue($, "slash_space"),
            issue($, "empty_close_content"),
            ...inputProblems($),
          ),
        ),
        closing($, ">", "tag_close"),
      ),
    end_tag: ($) => seq($._end_tag_head, closing($, ">", "tag_close")),
    _end_tag_head: ($) =>
      seq(
        "<",
        optional($._damage),
        "/",
        optional($._damage),
        choice(field("name", $.tag_name), missing($, "tag_name")),
        repeat(choice($._s, issue($, "end_tag_content"), ...inputProblems($))),
      ),
    _split_fragments: ($) =>
      repeat1(
        prec.right(seq(alias($._split_name, $.name_fragment), $._damage)),
      ),
    damaged_name: ($) => seq($._split_fragments, $.name_fragment),
    bad_damaged_name: ($) =>
      seq(
        alias($._bad_split_name, $.name_fragment),
        $._damage,
        optional($._split_fragments),
        $.name_fragment,
      ),
    _split_name_part: ($) =>
      seq($._split_fragments, optional(alias($.name_part, $.name_fragment))),
    _split_initial_part: ($) =>
      choice($._split_name_part, splitNameIssue($, "split_start")),
    _part_after_damage: ($) =>
      choice($._split_name_part, alias($.name_part, $.name_fragment)),
    _extra_name_part: ($) =>
      choice(
        issue($, "colon"),
        seq(
          issue($, "inner_colon"),
          choice(
            $.name_part,
            $._split_name_part,
            prec.right(seq($._damage, optional($._part_after_damage))),
          ),
        ),
      ),
    _local_part: ($) =>
      seq(
        alias($._prefix_colon, ":"),
        choice(
          field("local", $.local_name),
          seq($._damage, alias($.local_name, $.name_fragment)),
          seq(
            optional($._damage),
            choice(
              $._split_initial_part,
              issue($, "bad_start"),
              missing($, "local_name"),
            ),
          ),
        ),
        repeat($._extra_name_part),
      ),
    tag_name: qualifiedName,
    attribute_name: qualifiedName,
    attribute: ($) =>
      attribute($, $._attribute, "duplicate", issue($, "no_attr_name")),
    namespace_declaration: ($) => attribute($, $._namespace, "repeated_ns"),
    attribute_value: ($) => literalWithReferences($, "attribute", "quote_eof"),
    entity_reference: ($) =>
      seq($._entity_reference_head, closing($, ";", "semicolon")),
    _entity_reference_head: ($) => entityReference($, "&"),
    _decimal_open: ($) =>
      choice("&#", seq("&", $._damage, alias($._reference_hash, "#"))),
    _hex_open: ($) =>
      choice(
        "&#x",
        seq("&", $._damage, alias($._reference_hex, "#x")),
        seq($._decimal_open, $._damage, alias($._reference_x, "x")),
      ),
    character_reference: ($) =>
      seq($._character_reference_head, closing($, ";", "semicolon")),
    _character_reference_head: ($) =>
      choice(
        reference($, $._decimal_open, referenceDigits($, $._decimal)),
        reference($, $._hex_open, referenceDigits($, $._hex)),
      ),
    comment: ($) =>
      seq(
        $._comment_head,
        choice("-->", seq(optional("--"), issue($, "comment_eof"))),
      ),
    _comment_head: ($) =>
      seq(
        choice(
          "<!--",
          seq(
            $._markup_open,
            $._comment_start,
            choice("--", seq("-", $._damage, "-")),
          ),
        ),
        repeat(
          choice(
            $.comment_text,
            issue($, "double_hyphen"),
            ...inputProblems($),
          ),
        ),
      ),
    cdata_section: ($) =>
      seq($._cdata_head, choice(seq("]", "]", ">"), issue($, "cdata_eof"))),
    _cdata_head: ($) =>
      seq(
        $._markup_open,
        "[",
        optional($._damage),
        "CDATA",
        optional($._damage),
        "[",
        repeat(choice($._cdata_text, ...inputProblems($))),
      ),
    _cdata_text: ($) =>
      seq($._cdata_text_start, alias($._measured_text, $.cdata_text)),
    _pi_open: ($) => seq("<", optional($._damage), "?"),
    _pi_target: ($) =>
      choice(
        field("target", nameToken($, $.processing_target)),
        issue($, "reserved_target"),
        issue($, "reserved_prefix"),
        issue($, "bad_target"),
        missing($, "pi_target"),
      ),
    processing_instruction: ($) =>
      seq($._pi_head, instructionClose($, "pi_close")),
    _pi_head: ($) =>
      seq(
        $._pi_open,
        optional($._damage),
        $._pi_target,
        optional($._damage),
        optional(
          seq(
            choice(
              $._s,
              seq(
                issue($, "pi_gap"),
                alias($._measured_text, $.processing_data),
              ),
            ),
            repeat(choice($._pi_data, ...inputProblems($))),
          ),
        ),
      ),
    _pi_data: ($) =>
      seq($._pi_data_start, alias($._measured_text, $.processing_data)),
    ...contentRules(),
    ...keywordRules(),
    ...Object.assign(
      {},
      ...Object.entries(problems).map(([key, spec]) => problemRules(key, spec)),
    ),
  },
});
