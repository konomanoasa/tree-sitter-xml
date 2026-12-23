#include <assert.h>
#include <stdbool.h>
#include <stdlib.h>

#ifdef TREE_SITTER_REUSE_ALLOCATOR
void *(*ts_current_malloc)(size_t) = malloc;
void *(*ts_current_calloc)(size_t, size_t) = calloc;
void *(*ts_current_realloc)(void *, size_t) = realloc;
void (*ts_current_free)(void *) = free;
#endif

#include "../src/scanner.c"
typedef struct {
  TSLexer lexer;
  const char *input;
  size_t index, end;
} Input;

static bool mock_eof(const TSLexer *l) {
  return !l->lookahead;
}
static void mock_advance(TSLexer *l, bool skip) {
  (void)skip;
  Input *in = (Input *)l;
  assert(!mock_eof(l));
  l->lookahead = in->input[++in->index];
}
static void mock_mark_end(TSLexer *l) {
  Input *in = (Input *)l;
  in->end = in->index;
}

static Input mock_input(const char *input) {
  Input in = {
    .lexer =
      {.lookahead = *input,
        .advance = mock_advance,
        .mark_end = mock_mark_end,
        .eof = mock_eof},
    .input = input
  };
  return in;
}

static void
check(Scanner *s, const char *input, enum Token expected, size_t end) {
  Input in = mock_input(input);
  bool valid[TOKEN_COUNT] = {
    [OPEN] = true,
    [SLASH] = true,
    [START_CLOSE] = true,
    [MATCH] = true,
    [STRAY] = true,
    [STRAY_PREFIX] = true,
    [INTERRUPTED] = true,
    [UNCLOSED] = true
  };
  assert(tree_sitter_xml_external_scanner_scan(s, &in.lexer, valid));
  assert(in.end == end && in.lexer.result_symbol == expected);
  char buffer[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  unsigned n = tree_sitter_xml_external_scanner_serialize(s, buffer);
  assert(n <= sizeof(buffer));
  tree_sitter_xml_external_scanner_deserialize(s, buffer, n);
}

int main(void) {
  Scanner *s = tree_sitter_xml_external_scanner_create();
  assert(s);
  check(s, "<a>", OPEN, 0);
  check(s, "<b>", OPEN, 0);
  Input attempted = mock_input("</a>");
  const bool without_interruption[TOKEN_COUNT] = {
    [MATCH] = true,
    [STRAY] = true
  };
  assert(!tree_sitter_xml_external_scanner_scan(
    s,
    &attempted.lexer,
    without_interruption
  ));
  assert(attempted.index == 4 && attempted.end == 0);
  check(s, "</a>", INTERRUPTED, 0);
  check(s, "</a>", MATCH, 0);
  assert(!s->used);
  check(s, "<abc>", OPEN, 0);
  check(s, "<b>", OPEN, 0);
  check(s, "<x>", OPEN, 0);
  check(s, "</a", STRAY_PREFIX, 0);
  check(s, "</a>", STRAY, 0);
  check(s, "</x>", MATCH, 0);
  check(s, "</b>", MATCH, 0);
  check(s, "</abc>", MATCH, 0);
  assert(!s->used);
  check(s, "<ab>", OPEN, 0);
  check(s, "<a\1b>", OPEN, 0);
  check(s, "</ab>", INTERRUPTED, 0);
  check(s, "</ab>", MATCH, 0);
  check(s, "<a\1b>", OPEN, 0);
  check(s, "</c>", MATCH, 0);
  check(s, "</a\1b>", STRAY, 0);
  assert(!s->used);
  for (int i = 0; i < CAPACITY / 2; i++) check(s, "<a>", OPEN, 0);
  assert(s->used == CAPACITY);
  check(s, "<b/>", OPEN, 0);
  assert(s->overflow == 1);
  check(s, "/>", SLASH, 1);
  assert(!s->overflow);
  check(s, "</b>", STRAY, 0);
  check(s, "</a>", MATCH, 0);
  tree_sitter_xml_external_scanner_destroy(s);
  return 0;
}
