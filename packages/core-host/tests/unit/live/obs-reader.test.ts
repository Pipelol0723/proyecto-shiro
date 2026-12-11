/**
 * El lector de OBS contra un OBS de mentira que habla su protocolo de control
 * en un puerto libre de `127.0.0.1`. Ninguna prueba toca un OBS de verdad.
 */
import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { checkSenseFacts } from '@proyecto-shiro/core';
import { ObsSense, ObsSenseSettingsSchema } from '@proyecto-shiro/core/node';
import { createObsReader, obsAuthentication } from '../../../src/live/obs-reader.js';
import { rawDataToText } from '../../../src/live/ws-text.js';

const PASSWORD = 'una-contraseña-de-prueba';
const SALT = 'sal';
const CHALLENGE = 'reto';

interface Message {
  op: number;
  d: Record<string, unknown>;
}

class FakeObs {
  password: string | undefined = PASSWORD;
  streaming = true;
  scene = 'Juego';
  /** El campo con que contesta la escena: los OBS viejos usan otro. */
  sceneField = 'sceneName';
  readonly inputs = new Map([['Voz de Shiro', false]]);
  /** Si es `false`, acepta la conexión y no saluda. */
  greets = true;
  /** Si es `false`, no confirma la identificación hasta que se le pide con `confirm`. */
  confirms = true;
  /** Si es `false`, no contesta a las preguntas. */
  answers = true;
  /** Lo que contesta en vez de la respuesta normal, tal cual. */
  rawReply: string | Buffer | undefined;
  identifies: Record<string, unknown>[] = [];
  readonly requests: string[] = [];
  readonly clients = new Set<WebSocket>();

  private constructor(private readonly server: WebSocketServer) {
    server.on('connection', (socket) => {
      this.clients.add(socket);
      socket.on('close', () => this.clients.delete(socket));
      socket.on('message', (data) => {
        this.onMessage(socket, JSON.parse(rawDataToText(data)) as Message);
      });
      if (!this.greets) return;
      const authentication =
        this.password === undefined ? {} : { authentication: { challenge: CHALLENGE, salt: SALT } };
      socket.send(JSON.stringify({ op: 0, d: { rpcVersion: 1, ...authentication } }));
    });
  }

  static start(): Promise<FakeObs> {
    return new Promise((resolve) => {
      const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      server.on('listening', () => {
        resolve(new FakeObs(server));
      });
    });
  }

  get port(): number {
    const address = this.server.address();
    if (address === null || typeof address === 'string') throw new Error('sin puerto');
    return address.port;
  }

  private onMessage(socket: WebSocket, { op, d }: Message): void {
    if (op === 1) {
      this.identifies.push(d);
      const expected =
        this.password === undefined ? undefined : obsAuthentication(this.password, SALT, CHALLENGE);
      if (d.authentication !== expected) socket.close(4009);
      else if (this.confirms) this.confirm();
      return;
    }
    const type = String(d.requestType);
    this.requests.push(type);
    if (!this.answers) return;
    if (this.rawReply !== undefined) {
      socket.send(this.rawReply);
      return;
    }
    const data = isRecord(d.requestData) ? d.requestData : {};
    const muted = this.inputs.get(String(data.inputName));
    const responses: Record<string, Record<string, unknown> | undefined> = {
      GetStreamStatus: { outputActive: this.streaming },
      GetCurrentProgramScene: { [this.sceneField]: this.scene },
      GetInputMute: muted === undefined ? undefined : { inputMuted: muted },
    };
    const responseData = responses[type];
    const requestStatus =
      responseData === undefined
        ? { result: false, code: 600, comment: `No source was found by the name of ${type}` }
        : { result: true, code: 100 };
    const reply = { requestType: type, requestId: d.requestId, requestStatus, responseData };
    socket.send(JSON.stringify({ op: 7, d: reply }));
  }

  /** Confirma la identificación a quien esté conectado. */
  confirm(): void {
    for (const client of this.clients) {
      client.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
    }
  }

  /** Corta las conexiones abiertas, como al cerrar OBS, y deja de escuchar. */
  stop(): Promise<void> {
    for (const client of this.clients) client.terminate();
    return new Promise((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Un puerto de este equipo en el que no escucha nadie. */
function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address !== null && typeof address !== 'string' ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

const fakes: FakeObs[] = [];
async function fakeObs(): Promise<FakeObs> {
  const fake = await FakeObs.start();
  fakes.push(fake);
  return fake;
}
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((fake) => fake.stop()));
});

const live = (): AbortSignal => new AbortController().signal;

async function until(condition: () => boolean): Promise<void> {
  for (let tries = 0; tries < 1000 && !condition(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(condition()).toBe(true);
}

describe('createObsReader', () => {
  it('lee si emite, la escena y si la fuente está silenciada', async () => {
    const obs = await fakeObs();
    obs.inputs.set('Voz de Shiro', true);
    const reader = createObsReader({
      port: obs.port,
      password: PASSWORD,
      audioSource: 'Voz de Shiro',
    });
    await reader.start(live());
    expect(await reader.read(live())).toStrictEqual({
      open: true,
      streaming: true,
      scene: 'Juego',
      sourceMuted: true,
    });
    await reader.stop();
  });

  it('se identifica sin pedir ningún aviso y solo hace las tres preguntas', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: PASSWORD, audioSource: 'Otra' });
    await reader.start(live());
    await reader.read(live()).catch(() => undefined);
    expect(obs.identifies).toStrictEqual([
      {
        rpcVersion: 1,
        eventSubscriptions: 0,
        authentication: obsAuthentication(PASSWORD, SALT, CHALLENGE),
      },
    ]);
    expect([...obs.requests].sort()).toStrictEqual([
      'GetCurrentProgramScene',
      'GetInputMute',
      'GetStreamStatus',
    ]);
    await reader.stop();
  });

  it('sin fuente que mirar no pregunta por ninguna', async () => {
    const obs = await fakeObs();
    obs.streaming = false;
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    expect(await reader.read(live())).toStrictEqual({
      open: true,
      streaming: false,
      scene: 'Juego',
    });
    expect(obs.requests).not.toContain('GetInputMute');
    await reader.stop();
  });

  it('entiende a un OBS viejo, que da la escena con otro campo', async () => {
    const obs = await fakeObs();
    obs.sceneField = 'currentProgramSceneName';
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    expect(await reader.read(live())).toMatchObject({ open: true, scene: 'Juego' });
    await reader.stop();
  });

  it('con OBS cerrado no falla: dice que no está abierto', async () => {
    const reader = createObsReader({ port: await freePort(), password: PASSWORD });
    await expect(reader.start(live())).resolves.toBeUndefined();
    expect(await reader.read(live())).toStrictEqual({ open: false });
    await reader.stop();
  });

  it('lee de un OBS que no pide contraseña, se le dé o no', async () => {
    const obs = await fakeObs();
    obs.password = undefined;
    for (const password of [undefined, PASSWORD]) {
      const reader = createObsReader({ port: obs.port, ...(password ? { password } : {}) });
      expect(await reader.read(live())).toMatchObject({ open: true });
      await reader.stop();
    }
    expect(obs.identifies.every((identify) => !('authentication' in identify))).toBe(true);
  });

  it('falla si la contraseña no vale, y el error no la lleva', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: 'otra-distinta' });
    const error = await reader.start(live()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain('rechazó la contraseña');
    expect(String(error)).not.toContain('otra-distinta');
    await until(() => obs.clients.size === 0);
  });

  it('falla si OBS pide contraseña y no se le dio ninguna', async () => {
    const obs = await fakeObs();
    for (const password of [undefined, '']) {
      const reader = createObsReader({ port: obs.port, ...(password === '' ? { password } : {}) });
      await expect(reader.start(live())).rejects.toThrow('pide una contraseña');
    }
    await until(() => obs.clients.size === 0);
    expect(obs.identifies).toStrictEqual([]);
  });

  it('usa la misma conexión de una lectura a otra', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    await reader.start(live());
    await reader.read(live());
    obs.scene = 'Charla';
    expect(await reader.read(live())).toMatchObject({ scene: 'Charla' });
    expect(obs.identifies).toHaveLength(1);
    await reader.stop();
  });

  it('si OBS se cierra, la lectura siguiente dice que no está abierto', async () => {
    const obs = await fakeObs();
    const { port } = obs;
    const reader = createObsReader({ port, password: PASSWORD });
    await reader.read(live());
    await obs.stop();
    expect(await reader.read(live())).toStrictEqual({ open: false });
    await reader.stop();
  });

  it('si OBS se cierra con una pregunta a medias, prueba otra vez y dice que no está abierto', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    await reader.read(live());
    obs.answers = false;
    const reading = reader.read(live());
    await until(() => obs.requests.length === 4);
    await obs.stop();
    expect(await reading).toStrictEqual({ open: false });
    await reader.stop();
  });

  it('otro servicio en ese puerto es un fallo, no «OBS cerrado»', async () => {
    const server = createServer((socket) => {
      socket.on('error', () => undefined);
      // Sin leer, el servidor no ve que el cliente cerró y no llega a cerrarse.
      socket.resume();
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nhola');
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      const port = address !== null && typeof address !== 'string' ? address.port : 0;
      const reader = createObsReader({ port, password: PASSWORD });
      await expect(reader.read(live())).rejects.toThrow('no se pudo conectar con OBS');
      expect(reader.connected).toBe(false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it.each([
    ['no saluda', { greets: false }],
    ['no confirma la identificación', { confirms: false }],
  ])('si OBS acepta la conexión y %s, falla al pasar el tope', async (_what, behaviour) => {
    const obs = await fakeObs();
    Object.assign(obs, behaviour);
    const reader = createObsReader({ port: obs.port, password: PASSWORD, connectTimeoutMs: 80 });
    await expect(reader.read(live())).rejects.toThrow('OBS no contestó al identificarse');
    await until(() => obs.clients.size === 0);
    expect(reader.connected).toBe(false);
  });

  it('pararlo mientras se conecta no deja esa conexión abierta', async () => {
    const obs = await fakeObs();
    obs.confirms = false;
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    const starting = reader.start(live());
    await until(() => obs.identifies.length === 1);
    await reader.stop();
    obs.confirm();
    await expect(starting).rejects.toThrow('se paró el lector de OBS');
    await until(() => obs.clients.size === 0);
    expect(reader.connected).toBe(false);
  });

  it('si la conexión se corta y OBS sigue abierto, vuelve a conectarse', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    await reader.read(live());
    for (const client of obs.clients) client.terminate();
    expect(await reader.read(live())).toMatchObject({ open: true });
    expect(obs.identifies).toHaveLength(2);
    await reader.stop();
  });

  it('falla si la fuente de audio no existe, sin decir su nombre', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: PASSWORD, audioSource: 'Secreta' });
    const error = await reader.read(live()).catch((err: unknown) => err);
    expect(String(error)).toContain('código 600');
    expect(String(error)).not.toContain('Secreta');
    await reader.stop();
  });

  it.each([
    ['algo que no es JSON', 'hola'],
    ['un mensaje sin datos', JSON.stringify({ op: 7 })],
    ['un mensaje binario', Buffer.from('{"op":7,"d":{}}')],
  ])('falla y suelta la conexión si OBS contesta %s', async (_what, raw) => {
    const obs = await fakeObs();
    obs.rawReply = raw;
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    await expect(reader.read(live())).rejects.toThrow('no se entiende');
    await until(() => obs.clients.size === 0);
  });

  it('falla si una respuesta no trae lo que se preguntó', async () => {
    const obs = await fakeObs();
    obs.sceneField = 'otroCampo';
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    await expect(reader.read(live())).rejects.toThrow('no se entiende');
    await reader.stop();
  });

  it('si se aborta una lectura sin respuesta, falla enseguida y suelta la conexión', async () => {
    const obs = await fakeObs();
    obs.answers = false;
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    await reader.start(live());
    const controller = new AbortController();
    const reading = reader.read(controller.signal);
    await until(() => obs.requests.length === 2);
    controller.abort(new Error('se agotó el tiempo'));
    await expect(reading).rejects.toThrow('se agotó el tiempo');
    await until(() => obs.clients.size === 0);
  });

  it('si se aborta mientras se identifica, falla y no deja la conexión abierta', async () => {
    const obs = await fakeObs();
    obs.confirms = false;
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    const controller = new AbortController();
    const starting = reader.start(controller.signal);
    await until(() => obs.identifies.length === 1);
    controller.abort(new Error('tarde'));
    await expect(starting).rejects.toThrow('tarde');
    await until(() => obs.clients.size === 0);
    expect(reader.connected).toBe(false);
  });

  it('pararlo cierra la conexión, y dos veces no es un error', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    await reader.start(live());
    expect(obs.clients.size).toBe(1);
    await reader.stop();
    await reader.stop();
    await until(() => obs.clients.size === 0);
  });
});

describe('el sentido de OBS con su lector de verdad', () => {
  const settings = ObsSenseSettingsSchema.parse({
    scenes: { Juego: { name: 'la escena del juego' } },
    shiro_audio_source: 'Voz de Shiro',
  });

  it('lo que cuenta encaja con lo que declara, con OBS abierto y cerrado', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({
      port: obs.port,
      password: PASSWORD,
      audioSource: 'Voz de Shiro',
    });
    const sense = new ObsSense(settings, reader);
    await sense.start(live());
    expect(reader.connected).toBe(true);
    const open = await sense.read(live());
    expect(open).toStrictEqual({
      streaming: true,
      scene: 'la escena del juego',
      shiro_muted: false,
    });
    expect(checkSenseFacts(sense.facts, open)).toStrictEqual(open);

    await obs.stop();
    const closed = await sense.read(live());
    expect(closed).toStrictEqual({ streaming: false, scene: 'none', shiro_muted: false });
    expect(checkSenseFacts(sense.facts, closed)).toStrictEqual(closed);
    await sense.stop();
    expect(reader.connected).toBe(false);
  });

  it('arrancar con la señal ya abortada falla sin abrir ninguna conexión', async () => {
    const obs = await fakeObs();
    const reader = createObsReader({ port: obs.port, password: PASSWORD });
    const sense = new ObsSense(ObsSenseSettingsSchema.parse({}), reader);
    await expect(sense.start(AbortSignal.abort())).rejects.toBeDefined();
    await expect(sense.read(AbortSignal.abort())).rejects.toBeDefined();
    expect(reader.connected).toBe(false);
    expect(obs.identifies).toStrictEqual([]);
    await expect(sense.stop()).resolves.toBeUndefined();
  });
});
