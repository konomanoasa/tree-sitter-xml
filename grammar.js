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
  "mixed_star",
];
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
const dtdKeywords = {
  markup: ["<!ELEMENT", "<!ATTLIST", "<!ENTITY", "<!NOTATION", "<!--", "<?"],
  content: ["EMPTY", "ANY"],
  mixed: ["#PCDATA"],
  external: ["SYSTEM", "PUBLIC"],
  ndata: ["NDATA"],
  type: [...attributeTypes, "NOTATION"],
  default: ["#REQUIRED", "#IMPLIED", "#FIXED"],
};

const keywords = [
  "<?xml",
  "version",
  "encoding",
  "standalone",
  "<!DOCTYPE",
  ...Object.values(dtdKeywords)
    .flat()
    .filter((word) => !["<!--", "<?"].includes(word)),
];

function suffixes(word) {
  return Array.from({ length: word.length - 1 }, (_, i) => word.slice(i + 1));
}

function splitKeyword($, word) {
  return suffixes(word).map((tail) =>
    seq(
      alias(word.slice(0, -tail.length), $.keyword_fragment),
      $._damage,
      $[`_suffix_${tail}`],
    ),
  );
}

function keyword($, word) {
  return $[`_word_${word}`];
}

function keywordRules() {
  const tails = new Set(keywords.flatMap(suffixes));
  return Object.fromEntries([
    ...keywords
      .filter((word) => !dtdKeywords.content.includes(word))
      .map((word) => [
        `_word_${word}`,
        ($) => choice(word, ...splitKeyword($, word)),
      ]),
    ...Array.from(tails, (tail) => [
      `_suffix_${tail}`,
      ($) => choice(alias(tail, $.keyword_fragment), ...splitKeyword($, tail)),
    ]),
  ]);
}

function attributeTypeConflicts($) {
  return attributeTypes.flatMap((word) => {
    const matches = attributeTypes.filter((other) => other.startsWith(word));
    if (matches.length < 2) return [];
    return Array.from(word, (_, i) =>
      matches.map((type) =>
        i === 0 ? keyword($, type) : $[`_suffix_${type.slice(i)}`],
      ),
    );
  });
}

function keywordPrefix($, words) {
  const prefixes = new Set();
  for (const word of words) {
    for (let i = 1; i < word.length; i++) {
      const prefix = word.slice(0, i);
      if (!words.includes(prefix)) prefixes.add(prefix);
    }
  }
  return seq(
    choice(...Array.from(prefixes, (part) => alias(part, $.keyword_fragment))),
    $._dtd_eof,
  );
}

const problems = {
  ...Object.fromEntries(
    dtdParts.flatMap((part) => [
      [
        `no_${part}`,
        ["invalid_syntax", `missing_${part}`, ($) => $._dtd_boundary],
      ],
      [
        `eof_${part}`,
        ["incomplete_syntax", `missing_${part}`, ($) => $._dtd_eof],
      ],
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(dtdKeywords).map(([key, words]) => [
      `dtd_${key}_prefix`,
      [
        "incomplete_syntax",
        "invalid_dtd_keyword",
        ($) => keywordPrefix($, words),
      ],
    ]),
  ),
  decl_no_assignment: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_equals: ["invalid_syntax", "missing_declaration_equals"],
  decl_no_value: ["invalid_syntax", "missing_declaration_value"],
  decl_no_quote: ["invalid_syntax", "missing_declaration_quote"],
  decl_gap: ["invalid_syntax", "missing_declaration_separator"],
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
  slash_space: ["invalid_syntax", "space_in_empty_close"],
  unknown_markup: [
    "invalid_syntax",
    "invalid_markup",
    ($) =>
      prec.right(
        seq(
          $._unknown_markup,
          repeat(choice($._markup_rest, ...inputProblems($))),
          optional($._markup_close),
        ),
      ),
  ],
  markup_prefix: ["incomplete_syntax", "invalid_markup"],
  doctype_prefix: ["incomplete_syntax", "invalid_markup"],
  bad_doctype_prefix: [
    "invalid_syntax",
    "invalid_markup",
    ($) => $._doctype_prefix,
  ],
  cdata_prefix: ["incomplete_syntax", "invalid_markup"],
  outside_cdata_prefix: [
    "invalid_syntax",
    "invalid_markup",
    ($) => $._cdata_prefix,
  ],
  literal_eof: ["incomplete_syntax", "missing_literal_quote"],
  bad_doctype: ["invalid_syntax", "misplaced_doctype", ($) => $.doctype],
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
  return seq(
    choice(
      field("local", $.local_name),
      $._damaged_name,
      issue($, "bad_start"),
      seq(
        choice(field("prefix", $.prefix), issue($, "bad_prefix")),
        ":",
        choice(
          field("local", $.local_name),
          $._damaged_name,
          seq(
            $._damage,
            choice($.name_fragment, $._damaged_name, missing($, "local_name")),
          ),
          issue($, "bad_start"),
          missing($, "local_name"),
        ),
      ),
    ),
    repeat(seq(issue($, "colon"), optional($.name_part))),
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
        optional(seq($._before_equals, $._layout)),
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

function entityReference($, marker) {
  return seq(
    marker,
    optional($._damage),
    choice($._entity, missing($, "entity_name")),
    optional($._damage),
    choice(";", missing($, "semicolon")),
  );
}

function declarationValue($, keyword, value) {
  const head = choice(
    field("value", value),
    $.declaration_fragment,
    issue($, `bad_${keyword}`),
    ...(keyword === "encoding" ? [] : [issue($, `${keyword}_prefix`)]),
  );
  const damage = seq(
    choice(...inputProblems($)),
    optional($.declaration_fragment),
  );
  const quoted = ['"', "'"].map((q) =>
    seq(
      q,
      choice(
        seq(head, repeat(damage)),
        repeat1(damage),
        issue($, "decl_value_eof"),
        issue($, "empty_decl_value"),
      ),
      choice(q, issue($, "decl_quote_eof"), issue($, "decl_no_quote")),
    ),
  );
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
        seq(choice("=", issue($, "decl_no_equals")), optional($._s), value),
      ),
    ),
  );
}

function instructionClose($, part) {
  return choice(
    "?>",
    seq("?", $._damage, ">"),
    seq(
      optional("?"),
      choice(
        issue($, `eof_${part}`),
        seq(issue($, `no_${part}`), optional(alias($._instruction_angle, ">"))),
      ),
    ),
  );
}

function requiredAfterSpace($, part, body) {
  const absent = missing($, part);
  return choice(seq($._layout, choice(body, absent)), absent);
}

function group($, body, sep, requireSeparator = false) {
  const item = choice(body, missing($, "group_item"));
  const tail = seq(optional($._layout), sep, optional($._layout), item);
  return seq(
    "(",
    optional($._layout),
    item,
    requireSeparator ? repeat1(tail) : repeat(tail),
    optional($._layout),
    $._group_close,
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
    [$.particle],
    [$.children],
    [$.mixed],
    [$._bare_reason],
    [$._decl_bare_reason],
    ...attributeTypeConflicts($),
  ],
  externals: ($) => [
    $._open,
    $._start_close,
    $._empty_close,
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
    $.text,
    $._single,
    $._double,
    $.name_part,
    $._bad_start,
    $._bad_prefix,
    $._colon,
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
    $.comment_text,
    $.cdata_text,
    $.processing_target,
    $.processing_data,
    $.entity_name,
    $._decimal,
    $._hex,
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
    $._outside,
    $.notation_name,
    $.nmtoken,
    $._literal_eof,
    $._system_double,
    $._system_single,
    $._entity_double,
    $._entity_single,
    $._slash,
    $._slash_space,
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
    $.declaration_fragment,
    $.version_number,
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
    $._dtd_eof,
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
    doctype: ($) =>
      seq(
        keyword($, "<!DOCTYPE"),
        requiredAfterSpace($, "doctype_name", field("name", $.tag_name)),
        optional(seq($._layout, $.external_id)),
        optional($._layout),
        optional(seq($.internal_subset, optional($._layout))),
        choice(">", missing($, "doctype_close")),
      ),
    internal_subset: ($) =>
      seq(
        "[",
        repeat(
          choice(
            $._s,
            ...inputProblems($),
            issue($, "dtd_markup_prefix"),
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
    external_id: ($) =>
      choice(
        issue($, "dtd_external_prefix"),
        seq(keyword($, "SYSTEM"), $._system_id),
        seq(keyword($, "PUBLIC"), $._public_id, $._system_id),
      ),
    _public_id: ($) => requiredAfterSpace($, "pubid_literal", $.pubid_literal),
    _system_id: ($) =>
      requiredAfterSpace($, "system_literal", $.system_literal),
    _notation_external_id: ($) =>
      choice(
        issue($, "dtd_external_prefix"),
        seq(keyword($, "SYSTEM"), $._system_id),
        seq(keyword($, "PUBLIC"), $._public_id, $._layout, $.system_literal),
      ),
    system_literal: ($) => literal($, $._system_double, $._system_single),
    pubid_literal: ($) =>
      literal(
        $,
        /[ \r\na-zA-Z0-9\-'()+,./:=?;!*#@$_%]+/,
        /[ \r\na-zA-Z0-9\-()+,./:=?;!*#@$_%]+/,
      ),
    element_decl: ($) =>
      seq(
        keyword($, "<!ELEMENT"),
        $._dtd_tag_name,
        requiredAfterSpace(
          $,
          "content_spec",
          choice(
            field(
              "content",
              choice(...dtdKeywords.content, $.mixed, $.children),
            ),
            ...dtdKeywords.content.flatMap((word) => splitKeyword($, word)),
            issue($, "dtd_content_prefix"),
          ),
        ),
        optional($._layout),
        choice(">", missing($, "markup_close")),
      ),
    _dtd_tag_name: ($) =>
      requiredAfterSpace($, "dtd_name", field("name", $.tag_name)),
    children: ($) => seq(choice($.choice, $.sequence), optional($._quantifier)),
    _quantifier: ($) => seq(optional($._damage), choice("?", "*", "+")),
    _mixed_star: ($) => seq(optional($._damage), "*"),
    choice: ($) => group($, $.particle, "|", true),
    sequence: ($) => group($, $.particle, ","),
    particle: ($) =>
      seq(choice($.tag_name, $.choice, $.sequence), optional($._quantifier)),
    _group_close: ($) => choice(")", missing($, "group_close")),
    mixed: ($) =>
      seq(
        "(",
        optional($._layout),
        choice(keyword($, "#PCDATA"), issue($, "dtd_mixed_prefix")),
        choice(
          seq(optional($._layout), $._group_close, optional($._mixed_star)),
          seq(
            repeat1(
              seq(
                optional($._layout),
                "|",
                optional($._layout),
                choice($.tag_name, missing($, "group_item")),
              ),
            ),
            optional($._layout),
            $._group_close,
            choice($._mixed_star, missing($, "mixed_star")),
          ),
        ),
      ),
    attlist_decl: ($) =>
      seq(
        keyword($, "<!ATTLIST"),
        $._dtd_tag_name,
        repeat(seq($._layout, $.attribute_definition)),
        optional($._layout),
        choice(">", missing($, "markup_close")),
      ),
    attribute_definition: ($) =>
      seq(
        field("name", $.attribute_name),
        requiredAfterSpace($, "attribute_type", $.attribute_type),
        requiredAfterSpace($, "default_decl", $.default_decl),
      ),
    attribute_type: ($) =>
      choice(
        ...attributeTypes.map((word) => keyword($, word)),
        issue($, "dtd_type_prefix"),
        seq(
          keyword($, "NOTATION"),
          requiredAfterSpace($, "notation_list", group($, $._notation, "|")),
        ),
        group($, nameToken($, $.nmtoken), "|"),
      ),
    default_decl: ($) =>
      choice(
        keyword($, "#REQUIRED"),
        keyword($, "#IMPLIED"),
        issue($, "dtd_default_prefix"),
        seq(
          keyword($, "#FIXED"),
          requiredAfterSpace($, "default_value", $.attribute_value),
        ),
        $.attribute_value,
      ),
    _entity: ($) =>
      choice(
        field("name", nameToken($, $.entity_name)),
        issue($, "bad_entity"),
      ),
    entity_decl: ($) =>
      seq(
        keyword($, "<!ENTITY"),
        choice(
          seq(
            $._layout,
            "%",
            requiredAfterSpace($, "dtd_name", $._entity),
            requiredAfterSpace(
              $,
              "entity_definition",
              choice($.entity_value, $.external_id),
            ),
          ),
          seq(
            requiredAfterSpace($, "dtd_name", $._entity),
            requiredAfterSpace(
              $,
              "entity_definition",
              choice(
                $.entity_value,
                seq(
                  $.external_id,
                  optional(
                    seq(
                      $._layout,
                      choice(
                        issue($, "dtd_ndata_prefix"),
                        seq(
                          keyword($, "NDATA"),
                          requiredAfterSpace($, "dtd_name", $._notation),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
        optional($._layout),
        choice(">", missing($, "markup_close")),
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
    notation_decl: ($) =>
      seq(
        keyword($, "<!NOTATION"),
        requiredAfterSpace(
          $,
          "dtd_name",
          choice(
            field("name", nameToken($, $.notation_name)),
            issue($, "bad_notation"),
          ),
        ),
        requiredAfterSpace(
          $,
          "external_id",
          choice(
            alias($._notation_external_id, $.external_id),
            seq(keyword($, "PUBLIC"), $._public_id),
          ),
        ),
        optional($._layout),
        choice(">", missing($, "markup_close")),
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
        keyword($, "<?xml"),
        choice(
          seq($._version_start, $._layout, $.version_info),
          missing($, "version"),
        ),
        repeat(seq($._decl_separator, issue($, "misplaced_version"))),
        optional(
          seq(
            $._decl_separator,
            $.encoding_decl,
            repeat(
              seq(
                $._decl_separator,
                choice(
                  issue($, "misplaced_version"),
                  issue($, "misplaced_encoding"),
                ),
              ),
            ),
          ),
        ),
        optional(
          seq(
            $._decl_separator,
            $.standalone_decl,
            repeat(
              seq(
                $._decl_separator,
                choice(
                  issue($, "misplaced_version"),
                  issue($, "misplaced_encoding"),
                  issue($, "misplaced_standalone"),
                ),
              ),
            ),
          ),
        ),
        optional($._layout),
        $._declaration_close,
      ),
    _declaration_close: ($) => instructionClose($, "declaration_close"),
    _decl_separator: ($) => choice($._layout, issue($, "decl_gap")),
    version_info: ($) => declarationPart($, "version", $._version_value),
    encoding_decl: ($) => declarationPart($, "encoding", $._encoding_value),
    standalone_decl: ($) =>
      declarationPart($, "standalone", $._standalone_value),
    _version_value: ($) => declarationValue($, "version", $.version_number),
    _encoding_value: ($) => declarationValue($, "encoding", $.encoding_name),
    _standalone_value: ($) =>
      declarationValue($, "standalone", $.standalone_value),
    standalone_value: ($) => choice(alias($._yes, "yes"), alias($._no, "no")),
    _damage: ($) => repeat1(choice(...inputProblems($))),
    _quoted_gap: ($) => repeat1(seq($._damage, $._s)),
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
              $.text,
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
    _tag_head: ($) =>
      seq(
        $._open,
        "<",
        optional($._damage),
        choice(field("name", $.tag_name), missing($, "tag_name")),
        repeat(
          seq(
            choice($._layout, issue($, "gap")),
            choice($.attribute, $.namespace_declaration),
          ),
        ),
        optional($._layout),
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
        choice(
          alias($._empty_close, "/>"),
          seq(
            alias($._slash, "/"),
            repeat(choice(issue($, "slash_space"), ...inputProblems($))),
            choice(">", missing($, "tag_close")),
          ),
        ),
      ),
    end_tag: ($) =>
      seq(
        choice("</", seq("<", $._damage, "/")),
        optional($._damage),
        choice(field("name", $.tag_name), missing($, "tag_name")),
        optional($._layout),
        choice(">", missing($, "tag_close")),
      ),
    _damaged_name: ($) =>
      seq(
        repeat1(seq(alias($._split_name, $.name_fragment), $._damage)),
        $.name_fragment,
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
    character_reference: ($) =>
      seq(
        choice(
          ...[
            ["&#", $._decimal],
            ["&#x", $._hex],
          ].map(([open, digits]) =>
            seq(
              open,
              choice(
                field("digits", alias(digits, $.reference_digits)),
                issue($, "bad_number"),
                issue($, "number_prefix"),
                missing($, "reference_digits"),
              ),
            ),
          ),
        ),
        choice(";", missing($, "semicolon")),
      ),
    comment: ($) =>
      seq(
        "<!--",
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
        "<![CDATA[",
        repeat(choice($.cdata_text, ...inputProblems($))),
        choice("]]>", issue($, "cdata_eof")),
      ),
    _pi_close: ($) => instructionClose($, "pi_close"),
    _pi_open: ($) =>
      choice(
        alias(token(prec(1, "<?")), "<?"),
        seq("<", $._damage, alias(token(prec(1, "?")), "?")),
      ),
    processing_instruction: ($) =>
      seq(
        $._pi_open,
        optional($._damage),
        choice(
          field("target", nameToken($, $.processing_target)),
          issue($, "reserved_target"),
          issue($, "reserved_prefix"),
          issue($, "bad_target"),
          missing($, "pi_target"),
        ),
        optional($._damage),
        optional(
          seq($._s, repeat(choice($.processing_data, ...inputProblems($)))),
        ),
        $._pi_close,
      ),
    ...keywordRules(),
    ...Object.assign(
      {},
      ...Object.entries(problems).map(([key, spec]) => problemRules(key, spec)),
    ),
  },
});
