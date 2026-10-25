import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Exercise the actual Worker handlers outside workerd with only its base class stubbed.
const source = (await readFile(new URL('../src/index.js', import.meta.url), 'utf8'))
  .replace('import { DurableObject } from "cloudflare:workers";', 'class DurableObject {}');
const { default: worker, DiscordGateway } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const secret = 'a'.repeat(64);
test('gateway rejects unauthorized and malformed messages before touching Durable Objects', async () => {
  const env = { GATEWAY_RELAY_SECRET: secret, BRIDGE: { get() { throw Error('must not touch storage'); } } };
  const request = (body, token = '') => new Request('https://example.com/gateway/message', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body,
  });
  assert.equal((await worker.fetch(request('{}'), env)).status, 401);
  assert.equal((await worker.fetch(request('{}', secret), env)).status, 400);
  assert.equal((await worker.fetch(request('x'.repeat(1024 * 1024 + 1), secret), env)).status, 413);
});
test('authenticated Discord messages use the existing main object and relay route', async () => {
  let forwarded;
  const env = { GATEWAY_RELAY_SECRET: secret, BRIDGE: {
    idFromName(name) { assert.equal(name, 'main'); return 'id'; },
    get() { return { fetch: async (url, options) => { forwarded = { url, options }; return Response.json({ ok: true }); } }; },
  } };
  const message = { id: '123', channel_id: '456', author: { id: '789' }, content: 'hello' };
  const response = await worker.fetch(new Request('https://example.com/gateway/message', {
    method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(message),
  }), env);
  assert.equal(response.status, 200);
  assert.equal(forwarded.url, 'https://bridge/discord-message');
  assert.deepEqual(JSON.parse(forwarded.options.body), message);
});
test('legacy alarm is deleted rather than reconnecting a persistent socket', async () => {
  let deleted = 0;
  const gateway = new DiscordGateway({ storage: { deleteAlarm: async () => deleted++ } }, {});
  await gateway.alarm();
  assert.equal(deleted, 1);
});
test('LINE request retries keep the same key and recover reply mapping after accepted conflict', async () => {
  const gateway = new DiscordGateway({}, { LINE_CHANNEL_ACCESS_TOKEN: 'test' });
  gateway.getLineQuoteTokenForDiscord = async () => null;
  let mappings = 0;
  gateway.saveReplyMapping = async () => mappings++;
  const keys = []; const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    keys.push(options.headers['x-line-retry-key']);
    return new Response(JSON.stringify({ sentMessages: [{ id: 'line-1', quoteToken: 'quote' }] }), {
      status: keys.length === 1 ? 200 : 409,
      headers: keys.length === 1 ? {} : { 'x-line-accepted-request-id': 'accepted' },
    });
  };
  try {
    const message = { id: '123', author: { id: '456' }, content: 'hello' };
    await gateway.relayDiscordMessage(message, 'target');
    await gateway.relayDiscordMessage(message, 'target');
    assert.equal(keys[0], keys[1]);
    assert.match(keys[0], /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(mappings, 2);
  } finally { globalThis.fetch = originalFetch; }
});
