import type { Command } from 'commander';

import { ThreatModelError } from './io';
import {
  EFFECTIVE_THREAT_STATUSES,
  ThreatListingError,
  listThreats,
  renderThreatListing,
  type ThreatListingFormat,
} from './list-threats';

interface ThreatsCommandOptions {
  status?: string;
  category?: string;
  json?: boolean;
  markdown?: boolean;
}

function chooseOutputFormat(options: ThreatsCommandOptions): ThreatListingFormat {
  if (options.json && options.markdown) {
    throw new ThreatListingError('CONFLICTING_FORMATS', 'Choose one of --json and --markdown, not both.');
  }
  if (options.json) return 'json';
  if (options.markdown) return 'markdown';
  return 'text';
}

export function registerThreatsCommand(program: Command): void {
  program
    .command('threats [path]')
    .description(
      'List the STRIDE threats of the latest scan from threat-model.json, without scanning again. ' +
        'The path is the scan output folder, a file in it, or a repository that has a .dataparade folder (default: the current folder).'
    )
    .option(
      '--status <statuses>',
      `Only threats with these statuses, comma separated: ${EFFECTIVE_THREAT_STATUSES.join(', ')}`
    )
    .option('--category <categories>', 'Only these categories, comma separated, by id (S) or name (Spoofing)')
    .option('--json', 'Print JSON')
    .option('--markdown', 'Print Markdown')
    .action((pathArgument: string | undefined, options: ThreatsCommandOptions) => {
      try {
        const outputFormat = chooseOutputFormat(options);
        const listing = listThreats(pathArgument ?? '.', options);
        process.stdout.write(renderThreatListing(listing, outputFormat));
      } catch (error) {
        if (error instanceof ThreatListingError || error instanceof ThreatModelError) {
          console.error(error.message);
          process.exitCode = 1;
          return;
        }
        throw error;
      }
    });
}
