// @ts-check
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `Uso: npm run bench:local -- --models a,b,c [opciones]
  --models a@N,b Fija N capas en la GPU para ese modelo (0 a 999)
  --reps N       Repeticiones por mensaje (3)
  --host URL     Servidor Ollama (http://localhost:11434)
  --out DIR      Directorio de resultados (bench/results)
  --label TEXTO  Etiqueta de los archivos (local)
  --timeout S    Segundos de espera por petición (300)
  --no-context   Omite el mensaje de memoria
  --vary-context Rota las líneas de memoria en cada turno medido`;
const SUMMARY_COLUMNS =
  'Modelo | Carga en frío (s) | Tokens del prompt (mediana) | Tokens/s (mediana) | Turno en ms (mediana) | Turno en ms (p90) | Tokens de respuesta (mediana) | JSON válidos | VRAM en uso, toda la GPU (MB) | SIZE | PROCESSOR';
const NS_PER_SECOND = 1_000_000_000;
// Los valores por defecto de OllamaLLM en la app, más una semilla para poder repetir la medida.
export const OPTIONS = { temperature: 0.7, num_ctx: 4096, num_predict: 1024, seed: 42 };
const METRICS = /** @type {const} */ ([
  'load_duration',
  'prompt_eval_count',
  'prompt_eval_duration',
  'eval_count',
  'eval_duration',
  'total_duration',
]);

/** @param {string[]} args @param {boolean} [evaluation] */
export function parseArguments(args, evaluation = false) {
  const { values } = parseArgs({
    args,
    options: {
      models: { type: 'string' },
      host: { type: 'string', default: 'http://localhost:11434' },
      out: { type: 'string', default: 'bench/results' },
      label: { type: 'string', default: 'local' },
      timeout: { type: 'string', default: '300' },
      ...(evaluation
        ? {}
        : /** @type {const} */ ({
            reps: { type: 'string', default: '3' },
            'no-context': { type: 'boolean', default: false },
            'vary-context': { type: 'boolean', default: false },
          })),
    },
  });
  const entries = values.models?.split(',').map((entry) => entry.trim());
  if (!entries?.length || entries.some((entry) => !entry))
    throw new Error('--models requiere una lista de modelos');
  const models = entries.map((entry) => {
    const separator = entry.indexOf('@');
    if (separator === -1) return { name: entry, numGpu: null };
    const name = entry.slice(0, separator).trimEnd();
    const suffix = entry.slice(separator + 1);
    const numGpu = Number(suffix);
    if (!name || !/^\d+$/.test(suffix) || numGpu > 999)
      throw new Error('--models requiere un nombre antes de @ y un entero de 0 a 999 después');
    return { name, numGpu };
  });
  if (values['vary-context'] && values['no-context'])
    throw new Error('--vary-context y --no-context son incompatibles');
  const rawReps = typeof values.reps === 'string' ? values.reps : '3';
  const reps = Number(rawReps);
  if (!/^\d+$/.test(rawReps) || !Number.isSafeInteger(reps) || reps < 1)
    throw new Error('--reps requiere un entero positivo');
  const timeoutS = Number(values.timeout);
  if (!/^\d+$/.test(values.timeout) || !Number.isSafeInteger(timeoutS) || timeoutS < 1)
    throw new Error('--timeout requiere un entero positivo de segundos');
  const host = URL.parse(values.host);
  if (
    !host ||
    !/^https?:$/.test(host.protocol) ||
    host.username ||
    host.password ||
    host.search ||
    host.hash
  )
    throw new Error('--host requiere una URL HTTP(S) sin credenciales, consulta ni fragmento');
  return {
    models: models.map(({ name }) => name),
    numGpu: models.map(({ numGpu }) => numGpu),
    reps,
    host: host.href.replace(/\/+$/, ''),
    out: values.out,
    label: values.label,
    timeoutS,
    noContext: values['no-context'] === true,
    varyContext: values['vary-context'] === true,
  };
}

/** @param {readonly string[]} lines @param {number} turn */
export function rotateContext(lines, turn) {
  const offset = lines.length ? turn % lines.length : 0;
  return [...lines.slice(offset), ...lines.slice(0, offset)];
}

/** @param {number[]} values */
export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Percentil por rango más próximo. @param {number[]} values */
export function p90(values) {
  return values.length
    ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.9) - 1]
    : null;
}

/** @param {string} raw @returns {unknown} */
function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** @param {string} raw @param {readonly string[]} emotions */
export function validateResponse(raw, emotions) {
  const parsed = parseJson(raw);
  if (!parsed || typeof parsed !== 'object' || !('text' in parsed) || !('emotion' in parsed))
    return { valid: false };
  const { text, emotion } = parsed;
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    typeof emotion !== 'string' ||
    !emotions.includes(emotion)
  )
    return { valid: false };
  // El fallo real: el modelo mete otro objeto JSON dentro de `text` (a veces en un bloque de código).
  for (const start of text.matchAll(/\{/g)) {
    for (const end of text.slice(start.index).matchAll(/\}/g)) {
      const inner = parseJson(text.slice(start.index, start.index + end.index + 1));
      if (inner && typeof inner === 'object' && Object.keys(inner).length) return { valid: false };
    }
  }
  return { valid: true, text, emotion };
}

/**
 * Tamaño y reparto de un modelo cargado, con las reglas de las columnas SIZE y PROCESSOR de
 * `ollama ps`. Sale de `/api/ps` y no del comando: con Ollama cerrado, `ollama ps` abre la app.
 * @param {{ size?: number, size_vram?: number }} loaded
 */
export function describeLoadedModel({ size = 0, size_vram: vram = 0 }) {
  const cpu = size > 0 ? Math.round(((size - vram) / size) * 100) : 0;
  let processor = `${cpu}%/${100 - cpu}% CPU/GPU`;
  if (vram === 0) processor = '100% CPU';
  else if (vram === size) processor = '100% GPU';
  else if (vram > size) processor = 'Unknown';
  return { size: `${(size / 1e9).toFixed(1)} GB`, processor };
}

/** @typedef {Record<(typeof METRICS)[number], number | null> & { message?: { content?: string }, done_reason?: string }} ChatResponse */
/** @typedef {{ promptIndex: number, repetition: number } & Awaited<ReturnType<typeof measureChat>>} Sample */
/**
 * @typedef {{ model: string, numGpu: number | null, cold: Awaited<ReturnType<typeof measureChat>> | null,
 * samples: Sample[], ollamaPs: ReturnType<typeof describeLoadedModel> | null,
 * vram: { used: number, total: number }[] | null, error: string | null,
 * failed?: number, unloaded?: boolean }} ModelResult
 */

/** @param {number | null} value */
export const display = (value) => (value === null ? '—' : String(Number(value.toFixed(2))));
/** @param {string} text */
export const escapeCell = (text) => text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
/** @param {Pick<ModelResult, 'model' | 'numGpu'>} result */
export const modelLabel = ({ model, numGpu }) =>
  numGpu == null ? model : `${model} (num_gpu ${numGpu})`;

/** @param {ModelResult[]} models */
function buildSummary(models) {
  const columns = SUMMARY_COLUMNS.split(' | ');
  const rows = models.map((result) => {
    const { cold, samples, ollamaPs, vram, error, failed = 0 } = result;
    const rates = samples.flatMap(({ eval_count, eval_duration }) =>
      eval_count !== null && eval_duration && eval_duration > 0
        ? [(eval_count * NS_PER_SECOND) / eval_duration]
        : [],
    );
    const wall = samples.map((sample) => sample.wallMs);
    const coldLoad = cold?.load_duration;
    return [
      escapeCell(modelLabel(result)) + (error ? ' (error)' : ''),
      display(coldLoad == null ? null : coldLoad / NS_PER_SECOND),
      display(median(samples.flatMap(({ prompt_eval_count }) => prompt_eval_count ?? []))),
      display(median(rates)),
      display(median(wall)),
      display(p90(wall)),
      display(median(samples.flatMap(({ eval_count }) => eval_count ?? []))),
      `${samples.filter((sample) => sample.valid).length}/${samples.length + failed}`,
      vram?.map(({ used }) => used).join(', ') ?? '—',
      ollamaPs?.size ?? '—',
      ollamaPs?.processor ?? '—',
    ];
  });
  return [columns, columns.map(() => '---'), ...rows]
    .map((row) => `| ${row.join(' | ')} |`)
    .join('\n');
}

/** @param {{ prompts: string[], models: ModelResult[] }} result */
export function buildMarkdown({ prompts, models }) {
  const lines = ['# Comparativa local de Ollama', '', buildSummary(models), ''];
  for (const result of models) {
    if (result.error) lines.push(`- **${modelLabel(result)}**. ${result.error}`);
  }
  for (const [index, prompt] of prompts.entries()) {
    lines.push('', `## ${prompt}`, '');
    for (const result of models) {
      const sample = result.samples.find(
        ({ promptIndex, repetition }) => promptIndex === index && repetition === 1,
      );
      lines.push(`**${modelLabel(result)}**`, '');
      if (sample?.valid && sample.text) {
        lines.push(
          `Emoción: ${sample.emotion}`,
          '',
          ...sample.text.split(/\r?\n/).map((line) => `> ${line}`.trimEnd()),
          '',
        );
      } else {
        const shown = sample?.raw.replace(/\s+/g, ' ').replaceAll('`', "'").slice(0, 300);
        const why = sample?.truncated ? 'Respuesta cortada por longitud' : 'JSON inválido';
        lines.push(sample ? `${why}: \`${shown}\`` : 'Sin respuesta.', '');
      }
    }
  }
  return lines.join('\n');
}

/** @param {string} host @param {string} path @param {object} [body] @param {number} [timeoutS] */
async function request(host, path, body, timeoutS = 30) {
  const signal = AbortSignal.timeout(timeoutS * 1000);
  const post = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
  try {
    const response = await fetch(
      `${host}${path}`,
      body === undefined ? { signal } : { ...post, body: JSON.stringify(body), signal },
    );
    if (!response.ok) throw new Error(`${path} devolvió HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    if (signal.aborted) throw new Error(`${path} agotó el tiempo de espera (${timeoutS} s)`);
    throw error;
  }
}

/** @param {string} host @param {object} body @param {readonly string[]} emotions @param {number} timeoutS */
async function measureChat(host, body, emotions, timeoutS) {
  const start = performance.now();
  const data = /** @type {ChatResponse} */ (await request(host, '/api/chat', body, timeoutS));
  const wallMs = performance.now() - start;
  const raw = data.message?.content ?? '';
  const metrics = /** @type {Record<(typeof METRICS)[number], number | null>} */ (
    Object.fromEntries(METRICS.map((key) => [key, data[key] ?? null]))
  );
  // `length`: la respuesta se cortó al llegar a num_predict (en la app sería un turno a medias).
  const truncated = data.done_reason === 'length';
  return { ...metrics, wallMs, raw, truncated, ...validateResponse(raw, emotions) };
}

/** @param {string} host */
export async function unloadModels(host) {
  const { models } = /** @type {{models: {name: string}[]}} */ (await request(host, '/api/ps'));
  for (const { name } of models) {
    // Un modelo de embeddings no acepta /api/generate: se descarga por /api/embed.
    await request(host, '/api/generate', { model: name, keep_alive: 0 }).catch(() =>
      request(host, '/api/embed', { model: name, input: '', keep_alive: 0 }).catch(() => {}),
    );
  }
  // La descarga no es inmediata: sin esperar, la carga en frío siguiente mediría de menos.
  for (let attempt = 0; attempt < 30; attempt++) {
    const ps = /** @type {{models: unknown[]}} */ (await request(host, '/api/ps'));
    if (!ps.models.length) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/** @param {string} command @param {string[]} args */
function commandOutput(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 5_000, windowsHide: true });
  return result.status === 0 && !result.error ? result.stdout : '';
}

/** @param {string} model */
function canonicalModel(model) {
  const name = model.toLowerCase().replace(/^(?:registry\.ollama\.ai\/)?(?:library\/)?/, '');
  return name.split('/').at(-1)?.includes(':') ? name : `${name}:latest`;
}

/** @param {string} host @param {Pick<ModelResult, 'model' | 'ollamaPs' | 'vram'>} result */
export async function recordHardware(host, result) {
  const ps =
    /** @type {{ models?: { name: string, size?: number, size_vram?: number }[] } | null} */ (
      await request(host, '/api/ps').catch(() => null)
    );
  const loaded = ps?.models?.find(
    ({ name }) => canonicalModel(name) === canonicalModel(result.model),
  );
  result.ollamaPs = loaded ? describeLoadedModel(loaded) : null;
  const gpu = commandOutput('nvidia-smi', [
    '--query-gpu=memory.used,memory.total',
    '--format=csv,noheader,nounits',
  ]);
  const vram = gpu.split(/\r?\n/).flatMap((line) => {
    const reading = line.trim().match(/^(\d+)\s*,\s*(\d+)$/);
    return reading ? [{ used: Number(reading[1]), total: Number(reading[2]) }] : [];
  });
  result.vram = vram.length ? vram : null;
}

/** @template [T=string[]] @param {string} file @returns {T} */
export function readFixture(file) {
  return JSON.parse(readFileSync(new URL(`../bench/${file}`, import.meta.url), 'utf8'));
}

export async function loadCharacter() {
  if (
    ['index.js', 'node.js'].some(
      (name) => !existsSync(new URL(`../packages/core/dist/${name}`, import.meta.url)),
    )
  ) {
    throw new Error('Falta compilar core. Ejecuta npm run build -w @proyecto-shiro/core.');
  }
  const { buildSystemPrompt, EMOTIONS, Logger } = await import('@proyecto-shiro/core');
  const { CharacterLoader } = await import('@proyecto-shiro/core/node');
  const loader = new CharacterLoader({ logger: new Logger('warn') });
  const characterPath = new URL(
    '../packages/core/src/character/characters/default.yaml',
    import.meta.url,
  );
  const systemPrompt = buildSystemPrompt(loader.loadFromFile(fileURLToPath(characterPath)));
  const format = {
    type: 'object',
    properties: { text: { type: 'string' }, emotion: { type: 'string', enum: [...EMOTIONS] } },
    required: ['text', 'emotion'],
    additionalProperties: false,
  };
  /** @param {Pick<ReturnType<typeof parseArguments>, 'host' | 'timeoutS'>} args
   * @param {Pick<ModelResult, 'model' | 'numGpu'>} candidate
   * @param {string} prompt @param {string | null} context */
  const chat = (args, { model, numGpu }, prompt, context, seed = OPTIONS.seed) => {
    const messages = [{ role: 'system', content: systemPrompt }];
    if (context !== null) messages.push({ role: 'system', content: context });
    messages.push({ role: 'user', content: prompt });
    return measureChat(
      args.host,
      {
        model,
        messages,
        stream: false,
        format,
        think: false,
        options: { ...OPTIONS, seed, ...(numGpu === null ? {} : { num_gpu: numGpu }) },
        keep_alive: '10m',
      },
      EMOTIONS,
      args.timeoutS,
    );
  };
  return { systemPrompt, chat };
}

/** @param {readonly string[]} lines */
export const formatContext = (lines) => 'Conversación reciente:\n- ' + lines.join('\n- ');

/** @param {{out: string, label: string}} args @param {object & {date: string}} report @param {string} markdown */
export function writeReport(args, report, markdown, suffix = '') {
  const label =
    args.label
      .trim()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80) || 'local';
  const base = join(args.out, `${report.date.replace(/[:.]/g, '-')}-${label}${suffix}`);
  mkdirSync(args.out, { recursive: true });
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(`${base}.md`, markdown);
}

/** @param {string[]} argv */
export async function main(argv) {
  const date = new Date().toISOString();
  let args;
  try {
    args = parseArguments(argv);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
    return 1;
  }
  try {
    const { systemPrompt, chat: measure } = await loadCharacter();
    const prompts = readFixture('prompts-es.json');
    const contextLines = args.noContext ? null : readFixture('context-es.json');
    const context = contextLines === null ? null : formatContext(contextLines);
    /** @type {ModelResult[]} */
    const models = [];
    let measuredTurn = 0;
    for (const [index, model] of args.models.entries()) {
      const numGpu = args.numGpu[index];
      /** @type {ModelResult} */
      const result = {
        model,
        numGpu,
        cold: null,
        samples: [],
        ollamaPs: null,
        vram: null,
        error: null,
      };
      models.push(result);
      const chat = (/** @type {string} */ prompt, repetition = 0) => {
        const turnContext =
          args.varyContext && contextLines && repetition > 0
            ? formatContext(rotateContext(contextLines, ++measuredTurn))
            : context;
        return measure(args, result, prompt, turnContext, OPTIONS.seed + repetition);
      };
      let phase = 'Descarga de modelos cargados';
      try {
        result.unloaded = await unloadModels(args.host);
        if (!result.unloaded)
          console.warn(`${model}: seguía habiendo un modelo cargado; la carga en frío no lo es.`);
        phase = 'Carga en frío';
        result.cold = await chat(prompts[0]);
        phase = 'Calentamiento';
        await chat(prompts[0]);
        let streak = 0;
        for (const [promptIndex, prompt] of prompts.entries()) {
          for (let repetition = 1; repetition <= args.reps; repetition++) {
            phase = `Mensaje ${promptIndex + 1}, repetición ${repetition}`;
            try {
              result.samples.push({ promptIndex, repetition, ...(await chat(prompt, repetition)) });
              streak = 0;
            } catch (error) {
              result.failed = (result.failed ?? 0) + 1;
              if (++streak === 2) throw error;
              result.error ??= `${phase}: ${error instanceof Error ? error.message : String(error)}`;
            }
          }
        }
      } catch (error) {
        result.error = `${phase}: ${error instanceof Error ? error.message : String(error)}`;
      }
      await recordHardware(args.host, result);
    }
    const report = { date, ...args, systemPrompt, context, options: OPTIONS, prompts, models };
    writeReport(args, report, buildMarkdown(report));
    console.log(buildSummary(models));
    return models.some(({ samples }) => samples.length) ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** @param {string} filename */
export function isMainModule(filename) {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(filename);
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.filename)) {
  process.exitCode = await main(process.argv.slice(2));
}
