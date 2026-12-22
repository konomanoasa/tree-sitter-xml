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
  "doctype_name",
  "group_item",
  "mixed_star",
];
const dtdParts = [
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
const dtdItemKinds = {
  doctype_name: "doctype",
  content_spec: "content",
  dtd_name: "name",
  pubid_literal: "value",
  default_value: "value",
  notation_list: "value",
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

const dtdWord =
  /[a-zA-Z0-9_.:\u0080-\ud7ff\uf900-\ufffd\u{10000}-\u{effff}-]+/u;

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
        optional($._dtd_keyword_damage),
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

function unfinishedKeyword($, words) {
  return seq(
    choice(
      ...keywordPrefixes(words).map((part) => alias(part, $.keyword_fragment)),
    ),
    $._at_eof,
  );
}

function badWord($) {
  return choice(
    alias(dtdWord, $.keyword_fragment),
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
  return choice(issue($, `dtd_${key}_prefix`), issue($, `dtd_${key}_invalid`));
}

const problems = {
  ...Object.fromEntries(
    dtdParts.flatMap((part) => [
      [
        `no_${part}`,
        [
          "invalid_syntax",
          `missing_${part}`,
          ($) => prec.dynamic(-1, $._dtd_boundary),
        ],
      ],
      [
        `eof_${part}`,
        [
          "incomplete_syntax",
          `missing_${part}`,
          ($) => prec.dynamic(-1, $._at_eof),
        ],
      ],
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
          ($) => invalidKeyword($, words),
        ],
      ],
    ]),
  ),
  bad_dtd_word: [
    "invalid_syntax",
    "invalid_dtd_keyword",
    ($) => prec.dynamic(-1, seq(badWord($), $._bad_word_rest)),
  ],
  bad_dtd_hash: [
    "invalid_syntax",
    "invalid_dtd_keyword",
    ($) =>
      seq(
        choice(
          alias(token(seq("#", optional(dtdWord))), $.keyword_fragment),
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
        seq(
          choice(
            seq("<", optional($._damage)),
            seq($._markup_open, optional("-")),
          ),
          $._at_eof,
        ),
        seq($._markup_open, unfinishedKeyword($, dtdMarkup)),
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
  no_type_before_default: ["invalid_syntax", "missing_attribute_type"],
  dtd_gap: ["invalid_syntax", "missing_dtd_separator"],
  attdef_gap: ["invalid_syntax", "missing_dtd_separator"],
  ndata_gap: ["invalid_syntax", "missing_dtd_separator"],
  system_gap: ["invalid_syntax", "missing_dtd_separator"],
  group_gap: ["invalid_syntax", "missing_group_separator"],
  no_name_before_value: ["invalid_syntax", "missing_dtd_name"],
  bare_system: [
    "invalid_syntax",
    "unquoted_system_literal",
    ($) => {
      const text = alias($._system_bare, $.literal_text);
      return prec.right(seq(text, repeat(choice(text, ...inputProblems($)))));
    },
  ],
  subset_content: ["invalid_syntax", "unexpected_dtd_content"],
  after_pe_punctuation: ["invalid_syntax", "unexpected_dtd_content"],
  before_value_text: ["invalid_syntax", "unexpected_dtd_content"],
  content_punctuation: ["invalid_syntax", "unexpected_dtd_content"],
  doctype_punctuation: ["invalid_syntax", "unexpected_dtd_content"],
  dtd_quote: [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) =>
      choice(
        $._stray_dtd_quote,
        literal($, $._system_double, $._system_single),
      ),
  ],
  dtd_punctuation: ["invalid_syntax", "unexpected_dtd_content"],
  dtd_name_suffix: ["invalid_syntax", "unexpected_dtd_content"],
  doctype_content: dtdContent(/[^ \t\r\n<>]/, "_doctype_rest"),
  dtd_content: dtdContent(/[^ \t\r\n<>\]]/, "_dtd_rest"),
  decl_no_assignment: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_equals: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_value: ["invalid_syntax", "missing_declaration_value"],
  decl_no_quote: ["invalid_syntax", "missing_declaration_quote"],
  decl_gap: ["invalid_syntax", "missing_declaration_separator"],
  decl_punctuation: ["invalid_syntax", "unexpected_declaration_content"],
  decl_before_value: ["invalid_syntax", "unexpected_declaration_content"],
  decl_content: ["invalid_syntax", "unexpected_declaration_content"],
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
      return prec.right(
        choice(
          $._decl_bare,
          seq(
            optional(fragment),
            repeat1(seq(choice(...inputProblems($)), optional(fragment))),
          ),
        ),
      );
    },
  ],
  bad_version_keyword: ["invalid_syntax", "invalid_declaration_keyword"],
  bad_encoding_keyword: ["invalid_syntax", "invalid_declaration_keyword"],
  bad_standalone_keyword: ["invalid_syntax", "invalid_declaration_keyword"],
  short_version: ["incomplete_syntax", "invalid_declaration_keyword"],
  short_encoding: ["incomplete_syntax", "invalid_declaration_keyword"],
  short_standalone: ["incomplete_syntax", "invalid_declaration_keyword"],
  decl_equals_eof: ["incomplete_syntax", "missing_declaration_equals"],
  decl_value_eof: ["incomplete_syntax", "missing_declaration_value"],
  empty_decl_value: ["invalid_syntax", "missing_declaration_value"],
  decl_quote_eof: ["incomplete_syntax", "missing_declaration_quote"],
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
  literal_eof: ["incomplete_syntax", "missing_literal_quote"],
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
  outside: [
    "invalid_syntax",
    "text_outside_root",
    ($) => alias($._outside, $.text),
  ],
  bad_version: ["invalid_syntax", "invalid_version", ($) => $._decl_text],
  bad_encoding: [
    "invalid_syntax",
    "invalid_encoding_name",
    ($) => $._decl_text,
  ],
  bad_standalone: ["invalid_syntax", "invalid_standalone", ($) => $._decl_text],
  ...Object.fromEntries(
    missingParts.flatMap((part) => [
      [`no_${part}`, ["invalid_syntax", `missing_${part}`]],
      [`eof_${part}`, ["incomplete_syntax", `missing_${part}`]],
    ]),
  ),
  bad_number: [
    "invalid_syntax",
    "invalid_character_reference",
    ($) => alias($._bad_number, $.reference_digits),
  ],
  number_prefix: [
    "incomplete_syntax",
    "invalid_character_reference",
    ($) => alias($._number_prefix, $.reference_digits),
  ],
  bad_entity: [
    "invalid_syntax",
    "invalid_entity_name",
    ($) => alias($._bad_entity, $.entity_name),
  ],
  bad_notation: [
    "invalid_syntax",
    "invalid_notation_name",
    ($) => alias($._bad_notation, $.notation_name),
  ],
  pi_gap: ["invalid_syntax", "missing_pi_separator"],
  bad_target: [
    "invalid_syntax",
    "invalid_pi_target",
    ($) => alias($._bad_target, $.processing_target),
  ],
  reserved_prefix: [
    "incomplete_syntax",
    "reserved_pi_target",
    ($) => alias($._reserved_prefix, $.processing_target),
  ],
  version_prefix: ["incomplete_syntax", "invalid_version"],
  standalone_prefix: ["incomplete_syntax", "invalid_standalone"],
  reserved_target: [
    "invalid_syntax",
    "reserved_pi_target",
    ($) => alias($._reserved_target, $.processing_target),
  ],
  close_in_text: ["invalid_syntax", "cdata_close_in_text"],
  double_hyphen: [
    "invalid_syntax",
    "double_hyphen_in_comment",
    ($) => prec.right(repeat1($._double_hyphen)),
  ],
  comment_eof: ["incomplete_syntax", "missing_comment_close"],
  cdata_eof: ["incomplete_syntax", "missing_cdata_close"],
  outside_cdata: [
    "invalid_syntax",
    "cdata_outside_root",
    ($) => $.cdata_section,
  ],
  partial_tag: ["incomplete_syntax", "missing_tag_close"],
  bad_start: ["invalid_syntax", "invalid_name_start"],
  bad_prefix: ["invalid_syntax", "invalid_name_start"],
  colon: ["invalid_syntax", "extra_colon"],
  split_colon: ["invalid_syntax", "extra_colon"],
  gap: ["invalid_syntax", "missing_attribute_separator"],
  no_equals: ["invalid_syntax", "missing_equals"],
  quote_eof: ["incomplete_syntax", "missing_attribute_quote"],
  less: ["invalid_syntax", "less_than_in_attribute"],
  bare: [
    "invalid_syntax",
    "unquoted_attribute_value",
    ($) =>
      prec.right(
        repeat1(choice(alias($._bare, $.attribute_text), ...inputProblems($))),
      ),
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

function issue($, key) {
  return field("issue", alias($[`_${key}_issue`], $.syntax_issue));
}

function problemRules(key, spec) {
  const [outcome, reason, content] = spec;
  return {
    [`_${key}_issue`]: ($) => alias($[`_${key}_outcome`], $[outcome]),
    [`_${key}_outcome`]: ($) =>
      alias($[content ? `_${key}_reason` : `_${key}`], $[reason]),
    ...(content ? { [`_${key}_reason`]: content } : {}),
  };
}

function missing($, part) {
  return choice(issue($, `no_${part}`), issue($, `eof_${part}`));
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

function qualifiedName($) {
  return choice(
    field("local", $.local_name),
    seq(issue($, "bad_start"), repeat($._extra_name_part)),
    seq($._split_name_part, optional($._local_part)),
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
              seq(optional($._quoted_gap), field("value", $.attribute_value)),
              issue($, "bare"),
              missing($, "attribute_value"),
            ),
          ),
        ),
      ),
    ),
  );
}

function reference($, open, body) {
  return seq(
    open,
    optional($._damage),
    body,
    optional($._damage),
    choice(";", missing($, "semicolon")),
  );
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

function declarationValue($, keyword, value) {
  const quoted = ['"', "'"].map((q) => {
    const fragment = alias(
      q === '"' ? $._decl_double : $._decl_single,
      $.declaration_fragment,
    );
    const close = choice(
      q,
      issue($, "decl_quote_eof"),
      issue($, "decl_no_quote"),
    );
    if (!keyword)
      return seq(q, repeat(choice(fragment, ...inputProblems($))), close);
    const damage = seq(choice(...inputProblems($)), optional(fragment));
    const head = choice(
      field("value", value),
      fragment,
      issue($, `bad_${keyword}`),
      ...(keyword === "encoding" ? [] : [issue($, `${keyword}_prefix`)]),
    );
    return seq(
      q,
      choice(
        seq(head, repeat(damage)),
        repeat1(damage),
        issue($, "decl_value_eof"),
        issue($, "empty_decl_value"),
      ),
      close,
    );
  });
  return choice(
    issue($, "decl_value_eof"),
    issue($, "decl_no_value"),
    issue($, "decl_bare"),
    seq(optional($._quoted_gap), choice(...quoted)),
  );
}

function declarationPart($, item, value) {
  return choice(
    issue($, `short_${item}`),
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

function dtdContent(first, rest) {
  return [
    "invalid_syntax",
    "unexpected_dtd_content",
    ($) =>
      prec.dynamic(
        -1,
        seq(
          choice(token(prec(-1, first)), $._supplementary_char),
          optional($[rest]),
        ),
      ),
  ];
}

function dtdEnd($, part, ...items) {
  const markup = part === "markup_close";
  const layout = markup ? $._layout : $._markup_layout;
  const tail = markup
    ? choice(issue($, "dtd_content"), issue($, "illegal_pe"))
    : issue($, "doctype_content");
  return seq(
    repeat(choice(seq(optional(layout), tail), ...items)),
    optional(layout),
    choice(">", missing($, part)),
  );
}

function markupLayout($, ...extra) {
  return repeat1(
    choice($._s, ...inputProblems($), ...extra, issue($, "illegal_pe")),
  );
}

function itemSeparator($, separator, layout) {
  return seq(
    separator,
    optional(seq(issue($, "illegal_pe"), optional(layout))),
  );
}

function keywordItemRules(kind, extra) {
  const separator = `_${kind}_separator`;
  const layout = `_${kind}_layout`;
  return {
    [separator]: ($) =>
      choice(
        repeat1(choice($._s, ...inputProblems($), extra($))),
        issue($, "dtd_gap"),
      ),
    [`_${kind}_item_separator`]: ($) =>
      itemSeparator($, $[separator], $[layout]),
    [`_${kind}_reference_item`]: ($) => {
      const item = seq($[separator], issue($, "illegal_pe"));
      const end = choice($._dtd_boundary, $._at_eof);
      // A content model is the final item. Keep a fallback for an unreadable tail.
      if (kind === "content")
        return choice(
          prec.dynamic(-1, item),
          seq(item, optional($[layout]), end),
        );
      return seq(item, optional(seq($[layout], end)));
    },
  };
}

function requiredAfterSpace($, part, body, beforeItem) {
  const kind = dtdItemKinds[part] ?? "dtd";
  if (part === "dtd_name" || part === "doctype_name")
    body = seq(body, optional(issue($, "dtd_name_suffix")));
  return choice(
    seq(beforeItem ?? $[`_${kind}_item_separator`], body),
    $[`_${kind}_reference_item`],
    seq(optional($[`_${kind}_separator`]), missing($, part)),
  );
}

function declarationItem($, part, body) {
  // An explicit name or definition can carry its own recovery penalty.
  return requiredAfterSpace($, part, prec.dynamic(2, body));
}

function group($, first, rest) {
  return seq("(", optional($._layout), first, rest, $._group_close);
}

function groupTail($, separator, item) {
  return seq(separator, optional($._layout), item);
}

function groupItems($, body) {
  const item = seq(body, optional($._layout));
  return seq(
    item,
    repeat(seq($._group_join, item)),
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
      declarationItem(
        $,
        "entity_definition",
        parameter
          ? seq(choice($.entity_value, $.external_id), tail)
          : choice($.entity_value, seq($.external_id, tail)),
      ),
    ),
    seq($._name_separator, issue($, "no_name_before_value"), $.entity_value),
  );
}

function ndata($, parameter) {
  return seq(
    parameter
      ? optional($._markup_layout)
      : choice($._markup_layout, issue($, "ndata_gap")),
    choice(
      seq($._ndata_prefix, $._invalid_ndata),
      seq(
        $._ndata_start,
        parameter ? issue($, "parameter_ndata") : $._ndata_clause,
      ),
    ),
  );
}

function literal($, double, single, other = []) {
  return choice(
    ...[
      ['"', double],
      ["'", single],
    ].map(([q, text]) =>
      seq(
        q,
        repeat(
          choice(alias(text, $.literal_text), ...inputProblems($), ...other),
        ),
        choice(q, issue($, "literal_eof")),
      ),
    ),
  );
}

export default grammar({
  name: "xml",
  extras: () => [],
  conflicts: ($) => [
    [$._invalid_external_id],
    [$._invalid_ndata],
    [$.attribute_type],
    [$.default_decl],
    [$._markup_end, $.entity_decl],
    [$._dtd_item_separator, $._dtd_reference_item],
    [$._doctype_item_separator, $._doctype_reference_item],
    [$._content_item_separator, $._content_reference_item],
    [$._name_item_separator, $._name_reference_item],
    [$._element_name_separator, $._name_reference_item],
    [$._value_item_separator, $._value_reference_item],
    [$._quantifier, $._group_particle],
    [$._quantifier, $._group_references],
    [$.particle],
    [$.children],
    [$.mixed],
    [$._bare_reason],
    [$._decl_bare_reason],
  ],
  externals: ($) => [
    $._open,
    $._start_close,
    $._match,
    $._stray,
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
    $.text,
    $._single,
    $._double,
    $.name_part,
    $._bad_start,
    $._bad_prefix,
    $._prefix_colon,
    $._colon,
    $._split_colon,
    $._gap,
    $._before_equals,
    $._no_equals,
    $._bare,
    $._quote_eof,
    $._less,
    $._bad_char,
    $._decode,
    $._duplicate_prefix,
    $._repeated_ns_prefix,
    $._partial_tag,
    ...missingParts.flatMap((key) => [$[`_no_${key}`], $[`_eof_${key}`]]),
    $._comment_start,
    $.comment_text,
    $._cdata_text_start,
    $.cdata_text,
    $.processing_target,
    $._pi_gap,
    $._pi_data_start,
    $.processing_data,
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
    $._comment_eof,
    $._cdata_eof,
    $._declaration,
    $._version_start,
    $._version_damage,
    $._outside,
    $.notation_name,
    $.nmtoken,
    $._literal_eof,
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
    $._decl_before_value,
    $._decl_content_start,
    $._decl_content,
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
    $._decl_equals_eof,
    $._decl_value_eof,
    $._decl_quote_eof,
    $._empty_decl_value,
    $._dtd_boundary,
    $._at_eof,
    $._dtd_keyword_end,
    $._dtd_keyword_damage,
    $._unknown_dtd_markup,
    $._bad_dtd_open,
    $._dtd_markup_rest,
    $._dtd_markup_double,
    $._dtd_markup_single,
    $._content_name,
    $._dtd_rest,
    $._subset_content,
    $._after_pe_punctuation,
    $._before_value_text,
    $._doctype_punctuation,
    $._stray_dtd_quote,
    $._content_punctuation,
    $._dtd_punctuation,
    $._dtd_name_suffix,
    $._doctype_rest,
    $._system_bare,
    $._no_name_before_value,
    $._group_gap,
    $._no_list_before_default,
    $._no_type_before_default,
    $._dtd_gap,
    $._attdef_gap,
    $._ndata_gap,
    $._ndata_start,
    $._ndata_prefix,
    $._parameter_marker,
    $._system_gap,
    $._supplementary_word,
    $._supplementary_hash,
    $._default_without_value,
    $._supplementary_char,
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
    ...keywordItemRules("doctype", ($) => $._before_doctype_name),
    ...keywordItemRules("content", ($) => $._before_content_spec),
    ...keywordItemRules("name", ($) => issue($, "dtd_punctuation")),
    ...keywordItemRules("value", ($) => issue($, "before_value_text")),
    _before_doctype_name: ($) =>
      choice(issue($, "doctype_punctuation"), issue($, "dtd_quote")),
    _before_content_spec: ($) =>
      prec.dynamic(
        1,
        choice(issue($, "content_punctuation"), issue($, "dtd_quote")),
      ),
    _doctype_layout: ($) => markupLayout($, $._before_doctype_name),
    _content_layout: ($) => markupLayout($, $._before_content_spec),
    _name_layout: ($) => markupLayout($, issue($, "dtd_punctuation")),
    _value_layout: ($) =>
      seq(
        choice(
          $._markup_layout,
          seq(issue($, "after_pe_punctuation"), optional($._markup_layout)),
        ),
        repeat(seq(issue($, "dtd_punctuation"), optional($._markup_layout))),
      ),
    _dtd_item_separator: ($) =>
      itemSeparator($, $._dtd_separator, $._markup_layout),
    _dtd_reference_item: ($) => seq($._dtd_separator, issue($, "illegal_pe")),
    _markup_open: ($) =>
      seq("<", optional($._damage), "!", optional($._damage)),
    _dtd_markup_literal: ($) =>
      choice(
        ...[
          ['"', $._dtd_markup_double],
          ["'", $._dtd_markup_single],
        ].map(([delimiter, text]) =>
          prec.right(
            seq(
              delimiter,
              repeat(
                choice(alias(text, $.markup_fragment), ...inputProblems($)),
              ),
              optional(delimiter),
            ),
          ),
        ),
      ),
    _markup_end: ($) => dtdEnd($, "markup_close"),
    _doctype_end: ($) => dtdEnd($, "doctype_close"),
    _dtd_separator: ($) => choice($._layout, issue($, "dtd_gap")),
    doctype: ($) =>
      seq(
        $._markup_open,
        keyword($, "DOCTYPE"),
        requiredAfterSpace($, "doctype_name", field("name", $.tag_name)),
        optional(seq($._markup_layout, $.external_id)),
        optional(seq(optional($._markup_layout), $.internal_subset)),
        $._doctype_end,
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
            $.parameter_entity_reference,
            $.comment,
            $.processing_instruction,
          ),
        ),
        choice("]", missing($, "subset_close")),
      ),
    // Resolve the keyword against a possible name before choosing the literals.
    _system_keyword: ($) => prec.dynamic(3, boundedKeyword($, "SYSTEM")),
    _public_keyword: ($) => prec.dynamic(3, boundedKeyword($, "PUBLIC")),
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
          optional(seq(optional($._layout), $.system_literal)),
        ),
        seq(
          dtdKeywordIssue($, "public"),
          optional(
            seq(
              optional($._layout),
              $.pubid_literal,
              optional($._following_system_id),
            ),
          ),
        ),
      ),
    _public_id: ($) => requiredAfterSpace($, "pubid_literal", $.pubid_literal),
    _system_id: ($) =>
      requiredAfterSpace(
        $,
        "system_literal",
        choice($.system_literal, issue($, "bare_system")),
      ),
    _following_system_id: ($) =>
      seq(choice($._layout, issue($, "system_gap")), $.system_literal),
    _notation_external_id: ($) =>
      choice(
        $._invalid_external_id,
        seq($._system_keyword, $._system_id),
        seq($._public_keyword, $._public_id, $._following_system_id),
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
        $._element_name,
        requiredAfterSpace(
          $,
          "content_spec",
          choice(
            prec.dynamic(
              2,
              choice(
                field("content", choice($.mixed, $.children)),
                ...dtdKeywords.content.map((word) => boundedKeyword($, word)),
              ),
            ),
            dtdKeywordIssue($, "content"),
            issue($, "bare_content"),
            $._unexpected_pcdata,
          ),
        ),
        $._markup_end,
      ),
    _dtd_tag_name: ($) =>
      requiredAfterSpace($, "dtd_name", field("name", $.tag_name)),
    _element_name: ($) =>
      requiredAfterSpace(
        $,
        "dtd_name",
        field("name", $.tag_name),
        $._element_name_separator,
      ),
    _element_name_separator: ($) =>
      itemSeparator(
        $,
        $._name_separator,
        choice($._element_name_layout, $._dtd_gap),
      ),
    _element_name_layout: ($) =>
      markupLayout(
        $,
        issue($, "dtd_punctuation"),
        // After a reference, punctuation can introduce a name or a content model.
        prec.dynamic(3, issue($, "content_punctuation")),
      ),
    children: ($) => seq(choice($.choice, $.sequence), optional($._quantifier)),
    _quantifier: ($) => seq(optional($._damage), choice("?", "*", "+")),
    _mixed_quantifier: ($) => choice("*", issue($, "mixed_quantifier")),
    choice: ($) => contentGroup($, "|", "choice_comma"),
    sequence: ($) => contentGroup($, ",", "sequence_bar"),
    _markup_layout: ($) => markupLayout($),
    _group_references: ($) =>
      prec.right(seq(issue($, "illegal_pe"), optional($._markup_layout))),
    _group_join: ($) => choice($._group_references, issue($, "group_gap")),
    _group_particle: ($) =>
      groupSlot($, groupItems($, choice($.particle, $._unexpected_pcdata))),
    _unexpected_pcdata: ($) =>
      choice(issue($, "misplaced_pcdata"), prec(-1, $._invalid_pcdata)),
    _invalid_pcdata: ($) =>
      choice(dtdKeywordIssue($, "mixed"), issue($, "bad_dtd_hash")),
    particle: ($) =>
      choice(
        seq(choice($.tag_name, $.choice, $.sequence), optional($._quantifier)),
        seq(
          choice(issue($, "illegal_pe"), $._unexpected_pcdata),
          $._quantifier,
        ),
      ),
    _group_close: ($) => choice(")", missing($, "group_close")),
    mixed: ($) =>
      seq(
        "(",
        optional($._layout),
        choice(boundedKeyword($, "#PCDATA"), $._invalid_pcdata),
        optional($._layout),
        choice(
          seq(
            optional($._group_references),
            $._group_close,
            optional(seq(optional($._damage), $._mixed_quantifier)),
          ),
          seq(
            choice(
              seq(optional($._group_references), $._mixed_tail),
              seq($._group_join, $._mixed_items),
            ),
            repeat($._mixed_tail),
            $._group_close,
            optional($._damage),
            choice($._mixed_quantifier, missing($, "mixed_star")),
          ),
        ),
      ),
    _mixed_items: ($) =>
      groupItems($, choice($.tag_name, $._unexpected_pcdata)),
    _mixed_tail: ($) =>
      groupTail(
        $,
        choice("|", issue($, "mixed_comma")),
        groupSlot($, $._mixed_items),
      ),
    attlist_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ATTLIST"),
        $._dtd_tag_name,
        dtdEnd(
          $,
          "markup_close",
          seq(
            choice($._layout, issue($, "attdef_gap")),
            $.attribute_definition,
          ),
        ),
      ),
    attribute_definition: ($) =>
      seq(
        field("name", $.attribute_name),
        choice(
          seq(
            requiredAfterSpace($, "attribute_type", $.attribute_type),
            requiredAfterSpace($, "default_decl", $.default_decl),
          ),
          seq(
            $._dtd_separator,
            issue($, "no_type_before_default"),
            $.default_decl,
          ),
        ),
      ),
    attribute_type: ($) =>
      choice(
        ...attributeTypes.map((word) => boundedKeyword($, word)),
        seq(
          choice(dtdKeywordIssue($, "type"), issue($, "bad_dtd_word")),
          optional(seq(optional($._layout), $._notation_list)),
        ),
        seq(
          $._bounded_NOTATION,
          choice(
            issue($, "no_list_before_default"),
            seq(
              $._dtd_keyword_end,
              requiredAfterSpace($, "notation_list", $._notation_list),
            ),
          ),
        ),
        enumeration($, $._enumeration_item),
      ),
    _enumeration_item: ($) =>
      groupSlot($, groupItems($, nameToken($, $.nmtoken))),
    _notation_item: ($) => groupSlot($, groupItems($, $._notation)),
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
            issue($, "bad_dtd_hash"),
            issue($, "bad_dtd_word"),
          ),
          optional(seq(optional($._layout), $.attribute_value)),
        ),
        seq(
          boundedKeyword($, "#FIXED"),
          requiredAfterSpace($, "default_value", $.attribute_value),
        ),
        $.attribute_value,
      ),
    _entity: ($) =>
      choice(
        field("name", nameToken($, $.entity_name)),
        issue($, "bad_entity"),
      ),
    _entity_decl_name: ($) => declarationItem($, "dtd_name", $._entity),
    entity_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "ENTITY"),
        choice(
          seq(
            $._name_separator,
            alias($._parameter_marker, "%"),
            entityBody($, true),
          ),
          entityBody($, false),
        ),
        $._markup_end,
      ),
    _invalid_ndata: ($) =>
      prec.dynamic(
        1,
        seq(dtdKeywordIssue($, "ndata"), optional(seq($._layout, $._notation))),
      ),
    _ndata_clause: ($) =>
      prec.dynamic(
        2,
        seq(
          keyword($, "NDATA"),
          requiredAfterSpace($, "dtd_name", $._notation),
        ),
      ),
    entity_value: ($) =>
      literal($, $._entity_double, $._entity_single, [
        $.character_reference,
        $.entity_reference,
        issue($, "illegal_pe"),
      ]),
    parameter_entity_reference: ($) => entityReference($, "%"),
    _notation: ($) =>
      choice(nameToken($, $.notation_name), issue($, "bad_notation")),
    _notation_decl_name: ($) =>
      declarationItem(
        $,
        "dtd_name",
        choice(
          field("name", nameToken($, $.notation_name)),
          issue($, "bad_notation"),
        ),
      ),
    notation_decl: ($) =>
      seq(
        $._markup_open,
        keyword($, "NOTATION"),
        $._notation_decl_name,
        declarationItem(
          $,
          "external_id",
          choice(
            alias($._notation_external_id, $.external_id),
            prec.dynamic(3, seq($._public_keyword, $._public_id)),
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
            // Damage before a missing version also separates the next item.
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
    _unknown_value: ($) => declarationValue($, null, null),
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
            issue($, "decl_before_value"),
            optional($._s),
          ),
        ),
      ),
    version_info: ($) => declarationPart($, "version", $._version_value),
    encoding_decl: ($) => declarationPart($, "encoding", $._encoding_value),
    standalone_decl: ($) =>
      declarationPart($, "standalone", $._standalone_value),
    _version_value: ($) => declarationValue($, "version", $.version_number),
    version_number: ($) =>
      seq(alias($._version_major, $.decimal_digits), ".", $.decimal_digits),
    decimal_digits: () => /[0-9]+/,
    _encoding_value: ($) => declarationValue($, "encoding", $.encoding_name),
    _standalone_value: ($) =>
      declarationValue($, "standalone", $.standalone_value),
    standalone_value: ($) => choice(alias($._yes, "yes"), alias($._no, "no")),
    _damage: ($) => repeat1(choice(...inputProblems($))),
    _extra_keyword_text: ($) =>
      seq(
        repeat1(seq($._dtd_keyword_damage, $._damage, badWord($))),
        $._dtd_keyword_end,
      ),
    _bad_word_rest: ($) => choice($._dtd_keyword_end, $._extra_keyword_text),
    _quoted_gap: ($) =>
      prec.dynamic(1, seq(repeat1(seq($._damage, $._s)), optional($._damage))),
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
              seq($._text_start, $.text),
              $.cdata_section,
              $.character_reference,
              $.entity_reference,
              ...commonContent($),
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
        choice(">", missing($, "tag_close")),
      ),
    end_tag: ($) =>
      seq(
        "<",
        optional($._damage),
        "/",
        optional($._damage),
        choice(field("name", $.tag_name), missing($, "tag_name")),
        repeat(choice($._s, issue($, "end_tag_content"), ...inputProblems($))),
        choice(">", missing($, "tag_close")),
      ),
    _split_fragments: ($) =>
      repeat1(
        prec.right(seq(alias($._split_name, $.name_fragment), $._damage)),
      ),
    _damaged_name: ($) => seq($._split_fragments, $.name_fragment),
    _split_name_part: ($) =>
      seq($._split_fragments, optional(alias($.name_part, $.name_fragment))),
    _part_after_damage: ($) =>
      choice($._split_name_part, alias($.name_part, $.name_fragment)),
    _extra_name_part: ($) =>
      choice(
        seq(
          issue($, "colon"),
          optional(choice($.name_part, $._split_name_part)),
        ),
        prec.right(
          seq(
            issue($, "split_colon"),
            $._damage,
            optional($._part_after_damage),
          ),
        ),
      ),
    _local_part: ($) =>
      seq(
        alias($._prefix_colon, ":"),
        choice(
          field("local", $.local_name),
          $._split_name_part,
          seq(
            $._damage,
            choice($._part_after_damage, missing($, "local_name")),
          ),
          issue($, "bad_start"),
          missing($, "local_name"),
        ),
        repeat($._extra_name_part),
      ),
    tag_name: qualifiedName,
    attribute_name: qualifiedName,
    attribute: ($) =>
      attribute($, $._attribute, "duplicate", issue($, "no_attr_name")),
    namespace_declaration: ($) => attribute($, $._namespace, "repeated_ns"),
    attribute_value: ($) =>
      choice(
        ...[
          ['"', $._double],
          ["'", $._single],
        ].map(([quote, text]) =>
          seq(
            quote,
            repeat(
              choice(
                alias(text, $.attribute_text),
                $.character_reference,
                $.entity_reference,
                issue($, "less"),
                ...inputProblems($),
              ),
            ),
            choice(quote, issue($, "quote_eof")),
          ),
        ),
      ),
    entity_reference: ($) => entityReference($, "&"),
    _decimal_open: ($) =>
      choice("&#", seq("&", $._damage, alias($._reference_hash, "#"))),
    _hex_open: ($) =>
      choice(
        "&#x",
        seq("&", $._damage, alias($._reference_hex, "#x")),
        seq($._decimal_open, $._damage, alias($._reference_x, "x")),
      ),
    _decimal_reference_digits: ($) => referenceDigits($, $._decimal),
    _hex_reference_digits: ($) => referenceDigits($, $._hex),
    character_reference: ($) =>
      choice(
        reference($, $._decimal_open, $._decimal_reference_digits),
        reference($, $._hex_open, $._hex_reference_digits),
      ),
    comment: ($) =>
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
        choice("-->", seq(optional("--"), issue($, "comment_eof"))),
      ),
    cdata_section: ($) =>
      seq(
        $._markup_open,
        "[",
        optional($._damage),
        "CDATA",
        optional($._damage),
        "[",
        repeat(
          choice(seq($._cdata_text_start, $.cdata_text), ...inputProblems($)),
        ),
        choice(seq("]", "]", ">"), issue($, "cdata_eof")),
      ),
    _pi_close: ($) => instructionClose($, "pi_close"),
    _pi_open: ($) => seq("<", optional($._damage), "?"),
    _pi_target: ($) =>
      choice(
        field("target", nameToken($, $.processing_target)),
        issue($, "reserved_target"),
        issue($, "reserved_prefix"),
        issue($, "bad_target"),
        missing($, "pi_target"),
      ),
    _pi_body: ($) =>
      seq(
        choice($._s, seq(issue($, "pi_gap"), $.processing_data)),
        repeat(
          choice(seq($._pi_data_start, $.processing_data), ...inputProblems($)),
        ),
      ),
    processing_instruction: ($) =>
      seq(
        $._pi_open,
        optional($._damage),
        $._pi_target,
        optional($._damage),
        optional($._pi_body),
        $._pi_close,
      ),
    ...keywordRules(),
    ...Object.assign(
      {},
      ...Object.entries(problems).map(([key, spec]) => problemRules(key, spec)),
    ),
  },
});
