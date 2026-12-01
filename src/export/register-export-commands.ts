import type { Command } from 'commander';

import { KbError, resolveKbPaths } from '../kb/kb-store';
import { DEFAULT_OUTPUT_DIRNAME } from '../facts/layout';
import { FactsError } from '../facts/io';
import { exportOcsf } from './export-ocsf';
import { writeKnowledgeBaseProvenance } from '../provenance/write-w3c-prov-document';

export function registerExportCommands(program: Command): void {
  const exportCommand = program
    .command('export')
    .description('Export the knowledge base to other formats');

  exportCommand
    .command('ocsf')
    .description(
      'Write OCSF Architecture Discovery records from the knowledge base (facts with answers applied)'
    )
    .option(
      '--kb <dir>',
      'Knowledge base directory (where scan wrote dataflow.json)',
      DEFAULT_OUTPUT_DIRNAME
    )
    .requiredOption(
      '--out <dir>',
      'Folder for the OCSF records; an earlier export there is replaced'
    )
    .action((options: { kb: string; out: string }) => {
      try {
        const result = exportOcsf(resolveKbPaths(options.kb), options.out);
        console.log(JSON.stringify({ ok: true, ...result }, null, 2));
      } catch (error) {
        console.log(
          JSON.stringify(
            {
              ok: false,
              code: error instanceof KbError ? error.code : 'ERROR',
              error: error instanceof Error ? error.message : String(error),
            },
            null,
            2
          )
        );
        process.exitCode = 1;
      }
    });

  exportCommand
    .command('prov')
    .description(
      'Write the W3C PROV-O provenance of the knowledge base (facts and answers) as JSON-LD'
    )
    .option(
      '--kb <dir>',
      'Knowledge base directory (where scan wrote dataflow.json)',
      DEFAULT_OUTPUT_DIRNAME
    )
    .option(
      '--out <file>',
      'Where to write the JSON-LD document (default: provenance.jsonld in the knowledge base)'
    )
    .action((options: { kb: string; out?: string }) => {
      try {
        const kbPaths = resolveKbPaths(options.kb);
        const written = writeKnowledgeBaseProvenance(kbPaths, options.out ?? kbPaths.provenancePath);
        console.log(JSON.stringify({ ok: true, ...written }, null, 2));
      } catch (error) {
        console.log(
          JSON.stringify(
            {
              ok: false,
              code: error instanceof KbError || error instanceof FactsError ? error.code : 'ERROR',
              error: error instanceof Error ? error.message : String(error),
            },
            null,
            2
          )
        );
        process.exitCode = 1;
      }
    });
}
