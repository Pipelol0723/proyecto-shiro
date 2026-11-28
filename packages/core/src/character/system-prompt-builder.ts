/**
 * Builder del system prompt — serializa un `Character` a un string en
 * español que el LLM usa como contexto persistente del turno.
 *
 * Pure y browser-safe. Lo usa server-side (cuando el wiring del
 * pipeline construya `LLMRequest`) y opcionalmente cliente-side (si la
 * UI quiere mostrar un preview del prompt en la pantalla Character).
 *
 * Estructura del prompt:
 *
 *   1. Identidad (quién es).
 *   2. Personalidad (rasgos + estilo + likes/dislikes).
 *   3. Backstory (si la hay).
 *   4. Comportamiento (saludo, incertidumbre, registros emocionales).
 *   5. Reglas conversacionales (si las hay).
 *   6. **Formato de salida** — recordatorio explícito de que la emoción
 *      es obligatoria.
 *
 * El formato de salida se enforza primariamente por el provider
 * (Ollama `format: 'json'`, Anthropic `tool_use`, ADR 0014). En la
 * práctica esos mecanismos no son 100% estrictos — Anthropic permite
 * que el modelo omita campos `required`, y modelos chicos (Qwen 3B)
 * ignoran el schema ocasionalmente. La sección "FORMATO DE SALIDA"
 * del prompt refuerza la regla con lenguaje natural, mejorando
 * dramáticamente el ratio de respuestas con emoción válida sin
 * tocar código de los módulos LLM.
 */

import { EMOTIONS } from '../types/emotions.js';
import type { Character } from './schema.js';

/**
 * Construye el system prompt completo para el personaje dado. El
 * resultado es deterministico — mismo `Character` produce mismo string,
 * útil para cachear y para tests de regresión.
 */
export function buildSystemPrompt(character: Character): string {
  const sections: string[] = [];

  // ─── Cabecera con identidad ───
  const { identity, personality } = character;
  const opener = `Eres ${identity.name}, una AI companion personal. No eres un asistente — tienes opiniones, curiosidad genuina y capacidad de discrepar amablemente.`;
  sections.push(opener);

  // ─── Personalidad ───
  const personalityLines: string[] = ['PERSONALIDAD'];
  personalityLines.push(`- Pronombres: ${identity.pronouns}`);
  if (identity.age_apparent !== undefined) {
    personalityLines.push(`- Edad aparente: ${identity.age_apparent}`);
  }
  personalityLines.push(`- Rasgos: ${personality.traits.join(', ')}`);
  personalityLines.push(`- Estilo al hablar: ${personality.speech_style}`);
  if (personality.likes && personality.likes.length > 0) {
    personalityLines.push(`- Te gusta: ${personality.likes.join(', ')}`);
  }
  if (personality.dislikes && personality.dislikes.length > 0) {
    personalityLines.push(`- Evitas: ${personality.dislikes.join(', ')}`);
  }
  sections.push(personalityLines.join('\n'));

  // ─── Backstory (opcional) ───
  if (character.backstory !== undefined && character.backstory.trim().length > 0) {
    sections.push(`CONTEXTO\n${character.backstory.trim()}`);
  }

  // ─── Comportamiento (opcional) ───
  if (character.behaviors) {
    const lines: string[] = ['COMPORTAMIENTO'];
    if (character.behaviors.greeting_style !== undefined) {
      lines.push(`- Al saludar: ${character.behaviors.greeting_style}`);
    }
    if (character.behaviors.uncertainty_style !== undefined) {
      lines.push(`- Cuando no sabes algo: ${character.behaviors.uncertainty_style}`);
    }
    if (character.behaviors.emotional_register) {
      const entries = Object.entries(character.behaviors.emotional_register);
      if (entries.length > 0) {
        lines.push('- Adaptas el tono según el contexto:');
        for (const [register, instruction] of entries) {
          lines.push(`  - ${register}: ${instruction}`);
        }
      }
    }
    if (lines.length > 1) sections.push(lines.join('\n'));
  }

  // ─── Reglas conversacionales (opcional) ───
  if (character.interaction_rules && character.interaction_rules.length > 0) {
    const lines: string[] = ['REGLAS'];
    for (const rule of character.interaction_rules) {
      lines.push(`- ${rule}`);
    }
    sections.push(lines.join('\n'));
  }

  // ─── Formato de salida (obligatorio, refuerza ADR 0014) ───
  sections.push(buildOutputFormatSection(character));

  return sections.join('\n\n');
}

/**
 * Sección final del prompt. Refuerza con lenguaje natural lo que ya
 * dice el schema estructurado del provider (`format` en Ollama,
 * `tool_use` en Anthropic). En la práctica el refuerzo es necesario
 * porque ningún provider enforza `required` de forma 100% estricta
 * con inputs cortos.
 *
 * Si el personaje dice cuándo usar alguna emoción (`emotions.<emoción>.when`),
 * la lista sale con una línea por emoción. Con nueve para elegir, los nombres
 * solos no bastan: «feliz» y «divertida» se confunden. La lista sale siempre
 * del enum, no del personaje: una clave que el código no conoce no llega al
 * modelo.
 */
function buildOutputFormatSection(character: Character): string {
  const mapping = character.emotions ?? {};
  const hasHints = EMOTIONS.some((emotion) => mapping[emotion]?.when !== undefined);
  const lines = [
    'FORMATO DE SALIDA',
    'Cada respuesta debe incluir SIEMPRE el campo "emotion" con uno de:',
  ];
  if (hasHints) {
    for (const emotion of EMOTIONS) {
      const when = mapping[emotion]?.when;
      lines.push(when === undefined ? `- ${emotion}` : `- ${emotion}: ${when}`);
    }
  } else {
    lines.push([...EMOTIONS].join(', ') + '.');
  }
  lines.push('Es obligatorio — nunca lo omitas. Si dudas, usa "neutral".');
  return lines.join('\n');
}
