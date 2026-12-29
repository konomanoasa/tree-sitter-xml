export function snapshot(node) {
  return [
    node.type,
    node.isNamed,
    node.isMissing,
    node.startIndex,
    node.endIndex,
    node.startPosition,
    node.endPosition,
    node.childCount
      ? node.children.map((child, index) => [
          node.fieldNameForChild(index),
          snapshot(child),
        ])
      : node.text,
  ];
}

export function issueDetails(root) {
  return root
    .descendantsOfType("syntax_issue")
    .map((node) => [
      node.parent?.type,
      node.firstNamedChild?.firstNamedChild?.type,
      node.text,
    ]);
}
