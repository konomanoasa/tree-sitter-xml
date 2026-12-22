import Foundation
import SwiftTreeSitter
import TreeSitterXml
import XCTest

final class TreeSitterXmlTests: XCTestCase {
  func testHighlightsTagWithBundledQuery() throws {
    let source = "<p>text</p>"
    let language = Language(language: tree_sitter_xml())
    let parser = Parser()
    try parser.setLanguage(language)
    let tree = try XCTUnwrap(parser.parse(source))
    let root = try XCTUnwrap(tree.rootNode)
    XCTAssertEqual(root.nodeType, "document")
    XCTAssertFalse(root.hasError)
    XCTAssertEqual(root.range, NSRange(location: 0, length: source.utf16.count))

    let query = try Query(language: language, data: bundledHighlights())
    let highlights = query.execute(in: tree).resolve(
      with: .init(string: source)
    ).highlights()
    let matches = highlights.filter { $0.name == "tag" }.map(\.range)
    XCTAssertEqual(
      matches,
      [NSRange(location: 1, length: 1), NSRange(location: 9, length: 1)])
  }

  private func bundledHighlights() throws -> Data {
    #if os(macOS)
      let runner = Bundle(for: Self.self).bundleURL
    #else
      let runner = URL(fileURLWithPath: CommandLine.arguments[0])
        .resolvingSymlinksInPath()
    #endif
    let products = runner.deletingLastPathComponent()
    let entries = try FileManager.default.contentsOfDirectory(
      at: products, includingPropertiesForKeys: nil)
    let target = "TreeSitterXml"
    let resources = try XCTUnwrap(
      entries.first {
        $0.deletingPathExtension().lastPathComponent.hasSuffix("_\(target)")
      },
      "Missing \(target) resources in \(products.path)")
    let root = Bundle(url: resources)?.resourceURL ?? resources
    return try Data(
      contentsOf: root.appendingPathComponent("queries/highlights.scm"))
  }
}
