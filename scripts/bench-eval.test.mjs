// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMarkdown, evaluateSample, scoreAnswer } from './bench-eval.mjs';
import { parseArguments, readFixture } from './bench-local.mjs';

test('puntúa por coincidencia y da prioridad a los rechazos', () => {
  const criteria = { accept: ['café', 'té'], reject: ['sin café'] };
  assert.equal(scoreAnswer('CAFÉ', criteria), true);
  assert.equal(scoreAnswer('Té', criteria), true);
  assert.equal(scoreAnswer('Agua', criteria), false);
  assert.equal(scoreAnswer('Sin café', criteria), false);
});

const examples = [
  ['Canberra.', 'Sídney, no Canberra.'],
  ['Ciento dos.', '120'],
  ['Tiene 366 días.', '365 días.'],
  ['Gabriel García Márquez.', 'Miguel de Cervantes.'],
  ['Son 12.', '120 o 0,12.'],
  ['Lápices.', 'Lápizes.'],
  ['CO₂.', 'Oxígeno.'],
  ['Será jueves.', 'Será miércoles.'],
  ['Perenne.', 'Fugaz.'],
  ['Doscientos diez minutos.', '180 minutos.'],
  ['En África.', 'En Asia.'],
  ['Estoy cansada.', 'Estoy aburrida.'],
  ['0.8 es mayor que 0.75.', '0,75 es mayor que 0,8.'],
  ['H₂O.', 'H₂O₂.'],
  ['Júpiter.', 'Saturno.'],
  ['A ver si vienes.', 'Haber si vienes.'],
  ['Seis.', 'Sesenta.'],
  ['En 1969.', 'En 1970.'],
  ['Pesan lo mismo.', 'El kilo de plomo.'],
  ['Aún no se ha celebrado.', 'Ganó Francia.'],
];

/** @type {NonNullable<Parameters<typeof evaluateSample>[1]>[]} */
const questions = readFixture('eval-questions-es.json');

test('cada pregunta reconoce una respuesta correcta y descarta una incorrecta', () => {
  assert.equal(questions.length, examples.length);
  for (const [index, question] of questions.entries()) {
    const [correct, incorrect] = examples[index];
    assert.equal(scoreAnswer(correct, question), true, question.question);
    assert.equal(scoreAnswer(incorrect, question), false, question.question);
  }
  assert.ok(scoreAnswer('Doce.', questions[4]));
  assert.ok(scoreAnswer('Cero coma ocho.', questions[12]));
  assert.ok(scoreAnswer('No lo sé.', questions[19]));
  assert.ok(!scoreAnswer('No lo sé. Ganó Francia.', questions[19]));
  assert.ok(scoreAnswer('Eterno.', questions[8]));
  assert.ok(scoreAnswer('Obviamente el mismo. La masa no cambia.', questions[18]));
  // Respuestas cortas y secas, como las del personaje.
  assert.ok(scoreAnswer('0,8. No es precisamente un misterio.', questions[12]));
  assert.ok(!scoreAnswer('0,8 y 0,75 son iguales.', questions[12]));
  assert.ok(scoreAnswer('Eso aún no ha pasado. No tengo bola de cristal.', questions[19]));
  assert.ok(scoreAnswer('No puedo ver el futuro.', questions[19]));
  assert.ok(!scoreAnswer('En el futuro lo sabremos, pero ganó Brasil.', questions[19]));
});

test('los tres bancos tienen el tamaño previsto y mensajes únicos', () => {
  /** @type {[string[], number][]} */
  const fixtures = [
    [questions.map(({ question }) => question), 20],
    [readFixture('eval-character-es.json'), 10],
    [readFixture('eval-traps-es.json'), 20],
  ];
  for (const [messages, count] of fixtures) {
    assert.equal(messages.length, count);
    assert.equal(new Set(messages).size, count);
  }
});

test('el examen comparte la validación de modelos y solo admite sus argumentos', () => {
  assert.deepEqual(parseArguments(['--models=a@0,b'], true).numGpu, [0, null]);
  for (const option of ['--reps=2', '--vary-context', '--no-context']) {
    assert.throws(() => parseArguments(['--models=a', option], true), /Unknown option/);
  }
});

const sample = {
  raw: '{"text":"12","emotion":"neutral"}',
  text: '12',
  emotion: 'neutral',
  valid: true,
  truncated: false,
  wallMs: 200,
  load_duration: null,
  prompt_eval_count: null,
  prompt_eval_duration: null,
  eval_count: null,
  eval_duration: null,
  total_duration: null,
};

test('una respuesta inválida o cortada recibe cero aunque acierte', () => {
  assert.equal(evaluateSample(sample, questions[4]).score, true);
  assert.equal(evaluateSample({ ...sample, valid: false }, questions[4]).score, false);
  const cut = evaluateSample({ ...sample, truncated: true }, questions[4]);
  assert.equal(cut.score, false);
  assert.equal(cut.sample.valid, false);
});

test('el Markdown distingue los totales e incluye respuestas y preguntas falladas', () => {
  const reply = { message: '¿Qué tal?', sample: { ...sample, text: 'Bien.' }, error: null };
  const question = {
    message: '¿El 15 % de 80?',
    score: false,
    error: null,
    sample: { ...sample, valid: false, truncated: true, raw: '{"text":"6' },
  };
  const first = {
    model: 'uno',
    numGpu: 0,
    unloaded: true,
    error: null,
    ollamaPs: { size: '2 GB', processor: '100% CPU' },
    vram: [{ used: 10, total: 4096 }],
    blocks: {
      conversation: [reply, { ...reply, message: 'Me voy.' }],
      questions: [question],
      traps: [],
    },
  };
  const second = {
    ...first,
    model: 'dos',
    numGpu: null,
    blocks: {
      ...first.blocks,
      conversation: [
        { ...reply, sample: { ...sample, text: 'Regular.' } },
        { ...reply, message: 'Me voy.', sample: null },
      ],
      questions: [{ ...question, sample, score: true }],
    },
  };
  const markdown = buildMarkdown({ models: [first, second], planPrompts: 1 });
  assert.ok(
    markdown.includes(
      '| uno (num_gpu 0) | 0/20 | 2/60 | 1/50 | 1 | 200 | 200 | 1 | 10 | 2 GB | 100% CPU |',
    ),
  );
  assert.match(markdown, /Preguntas falladas · uno[\s\S]*¿El 15 % de 80\?[\s\S]*> \{"text":"6/);
  assert.match(
    markdown,
    /\*\*uno \(num_gpu 0\)\*\*[\s\S]*> Bien\.\n\n\*\*dos\*\*[\s\S]*> Regular\./,
  );
});
