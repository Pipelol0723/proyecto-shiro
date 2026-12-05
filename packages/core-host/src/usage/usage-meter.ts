/**
 * Medidor de gasto (ADR 0036 §9): pasa a dólares lo que consume cada llamada
 * de un turno, lo anota en el libro (`UsageLedger`) con el origen del turno y
 * avisa a los clientes con `usage:reported`.
 *
 * El turno pide un `TurnUsage` y lo usa en dos sitios: `onLLM` va en la
 * petición al modelo y `meterTTS` envuelve la voz. Nada de aquí lanza hacia
 * el turno: no poder anotar un gasto no rompe una respuesta.
 *
 * Es una estimación con la tabla de precios de la configuración. Una llamada
 * de pago que no esté en la tabla cuenta como «sin precio» y se avisa una vez
 * en el log.
 */

import {
  estimateLLMCost,
  estimateTTSCost,
  type CostEstimate,
  type EventMap,
  type IEventBus,
  type ITTSModule,
  type LLMCallUsage,
  type Logger,
  type TTSCallUsage,
  type TurnOrigin,
  type UsagePrices,
} from '@proyecto-shiro/core';
import type { UsageLedger } from '@proyecto-shiro/core/node';

export interface UsageMeterOptions {
  bus: IEventBus<EventMap>;
  ledger: UsageLedger;
  prices: UsagePrices;
  capUsd: number;
  logger: Logger;
}

/** Lo que un turno necesita para anotar su gasto. */
export interface TurnUsage {
  /** Para `LLMRequest.onUsage`. */
  onLLM: (usage: LLMCallUsage) => void;
  /** Envuelve la voz: anota cada síntesis que el proveedor devuelve. */
  meterTTS: (tts: ITTSModule) => ITTSModule;
  /** Al acabar el turno: avisa a los clientes si gastó algo. No lanza. */
  finish: () => Promise<void>;
}

export interface UsageMeter {
  forTurn(origin: TurnOrigin): TurnUsage;
  /** Emite `usage:reported` con el mes en curso. No lanza. */
  report(): Promise<void>;
  /** Cómo van los turnos propios frente a su tope este mes. No lanza. */
  capStatus(): CapStatus;
}

/**
 * `unknown`: el libro no se pudo leer o le falta alguna anotación. La suma se
 * queda corta y no vale para decidir.
 */
export type CapStatus = 'under' | 'reached' | 'unknown';

export function createUsageMeter(options: UsageMeterOptions): UsageMeter {
  const { bus, ledger, prices, capUsd } = options;
  const logger = options.logger.child({ module: 'UsageMeter' });
  // Proveedor y modelo de los que ya se avisó que no tienen precio.
  const warnedUnpriced = new Set<string>();
  const capReached = (shiroUsd: number): boolean => shiroUsd >= capUsd;
  let warnedUnknownCap = false;
  const unknownCap = (err?: unknown): 'unknown' => {
    // Una vez por medidor: se pregunta antes de cada turno propio.
    if (!warnedUnknownCap) {
      warnedUnknownCap = true;
      logger.warn('no se sabe cuánto llevan gastado los turnos propios este mes', { err });
    }
    return 'unknown';
  };
  const warnUnpriced = (provider: string, model: string | undefined): void => {
    const key = JSON.stringify([provider, model]);
    if (warnedUnpriced.has(key)) return;
    warnedUnpriced.add(key);
    logger.warn(`falta el precio de ${provider} (${model ?? 'sin modelo'}) en la tabla`);
  };
  const report = async (): Promise<void> => {
    try {
      const { month, usd, complete, unpricedCalls } = ledger.monthSummary();
      await bus.emit('usage:reported', {
        month,
        usd,
        complete,
        unpricedCalls,
        capUsd,
        capReached: capReached(usd.shiro),
        ...(prices.checked_on !== undefined ? { pricesCheckedOn: prices.checked_on } : {}),
      });
    } catch (err) {
      logger.warn('no se pudo informar del gasto del mes', { err });
    }
  };

  return {
    report,
    capStatus() {
      try {
        const { usd, complete } = ledger.monthSummary();
        if (!complete) return unknownCap();
        return capReached(usd.shiro) ? 'reached' : 'under';
      } catch (err) {
        return unknownCap(err);
      }
    },
    forTurn(origin) {
      let spent = false;
      let finished = false;
      // Anota una llamada y recuerda si el turno gastó. No lanza.
      const record = (usage: LLMCallUsage | TTSCallUsage, write: () => CostEstimate): void => {
        try {
          const cost = write();
          spent ||= cost.usd > 0 || !cost.priced;
          if (!cost.priced) warnUnpriced(usage.provider, usage.model);
        } catch (err) {
          logger.warn('no se pudo anotar el gasto de la llamada', { err });
        }
      };
      const onLLM = (usage: LLMCallUsage): void => {
        record(usage, () => {
          const cost = estimateLLMCost(usage, prices);
          ledger.recordLLM(origin, usage, cost);
          return cost;
        });
      };
      const onTTS = (usage: TTSCallUsage): void => {
        record(usage, () => {
          const cost = estimateTTSCost(usage, prices);
          ledger.recordTTS(origin, usage, cost);
          return cost;
        });
      };

      return {
        onLLM,
        meterTTS: (tts) => ({
          id: tts.id,
          synthesize(request) {
            const result = tts.synthesize(request);
            // Se anota cuando el proveedor contesta, lo espere o no el turno:
            // la voz que ya nadie va a oír se cobró igual. Lo que llegue
            // después de `finish` sale en el siguiente aviso.
            void result
              .then(({ usage }) => {
                if (usage !== undefined) onTTS(usage);
              })
              .catch(() => undefined);
            return result;
          },
          ...(tts.synthesizeStream !== undefined
            ? { synthesizeStream: tts.synthesizeStream.bind(tts) }
            : {}),
        }),
        async finish() {
          if (finished) return;
          finished = true;
          if (spent) await report();
        },
      };
    },
  };
}
