import { expect, it } from 'vitest';
import { LocalMemory, NOTE_LIMITS, type NoteLimits } from '../../../../src/node.js';
import { addDays, localDay } from '../../../../src/types/index.js';

const today = '2026-12-07';
const now = new Date('2026-12-07T12:00:00.000Z');
const later = new Date('2026-12-07T12:05:00.000Z');
const options = { today, now };
const topic = { op: 'open', kind: 'topic', text: 'La voz nueva' } as const;
const date = { op: 'open', kind: 'date', text: 'Cumpleaños', dueOn: today } as const;
const markerKey = 'notes_review_marker';
const deferralsKey = 'notes_deferrals';

function openMemory(onTestFinished: (cleanup: () => void) => void, notes?: Partial<NoteLimits>) {
  const memory = new LocalMemory({ dbPath: ':memory:', notes });
  onTestFinished(() => memory.close());
  return memory;
}

function installTrigger(memory: LocalMemory, sql: string): void {
  // El disparador temporal debe usar la misma conexión en memoria que el lote.
  // eslint-disable-next-line @typescript-eslint/dot-notation
  memory['db'].exec(sql);
}

it('abre un tema y una fecha con ids propios y los lee en orden de creación', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [day] = notes.apply([{ ...date, yearly: true }], { today, now: later }).opened;
  const [first, second] = notes.apply([topic, { ...topic, text: 'La música' }], options).opened;
  expect(first?.id).toMatch(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u);
  expect(new Set([first?.id, second?.id, day?.id]).size).toBe(3);
  expect(day).toMatchObject({ kind: 'date', dueOn: today, yearly: true });
  expect(notes.open()).toStrictEqual([first, second, day]);
  expect(notes.get(first?.id ?? '')).toStrictEqual(first);
  expect(notes.get(day?.id ?? '')).toStrictEqual(day);
});

it('aplica los valores por defecto y usa la misma marca al crear y actualizar por primera vez', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [note] = notes.apply([topic], options).opened;
  const id = note?.id ?? '';
  expect(notes.get(id)).toStrictEqual({
    id,
    kind: 'topic',
    state: 'open',
    text: topic.text,
    yearly: false,
    importance: 'normal',
    sourceIds: [],
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    raiseCount: 0,
  });
});

it('normaliza el texto y cuenta los emojis como un carácter sin recortar', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished, { textMax: 3 });
  const result = notes.apply(
    [
      { ...topic, text: ' \tA\r\n 😀  ' },
      { ...topic, text: ' \n ' },
      { ...topic, text: 'A 😀😀' },
    ],
    options,
  );
  expect(result.opened.map((note) => note.text)).toEqual(['A 😀']);
  expect(result.rejected).toEqual([
    { index: 1, reason: 'text' },
    { index: 2, reason: 'text' },
  ]);
});

it('rechaza cambios mal formados de forma individual y aplica los válidos posteriores', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const invalid = [
    null,
    { ...topic, op: 'delete' },
    { ...topic, kind: 'otro' },
    { ...topic, id: 'elegido' },
    { ...topic, text: 1 },
    { ...topic, dueOn: null },
    { ...topic, importance: 'urgente' },
    { ...topic, yearly: 'sí' },
    { ...topic, sourceIds: [''] },
    { ...topic, sourceIds: ['x'.repeat(101)] },
    { ...topic, sourceIds: [1] },
    { op: 'update', id: 'x' },
    { op: 'update', id: 'x', text: undefined },
    { op: 'update', id: 'x', kind: 'date', text: 'otro' },
    { op: 'close', id: 'x', state: 'open' },
    { op: 'close', id: 'x', state: 'closed', text: 'otro' },
  ];
  const result = notes.apply([...invalid, topic], options);
  expect(result.rejected).toEqual(invalid.map((_, index) => ({ index, reason: 'invalid' })));
  expect(notes.open()).toStrictEqual(result.opened);
  expect(result.opened).toHaveLength(1);
});

it('valida los días y admite ambos extremos del plazo', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished);
  const first = addDays(today, -2);
  const last = addDays(today, NOTE_LIMITS.dueMaxDays);
  const result = notes.apply(
    [
      { ...date, dueOn: undefined },
      { ...date, dueOn: '2027-02-29' },
      { ...date, dueOn: addDays(first, -1) },
      { ...topic, dueOn: addDays(last, 1) },
      { ...date, dueOn: first },
      { ...topic, dueOn: last },
    ],
    options,
  );
  expect(result.rejected).toEqual([0, 1, 2, 3].map((index) => ({ index, reason: 'due' })));
  expect(result.opened.map((note) => note.dueOn)).toEqual([first, last]);
});

it('falla sin aplicar nada si «today» no es un día', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished);
  for (const bad of ['7 de diciembre', '2027-02-29', '2026-12-07T12:00:00Z']) {
    expect(() => notes.apply([topic], { today: bad, now })).toThrow(RangeError);
  }
  expect(notes.open()).toEqual([]);
});

it('cierra la fecha tras su último día válido y conserva la anual y los apuntes cerrados', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [once, yearly, alreadyClosed] = notes.apply(
    [date, { ...date, yearly: true }, date],
    options,
  ).opened;
  const [closed] = notes.apply([{ op: 'close', id: alreadyClosed?.id, state: 'closed' }], {
    today,
    now: later,
  }).closed;

  expect(notes.sweep({ today: addDays(today, 2) })).toStrictEqual({ closed: [], dropped: [] });
  const expired = { ...once, state: 'closed' };
  expect(notes.sweep({ today: addDays(today, 3) })).toStrictEqual({
    closed: [expired],
    dropped: [],
  });
  expect(notes.get(once?.id ?? '')).toStrictEqual(expired);
  expect(notes.get(alreadyClosed?.id ?? '')).toStrictEqual(closed);
  expect(notes.open()).toStrictEqual([yearly]);
});

it('descarta temas a los 30 días desde el último cambio local o desde su fecha si es posterior', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const changedAt = new Date(2026, 11, 7, 23, 30);
  const changedOn = localDay(changedAt);
  const dueOn = addDays(changedOn, 2);
  const base = addDays(changedOn, -5);
  const [first, second] = notes.apply([topic, { ...topic, dueOn }], {
    today: base,
    now: new Date(2026, 11, 2, 12),
  }).opened;
  const updated = notes.apply(
    [
      { op: 'update', id: first?.id, text: 'Primer cambio' },
      { op: 'update', id: second?.id, text: 'Segundo cambio' },
    ],
    { today: changedOn, now: changedAt },
  ).updated;

  expect(notes.sweep({ today: addDays(changedOn, 29) })).toStrictEqual({ closed: [], dropped: [] });
  const firstExpired = { ...updated[0], state: 'dropped' };
  expect(notes.sweep({ today: addDays(changedOn, 30) })).toStrictEqual({
    closed: [],
    dropped: [firstExpired],
  });
  expect(notes.get(first?.id ?? '')).toStrictEqual(firstExpired);
  expect(notes.sweep({ today: addDays(dueOn, 29) })).toStrictEqual({ closed: [], dropped: [] });
  expect(notes.sweep({ today: addDays(dueOn, 30) })).toStrictEqual({
    closed: [],
    dropped: [{ ...updated[1], state: 'dropped' }],
  });
});

it('usa los plazos configurados al admitir fechas y al caducar apuntes', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished, { dateValidDays: 1, topicDropDays: 1 });
  const changedAt = new Date(2026, 11, 7, 12);
  const result = notes.apply([{ ...date, dueOn: addDays(today, -2) }, date, topic], {
    today,
    now: changedAt,
  });
  expect(result.rejected).toEqual([{ index: 0, reason: 'due' }]);
  expect(notes.sweep({ today: addDays(today, 1) })).toStrictEqual({
    closed: [],
    dropped: [{ ...result.opened[1], state: 'dropped' }],
  });
  expect(notes.sweep({ today: addDays(today, 2) })).toStrictEqual({
    closed: [{ ...result.opened[0], state: 'closed' }],
    dropped: [],
  });
});

it('rechaza un día inválido al caducar y conserva los apuntes', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished);
  const { opened } = notes.apply([date], options);
  expect(() => notes.sweep({ today: '2027-02-29' })).toThrow(RangeError);
  expect(notes.open()).toStrictEqual(opened);
});

it('rechaza que un tema se repita cada año tanto al abrirlo como al corregirlo', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [note] = notes.apply([topic], options).opened;
  const result = notes.apply(
    [
      { ...topic, yearly: true },
      { op: 'update', id: note?.id, yearly: true },
    ],
    options,
  );
  expect(result.rejected).toEqual([
    { index: 0, reason: 'invalid' },
    { index: 1, reason: 'invalid' },
  ]);
  expect(notes.open()).toStrictEqual([note]);
});

it('cuenta los abiertos del lote y permite corregir y cerrar con el cupo lleno', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished, { openMax: 1 });
  const initial = notes.apply([topic, date], options);
  expect(initial.rejected).toEqual([{ index: 1, reason: 'limit' }]);
  const id = initial.opened[0]?.id;
  const result = notes.apply(
    [date, { op: 'update', id, text: 'Voz corregida' }, { op: 'close', id, state: 'closed' }, date],
    options,
  );
  expect(result.rejected).toEqual([{ index: 0, reason: 'limit' }]);
  expect(result.updated[0]?.text).toBe('Voz corregida');
  expect(result.closed[0]).toMatchObject({ text: 'Voz corregida', state: 'closed' });
  expect(notes.open()).toStrictEqual(result.opened);
  expect(result.opened).toHaveLength(1);
});

it('corrige todos los campos editables y conserva los datos de creación', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished);
  const [note] = notes.apply([{ ...date, yearly: true, sourceIds: ['uno'] }], options).opened;
  const result = notes.apply(
    [
      {
        op: 'update',
        id: note?.id,
        text: '  Otro\n cumpleaños ',
        dueOn: '2026-12-08',
        yearly: false,
        importance: 'high',
        sourceIds: ['dos'],
      },
    ],
    { today, now: later },
  );
  const expected = {
    ...note,
    text: 'Otro cumpleaños',
    dueOn: '2026-12-08',
    yearly: false,
    importance: 'high',
    sourceIds: ['uno', 'dos'],
    updatedAt: later.toISOString(),
  };
  expect(result.updated).toStrictEqual([expected]);
  expect(notes.get(note?.id ?? '')).toStrictEqual(expected);
});

it('quita el día de un tema y rechaza quitar el de una fecha o corregirlo a un día inválido', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [first, second] = notes.apply([{ ...topic, dueOn: today }, date], options).opened;
  const result = notes.apply(
    [
      { op: 'update', id: first?.id, dueOn: null },
      { op: 'update', id: second?.id, dueOn: null },
      { op: 'update', id: second?.id, dueOn: '2026-12-07T00:00:00Z' },
      { op: 'update', id: second?.id, text: ' ' },
    ],
    options,
  );
  expect(result.updated).toHaveLength(1);
  expect(notes.get(first?.id ?? '')).not.toHaveProperty('dueOn');
  expect(notes.get(second?.id ?? '')).toStrictEqual(second);
  expect(result.rejected).toEqual([
    { index: 1, reason: 'due' },
    { index: 2, reason: 'due' },
    { index: 3, reason: 'text' },
  ]);
});

it('guarda los primeros ids de origen distintos hasta el tope al crear y al corregir', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished, { sourceIdsMax: 3 });
  const [first, second] = notes.apply(
    [
      { ...topic, sourceIds: ['uno', 'uno', 'dos', 'tres', 'cuatro'] },
      { ...topic, sourceIds: ['x'.repeat(100)] },
    ],
    options,
  ).opened;
  expect(first?.sourceIds).toEqual(['uno', 'dos', 'tres']);
  const result = notes.apply(
    [{ op: 'update', id: second?.id, sourceIds: ['dos', 'dos', 'tres', 'cuatro'] }],
    options,
  );
  expect(result.rejected).toEqual([]);
  expect(notes.get(second?.id ?? '')?.sourceIds).toEqual(['x'.repeat(100), 'dos', 'tres']);
});

it('cierra o descarta, conserva las filas y rechaza ids que no están abiertos', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [first, second] = notes.apply([topic, date], options).opened;
  const result = notes.apply(
    [
      { op: 'close', id: first?.id, state: 'closed' },
      { op: 'close', id: first?.id, state: 'dropped' },
      { op: 'close', id: second?.id, state: 'dropped' },
      { op: 'update', id: second?.id, text: 'Otro' },
      { op: 'update', id: 'ausente', text: 'Otro' },
      { op: 'close', id: 'ausente', state: 'closed' },
    ],
    { today, now: later },
  );
  expect(notes.open()).toEqual([]);
  expect(result.closed).toStrictEqual([
    { ...first, state: 'closed', updatedAt: later.toISOString() },
    { ...second, state: 'dropped', updatedAt: later.toISOString() },
  ]);
  expect(notes.get(first?.id ?? '')).toStrictEqual(result.closed[0]);
  expect(notes.get(second?.id ?? '')).toStrictEqual(result.closed[1]);
  expect(result.rejected).toEqual([1, 3, 4, 5].map((index) => ({ index, reason: 'unknown-note' })));
});

it('borra el apunte sin borrar el turno de origen y devuelve si la fila existía', ({
  onTestFinished,
}) => {
  const memory = openMemory(onTestFinished);
  const entry = {
    id: 'origen',
    userId: 'dueño',
    role: 'user' as const,
    text: 'Voy a probar la voz nueva',
    timestamp: now.toISOString(),
  };
  memory.save(entry);
  const [note] = memory.notes.apply([{ ...topic, sourceIds: [entry.id] }], options).opened;
  const id = note?.id ?? '';
  expect(memory.notes.delete(id)).toBe(true);
  expect(memory.notes.get(id)).toBeUndefined();
  expect(memory.notes.delete(id)).toBe(false);
  expect(memory.getRecent(entry.userId, 1)).toStrictEqual([entry]);
});

it('lee y escribe el marcador en meta y normaliza el instante', ({ onTestFinished }) => {
  const memory = openMemory(onTestFinished);
  expect(memory.notes.reviewMarker()).toBeUndefined();
  memory.notes.setReviewMarker({ since: '2026-12-07T07:00:00-05:00', afterId: 'entrada' });
  const marker = { since: now.toISOString(), afterId: 'entrada' };
  expect(memory.notes.reviewMarker()).toStrictEqual(marker);
  expect(memory.getMeta(markerKey)).toBe(JSON.stringify(marker));
  memory.notes.setReviewMarker({ since: later.toISOString() });
  expect(memory.notes.reviewMarker()).toStrictEqual({ since: later.toISOString() });
});

it('rechaza marcadores con fechas inválidas o ids vacíos y omite los que no puede leer', ({
  onTestFinished,
}) => {
  const memory = openMemory(onTestFinished);
  const marker = { since: now.toISOString() };
  memory.notes.setReviewMarker(marker);
  for (const invalid of [{ since: 'ayer' }, { ...marker, afterId: '' }]) {
    expect(() => memory.notes.setReviewMarker(invalid)).toThrow(RangeError);
    expect(() => memory.notes.apply([topic], { ...options, marker: invalid })).toThrow(RangeError);
    expect(memory.notes.open()).toEqual([]);
    expect(memory.notes.reviewMarker()).toStrictEqual(marker);
  }
  for (const value of ['{', 'null', '{"since":"ayer"}', '{"since":2}']) {
    memory.setMeta(markerKey, value);
    expect(memory.notes.reviewMarker()).toBeUndefined();
  }
});

it('guarda el marcador junto con los cambios válidos del lote', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished);
  const marker = { since: now.toISOString(), afterId: 'última' };
  const result = notes.apply([topic, { op: 'incorrecta' }], { ...options, marker });
  expect(notes.open()).toStrictEqual(result.opened);
  expect(result.opened).toHaveLength(1);
  expect(result.rejected).toEqual([{ index: 1, reason: 'invalid' }]);
  expect(notes.reviewMarker()).toStrictEqual(marker);
});

it('revierte el lote si SQLite falla después de aplicar un cambio', ({ onTestFinished }) => {
  const memory = openMemory(onTestFinished);
  const { notes } = memory;
  const marker = { since: now.toISOString(), afterId: 'anterior' };
  notes.setReviewMarker(marker);
  const initial = notes.apply([topic], options).opened;
  installTrigger(
    memory,
    `
    CREATE TEMP TRIGGER rechazar_fecha BEFORE INSERT ON notes
    WHEN NEW.kind = 'date'
    BEGIN
      SELECT RAISE(ABORT, 'fallo de prueba');
    END;
  `,
  );
  expect(() =>
    notes.apply([{ op: 'close', id: initial[0]?.id, state: 'closed' }, topic, date], {
      ...options,
      marker: { since: later.toISOString(), afterId: 'siguiente' },
    }),
  ).toThrow('fallo de prueba');
  expect(notes.open()).toStrictEqual(initial);
  expect(notes.reviewMarker()).toStrictEqual(marker);
});

it('revierte los cambios si SQLite falla al guardar el marcador', ({ onTestFinished }) => {
  const memory = openMemory(onTestFinished);
  const marker = { since: now.toISOString(), afterId: 'anterior' };
  memory.notes.setReviewMarker(marker);
  installTrigger(
    memory,
    `
    CREATE TEMP TRIGGER rechazar_marcador AFTER UPDATE ON meta
    WHEN NEW.key = 'notes_review_marker'
    BEGIN
      SELECT RAISE(ABORT, 'fallo al guardar el marcador');
    END;
  `,
  );
  expect(() =>
    memory.notes.apply([topic], { ...options, marker: { since: later.toISOString() } }),
  ).toThrow('fallo al guardar el marcador');
  expect(memory.notes.open()).toEqual([]);
  expect(memory.notes.reviewMarker()).toStrictEqual(marker);
});

it('anota que Shiro sacó un apunte sin contarlo como cambio', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished);
  const [open, closed] = notes.apply([topic, topic], options).opened;
  notes.apply([{ op: 'close', id: closed?.id, state: 'closed' }], options);
  const id = open?.id ?? '';

  expect(notes.markRaised(id, later)).toBe(true);
  expect(notes.get(id)).toStrictEqual({ ...open, raisedAt: later.toISOString(), raiseCount: 1 });
  const again = new Date('2026-12-10T09:00:00.000Z');
  expect(notes.markRaised(id, again)).toBe(true);
  expect(notes.get(id)).toStrictEqual({ ...open, raisedAt: again.toISOString(), raiseCount: 2 });

  expect(notes.markRaised(closed?.id ?? '', later)).toBe(false);
  expect(notes.get(closed?.id ?? '')?.raiseCount).toBe(0);
  expect(notes.markRaised('ausente', later)).toBe(false);
});

it('descarta el tema que Shiro sacó dos veces y nadie recogió, a los tres días de la última', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [ignored, pickedUp, once] = notes.apply([topic, topic, topic], options).opened;
  const raisedAt = new Date(2026, 11, 10, 9);
  const raisedOn = localDay(raisedAt);
  for (const note of [ignored, pickedUp]) {
    notes.markRaised(note?.id ?? '', new Date(2026, 11, 7, 20));
    notes.markRaised(note?.id ?? '', raisedAt);
  }
  notes.markRaised(once?.id ?? '', raisedAt);
  // El dueño recogió el segundo: el repaso lo corrigió después de que Shiro lo sacara.
  notes.apply([{ op: 'update', id: pickedUp?.id, text: 'Sigue pendiente' }], {
    today: raisedOn,
    now: new Date(2026, 11, 10, 9, 30),
  });

  expect(notes.sweep({ today: addDays(raisedOn, 2) })).toStrictEqual({ closed: [], dropped: [] });
  const { closed, dropped } = notes.sweep({ today: addDays(raisedOn, 3) });
  expect(closed).toEqual([]);
  expect(dropped.map((note) => note.id)).toEqual([ignored?.id]);
  expect(notes.get(ignored?.id ?? '')).toMatchObject({ state: 'dropped', raiseCount: 2 });
  expect(notes.open().map((note) => note.id)).toEqual([pickedUp?.id, once?.id]);
});

it('usa las veces y los días configurados para descartar un tema que nadie recogió', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished, { topicRaiseMax: 1, topicRaiseGapDays: 1 });
  const [note] = notes.apply([topic], options).opened;
  const raisedAt = new Date(2026, 11, 8, 9);
  notes.markRaised(note?.id ?? '', raisedAt);
  const raisedOn = localDay(raisedAt);

  expect(notes.sweep({ today: raisedOn }).dropped).toEqual([]);
  expect(notes.sweep({ today: addDays(raisedOn, 1) }).dropped.map(({ id }) => id)).toEqual([
    note?.id,
  ]);
});

it('aplaza apuntes y olvida los plazos vencidos y los de apuntes que ya no están abiertos', ({
  onTestFinished,
}) => {
  const { notes } = openMemory(onTestFinished);
  const [first, second, closed] = notes.apply([topic, date, topic], options).opened;
  const [firstId, secondId, closedId] = [first?.id ?? '', second?.id ?? '', closed?.id ?? ''];
  const tomorrow = addDays(today, 1);
  expect(notes.deferrals()).toStrictEqual({});

  notes.defer(firstId, tomorrow, today);
  notes.defer(closedId, tomorrow, today);
  notes.defer('ausente', tomorrow, today);
  expect(notes.deferrals()).toStrictEqual({ [firstId]: tomorrow, [closedId]: tomorrow });

  notes.apply([{ op: 'close', id: closedId, state: 'dropped' }], options);
  // Al aplazar otro se limpian el plazo que ya venció y el del apunte cerrado.
  notes.defer(secondId, addDays(today, 2), tomorrow);
  expect(notes.deferrals()).toStrictEqual({ [secondId]: addDays(today, 2) });
});

it('rechaza aplazar con un día que no existe y lee vacío lo que no entiende', ({
  onTestFinished,
}) => {
  const memory = openMemory(onTestFinished);
  const { notes } = memory;
  const [note] = notes.apply([topic], options).opened;
  const id = note?.id ?? '';
  const tomorrow = addDays(today, 1);

  expect(() => notes.defer(id, 'mañana', today)).toThrow(RangeError);
  expect(() => notes.defer(id, tomorrow, 'hoy')).toThrow(RangeError);
  expect(notes.deferrals()).toStrictEqual({});

  notes.defer(id, tomorrow, today);
  for (const value of ['{', 'null', '[]', '"texto"']) {
    memory.setMeta(deferralsKey, value);
    expect(notes.deferrals()).toStrictEqual({});
  }
  memory.setMeta(deferralsKey, JSON.stringify({ [id]: tomorrow, otro: 2, tercero: '2026-13-40' }));
  expect(notes.deferrals()).toStrictEqual({ [id]: tomorrow });
});

it('olvida los aplazamientos al borrar todos los apuntes', ({ onTestFinished }) => {
  const { notes } = openMemory(onTestFinished);
  const [note] = notes.apply([topic], options).opened;
  notes.defer(note?.id ?? '', addDays(today, 1), today);

  expect(notes.clearAll(later)).toBe(1);
  expect(notes.deferrals()).toStrictEqual({});
});
