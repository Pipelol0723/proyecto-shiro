import { describe, expect, it } from 'vitest';
import {
  SENSE_MIN_INTERVAL_SECONDS,
  checkSenseFacts,
  sameSenseFacts,
  senseFactTrust,
  senseSpecProblems,
  type SenseFactsSpec,
} from '../../../src/index.js';
import { FakeSense } from '../../helpers/fake-sense.js';
import { describeSenseContract } from '../../helpers/sense-contract.js';

const SPEC: SenseFactsSpec = {
  active: { type: 'boolean' },
  idle_seconds: { type: 'number' },
  kind: { type: 'enum', values: ['work', 'game', 'other'] },
};
const FACTS = { active: true, idle_seconds: 12, kind: 'game' };

describe('senseFactTrust', () => {
  it('saca la confianza del tipo del dato', () => {
    expect(senseFactTrust({ type: 'boolean' })).toBe('internal');
    expect(senseFactTrust({ type: 'number' })).toBe('internal');
    expect(senseFactTrust({ type: 'enum', values: ['a'] })).toBe('internal');
    expect(senseFactTrust({ type: 'text' })).toBe('third-party');
  });
});

describe('senseSpecProblems', () => {
  it('acepta una lista de datos sin texto', () => {
    expect(senseSpecProblems(SPEC)).toStrictEqual([]);
  });

  it('no deja arrancar con un dato de texto', () => {
    expect(senseSpecProblems({ title: { type: 'text' } })).toStrictEqual([
      'title: los datos de texto no se admiten hasta IN-7 (ADR 0038 §3)',
    ]);
  });

  it.each([
    [{}, 'no declara ningún dato'],
    [{ Title: { type: 'boolean' } }, 'Title: el nombre solo admite minúsculas, cifras y _'],
    [{ kind: { type: 'enum', values: [] } }, 'kind: la lista está vacía'],
    [{ kind: { type: 'enum', values: ['a', ''] } }, 'kind: la lista solo admite textos no vacíos'],
    [{ kind: { type: 'enum', values: ['a', 'a'] } }, 'kind: la lista repite un valor'],
    [{ kind: { type: 'list' } }, 'kind: tipo desconocido'],
  ])('rechaza %j', (spec, problem) => {
    expect(senseSpecProblems(spec as unknown as SenseFactsSpec)).toStrictEqual([problem]);
  });
});

describe('checkSenseFacts', () => {
  it('devuelve una copia de lo que encaja con la declaración', () => {
    const checked = checkSenseFacts(SPEC, FACTS);
    expect(checked).toStrictEqual(FACTS);
    expect(checked).not.toBe(FACTS);
  });

  it.each([
    ['no es un objeto', 'activo'],
    ['es nulo', null],
    ['es una lista', [true, 12, 'game']],
    ['falta un dato', { active: true, idle_seconds: 12 }],
    ['sobra un dato', { ...FACTS, title: 'algo' }],
    ['un dato cambia de nombre', { active: true, idle_seconds: 12, type: 'game' }],
    ['un sí o no llega como texto', { ...FACTS, active: 'true' }],
    ['un número no es finito', { ...FACTS, idle_seconds: Number.NaN }],
    ['un valor no está en su lista', { ...FACTS, kind: 'chat' }],
    ['un valor de lista no es texto', { ...FACTS, kind: 1 }],
  ])('tira la lectura si %s', (_case, value) => {
    expect(checkSenseFacts(SPEC, value)).toBeUndefined();
  });

  it('no da por bueno un texto aunque esté declarado', () => {
    expect(checkSenseFacts({ title: { type: 'text' } }, { title: 'una canción' })).toBeUndefined();
  });
});

describe('sameSenseFacts', () => {
  it('compara dato a dato', () => {
    expect(sameSenseFacts(FACTS, { ...FACTS })).toBe(true);
    expect(sameSenseFacts(FACTS, { ...FACTS, idle_seconds: 13 })).toBe(false);
    expect(sameSenseFacts(FACTS, { active: true })).toBe(false);
  });

  it('sin datos en los dos lados es lo mismo; en uno solo, no', () => {
    expect(sameSenseFacts(undefined, undefined)).toBe(true);
    expect(sameSenseFacts(FACTS, undefined)).toBe(false);
    expect(sameSenseFacts(undefined, FACTS)).toBe(false);
  });
});

describe('SENSE_MIN_INTERVAL_SECONDS', () => {
  it('pregunta como muy seguido cada 5 s a lo local y cada 60 s a la red', () => {
    expect(SENSE_MIN_INTERVAL_SECONDS).toStrictEqual({ local: 5, network: 60 });
  });
});

// La batería común, aplicada al sentido de mentira: si un sentido rompe el
// contrato, estas pruebas lo ven.
let fake = new FakeSense();
describeSenseContract('el sentido de mentira', {
  create: () => {
    fake = new FakeSense();
    return fake;
  },
  alive: () => fake.running,
});
