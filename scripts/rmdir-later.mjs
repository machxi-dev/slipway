// The waiter `slipway worktree remove` leaves for a lane folder a shell still holds (docs/design.md §4.5 step 9, §14):
// `node rmdir-later.mjs <dir> <every-ms> <limit-ms>` retries rmdir on that one empty folder until it goes or the
// limit passes. It never recurses and never deletes a file: a folder that is not empty stays until it is empty.
import { rmdirSync } from 'node:fs';

const [dir, every, limit] = process.argv.slice(2);
const end = Date.now() + Number(limit);

function attempt() {
  try {
    rmdirSync(dir);
    return;
  } catch (err) {
    // Gone is done; not empty, or held (EBUSY, EPERM on Windows), is tried again.
    if (err.code === 'ENOENT') return;
  }
  if (Date.now() < end) setTimeout(attempt, Number(every));
}

if (dir) attempt();
