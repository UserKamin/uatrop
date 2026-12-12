// Uatrop relay: one Durable Object per room code forwards JSON messages between the host and its guests.
// It knows nothing about the game; the host's browser stays authoritative.
//   host  <-> relay: host sends {to:id,m} or {sys:'kick',id}; receives {sys:'ready'|'taken'|'open'|'close',id?} and {from:id,m}
//   guest <-> relay: guest sends any JSON message; receives {sys:'ready'|'no-room'|'busy'|'host-gone'} and the host's messages
import { DurableObject } from 'cloudflare:workers';

const ALLOWED_ORIGINS = new Set(['https://userkamin.github.io']);
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;   // local testing
const CODE_RE = /^uatrop-[abcdefghjkmnpqrstuvwxyz23456789]{5}$/;
const KEY_RE = /^[0-9a-f]{32}$/;
const MAX_SOCKETS = 5;          // 1 host + up to 4 guests (a 3rd player is told the room is full by the host)
const MAX_MSG = 80 * 1024;      // the game caps its own messages at 64 KB

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/health') return new Response('ok');
    const m = /^\/room\/([a-z0-9-]{1,40})$/.exec(url.pathname);
    if (!m) return new Response('not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a websocket', { status: 426 });
    const origin = req.headers.get('Origin') || '';
    if (!ALLOWED_ORIGINS.has(origin) && !LOCAL_ORIGIN.test(origin)) return new Response('forbidden', { status: 403 });
    const role = url.searchParams.get('role');
    if (!CODE_RE.test(m[1]) || (role !== 'host' && role !== 'guest')) return new Response('bad request', { status: 400 });
    if (role === 'host' && !KEY_RE.test(url.searchParams.get('key') || '')) return new Response('bad request', { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

const send = (ws, obj) => { try { ws.send(JSON.stringify(obj)); } catch (e) {} };
const att = ws => { try { return ws.deserializeAttachment() || {}; } catch (e) { return {}; } };

export class RoomRelay extends DurableObject {
  live(tag) { return this.ctx.getWebSockets(tag).filter(w => w.readyState === WebSocket.OPEN); }

  refuse(why) {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept(); send(server, { sys: why }); server.close(4000, why);
    return new Response(null, { status: 101, webSocket: client });
  }

  async fetch(req) {
    const url = new URL(req.url);
    const role = url.searchParams.get('role');
    const hosts = this.live('host');
    if (role === 'host') {
      const key = url.searchParams.get('key');
      if (hosts.some(h => att(h).key !== key)) return this.refuse('taken');
      for (const h of hosts) { try { h.close(4001, 'replaced'); } catch (e) {} }   // same host reconnecting
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, ['host']);
      server.serializeAttachment({ role: 'host', key });
      send(server, { sys: 'ready' });
      for (const g of this.live('guest')) send(server, { sys: 'open', id: att(g).id });   // guests that outlived a host blip
      return new Response(null, { status: 101, webSocket: client });
    }
    if (!hosts.length) return this.refuse('no-room');
    if (this.ctx.getWebSockets().filter(w => w.readyState === WebSocket.OPEN).length >= MAX_SOCKETS) return this.refuse('busy');
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, ['guest', 'g' + id]);
    server.serializeAttachment({ role: 'guest', id });
    send(server, { sys: 'ready' });
    for (const h of hosts) send(h, { sys: 'open', id });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MSG) return;
    let msg; try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    const a = att(ws);
    if (a.role === 'host') {
      if (typeof msg.id === 'string' && msg.sys === 'kick') {
        for (const g of this.ctx.getWebSockets('g' + msg.id)) { try { g.close(4002, 'closed by host'); } catch (e) {} }
        return;
      }
      if (typeof msg.to !== 'string' || !('m' in msg)) return;
      const out = JSON.stringify(msg.m);
      for (const g of this.ctx.getWebSockets('g' + msg.to)) { try { g.send(out); } catch (e) {} }
      return;
    }
    if (a.role === 'guest') for (const h of this.live('host')) send(h, { from: a.id, m: msg });
  }

  async webSocketClose(ws, code, reason) { this.gone(ws); try { ws.close(1000, 'bye'); } catch (e) {} }
  async webSocketError(ws) { this.gone(ws); }

  gone(ws) {
    const a = att(ws);
    if (a.role === 'guest') { for (const h of this.live('host')) send(h, { sys: 'close', id: a.id }); return; }
    if (a.role === 'host' && !this.live('host').some(h => h !== ws)) {
      for (const g of this.live('guest')) { send(g, { sys: 'host-gone' }); try { g.close(4003, 'host gone'); } catch (e) {} }
    }
  }
}
