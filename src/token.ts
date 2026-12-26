import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const file = process.argv[2];
if (!file) {
  process.stderr.write('Usage: node dist/token.js /private/path/mcp-token (creates a new private file; never prints the token)\n');
  process.exitCode = 1;
} else {
  try {
    await writeFile(file, `icmcp_${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 });
    process.stderr.write('MCP token written to the private file. It is separate from your InjectCloud API key.\n');
  } catch {
    process.stderr.write('Token file could not be created. Existing files are never overwritten.\n');
    process.exitCode = 1;
  }
}
