/**
 * Switches the local sink, from the host:
 *
 *   node scripts/sink-control.mjs fail | succeed | reset | state
 *
 * SINK_CONTROL_URL (default http://127.0.0.1:4001) must be on loopback.
 */
import { CONTROL_HEADER, CONTROL_VALUE } from './sink.mjs';

const [command] = process.argv.slice(2);
const base = new URL(process.env.SINK_CONTROL_URL ?? 'http://127.0.0.1:4001');
if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
  throw new Error('SINK_CONTROL_URL must be on localhost, 127.0.0.1 or [::1]');
}

const calls = {
  fail: ['POST', '/mode', { mode: 'fail' }],
  succeed: ['POST', '/mode', { mode: 'succeed' }],
  reset: ['POST', '/reset'],
  state: ['GET', '/state'],
};
const call = calls[command ?? ''];
if (!call) throw new Error('Usage: node scripts/sink-control.mjs fail | succeed | reset | state');

const [method, path, body] = call;
const response = await fetch(new URL(path, base), {
  method,
  headers: {
    [CONTROL_HEADER]: CONTROL_VALUE,
    ...(body ? { 'content-type': 'application/json' } : {}),
  },
  body: body ? JSON.stringify(body) : undefined,
  redirect: 'manual',
});
const text = await response.text();
if (!response.ok) throw new Error(`The sink answered ${String(response.status)}: ${text.trim()}`);
console.log(text.trim());
