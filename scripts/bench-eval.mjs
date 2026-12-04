// @ts-check
import {
  display,
  escapeCell,
  formatContext,
  isMainModule,
  loadCharacter,
  median,
  modelLabel,
  OPTIONS,
  p90,
  parseArguments,
  readFixture,
  recordHardware,
  rotateContext,
  unloadModels,
  writeReport,
} from './bench-local.mjs';

/** @typedef {{question: string, accept: string[], reject?: string[]}} Question */
/** @typedef {Awaited<ReturnType<Awaited<ReturnType<typeof loadCharacter>>['chat']>>} Sample */
/** @typedef {{message: string, sample: ReturnType<typeof evaluateSample>['sample'] | null,
 * error: string | null, score?: boolean}} Turn */
/** @typedef {{model: string, numGpu: number | null, unloaded: boolean, error: string | null,
 * blocks: {conversation: Turn[], questions: Turn[], traps: Turn[]}} &
 * Omit<Parameters<typeof recordHardware>[1], 'model'>} ModelResult */

const HELP =
  'Uso: npm run bench:eval -- --models a@N,b [--host URL] [--out DIR] [--label TEXTO] [--timeout S]';

/** @param {string} text @param {Pick<Question, 'accept' | 'reject'>} criteria */
export function scoreAnswer(text, { accept, reject = [] }) {
  const matches = (/** @type {string} */ pattern) => new RegExp(pattern, 'iu').test(text);
  return accept.some(matches) && !reject.some(matches);
}

/** @param {Sample} sample @param {Question} [question] */
export function evaluateSample(sample, question) {
  const valid = sample.valid && !sample.truncated;
  return {
    sample: { ...sample, valid, text: sample.text ?? null, emotion: sample.emotion ?? null },
    ...(question && { score: valid && !!sample.text && scoreAnswer(sample.text, question) }),
  };
}

/** @param {ModelResult[]} models @param {number} planPrompts */
function buildSummary(models, planPrompts) {
  const columns = (
    'Modelo | Corrección (de 20) | JSON válidos (de 60) | JSON válidos, regla del plan (de 50) | ' +
    'Cortadas | Turno en ms (mediana) | Turno en ms (p90) | Emociones distintas | VRAM en uso (MB) | SIZE | PROCESSOR'
  ).split(' | ');
  const rows = models.map((result) => {
    const { conversation, questions, traps } = result.blocks;
    const plan = [...conversation.slice(0, planPrompts), ...questions, ...traps];
    const samples = [...conversation, ...questions, ...traps].flatMap(({ sample }) => sample ?? []);
    const valid = samples.filter(({ valid }) => valid);
    const wall = samples.map(({ wallMs }) => wallMs);
    return [
      escapeCell(modelLabel(result)),
      `${questions.filter(({ score }) => score).length}/20`,
      `${valid.length}/60`,
      `${plan.filter(({ sample }) => sample?.valid).length}/50`,
      samples.filter(({ truncated }) => truncated).length,
      display(median(wall)),
      display(p90(wall)),
      new Set(valid.map(({ emotion }) => emotion)).size,
      result.vram?.map(({ used }) => used).join(', ') ?? '—',
      result.ollamaPs?.size ?? '—',
      result.ollamaPs?.processor ?? '—',
    ];
  });
  return [columns, columns.map(() => '---'), ...rows]
    .map((row) => `| ${row.join(' | ')} |`)
    .join('\n');
}

/** @param {Turn} turn */
function showAnswer({ sample, error }) {
  if (!sample) return error ? `Error de petición: ${error}` : 'Sin respuesta.';
  const status = sample.truncated
    ? 'Respuesta cortada por longitud'
    : sample.valid
      ? `Emoción: ${sample.emotion}`
      : 'JSON inválido';
  const answer = sample.valid ? (sample.text ?? sample.raw) : sample.raw;
  return [status, '', ...answer.split(/\r?\n/).map((line) => `> ${line}`.trimEnd())].join('\n');
}

/** @param {{models: ModelResult[], planPrompts: number}} report */
export function buildMarkdown({ models, planPrompts }) {
  const lines = ['# Examen de modelos locales', '', buildSummary(models, planPrompts), ''];
  for (const result of models) {
    lines.push(`## Preguntas falladas · ${modelLabel(result)}`, '');
    if (result.error) lines.push(result.error, '');
    const failed = result.blocks.questions.filter(({ score }) => !score);
    if (!failed.length) lines.push('Ninguna.', '');
    for (const turn of failed) lines.push(`### ${turn.message}`, '', showAnswer(turn), '');
  }
  lines.push('## Conversación', '');
  for (const [index, { message }] of (models[0]?.blocks.conversation ?? []).entries()) {
    lines.push(`### ${message}`, '');
    for (const result of models) {
      lines.push(
        `**${modelLabel(result)}**`,
        '',
        showAnswer(result.blocks.conversation[index]),
        '',
      );
    }
  }
  return lines.join('\n');
}

/** @param {string} message @returns {Turn} */
const makeTurn = (message) => ({ message, sample: null, error: null });
/** @param {unknown} error */
const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

/** @param {string[]} argv */
export async function main(argv) {
  const date = new Date().toISOString();
  /** @type {Omit<ReturnType<typeof parseArguments>, 'reps' | 'noContext' | 'varyContext'>} */
  let args;
  try {
    const { models, numGpu, host, out, label, timeoutS } = parseArguments(argv, true);
    args = { models, numGpu, host, out, label, timeoutS };
  } catch (error) {
    console.error(`${errorMessage(error)}\n\n${HELP}`);
    return 1;
  }
  try {
    const { systemPrompt, chat } = await loadCharacter();
    const contextLines = readFixture('context-es.json');
    const prompts = readFixture('prompts-es.json');
    const character = readFixture('eval-character-es.json');
    /** @type {Question[]} */
    const questions = readFixture('eval-questions-es.json');
    const traps = readFixture('eval-traps-es.json');
    /** @type {ModelResult[]} */
    const models = [];
    for (const [index, model] of args.models.entries()) {
      /** @type {ModelResult} */
      const result = {
        model,
        numGpu: args.numGpu[index],
        unloaded: false,
        error: null,
        ollamaPs: null,
        vram: null,
        blocks: {
          conversation: [...prompts, ...character].map(makeTurn),
          questions: questions.map(({ question }) => ({ ...makeTurn(question), score: false })),
          traps: traps.map(makeTurn),
        },
      };
      models.push(result);
      const turns = Object.values(result.blocks).flat();
      try {
        result.unloaded = await unloadModels(args.host);
        if (!result.unloaded)
          console.warn(`${modelLabel(result)}: seguía habiendo un modelo cargado.`);
        let streak = 0;
        try {
          await chat(args, result, prompts[0], formatContext(contextLines));
        } catch (error) {
          result.error = `Calentamiento: ${errorMessage(error)}`;
          streak = 1;
        }
        for (const [turnIndex, turn] of turns.entries()) {
          try {
            const context = formatContext(rotateContext(contextLines, turnIndex + 1));
            const sample = await chat(args, result, turn.message, context);
            Object.assign(
              turn,
              evaluateSample(sample, questions[turnIndex - result.blocks.conversation.length]),
            );
            streak = 0;
          } catch (error) {
            turn.error = errorMessage(error);
            if (++streak === 2) break;
          }
        }
      } catch (error) {
        result.error = `Descarga de modelos cargados: ${errorMessage(error)}`;
      }
      await recordHardware(args.host, result);
    }
    const report = {
      date,
      ...args,
      systemPrompt,
      contextLines,
      options: OPTIONS,
      planPrompts: prompts.length,
      models,
    };
    writeReport(args, report, buildMarkdown(report), '-eval');
    console.log(buildSummary(models, report.planPrompts));
    return models.some(({ blocks }) =>
      Object.values(blocks)
        .flat()
        .some(({ sample }) => sample?.raw),
    )
      ? 0
      : 1;
  } catch (error) {
    console.error(errorMessage(error));
    return 1;
  }
}

if (isMainModule(import.meta.filename)) {
  process.exitCode = await main(process.argv.slice(2));
}
