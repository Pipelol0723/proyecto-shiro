/**
 * Las herramientas con las que el modelo crea, ve y cancela recordatorios y
 * temporizadores cuando el dueño se lo pide (ADR 0036 §3; ADR 0022 §3):
 * `reminders:create`, `reminders:list` y `reminders:cancel`.
 *
 * Las tres son `auto`: se piden de viva voz y no pueden esperar a un modal.
 * Lo que guardan es poco y se deshace con una frase: un texto corto y una
 * hora, con tope de cantidad, de longitud y de plazo. Ese texto lo escribe el
 * modelo, así que más tarde entra en el turno que lo dice como dato
 * delimitado, no como instrucción (§3).
 *
 * No lanzan: un error esperable vuelve como `ok: false` para que el modelo lo
 * vea y lo explique, y un fallo del almacén (el archivo bloqueado, por
 * ejemplo), también, sin sus detalles, que van al log. Si lanzaran, fallaría
 * el turno entero. Node-only, como el almacén.
 */

import { z } from 'zod';
import type { Logger } from '../../../core/logger.js';
import {
  REMINDER_IMPORTANCES,
  REMINDER_TEXT_MAX,
  ReminderLimitError,
  quoteReminderText,
  type Reminder,
  type ReminderStore,
} from '../../../initiative/reminder-store.js';
import type { IToolModule, ToolContext, ToolResult } from '../../../interfaces/IToolModule.js';
import type { IToolsRegistry } from '../../../interfaces/IToolsRegistry.js';

/** Lo que las herramientas necesitan del almacén. */
export type ReminderToolStore = Pick<ReminderStore, 'create' | 'list' | 'remove'>;

export interface ReminderToolsDeps {
  logger: Logger;
  /** Reloj en ms. Por defecto `Date.now`. */
  now?: () => number;
}

/** Como mucho, a un año vista. */
export const REMINDER_MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

const CreateArgs = z.object({
  // El largo lo comprueba el almacén, en caracteres y con el texto ya normalizado.
  text: z
    .string()
    .min(1)
    .describe(
      `Texto breve que hay que recordar, de ${String(REMINDER_TEXT_MAX)} caracteres como mucho.`,
    ),
  at: z
    .string()
    .optional()
    .describe('Fecha y hora ISO 8601, local si no lleva zona, p. ej. 2026-12-07T17:00.'),
  in_seconds: z.int().positive().optional().describe('Segundos que faltan para el recordatorio.'),
  importance: z
    .enum(REMINDER_IMPORTANCES)
    .optional()
    .describe(
      'Caducidad si queda pendiente: low, un día; normal (por defecto), siete; high, treinta.',
    ),
});
const ListArgs = z.strictObject({});
const CancelArgs = z.object({
  id: z.string().trim().min(1).describe('El id del recordatorio, como lo da reminders_list.'),
});
const validationOptions = { error: z.locales.es().localeError };
const IsoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/u;
const FORMAT_ERROR = 'usa una fecha y hora ISO 8601, por ejemplo 2026-12-07T17:00';
const dateFormat = new Intl.DateTimeFormat('es', { dateStyle: 'full', timeStyle: 'short' });

function formatDueAt(dueAt: number): string {
  const date = new Date(dueAt);
  return Number.isFinite(date.getTime())
    ? dateFormat.format(date)
    : `${String(dueAt)} ms desde la época`;
}

function fail(error: string): ToolResult {
  return { ok: false, output: '', error };
}

function invalidArgs(error: z.ZodError): ToolResult {
  return fail(
    `args inválidos: ${error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
  );
}

export class RemindersCreateTool implements IToolModule {
  readonly id = 'reminders:create';
  readonly name = 'reminders_create';
  readonly description =
    'Guarda un recordatorio o temporizador que Shiro dirá cuando llegue su hora aunque nadie le escriba. ' +
    'Úsala solo cuando el usuario lo pida. Indica la fecha y hora local en at o la duración en in_seconds ' +
    'para «dentro de diez minutos» o un temporizador, nunca las dos. En text pon lo que hay que recordar, en breve. ' +
    'Si no pudo decirse, importance indica cuándo caduca: low solo sirve en el momento y caduca en un día, ' +
    'normal (por defecto) en siete días y high en treinta. Si no está delante cuando se dice, puede salir además como notificación del sistema: de partida, los normal y high.';
  readonly schema = CreateArgs;
  readonly permissionTier = 'auto' as const;
  private readonly now: () => number;

  constructor(
    private readonly store: ReminderToolStore,
    private readonly deps: ReminderToolsDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  async execute(args: unknown, _ctx: ToolContext): Promise<ToolResult> {
    const parsed = this.schema.safeParse(args, validationOptions);
    if (!parsed.success) return invalidArgs(parsed.error);
    const { text, at, in_seconds: inSeconds, importance } = parsed.data;
    if ((at === undefined) === (inSeconds === undefined)) {
      return fail('indica exactamente uno de at o in_seconds');
    }
    const now = this.now();
    let dueAt: number;
    if (at !== undefined) {
      dueAt = Date.parse(at);
      if (
        !IsoDateTime.test(at) ||
        !z.iso.date().safeParse(at.slice(0, 10)).success ||
        !Number.isFinite(dueAt)
      ) {
        return fail(FORMAT_ERROR);
      }
    } else {
      dueAt = now + (inSeconds ?? 0) * 1000;
    }
    if (dueAt <= now) return fail('esa hora ya pasó');
    if (dueAt - now > REMINDER_MAX_AHEAD_MS) {
      return fail('demasiado lejos: como mucho a un año');
    }

    try {
      const reminder = this.store.create({ text, dueAt, importance, now });
      const time = formatDueAt(reminder.dueAt);
      this.deps.logger.info('recordatorio creado', { id: reminder.id, dueAt: reminder.dueAt });
      return Promise.resolve({
        ok: true,
        output: `Recordatorio ${reminder.id} guardado para el ${time}.`,
        data: { reminder },
      });
    } catch (err) {
      if (err instanceof ReminderLimitError || err instanceof RangeError) return fail(err.message);
      this.deps.logger.warn('no se pudo guardar el recordatorio', { err });
      return fail('no se pudo guardar el recordatorio');
    }
  }
}

export class RemindersListTool implements IToolModule {
  readonly id = 'reminders:list';
  readonly name = 'reminders_list';
  readonly description = 'Muestra los recordatorios guardados, sus ids y cuáles están pendientes.';
  readonly schema = ListArgs;
  readonly permissionTier = 'auto' as const;

  constructor(
    private readonly store: ReminderToolStore,
    private readonly deps: Pick<ReminderToolsDeps, 'logger'>,
  ) {}

  async execute(args: unknown, _ctx: ToolContext): Promise<ToolResult> {
    const parsed = this.schema.safeParse(args, validationOptions);
    if (!parsed.success) return invalidArgs(parsed.error);
    let reminders: Reminder[];
    try {
      reminders = this.store.list();
    } catch (err) {
      this.deps.logger.warn('no se pudieron leer los recordatorios', { err });
      return fail('no se pudieron leer los recordatorios');
    }
    const output = reminders
      .map(({ id, dueAt, text, state }) => {
        const status = state === 'pending' ? ' · pendiente de decir' : '';
        return `${id} · ${formatDueAt(dueAt)} · ${quoteReminderText(text)}${status}`;
      })
      .join('\n');
    return Promise.resolve({
      ok: true,
      output: output || '(no hay recordatorios)',
      data: { reminders },
    });
  }
}

export class RemindersCancelTool implements IToolModule {
  readonly id = 'reminders:cancel';
  readonly name = 'reminders_cancel';
  readonly description =
    'Cancela el recordatorio con el id indicado cuando el usuario lo pida. Si no sabes el id, míralo antes con reminders_list.';
  readonly schema = CancelArgs;
  readonly permissionTier = 'auto' as const;

  constructor(
    private readonly store: ReminderToolStore,
    private readonly deps: Pick<ReminderToolsDeps, 'logger'>,
  ) {}

  async execute(args: unknown, _ctx: ToolContext): Promise<ToolResult> {
    const parsed = this.schema.safeParse(args, validationOptions);
    if (!parsed.success) return invalidArgs(parsed.error);
    const { id } = parsed.data;
    let removed: boolean;
    try {
      removed = this.store.remove(id);
    } catch (err) {
      this.deps.logger.warn('no se pudo cancelar el recordatorio', { err, id });
      return fail('no se pudo cancelar el recordatorio');
    }
    if (!removed) return fail('no existe ningún recordatorio con ese id');
    this.deps.logger.info('recordatorio cancelado', { id });
    return Promise.resolve({ ok: true, output: `Recordatorio ${id} cancelado.` });
  }
}

/** Registra las tres herramientas de recordatorios. */
export function registerReminderTools(
  registry: IToolsRegistry,
  store: ReminderToolStore,
  deps: ReminderToolsDeps,
): void {
  registry.register(new RemindersCreateTool(store, deps));
  registry.register(new RemindersListTool(store, deps));
  registry.register(new RemindersCancelTool(store, deps));
}
