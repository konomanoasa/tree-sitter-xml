#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum {
  CAPACITY = TREE_SITTER_SERIALIZATION_BUFFER_SIZE - 12,
  DAMAGED_NAME = 1,
  END = 0x110000
};

typedef struct {
  uint32_t overflow, text_length;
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

static bool dtd_word_char(int32_t c) {
  if (c < 128)
    return between(c, 'a', 'z') ||
      between(c, 'A', 'Z') ||
      between(c, '0', '9') ||
      c == '_' ||
      c == '.' ||
      c == ':' ||
      c == '-';
  return between(c, 0x80, 0xD7FF) ||
    between(c, 0xF900, 0xFFFD) ||
    between(c, 0x10000, 0xEFFFF);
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

// Character classes reject NUL and surrogates, so a matching lookahead is a
// whole character.
static int32_t take_run(TSLexer *l, bool (*more)(int32_t)) {
  int32_t c;
  do {
    while (more(l->lookahead)) advance(l);
    c = take(l);
  } while (more(c));
  return c;
}

static int32_t next_xml_char(TSLexer *l) {
  int32_t c;
  do c = read_char(l);
  while (input_problem(c));
  return c;
}

static bool bad_input(TSLexer *l, int32_t c) {
  bool decode = undecodable(c);
  do c = take(l);
  while (input_problem(c) && undecodable(c) == decode);
  return emit(l, decode ? DECODE : BAD_CHAR);
}

static bool split_name(TSLexer *l, int32_t c) {
  return input_problem(c) && name_char(next_xml_char(l));
}

static bool space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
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

static bool before_value_text(int32_t c) {
  return markup_text(c) &&
    !quote(c) &&
    c != '%' &&
    c != '(' &&
    c != '[' &&
    c != ']';
}

static bool dtd_punctuation(int32_t c) {
  return !name_char(c) && before_value_text(c);
}

static bool content_punctuation(int32_t c) {
  return c != '#' && dtd_punctuation(c);
}

static bool doctype_punctuation(int32_t c) {
  return dtd_punctuation(c) || c == '(' || c == ']';
}

static int32_t
consume(TSLexer *l, int32_t c, const char **word, int32_t (*next)(TSLexer *)) {
  while (**word && c == **word) {
    (*word)++;
    c = next(l);
  }
  return c;
}

static int32_t after_content_prefix(TSLexer *l, int32_t c) {
  if (c != 'E' && c != 'A') return c;
  const char *word = c == 'E' ? "EMPTY" : "ANY";
  return consume(l, c, &word, read_char);
}

static int32_t match_keyword(TSLexer *l, int32_t c, const char **word) {
  while (**word) {
    while (input_problem(c)) c = read_char(l);
    if (c != **word) break;
    (*word)++;
    c = read_char(l);
  }
  return c;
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
  if (c == END) return true;
  if (xml_char(c)) return !name_char(c);
  c = next_xml_char(l);
  if (!name_char(c)) return true;
  const Keyword *k = declaration_keyword(c);
  if (!k) return false;
  word = k->word + 1;
  c = match_keyword(l, read_char(l), &word);
  return !*word && !name_char(c);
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
  for (; dtd_word_char(c); c = take(l)) found = found || c >= 0x10000;
  return found && emit(l, token);
}

static bool default_after_notation(TSLexer *l, int32_t c) {
  while (space(c) || input_problem(c)) c = read_char(l);
  if (c != '#') return quote(c);
  c = next_xml_char(l);
  if (!name_char(c)) return false;
  do c = next_xml_char(l);
  while (name_char(c));
  while (space(c) || input_problem(c)) c = read_char(l);
  return c != '(' && c != '%';
}

static bool default_without_value(TSLexer *l, int32_t c) {
  bool split = input_problem(c);
  if (split) c = next_xml_char(l);
  const char *word = c == 'I' ? "IMPLIED" : "REQUIRED";
  c = consume(l, c, &word, read_char);
  if (*word && input_problem(c)) {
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

static size_t read_name(TSLexer *l, int32_t c, char *name, bool *at_eof) {
  size_t n = 0;
  for (; name_char(c); c = read_char(l)) {
    append(name, &n, c);
    while (name_char(l->lookahead)) {
      append(name, &n, l->lookahead);
      advance(l);
    }
  }
  name[n++] = 0;
  *at_eof = c == END;
  return split_name(l, c) ? 0 : n;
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
  bool split = false;
  switch (c) {
    case 'A':
      word = "ATTLIST";
      break;
    case 'N':
      word = "NOTATION";
      break;
    case 'E':
      c = read_char(l);
      split = input_problem(c);
      if (split) c = next_xml_char(l);
      word = c == 'L' ? "LEMENT" : "NTITY";
      break;
    default:
      return emit(l, UNKNOWN_DTD_MARKUP);
  }
  c = consume(l, c, &word, read_char);
  if (!*word || (c == END && !split)) return false;
  if (input_problem(c)) match_keyword(l, c, &word);
  return *word && emit(l, UNKNOWN_DTD_MARKUP);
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
      while (input_problem(c)) c = read_char(l);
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

static bool markup(Scanner *s, TSLexer *l, const bool *valid) {
  char name[CAPACITY + 3];
  bool at_eof;
  int32_t c = read_char(l);
  if (valid[EXTRA_ROOT_PREFIX] && c == END) return emit(l, EXTRA_ROOT_PREFIX);
  while (input_problem(c)) c = read_char(l);
  if (valid[DECLARATION] && c == '?')
    return declaration_start(l, c) && emit(l, DECLARATION);
  if (c == '!' && valid[UNKNOWN_MARKUP]) return markup_start(l);
  if (c != '/') {
    if (!valid[OPEN] || c == '!' || c == '?') return false;
    size_t n = read_name(l, c, name, &at_eof);
    if (!n) {
      name[0] = DAMAGED_NAME;
      name[1] = 0;
      n = 2;
    }
    if (s->overflow || !remember(s, name, n)) s->overflow++;
    s->tags = s->used;
    return emit(l, OPEN);
  }

  c = read_char(l);
  while (input_problem(c)) c = read_char(l);
  size_t n = read_name(l, c, name, &at_eof);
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

static bool attribute(Scanner *s, TSLexer *l, int32_t c, const bool *valid) {
  char name[CAPACITY + 3];
  bool at_eof;
  size_t n = read_name(l, c, name, &at_eof);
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

static bool number(TSLexer *l, int32_t c, bool hex) {
  int base = hex ? 16 : 10;
  if (digit(c) >= base) return emit(l, NO_REFERENCE_DIGITS);
  int32_t value = 0;
  do {
    if (value <= 0x10FFFF) value = value * base + digit(c);
    c = take(l);
  } while (digit(c) < base);
  if (input_problem(c) && digit(next_xml_char(l)) < base)
    return emit(l, SPLIT_DIGITS);
  if (xml_char(value)) return emit(l, hex ? HEX : DECIMAL);
  bool extendable = c == END && value <= 0x10FFFF / base;
  return emit(l, extendable ? NUMBER_PREFIX : BAD_NUMBER);
}

static bool ncname(TSLexer *l, int32_t c, const bool *valid) {
  if (!xml_char(c) && valid[BAD_CHAR]) return bad_input(l, c);
  if (!name_char(c)) {
    if (valid[NO_PI_TARGET]) return emit(l, NO_PI_TARGET);
    if (valid[NO_LOCAL_NAME]) return emit(l, NO_LOCAL_NAME);
    return valid[NO_ENTITY_NAME] && emit(l, NO_ENTITY_NAME);
  }
  bool legal = initial(c);
  const char *reserved = valid[PROCESSING_TARGET] ? "xml" : NULL;
  do {
    if (c == ':') legal = false;
    if (reserved) {
      if (between(c, 'A', 'Z')) c += 'a' - 'A';
      reserved = c == *reserved ? reserved + 1 : NULL;
    }
    c = take(l);
  } while (name_char(c));
  if (split_name(l, c)) return emit(l, SPLIT_NAME);
  if (valid[NAME_FRAGMENT]) return emit(l, NAME_FRAGMENT);
  if (valid[ENTITY_NAME]) return emit(l, legal ? ENTITY_NAME : BAD_ENTITY);
  if (valid[NOTATION_NAME])
    return emit(l, legal ? NOTATION_NAME : BAD_NOTATION);
  if (!legal) return emit(l, BAD_TARGET);
  if (reserved && !*reserved)
    return emit(l, c == END ? RESERVED_PREFIX : RESERVED_TARGET);
  return emit(l, PROCESSING_TARGET);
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
  s->text_length = length;
  return length && emit(l, token);
}

static bool instruction_end(TSLexer *l) {
  int32_t c = next_xml_char(l);
  return c == '>' || c == END;
}

static bool pi_data_start(Scanner *s, TSLexer *l, int32_t c, bool gap) {
  uint32_t length = 0;
  bool question = false;
  for (; c != END; c = read_char(l)) {
    if (!xml_char(c)) {
      if (!length) return bad_input(l, c);
      if (question && instruction_end(l)) length--;
      break;
    }
    question = c == '?';
    if (
      question &&
      (l->eof(l) ||
        l->lookahead == '>' ||
        (gap && !length && l->lookahead == '<'))
    )
      break;
    length++;
  }
  s->text_length = length;
  return length && emit(l, gap ? PI_GAP : PI_DATA_START);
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
  return found && emit(l, COMMENT_TEXT);
}

static enum Token pubid_class(int32_t c, enum Token text) {
  if (!xml_char(c)) return undecodable(c) ? DECODE : BAD_CHAR;
  if (
    between(c, 'a', 'z') ||
    between(c, 'A', 'Z') ||
    between(c, '0', '9') ||
    (c < 128 && strchr(" \r\n-'()+,./:=?;!*#@$_%", c))
  )
    return text;
  return BAD_PUBID_CHAR;
}

static bool pubid_text(TSLexer *l, int32_t c, enum Token text) {
  int32_t delimiter = text == PUBID_DOUBLE ? '"' : '\'';
  if (c == delimiter) return false;
  enum Token token = pubid_class(c, text);
  do c = take(l);
  while (c != END && c != delimiter && pubid_class(c, text) == token);
  return emit(l, token);
}

static bool before_version(TSLexer *l, int32_t c) {
  if (c == '<' || c == '>') return false;
  if (c == '?') return !instruction_end(l);
  const Keyword *k = declaration_keyword(c);
  if (!k || c == 'v') return true;
  const char *rest = k->word;
  c = consume(l, c, &rest, read_char);
  if (name_char(c)) return true;
  if (!input_problem(c)) return false;
  c = next_xml_char(l);
  if (!name_char(c)) return false;
  c = match_keyword(l, c, &rest);
  return *rest || name_char(c);
}

static bool declaration_equals(TSLexer *l, int32_t c) {
  while (space(c) || input_problem(c) || unexpected_assignment_char(c))
    c = read_char(l);
  return c == '=';
}

static bool declaration_name(TSLexer *l, int32_t c, const bool *valid) {
  const Keyword *k = declaration_keyword(c);
  const char *rest = k && valid[k->partial] ? k->word : NULL;
  if (rest) c = consume(l, c, &rest, take);
  if (name_char(c)) {
    rest = NULL;
    c = take_run(l, name_char);
  }
  bool eof = c == END;
  if (input_problem(c)) {
    c = next_xml_char(l);
    if (name_char(c)) {
      if (rest) {
        c = match_keyword(l, c, &rest);
        if (!*rest && !name_char(c)) return false;
      }
      return emit(l, SPLIT_NAME);
    }
  }
  if (rest) return *rest && emit(l, eof ? k->partial : k->invalid);
  return emit(l, declaration_equals(l, c) ? DECL_UNKNOWN : DECL_UNKNOWN_BARE);
}

static bool
declaration_content(Scanner *s, TSLexer *l, int32_t c, enum Token token) {
  bool before_value = token == DECL_BEFORE_VALUE_START;
  uint32_t length = 0;
  for (;;) {
    if (!xml_char(c) || space(c) || c == '<' || c == '>') break;
    if (before_value && c != '=' && c != '?') break;
    if (initial(c) || c == ':') {
      if (!length) return false;
      const Keyword *k = declaration_keyword(c);
      const char *rest = k ? k->word + 1 : NULL;
      uint32_t n = 1;
      int32_t d = read_char(l);
      for (; name_char(d); d = read_char(l), n++)
        rest = rest && *rest == d ? rest + 1 : NULL;
      if ((rest && !*rest) || d == '=') break;
      length += n;
      c = d;
      continue;
    }
    int32_t d = read_char(l);
    if (c == '?') {
      if (d == END || d == '>') break;
      if (input_problem(d)) {
        if (!length && !before_value) {
          if (instruction_end(l)) return false;
          length = 1;
        }
        break;
      }
    }
    length++;
    c = d;
  }
  s->text_length = length;
  if (length) return emit(l, token);
  return before_value && emit(l, DECL_NO_VALUE);
}

static bool declaration_value(TSLexer *l, int32_t c, const bool *valid) {
  enum Token fragment = valid[DECL_DOUBLE] ? DECL_DOUBLE : DECL_SINGLE;
  int32_t delimiter = fragment == DECL_DOUBLE ? '"' : '\'';
  enum Token token = valid[VERSION_MAJOR] ? VERSION_MAJOR
    : valid[ENCODING_NAME]                ? ENCODING_NAME
    : valid[YES]                          ? (c == 'y' ? YES : NO)
                                          : fragment;
  const char *word = token == YES ? "yes" : "no";
  size_t length = 0;
  bool at_eof = false;
  for (;;) {
    if (!xml_char(c)) {
      at_eof = c == END;
      if (!at_eof) token = fragment;
      break;
    }
    if (c == delimiter || c == '<' || c == '>') break;
    if (c == '?' && (l->lookahead == '>' || l->eof(l))) break;
    if (token == VERSION_MAJOR) {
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
    if (
      token != VERSION_MAJOR ||
      length < 2 ||
      (length == 2 && !between(l->lookahead, '0', '9')) ||
      (!xml_char(l->lookahead) && !l->eof(l))
    )
      l->mark_end(l);
    c = read_char(l);
  }
  if (!length) {
    if (valid[EMPTY_DECL_VALUE]) return emit(l, EMPTY_DECL_VALUE);
    return c != delimiter && valid[DECL_NO_QUOTE] && emit(l, DECL_NO_QUOTE);
  }
  if (token == VERSION_MAJOR && length < 3)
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
  AT_EOF,
  EOF_MIXED_STAR,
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
  DTD_KEYWORD_END,
};

static const enum Token LENGTH_TOKENS[] = {
  TEXT,
  CDATA_TEXT,
  PROCESSING_DATA,
  DECL_CONTENT,
  DECL_BEFORE_VALUE,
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
  if (s->text_length)
    for (size_t i = 0; i < sizeof LENGTH_TOKENS / sizeof *LENGTH_TOKENS; i++) {
      if (!valid[LENGTH_TOKENS[i]]) continue;
      while (s->text_length && !l->eof(l)) {
        if (!xml_char(read_char(l))) return false;
        s->text_length--;
      }
      return finish(l, LENGTH_TOKENS[i]);
    }
  l->mark_end(l);
  int32_t c = read_char(l);
  if (valid[NO_VERSION]) {
    while (space(c)) c = read_char(l);
    bool damaged = input_problem(c);
    if (valid[VERSION_START]) {
      while (space(c) || input_problem(c)) c = read_char(l);
      if (c != END && before_version(l, c)) return emit(l, VERSION_START);
    }
    if (damaged) return emit(l, VERSION_DAMAGE);
    return emit(l, c == END ? EOF_VERSION : NO_VERSION);
  }
  if (
    valid[PI_DATA_START] || (valid[PI_GAP] && !space(c) && c != '<' && c != '>')
  )
    return pi_data_start(s, l, c, valid[PI_GAP]);
  if (valid[PROCESSING_TARGET] || valid[NAME_FRAGMENT])
    return ncname(l, c, valid);
  if (valid[BAD_PUBID_CHAR])
    return pubid_text(l, c, valid[PUBID_DOUBLE] ? PUBID_DOUBLE : PUBID_SINGLE);
  if (
    valid[DTD_KEYWORD_END] &&
    (input_problem(c) || valid[NO_LIST_BEFORE_DEFAULT])
  ) {
    if (input_problem(c)) {
      c = next_xml_char(l);
      if (c == END && valid[AT_EOF]) return emit(l, AT_EOF);
      if (name_char(c)) return emit(l, DTD_KEYWORD_DAMAGE);
    }
    if (valid[NO_LIST_BEFORE_DEFAULT] && default_after_notation(l, c))
      return emit(l, NO_LIST_BEFORE_DEFAULT);
    return emit(l, DTD_KEYWORD_END);
  }
  if (valid[BAD_CHAR] && !xml_char(c)) return bad_input(l, c);
  if (valid[COMMENT_START] && c == '-')
    return next_xml_char(l) == '-' && emit(l, COMMENT_START);
  if (valid[BAD_DTD_OPEN] && c != '!' && c != '?') return emit(l, BAD_DTD_OPEN);
  if (valid[UNKNOWN_DTD_MARKUP]) return unknown_dtd_markup(l, c);
  if (valid[INSTRUCTION_ANGLE] && c == '>') return finish(l, INSTRUCTION_ANGLE);
  if (c != '<' && c != ']') {
    if (valid[DTD_MARKUP_DOUBLE] && c != '"')
      return text_run(l, c, "<]\"", DTD_MARKUP_DOUBLE);
    if (valid[DTD_MARKUP_SINGLE] && c != '\'')
      return text_run(l, c, "<]'", DTD_MARKUP_SINGLE);
    if (valid[DTD_MARKUP_REST] && c != '>' && !quote(c))
      return text_run(l, c, "<>]\"'", DTD_MARKUP_REST);
  }
  if (valid[MARKUP_CLOSE] && c == '>') return finish(l, MARKUP_CLOSE);
  if (valid[MARKUP_REST] && c != '<' && c != '>')
    return text_run(l, c, "<>", MARKUP_REST);
  bool boundary = c == '?' || c == '>' || c == '<';
  if (initial(c) || c == ':') {
    if (valid[DECL_GAP] && !valid[DECL_BARE]) return emit(l, DECL_GAP);
    if (valid[DECL_UNKNOWN]) return declaration_name(l, c, valid);
  }
  if (valid[DECL_UNKNOWN] && !valid[DECL_CONTENT_START] && name_char(c))
    return declaration_name(l, c, valid);
  if (valid[DECL_BEFORE_EQUALS] && unexpected_assignment_char(c)) {
    if (declaration_equals(l, c)) return emit(l, DECL_BEFORE_EQUALS);
    return emit(l, quote(c) ? DECL_NO_EQUALS : DECL_NO_ASSIGNMENT);
  }
  if (valid[DECL_PUNCTUATION] && unexpected_assignment_char(c)) {
    take_run(l, unexpected_assignment_char);
    return emit(l, DECL_PUNCTUATION);
  }
  if (valid[DECL_NO_ASSIGNMENT] && c != '=') {
    if (space(c)) {
      do c = read_char(l);
      while (space(c) || input_problem(c));
      return (initial(c) || c == ':') && emit(l, DECL_NO_ASSIGNMENT);
    }
    return emit(l, between(c, '0', '9') ? DECL_NO_EQUALS : DECL_NO_ASSIGNMENT);
  }
  if (valid[DECL_BEFORE_VALUE_START] && (c == '=' || c == '?'))
    return declaration_content(s, l, c, DECL_BEFORE_VALUE_START);
  if (valid[DECL_NO_VALUE] && boundary) return emit(l, DECL_NO_VALUE);
  if (
    valid[DECL_BARE] &&
    !space(c) &&
    !boundary &&
    (!quote(c) || !valid[DECL_NO_VALUE])
  )
    return text_run(l, c, " \t\r\n?<>", DECL_BARE);
  if (valid[DECL_DOUBLE] || valid[DECL_SINGLE])
    return declaration_value(l, c, valid);
  if (valid[DECL_NO_QUOTE] && boundary) return emit(l, DECL_NO_QUOTE);
  if (valid[DECL_CONTENT_START] && !space(c) && c != '<' && c != '>')
    return declaration_content(s, l, c, DECL_CONTENT_START);
  if (valid[NO_DOCTYPE_NAME] && (c == '>' || c == '[' || c == '<'))
    return emit(l, NO_DOCTYPE_NAME);
  if (valid[NO_ATTR_NAME] && c == '=') return emit(l, NO_ATTR_NAME);
  if (valid[SLASH_SPACE] && space(c)) {
    take_run(l, space);
    return emit(l, SLASH_SPACE);
  }
  if (valid[STRAY_DTD_QUOTE] && quote(c)) {
    int32_t delimiter = c;
    c = take(l);
    while (c != END && c != delimiter && c != '<' && c != '>') c = read_char(l);
    return c != delimiter && emit(l, STRAY_DTD_QUOTE);
  }
  if (valid[DOCTYPE_PUNCTUATION] && doctype_punctuation(c)) {
    take_run(l, doctype_punctuation);
    return emit(l, DOCTYPE_PUNCTUATION);
  }
  if (valid[BEFORE_VALUE_TEXT] && before_value_text(c)) {
    take_run(l, before_value_text);
    return emit(l, BEFORE_VALUE_TEXT);
  }
  if (
    (valid[CONTENT_PUNCTUATION] || valid[DTD_NAME_SUFFIX]) &&
    content_punctuation(c)
  ) {
    if (valid[CONTENT_PUNCTUATION]) {
      c = take_run(
        l,
        valid[DTD_PUNCTUATION] ? dtd_punctuation : content_punctuation
      );
      if (!valid[DTD_NAME_SUFFIX]) return emit(l, CONTENT_PUNCTUATION);
      c = after_content_prefix(l, c);
      if (!name_char(c)) return emit(l, CONTENT_PUNCTUATION);
    }
    return text_run(l, c, " \t\r\n<>[](#%'\"", DTD_NAME_SUFFIX);
  }
  if (valid[AFTER_PE_PUNCTUATION] && c == '(') return false;
  if (
    (valid[DTD_PUNCTUATION] || valid[AFTER_PE_PUNCTUATION]) &&
    dtd_punctuation(c)
  ) {
    // A parameter reference can fill the item before a default declaration.
    bool default_start = c == '#' &&
      !l->eof(l) &&
      (name_char(l->lookahead) || input_problem(l->lookahead));
    if (valid[DTD_PUNCTUATION] || !default_start) {
      take_run(l, dtd_punctuation);
      return emit(
        l,
        valid[DTD_PUNCTUATION] ? DTD_PUNCTUATION : AFTER_PE_PUNCTUATION
      );
    }
  }
  bool dtd_end = c == '>' || c == ']' || c == '<';
  if (valid[NO_NAME_BEFORE_VALUE] && quote(c))
    return emit(l, NO_NAME_BEFORE_VALUE);
  // A name can continue where a DTD group could also start another item.
  if (valid[PREFIX_COLON] && c == ':') return finish(l, PREFIX_COLON);
  if (valid[COLON] && c == ':') {
    do c = take(l);
    while (c == ':');
    return emit(l, split_name(l, c) ? SPLIT_COLON : COLON);
  }
  if (valid[NAME_PART] && continuation(c)) {
    c = take_run(l, continuation);
    return emit(l, split_name(l, c) ? SPLIT_NAME : NAME_PART);
  }
  if (valid[GROUP_GAP] && (name_char(c) || c == '(' || c == '#'))
    return emit(l, GROUP_GAP);
  if (valid[NO_GROUP_ITEM] && (dtd_end || c == ')' || c == ',' || c == '|'))
    return emit(l, NO_GROUP_ITEM);
  if (valid[NO_MIXED_STAR] && c != '*' && c != '+' && c != '?')
    return emit(l, NO_MIXED_STAR);
  if (valid[DTD_BOUNDARY] && (dtd_end || c == '['))
    return emit(l, DTD_BOUNDARY);
  if (valid[NO_MARKUP_CLOSE] && (c == ']' || c == '<'))
    return emit(l, NO_MARKUP_CLOSE);
  if (valid[NO_SUBSET_CLOSE] && c == '>') return emit(l, NO_SUBSET_CLOSE);
  if (valid[NO_DOCTYPE_CLOSE] && c == '<') return emit(l, NO_DOCTYPE_CLOSE);
  if (valid[SUBSET_CONTENT] && !valid[DTD_MARKUP_REST])
    return text_run(l, c, " \t\r\n<>]%", SUBSET_CONTENT);
  if (
    valid[SYSTEM_BARE] &&
    c != '%' &&
    text_run(l, c, " \t\r\n<>[]'\"", SYSTEM_BARE)
  )
    return true;
  if (valid[NO_DECLARATION_CLOSE] && (c == '<' || c == '>'))
    return emit(l, NO_DECLARATION_CLOSE);
  if (valid[OUTSIDE] && c != '<' && !space(c))
    return text_run(l, c, " \t\r\n<", OUTSIDE);
  if (valid[REFERENCE_HASH] && c == '#') {
    if (l->lookahead != 'x') return finish(l, REFERENCE_HASH);
    advance(l);
    return finish(l, REFERENCE_HEX);
  }
  if (valid[REFERENCE_X] && c == 'x') return finish(l, REFERENCE_X);
  if (valid[DECIMAL] || valid[HEX]) return number(l, c, valid[HEX]);
  if (valid[NMTOKEN] && name_char(c)) {
    c = take_run(l, name_char);
    return emit(l, split_name(l, c) ? SPLIT_NAME : NMTOKEN);
  }
  if (valid[PARAMETER_MARKER] && c == '%') {
    l->mark_end(l);
    do c = read_char(l);
    while (name_char(c) || input_problem(c));
    return c != ';' && emit(l, PARAMETER_MARKER);
  }
  if (valid[ENTITY_NAME] || valid[NOTATION_NAME]) return ncname(l, c, valid);
  if (valid[NO_SEMICOLON]) return c != ';' && emit(l, NO_SEMICOLON);
  if (valid[NO_PI_CLOSE] && (c == '<' || c == '>')) return emit(l, NO_PI_CLOSE);
  if (valid[CDATA_TEXT_START]) return text_start(s, l, c, CDATA_TEXT_START);
  if (valid[COMMENT_TEXT]) return comment_text(l, c);
  if (valid[LESS] && c == '<') return finish(l, LESS);
  if (c == '<' && (valid[OPEN] || valid[STRAY])) return markup(s, l, valid);
  if (valid[TEXT_START] && c != '<') return text_start(s, l, c, TEXT_START);
  if (valid[DOUBLE]) return text_run(l, c, "\"<&", DOUBLE);
  if (valid[SINGLE]) return text_run(l, c, "'<&", SINGLE);
  if (valid[SYSTEM_DOUBLE]) return text_run(l, c, "\"", SYSTEM_DOUBLE);
  if (valid[SYSTEM_SINGLE]) return text_run(l, c, "'", SYSTEM_SINGLE);
  if (valid[ENTITY_DOUBLE]) return text_run(l, c, "\"%&", ENTITY_DOUBLE);
  if (valid[ENTITY_SINGLE]) return text_run(l, c, "'%&", ENTITY_SINGLE);
  if (valid[DTD_KEYWORD_END] && xml_char(c)) return emit(l, DTD_KEYWORD_END);
  if (valid[CONTENT_NAME] && name_char(c))
    return name_char(after_content_prefix(l, c)) && emit(l, CONTENT_NAME);
  if (valid[DTD_REST]) return text_run(l, c, " \t\r\n<>]", DTD_REST);
  if (valid[DOCTYPE_REST]) return text_run(l, c, " \t\r\n<>", DOCTYPE_REST);
  if (valid[ATTDEF_GAP] && name_char(c)) return emit(l, ATTDEF_GAP);
  if (valid[NO_TYPE_BEFORE_DEFAULT] && (c == '#' || quote(c)))
    return emit(l, NO_TYPE_BEFORE_DEFAULT);
  if (
    valid[DTD_GAP] &&
    (name_char(c) || quote(c) || c == '(' || c == '#' || c == '%')
  )
    return emit(l, DTD_GAP);
  if ((valid[NDATA_GAP] || valid[NDATA_START]) && c == 'N') {
    const char *word = "NDATA";
    c = match_keyword(l, c, &word);
    if (*word && name_char(c)) return false;
    if (valid[NDATA_GAP]) return emit(l, NDATA_GAP);
    return emit(l, *word ? NDATA_PREFIX : NDATA_START);
  }
  if (valid[SYSTEM_GAP] && quote(c)) return emit(l, SYSTEM_GAP);
  if (valid[BEFORE_EQUALS] || valid[NO_EQUALS]) {
    if (quote(c)) return emit(l, NO_EQUALS);
    if (c == '=') return false;
    if (valid[BEFORE_EQUALS]) {
      while (
        space(c) || input_problem(c) || (unexpected_tag_char(c) && !quote(c))
      )
        c = read_char(l);
      if (c == END) return emit(l, EOF_ASSIGNMENT);
      if (quote(c) || c == '=') return emit(l, BEFORE_EQUALS);
      return emit(l, NO_ASSIGNMENT);
    }
  }
  bool tag_end = c == '>' || c == '<' || c == '/';
  if (valid[NO_ATTRIBUTE_VALUE] && tag_end) return emit(l, NO_ATTRIBUTE_VALUE);
  if (
    valid[BARE] &&
    !space(c) &&
    !tag_end &&
    (!quote(c) || !valid[NO_ATTRIBUTE_VALUE])
  )
    return text_run(l, c, " \t\r\n<>/", BARE);
  if (name_char(c)) {
    if (valid[ATTRIBUTE]) return attribute(s, l, c, valid);
    if (valid[LOCAL_NAME] && (c != ':' || !valid[NO_LOCAL_NAME])) {
      int32_t first = c;
      c = take_run(l, continuation);
      bool prefix = c == ':';
      if (split_name(l, c)) return emit(l, SPLIT_NAME);
      if (!initial(first))
        return emit(
          l,
          first != ':' && valid[BAD_PREFIX] && prefix ? BAD_PREFIX : BAD_START
        );
      return emit(l, valid[PREFIX] && prefix ? PREFIX : LOCAL_NAME);
    }
  }
  if (valid[GAP] && (name_char(c) || c == '=')) return emit(l, GAP);
  if (valid[NO_TAG_NAME]) return emit(l, NO_TAG_NAME);
  if (valid[NO_LOCAL_NAME]) return emit(l, NO_LOCAL_NAME);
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
  if (valid[TAG_CONTENT] && unexpected_tag_char(c)) {
    do c = take(l);
    while (unexpected_tag_char(c) && (valid[START_CLOSE] || !quote(c)));
    return emit(l, TAG_CONTENT);
  }
  if (valid[CLOSE_CONTENT] && xml_char(c) && !space(c) && c != '<' && c != '>')
    return text_run(l, c, " \t\r\n<>", CLOSE_CONTENT);
  if (valid[SUPPLEMENTARY_HASH] && c == '#') {
    c = read_char(l);
    if (valid[DEFAULT_WITHOUT_VALUE]) return default_without_value(l, c);
    return supplementary_word(l, c, SUPPLEMENTARY_HASH);
  }
  if (valid[SUPPLEMENTARY_WORD] && dtd_word_char(c))
    return supplementary_word(l, c, SUPPLEMENTARY_WORD);
  return valid[SUPPLEMENTARY_CHAR] &&
    between(c, 0x10000, 0x10FFFF) &&
    finish(l, SUPPLEMENTARY_CHAR);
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
  if (!s || (!s->used && !s->overflow && !s->text_length)) return 0;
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
  s->overflow = s->text_length = 0;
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
