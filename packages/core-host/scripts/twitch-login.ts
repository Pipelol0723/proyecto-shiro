/**
 * Da de alta la cuenta de Shiro para leer el chat de Twitch (ADR 0039 §11).
 *
 *   npm run twitch:login -w @proyecto-shiro/core-host -- --client-id <id>
 *
 * El id es el de la aplicación de Twitch del dueño; también vale ponerlo en
 * TWITCH_CLIENT_ID. Se ejecuta desde `packages/core-host`, que es donde el
 * servidor busca después el archivo de permisos. El alta en sí está en
 * `src/live/twitch-login.ts`.
 */

import { setTimeout } from 'node:timers/promises';
import { runTwitchLogin } from '../src/live/twitch-login.js';

const controller = new AbortController();
const abort = (): void => {
  controller.abort();
};
process.once('SIGINT', abort);
try {
  process.exitCode = await runTwitchLogin({
    argv: process.argv.slice(2),
    env: process.env,
    fetch,
    sleep: (ms, signal) => setTimeout(ms, undefined, { signal }),
    now: Date.now,
    dir: process.cwd(),
    print: (line) => {
      console.log(line);
    },
    signal: controller.signal,
  });
} catch {
  console.error('No se pudo completar el alta de Twitch.');
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', abort);
}
