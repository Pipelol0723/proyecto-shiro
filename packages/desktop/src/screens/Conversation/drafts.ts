/** Lo que hay a medio escribir, un texto por ámbito (ADR 0037 §6). */

import type { MemoryScope } from '@proyecto-shiro/core';

export type Drafts = Readonly<Record<MemoryScope, string>>;

export const NO_DRAFTS: Drafts = { private: '', public: '' };
