/**
 * Los cuadrados de Shiro: la única marca de la interfaz.
 *
 * Un estado se lee por la forma del cuadrado y no solo por su color: lleno
 * (listo), medio (a medias), hueco de trazo grueso (caído) y hueco de trazo
 * fino (sin datos). Tres cuadrados que laten dicen «en curso», y tres blancos
 * con halo son la marca de la app. Uno blanco suelto es una novedad.
 *
 * Son adorno: el texto de al lado dice lo mismo, así que un lector de
 * pantalla no los lee.
 */

import styles from './Marks.module.css';

export type MarkState = 'ok' | 'partial' | 'down' | 'unknown';

/** La clase que da su forma a cada estado; «listo» es el cuadrado sin más. */
const SHAPES: Record<MarkState, string | undefined> = {
  ok: undefined,
  partial: styles.partial,
  down: styles.down,
  unknown: styles.unknown,
};

export function StatusMark({ state }: { state: MarkState }): JSX.Element {
  const shape = SHAPES[state];
  return (
    <span
      className={shape === undefined ? styles.mark : `${styles.mark} ${shape}`}
      data-mark={state}
      aria-hidden="true"
    />
  );
}

/** Un cuadrado blanco: hay algo nuevo, y no es un problema. */
export function NewsMark(): JSX.Element {
  return <span className={`${styles.mark} ${styles.news}`} data-mark="news" aria-hidden="true" />;
}

/** Tres cuadrados que laten en fila: algo está en curso. */
export function BusyMark(): JSX.Element {
  return (
    <span className={styles.busy} data-mark="busy" aria-hidden="true">
      <span className={styles.mark} />
      <span className={styles.mark} />
      <span className={styles.mark} />
    </span>
  );
}

/** La marca de la app: tres cuadrados blancos con halo. */
export function BrandMark(): JSX.Element {
  return (
    <span className={styles.brand} data-mark="brand" aria-hidden="true">
      <span className={styles.mark} />
      <span className={styles.mark} />
      <span className={styles.mark} />
    </span>
  );
}
