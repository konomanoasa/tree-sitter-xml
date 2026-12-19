#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum { CAPACITY = TREE_SITTER_SERIALIZATION_BUFFER_SIZE - 8, DAMAGED_NAME = 1 };

typedef struct {
  uint32_t overflow;
  uint16_t tags, used;
  char names[CAPACITY];
} Scanner;

typedef char
  StateFits[sizeof(Scanner) <= TREE_SITTER_SERIALIZATION_BUFFER_SIZE ? 1 : -1];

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

static bool input_problem(TSLexer *l) {
  return !xml_char(l->lookahead) && !l->eof(l);
}

static bool split_name(TSLexer *l) {
  if (!input_problem(l)) return false;
  do advance(l);
  while (input_problem(l));
  return name_char(l->lookahead);
}

static bool space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static bool quote(int32_t c) {
  return c == '\'' || c == '"';
}

static const char *consume(TSLexer *l, const char *word) {
  while (*word && l->lookahead == *word) {
    advance(l);
    word++;
  }
  return word;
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

static bool matches_keyword(TSLexer *l, const char *word) {
  while (*word) {
    while (input_problem(l)) advance(l);
    if (l->lookahead != *word) return false;
    word = consume(l, word);
  }
  return true;
}

static const Keyword *declaration_keyword(int32_t c) {
  for (size_t i = 0; i < sizeof DECL_KEYWORDS / sizeof *DECL_KEYWORDS; i++)
    if (*DECL_KEYWORDS[i].word == c) return &DECL_KEYWORDS[i];
  return NULL;
}

static bool declaration_start(TSLexer *l) {
  if (!matches_keyword(l, "?xml") || name_char(l->lookahead)) return false;
  if (!split_name(l)) return true;
  const Keyword *k = declaration_keyword(l->lookahead);
  return k && matches_keyword(l, k->word) && !name_char(l->lookahead);
}

static bool text_run(TSLexer *l, const char *stops, enum Token token) {
  do advance(l);
  while (
    xml_char(l->lookahead) &&
    (l->lookahead >= 128 || !strchr(stops, l->lookahead))
  );
  return finish(l, token);
}

static size_t read_name(TSLexer *l, char *name, bool *at_eof) {
  size_t n = 0;
  while (name_char(l->lookahead)) {
    uint32_t c = (uint32_t)l->lookahead;
    if (n < CAPACITY) {
      if (c < 128) name[n++] = (char)c;
      else
        for (int shift = 0; shift < 21; shift += 7)
          name[n++] = (char)(128 | ((c >> shift) & 127));
    }
    advance(l);
  }
  name[n++] = 0;
  *at_eof = l->eof(l);
  return split_name(l) ? 0 : n;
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

static bool markup(Scanner *s, TSLexer *l, const bool *valid) {
  char name[CAPACITY + 3];
  bool at_eof;
  l->mark_end(l);
  advance(l);
  if (valid[EXTRA_ROOT_PREFIX] && l->eof(l)) return emit(l, EXTRA_ROOT_PREFIX);
  bool damaged_open = input_problem(l);
  while (input_problem(l)) advance(l);
  if (valid[DECLARATION] && l->lookahead == '?')
    return declaration_start(l) && emit(l, DECLARATION);
  if (!damaged_open && l->lookahead == '!' && valid[UNKNOWN_MARKUP]) {
    advance(l);
    const char *word = l->lookahead == '-' ? "--"
      : l->lookahead == '['                ? "[CDATA["
                                           : "DOCTYPE";
    const char *p = consume(l, word);
    if (!*p) return false;
    if (*word == 'D' && input_problem(l)) {
      l->mark_end(l);
      return !matches_keyword(l, p) && emit(l, UNKNOWN_MARKUP);
    }
    if (l->eof(l))
      return finish(
        l,
        *word == '['                  ? CDATA_PREFIX
          : *word == 'D' && p != word ? DOCTYPE_PREFIX
                                      : MARKUP_PREFIX
      );
    while (xml_char(l->lookahead) && l->lookahead != '>' && l->lookahead != '<')
      advance(l);
    return finish(l, UNKNOWN_MARKUP);
  }
  if (l->lookahead != '/') {
    if (!valid[OPEN] || l->lookahead == '!' || l->lookahead == '?')
      return false;
    size_t n = read_name(l, name, &at_eof);
    if (!n) {
      name[0] = DAMAGED_NAME;
      name[1] = 0;
      n = 2;
    }
    if (s->overflow || !remember(s, name, n)) s->overflow++;
    s->tags = s->used;
    return emit(l, OPEN);
  }

  advance(l);
  while (input_problem(l)) advance(l);
  size_t n = read_name(l, name, &at_eof);
  enum Token token = STRAY;
  if (s->overflow || (!n && s->tags)) token = MATCH;
  else {
    for (size_t end = s->tags, start; end; end = start) {
      start = previous(s, end);
      if (n == end - start && !memcmp(name, s->names + start, n)) {
        token = end == s->tags ? MATCH : INTERRUPTED;
        break;
      }
    }
  }
  if (token != MATCH && s->tags) {
    size_t start = previous(s, s->tags);
    if (token == STRAY && s->names[start] == DAMAGED_NAME) token = MATCH;
    else if (
      at_eof && n < s->tags - start && !memcmp(name, s->names + start, n - 1)
    )
      token = token == STRAY ? MATCH : UNCLOSED;
  }
  if (!valid[token]) return false;
  if (token != STRAY) pop(s);
  return emit(l, token);
}

static bool attribute(Scanner *s, TSLexer *l, const bool *valid) {
  char name[CAPACITY + 3];
  bool at_eof;
  l->mark_end(l);
  size_t n = read_name(l, name, &at_eof);
  bool ns = !strncmp(name, "xmlns:", 6) || (n && !strcmp(name, "xmlns"));
  bool duplicate = false;
  for (size_t i = s->tags; n && i < s->used;) {
    const char *other = s->names + i;
    if (!strcmp(name, other)) {
      duplicate = true;
      break;
    }
    i += strlen(other) + 1;
  }
  enum Token token = ns ? (duplicate ? REPEATED_NS : NAMESPACE)
                        : (duplicate ? DUPLICATE : ATTRIBUTE);
  if (duplicate && at_eof) token = ns ? REPEATED_NS_PREFIX : DUPLICATE_PREFIX;
  if (!valid[token]) return false;
  if (n && !duplicate) remember(s, name, n);
  return emit(l, token);
}

static int digit(int32_t c) {
  if (between(c, '0', '9')) return c - '0';
  if (between(c, 'A', 'F')) return c - 'A' + 10;
  if (between(c, 'a', 'f')) return c - 'a' + 10;
  return 16;
}

static bool number(TSLexer *l, bool hex) {
  int base = hex ? 16 : 10;
  if (digit(l->lookahead) >= base) return finish(l, NO_REFERENCE_DIGITS);
  int32_t value = 0;
  do {
    if (value <= 0x10FFFF) value = value * base + digit(l->lookahead);
    advance(l);
  } while (digit(l->lookahead) < base);
  if (xml_char(value)) return finish(l, hex ? HEX : DECIMAL);
  bool extendable = l->eof(l) && value <= 0x10FFFF / base;
  return finish(l, extendable ? NUMBER_PREFIX : BAD_NUMBER);
}

static bool ncname(TSLexer *l, const bool *valid) {
  if (!name_char(l->lookahead)) {
    if (valid[NO_PI_TARGET]) return finish(l, NO_PI_TARGET);
    return valid[NO_ENTITY_NAME] && finish(l, NO_ENTITY_NAME);
  }
  bool legal = initial(l->lookahead);
  const char *reserved = valid[PROCESSING_TARGET] ? "xml" : NULL;
  do {
    int32_t c = l->lookahead;
    if (c == ':') legal = false;
    if (reserved) {
      if (between(c, 'A', 'Z')) c += 'a' - 'A';
      reserved = c == *reserved ? reserved + 1 : NULL;
    }
    advance(l);
  } while (name_char(l->lookahead));
  bool at_eof = l->eof(l);
  l->mark_end(l);
  if (split_name(l)) return emit(l, SPLIT_NAME);
  if (valid[ENTITY_NAME]) return emit(l, legal ? ENTITY_NAME : BAD_ENTITY);
  if (valid[NOTATION_NAME])
    return emit(l, legal ? NOTATION_NAME : BAD_NOTATION);
  if (!legal) return emit(l, BAD_TARGET);
  if (reserved && !*reserved)
    return emit(l, at_eof ? RESERVED_PREFIX : RESERVED_TARGET);
  return emit(l, PROCESSING_TARGET);
}

static bool content(TSLexer *l, enum Token token) {
  bool found = false;
  int32_t marker = token == COMMENT_TEXT ? '-'
    : token == PROCESSING_DATA           ? '?'
                                         : ']';
  while (xml_char(l->lookahead)) {
    int32_t c = l->lookahead;
    if (token == TEXT && (c == '<' || c == '&')) break;
    if (c != marker) {
      advance(l);
      found = true;
      continue;
    }
    l->mark_end(l);
    advance(l);
    if (marker == '?') {
      if (l->lookahead == '>' || l->eof(l)) return found && emit(l, token);
      if (input_problem(l)) {
        if (found) return emit(l, token);
        l->mark_end(l);
        while (input_problem(l)) advance(l);
        return l->lookahead != '>' && emit(l, token);
      }
    } else if (l->lookahead == marker) {
      if (found) return emit(l, token);
      l->mark_end(l);
      advance(l);
      if (l->lookahead == '>') {
        if (token != TEXT) return false;
        advance(l);
        return finish(l, CLOSE_IN_TEXT);
      }
      if (marker == '-') {
        if (l->eof(l)) return false;
        if (l->lookahead == '-') return emit(l, DOUBLE_HYPHEN);
        return finish(l, DOUBLE_HYPHEN);
      }
      return emit(l, token);
    }
    found = true;
  }
  return found && finish(l, token);
}

static bool
quoted_text(TSLexer *l, enum Token token, int32_t delimiter, int32_t special) {
  bool found = false;
  while (xml_char(l->lookahead) && l->lookahead != delimiter) {
    if (special && (l->lookahead == special || l->lookahead == '&')) break;
    advance(l);
    found = true;
  }
  return found && finish(l, token);
}

static bool declaration_value(TSLexer *l, const bool *valid) {
  enum Token token = valid[VERSION_NUMBER] ? VERSION_NUMBER
    : valid[ENCODING_NAME]                 ? ENCODING_NAME
    : valid[YES]                           ? (l->lookahead == 'y' ? YES : NO)
                                           : DECLARATION_FRAGMENT;
  const char *word = token == YES ? "yes" : "no";
  size_t length = 0;
  bool at_eof = false;
  for (;;) {
    int32_t c = l->lookahead;
    l->mark_end(l);
    if (!xml_char(c)) {
      at_eof = l->eof(l);
      if (!at_eof) token = DECLARATION_FRAGMENT;
      break;
    }
    if (quote(c) || c == '<' || c == '>') break;
    advance(l);
    if (c == '?' && (l->lookahead == '>' || l->eof(l))) break;
    if (token == VERSION_NUMBER) {
      if (length < 2 ? c != "1."[length] : !between(c, '0', '9'))
        token = DECL_TEXT;
    } else if (token == ENCODING_NAME) {
      bool letter = between(c, 'a', 'z') || between(c, 'A', 'Z');
      bool other = between(c, '0', '9') || c == '_' || c == '.' || c == '-';
      if (!letter && (!length || !other)) token = DECL_TEXT;
    } else if (token == YES || token == NO) {
      if (c != *word) token = DECL_TEXT;
      else word++;
    }
    length++;
  }
  if (!length) {
    if (valid[EMPTY_DECL_VALUE]) return emit(l, EMPTY_DECL_VALUE);
    return !quote(l->lookahead) &&
      valid[DECL_NO_QUOTE] &&
      emit(l, DECL_NO_QUOTE);
  }
  if (token == VERSION_NUMBER && length < 3)
    token = at_eof ? VERSION_PREFIX : DECL_TEXT;
  if ((token == YES || token == NO) && *word)
    token = at_eof ? STANDALONE_PREFIX : DECL_TEXT;
  return emit(l, token);
}

static const enum Token EOF_TOKENS[] = {
  DECL_EQUALS_EOF,
  DECL_VALUE_EOF,
  DECL_QUOTE_EOF,
  EOF_DOCTYPE_NAME,
  LITERAL_EOF,
  EOF_GROUP_ITEM,
  DTD_EOF,
  EOF_MARKUP_CLOSE,
  EOF_SUBSET_CLOSE,
  EOF_DOCTYPE_CLOSE,
  EOF_VERSION,
  EOF_DECLARATION_CLOSE,
  EOF_ENTITY_NAME,
  EOF_REFERENCE_DIGITS,
  EOF_SEMICOLON,
  EOF_PI_TARGET,
  COMMENT_EOF,
  CDATA_EOF,
  EOF_PI_CLOSE,
  QUOTE_EOF,
  EOF_TAG_NAME,
  EOF_LOCAL_NAME,
  EOF_TAG_CLOSE,
  EOF_ATTRIBUTE_VALUE,
  EOF_ASSIGNMENT,
};

static bool scan(Scanner *s, TSLexer *l, const bool *valid) {
  if (l->eof(l)) {
    if (valid[PARTIAL_TAG]) {
      pop(s);
      return finish(l, PARTIAL_TAG);
    }
    for (size_t i = 0; i < sizeof EOF_TOKENS / sizeof *EOF_TOKENS; i++)
      if (valid[EOF_TOKENS[i]]) return finish(l, EOF_TOKENS[i]);
    if (valid[UNCLOSED] && (s->tags || s->overflow)) {
      pop(s);
      return finish(l, UNCLOSED);
    }
    return valid[NO_ROOT] && finish(l, NO_ROOT);
  }
  int32_t c = l->lookahead;
  if (valid[NO_VERSION]) {
    l->mark_end(l);
    while (space(l->lookahead) || input_problem(l)) advance(l);
    if (l->eof(l)) return emit(l, EOF_VERSION);
    return emit(l, l->lookahead == 'v' ? VERSION_START : NO_VERSION);
  }
  if (valid[BAD_CHAR] && !xml_char(c)) {
    bool decode = undecodable(c);
    do advance(l);
    while (input_problem(l) && undecodable(l->lookahead) == decode);
    return finish(l, decode ? DECODE : BAD_CHAR);
  }
  if (valid[INSTRUCTION_ANGLE] && c == '>') {
    advance(l);
    return finish(l, INSTRUCTION_ANGLE);
  }
  if (valid[MARKUP_CLOSE] && c == '>') {
    advance(l);
    return finish(l, MARKUP_CLOSE);
  }
  if (valid[MARKUP_REST] && c != '<' && c != '>')
    return text_run(l, "<>", MARKUP_REST);
  bool boundary = c == '?' || c == '>' || c == '<';
  const Keyword *k = declaration_keyword(c);
  if (k && valid[DECL_GAP] && !valid[DECL_BARE]) return finish(l, DECL_GAP);
  if (k && valid[k->partial]) {
    const char *rest = consume(l, k->word);
    if (!*rest || name_char(l->lookahead)) return false;
    if (input_problem(l)) {
      l->mark_end(l);
      return !matches_keyword(l, rest) && emit(l, k->invalid);
    }
    return finish(l, l->eof(l) ? k->partial : k->invalid);
  }
  if (valid[DECL_NO_ASSIGNMENT] && boundary)
    return finish(l, DECL_NO_ASSIGNMENT);
  if (valid[DECL_NO_EQUALS] && quote(c)) return finish(l, DECL_NO_EQUALS);
  if (valid[DECL_NO_VALUE] && boundary) return finish(l, DECL_NO_VALUE);
  if (
    valid[DECL_BARE] &&
    !space(c) &&
    !boundary &&
    (!quote(c) || !valid[DECL_NO_VALUE])
  )
    return text_run(l, " \t\r\n?<>", DECL_BARE);
  if (valid[DECLARATION_FRAGMENT]) return declaration_value(l, valid);
  if (valid[DECL_NO_QUOTE] && boundary) return finish(l, DECL_NO_QUOTE);
  if (valid[NO_DOCTYPE_NAME] && (c == '>' || c == '[' || c == '<'))
    return finish(l, NO_DOCTYPE_NAME);
  if (valid[NO_ATTR_NAME] && c == '=') return finish(l, NO_ATTR_NAME);
  if (valid[SLASH_SPACE] && space(c)) {
    do advance(l);
    while (space(l->lookahead));
    return finish(l, SLASH_SPACE);
  }
  bool dtd_end = c == '>' || c == ']' || c == '<';
  if (valid[NO_GROUP_ITEM] && (dtd_end || c == ')' || c == ',' || c == '|'))
    return finish(l, NO_GROUP_ITEM);
  if (valid[DTD_BOUNDARY] && dtd_end) return finish(l, DTD_BOUNDARY);
  if (valid[NO_MARKUP_CLOSE] && (c == ']' || c == '<'))
    return finish(l, NO_MARKUP_CLOSE);
  if (valid[NO_SUBSET_CLOSE] && c == '>') return finish(l, NO_SUBSET_CLOSE);
  if (valid[NO_DOCTYPE_CLOSE] && c == '<') return finish(l, NO_DOCTYPE_CLOSE);
  if (valid[NO_DECLARATION_CLOSE] && (c == '<' || c == '>'))
    return finish(l, NO_DECLARATION_CLOSE);
  if (valid[OUTSIDE] && c != '<' && !space(c))
    return text_run(l, " \t\r\n<", OUTSIDE);
  if (valid[DECIMAL] || valid[HEX]) return number(l, valid[HEX]);
  if ((valid[NAME_FRAGMENT] || valid[NMTOKEN]) && name_char(c)) {
    do advance(l);
    while (name_char(l->lookahead));
    l->mark_end(l);
    if (split_name(l)) return emit(l, SPLIT_NAME);
    return emit(l, valid[NAME_FRAGMENT] ? NAME_FRAGMENT : NMTOKEN);
  }
  if (valid[ENTITY_NAME] || valid[NOTATION_NAME] || valid[PROCESSING_TARGET])
    return ncname(l, valid);
  if (valid[NO_SEMICOLON]) return c != ';' && finish(l, NO_SEMICOLON);
  if (valid[PROCESSING_DATA]) return content(l, PROCESSING_DATA);
  if (valid[NO_PI_CLOSE] && (c == '<' || c == '>'))
    return finish(l, NO_PI_CLOSE);
  if (valid[CDATA_TEXT]) return content(l, CDATA_TEXT);
  if (valid[COMMENT_TEXT]) return content(l, COMMENT_TEXT);
  if (valid[LESS] && c == '<') {
    advance(l);
    return finish(l, LESS);
  }
  if (c == '<' && (valid[OPEN] || valid[STRAY])) return markup(s, l, valid);
  if (valid[TEXT] && c != '<') return content(l, TEXT);
  if (valid[DOUBLE]) return quoted_text(l, DOUBLE, '"', '<');
  if (valid[SINGLE]) return quoted_text(l, SINGLE, '\'', '<');
  if (valid[SYSTEM_DOUBLE]) return quoted_text(l, SYSTEM_DOUBLE, '"', 0);
  if (valid[SYSTEM_SINGLE]) return quoted_text(l, SYSTEM_SINGLE, '\'', 0);
  if (valid[ENTITY_DOUBLE]) return quoted_text(l, ENTITY_DOUBLE, '"', '%');
  if (valid[ENTITY_SINGLE]) return quoted_text(l, ENTITY_SINGLE, '\'', '%');
  if (valid[COLON] && c == ':') {
    do advance(l);
    while (l->lookahead == ':');
    return finish(l, COLON);
  }
  if (valid[NAME_PART] && continuation(c)) {
    do advance(l);
    while (continuation(l->lookahead));
    return finish(l, NAME_PART);
  }
  if (valid[BEFORE_EQUALS] || valid[NO_EQUALS]) {
    if (quote(c)) return finish(l, NO_EQUALS);
    if (c == '=') return false;
    if (valid[BEFORE_EQUALS]) {
      l->mark_end(l);
      if (space(c) || input_problem(l)) {
        do advance(l);
        while (space(l->lookahead) || input_problem(l));
        if (l->eof(l)) return emit(l, EOF_ASSIGNMENT);
        if (quote(l->lookahead) || l->lookahead == '=')
          return emit(l, BEFORE_EQUALS);
      }
      return emit(l, NO_ASSIGNMENT);
    }
  }
  bool tag_end = c == '>' || c == '<' || c == '/';
  if (valid[NO_ATTRIBUTE_VALUE] && tag_end)
    return finish(l, NO_ATTRIBUTE_VALUE);
  if (
    valid[BARE] &&
    !space(c) &&
    !tag_end &&
    (!quote(c) || !valid[NO_ATTRIBUTE_VALUE])
  )
    return text_run(l, " \t\r\n<>/", BARE);
  if (name_char(c)) {
    if (valid[ATTRIBUTE]) return attribute(s, l, valid);
    if (valid[LOCAL_NAME] && (c != ':' || !valid[NO_LOCAL_NAME])) {
      do advance(l);
      while (continuation(l->lookahead));
      bool prefix = l->lookahead == ':';
      l->mark_end(l);
      if (split_name(l)) return emit(l, SPLIT_NAME);
      if (!initial(c))
        return emit(
          l,
          c != ':' && valid[BAD_PREFIX] && prefix ? BAD_PREFIX : BAD_START
        );
      return emit(l, valid[PREFIX] && prefix ? PREFIX : LOCAL_NAME);
    }
  }
  if (valid[GAP] && (name_char(c) || c == '=')) return finish(l, GAP);
  if (valid[NO_TAG_NAME]) return finish(l, NO_TAG_NAME);
  if (valid[NO_LOCAL_NAME]) return finish(l, NO_LOCAL_NAME);
  if (valid[NO_TAG_CLOSE] && c == '<') {
    s->used = s->tags;
    return finish(l, NO_TAG_CLOSE);
  }
  if (valid[EMPTY_CLOSE] && c == '/') {
    advance(l);
    if (l->lookahead != '>') {
      if (!valid[SLASH]) return false;
      pop(s);
      return finish(l, SLASH);
    }
    advance(l);
    pop(s);
    return finish(l, EMPTY_CLOSE);
  }
  if (valid[START_CLOSE] && c == '>') {
    advance(l);
    s->used = s->tags;
    return finish(l, START_CLOSE);
  }
  return false;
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
  if (!s || (!s->used && !s->overflow)) return 0;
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
  s->tags = s->used = 0;
  s->overflow = 0;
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
