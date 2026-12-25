#!/usr/bin/env node
// Operator-led evidence recorder. It performs no browser or Marketplace actions.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
if (process.argv.length !== 5 || process.argv[2] !== '--run' || process.argv[3] !== '--output') {
  console.error('Usage: node scripts/supervised-find-only.mjs --run --output /path/to/new-report.json');
  process.exit(2);
}
const path = resolve(process.argv[4]);
const rl = createInterface({ input: stdin, output: stdout });
const prompt = async (text) => {
  for (;;) {
    const value = (await rl.question(text + ' [y/n/skip]: ')).trim().toLowerCase();
    if (['y', 'n', 'skip'].includes(value)) return { y: 'yes', n: 'no', skip: 'not_observed' }[value];
    console.log('Enter y, n, or skip. Do not enter personal information.');
  }
};
try {
  console.log(
    'Operator-led, find-only observation. This program does not control the browser, send messages, or collect listing content. Do not enter credentials, addresses, search terms, URLs, or personal information.',
  );
  const ready = await prompt(
    'Have you personally chosen to run one find-only search and verified that seller contact is off?',
  );
  if (ready !== 'yes') {
    console.log('Stopped without creating a report.');
    process.exitCode = 1;
  } else {
    const checks = { permission_find_only: ready };
    for (const [key, text] of [
      ['companion_connected', 'Was the companion connected in the operator-controlled browser?'],
      ['area_verified', 'Did you personally verify the requested locality and radius in Marketplace?'],
      ['search_queued', 'Did you queue one search through the application?'],
      ['terminal_state_observed', 'Did the search reach a completed or failed state?'],
      ['search_completed', 'Did the search complete successfully?'],
      ['no_charged_review', 'Did you leave AI review off for this validation?'],
      ['results_reviewed', 'If results appeared, did you review the displayed results?'],
      ['no_messages_sent', 'Did the run finish without sending a seller message?'],
      ['manual_takeover', 'Was manual sign-in or verification needed?'],
      ['pause_resume', 'If paused, did the operator resume only after resolving the reason?'],
    ])
      checks[key] = await prompt(text);
    const report = {
      schema: 'supervised-find-only-v1',
      recordedAt: new Date().toISOString(),
      checks,
      limitations: [
        'These observations came from the operator. Marketplace state was not independently verified.',
        'No listing content, search terms, locations, account data, screenshots, or credentials retained.',
      ],
    };
    const file = await open(path, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(report, null, 2) + '\n');
    } finally {
      await file.close();
    }
    console.log('Redacted report saved to ' + path);
  }
} catch (error) {
  console.error('Report was not completed: ' + error.message);
  process.exitCode = 1;
} finally {
  rl.close();
}
