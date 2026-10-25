// LINE ↔ Discord Sync — Copyright (c) 2026 Pitichod.
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export async function deliver(message, { url, secret, fetcher = fetch }) {
  const response = await fetcher(new URL('/gateway/message', url), {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', 'user-agent': 'line-discord-gateway/1.0' },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(30000),
  });
  await response.body?.cancel();
  if (!response.ok) {
    const error = new Error(`Relay HTTP ${response.status}`);
    error.retryable = response.status === 429 || response.status >= 500;
    // Authentication failures should remain visible and be retried after repair.
    if ([401, 403].includes(response.status)) error.retryable = true;
    throw error;
  }
}

export class DeliveryQueue {
  constructor(send, { delay = sleep, log = console, limit = 500 } = {}) {
    this.send = send; this.delay = delay; this.log = log; this.limit = limit;
    this.items = []; this.running = null; this.stopped = false;
  }
  push(message) {
    if (message.author?.bot || this.stopped) return;
    if (this.items.some(item => item.message.id === message.id)) return;
    if (this.items.length >= this.limit) {
      this.log.error('Gateway relay queue full; incoming message not queued');
      return;
    }
    this.items.push({ message, attempts: 0, received: Date.now() });
    if (!this.running) this.running = this.drain().finally(() => { this.running = null; });
  }
  async drain() {
    while (this.items.length && !this.stopped) {
      const item = this.items[0];
      try {
        await this.send(item.message);
        this.items.shift();
      } catch (error) {
        // Never log message bodies, attachment URLs, or credentials.
        this.log.error('Gateway relay failed', { retryable: error.retryable !== false, queued: this.items.length });
        if (error.retryable === false || Date.now() - item.received > 23 * 60 * 60 * 1000) {
          this.items.shift();
          this.log.error('Gateway relay discarded an undeliverable message');
          continue;
        }
        await this.delay(Math.min(60000, 1000 * 2 ** Math.min(item.attempts++, 6)));
      }
    }
  }
}

export async function main(env = process.env) {
  const { DISCORD_BOT_TOKEN: token, GATEWAY_RELAY_SECRET: secret, WORKER_URL: url } = env;
  if (!token || !secret || secret.length < 32 || !url || new URL(url).protocol !== 'https:') {
    throw new Error('Set DISCORD_BOT_TOKEN, GATEWAY_RELAY_SECRET (32+ characters), and HTTPS WORKER_URL');
  }
  const queue = new DeliveryQueue(message => deliver(message, { url, secret }));
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages, GatewayIntentBits.MessageContent],
    partials: [Partials.Channel],
  });
  client.once('clientReady', ready => console.log('Discord gateway ready', { guilds: ready.guilds.cache.size }));
  client.on('raw', packet => {
    if (packet.t === 'MESSAGE_CREATE') queue.push(packet.d);
  });
  client.on('error', () => console.error('Discord gateway client error'));
  client.on('shardError', () => console.error('Discord gateway connection error'));
  client.on('shardResume', () => console.log('Discord gateway resumed'));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    queue.stopped = true;
    client.destroy();
    process.exit(0);
  });
  await client.login(token);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Gateway startup failed; check configuration and Discord intents'); process.exitCode = 1; });
}
