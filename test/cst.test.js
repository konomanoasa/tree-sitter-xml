import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

test("Field lookups return a direct child, never an issue inside a lone child or a damaged name", () => {
  const parser = createParser();
  const metadata = JSON.parse(
    readFileSync(new URL("../src/node-types.json", import.meta.url), "utf8"),
  );
  const fields = new Set(
    metadata.flatMap(({ fields = {} }) => Object.keys(fields)),
  );
  for (const source of [
    "<!--a--b--><r/>",
    "<?XML ?><r/>",
    "<!DOCTYPE r><!--a--b--><r/>",
    "<r/><!--a--b-->",
    "<r><a><b></a></r>",
    "<r>&a</r>",
    "<r>&#;</r>",
    "<r><![CDATA[\0]]></r>",
    "<r><!--a--b--></r>",
    "<r><?XML?></r>",
    "<r a='&;'/>",
    "<r a='&#;'/>",
    "<!DOCTYPE r [<!--a--b-->]><r/>",
    "<!DOCTYPE r [<?XML?>]><r/>",
    "<!DOCTYPE r [<!ELEMENT\0r EMPTY>]><r/>",
    "<!DOCTYPE r [<!ELEMENT r (#PCDATA|-)*>]><r/>",
    "<!DOCTYPE r [<!ATTLIST\0r>]><r/>",
    "<!DOCTYPE r [<!ENTITY\0e 'v'>]><r/>",
    "<!DOCTYPE r [<!NOTATION\0n SYSTEM 's'>]><r/>",
    "<!DOCTYPE r [<!ENTITY e '&;'>]><r/>",
    "<!DOCTYPE r [<!ENTITY e '&#;'>]><r/>",
    "<!DOCTYPE r [<!NOTATION n SYSTEM\0's'>]><r/>",
    "<!DOCTYPE r [<!NOTATION a\0b SYSTEM 's'>]><r/>",
    "<!DOCTYPE r [<!ENTITY a\0b 'v'>]><r/>",
    "<!DOCTYPE r [%a\0b;]><r/>",
    "<!DOCTYPE r [<!ATTLIST r a (b\0c) #IMPLIED>]><r/>",
    "<!DOCTYPE r [<!ATTLIST r a NOTATION (b\0c) #IMPLIED>]><r/>",
    "<r>&a\0b;</r>",
    "<?a\0b?><r/>",
    "<!x\0y><r/>",
    "<!\0",
    "<r a=b\0c/>",
    "<?xml version=1\0?><r/>",
  ]) {
    const nodes = [parser.parse(source).rootNode];
    assert.equal(nodes[0].hasError, false, source);
    for (const node of nodes) {
      nodes.push(...node.children);
      for (const field of fields) {
        const direct = node.children.find(
          (_, index) => node.fieldNameForChild(index) === field,
        );
        assert.equal(
          node.childForFieldName(field)?.id,
          direct?.id,
          `${node.type}.${field} in ${JSON.stringify(source)}`,
        );
      }
    }
  }
});
