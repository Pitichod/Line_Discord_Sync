import test from 'node:test';
import assert from 'node:assert/strict';
import { deliver, DeliveryQueue } from './index.js';

const message = id => ({ id, channel_id: '123', author: { id: '456' }, content: 'test' });
const quiet = { error() {} };
test('delivery authenticates and propagates retryable failures without exposing content', async () => {
  let captured;
  await assert.rejects(deliver(message('1'), {
    url: 'https://example.com', secret: 'secret',
    fetcher: async (url, options) => { captured = { url, options }; return new Response('', { status: 503 }); },
  }), error => error.retryable === true);
  assert.equal(captured.url.pathname, '/gateway/message');
  assert.equal(captured.options.headers.authorization, 'Bearer secret');
  assert.deepEqual(JSON.parse(captured.options.body), message('1'));
});
test('queue preserves order through a temporary failure and ignores bots and duplicates', async () => {
  const calls = []; let fail = true;
  const queue = new DeliveryQueue(async m => {
    calls.push(m.id);
    if (fail) { fail = false; throw Error('temporary'); }
  }, { delay: async () => {}, log: quiet });
  queue.push(message('1')); queue.push(message('1')); queue.push(message('2'));
  queue.push({ ...message('3'), author: { bot: true } });
  await queue.running;
  assert.deepEqual(calls, ['1', '1', '2']);
  assert.equal(queue.items.length, 0);
});
test('permanent invalid-message failure does not block following messages', async () => {
  const calls = [];
  const queue = new DeliveryQueue(async m => {
    calls.push(m.id);
    if (m.id === '1') throw Object.assign(Error(), { retryable: false });
  }, { log: quiet });
  queue.push(message('1')); queue.push(message('2'));
  await queue.running;
  assert.deepEqual(calls, ['1', '2']);
});
