// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildMarkdown,
  describeLoadedModel,
  median,
  p90,
  parseArguments,
  validateResponse,
} from './bench-local.mjs';

test('calcula la mediana y el p90 sin modificar los valores', () => {
  const values = [10, 20, 4, 3, 2, 1, 5, 8, 9, 7];
  assert.equal(median([]), null);
  assert.equal(p90([]), null);
  assert.equal(median([8]), 8);
  assert.equal(p90([8]), 8);
  assert.equal(median([9, 1, 4]), 4);
  assert.equal(median(values), 6);
  assert.equal(p90(values), 10);
  assert.equal(values[0], 10);
});

test('valida el texto y la emoción de una respuesta estructurada', () => {
  const emotions = ['neutral'];
  const reply = (/** @type {string} */ text, emotion = 'neutral') =>
    JSON.stringify({ text, emotion });
  assert.deepEqual(validateResponse(reply('12'), emotions), {
    valid: true,
    text: '12',
    emotion: 'neutral',
  });
  for (const raw of [
    reply('Hola', 'desconocida'),
    reply('  '),
    reply(reply('Hola')),
    reply('Mira: ```json {"text": "Hola"} ```'),
    'Hola',
  ]) {
    assert.deepEqual(validateResponse(raw, emotions), { valid: false });
  }
  // Unos corchetes o unas llaves sueltas en una frase no son un JSON anidado.
  for (const text of ['Mira: [1, 2]', 'Entre {llaves} y ya', 'Un {} vacío']) {
    assert.equal(validateResponse(reply(text), emotions).valid, true);
  }
});

test('analiza las opciones y exige una lista de modelos', () => {
  assert.throws(() => parseArguments([]), /--models/);
  assert.throws(() => parseArguments(['--models', 'a,']), /--models/);
  assert.throws(() => parseArguments(['--models', 'a', '--reps', '0']), /--reps/);
  assert.throws(() => parseArguments(['--models', 'a', '--timeout', '0']), /--timeout/);
  assert.deepEqual(parseArguments(['--models', 'a, b']), {
    models: ['a', 'b'],
    reps: 3,
    host: 'http://localhost:11434',
    out: 'bench/results',
    label: 'local',
    timeoutS: 300,
    noContext: false,
  });
  assert.deepEqual(
    parseArguments([
      '--models=a',
      '--reps=2',
      '--host=http://localhost:8080/',
      '--out=salida',
      '--label=Prueba portátil',
      '--timeout=60',
      '--no-context',
    ]),
    {
      models: ['a'],
      reps: 2,
      host: 'http://localhost:8080',
      out: 'salida',
      label: 'Prueba portátil',
      timeoutS: 60,
      noContext: true,
    },
  );
});

test('describe el tamaño y el reparto CPU/GPU como las columnas de ollama ps', () => {
  /** @type {[number, number, string, string][]} */
  const cases = [
    [2_800_000_000, 2_800_000_000, '2.8 GB', '100% GPU'],
    [5_400_000_000, 3_078_000_000, '5.4 GB', '43%/57% CPU/GPU'],
    [3_700_000_000, 1_850_000_000, '3.7 GB', '50%/50% CPU/GPU'],
    [1_000_000_000, 0, '1.0 GB', '100% CPU'],
    [1_000_000_000, 2_000_000_000, '1.0 GB', 'Unknown'],
  ];
  for (const [size, size_vram, text, processor] of cases) {
    assert.deepEqual(describeLoadedModel({ size, size_vram }), { size: text, processor });
  }
  // Una respuesta de /api/ps sin tamaños no rompe el informe.
  assert.deepEqual(describeLoadedModel({}), { size: '0.0 GB', processor: '100% CPU' });
});

test('construye la tabla y compara las primeras respuestas en orden', () => {
  const sample = {
    promptIndex: 0,
    repetition: 1,
    load_duration: 2_000_000_000,
    prompt_eval_count: 40,
    prompt_eval_duration: 100_000_000,
    eval_count: 8,
    eval_duration: 500_000_000,
    total_duration: 2_600_000_000,
    wallMs: 700,
    truncated: false,
    valid: true,
    text: '¡Hola!',
    emotion: 'neutral',
    raw: '',
  };
  const missing = {
    model: 'ausente',
    cold: null,
    samples: [],
    ollamaPs: null,
    vram: null,
    error: 'HTTP 404',
  };
  const markdown = buildMarkdown({
    prompts: ['¿Qué tal?'],
    models: [
      {
        model: 'primero',
        cold: sample,
        samples: [sample, { ...sample, repetition: 2, wallMs: 900, text: 'Segunda repetición' }],
        ollamaPs: { size: '2 GB', processor: '100% GPU' },
        vram: [{ used: 2500, total: 4096 }],
        error: null,
      },
      { ...missing, model: 'segundo', samples: [{ ...sample, text: 'Todo bien.' }], error: null },
      {
        ...missing,
        model: 'roto',
        samples: [{ ...sample, valid: false, raw: '{"text": "Hol', truncated: true }],
        failed: 2,
        error: null,
      },
      missing,
    ],
  });
  assert.ok(
    markdown.includes('| primero | 2 | 40 | 16 | 800 | 900 | 8 | 2/2 | 2500 | 2 GB | 100% GPU |'),
  );
  assert.ok(markdown.includes('| ausente (error) | — | — | — | — | — | — | 0/0 | — | — | — |'));
  assert.match(
    markdown,
    /## ¿Qué tal\?\n\n\*\*primero\*\*\n\nEmoción: neutral\n\n> ¡Hola!\n\n\*\*segundo\*\*\n\nEmoción: neutral\n\n> Todo bien\./,
  );
  assert.ok(markdown.includes('Respuesta cortada por longitud: `{"text": "Hol`'));
  assert.ok(markdown.includes('| roto | — | 40 | 16 | 700 | 700 | 8 | 0/3 |'));
  assert.ok(markdown.includes('HTTP 404'));
  assert.ok(!markdown.includes('Segunda repetición'));
});
