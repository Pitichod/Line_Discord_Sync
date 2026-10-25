# Durable Objects duration incident — October 25, 2026

Cloudflare blocked duration-bearing Durable Object operations after the account
exhausted its free daily allowance. The alert reset at 07:00 Bangkok time.

Authenticated Cloudflare GraphQL `durableObjectsPeriodicGroups` metrics for
October 24, 00:00–24:00 UTC showed:

| Project | Duration (GB-s) |
| --- | ---: |
| LINE–Discord Sync | 10,557.9608 |
| Discord Monitoring | 2,645.7316 |
| Total | 13,203.6924 |
| Free daily allowance | 13,000 |

The bridge's `DiscordGateway` Durable Object opened an outbound Discord WebSocket
and repeatedly scheduled heartbeat alarms. That prevented hibernation, consuming
duration even without messages. Monitoring shared the same account allowance;
the combined usage exceeded it. This was compute duration, not disk capacity or
message-request count.

## Deployed fix

- The outbound Discord connection now runs in the `line-discord-gateway` Docker
  container on pi-node2, from `~/line-discord-gateway`.
- Its private `.env` is mode 0600. It contains the Worker URL, Discord bot token,
  and a separate random relay secret. Never print or commit it.
- Existing Worker URL, Durable Object namespace, pairings, and webhook credentials
  are preserved. Only authenticated message events reach `/gateway/message`.
- The Worker no longer opens a socket or schedules heartbeats. Its legacy alarm
  handler removes the previous alarm.
- Discord.js handles reconnects and session resumption. HTTP deliveries retry in
  order; deterministic LINE retry keys prevent duplicate accepted pushes.
- Monitoring explicitly clears its 15-second request deadline after response-body
  consumption, including failure paths, rather than leaving a timer pending.

Worker versions deployed:

- LINE–Discord: `34a39b64-ed7d-43f0-9e3d-0bbc33928c6d`
- Monitoring: `bf546179-9249-404c-b32a-bdebe54737b5`

A temporary authenticated credential-handoff endpoint was used to provision the
Pi without displaying the bot token. That endpoint and local temporary secrets
were removed after provisioning.

## Verification

- Seven bridge/gateway tests and nine monitoring tests passed.
- Gateway logged ready, with zero container restarts and `unless-stopped` restart
  policy. No inbound gateway port is published.
- Unauthenticated relay returned 401; an authenticated synthetic bot event returned
  200 without sending a chat message. Removed handoff endpoint returned 404.
- Pi monitoring reports continued returning HTTP 200; MusicSync remained running.
- After cutover, a bridge minute sample showed 0.000327 GB-s, rather than continuous
  active duration. Recent monitoring samples were about 0.0086 GB-s per minute.
  A complete post-fix day has not yet elapsed; traffic and other projects can still
  consume shared quotas.

For an end-to-end functional check, send ordinary messages in each direction in
an existing paired chat. No live chat messages were sent as part of automated checks.

## Operations

On pi-node2:

```sh
cd ~/line-discord-gateway
docker compose ps
docker compose logs --tail 30
```

The gateway restarts with Docker after a reboot. It is not connected to the
MusicSync updater. To update it, copy the reviewed `gateway/` source and lockfile
to this directory, preserve `.env`, then run `docker compose up -d --build`.
Worker code changes are deployed from this repository with `npm run deploy`.

Do not roll back to an old Worker version alone: that would recreate the persistent
Cloudflare socket and may duplicate the Pi session. Coordinate gateway shutdown
with any rollback that restores the previous architecture.
