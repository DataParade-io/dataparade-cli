import type { Command } from 'commander';
import path from 'path';

import { KbError, resolveKbPaths } from '../kb/kb-store';
import { DEFAULT_OUTPUT_DIRNAME } from '../facts/layout';
import { FactsError } from '../facts/io';
import { exportOcsf } from './export-ocsf';
import { writeKnowledgeBaseProvenance } from '../provenance/write-w3c-prov-document';
import { ThreatModelError } from '../threat-model/io';
import { EFFECTIVE_THREAT_STATUSES, ThreatListingError } from '../threat-model/list-threats';
import {
  THREAT_TABLE_FORMATS,
  exportThreatTable,
  type ThreatTableFormat,
} from '../threat-model/export-threat-table';

function chooseThreatTableFormat(requestedFormat: string | undefined, outputFilePath: string | undefined): ThreatTableFormat {
  if (requestedFormat !== undefined) {
    const normalizedFormat = requestedFormat.trim().toLowerCase();
    if (!(THREAT_TABLE_FORMATS as readonly string[]).includes(normalizedFormat)) {
      throw new ThreatListingError(
        'UNKNOWN_FORMAT',
        `Unknown format ${requestedFormat}. Use ${THREAT_TABLE_FORMATS.join(' or ')}.`
      );
    }
    return normalizedFormat as ThreatTableFormat;
  }
  const outputFileExtension = outputFilePath ? path.extname(outputFilePath).slice(1).toLowerCase() : '';
  return (THREAT_TABLE_FORMATS as readonly string[]).includes(outputFileExtension)
    ? (outputFileExtension as ThreatTableFormat)
    : 'csv';
}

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
    .command('threats [path]')
    .description(
      'Write the STRIDE threats of the latest scan as a table, one row per threat, in CSV or JSON. ' +
        'The path is the scan output folder, a file in it, or a repository that has a .dataparade folder (default: the current folder).'
    )
    .option(
      '--format <format>',
      `${THREAT_TABLE_FORMATS.join(' or ')} (default: from the --out extension, otherwise csv)`
    )
    .option('--out <file>', 'Write the table to this file instead of printing it')
    .option(
      '--status <statuses>',
      `Only threats with these statuses, comma separated: ${EFFECTIVE_THREAT_STATUSES.join(', ')}`
    )
    .option('--category <categories>', 'Only these categories, comma separated, by id (S) or name (Spoofing)')
    .action(
      (
        pathArgument: string | undefined,
        options: { format?: string; out?: string; status?: string; category?: string }
      ) => {
        try {
          const result = exportThreatTable(pathArgument ?? '.', {
            format: chooseThreatTableFormat(options.format, options.out),
            status: options.status,
            category: options.category,
            outputFilePath: options.out,
          });
          if (result.writtenFilePath) {
            console.error(`Wrote ${result.threatCount} threats to ${result.writtenFilePath}`);
          } else {
            process.stdout.write(result.renderedTable);
          }
        } catch (error) {
          if (error instanceof ThreatListingError || error instanceof ThreatModelError) {
            console.error(error.message);
            process.exitCode = 1;
            return;
          }
          throw error;
        }
      }
    );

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
