(tag_name
  [
    (local_name)
    (name_part)
    (name_fragment)
  ] @tag)

(attribute_name
  [
    (local_name)
    (name_part)
    (name_fragment)
  ] @tag.attribute)

[
  "version"
  "encoding"
  "standalone"
] @tag.attribute

(prefix) @module

[
  (start_tag
    [
      "<"
      ">"
    ] @tag.delimiter)
  (end_tag
    [
      "<"
      "/"
      ">"
    ] @tag.delimiter)
  (empty_element_tag
    [
      "<"
      "/"
      ">"
    ] @tag.delimiter)
]

[
  "="
  "*"
  "+"
] @operator

[
  (particle
    "?" @operator)
  (children
    "?" @operator)
  (invalid_mixed_quantifier
    "?" @operator)
]

(version_number
  _ @string)

[
  (attribute_text)
  (literal_text)
  (declaration_fragment)
  (encoding_name)
  "yes"
  "no"
] @string

[
  "\""
  "'"
] @punctuation.delimiter

[
  (reference_digits)
  (reference_digit_fragment)
  "&"
  "&#"
  "&#x"
  ";"
] @character.special

(character_reference
  [
    "#"
    "#x"
    "x"
  ] @character.special)

(entity_reference
  [
    (entity_name
      !issue) @character.special
    (entity_name
      (name_fragment) @character.special)
    (syntax_issue
      (invalid_syntax
        (invalid_entity_name
          [
            (entity_name
              !issue) @character.special
            (entity_name
              (name_fragment) @character.special)
          ])))
  ])

(parameter_entity_reference
  [
    "%" @character.special
    (entity_name
      !issue) @character.special
    (entity_name
      (name_fragment) @character.special)
    (syntax_issue
      (invalid_syntax
        (invalid_entity_name
          [
            (entity_name
              !issue) @character.special
            (entity_name
              (name_fragment) @character.special)
          ])))
  ])

[
  (comment_text)
  "<!--"
  "-->"
  "--"
] @comment

(comment
  [
    "<"
    "!"
    "-"
  ] @comment)

[
  (processing_target
    !issue)
  "xml"
  "DOCTYPE"
  "ELEMENT"
  "ATTLIST"
  "SYSTEM"
  "PUBLIC"
  "NDATA"
  "#PCDATA"
  "ANY"
  "EMPTY"
  "#FIXED"
  "#IMPLIED"
  "#REQUIRED"
  "CDATA"
  "ID"
  "IDREF"
  "IDREFS"
  "ENTITY"
  "ENTITIES"
  "NMTOKEN"
  "NMTOKENS"
  "NOTATION"
] @keyword

(processing_target
  (name_fragment) @keyword)

(entity_decl
  [
    (entity_name
      !issue) @constant
    (entity_name
      (name_fragment) @constant)
    (syntax_issue
      (invalid_syntax
        (invalid_entity_name
          [
            (entity_name
              !issue) @constant
            (entity_name
              (name_fragment) @constant)
          ])))
  ])

[
  (notation_name
    !issue)
  (nmtoken
    !issue)
] @constant

(notation_name
  (name_fragment) @constant)

(nmtoken
  (name_fragment) @constant)

[
  "("
  ")"
] @punctuation.bracket

(internal_subset
  [
    "["
    "]"
  ] @punctuation.bracket)

[
  ":"
  ","
  "|"
] @punctuation.delimiter

[
  (cdata_section
    [
      "<"
      "!"
      "["
      "]"
      ">"
    ] @punctuation.delimiter)
  (invalid_dtd_keyword
    [
      "<"
      "!"
    ] @punctuation.delimiter)
  (invalid_markup
    [
      "<"
      "!"
      "["
      ">"
    ] @punctuation.delimiter)
  (xml_declaration
    [
      "<"
      "?"
      ">"
    ] @punctuation.delimiter)
  (processing_instruction
    [
      "<"
      "?"
      ">"
    ] @punctuation.delimiter)
  (doctype
    [
      "<"
      "!"
      ">"
    ] @punctuation.delimiter)
  (element_decl
    [
      "<"
      "!"
      ">"
    ] @punctuation.delimiter)
  (attlist_decl
    [
      "<"
      "!"
      ">"
    ] @punctuation.delimiter)
  (entity_decl
    [
      "<"
      "!"
      "%"
      ">"
    ] @punctuation.delimiter)
  (notation_decl
    [
      "<"
      "!"
      ">"
    ] @punctuation.delimiter)
]
