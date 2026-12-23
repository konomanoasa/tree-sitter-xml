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
];
const dtdItems = [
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
const attributeParts = new Set(["attribute_type", "default_decl"]);
const separatorKinds = {
  system_literal: "system",
  doctype_name: "doctype_name",
  content_spec: "unquoted",
  external_id: "unquoted",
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
const reading = {
  publicKeyword: 4055,
  keyword: 4000,
  literal: 750,
  part: 100,
  likely: 10,
  publicLiteral: 2,
  entityName: 1,
  unlikely: -20,
  bare: -200,
  stray: -300,
  wrongKeyword: -490,
  reference: -520,
  missing: -600,
  leftover: -2000,
};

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

function invalidKeyword($, words) {
  const bounded = words.filter((word) => !followedByName.has(word));
  return choice(
    ...bounded.map((word) =>
      prec.dynamic(-1, seq($[`_prefix_${word}`], $._extra_keyword_text)),
    ),
    prec(-1, seq(partialKeyword($, words), $._bad_word_rest)),
  );
}

function dtdKeywordIssue($, key) {
  return prec.dynamic(
    reading.unlikely,
    choice(issue($, `dtd_${key}_prefix`), issue($, `dtd_${key}_invalid`)),
  );
}

function atEof($) {
  return $._at_eof;
}

function missingProblems(parts, weight) {
  return Object.fromEntries(
    parts.flatMap((part) => [
      [`no_${part}`, ["invalid_syntax", `missing_${part}`, null, weight]],
      [
        `eof_${part}`,
        [
          "incomplete_syntax",
          `missing_${part}`,
          atEof,
          attributeParts.has(part) ? reading.likely : weight,
        ],
      ],
    ]),
  );
}

const problems = {
  ...missingProblems(missingParts, 0),
  ...missingProblems(dtdItems, reading.missing),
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
          ($) => invalidKeyword($, words),
        ],
      ],
    ]),
  ),
  bad_dtd_word: [
    "invalid_syntax",
    "invalid_dtd_keyword",
    ($) =>
      prec.dynamic(reading.wrongKeyword, seq(badWord($), $._bad_word_rest)),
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
    ($) => prec(-1, seq(partialKeyword($, dtdKeywords.mixed), $._at_eof)),
  ],
  misplaced_pcdata: [
    "invalid_syntax",
    "misplaced_pcdata",
    ($) => prec(-1, boundedKeyword($, "#PCDATA")),
  ],
  mixed_comma: ["invalid_syntax", "invalid_mixed_separator", () => ","],
  mixed_quantifier: [
    "invalid_syntax",
    "invalid_mixed_quantifier",
    () => choice("+", "?"),
  ],
  no_list_before_default: ["invalid_syntax", "missing_notation_list"],
  no_type_before_default: [
    "invalid_syntax",
    "missing_attribute_type",
    null,
    reading.missing,
  ],
  dtd_gap: ["invalid_syntax", "missing_dtd_separator"],
  attdef_gap: ["invalid_syntax", "missing_dtd_separator"],
  ndata_gap: ["invalid_syntax", "missing_dtd_separator"],
  system_gap: ["invalid_syntax", "missing_dtd_separator"],
  group_gap: ["invalid_syntax", "missing_group_separator"],
  mixed_gap: ["invalid_syntax", "missing_group_separator"],
  list_gap: ["invalid_syntax", "missing_group_separator"],
  no_name_before_value: ["invalid_syntax", "missing_dtd_name"],
  no_name_before_model: ["invalid_syntax", "missing_dtd_name"],
  bare_system: [
    "invalid_syntax",
    "unquoted_system_literal",
    ($) => {
      const text = alias($._system_bare, $.literal_text);
      return prec.right(seq(text, repeat(choice(text, ...inputProblems($)))));
    },
  ],
  subset_content: ["invalid_syntax", "unexpected_dtd_content"],
  dtd_text: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => prec.right(repeat1($._dtd_char)),
  ],
  attlist_text: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => prec.right(repeat1(choice($._dtd_char, $._stray_hash_start))),
  ],
  dtd_symbols: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => prec.right(repeat1($._dtd_symbol)),
  ],
  doctype_symbols: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => prec.right(repeat1($._doctype_symbol)),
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
  dtd_name_suffix: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) => seq($._dtd_suffix_start, $._measured_text),
  ],
  decl_no_assignment: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_equals: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_value: ["invalid_syntax", "missing_declaration_value"],
  decl_no_quote: ["invalid_syntax", "missing_declaration_quote"],
  decl_gap: ["invalid_syntax", "missing_declaration_separator"],
  decl_punctuation: ["invalid_syntax", "unexpected_declaration_content"],
  decl_content: [
    "invalid_syntax",
    "unexpected_declaration_content",
    ($) => $._measured_text,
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
  bad_version: ["invalid_syntax", "invalid_version", ($) => $._decl_text],
  bad_encoding: [
    "invalid_syntax",
    "invalid_encoding_name",
    ($) => $._decl_text,
  ],
  bad_standalone: ["invalid_syntax", "invalid_standalone", ($) => $._decl_text],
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
  bad_entity: ["invalid_syntax", "invalid_entity_name", "entity_name"],
  bad_notation: ["invalid_syntax", "invalid_notation_name", "notation_name"],
  pi_gap: ["invalid_syntax", "missing_pi_separator"],
  bad_target: ["invalid_syntax", "invalid_pi_target", "processing_target"],
  reserved_prefix: [
    "incomplete_syntax",
    "reserved_pi_target",
    "processing_target",
  ],
  version_prefix: ["incomplete_syntax", "invalid_version"],
  standalone_prefix: ["incomplete_syntax", "invalid_standalone"],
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
  split_colon: ["invalid_syntax", "extra_colon"],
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

function illegalReference($) {
  return seq(issue($, "illegal_pe"), $._reference_end);
}

function issue($, key) {
  return field("issue", alias($[`_${key}_issue`], $.syntax_issue));
}

function problemRules(key, spec) {
  const [outcome, reason, content, weight = 0] = spec;
  const token = `_${key}`;
  return {
    [`_${key}_issue`]: ($) =>
      prec.dynamic(weight, alias($[`_${key}_outcome`], $[outcome])),
    [`_${key}_outcome`]: ($) =>
      alias($[content ? `_${key}_reason` : token], $[reason]),
    ...(content && {
      [`_${key}_reason`]:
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
function commonContent($) {
  return [
    $.comment,
    $.processing_instruction,
    ...inputProblems($),
    issue($, "stray"),
    issue($, "unknown_markup"),
    issue($, "markup_prefix"),
  ];
}
function nameToken($, name) {
  return choice(name, alias($._damaged_name, name));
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

function declarationValue($, value) {
  return choice(
    issue($, "decl_bare"),
    issue($, "decl_no_value"),
    quotedValue(
      $,
      quoted(
        $._decl_double_fragments,
        $._decl_single_fragments,
        (quote, fragments) =>
          seq(
            quote,
            value
              ? choice(
                  seq(value, optional(fragments)),
                  fragments,
                  issue($, "decl_value_eof"),
                  issue($, "empty_decl_value"),
                )
              : optional(fragments),
            choice(
              quote,
              issue($, "decl_quote_eof"),
              issue($, "decl_no_quote"),
            ),
          ),
      ),
      issue($, "decl_value_eof"),
      issue($, "decl_no_value_after_damage"),
    ),
  );
}

function declarationFragments($, text) {
  return repeat1(
    choice(alias(text, $.declaration_fragment), ...inputProblems($)),
  );
}

function declarationPart($, item, value) {
  return choice(
    prec.right(seq(issue($, `short_${item}`), optional($._damage))),
    seq(
      choice(keyword($, item), issue($, `bad_${item}_keyword`)),
      optional($._layout),
      choice(
        issue($, "decl_equals_eof"),
        issue($, "decl_no_assignment"),
        seq(choice($._decl_assignment, issue($, "decl_no_equals")), value),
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

function stray($, ...keys) {
  return keys.map((key) => prec.dynamic(reading.stray, issue($, key)));
}

function dtdItemRules(kind, before = [], after = [], gap = "dtd_gap") {
  const separator = `_${kind}_separator`;
  const layout = `_${kind}_layout`;
  const space = ($, keys) => [$._s, ...inputProblems($), ...stray($, ...keys)];
  return {
    [separator]: ($) =>
      choice(repeat1(choice(...space($, before))), issue($, "dtd_gap")),
    [layout]: ($) => repeat1(choice(...space($, after), illegalReference($))),
    [`_${kind}_item_separator`]: ($) =>
      seq(
        $[separator],
        optional(
          seq(illegalReference($), optional($[`_${gap}`]), optional($[layout])),
        ),
      ),
    [`_${kind}_reference_item`]: ($) =>
      prec.dynamic(reading.reference, seq($[separator], illegalReference($))),
  };
}

function requiredAfterSpace(
  $,
  part,
  body,
  kind = separatorKinds[part] ?? "dtd",
) {
  const reference = $[`_${kind}_reference_item`];
  return choice(
    seq($[`_${kind}_item_separator`], body),
    part === "content_spec" || part === "external_id"
      ? seq(reference, optional($._dtd_gap))
      : reference,
    seq(optional($[`_${kind}_separator`]), missing($, part)),
  );
}

function attlistItem($, part, body) {
  const isName = part === "dtd_name";
  const separator = isName ? $._unquoted_separator : $._dtd_separator;
  const ahead = seq($[`_${part}_ahead`], optional($._dtd_layout));
  const item = seq(ahead, body);
  const afterReference = [item, $._no_item_ahead];
  if (isName) {
    afterReference.push(
      seq(
        repeat1(seq(ahead, ...stray($, "dtd_quote"))),
        choice(item, seq($._no_item_ahead, optional($._adjacent_attdef))),
      ),
    );
  }
  return choice(
    seq(separator, body),
    seq(separator, illegalReference($), choice(...afterReference)),
    seq(optional(separator), missing($, part)),
  );
}

function literalAfterKeyword($, ...literal) {
  return choice(
    seq($._literal_ahead, optional($._layout), ...literal),
    $._no_literal_ahead,
  );
}

// Keep lookahead in the name so suffix edits invalidate it.
function withSuffix($, name, ...none) {
  return seq(name, optional(choice(...stray($, "dtd_name_suffix"), ...none)));
}

function group($, first, rest) {
  return seq("(", optional($._group_layout), first, rest, $._group_close);
}

function groupTail($, separator, item) {
  return seq(separator, optional($._group_layout), item);
}

function groupItems($, body, gap = "group_gap") {
  const item = seq(body, optional($._group_layout));
  return seq(
    item,
    repeat(seq(choice($._group_references, issue($, gap)), item)),
    optional($._group_references),
  );
}

function groupSlot($, items) {
  return choice(
    seq(optional($._group_references), items),
    $._group_references,
    missing($, "group_item"),
  );
}

function contentGroup($, separator, wrongSeparator) {
  const rest = seq(
    groupTail($, separator, $._group_particle),
    repeat(
      groupTail(
        $,
        choice(separator, issue($, wrongSeparator)),
        $._group_particle,
      ),
    ),
  );
  return group($, $._group_particle, separator === "," ? optional(rest) : rest);
}

function enumeration($, item) {
  return group($, item, repeat(groupTail($, "|", item)));
}

function entityBody($, parameter) {
  const tail = optional(ndata($, parameter));
  return choice(
    seq(
      $._entity_decl_name,
      requiredAfterSpace(
        $,
        "entity_definition",
        parameter
          ? seq(choice($.entity_value, $.external_id), tail)
          : choice($.entity_value, seq($.external_id, tail)),
      ),
    ),
    seq(
      optional($._dtd_separator),
      issue($, "no_name_before_value"),
      $.entity_value,
    ),
  );
}

function ndata($, parameter) {
  return seq(
    parameter
      ? optional(choice($._dtd_tail, $._ndata_gap))
      : choice($._dtd_tail, issue($, "ndata_gap")),
    choice(
      seq($._ndata_prefix, $._invalid_ndata),
      seq(
        $._ndata_start,
        parameter ? issue($, "parameter_ndata") : $._ndata_clause,
      ),
    ),
  );
}

function quoted(double, single, body) {
  return choice(body('"', double), body("'", single));
}

function literal(
  $,
  double,
  single,
  other = [],
  content = $.literal_text,
  eof = "literal_eof",
) {
  return quoted(double, single, (quote, text) =>
    seq(
      quote,
      repeat(choice(alias(text, content), ...inputProblems($), ...other)),
      choice(quote, issue($, eof)),
    ),
  );
}

export default grammar({
  name: "xml",
  extras: () => [],
  conflicts: ($) => [
    [$.attribute_type],
    [$._dtd_item_separator, $._dtd_reference_item],
    [$._unquoted_item_separator, $._unquoted_reference_item],
    [$._doctype_name_item_separator, $._doctype_name_reference_item],
    [$._system_item_separator, $._system_reference_item],
    [$._quantifier, $._group_particle],
    [$._quantifier, $._group_references],
    [$.particle],
    [$.children],
    [$.mixed],
  ],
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
    $._single,
    $._double,
    $.name_part,
    $._bad_start,
    $._bad_prefix,
    $._split_start,
    $._split_leading_colon,
    $._prefix_colon,
    $._colon,
    $._split_colon,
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
    ...[...missingParts, ...dtdItems].map((part) => $[`_no_${part}`]),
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
    $._bad_target,
    $._bad_entity,
    $._bad_notation,
    $._version_prefix,
    $._standalone_prefix,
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
    $._decl_gap,
    $._decl_bare,
    $._decl_text,
    $._decl_double,
    $._decl_single,
    $._decl_before_equals,
    $._decl_punctuation,
    $._decl_before_value_start,
    $._decl_content_start,
    $._decl_unknown,
    $._decl_unknown_bare,
    $._version_major,
    $.encoding_name,
    $._yes,
    $._no,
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
    $._literal_ahead,
    $._no_literal_ahead,
    $._unknown_dtd_markup,
    $._bad_dtd_open,
    $._dtd_markup_rest,
    $._dtd_markup_double,
    $._dtd_markup_single,
    $._content_name,
    $._subset_content,
    $._stray_dtd_quote,
    $._dtd_suffix_start,
    $._no_dtd_suffix,
    $._system_bare,
    $._no_name_before_value,
    $._no_name_before_model,
    $._group_gap,
    $._mixed_gap,
    $._list_gap,
    $._no_list_before_default,
    $._no_type_before_default,
    $._dtd_gap,
    $._attdef_gap,
    $._attdef_start,
    $._dtd_name_ahead,
    $._attribute_type_ahead,
    $._default_decl_ahead,
    $._no_item_ahead,
    $._ndata_gap,
    $._ndata_start,
    $._ndata_prefix,
    $._parameter_marker,
    $._system_gap,
    $._supplementary_word,
    $._supplementary_hash,
    $._default_without_value,
    $._stray_symbol_start,
    $._stray_name_start,
    $._stray_hash_start,
    $._reference_end,
    $._error_sentinel,
  ],
  rules: {
    document: ($) =>
      seq(
        optional($.xml_declaration),
        repeat(choice($._misc, issue($, "doctype_prefix"))),
        optional(
          seq($.doctype, repeat(choice($._misc, ...misplacedDoctype($)))),
        ),
        choice(
          issue($, "no_root"),
          seq(
            field("root", $.element),
            repeat(
              choice(
                $._misc,
                issue($, "extra_root"),
                issue($, "extra_root_prefix"),
                ...misplacedDoctype($),
              ),
            ),
          ),
        ),
      ),
    ...dtdItemRules("dtd", ["dtd_text"], ["dtd_symbols"]),
    ...dtdItemRules(
      "unquoted",
      ["dtd_text", "dtd_quote"],
      ["dtd_symbols", "dtd_quote"],
    ),
    ...dtdItemRules(
      "doctype_name",
      ["dtd_text", "dtd_quote"],
      ["doctype_symbols", "dtd_quote"],
    ),
    ...dtdItemRules("system", [], [], "ndata_gap"),
    _dtd_char: ($) =>
      choice(
        $._dtd_symbol,
        token(prec(-1, choice('"', "'", "("))),
        token(prec(-1, nameRun)),
        $._stray_name_start,
      ),
    _dtd_symbol: ($) => choice($._doctype_symbol, token(prec(-1, /\[/))),
    _doctype_symbol: ($) =>
      choice(
        token(prec(-1, choice(/[%#|,)?*+]/, "]"))),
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
    _dtd_tail: ($) =>
      choice(seq($._layout, optional($._dtd_leftover)), $._dtd_leftover),
    _dtd_leftover: ($) => {
      const text = prec.dynamic(reading.leftover, issue($, "dtd_text"));
      const item = [illegalReference($), text];
      return seq(
        choice(...item),
        repeat(choice($._s, ...inputProblems($), ...item)),
      );
    },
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
        optional(
          seq(
            choice($._doctype_layout, issue($, "dtd_gap")),
            optional(seq($.external_id, optional($._dtd_tail))),
          ),
        ),
        optional(seq($.internal_subset, optional($._dtd_tail))),
      ),
    _doctype_name: ($) =>
      requiredAfterSpace(
        $,
        "doctype_name",
        withSuffix($, field("name", $.tag_name)),
      ),
    _doctype_layout: ($) =>
      repeat1(
        choice(
          $._s,
          ...inputProblems($),
          illegalReference($),
          ...stray($, "dtd_text", "dtd_quote"),
        ),
      ),
    internal_subset: ($) =>
      seq(
        "[",
        repeat(
          choice(
            $._s,
            ...inputProblems($),
            issue($, "dtd_markup_prefix"),
            issue($, "unknown_dtd_markup"),
            issue($, "subset_content"),
            $.element_decl,
            $.attlist_decl,
            $.entity_decl,
            $.notation_decl,
            seq($.parameter_entity_reference, $._reference_end),
            $.comment,
            $.processing_instruction,
          ),
        ),
        closing($, "]", "subset_close"),
      ),
    _system_keyword: ($) =>
      prec.dynamic(reading.keyword, boundedKeyword($, "SYSTEM")),
    _public_keyword: ($) =>
      prec.dynamic(reading.publicKeyword, boundedKeyword($, "PUBLIC")),
    external_id: ($) =>
      choice(
        $._invalid_external_id,
        seq($._system_keyword, $._system_id),
        seq($._public_keyword, $._public_id, $._system_id),
      ),
    _invalid_external_id: ($) =>
      choice(
        seq(
          choice(dtdKeywordIssue($, "system"), issue($, "bad_dtd_word")),
          literalAfterKeyword($, $.system_literal),
        ),
        seq(
          dtdKeywordIssue($, "public"),
          literalAfterKeyword(
            $,
            $.pubid_literal,
            choice($._following_system_id, $._no_literal_ahead),
          ),
        ),
      ),
    _public_id: ($) =>
      requiredAfterSpace(
        $,
        "pubid_literal",
        prec.dynamic(reading.publicLiteral, $.pubid_literal),
      ),
    _system_id: ($) =>
      requiredAfterSpace(
        $,
        "system_literal",
        choice(
          prec.dynamic(reading.likely, $.system_literal),
          prec.dynamic(reading.unlikely, issue($, "bare_system")),
        ),
      ),
    _following_system_id: ($) =>
      seq(
        $._literal_ahead,
        choice($._layout, issue($, "system_gap")),
        $.system_literal,
      ),
    _notation_external_id: ($) =>
      choice(
        $._invalid_external_id,
        seq($._system_keyword, $._system_id),
        seq(
          $._public_keyword,
          $._dtd_item_separator,
          $.pubid_literal,
          $._following_system_id,
        ),
      ),
    system_literal: ($) => literal($, $._system_double, $._system_single),
    pubid_literal: ($) =>
      literal($, $._pubid_double, $._pubid_single, [
        issue($, "bad_pubid_char"),
      ]),
    element_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ELEMENT"),
        choice(
          seq(
            $._element_name,
            requiredAfterSpace(
              $,
              "content_spec",
              choice(
                prec.dynamic(
                  reading.keyword,
                  choice(
                    $._content_model,
                    ...dtdKeywords.content.map((word) =>
                      boundedKeyword($, word),
                    ),
                    issue($, "misplaced_pcdata"),
                  ),
                ),
                dtdKeywordIssue($, "content"),
                prec.dynamic(reading.bare, issue($, "bare_content")),
                prec.dynamic(reading.wrongKeyword, $._misspelled_pcdata),
              ),
            ),
          ),
          seq(
            optional($._unquoted_separator),
            issue($, "no_name_before_model"),
            $._content_model,
          ),
        ),
        $._markup_end,
      ),
    _element_name: ($) =>
      requiredAfterSpace(
        $,
        "dtd_name",
        withSuffix($, field("name", $.tag_name), $._no_dtd_suffix),
        "unquoted",
      ),
    _content_model: ($) => field("content", choice($.mixed, $.children)),
    children: ($) => seq(choice($.choice, $.sequence), optional($._quantifier)),
    _quantifier: ($) =>
      prec.dynamic(
        reading.part,
        seq(optional($._damage), choice("?", "*", "+")),
      ),
    _mixed_quantifier: ($) => choice("*", issue($, "mixed_quantifier")),
    choice: ($) => contentGroup($, "|", "choice_comma"),
    sequence: ($) => contentGroup($, ",", "sequence_bar"),
    _group_layout: ($) =>
      repeat1(choice($._s, ...inputProblems($), ...stray($, "dtd_text"))),
    _group_references: ($) =>
      prec.right(
        seq(
          illegalReference($),
          repeat(
            choice(
              $._s,
              ...inputProblems($),
              ...stray($, "dtd_text"),
              illegalReference($),
            ),
          ),
        ),
      ),
    _group_particle: ($) =>
      groupSlot($, groupItems($, choice($.particle, $._unexpected_pcdata))),
    _unexpected_pcdata: ($) =>
      choice(issue($, "misplaced_pcdata"), $._misspelled_pcdata),
    _misspelled_pcdata: ($) =>
      prec(-1, choice(issue($, "misplaced_pcdata_prefix"), $._invalid_pcdata)),
    _invalid_pcdata: ($) =>
      choice(issue($, "dtd_mixed_invalid"), issue($, "bad_dtd_hash")),
    particle: ($) =>
      choice(
        seq(choice($.tag_name, $.choice, $.sequence), optional($._quantifier)),
        seq(choice(illegalReference($), $._unexpected_pcdata), $._quantifier),
      ),
    _group_close: ($) => closing($, ")", "group_close"),
    mixed: ($) =>
      seq(
        "(",
        optional($._group_layout),
        $._mixed_keyword,
        optional($._group_layout),
        choice(
          seq(
            optional($._group_references),
            $._group_close,
            optional(
              prec.dynamic(
                reading.part,
                seq(optional($._damage), $._mixed_quantifier),
              ),
            ),
          ),
          seq(
            choice(
              seq(optional($._group_references), $._mixed_tail),
              seq(
                choice($._group_references, issue($, "mixed_gap")),
                $._mixed_items,
              ),
            ),
            repeat($._mixed_tail),
            $._group_close,
            optional($._damage),
            choice($._mixed_quantifier, missing($, "mixed_star")),
          ),
        ),
      ),
    _mixed_keyword: ($) =>
      choice(
        boundedKeyword($, "#PCDATA"),
        issue($, "dtd_mixed_prefix"),
        $._invalid_pcdata,
      ),
    _mixed_items: ($) =>
      groupItems($, choice($.tag_name, $._unexpected_pcdata), "mixed_gap"),
    _mixed_tail: ($) =>
      groupTail(
        $,
        choice("|", issue($, "mixed_comma")),
        groupSlot($, $._mixed_items),
      ),
    _attlist_name: ($) =>
      attlistItem($, "dtd_name", withSuffix($, field("name", $.tag_name))),
    attlist_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ATTLIST"),
        $._attlist_name,
        optional($._attlist_stray),
        repeat(
          choice(
            seq(
              choice(
                seq(
                  choice($._layout, issue($, "attdef_gap")),
                  $.attribute_definition,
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
    _adjacent_attdef: ($) => seq($._attdef_start, $.attribute_definition),
    _attlist_stray: ($) => {
      const text = stray($, "attlist_text");
      return seq(
        ...text,
        repeat(seq($._adjacent_attdef, ...text)),
        optional($._adjacent_attdef),
      );
    },
    _attlist_type: ($) => attlistItem($, "attribute_type", $.attribute_type),
    _attlist_default: ($) => attlistItem($, "default_decl", $.default_decl),
    attribute_definition: ($) =>
      seq(
        withSuffix($, field("name", $.attribute_name), $._no_dtd_suffix),
        choice(
          seq($._attlist_type, $._attlist_default),
          seq(
            $._dtd_separator,
            issue($, "no_type_before_default"),
            $.default_decl,
          ),
        ),
      ),
    attribute_type: ($) =>
      choice(
        ...attributeTypes.map((word) =>
          prec.dynamic(reading.keyword, boundedKeyword($, word)),
        ),
        seq(
          choice(dtdKeywordIssue($, "type"), issue($, "bad_dtd_word")),
          optional(
            prec.dynamic(
              reading.part,
              seq(optional($._layout), $._notation_list),
            ),
          ),
        ),
        seq(
          prec.dynamic(reading.keyword, $._bounded_NOTATION),
          choice(
            issue($, "no_list_before_default"),
            seq(
              $._dtd_keyword_end,
              requiredAfterSpace($, "notation_list", $._notation_list),
            ),
          ),
        ),
        prec.dynamic(reading.keyword, enumeration($, $._enumeration_item)),
      ),
    _enumeration_item: ($) =>
      groupSlot($, groupItems($, nameToken($, $.nmtoken), "list_gap")),
    _notation_item: ($) => groupSlot($, groupItems($, $._notation, "list_gap")),
    _notation_list: ($) => enumeration($, $._notation_item),
    default_decl: ($) => {
      const value = prec.dynamic(reading.literal, $.attribute_value);
      return choice(
        prec.dynamic(
          reading.keyword,
          seq(
            $._default_without_value,
            choice(keyword($, "#REQUIRED"), keyword($, "#IMPLIED")),
          ),
        ),
        seq(
          choice(
            prec.dynamic(
              reading.keyword,
              choice(dtdKeywordIssue($, "default"), issue($, "bad_dtd_hash")),
            ),
            prec.dynamic(reading.unlikely, issue($, "bad_dtd_word")),
          ),
          literalAfterKeyword($, value),
        ),
        seq(
          prec.dynamic(reading.keyword, boundedKeyword($, "#FIXED")),
          requiredAfterSpace($, "default_value", $.attribute_value),
        ),
        value,
      );
    },
    _entity: ($) =>
      prec.dynamic(
        reading.entityName,
        choice(
          field("name", nameToken($, $.entity_name)),
          issue($, "bad_entity"),
        ),
      ),
    _entity_decl_name: ($) =>
      requiredAfterSpace($, "dtd_name", withSuffix($, $._entity)),
    entity_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ENTITY"),
        choice(
          seq(
            $._dtd_separator,
            alias($._parameter_marker, "%"),
            entityBody($, true),
          ),
          entityBody($, false),
        ),
        $._markup_end,
      ),
    _invalid_ndata: ($) =>
      prec.dynamic(
        reading.keyword,
        prec.right(
          seq(
            dtdKeywordIssue($, "ndata"),
            optional($._layout),
            optional($._notation),
          ),
        ),
      ),
    _ndata_clause: ($) =>
      prec.dynamic(
        reading.keyword,
        seq(
          keyword($, "NDATA"),
          requiredAfterSpace($, "dtd_name", $._notation),
        ),
      ),
    entity_value: ($) =>
      literal($, $._entity_double, $._entity_single, [
        $.character_reference,
        $.entity_reference,
        illegalReference($),
      ]),
    parameter_entity_reference: ($) =>
      seq($._parameter_reference_head, closing($, ";", "semicolon")),
    _parameter_reference_head: ($) => entityReference($, "%"),
    _notation: ($) =>
      choice(nameToken($, $.notation_name), issue($, "bad_notation")),
    _notation_decl_name: ($) =>
      requiredAfterSpace(
        $,
        "dtd_name",
        withSuffix(
          $,
          choice(
            field("name", nameToken($, $.notation_name)),
            issue($, "bad_notation"),
          ),
        ),
        "unquoted",
      ),
    notation_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "NOTATION"),
        $._notation_decl_name,
        requiredAfterSpace(
          $,
          "external_id",
          choice(
            alias($._notation_external_id, $.external_id),
            seq(
              $._public_keyword,
              requiredAfterSpace(
                $,
                "pubid_literal",
                seq($.pubid_literal, $._no_literal_ahead),
              ),
            ),
          ),
        ),
        $._markup_end,
      ),
    _misc: ($) =>
      choice(
        alias($._s, $.whitespace),
        ...commonContent($),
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
        repeat(seq($._version_start, $._before_version)),
        choice(
          seq(
            choice(
              seq($._version_start, $._leading_separator, $.version_info),
              missing($, "version"),
            ),
            choice(
              $._declaration_close,
              seq($._decl_separator, $._after_version),
            ),
          ),
          seq(
            repeat1(
              seq(
                $._version_damage,
                optional($._s),
                choice(...inputProblems($)),
              ),
            ),
            missing($, "version"),
            choice($._declaration_close, seq(optional($._s), $._after_version)),
          ),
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
    _before_version: ($) =>
      choice(
        seq(
          optional($._layout),
          $._decl_content_start,
          issue($, "decl_content"),
        ),
        seq($._leading_separator, issue($, "decl_unknown_item")),
      ),
    _unknown_value: ($) => declarationValue($),
    _decl_double_fragments: ($) => declarationFragments($, $._decl_double),
    _decl_single_fragments: ($) => declarationFragments($, $._decl_single),
    _leading_separator: ($) => choice($._layout, issue($, "decl_gap")),
    _decl_separator: ($) => choice($._decl_layout, issue($, "decl_gap")),
    _decl_layout: ($) =>
      repeat1(
        choice(
          $._s,
          ...inputProblems($),
          seq($._decl_content_start, issue($, "decl_content")),
        ),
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
    _version_value: ($) => declarationValue($, $._quoted_version),
    _quoted_version: ($) =>
      choice(
        field("value", $.version_number),
        issue($, "bad_version"),
        issue($, "version_prefix"),
      ),
    version_number: ($) =>
      seq(alias($._version_major, $.decimal_digits), ".", $.decimal_digits),
    decimal_digits: () => /[0-9]+/,
    _encoding_value: ($) => declarationValue($, $._quoted_encoding),
    _quoted_encoding: ($) =>
      choice(field("value", $.encoding_name), issue($, "bad_encoding")),
    _standalone_value: ($) => declarationValue($, $._quoted_standalone),
    _quoted_standalone: ($) =>
      choice(
        field("value", $.standalone_value),
        issue($, "bad_standalone"),
        issue($, "standalone_prefix"),
      ),
    standalone_value: ($) => choice(alias($._yes, "yes"), alias($._no, "no")),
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
          repeat(
            choice(
              $.element,
              seq($._text_start, alias($._measured_text, $.text)),
              $.cdata_section,
              $.character_reference,
              $.entity_reference,
              ...commonContent($),
              issue($, "stray_prefix"),
              issue($, "close_in_text"),
              issue($, "cdata_prefix"),
              ...misplacedDoctype($),
            ),
          ),
          choice(
            seq($._match, field("end_tag", $.end_tag)),
            issue($, "unclosed"),
            issue($, "interrupted"),
          ),
        ),
      ),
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
    _damaged_name: ($) => seq($._split_fragments, $.name_fragment),
    _split_name_part: ($) =>
      seq($._split_fragments, optional(alias($.name_part, $.name_fragment))),
    _split_initial_part: ($) =>
      choice($._split_name_part, splitNameIssue($, "split_start")),
    _part_after_damage: ($) =>
      choice($._split_name_part, alias($.name_part, $.name_fragment)),
    _extra_name_part: ($) =>
      choice(
        seq(
          issue($, "colon"),
          optional(choice($.name_part, $._split_name_part)),
        ),
        splitNameIssue($, "split_colon"),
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
    attribute_value: ($) =>
      literal(
        $,
        $._double,
        $._single,
        [$.character_reference, $.entity_reference, issue($, "less")],
        $.attribute_text,
        "quote_eof",
      ),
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
        repeat(
          choice(
            seq($._cdata_text_start, alias($._measured_text, $.cdata_text)),
            ...inputProblems($),
          ),
        ),
      ),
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
            repeat(
              choice(
                seq(
                  $._pi_data_start,
                  alias($._measured_text, $.processing_data),
                ),
                ...inputProblems($),
              ),
            ),
          ),
        ),
      ),
    ...keywordRules(),
    ...Object.assign(
      {},
      ...Object.entries(problems).map(([key, spec]) => problemRules(key, spec)),
    ),
  },
});
