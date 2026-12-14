import fs from "fs";
import path from "path";

import { readAnswers, readDataItemFiles, readFacts } from "../facts/io";
import type { OutputLayout } from "../facts/layout";
import { buildW3cProvDocument, type W3cProvJsonLdDocument } from "./build-w3c-prov-document";

export interface WrittenProvenanceDocument {
  path: string;
  graphNodeCount: number;
}

export function writeW3cProvDocumentFile(outputFilePath: string, document: W3cProvJsonLdDocument): WrittenProvenanceDocument {
  const resolvedOutputFilePath = path.resolve(outputFilePath);
  fs.mkdirSync(path.dirname(resolvedOutputFilePath), { recursive: true });
  fs.writeFileSync(resolvedOutputFilePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return { path: resolvedOutputFilePath, graphNodeCount: document["@graph"].length };
}

export function buildW3cProvDocumentFromKnowledgeBase(layout: OutputLayout): W3cProvJsonLdDocument {
  const facts = readFacts(layout);
  return buildW3cProvDocument({
    facts,
    dataItemFiles: readDataItemFiles(layout, facts),
    answers: readAnswers(layout).answers,
  });
}

export function writeKnowledgeBaseProvenance(layout: OutputLayout, outputFilePath: string = layout.provenancePath): WrittenProvenanceDocument {
  return writeW3cProvDocumentFile(outputFilePath, buildW3cProvDocumentFromKnowledgeBase(layout));
}
