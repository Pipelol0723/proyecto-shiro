/**
 * Mocks no-op para los slots del Orchestrator.
 *
 * Tras el hito Avatar Live2D, todos los slots tienen implementación
 * real registrada en el bootstrap (LLM, Router, STT, TTS, Memory,
 * Avatar). Estos noops se conservan exportados para tests que quieran
 * registrarlos en lugar del módulo real — útil cuando se quiere evitar
 * red, GPU, o efectos colaterales (p.ej. tests que no levantan el
 * microservicio Whisper).
 */

import type {
  IAvatarModule,
  ILLMModule,
  IMemoryModule,
  ISTTModule,
  ITTSModule,
  LLMRequest,
  LLMResponse,
  MemoryEntry,
  ClearOptions,
  RecentOptions,
  STTRequest,
  STTResult,
  TTSRequest,
  TTSResponse,
} from '@proyecto-shiro/core';

export class NoopLLM implements ILLMModule {
  readonly id: string;
  constructor(id = 'llm:noop') {
    this.id = id;
  }
  generate(_request: LLMRequest): Promise<LLMResponse> {
    return Promise.resolve({
      text: 'mock response (no LLM real cargado todavía)',
      emotion: 'neutral',
      tokensUsed: 0,
    });
  }
}

export class NoopSTT implements ISTTModule {
  readonly id = 'stt:noop';
  transcribe(_request: STTRequest): Promise<STTResult> {
    return Promise.resolve({ text: '', isFinal: true });
  }
}

export class NoopTTS implements ITTSModule {
  readonly id = 'tts:noop';
  synthesize(_request: TTSRequest): Promise<TTSResponse> {
    return Promise.resolve({
      audio: Buffer.alloc(0),
      mimeType: 'audio/wav',
      duration: 0,
    });
  }
}

export class NoopMemory implements IMemoryModule {
  readonly id = 'memory:noop';
  private readonly store: MemoryEntry[] = [];

  save(entry: MemoryEntry): Promise<void> {
    this.store.push(entry);
    return Promise.resolve();
  }

  getRecent(userId: string, limit: number, options?: RecentOptions): Promise<MemoryEntry[]> {
    const filtered = this.store.filter((e) => e.userId === userId && e.id !== options?.excludeId);
    return Promise.resolve(limit > 0 ? filtered.slice(-limit) : []);
  }

  clear(userId: string, options?: ClearOptions): Promise<void> {
    const from = options?.since === undefined ? undefined : Date.parse(options.since);
    if (from !== undefined && Number.isNaN(from)) {
      return Promise.reject(
        new Error(`«${String(options?.since)}» no es una fecha: no se borra nada`),
      );
    }
    for (let i = this.store.length - 1; i >= 0; i -= 1) {
      const entry = this.store[i];
      if (entry?.userId !== userId) continue;
      if (from !== undefined && Date.parse(entry.timestamp) < from) continue;
      this.store.splice(i, 1);
    }
    return Promise.resolve();
  }
}

export class NoopAvatar implements IAvatarModule {
  readonly id = 'avatar:noop';
  setExpression(): Promise<void> {
    return Promise.resolve();
  }
  startLipSync(): Promise<void> {
    return Promise.resolve();
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
}
