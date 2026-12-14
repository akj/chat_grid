import { startLab } from './server.ts';

try {
  const requested = [...new Set(process.argv.slice(2))];
  const lab = await startLab(requested);
  console.log('Chat Grid Listening Lab\n' + lab.url);
  for (const id of requested) console.log(id + '  ' + lab.url + '&test=' + id);
  console.log('Results  ' + lab.resultsFile + '\nPress Ctrl+C to stop.');
  process.once('SIGINT', () => void lab.close());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
