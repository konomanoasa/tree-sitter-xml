#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum {
  CAPACITY = TREE_SITTER_SERIALIZATION_BUFFER_SIZE - 16,
  DAMAGED_NAME = 1,
  END = 0x110000
};

typedef struct {
  uint32_t overflow, text_length;
  uint16_t tags, used;
  uint8_t open_item;
  bool subset;
  char names[CAPACITY];
} Scanner;

typedef char
  StateFits[sizeof(Scanner) <= TREE_SITTER_SERIALIZATION_BUFFER_SIZE ? 1 : -1];
typedef char ItemFits[ERROR_SENTINEL <= UINT8_MAX ? 1 : -1];

static void advance(TSLexer *l) {
  l->advance(l, false);
}

static bool emit(TSLexer *l, enum Token token) {
  l->result_symbol = token;
  return true;
}

static bool finish(TSLexer *l, enum Token token) {
  l->mark_end(l);
  return emit(l, token);
}

static bool between(int32_t c, int32_t a, int32_t b) {
  return a <= c && c <= b;
}

static bool initial(int32_t c) {
  if (c < 128) return c == '_' || between(c, 'a', 'z') || between(c, 'A', 'Z');
  return between(c, 0xC0, 0xD6) ||
    between(c, 0xD8, 0xF6) ||
    between(c, 0xF8, 0x2FF) ||
    between(c, 0x370, 0x37D) ||
    between(c, 0x37F, 0x1FFF) ||
    between(c, 0x200C, 0x200D) ||
    between(c, 0x2070, 0x218F) ||
    between(c, 0x2C00, 0x2FEF) ||
    between(c, 0x3001, 0xD7FF) ||
    between(c, 0xF900, 0xFDCF) ||
    between(c, 0xFDF0, 0xFFFD) ||
    between(c, 0x10000, 0xEFFFF);
}

static bool continuation(int32_t c) {
  if (c < 128)
    return initial(c) || c == '-' || c == '.' || between(c, '0', '9');
  return initial(c) ||
    c == 0xB7 ||
    between(c, 0x300, 0x36F) ||
    between(c, 0x203F, 0x2040);
}

static bool name_start(int32_t c) {
  return initial(c) || c == ':';
}

static bool name_char(int32_t c) {
  return continuation(c) || c == ':';
}

static bool xml_char(int32_t c) {
  return c == 9 ||
    c == 10 ||
    c == 13 ||
    between(c, 32, 0xD7FF) ||
    between(c, 0xE000, 0xFFFD) ||
    between(c, 0x10000, 0x10FFFF);
}

static bool undecodable(int32_t c) {
  return c < 0 || between(c, 0xD800, 0xDFFF);
}

static bool input_problem(int32_t c) {
  return !xml_char(c) && c != END;
}

static int32_t read_char(TSLexer *l) {
  int32_t c = l->lookahead;
  if (!c && l->eof(l)) return END;
  advance(l);
  if (between(c, 0xD800, 0xDBFF) && between(l->lookahead, 0xDC00, 0xDFFF)) {
    c = 0x10000 + ((c - 0xD800) << 10) + (l->lookahead - 0xDC00);
    advance(l);
  }
  return c;
}

static int32_t take(TSLexer *l) {
  l->mark_end(l);
  return read_char(l);
}

static int32_t take_run(TSLexer *l, bool (*more)(int32_t)) {
  int32_t c;
  do {
    while (more(l->lookahead)) advance(l);
    c = take(l);
  } while (more(c));
  return c;
}

static int32_t skip_damage(TSLexer *l, int32_t c) {
  while (input_problem(c)) c = read_char(l);
  return c;
}

static int32_t next_xml_char(TSLexer *l) {
  return skip_damage(l, read_char(l));
}

static bool bad_input(TSLexer *l, int32_t c) {
  bool decode = undecodable(c);
  do c = take(l);
  while (input_problem(c) && undecodable(c) == decode);
  return emit(l, decode ? DECODE : BAD_CHAR);
}

static bool split_name(TSLexer *l, int32_t *c) {
  if (!input_problem(*c)) return false;
  *c = skip_damage(l, *c);
  return name_char(*c);
}

static int32_t skip(TSLexer *l, int32_t c, bool (*more)(int32_t)) {
  while (more(c) || input_problem(c)) c = read_char(l);
  return c;
}

static uint32_t word_length(TSLexer *l, int32_t *c) {
  uint32_t length = 0;
  for (; name_char(*c) || input_problem(*c); *c = read_char(l))
    length += name_char(*c);
  return length;
}

static bool
measured(Scanner *s, TSLexer *l, uint32_t length, enum Token token) {
  s->text_length = length;
  return length && emit(l, token);
}

static bool measured_text(Scanner *s, TSLexer *l) {
  do {
    s->text_length--;
    for (; s->text_length && xml_char(l->lookahead); s->text_length--)
      advance(l);
    l->mark_end(l);
  } while (s->text_length && xml_char(read_char(l)));
  return emit(l, MEASURED_TEXT);
}

static bool space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static bool stray_word(
  Scanner *s,
  TSLexer *l,
  int32_t c,
  ptrdiff_t read,
  const bool *valid
) {
  return valid[STRAY_NAME_START] &&
    measured(s, l, (uint32_t)read + word_length(l, &c), STRAY_NAME_START);
}

static bool markup_text(int32_t c) {
  return xml_char(c) && !space(c) && c != '<' && c != '>';
}

static bool unexpected_assignment_char(int32_t c) {
  return c != '=' && !name_char(c) && markup_text(c);
}

static bool unexpected_tag_char(int32_t c) {
  return c != '/' && unexpected_assignment_char(c);
}

static bool quote(int32_t c) {
  return c == '\'' || c == '"';
}

static bool symbol_before_quote(int32_t c) {
  return unexpected_assignment_char(c) && !quote(c);
}

static bool one_of(int32_t c, const char *characters) {
  while (*characters && *characters != c) characters++;
  return *characters;
}

static bool symbol(int32_t c, const char *stops) {
  return markup_text(c) && !name_char(c) && !one_of(c, stops);
}

static int32_t
consume(TSLexer *l, int32_t c, const char **word, int32_t (*next)(TSLexer *)) {
  while (**word && c == **word) {
    (*word)++;
    c = next(l);
  }
  return c;
}

static const char *content_word(int32_t c) {
  return c == 'E' ? "EMPTY" : "ANY";
}

static int32_t match_keyword(TSLexer *l, int32_t c, const char **word) {
  while (**word) {
    c = skip_damage(l, c);
    if (c != **word) break;
    (*word)++;
    c = read_char(l);
  }
  return c;
}

static bool word_ends(TSLexer *l, int32_t c, const char **word) {
  return !name_char(skip_damage(l, match_keyword(l, c, word)));
}

typedef struct {
  const char *word;
  enum Token partial, invalid;
} Keyword;

static const Keyword DECL_KEYWORDS[] = {
  {"version", SHORT_VERSION, BAD_VERSION_KEYWORD},
  {"encoding", SHORT_ENCODING, BAD_ENCODING_KEYWORD},
  {"standalone", SHORT_STANDALONE, BAD_STANDALONE_KEYWORD},
};

static const Keyword *declaration_keyword(int32_t c) {
  for (size_t i = 0; i < sizeof DECL_KEYWORDS / sizeof *DECL_KEYWORDS; i++)
    if (*DECL_KEYWORDS[i].word == c) return &DECL_KEYWORDS[i];
  return NULL;
}

static bool declaration_start(TSLexer *l, int32_t c) {
  const char *word = "?xml";
  c = match_keyword(l, c, &word);
  if (*word) return false;
  if (xml_char(c)) return !name_char(c);
  c = skip_damage(l, c);
  if (!name_char(c)) return true;
  const Keyword *k = declaration_keyword(c);
  if (!k) return false;
  word = k->word;
  return word_ends(l, c, &word) && !*word;
}

static bool text_char(int32_t c, const uint64_t *mask) {
  return xml_char(c) && (c >= 128 || !(mask[c >> 6] >> (c & 63) & 1));
}

static bool
text_run(TSLexer *l, int32_t c, const char *stops, enum Token token) {
  uint64_t mask[2] = {0, 0};
  for (; *stops; stops++) mask[*stops >> 6] |= (uint64_t)1 << (*stops & 63);
  if (!text_char(c, mask)) return false;
  do {
    while (text_char(l->lookahead, mask)) advance(l);
    c = take(l);
  } while (text_char(c, mask));
  return emit(l, token);
}

static bool supplementary_word(TSLexer *l, int32_t c, enum Token token) {
  bool found = false;
  for (; name_char(c); c = take(l)) found = found || c >= 0x10000;
  return found && emit(l, token);
}

typedef struct {
  enum Token missing;
  const char *before, *starts;
  bool name;
} Part;

static const Part PARTS[] = {
  {NO_ATTR_NAME, "=", NULL, false},
  {NO_ATTRIBUTE_VALUE, "<>/", NULL, false},
  {NO_PI_CLOSE, "<>", NULL, false},
  {NO_DECLARATION_CLOSE, "<>", NULL, false},
  {DECL_NO_VALUE, "<>", NULL, false},
  {DECL_NO_QUOTE, "?<>", NULL, false},
  {NO_NAME_BEFORE_VALUE, "'\"", NULL, false},
  {NO_NAME_BEFORE_MODEL, "(", NULL, false},
  {NO_DOCTYPE_NAME, "<>[", "", true},
  {NO_DTD_NAME, "<>]", "", true},
  {NO_CONTENT_SPEC, "<>]", "(", true},
  {NO_ENTITY_DEFINITION, "<>]", "'\"", true},
  {NO_EXTERNAL_ID, "<>]", "", true},
  {NO_ATTRIBUTE_TYPE, "<>]", "(", true},
  {NO_DEFAULT_DECL, "<>]", "#'\"", true},
  {NO_NOTATION_LIST, "<>]", "(", false},
  {NO_DEFAULT_VALUE, "<>]", "'\"", false},
  {NO_PUBID_LITERAL, "<>[]", "'\"", false},
  {NO_SYSTEM_LITERAL, "<>[]", NULL, false},
  {NO_GROUP_ITEM, "<>])|", NULL, false},
  {NO_GROUP_CLOSE, "<>]", "", false},
  {NO_MARKUP_CLOSE, "<]", NULL, false},
  {NO_SUBSET_CLOSE, ">", NULL, false},
  {NO_DOCTYPE_CLOSE, "<", NULL, false},
};

// Check allowed last so edits after '#' invalidate preceding text.
static bool stray_hash(TSLexer *l, int32_t c, bool allowed) {
  return !name_char(c) && !split_name(l, &c) && allowed;
}

static bool stray_bracket(const Scanner *s, int32_t c) {
  return c == (s->subset ? '[' : ']');
}

static bool missing_part(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  if (name_char(c) || space(c) || stray_bracket(s, c)) return false;
  for (size_t i = 0; i < sizeof PARTS / sizeof *PARTS; i++) {
    enum Token missing = PARTS[i].missing;
    if (!valid[missing] || !one_of(c, PARTS[i].before)) continue;
    if (missing == NO_SUBSET_CLOSE) s->subset = false;
    return emit(l, missing);
  }
  return false;
}

static bool dtd_item_start(TSLexer *l, int32_t c, const bool *valid) {
  if (valid[NO_SYSTEM_LITERAL]) return markup_text(c) && !one_of(c, "[]");
  for (size_t i = 0; i < sizeof PARTS / sizeof *PARTS; i++) {
    const char *starts = PARTS[i].starts;
    if (!starts || !valid[PARTS[i].missing]) continue;
    if (c == '%') return true;
    if (name_char(c)) return PARTS[i].name;
    return one_of(c, starts) &&
      (c != '#' || !stray_hash(l, read_char(l), false));
  }
  return valid[NO_DOCTYPE_CLOSE] ? name_char(c) : c == '%';
}

static bool
dtd_name_suffix(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  bool element = valid[NO_CONTENT_SPEC], attribute = valid[NO_ATTRIBUTE_TYPE];
  const char *stops = valid[NO_DOCTYPE_CLOSE] ? "[%'\""
    : valid[ATTDEF_GAP]                       ? "]%"
    : attribute                               ? "]%'\"(#"
    : element                                 ? "]%'\"("
                                              : "]%'\"";
  if (name_char(c)) return false;
  uint32_t length = 0, word = 0;
  bool in_word = false;
  while (!in_word || !input_problem(c) || split_name(l, &c)) {
    if (!markup_text(c) || one_of(c, stops)) break;
    if (name_char(c) && !in_word) {
      word = length;
      const char *keyword = element ? content_word(c) : "", *start = keyword;
      c = skip_damage(l, match_keyword(l, c, &keyword));
      if (element && !name_char(c)) break;
      length += (uint32_t)(keyword - start);
    }
    int32_t next = read_char(l);
    if (c == '#' && element && !stray_hash(l, next, true)) {
      if (!length) return emit(l, DTD_GAP);
      break;
    }
    in_word = name_char(c) || (c == '#' && valid[ATTDEF_GAP]);
    length++;
    c = next;
  }
  if (attribute && word && !name_char(skip(l, c, space))) length = word;
  return measured(s, l, length, DTD_SUFFIX_START);
}

static int32_t skip_stray(TSLexer *l, int32_t c, const char *stops) {
  while (space(c) || input_problem(c) || symbol(c, stops))
    c = c == '%' ? skip(l, read_char(l), name_char) : read_char(l);
  return c;
}

static int32_t skip_references(TSLexer *l, int32_t c) {
  return skip_stray(l, c, "]'\"(#");
}

static int32_t skip_to_item(TSLexer *l, int32_t c) {
  return skip_stray(l, c, "]'\"(#%");
}

static bool attribute_type(TSLexer *l, int32_t *c) {
  static const char *const TYPES[] = {
    "CDATA",
    "ID",
    "IDREF",
    "IDREFS",
    "ENTITY",
    "ENTITIES",
    "NMTOKEN",
    "NMTOKENS",
    "NOTATION",
  };
  char word[10] = "";
  for (size_t n = 0; name_char(*c) || input_problem(*c); *c = read_char(l))
    if (n < sizeof word - 1 && !input_problem(*c))
      word[n++] = *c < 128 ? (char)*c : '?';
  size_t length = *c == END ? strlen(word) : sizeof word;
  for (size_t i = 0; i < sizeof TYPES / sizeof *TYPES; i++)
    if (!strncmp(TYPES[i], word, length)) return true;
  if (*c == END) *c = ' ';
  return false;
}

static bool attdef_start(TSLexer *l, int32_t *c) {
  if (!name_char(*c)) return one_of(*c, "(#%");
  if (attribute_type(l, c)) return true;
  *c = skip_references(l, *c);
  return *c != '(' && !(name_char(*c) && attribute_type(l, c));
}

enum Words { NO_WORD, PARTIAL_KEYWORD, WHOLE_KEYWORD, FOUND, NOT_FOUND };

static enum Words
add_word(TSLexer *l, int32_t *c, enum Words words, enum Token item, bool hash) {
  if (item > NOTATION_NAME_AHEAD) return FOUND;
  bool element = item == ELEMENT_NAME_AHEAD;
  const char *word = !element ? (*c == 'S' ? "SYSTEM" : "PUBLIC")
    : hash                    ? "PCDATA"
                              : content_word(*c);
  *c = skip_damage(l, match_keyword(l, *c, &word));
  bool whole = !*word && !name_char(*c);
  if (words == WHOLE_KEYWORD) return whole || *c == END ? FOUND : NOT_FOUND;
  if (words == PARTIAL_KEYWORD || name_char(*c)) return FOUND;
  if (whole) return WHOLE_KEYWORD;
  return item == DOCTYPE_NAME_AHEAD ? FOUND : PARTIAL_KEYWORD;
}

static enum Words
add_symbol(int32_t c, enum Words words, enum Token item, int32_t end) {
  if (c == '(' && item == ELEMENT_NAME_AHEAD) return words ? FOUND : NOT_FOUND;
  if (c == '(' && item == CONTENT_SPEC_AHEAD) return FOUND;
  if ((c == '%' || quote(c)) && words == PARTIAL_KEYWORD) return FOUND;
  return quote(c) || c == end ? NOT_FOUND : words;
}

static bool
words_ahead(const Scanner *s, TSLexer *l, int32_t *c, enum Token item) {
  bool entity = item == ENTITY_NAME_AHEAD;
  int32_t end = s->subset ? ']' : '[', open[2], last = 0;
  enum Words outside[2], words = NO_WORD;
  int depth = 0;
  while (*c != '<' && *c != '>' && *c != END) {
    int32_t first = *c;
    if (quote(first) && !entity) {
      int i = 0;
      while (i < depth && open[i] != first) i++;
      if (i < depth) words = outside[i];
      else {
        open[i] = first;
        outside[i] = words;
      }
      depth = i < depth ? i : i + 1;
      *c = read_char(l);
    } else {
      bool word = words < FOUND && name_char(first);
      if (word) words = add_word(l, c, words, item, last == '#');
      else if (words < FOUND) words = add_symbol(first, words, item, end);
      if (words >= FOUND && !depth) break;
      if (!word) {
        do *c = read_char(l);
        while (first == '%' && (name_char(*c) || input_problem(*c)));
      }
    }
    if (!input_problem(first)) last = first;
  }
  return words == FOUND;
}

static bool no_ndata(TSLexer *l, int32_t *c) {
  const char *word = "NDATA";
  if (*c != *word) return true;
  for (; *c == *word || input_problem(*c); *c = read_char(l))
    if (*c == *word && !*++word) return false;
  return name_char(*c);
}

static bool system_id_ahead(const Scanner *s, TSLexer *l, int32_t *c) {
  while (space(*c) || input_problem(*c) || *c == '%' || stray_bracket(s, *c)) {
    bool reference = *c == '%';
    *c = read_char(l);
    if (reference) *c = skip(l, *c, name_char);
    if (reference && *c == ';') *c = read_char(l);
  }
  return markup_text(*c) && !one_of(*c, "[]") && no_ndata(l, c);
}

static bool notation_clause(TSLexer *l, int32_t *c) {
  const char *word = "NDATA";
  *c = skip_damage(l, match_keyword(l, *c, &word));
  if (*word || name_char(*c)) {
    *c = skip(l, *c, name_char);
    return false;
  }
  *c = skip_stray(l, *c, "]'\"(");
  return name_char(*c);
}

static bool literal_ahead(
  const Scanner *s,
  TSLexer *l,
  int32_t *c,
  enum Token item,
  bool operand
) {
  const char *stops = s->subset ? "]'\"(" : "['\"(";
  bool entity = s->subset && item == PUBLIC_ID_AHEAD;
  *c = skip_stray(l, *c, stops);
  while (!operand && (*c == '(' || name_char(*c))) {
    if (*c == '(') *c = read_char(l);
    else if (!entity) *c = skip(l, *c, name_char);
    else if (notation_clause(l, c)) return false;
    *c = skip_stray(l, *c, stops);
  }
  return quote(*c);
}

static bool attlist_item_ahead(TSLexer *l, int32_t *c, enum Token item) {
  if (item == ATTLIST_NAME_AHEAD) {
    *c = skip_stray(l, *c, "]'\"");
    if (!name_char(*c)) return quote(*c);
    *c = skip_references(l, skip(l, *c, name_char));
    return name_char(*c) ? !attribute_type(l, c) : !one_of(*c, "(#'\"");
  }
  if (item == DEFAULT_DECL_AHEAD) {
    *c = skip_stray(l, *c, "]'\"#");
    if (!name_char(*c)) return *c == '#' || quote(*c);
    attribute_type(l, c);
    *c = skip_to_item(l, *c);
    return *c != END && !attdef_start(l, c);
  }
  *c = skip_references(l, *c);
  if (!name_char(*c)) return *c == '(';
  bool type = attribute_type(l, c);
  *c = skip_to_item(l, *c);
  bool reference = *c == '%';
  if (reference) *c = skip_references(l, *c);
  if (!name_char(*c)) return true;
  if (attribute_type(l, c) && !type) return false;
  *c = skip_to_item(l, *c);
  return reference || !attdef_start(l, c);
}

static bool item_ahead(
  const Scanner *s,
  TSLexer *l,
  int32_t *c,
  enum Token item,
  bool operand
) {
  switch (item) {
    case LITERAL_PAIR_AHEAD:
    case LITERAL_AHEAD:
    case PUBLIC_ID_AHEAD:
      return literal_ahead(s, l, c, item, operand);
    case SYSTEM_ID_AHEAD:
      return system_id_ahead(s, l, c);
    case ATTLIST_NAME_AHEAD:
    case ATTRIBUTE_TYPE_AHEAD:
    case DEFAULT_DECL_AHEAD:
      return attlist_item_ahead(l, c, item);
    case ENTITY_DEFINITION_AHEAD:
      *c = skip_stray(l, *c, "]'\"");
      return quote(*c) || (name_char(*c) && no_ndata(l, c));
    case NOTATION_AHEAD:
      *c = skip_stray(l, *c, operand ? "](" : "]");
      return name_char(*c);
    case LIST_AHEAD:
      *c = skip_stray(l, *c, "]'\"(");
      return *c == '(';
    case VALUE_AHEAD:
      *c = skip_stray(l, *c, operand ? "]'\"(" : "]'\"");
      return quote(*c);
    default:
      return words_ahead(s, l, c, item);
  }
}

static bool decided_item(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  bool operand = valid[NO_OPERAND_AHEAD];
  enum Token item = LITERAL_PAIR_AHEAD;
  while (!valid[item]) item++;
  bool found = item_ahead(s, l, &c, item, operand);
  if (found && (item == LITERAL_PAIR_AHEAD || item == PUBLIC_ID_AHEAD)) {
    int32_t delimiter = c;
    do c = read_char(l);
    while (c != END && c != delimiter);
    c = read_char(l);
    if (item == PUBLIC_ID_AHEAD) found = system_id_ahead(s, l, &c);
    else if (!literal_ahead(s, l, &c, item, operand)) item = LITERAL_AHEAD;
  }
  if (operand) return emit(l, found ? item : NO_OPERAND_AHEAD);
  if (c == END && (!found || item == ELEMENT_NAME_AHEAD))
    s->open_item = (uint8_t)item;
  return emit(l, found ? item : NO_ITEM_AHEAD);
}

static bool default_ahead(TSLexer *l, int32_t c) {
  c = skip_to_item(l, skip(l, c, name_char));
  bool reference = c == '%';
  c = skip_references(l, c);
  return c != '(' && !(reference && (c == '#' || quote(c)));
}

static bool definition_ahead(TSLexer *l, int32_t c, enum Token missing) {
  bool list = missing == NO_NOTATION_LIST, type = missing == NO_ATTRIBUTE_TYPE;
  const char *stops = type || list ? "]'\"(#%" : "]'\"#%";
  while ((c = skip_stray(l, c, stops)) == '#') {
    if (missing == NO_DEFAULT_DECL || type) return false;
    c = next_xml_char(l);
    if (name_char(c)) return list && default_ahead(l, c);
  }
  if (!name_char(c)) return list && quote(c);
  if (attribute_type(l, &c) && type) return false;
  c = skip_references(l, c);
  if (c == '(') return !type && !list;
  return name_char(c) && attribute_type(l, &c);
}

static enum Token attdef_item(const bool *valid) {
  return valid[NO_ATTRIBUTE_TYPE] ? NO_ATTRIBUTE_TYPE
    : valid[NO_NOTATION_LIST]     ? NO_NOTATION_LIST
    : valid[NO_DEFAULT_DECL]      ? NO_DEFAULT_DECL
    : valid[NO_DEFAULT_VALUE]     ? NO_DEFAULT_VALUE
                                  : NO_DEFINITION_AHEAD;
}

static bool continues_name(int32_t c, const bool *valid) {
  if (!valid[NO_ATTRIBUTE_TYPE] || space(c)) return false;
  return valid[input_problem(c) ? NAME_PART : DTD_SUFFIX_START] ||
    ((c == '#' || quote(c)) && valid[NO_TYPE_BEFORE_DEFAULT]);
}

static bool at_attdef_item(int32_t c, const bool *valid) {
  if (valid[NO_DEFINITION_AHEAD]) return !continues_name(c, valid);
  return valid[LAST_WORD_START] ? name_char(c) : !valid[AT_EOF];
}

static const char *default_word(int32_t c) {
  return c == 'I' ? "IMPLIED" : "REQUIRED";
}

static bool default_without_value(TSLexer *l, int32_t c) {
  bool split = input_problem(c);
  c = skip_damage(l, c);
  const char *word = default_word(c);
  c = consume(l, c, &word, read_char);
  if (input_problem(c)) {
    split = true;
    match_keyword(l, c, &word);
  }
  if (!*word) return emit(l, DEFAULT_WITHOUT_VALUE);
  return !split && supplementary_word(l, c, SUPPLEMENTARY_HASH);
}

static void append(char *name, size_t *n, int32_t c) {
  uint32_t u = (uint32_t)c;
  if (*n >= CAPACITY) return;
  if (u < 128) name[(*n)++] = (char)u;
  else
    for (int shift = 0; shift < 21; shift += 7)
      name[(*n)++] = (char)(128 | ((u >> shift) & 127));
}

enum Growth { FIXED, EXTENDABLE, SPLITTABLE };

static size_t
read_name(TSLexer *l, int32_t c, char *name, enum Growth *growth) {
  size_t n = 0;
  for (; name_char(c); c = read_char(l)) {
    append(name, &n, c);
    while (name_char(l->lookahead)) {
      append(name, &n, l->lookahead);
      advance(l);
    }
  }
  name[n++] = 0;
  *growth = c == END ? EXTENDABLE : FIXED;
  if (split_name(l, &c)) return 0;
  if (c == END && !*growth) *growth = SPLITTABLE;
  return n;
}

static bool remember(Scanner *s, const char *name, size_t n) {
  if (s->used + n > CAPACITY) return false;
  memcpy(s->names + s->used, name, n);
  s->used += (uint16_t)n;
  return true;
}

static size_t previous(const Scanner *s, size_t end) {
  size_t start = end - 1;
  while (start && s->names[start - 1]) start--;
  return start;
}

static void pop(Scanner *s) {
  if (s->overflow) s->overflow--;
  else if (s->tags) s->tags = (uint16_t)previous(s, s->tags);
  s->used = s->tags;
}

static bool unknown_dtd_markup(TSLexer *l, int32_t c) {
  const char *word;
  switch (c) {
    case 'A':
      word = "ATTLIST";
      break;
    case 'N':
      word = "NOTATION";
      break;
    case 'E':
      c = next_xml_char(l);
      word = c == 'L' ? "LEMENT" : "NTITY";
      break;
    default:
      return emit(l, UNKNOWN_DTD_MARKUP);
  }
  c = match_keyword(l, c, &word);
  return *word && c != END && emit(l, UNKNOWN_DTD_MARKUP);
}

static bool markup_start(TSLexer *l) {
  int32_t c = next_xml_char(l);
  enum Token prefix = MARKUP_PREFIX;
  if (c == '-') {
    c = next_xml_char(l);
    if (c == '-') return false;
  } else if (c == '[') {
    const char *word = "CDATA";
    c = consume(l, next_xml_char(l), &word, read_char);
    if (!*word) {
      c = skip_damage(l, c);
      if (c == '[') return false;
    }
    prefix = CDATA_PREFIX;
  } else if (c == 'D') {
    const char *word = "DOCTYPE";
    c = match_keyword(l, c, &word);
    if (!*word) return false;
    prefix = DOCTYPE_PREFIX;
  }
  return emit(l, c == END ? prefix : UNKNOWN_MARKUP);
}

static bool end_tag(Scanner *s, TSLexer *l, const bool *valid) {
  char name[CAPACITY + 3];
  enum Growth growth;
  size_t n = read_name(l, next_xml_char(l), name, &growth);
  if (s->overflow || (s->tags && !n)) {
    if (!valid[MATCH]) return false;
    pop(s);
    return emit(l, MATCH);
  }
  if (!s->tags) return valid[STRAY] && emit(l, STRAY);
  size_t end = s->tags, start = previous(s, end), top = start;
  size_t prefix = 0;
  while (end && (n != end - start || memcmp(name, s->names + start, n))) {
    if (
      growth == EXTENDABLE &&
      !prefix &&
      n < end - start &&
      !memcmp(name, s->names + start, n - 1)
    )
      prefix = end;
    end = start;
    start = end ? previous(s, end) : 0;
  }
  bool damaged = s->names[top] == DAMAGED_NAME;
  bool closable = growth == SPLITTABLE ||
    prefix == s->tags ||
    (growth == EXTENDABLE && damaged);
  if (!end && !damaged && !closable) {
    enum Token token = prefix ? STRAY_PREFIX : STRAY;
    return valid[token] && emit(l, token);
  }
  enum Token token = !end || end == s->tags ? MATCH
    : closable                              ? UNCLOSED
                                            : INTERRUPTED;
  if (!valid[token]) return false;
  size_t parent = top ? previous(s, top) : 0;
  if (
    growth && end && end < top && (closable || s->names[parent] == DAMAGED_NAME)
  ) {
    size_t length = s->tags - top;
    memmove(s->names + parent, s->names + top, length);
    s->used = s->tags = (uint16_t)(parent + length);
  } else pop(s);
  return emit(l, token);
}

static bool markup(Scanner *s, TSLexer *l, const bool *valid) {
  int32_t c = next_xml_char(l);
  if (valid[EXTRA_ROOT_PREFIX] && c == END) return emit(l, EXTRA_ROOT_PREFIX);
  if (valid[DECLARATION] && c == '?')
    return declaration_start(l, c) && emit(l, DECLARATION);
  if (c == '!' && valid[UNKNOWN_MARKUP]) return markup_start(l);
  if (c != '/') {
    if (c == '!' || c == '?') return false;
    char name[CAPACITY + 3];
    enum Growth growth;
    size_t n = read_name(l, c, name, &growth);
    if (!n) {
      name[0] = DAMAGED_NAME;
      name[1] = 0;
      n = 2;
    }
    if (s->overflow || !remember(s, name, n)) s->overflow++;
    s->tags = s->used;
    return emit(l, OPEN);
  }
  return end_tag(s, l, valid);
}

static bool attribute(Scanner *s, TSLexer *l, int32_t c) {
  char name[CAPACITY + 3];
  enum Growth growth;
  size_t n = read_name(l, c, name, &growth);
  bool ns = !strncmp(name, "xmlns:", 6) || (n && !strcmp(name, "xmlns"));
  bool duplicate = false;
  size_t match = 0;
  for (size_t i = s->tags; n && !duplicate && i < s->used; i++) {
    bool same = match < n && name[match] == s->names[i];
    duplicate = same && !s->names[i];
    match = !s->names[i] ? 0 : same ? match + 1 : n;
  }
  enum Token token = ns ? (duplicate ? REPEATED_NS : NAMESPACE)
                        : (duplicate ? DUPLICATE : ATTRIBUTE);
  if (duplicate && growth) token = ns ? REPEATED_NS_PREFIX : DUPLICATE_PREFIX;
  if (!duplicate) remember(s, name, n);
  return emit(l, token);
}

static int digit(int32_t c) {
  if (between(c, '0', '9')) return c - '0';
  if (between(c, 'A', 'F')) return c - 'A' + 10;
  if (between(c, 'a', 'f')) return c - 'a' + 10;
  return 16;
}

static bool number(TSLexer *l, int32_t c, bool hex) {
  int base = hex ? 16 : 10;
  if (digit(c) >= base) return emit(l, NO_REFERENCE_DIGITS);
  int32_t value = 0;
  do {
    if (value <= 0x10FFFF) value = value * base + digit(c);
    c = take(l);
  } while (digit(c) < base);
  bool split = input_problem(c);
  c = skip_damage(l, c);
  if (digit(c) < base) return emit(l, SPLIT_DIGITS);
  if (xml_char(value)) return emit(l, hex ? HEX : DECIMAL);
  bool extendable = c == END && (split || value <= 0x10FFFF / base);
  return emit(l, extendable ? NUMBER_PREFIX : BAD_NUMBER);
}

static bool simple_name(TSLexer *l, int32_t c, const bool *valid) {
  bool legal = initial(c);
  const char *reserved = "xml";
  do {
    if (c == ':') legal = false;
    if (reserved) {
      if (between(c, 'A', 'Z')) c += 'a' - 'A';
      reserved = c == *reserved ? reserved + 1 : NULL;
    }
    c = take(l);
  } while (name_char(c));
  if (split_name(l, &c)) {
    if (!valid[BAD_NAME]) return emit(l, SPLIT_NAME);
    legal = legal && skip(l, c, continuation) != ':';
    return emit(l, legal ? SPLIT_NAME : BAD_SPLIT_NAME);
  }
  if (valid[NAME_FRAGMENT]) return emit(l, NAME_FRAGMENT);
  if (valid[NMTOKEN]) return emit(l, NMTOKEN);
  if (!legal) return emit(l, BAD_NAME);
  if (valid[ENTITY_NAME]) return emit(l, ENTITY_NAME);
  if (valid[NOTATION_NAME]) return emit(l, NOTATION_NAME);
  if (reserved && !*reserved)
    return emit(l, c == END ? RESERVED_PREFIX : RESERVED_TARGET);
  return emit(l, PROCESSING_TARGET);
}

static bool local_name(TSLexer *l, int32_t first, const bool *valid) {
  int32_t c = take_run(l, continuation);
  bool prefix = c == ':';
  if (split_name(l, &c)) {
    if (first == ':') return emit(l, SPLIT_LEADING_COLON);
    return emit(l, initial(first) ? SPLIT_NAME : SPLIT_START);
  }
  if (initial(first))
    return emit(l, valid[PREFIX] && prefix ? PREFIX : LOCAL_NAME);
  return emit(
    l,
    first != ':' && valid[BAD_PREFIX] && prefix ? BAD_PREFIX : BAD_START
  );
}

static bool text_start(Scanner *s, TSLexer *l, int32_t c, enum Token token) {
  uint32_t length = 0;
  unsigned brackets = 0;
  for (; xml_char(c); c = read_char(l)) {
    if (token == TEXT_START && (c == '<' || c == '&')) break;
    if (c == '>' && brackets >= 2) {
      if (length == 2) {
        if (token == CDATA_TEXT_START) return false;
        return finish(l, CLOSE_IN_TEXT);
      }
      length -= 2;
      break;
    }
    brackets = c == ']' ? brackets + 1 : 0;
    length++;
  }
  return measured(s, l, length, token);
}

static bool bare_value(TSLexer *l, int32_t c, const bool *valid) {
  if (quote(c) && (valid[NO_ATTRIBUTE_VALUE] || valid[DECL_NO_VALUE]))
    return false;
  if (valid[BARE]) return text_run(l, c, " \t\r\n<>/", BARE);
  return valid[DECL_BARE] && text_run(l, c, " \t\r\n?<>", DECL_BARE);
}

static bool value_after_damage(TSLexer *l, int32_t c, const bool *valid) {
  if (space(c)) {
    c = skip(l, c, space);
    return c != END && !quote(c) && emit(l, NO_VALUE_AFTER_DAMAGE);
  }
  return bare_value(l, c, valid) || emit(l, NO_VALUE_AFTER_DAMAGE);
}

static int32_t after_question(TSLexer *l, int32_t c, int32_t next) {
  return c == '?' ? skip_damage(l, next) : 0;
}

static int32_t instruction_end(TSLexer *l, int32_t c, int32_t next) {
  next = after_question(l, c, next);
  return next == '>' || next == END ? next : 0;
}

static bool pi_data_start(Scanner *s, TSLexer *l, int32_t c, bool gap) {
  uint32_t length = 0;
  while (xml_char(c)) {
    int32_t next = read_char(l), end = after_question(l, c, next);
    if (end == '>' || end == END || (gap && !length && end == '<')) break;
    length++;
    c = next;
  }
  return measured(s, l, length, gap ? PI_GAP : PI_DATA_START);
}

static bool comment_text(TSLexer *l, int32_t c) {
  bool found = false;
  while (xml_char(c)) {
    if (c == '-' && l->lookahead == '-') {
      if (found) return emit(l, COMMENT_TEXT);
      l->mark_end(l);
      advance(l);
      if (l->eof(l) || l->lookahead == '>') return false;
      if (l->lookahead == '-') return emit(l, DOUBLE_HYPHEN);
      return finish(l, DOUBLE_HYPHEN);
    }
    found = true;
    while (xml_char(l->lookahead) && l->lookahead != '-') advance(l);
    c = take(l);
  }
  return emit(l, COMMENT_TEXT);
}

static bool pubid_char(int32_t c) {
  return between(c, 'a', 'z') ||
    between(c, 'A', 'Z') ||
    between(c, '0', '9') ||
    one_of(c, " \r\n-'()+,./:=?;!*#@$_%");
}

static bool pubid_text(TSLexer *l, int32_t c, enum Token text) {
  int32_t delimiter = text == PUBID_DOUBLE ? '"' : '\'';
  if (c == delimiter) return false;
  bool legal = pubid_char(c);
  do c = take(l);
  while (xml_char(c) && c != delimiter && pubid_char(c) == legal);
  return emit(l, legal ? text : BAD_PUBID_CHAR);
}

static bool before_version(TSLexer *l, int32_t c) {
  if (c == '<' || c == '>') return false;
  if (c == '?') return !instruction_end(l, c, read_char(l));
  const Keyword *k = declaration_keyword(c);
  if (!k || c == 'v') return true;
  const char *word = k->word;
  return !word_ends(l, c, &word);
}

static int32_t before_value_part(TSLexer *l, int32_t c) {
  int32_t delimiter = 0;
  bool question = false;
  for (
    ; space(c) || input_problem(c) || unexpected_assignment_char(c);
    c = read_char(l)
  ) {
    if (!delimiter && quote(c)) delimiter = c;
    if (!input_problem(c)) question = c == '?';
  }
  if (c != '=' && delimiter) return delimiter;
  return c == END && question ? '?' : c;
}

static bool declaration_name(TSLexer *l, int32_t c, const bool *valid) {
  const Keyword *k = declaration_keyword(c);
  const char *rest = k && valid[k->partial] ? k->word : NULL;
  if (rest) c = consume(l, c, &rest, take);
  if (name_char(c)) {
    rest = NULL;
    c = take_run(l, name_char);
  }
  if (split_name(l, &c))
    return !(rest && word_ends(l, c, &rest)) && emit(l, SPLIT_NAME);
  if (rest) return *rest && emit(l, c == END ? k->partial : k->invalid);
  return emit(
    l,
    before_value_part(l, c) == '=' ? DECL_UNKNOWN : DECL_UNKNOWN_BARE
  );
}

static bool declaration_content(Scanner *s, TSLexer *l, int32_t c) {
  uint32_t length = 0, end = 0, item = 0;
  const char *rest = NULL;
  bool in_name = false;
  if (!markup_text(c) || name_start(c)) return false;
  for (int32_t next; c != '<' && c != '>' && c != END; c = next) {
    next = read_char(l);
    bool damaged = input_problem(next);
    next = skip_damage(l, next);
    if (c == '?' && (next == '>' || next == END)) break;
    if (name_char(c)) {
      if (!in_name) {
        if (end) break;
        const Keyword *k = name_start(c) ? declaration_keyword(c) : NULL;
        rest = k ? k->word : NULL;
        item = name_start(c) ? length : 0;
      }
      rest = rest && *rest == c ? rest + 1 : NULL;
    }
    bool keyword = rest && !*rest && !name_char(next);
    if (keyword || (c == '=' && item))
      return measured(s, l, item, DECL_CONTENT_START);
    in_name = name_char(c);
    if (space(c) && !end) end = length;
    if (!end) length++;
    if (damaged && !end && !(in_name && name_char(next))) end = length;
    if (end && !item) break;
  }
  return measured(s, l, end ? end : length, DECL_CONTENT_START);
}

static bool before_value(Scanner *s, TSLexer *l, int32_t c) {
  uint32_t length = 0;
  while (c == '=' || c == '?') {
    int32_t next = read_char(l);
    if (instruction_end(l, c, next)) break;
    length++;
    c = next;
  }
  return measured(s, l, length, DECL_BEFORE_VALUE_START) ||
    emit(l, DECL_NO_VALUE);
}

static bool version_char(int32_t c, uint32_t at) {
  return at < 2 ? c == "1."[at] : between(c, '0', '9');
}

static bool encoding_char(int32_t c, uint32_t at) {
  if (between(c, 'a', 'z') || between(c, 'A', 'Z')) return true;
  return at && (between(c, '0', '9') || one_of(c, "._-"));
}

static bool
declaration_value(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  enum Token fragment =
    valid[DECL_DOUBLE_START] ? DECL_DOUBLE_START : DECL_SINGLE_START;
  int32_t delimiter = fragment == DECL_DOUBLE_START ? '"' : '\'', end = 0;
  bool version = valid[VERSION_NUMBER_AHEAD];
  bool standalone = valid[STANDALONE_VALUE_AHEAD], legal = true;
  const char *word = c == 'y' ? "yes" : "no";
  uint32_t length = 0;
  while (xml_char(c) && c != delimiter && c != '<' && c != '>') {
    int32_t next = read_char(l);
    end = instruction_end(l, c, next);
    if (end) break;
    legal = legal &&
      (version         ? version_char(c, length)
          : standalone ? c == word[length]
                       : encoding_char(c, length));
    length++;
    c = next;
  }
  if (!length) {
    if (valid[EMPTY_DECL_VALUE]) return emit(l, EMPTY_DECL_VALUE);
    bool open = end == END && valid[DECL_OPEN_QUOTE];
    return c != delimiter && emit(l, open ? DECL_OPEN_QUOTE : DECL_NO_QUOTE);
  }
  if (
    input_problem(c) || !(version || standalone || valid[ENCODING_NAME_START])
  )
    return measured(s, l, length, fragment);
  if (legal && version && length > 2) return emit(l, VERSION_NUMBER_AHEAD);
  if (legal && standalone && !word[length])
    return emit(l, STANDALONE_VALUE_AHEAD);
  enum Token token = !legal || (c != END && (version || standalone))
    ? BAD_VALUE_START
    : version || standalone ? VALUE_PREFIX_START
                            : ENCODING_NAME_START;
  return measured(s, l, length, token);
}

static bool missing_version(TSLexer *l, int32_t c, const bool *valid) {
  while (space(c)) c = read_char(l);
  bool damaged = input_problem(c);
  if (valid[VERSION_START]) {
    c = skip(l, c, space);
    if (c != END && before_version(l, c)) return emit(l, VERSION_START);
  }
  if (damaged) return emit(l, VERSION_DAMAGE);
  return emit(l, c == END ? AT_EOF : NO_VERSION);
}

static bool keyword_end(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  bool reference = c == '%';
  if (split_name(l, &c)) return emit(l, DTD_KEYWORD_DAMAGE);
  bool name = s->open_item && s->open_item <= NOTATION_NAME_AHEAD;
  if (s->open_item != DOCTYPE_NAME_AHEAD || !reference) s->open_item = 0;
  return emit(
    l,
    valid[AT_EOF] && (name || c == END) ? AT_EOF : DTD_KEYWORD_END
  );
}

static const struct {
  enum Token token;
  const char *stops;
} TEXTS[] = {
  {ATTRIBUTE_DOUBLE, "\"<&"},
  {ATTRIBUTE_SINGLE, "'<&"},
  {SYSTEM_DOUBLE, "\""},
  {SYSTEM_SINGLE, "'"},
  {ENTITY_DOUBLE, "\"%&"},
  {ENTITY_SINGLE, "'%&"},
  {DTD_MARKUP_DOUBLE, "<]\""},
  {DTD_MARKUP_SINGLE, "<]'"},
  {DTD_MARKUP_REST, "<>]\"'"},
  {MARKUP_REST, "<>"},
  {OUTSIDE, " \t\r\n<"},
};

static bool scan_text(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  bool quoted = valid[DTD_MARKUP_DOUBLE] || valid[DTD_MARKUP_SINGLE];
  if (valid[MARKUP_CLOSE] && c == '>' && !quoted)
    return finish(l, MARKUP_CLOSE);
  for (size_t i = 0; i < sizeof TEXTS / sizeof *TEXTS; i++)
    if (valid[TEXTS[i].token] && text_run(l, c, TEXTS[i].stops, TEXTS[i].token))
      return true;
  if (valid[BAD_PUBID_CHAR])
    return pubid_text(l, c, valid[PUBID_DOUBLE] ? PUBID_DOUBLE : PUBID_SINGLE);
  if (valid[COMMENT_TEXT]) return comment_text(l, c);
  if (valid[CDATA_TEXT_START]) return text_start(s, l, c, CDATA_TEXT_START);
  if (valid[TEXT_START]) return text_start(s, l, c, TEXT_START);
  if (valid[LESS] && c == '<') {
    while (l->lookahead == '<') advance(l);
    return finish(l, LESS);
  }
  return (valid[PI_DATA_START] ||
           (valid[PI_GAP] && !space(c) && c != '<' && c != '>')) &&
    pi_data_start(s, l, c, valid[PI_GAP]);
}

static bool scan_markup(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  if ((valid[OPEN] || valid[STRAY]) && c == '<') return markup(s, l, valid);
  if (valid[COMMENT_START] && c == '-') {
    c = next_xml_char(l);
    return (c == '-' || c == END) && emit(l, COMMENT_START);
  }
  if (valid[UNKNOWN_DTD_MARKUP]) return unknown_dtd_markup(l, c);
  return valid[BAD_DTD_OPEN] && c != '!' && c != '?' && emit(l, BAD_DTD_OPEN);
}

static bool scan_reference(TSLexer *l, int32_t c, const bool *valid) {
  if (valid[REFERENCE_HASH] && c == '#') {
    if (l->lookahead != 'x') return finish(l, REFERENCE_HASH);
    advance(l);
    return finish(l, REFERENCE_HEX);
  }
  if (valid[REFERENCE_X] && c == 'x') return finish(l, REFERENCE_X);
  if (valid[DECIMAL] || valid[HEX]) return number(l, c, valid[HEX]);
  return valid[NO_SEMICOLON] && c != ';' && emit(l, NO_SEMICOLON);
}

static bool scan_name_rest(TSLexer *l, int32_t c, const bool *valid) {
  if (valid[PREFIX_COLON] && c == ':') return finish(l, PREFIX_COLON);
  if (valid[COLON] && c == ':') {
    do c = take(l);
    while (c == ':');
    return emit(l, name_char(c) || split_name(l, &c) ? INNER_COLON : COLON);
  }
  if (!valid[NAME_PART] || !continuation(c)) return false;
  c = take_run(l, continuation);
  return emit(l, split_name(l, &c) ? SPLIT_NAME : NAME_PART);
}

static bool scan_name(TSLexer *l, int32_t c, const bool *valid) {
  static const enum Token MISSING[] = {
    NO_TAG_NAME,
    NO_LOCAL_NAME,
    NO_PI_TARGET,
    NO_ENTITY_NAME,
  };
  if (name_char(c)) {
    if (valid[LOCAL_NAME] && (c != ':' || !valid[NO_LOCAL_NAME]))
      return local_name(l, c, valid);
    if (
      valid[NAME_FRAGMENT] ||
      valid[NMTOKEN] ||
      valid[ENTITY_NAME] ||
      valid[NOTATION_NAME] ||
      valid[PROCESSING_TARGET]
    )
      return simple_name(l, c, valid);
  }
  for (size_t i = 0; i < sizeof MISSING / sizeof *MISSING; i++)
    if (valid[MISSING[i]]) return emit(l, MISSING[i]);
  return false;
}

static bool scan_tag(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  if (valid[NO_EQUALS]) {
    if (quote(c)) return emit(l, NO_EQUALS);
    if (c == '=') return false;
    if (valid[BEFORE_EQUALS]) {
      while (
        space(c) || input_problem(c) || (unexpected_tag_char(c) && !quote(c))
      )
        c = read_char(l);
      if (c == END) return emit(l, AT_EOF);
      return emit(l, quote(c) || c == '=' ? BEFORE_EQUALS : NO_ASSIGNMENT);
    }
  }
  if (valid[BARE] && bare_value(l, c, valid)) return true;
  if (valid[ATTRIBUTE] && name_char(c)) return attribute(s, l, c);
  if (valid[GAP] && (name_char(c) || c == '=')) return emit(l, GAP);
  if (valid[NO_TAG_CLOSE] && c == '<') {
    s->used = s->tags;
    return emit(l, NO_TAG_CLOSE);
  }
  if (valid[SLASH] && c == '/') {
    pop(s);
    return finish(l, SLASH);
  }
  if (valid[START_CLOSE] && c == '>') {
    s->used = s->tags;
    return finish(l, START_CLOSE);
  }
  if (valid[SLASH_SPACE] && space(c)) {
    take_run(l, space);
    return emit(l, SLASH_SPACE);
  }
  if (valid[TAG_CONTENT] && unexpected_tag_char(c)) {
    do c = take(l);
    while (unexpected_tag_char(c) && (valid[START_CLOSE] || !quote(c)));
    return emit(l, TAG_CONTENT);
  }
  return valid[CLOSE_CONTENT] && text_run(l, c, " \t\r\n<>", CLOSE_CONTENT);
}

static bool
scan_declaration(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  if (valid[DECL_GAP] && !valid[DECL_BARE] && name_start(c))
    return emit(l, DECL_GAP);
  if (
    valid[DECL_UNKNOWN] &&
    (name_start(c) || (!valid[DECL_CONTENT_START] && name_char(c)))
  )
    return declaration_name(l, c, valid);
  if (valid[DECL_BEFORE_EQUALS] && unexpected_assignment_char(c)) {
    int32_t next = before_value_part(l, c);
    if (next == '=') return emit(l, DECL_BEFORE_EQUALS);
    if (quote(next))
      return emit(l, quote(c) ? DECL_NO_EQUALS : DECL_BEFORE_QUOTE);
    return emit(l, next == END ? AT_EOF : DECL_NO_ASSIGNMENT);
  }
  if (valid[DECL_PUNCTUATION] && unexpected_assignment_char(c)) {
    bool value = valid[DECL_NO_EQUALS];
    if (value && quote(c)) return emit(l, DECL_NO_EQUALS);
    take_run(l, value ? symbol_before_quote : unexpected_assignment_char);
    return emit(l, DECL_PUNCTUATION);
  }
  if (valid[DECL_NO_ASSIGNMENT] && c != '=') {
    if (space(c)) {
      if (!valid[DECL_LAYOUT_START]) return false;
      bool item = name_start(skip(l, c, space));
      return emit(l, item ? DECL_NO_ASSIGNMENT : DECL_LAYOUT_START);
    }
    return emit(l, between(c, '0', '9') ? DECL_NO_EQUALS : DECL_NO_ASSIGNMENT);
  }
  if (valid[DECL_NO_VALUE] && (c == '=' || c == '?'))
    return before_value(s, l, c);
  if (valid[DECL_DOUBLE_START] || valid[DECL_SINGLE_START])
    return declaration_value(s, l, c, valid);
  if (bare_value(l, c, valid)) return true;
  return valid[DECL_CONTENT_START] && declaration_content(s, l, c);
}

static bool stray_quote(TSLexer *l, int32_t delimiter) {
  int32_t c = take(l);
  while (c != END && c != delimiter && c != '<' && c != '>') c = read_char(l);
  return c != delimiter && emit(l, STRAY_DTD_QUOTE);
}

static bool ndata(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  const char *word = "NDATA", *start = word;
  c = match_keyword(l, c, &word);
  if (*word && name_char(c)) return stray_word(s, l, c, word - start, valid);
  if (valid[NDATA_GAP]) return emit(l, NDATA_GAP);
  return emit(l, *word ? NDATA_PREFIX : NDATA_START);
}

static bool parameter_marker(TSLexer *l) {
  l->mark_end(l);
  int32_t c;
  do c = read_char(l);
  while (name_char(c) || input_problem(c));
  return c != ';' && emit(l, PARAMETER_MARKER);
}

static bool content_hash(Scanner *s, TSLexer *l, const bool *valid) {
  int32_t c = read_char(l);
  if (stray_hash(l, c, valid[STRAY_SYMBOL_START]))
    return measured(s, l, 1, STRAY_SYMBOL_START);
  if (valid[DTD_GAP]) return emit(l, DTD_GAP);
  if (valid[MIXED_GAP]) return emit(l, MIXED_GAP);
  if (valid[GROUP_GAP]) return emit(l, GROUP_GAP);
  return supplementary_word(l, c, SUPPLEMENTARY_HASH);
}

static bool scan_word(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  if (valid[SUPPLEMENTARY_HASH] && c == '#') {
    if (valid[DEFAULT_WITHOUT_VALUE])
      return default_without_value(l, read_char(l));
    return content_hash(s, l, valid);
  }
  if (valid[STRAY_HASH_START] && c == '#') {
    s->open_item = 0;
    c = read_char(l);
    uint32_t length = word_length(l, &c);
    return length && measured(s, l, length + 1, STRAY_HASH_START);
  }
  if (valid[SUPPLEMENTARY_WORD] && name_char(c))
    return supplementary_word(l, c, SUPPLEMENTARY_WORD);
  if (name_char(c)) return stray_word(s, l, c, 0, valid);
  return c >= 0x10000 &&
    valid[STRAY_SYMBOL_START] &&
    measured(s, l, 1, STRAY_SYMBOL_START);
}

static bool open_gap(const Scanner *s, int32_t c) {
  if (c == '%') return s->open_item;
  return s->open_item == PUBLIC_ID_AHEAD ? quote(c)
                                         : s->open_item && name_char(c);
}

static bool before_ndata(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  const char *word = "NDATA", *start = word;
  c = consume(l, c, &word, read_char);
  bool split = input_problem(c);
  if (split) c = skip_damage(l, match_keyword(l, c, &word));
  bool whole = !*word && !name_char(c);
  if (whole && name_char(skip_stray(l, c, "]'\"(")))
    return emit(
      l,
      valid[NO_SYSTEM_BEFORE_NDATA]    ? NO_SYSTEM_BEFORE_NDATA
        : valid[NO_PUBID_BEFORE_NDATA] ? NO_PUBID_BEFORE_NDATA
                                       : NO_DEFINITION_BEFORE_NDATA
    );
  if (!valid[SUPPLEMENTARY_WORD])
    return stray_word(s, l, c, word - start, valid);
  return !whole && !split && supplementary_word(l, c, SUPPLEMENTARY_WORD);
}

static bool scan_dtd(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  if (c == '[' && valid[SUBSET_START]) {
    s->subset = true;
    return finish(l, SUBSET_START);
  }
  if (c == ']' && valid[SUBSET_END]) {
    s->subset = false;
    return finish(l, SUBSET_END);
  }
  if (valid[NO_GROUP_ITEM] && valid[LOCAL_NAME] && c == ',')
    return emit(l, NO_GROUP_ITEM);
  if (valid[SUBSET_CONTENT] && !valid[DTD_MARKUP_REST])
    return text_run(l, c, " \t\r\n<>]%", SUBSET_CONTENT);
  if (valid[DTD_SUFFIX_START] && dtd_name_suffix(s, l, c, valid)) return true;
  if (valid[MIXED_START] && c == '#') return emit(l, MIXED_START);
  if (
    c == '#' && (valid[NO_CONTENT_SPEC] || valid[MIXED_GAP] || valid[GROUP_GAP])
  )
    return content_hash(s, l, valid);
  if (
    c == 'N' &&
    (valid[NO_SYSTEM_BEFORE_NDATA] ||
      valid[NO_PUBID_BEFORE_NDATA] ||
      valid[NO_DEFINITION_BEFORE_NDATA])
  ) {
    if (before_ndata(s, l, c, valid)) return true;
    if (!valid[NO_SYSTEM_BEFORE_NDATA]) return false;
  }
  if (valid[DTD_GAP] && dtd_item_start(l, c, valid))
    return emit(l, open_gap(s, c) ? OPEN_DTD_GAP : DTD_GAP);
  if (valid[OPERAND_GAP] && one_of(c, "'\"(%")) return emit(l, OPERAND_GAP);
  if (valid[STRAY_DTD_QUOTE] && quote(c)) return stray_quote(l, c);
  if (valid[MIXED_GAP]) {
    if (name_char(c)) return emit(l, MIXED_GAP);
  } else if (valid[GROUP_GAP] && (name_char(c) || c == '('))
    return emit(l, GROUP_GAP);
  if (valid[LIST_GAP] && name_char(c)) return emit(l, LIST_GAP);
  if (valid[SYSTEM_TEXT_START] && markup_text(c) && !one_of(c, "%[]'\"")) {
    s->open_item = 0;
    return emit(l, SYSTEM_TEXT_START);
  }
  if (valid[SYSTEM_TEXT]) {
    const char *stops = s->subset ? " \t\r\n<>]'\"" : " \t\r\n<>['\"";
    return text_run(l, c, stops, SYSTEM_TEXT);
  }
  if (valid[PARAMETER_MARKER] && c == '%') return parameter_marker(l);
  if (valid[CONTENT_NAME] && name_char(c)) {
    const char *word = content_word(c);
    return name_char(consume(l, c, &word, read_char)) && emit(l, CONTENT_NAME);
  }
  if (valid[ATTDEF_START] && name_char(c)) {
    uint32_t length = word_length(l, &c);
    bool separated = space(c);
    if (separated) c = skip_to_item(l, c);
    if (separated && attdef_start(l, &c)) return emit(l, ATTDEF_START);
    s->open_item = 0;
    return measured(s, l, length, STRAY_NAME_START);
  }
  if (
    valid[ATTDEF_GAP] &&
    (name_char(c) ||
      (c == '#' && valid[LOCAL_NAME] && name_char(next_xml_char(l))))
  )
    return emit(
      l,
      s->open_item == ATTLIST_NAME_AHEAD ? OPEN_ATTDEF_GAP : ATTDEF_GAP
    );
  if (valid[NO_TYPE_BEFORE_DEFAULT] && (c == '#' || quote(c)))
    return emit(l, NO_TYPE_BEFORE_DEFAULT);
  if ((valid[NDATA_GAP] || valid[NDATA_START]) && c == 'N')
    return ndata(s, l, c, valid);
  return scan_name(l, c, valid) || scan_word(s, l, c, valid);
}

static bool end_of_input(Scanner *s, TSLexer *l, const bool *valid) {
  if (valid[AT_EOF]) return finish(l, AT_EOF);
  if (valid[NO_ROOT]) return finish(l, NO_ROOT);
  if (valid[DTD_KEYWORD_END]) return finish(l, DTD_KEYWORD_END);
  if (valid[NO_ITEM_AHEAD]) return finish(l, NO_ITEM_AHEAD);
  if (valid[NO_OPERAND_AHEAD]) return finish(l, NO_OPERAND_AHEAD);
  bool unclosed = valid[UNCLOSED] && (s->tags || s->overflow);
  if (!unclosed && !valid[PARTIAL_TAG]) return false;
  pop(s);
  return finish(l, unclosed ? UNCLOSED : PARTIAL_TAG);
}

static bool scan_item(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  return scan_tag(s, l, c, valid) ||
    scan_declaration(s, l, c, valid) ||
    missing_part(s, l, c, valid) ||
    scan_dtd(s, l, c, valid);
}

static enum Token adjoined(enum Token missing, int32_t c) {
  if (missing == NO_NOTATION_LIST && (c == '#' || quote(c)))
    return NO_LIST_BEFORE_DEFAULT;
  return missing == NO_DEFAULT_DECL && name_char(c)
    ? NO_DEFAULT_BEFORE_DEFINITION
    : missing;
}

static bool missing_attdef_item(
  Scanner *s,
  TSLexer *l,
  int32_t c,
  enum Token item,
  const bool *valid
) {
  enum Token missing = adjoined(item, c);
  if (valid[NO_DEFINITION_AHEAD]) {
    bool blank = space(c);
    if (definition_ahead(l, c, item)) return emit(l, missing);
    return !blank && emit(l, NO_DEFINITION_AHEAD);
  }
  if (!valid[LAST_WORD_START]) return emit(l, missing);
  uint32_t length = 0;
  for (; name_char(c); c = read_char(l)) length++;
  bool last = !split_name(l, &c) && definition_ahead(l, c, item);
  return measured(s, l, length, last ? LAST_WORD_START : STRAY_NAME_START);
}

static bool before_quantifier(TSLexer *l, int32_t c, const bool *valid) {
  bool damaged = input_problem(c);
  c = skip_damage(l, c);
  if (one_of(c, "?*+")) return damaged && emit(l, QUANTIFIER_AHEAD);
  if (!valid[NO_MIXED_STAR]) return emit(l, NO_QUANTIFIER_AHEAD);
  return emit(l, c == END ? AT_EOF : NO_MIXED_STAR);
}

static bool scan_token(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  return scan_text(s, l, c, valid) ||
    scan_markup(s, l, c, valid) ||
    scan_reference(l, c, valid) ||
    scan_name_rest(l, c, valid) ||
    scan_item(s, l, c, valid);
}

static bool scan(Scanner *s, TSLexer *l, const bool *valid) {
  if (valid[REFERENCE_END]) return finish(l, REFERENCE_END);
  if (l->eof(l)) return end_of_input(s, l, valid);
  l->mark_end(l);
  int32_t c = read_char(l);
  if (s->text_length) {
    if (valid[MEASURED_TEXT] && xml_char(c)) return measured_text(s, l);
    if (valid[TEXT_SPLIT]) return emit(l, TEXT_SPLIT);
  }
  if (valid[DTD_KEYWORD_END] || valid[DTD_KEYWORD_DAMAGE])
    return keyword_end(s, l, c, valid);
  if (valid[NO_ITEM_AHEAD] || valid[NO_OPERAND_AHEAD])
    return decided_item(s, l, c, valid);
  enum Token item = attdef_item(valid);
  if (item != NO_DEFINITION_AHEAD && at_attdef_item(c, valid))
    return missing_attdef_item(s, l, c, item, valid);
  if (
    valid[QUANTIFIER_AHEAD] &&
    !valid[NAME_PART] &&
    (valid[NO_MIXED_STAR] || input_problem(c))
  )
    return before_quantifier(l, c, valid);
  if (valid[BAD_CHAR] && !xml_char(c)) return bad_input(l, c);
  if (valid[NO_VERSION])
    return bare_value(l, c, valid) || missing_version(l, c, valid);
  if (valid[NO_VALUE_AFTER_DAMAGE]) return value_after_damage(l, c, valid);
  if (valid[INSTRUCTION_ANGLE] && c == '>') return finish(l, INSTRUCTION_ANGLE);
  return scan_token(s, l, c, valid);
}

void *tree_sitter_xml_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}
void tree_sitter_xml_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned
tree_sitter_xml_external_scanner_serialize(void *payload, char *buffer) {
  const Scanner *s = payload;
  if (
    !s ||
    (!s->used && !s->overflow && !s->text_length && !s->open_item && !s->subset)
  )
    return 0;
  size_t n = offsetof(Scanner, names) + s->used;
  memcpy(buffer, s, n);
  return (unsigned)n;
}

void tree_sitter_xml_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  Scanner *s = payload;
  if (!s) return;
  s->tags = s->used = s->open_item = 0;
  s->overflow = s->text_length = 0;
  s->subset = false;
  if (length >= offsetof(Scanner, names) && length <= sizeof(*s))
    memcpy(s, buffer, length);
}

bool tree_sitter_xml_external_scanner_scan(
  void *payload,
  TSLexer *l,
  const bool *valid
) {
  if (!payload || valid[ERROR_SENTINEL]) return false;
  bool ok = scan(payload, l, valid);
  if (l->lookahead >= 128) advance(l);
  return ok;
}
