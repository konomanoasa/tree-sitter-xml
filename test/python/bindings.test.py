import unittest
from importlib.resources import files
from types import CapsuleType

import tree_sitter_xml as grammar

from tree_sitter import Language, Parser, Query, QueryCursor


class BindingsTest(unittest.TestCase):
    def test_packaged_language_and_query_capture_written_xml_tags(self):
        capsule = grammar.language()
        self.assertIsInstance(capsule, CapsuleType)
        language = Language(capsule)
        self.assertEqual(language.name, "xml")
        source = b"<p>text</p>"
        tree = Parser(language).parse(source)
        self.assertEqual(tree.root_node.type, "document")
        self.assertFalse(tree.root_node.has_error)
        self.assertEqual(tree.root_node.text, source)
        query = Query(language, grammar.HIGHLIGHTS_QUERY)
        tags = QueryCursor(query).captures(tree.root_node)["tag"]
        self.assertEqual(
            sorted((node.start_byte, node.text) for node in tags),
            [(1, b"p"), (9, b"p")],
        )

    def test_package_contains_python_type_files(self):
        package = files(grammar)
        for filename in ("binding.pyi", "py.typed"):
            with self.subTest(filename=filename):
                self.assertTrue(package.joinpath(filename).is_file())


if __name__ == "__main__":
    unittest.main()
