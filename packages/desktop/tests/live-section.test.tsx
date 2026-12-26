import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LiveSection, type LiveSectionProps } from '../src/screens/System/LiveSection';
import { readLiveReport, type LiveReport } from '../src/state/live-report';
import type { SenseReport } from '../src/state/sense-report';

const obs = (streaming: boolean): SenseReport => ({
  id: 'obs',
  status: 'ok',
  facts: { streaming, scene: 'la charla' },
});
const twitch = (state: string, messagesPerMinute = 0): LiveReport => {
  const report = readLiveReport({
    enabled: true,
    channel: { id: 'twitch', state, messagesPerMinute },
  });
  if (report === undefined) throw new Error('el anuncio de la prueba no se entiende');
  return report;
};
/** El aviso de que OBS emite sin un modo público puesto. */
const notice = () => screen.queryByText(/OBS está emitiendo y no hay un modo público puesto/);

function setup(props: Partial<LiveSectionProps> = {}) {
  render(<LiveSection connected live={null} senses={[]} isPublic={false} {...props} />);
  return screen.queryAllByRole('listitem').map((row) => row.textContent);
}

describe('LiveSection', () => {
  it('sin conexión espera al core-host y no enseña nada más', () => {
    const rows = setup({ connected: false, live: twitch('connected', 3), senses: [obs(true)] });
    expect(screen.getByRole('status').textContent).toBe('Esperando al core-host…');
    expect(rows).toStrictEqual([]);
    expect(notice()).toBeNull();
  });

  it('con todo apagado lo dice', () => {
    const rows = setup({ live: { enabled: false } });
    expect(rows).toStrictEqual([
      'OBSEl sentido de OBS está apagado: Shiro no sabe si emites.',
      'El chatLos directos están apagados.',
    ]);
  });

  it('antes del primer anuncio del servidor no dice que esté apagado', () => {
    expect(setup()[1]).toBe('El chatEl servidor todavía no ha dicho nada.');
  });

  it('con la faceta encendida y sin canal lo dice', () => {
    expect(setup({ live: { enabled: true } })[1]).toBe(
      'El chatNo hay ningún canal de chat encendido.',
    );
  });

  it('enseña si emites, la escena y los mensajes por minuto', () => {
    const rows = setup({ live: twitch('connected', 42), senses: [obs(true)], isPublic: true });
    expect(rows).toStrictEqual([
      'OBSEstás emitiendo. Se ve la charla.en marcha',
      'El chat de Twitch42 mensajes en el último minuto.conectado',
    ]);
    expect(notice()).toBeNull();
  });

  it('un solo mensaje se dice en singular', () => {
    expect(setup({ live: twitch('connected', 1), isPublic: true })[1]).toContain(
      '1 mensaje en el último minuto.',
    );
  });

  it.each([
    ['idle', false, 'Se conecta cuando pones un modo público.desconectado'],
    ['idle', true, 'No está conectado.desconectado'],
    ['connecting', true, 'Conectando con el chat.conectando'],
    ['needs-login', true, 'npm run twitch:login.falta el alta'],
    ['failing', true, 'No consigue conectar. Lo sigue intentando.no conecta'],
  ])('con el canal en %s (¿público? %s) dice cómo va', (state, isPublic, text) => {
    expect(setup({ live: twitch(state, 9), isPublic })[1]).toContain(text);
  });

  it('un canal que la app no conoce sale con su nombre de la configuración', () => {
    const live = readLiveReport({
      enabled: true,
      channel: { id: 'otro', state: 'connected', messagesPerMinute: 0 },
    });
    expect(setup({ live: live ?? null, isPublic: true })[1]).toBe(
      'otro0 mensajes en el último minuto.conectado',
    );
  });

  it('si OBS emite y el modo no es público, lo avisa', () => {
    setup({ senses: [obs(true)] });
    expect(screen.getByRole('status').textContent).toContain(
      'OBS está emitiendo y no hay un modo público puesto.',
    );
  });

  it.each([
    ['OBS no emite', false, false],
    ['el modo ya es público', true, true],
  ])('si %s, no avisa', (_why, streaming, isPublic) => {
    setup({ senses: [obs(streaming)], isPublic });
    expect(notice()).toBeNull();
  });

  it.each([
    ['unknown', 'OBSsin datos todavía'],
    [
      'failing',
      'OBSNo se puede leer. Revisa el puerto y la contraseña del servidor WebSocket de OBS y, si le diste una fuente de audio, su nombre.no funciona',
    ],
  ] as const)('con OBS en %s enseña su estado y no avisa', (status, text) => {
    expect(setup({ senses: [{ id: 'obs', status }] })[0]).toBe(text);
    expect(notice()).toBeNull();
  });
});

describe('readLiveReport', () => {
  const channel = { id: 'twitch', state: 'connected', messagesPerMinute: 7 };

  it('lee la faceta y el canal, y deja fuera lo demás', () => {
    expect(
      readLiveReport({ enabled: true, channel: { ...channel, text: 'hola' }, userId: 'x' }),
    ).toStrictEqual({ enabled: true, channel });
    expect(readLiveReport({ enabled: true, userId: 'x' })).toStrictEqual({ enabled: true });
  });

  it('acepta el nombre más largo y el recuento más alto que caben', () => {
    const widest = { id: 'x'.repeat(40), state: 'idle', messagesPerMinute: 100_000 };
    expect(readLiveReport({ enabled: true, channel: widest })).toStrictEqual({
      enabled: true,
      channel: widest,
    });
  });

  it('con la faceta apagada no hay canal, diga lo que diga el evento', () => {
    expect(readLiveReport({ enabled: false, channel })).toStrictEqual({ enabled: false });
  });

  it.each([
    ['nada', undefined],
    ['un texto', 'live'],
    ['un anuncio sin la faceta', { channel }],
    ['una faceta que no es sí o no', { enabled: 'true' }],
    ['un canal que no es un objeto', { enabled: true, channel: 'twitch' }],
    ['un canal vacío', { enabled: true, channel: null }],
    ['un canal sin nombre', { enabled: true, channel: { ...channel, id: '' } }],
    ['un nombre demasiado largo', { enabled: true, channel: { ...channel, id: 'x'.repeat(41) } }],
    ['un estado que no conoce', { enabled: true, channel: { ...channel, state: 'asleep' } }],
    ['un recuento negativo', { enabled: true, channel: { ...channel, messagesPerMinute: -1 } }],
    [
      'un recuento con decimales',
      { enabled: true, channel: { ...channel, messagesPerMinute: 1.5 } },
    ],
    ['un recuento enorme', { enabled: true, channel: { ...channel, messagesPerMinute: 1e9 } }],
    [
      'un recuento justo por encima del tope',
      { enabled: true, channel: { ...channel, messagesPerMinute: 100_001 } },
    ],
    [
      'un recuento que no es finito',
      { enabled: true, channel: { ...channel, messagesPerMinute: Infinity } },
    ],
    ['un recuento sin valor', { enabled: true, channel: { ...channel, messagesPerMinute: NaN } }],
    [
      'un recuento que no es número',
      { enabled: true, channel: { ...channel, messagesPerMinute: '7' } },
    ],
  ])('no entiende %s', (_what, value) => {
    expect(readLiveReport(value)).toBeUndefined();
  });
  it.each([
    ['idle', 'unknown'],
    ['connecting', 'busy'],
    ['connected', 'ok'],
    ['needs-login', 'down'],
    ['failing', 'down'],
  ])('con el canal en %s el cuadrado es el de «%s»', (state, mark) => {
    setup({ live: twitch(state), isPublic: true });
    expect(document.querySelector('[data-state]')?.getAttribute('data-state')).toBe(mark);
  });
});
