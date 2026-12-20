import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { connectVisibleEventStream } from '../build/owned-visible-m41.cjs';

const windows = {skip: process.platform !== 'win32', timeout: 5000};
const endpoint = run => `\\\\.\\pipe\\eda-m41-${run}`;

async function capture(t) {
  const run = randomUUID();
  const server = net.createServer();
  server.listen(endpoint(run));
  await once(server,'listening');
  t.after(() => server.close());
  const connection = once(server,'connection');
  const sender = await connectVisibleEventStream(run,'readback');
  const [peer] = await connection;
  t.after(() => {peer.destroy(); sender.abort();});
  return {sender,peer};
}

test('supervisor stream delivers both exact UTF-8 lines and EOF after flush',windows,async t => {
  const {sender,peer} = await capture(t);
  const source = ['{"step":"first","text":"原理图"}\n','{"step":"next","text":"焊盘"}\n'];
  const frames = [];
  peer.on('data',chunk => frames.push(chunk));
  const eof=once(peer,'end');
  for(const line of source) sender.send(line);
  await sender.finish();
  await eof;
  assert.deepEqual(Buffer.concat(frames),Buffer.from(source.join(''),'utf8'));
  assert.throws(() => sender.send(source[0]),/not writable/);
});

test('supervisor stream rejects a missing endpoint and unsupported operation',windows,async () => {
  await assert.rejects(connectVisibleEventStream(randomUUID(),'native-import-save'));
  await assert.rejects(connectVisibleEventStream(randomUUID(),'schematic-save-probe'),/Unsupported/);
});

test('supervisor stream rejects finish after a dropped reader or an over-budget send',windows,async t => {
  const {sender,peer} = await capture(t);
  assert.throws(() => sender.send('焊'.repeat(100_001)+'\n'),/within budget/);
  peer.destroy();
  await once(peer,'close');
  await assert.rejects(async () => {
    sender.send('{"step":"partial"}\n');
    await sender.finish();
  });
});
