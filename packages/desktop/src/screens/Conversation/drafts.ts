/** Lo que hay a medio escribir, un texto por ámbito (ADR 0037 §6). */

import type { MemoryScope } from '@proyecto-shiro/core';
import type { CompanionState } from '../../state/companion-reducer';

export type Drafts = Readonly<Record<MemoryScope, string>>;

export const NO_DRAFTS: Drafts = { private: '', public: '' };

/** En qué ámbito se está escribiendo: el que anunció el servidor. */
export function draftScope({ activity }: CompanionState): MemoryScope {
  return activity?.scope ?? 'private';
}

export function isDrafting(drafts: Drafts, scope: MemoryScope): boolean {
  return drafts[scope].trim().length > 0;
}
