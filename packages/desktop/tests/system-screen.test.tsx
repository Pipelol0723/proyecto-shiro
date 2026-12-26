/**
 * SystemScreen: fila de Gemini con aviso de privacidad (ADR 0034 §6) y
 * textos degradados coherentes con la cadena Gemini → ElevenLabs → sistema.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SystemHealthReport } from '@proyecto-shiro/core';

const saveMock = vi.fn();
const state: { report: SystemHealthReport | null } = { report: null };
/** Lo que devuelve el guardado de claves; los tests lo mueven a mano. */
const secretsState: { status: 'idle' | 'saving' | 'saved' | 'error'; error: string | undefined } = {
  status: 'idle',
  error: undefined,
};
/** El ámbito del modo de actividad puesto; los tests lo mueven a mano. */
const activityState: { scope: 'private' | 'public' } = { scope: 'private' };
/** Cómo va la comprobación de salud; los tests lo mueven a mano. */
const healthState = { checking: false, timedOut: false };
beforeEach(() => {
  activityState.scope = 'private';
  healthState.checking = false;
  healthState.timedOut = false;
});

vi.mock('../src/use-bus', () => ({ useBus: () => ({}) }));
vi.mock('../src/state/use-companion', () => ({
  useCompanion: () => [
    {
      activity: { mode: 'gaming', scope: activityState.scope },
      initiative: { level: 'normal', capReached: false },
      live: null,
      notes: [],
      senses: [
        {
          id: 'computer',
          status: 'ok',
          facts: { active: true, idle_minutes: 0, program: 'Visual Studio Code', kind: 'work' },
        },
      ],
    },
  ],
}));
vi.mock('../src/connection/use-connection', () => ({ useConnectionState: () => 'open' }));
vi.mock('../src/connection/use-disconnected-for', () => ({ useDisconnectedFor: () => false }));
vi.mock('../src/health/useSystemHealth', () => ({
  useSystemHealth: () => ({
    report: state.report,
    checking: healthState.checking,
    timedOut: healthState.timedOut,
    refresh: () => undefined,
  }),
}));
vi.mock('../src/health/useSecretsSave', () => ({
  useSecretsSave: () => ({
    save: saveMock,
    status: secretsState.status,
    restartRequired: false,
    error: secretsState.error,
  }),
}));

vi.mock('../src/health/useMemoryClear', () => ({
  useMemoryClear: () => ({
    state: { step: 'idle' },
    ask: () => undefined,
    confirm: () => undefined,
    dismiss: () => undefined,
  }),
}));

import { SystemScreen } from '../src/screens/System/SystemScreen';
import type { SystemTabId } from '../src/layout';

/** La pantalla con un apartado abierto. */
function at(tab: SystemTabId): JSX.Element {
  return <SystemScreen tab={tab} onTabChange={() => undefined} />;
}

function makeReport(secrets: SystemHealthReport['secrets']): SystemHealthReport {
  return {
    services: { ollama: 'ok', letta: 'ok', whisper: 'ok' },
    secrets,
    checkedAt: '2026-11-14T00:00:00.000Z',
  };
}

function cardOf(name: string): HTMLElement {
  const card = screen.getByText(name).closest('li');
  if (!card) throw new Error(`Sin tarjeta para ${name}`);
  return card;
}

describe('SystemScreen', () => {
  it('muestra el modo, la iniciativa confirmada, los apuntes, los sentidos y el directo antes de Memoria', () => {
    render(at('settings'));
    const activity = screen.getByRole('heading', { name: 'Modo de actividad' });
    const initiative = screen.getByRole('heading', { name: 'Iniciativa' });
    expect(
      activity.compareDocumentPosition(initiative) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Jugando', checked: true })).toBeDefined();
    const notes = screen.getByRole('heading', { name: 'Apuntes' });
    const memory = screen.getByRole('heading', { name: 'Memoria' });
    expect(
      initiative.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const senses = screen.getByRole('heading', { name: 'Sentidos' });
    expect(notes.compareDocumentPosition(senses) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const live = screen.getByRole('heading', { name: 'Directo' });
    expect(senses.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(live.compareDocumentPosition(memory) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      screen.getByText('Tienes delante Visual Studio Code (trabajo)', { exact: false }),
    ).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Normal', checked: true })).toBeDefined();
  });

  it('con un modo público puesto no pinta lo que saben los sentidos', () => {
    // La pantalla puede estar saliendo en un directo: es el único sitio donde
    // ocultarlo depende de la app y no del servidor.
    activityState.scope = 'public';
    render(at('settings'));
    expect(screen.getByRole('heading', { name: 'Sentidos' })).toBeDefined();
    expect(screen.queryByText('Visual Studio Code', { exact: false })).toBeNull();
    expect(
      screen.getByText('Con un modo público puesto no se enseña lo que saben', { exact: false }),
    ).toBeDefined();
  });

  it('muestra la fila de Gemini con el aviso del nivel gratuito', () => {
    state.report = makeReport({ anthropic: true, elevenlabs: true, gemini: false });
    render(at('keys'));
    const card = cardOf('Google Gemini');
    expect(within(card).getByText(/nivel gratuito/)).toBeDefined();
    expect(within(card).getByText(/se envía a Google/)).toBeDefined();
    expect(within(card).getByPlaceholderText(/GEMINI_API_KEY/)).toBeDefined();
  });

  it('la insignia de Gemini refleja secrets.gemini', () => {
    state.report = makeReport({ anthropic: true, elevenlabs: true, gemini: true });
    const { unmount } = render(at('keys'));
    expect(within(cardOf('Google Gemini')).getByText(/activo/)).toBeDefined();
    unmount();
    state.report = makeReport({ anthropic: true, elevenlabs: true, gemini: false });
    render(at('keys'));
    expect(within(cardOf('Google Gemini')).getByText(/no detectado/)).toBeDefined();
  });

  it('el texto degradado de ElevenLabs ya no promete la voz del sistema como único respaldo', () => {
    state.report = makeReport({ anthropic: true, elevenlabs: false, gemini: true });
    render(at('keys'));
    const text = within(cardOf('ElevenLabs')).getByText(/Sin esta clave/).textContent ?? '';
    expect(text).toMatch(/Gemini/);
    expect(text).not.toMatch(/key/);
  });

  it('la nota fija avisa de que lo hablado sale a un tercero', () => {
    state.report = makeReport({ anthropic: true, elevenlabs: true, gemini: true });
    render(at('keys'));
    expect(screen.getByText(/lo que digo en voz alta sí se envía/i)).toBeDefined();
    expect(screen.queryByText(/nunca salen de tu máquina/)).toBeNull();
  });

  it('guardar la clave de Gemini manda gemini por secrets:save', () => {
    state.report = makeReport({ anthropic: true, elevenlabs: true, gemini: false });
    render(at('keys'));
    const card = cardOf('Google Gemini');
    fireEvent.change(within(card).getByPlaceholderText(/GEMINI_API_KEY/), {
      target: { value: 'clave-de-prueba' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Guardar' }));
    expect(saveMock).toHaveBeenCalledWith({ gemini: 'clave-de-prueba' });
  });
});

describe('SystemScreen — vivo frente a listo', () => {
  const secrets = { anthropic: true, elevenlabs: true, gemini: true };

  it('si a Ollama le falta un modelo, dice cuál y cómo bajarlo', () => {
    state.report = { ...makeReport(secrets), readiness: { ollamaMissingModels: ['qwen2.5:3b'] } };
    render(at('status'));
    const card = cardOf('Ollama');
    expect(within(card).queryByText('activo')).toBeNull();
    expect(within(card).getByText(/falta un modelo/)).toBeDefined();
    expect(within(card).getByText('ollama pull qwen2.5:3b')).toBeDefined();
  });

  it('con varios modelos que faltan, da un comando por modelo', () => {
    state.report = {
      ...makeReport(secrets),
      readiness: { ollamaMissingModels: ['qwen2.5:3b', 'mxbai-embed-large'] },
    };
    render(at('status'));
    const card = cardOf('Ollama');
    expect(within(card).getByText('ollama pull qwen2.5:3b')).toBeDefined();
    expect(within(card).getByText('ollama pull mxbai-embed-large')).toBeDefined();
  });

  it('Whisper cargando el modelo no sale como activo', () => {
    state.report = { ...makeReport(secrets), readiness: { whisper: 'loading' } };
    render(at('status'));
    const card = cardOf('Whisper (STT)');
    expect(within(card).queryByText('activo')).toBeNull();
    expect(within(card).getByText(/cargando/).dataset.state).toBe('partial');
  });

  it('Whisper en CPU sale activo, con el aviso de que irá lento', () => {
    state.report = { ...makeReport(secrets), readiness: { whisper: 'cpu' } };
    render(at('status'));
    const card = cardOf('Whisper (STT)');
    expect(within(card).getByText('activo').dataset.state).toBe('ok');
    expect(within(card).getByText(/CPU/)).toBeDefined();
  });

  it('con Ollama caído, el comando incluye también el modelo de embeddings', () => {
    state.report = {
      ...makeReport(secrets),
      services: { ollama: 'down', letta: 'ok', whisper: 'ok' },
    };
    render(at('status'));
    expect(within(cardOf('Ollama')).getByText(/mxbai-embed-large/)).toBeDefined();
  });

  it('sin readiness todo sigue como antes', () => {
    state.report = makeReport(secrets);
    render(at('status'));
    expect(within(cardOf('Ollama')).getByText('activo')).toBeDefined();
    expect(within(cardOf('Whisper (STT)')).getByText('activo')).toBeDefined();
  });
});

describe('SystemScreen — Whisper caído', () => {
  it('avisa de que, recién arrancado, puede estar cargando el modelo', () => {
    state.report = {
      ...makeReport({ anthropic: true, elevenlabs: true, gemini: true }),
      services: { ollama: 'ok', letta: 'ok', whisper: 'down' },
    };
    render(at('status'));
    expect(within(cardOf('Whisper (STT)')).getByText(/recién arrancado/)).toBeDefined();
  });
});

describe('SystemScreen — clave de la nube', () => {
  const allKeys = { anthropic: true, elevenlabs: true, gemini: true };

  it('si la nube rechazó la clave, no sale como activa y dice qué hacer', () => {
    state.report = { ...makeReport(allKeys), readiness: { cloud: 'auth' } };
    render(at('keys'));
    const card = cardOf('Anthropic (Claude)');
    expect(within(card).queryByText('activo')).toBeNull();
    expect(within(card).getByText('clave rechazada').dataset.state).toBe('down');
    expect(within(card).getByText(/mal escrita o caducada/)).toBeDefined();
  });

  it('si no queda cuota o saldo, lo dice', () => {
    state.report = { ...makeReport(allKeys), readiness: { cloud: 'quota' } };
    render(at('keys'));
    const card = cardOf('Anthropic (Claude)');
    expect(within(card).queryByText('activo')).toBeNull();
    expect(within(card).getByText('sin cuota o saldo')).toBeDefined();
  });

  it('sin clave, manda «no detectado»: el problema de una clave que no está no se pinta', () => {
    state.report = {
      ...makeReport({ ...allKeys, anthropic: false }),
      readiness: { cloud: 'auth' },
    };
    render(at('keys'));
    const card = cardOf('Anthropic (Claude)');
    expect(within(card).getByText(/no detectado/).dataset.state).toBe('down');
    expect(within(card).queryByText('clave rechazada')).toBeNull();
  });

  it('el problema de la nube no toca las otras claves', () => {
    state.report = { ...makeReport(allKeys), readiness: { cloud: 'auth' } };
    render(at('keys'));
    expect(within(cardOf('ElevenLabs')).getByText('activo')).toBeDefined();
  });

  it('mientras llega el primer informe, cada servicio dice «comprobando» con los tres cuadrados', () => {
    state.report = null;
    healthState.checking = true;
    render(at('status'));
    const badge = within(cardOf('Ollama')).getByText('comprobando');
    expect(badge.dataset.state).toBe('busy');
    expect(badge.querySelector('[data-mark="busy"]')).not.toBeNull();
  });

  it('si el informe no llega, dice «sin datos» con su cuadrado, no «no detectado»', () => {
    state.report = null;
    healthState.timedOut = true;
    render(at('status'));
    const card = cardOf('Ollama');
    const badge = within(card).getByText('sin datos');
    expect(badge.dataset.state).toBe('unknown');
    expect(badge.querySelector('[data-mark="unknown"]')).not.toBeNull();
    expect(within(card).queryByText(/no detectado/)).toBeNull();
  });
});

describe('SystemScreen — clave de la nube, texto', () => {
  it('no promete el modelo local: solo lo ofrece si está disponible', () => {
    state.report = {
      ...makeReport({ anthropic: true, elevenlabs: true, gemini: true }),
      readiness: { cloud: 'auth' },
    };
    render(at('keys'));
    const text = within(cardOf('Anthropic (Claude)')).getByText(/mal escrita o caducada/);
    expect(text.textContent).toMatch(/si está disponible/);
  });
});

// P-15b, R-307: lo escrito se vaciaba al pulsar «Guardar», antes de saber si
// se había guardado. Si fallaba, había que volver a pegar la clave.
describe('SystemScreen — guardar una clave', () => {
  beforeEach(() => {
    secretsState.status = 'idle';
    secretsState.error = undefined;
    state.report = makeReport({ anthropic: true, elevenlabs: true, gemini: false });
  });

  /** Escribe una clave de Gemini, pulsa «Guardar» y deja el guardado «en curso». */
  function typeAndSave(): { input: HTMLInputElement; settle: (status: 'saved' | 'error') => void } {
    const view = render(at('keys'));
    const card = cardOf('Google Gemini');
    const input = within(card).getByPlaceholderText<HTMLInputElement>(/GEMINI_API_KEY/);
    fireEvent.change(input, { target: { value: 'clave-de-prueba' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Guardar' }));
    secretsState.status = 'saving';
    view.rerender(at('keys'));
    return {
      input,
      settle: (status) => {
        secretsState.status = status;
        secretsState.error = status === 'error' ? 'No se pudo guardar.' : undefined;
        view.rerender(at('keys'));
      },
    };
  }

  it('mientras no hay respuesta, lo escrito sigue en el campo', () => {
    const { input } = typeAndSave();
    expect(input.value).toBe('clave-de-prueba');
  });

  it('cuando el core-host confirma, el campo se vacía', () => {
    const { input, settle } = typeAndSave();
    settle('saved');
    expect(input.value).toBe('');
  });

  it('lo que se escribe en el campo mientras se guarda no se borra al confirmarse', () => {
    const { input, settle } = typeAndSave();
    // El campo no se bloquea durante el guardado: se puede seguir escribiendo.
    fireEvent.change(input, { target: { value: 'clave-corregida' } });

    settle('saved');

    expect(input.value).toBe('clave-corregida');
  });

  it('si el guardado falla, lo escrito no se pierde', () => {
    const { input, settle } = typeAndSave();
    settle('error');
    expect(input.value).toBe('clave-de-prueba');
  });

  it('un guardado confirmado no vacía lo que se escriba después en otro campo', () => {
    const { settle } = typeAndSave();
    settle('saved');

    const other = within(cardOf('ElevenLabs')).getByPlaceholderText<HTMLInputElement>(
      /reemplazar key/,
    );
    fireEvent.change(other, { target: { value: 'otra-clave' } });

    expect(other.value).toBe('otra-clave');
  });
});
