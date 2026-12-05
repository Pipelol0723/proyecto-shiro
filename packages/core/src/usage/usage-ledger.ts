/**
 * UsageLedger — el libro del gasto, por mes y por origen (ADR 0036 §9).
 *
 * Vive en el mismo archivo SQLite que la memoria local (ADR 0036 §6), con una
 * conexión propia y en una tabla propia, `usage_monthly`: así la copia y la
 * restauración lo cubren sin saber de él. La versión del esquema del archivo
 * (`PRAGMA user_version`) y sus migraciones son de `LocalMemory`; aquí no se
 * tocan. Borrar la memoria quita filas de `messages` y deja el gasto.
 *
 * Lo que guarda es una estimación: manda la factura del proveedor.
 *
 * Anotar nunca lanza: un turno no se rompe por no poder apuntar lo que costó.
 * Si una anotación falla, avisa una vez y el resumen sale con
 * `complete: false`. Leer sí puede lanzar: quien pregunta decide qué hacer
 * sin el dato.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database, { type Database as DatabaseInstance, type Statement } from 'better-sqlite3';
import type { Logger } from '../core/logger.js';
import { normalizeNativeBinding } from '../modules/memory/local-memory.js';
import type { TurnOrigin } from '../types/turn.js';
import type { LLMCallUsage, TTSCallUsage } from '../types/usage.js';
import type { CostEstimate } from './cost.js';

export interface UsageLedgerOptions {
  /** Ruta del SQLite que comparte con la memoria local. `':memory:'` en tests. */
  dbPath: string;
  logger?: Logger;
  /** Si falta, se mira `SHIRO_SQLITE_NATIVE_BINDING`. */
  nativeBinding?: string;
  /** Reloj inyectable para tests. */
  now?: () => Date;
}

export interface UsageMonthRow {
  month: string; // AAAA-MM, hora local
  origin: TurnOrigin;
  kind: 'llm' | 'tts';
  provider: string;
  model: string; // Vacío si el proveedor no tiene modelos.
  calls: number;
  inputTokens: number;
  outputTokens: number;
  characters: number;
  seconds: number;
  usd: number;
  /** Llamadas de pago sin precio en la tabla, excluidas de `usd`. */
  unpricedCalls: number;
}

export interface UsageMonthSummary {
  month: string;
  /** Dólares estimados por origen, con las tres claves. */
  usd: Record<TurnOrigin, number>;
  unpricedCalls: number;
  /** `false` si alguna anotación falló desde que se abrió el libro. */
  complete: boolean;
  rows: UsageMonthRow[];
}

function validCount(value = 0): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export class UsageLedger {
  private readonly db: DatabaseInstance;
  private readonly add: Statement<[Omit<UsageMonthRow, 'calls'>]>;
  private readonly selectMonth: Statement<[{ month: string }], UsageMonthRow>;
  private readonly now: () => Date;
  private readonly logger: Logger | undefined;
  private complete = true;

  constructor(options: UsageLedgerOptions) {
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger?.child({ module: 'UsageLedger' });
    if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true });
    const nativeBinding = normalizeNativeBinding(
      options.nativeBinding ?? process.env.SHIRO_SQLITE_NATIVE_BINDING,
    );
    this.db = new Database(options.dbPath, nativeBinding ? { nativeBinding } : undefined);
    try {
      this.db.pragma('busy_timeout = 1000');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS usage_monthly (
          month TEXT NOT NULL, origin TEXT NOT NULL, kind TEXT NOT NULL,
          provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '',
          calls INTEGER NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
          characters INTEGER NOT NULL DEFAULT 0, seconds REAL NOT NULL DEFAULT 0,
          usd REAL NOT NULL DEFAULT 0, unpriced_calls INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (month, origin, kind, provider, model)
        )
      `);
      this.add = this.db.prepare(`
        INSERT INTO usage_monthly (month, origin, kind, provider, model, calls,
          input_tokens, output_tokens, characters, seconds, usd, unpriced_calls)
        VALUES (@month, @origin, @kind, @provider, @model, 1,
          @inputTokens, @outputTokens, @characters, @seconds, @usd, @unpricedCalls)
        ON CONFLICT (month, origin, kind, provider, model) DO UPDATE SET
          calls = calls + excluded.calls, input_tokens = input_tokens + excluded.input_tokens,
          output_tokens = output_tokens + excluded.output_tokens,
          characters = characters + excluded.characters, seconds = seconds + excluded.seconds,
          usd = usd + excluded.usd, unpriced_calls = unpriced_calls + excluded.unpriced_calls
      `);
      this.selectMonth = this.db.prepare(`
        SELECT month, origin, kind, provider, model, calls, input_tokens AS inputTokens,
          output_tokens AS outputTokens, characters, seconds, usd, unpriced_calls AS unpricedCalls
        FROM usage_monthly WHERE month = @month ORDER BY origin, kind, provider, model
      `);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  recordLLM(origin: TurnOrigin, usage: LLMCallUsage, cost: CostEstimate): void {
    this.record(origin, cost, 'llm', usage);
  }

  recordTTS(origin: TurnOrigin, usage: TTSCallUsage, cost: CostEstimate): void {
    this.record(origin, cost, 'tts', usage);
  }

  /** El mes en curso si no se pasa `month`. */
  monthSummary(month = this.currentMonth()): UsageMonthSummary {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new Error('UsageLedger: el mes debe tener el formato AAAA-MM (mes entre 01 y 12).');
    }
    const rows = this.selectMonth.all({ month });
    const usd = { user: 0, shiro: 0, system: 0 };
    let unpricedCalls = 0;
    for (const row of rows) {
      usd[row.origin] += row.usd;
      unpricedCalls += row.unpricedCalls;
    }
    return { month, usd, unpricedCalls, complete: this.complete, rows };
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  private currentMonth(): string {
    const date = this.now();
    const year = date.getFullYear();
    if (!(year >= 0 && year <= 9999)) throw new Error('UsageLedger: fecha del reloj inválida.');
    return `${String(year).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  // `kind` y `usage` viajan juntos para que TypeScript sepa qué recuentos
  // trae cada tipo de llamada.
  private record(
    origin: TurnOrigin,
    cost: CostEstimate,
    ...[kind, usage]: ['llm', LLMCallUsage] | ['tts', TTSCallUsage]
  ): void {
    try {
      this.add.run({
        month: this.currentMonth(),
        origin,
        kind,
        provider: usage.provider,
        model: usage.model ?? '',
        inputTokens: kind === 'llm' ? Math.round(validCount(usage.inputTokens)) : 0,
        outputTokens: kind === 'llm' ? Math.round(validCount(usage.outputTokens)) : 0,
        characters: kind === 'tts' ? Math.round(validCount(usage.characters)) : 0,
        seconds: kind === 'tts' ? validCount(usage.seconds) : 0,
        usd: cost.priced ? validCount(cost.usd) : 0,
        unpricedCalls: cost.priced ? 0 : 1,
      });
    } catch (err) {
      if (!this.complete) return;
      this.complete = false;
      try {
        this.logger?.warn('no se pudo guardar una anotación de gasto; el mes queda incompleto', {
          err,
        });
      } catch {
        // Un fallo del logger tampoco debe interrumpir el turno.
      }
    }
  }
}
