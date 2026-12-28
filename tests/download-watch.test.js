// The Download button's watch (src/lib/downloadwatch.js). A browser may fetch one file over several requests and cancel
// one once it has what it needs from it, so what counts is how much of the file has been sent, not how the last request ended.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { watchDownload, downloadState } from '../src/lib/downloadwatch.js';

const SIZE = 32 * 1024 * 1024, HALF = SIZE / 2;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-dlwatch-'));
const file = path.join(dir, 'game.bin');
fs.writeFileSync(file, Buffer.alloc(SIZE, 7));

const app = express();
app.get('/file', (req, res) => { watchDownload(req, res); res.download(file, () => {}); });
const server = app.listen(0);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ask for the file; read `take` bytes of it, then hold the connection until cancel() is called. Without `take`, read it all. */
const fetchPart = (id, { range, take } = {}) => new Promise((resolve, reject) => {
  const req = http.get({ port: server.address().port, path: `/file?track=${id}`, headers: range ? { Range: range } : {}, agent: false }, (res) => {
    let got = 0;
    const cancel = () => req.destroy();
    res.on('data', (c) => { got += c.length; if (take && got >= take) { res.pause(); resolve({ cancel }); } });
    res.on('end', () => resolve({ cancel }));
  });
  req.on('error', reject);
});
const settled = async (id) => { for (let i = 0; i < 100 && downloadState(null, id) === 'running'; i++) await wait(20); return downloadState(null, id); };

try {
  await fetchPart('whole-file-1');
  assert.equal(await settled('whole-file-1'), 'done');

  // Chrome and Edge on a large file: the first request gets the start, a second gets the rest, then the first is cancelled.
  const first = await fetchPart('parallel-001', { take: HALF });
  await fetchPart('parallel-001', { range: `bytes=${HALF}-` });
  first.cancel();
  assert.equal(await settled('parallel-001'), 'done', 'the first request is cancelled last');

  (await fetchPart('cancelled-01', { take: 1024 * 1024 })).cancel();
  assert.equal(await settled('cancelled-01'), 'failed');

  // Only the end of the file has been sent: the start is still missing.
  await fetchPart('tail-only-01', { range: `bytes=${HALF}-` });
  assert.equal(await settled('tail-only-01'), 'failed');

  console.log('download watch: all checks passed');
} finally {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
