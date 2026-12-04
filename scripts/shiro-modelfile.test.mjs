// @ts-check
// Tests del Modelfile de Shiro (`config/ollama/shiro.Modelfile`): los ejemplos
// de cómo habla tienen que ser turnos completos, con el JSON que la app le pide
// al modelo, y no pueden repetir un mensaje del examen de `bench/`. No hablan
// con Ollama. Se ejecutan con `npm run test:scripts`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// Las emociones salen de core, que se lee compilado. `npm run verify` lo
// compila antes; ejecutado a mano sin compilar, el import falla sin decir qué
// falta.
if (!existsSync(new URL('../packages/core/dist/index.js', import.meta.url))) {
  throw new Error('Falta compilar core. Ejecuta npm run build -w @proyecto-shiro/core.');
}
const { EMOTIONS } = await import('@proyecto-shiro/core');

const MODELFILE = new URL('../config/ollama/shiro.Modelfile', import.meta.url);
/** Los mensajes con los que se examina a un modelo (`npm run bench:eval`). */
const EXAM_FILES = [
  'prompts-es.json',
  'eval-character-es.json',
  'eval-questions-es.json',
  'eval-traps-es.json',
];

/** Separa una línea en su primera palabra y el resto. */
function splitFirstWord(/** @type {string} */ line) {
  const space = line.search(/\s/);
  if (space === -1) return { word: line, rest: '' };
  return { word: line.slice(0, space), rest: line.slice(space).trim() };
}

/** Las instrucciones del Modelfile, sin comentarios ni líneas en blanco. */
function readModelfile() {
  /** @type {string[]} */
  const from = [];
  /** @type {{ role: string, content: string }[]} */
  const messages = [];
  /** @type {string[]} */
  const others = [];
  for (const raw of readFileSync(MODELFILE, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const { word, rest } = splitFirstWord(line);
    if (word === 'FROM') {
      from.push(rest);
    } else if (word === 'MESSAGE') {
      const { word: role, rest: content } = splitFirstWord(rest);
      messages.push({ role, content });
    } else {
      others.push(word);
    }
  }
  return { from, messages, others };
}

/** Los ejemplos, de dos en dos: lo que dice el usuario y lo que contesta Shiro. */
function readExamples() {
  const { messages } = readModelfile();
  const examples = [];
  for (let i = 0; i < messages.length; i += 2) {
    examples.push({ user: messages[i], assistant: messages[i + 1] });
  }
  return examples;
}

/** Para comparar frases sin que cuenten las mayúsculas ni los espacios. */
const normalize = (/** @type {string} */ text) => text.trim().toLowerCase().replace(/\s+/g, ' ');

test('parte de un modelo base y solo le añade ejemplos', () => {
  const { from, others } = readModelfile();

  assert.equal(from.length, 1, 'un solo FROM');
  assert.notEqual(from[0], '', 'el FROM nombra el modelo base');
  // El prompt de sistema y la temperatura los manda la app en cada turno: lo
  // que se midió fue el modelo base con ejemplos y nada más.
  assert.deepEqual(others, [], 'sin SYSTEM, PARAMETER ni otras instrucciones');
});

test('cada ejemplo es un turno completo: lo que dice el usuario y lo que contesta Shiro', () => {
  const { messages } = readModelfile();

  assert.ok(messages.length >= 2, 'hay ejemplos');
  assert.equal(messages.length % 2, 0, 'ninguno se queda sin respuesta');
  for (const { user, assistant } of readExamples()) {
    assert.equal(user?.role, 'user');
    assert.notEqual(user?.content, '', 'el mensaje del usuario no está vacío');
    assert.equal(assistant?.role, 'assistant', `responde a «${user?.content ?? ''}»`);
  }
});

test('cada respuesta es el JSON que la app le pide al modelo, en una línea', () => {
  for (const { user, assistant } of readExamples()) {
    const content = assistant?.content ?? '';
    const answer = JSON.parse(content);

    assert.deepEqual(
      Object.keys(answer),
      ['text', 'emotion'],
      `respuesta a «${user?.content ?? ''}»`,
    );
    assert.equal(typeof answer.text, 'string');
    assert.notEqual(answer.text.trim(), '', 'Shiro dice algo');
    assert.ok(
      EMOTIONS.includes(answer.emotion),
      `«${String(answer.emotion)}» es una emoción de Shiro`,
    );
    assert.equal(content, JSON.stringify(answer), 'sin espacios ni saltos de más');
  }
});

test('ningún ejemplo repite un mensaje del examen ni otro ejemplo', () => {
  const exam = new Set();
  for (const file of EXAM_FILES) {
    /** @type {(string | { question: string })[]} */
    const entries = JSON.parse(readFileSync(new URL(`../bench/${file}`, import.meta.url), 'utf8'));
    for (const entry of entries) {
      exam.add(normalize(typeof entry === 'string' ? entry : entry.question));
    }
  }
  const seen = new Set();
  for (const { user } of readExamples()) {
    const message = normalize(user?.content ?? '');

    assert.equal(exam.has(message), false, `«${message}» está en el examen`);
    assert.equal(seen.has(message), false, `«${message}» está dos veces`);
    seen.add(message);
  }
});
