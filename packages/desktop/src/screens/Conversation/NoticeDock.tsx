/**
 * NoticeDock — la zona de actividad, al pie del hilo (RD-5): una sola pila en
 * lugar de los avisos que flotaban sobre la app. Qué dice cada aviso lo decide
 * `dock-notices.ts`. Con el historial plegado solo cuenta cuántos hay.
 *
 * No se anuncia sola: `DockAnnouncer` va por encima de las pantallas y los lee
 * también con el historial plegado o desde otro destino.
 */

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { BusyMark, NewsMark, StatusMark } from '../../components/Marks';
import { CopyButton } from './CopyButton';
import { countNotices } from './count-notices';
import { SELF_DEV_STEPS, type DockAction, type DockNotice } from './dock-notices';
import styles from './NoticeDock.module.css';

export interface NoticeDockProps {
  notices: readonly DockNotice[];
  /** El historial está desplegado. */
  open: boolean;
  onOpen: () => void;
  /** A dónde va el foco si estaba en la zona y se quita el último aviso. */
  focusHome: RefObject<HTMLElement>;
}

export function NoticeDock(props: NoticeDockProps): JSX.Element | null {
  return props.notices.length === 0 ? null : <Dock {...props} />;
}

function Dock({ notices, open, onOpen, focusHome }: NoticeDockProps): JSX.Element {
  const dock = useRef<HTMLElement>(null);
  useFocusLeaves(dock, focusHome);
  // El botón que se pulsa suele irse con lo que hace: el foco se queda aquí.
  const run = (action: () => void) => () => {
    dock.current?.focus();
    action();
  };

  return (
    <section
      ref={dock}
      className={open ? styles.dock : styles.folded}
      aria-label="Actividad"
      tabIndex={-1}
    >
      {open ? (
        <>
          <h2 className={styles.heading}>
            Actividad <span className={styles.count}>{notices.length}</span>
          </h2>
          {notices.map((notice) => (
            <NoticeCard key={notice.id} notice={notice} dock={dock} run={run} />
          ))}
        </>
      ) : (
        <button type="button" className={styles.unfold} onClick={run(onOpen)}>
          {notices.some(({ mark }) => mark === 'busy') ? <BusyMark /> : <NewsMark />}
          {countNotices(notices.length)}
        </button>
      )}
    </section>
  );
}

/** Si `from` se quita con el foco dentro, el foco pasa a `to` en vez de perderse. */
function useFocusLeaves(from: RefObject<HTMLElement>, to: RefObject<HTMLElement>): void {
  useLayoutEffect(() => {
    const el = from.current;
    // Esto corre justo antes de quitarlo de la página, con el foco aún dentro.
    return () => {
      if (el?.contains(document.activeElement) === true) focusOn(to);
    };
  }, [from, to]);
}

/** Lo que haya ahí en este momento, no lo que había al montar. */
function focusOn(ref: RefObject<HTMLElement>): void {
  ref.current?.focus();
}

function NoticeCard({
  notice: { id, mark, title, text, step, detail, code, actions },
  dock,
  run,
}: {
  notice: DockNotice;
  dock: RefObject<HTMLElement>;
  run: (action: () => void) => () => void;
}): JSX.Element {
  const card = useRef<HTMLElement>(null);
  useFocusLeaves(card, dock);
  const titleId = `notice-${id}`;
  return (
    <article ref={card} className={styles.card} data-tone={mark} aria-labelledby={titleId}>
      <h3 className={styles.title} id={titleId}>
        <Mark mark={mark} />
        {title}
      </h3>
      <p className={styles.text}>{text}</p>
      {step !== undefined && (
        <>
          <div className={styles.steps} aria-hidden="true">
            {Array.from({ length: SELF_DEV_STEPS }, (_, i) => (
              <span key={i} data-step={stepState(i + 1, step.current)} />
            ))}
          </div>
          <p className={styles.step}>{describeStep(step)}</p>
        </>
      )}
      {detail !== undefined && <p className={styles.detail}>{detail}</p>}
      {code !== undefined && <code className={styles.code}>{code}</code>}
      {actions.length > 0 && (
        <div className={styles.actions}>
          {actions.map((action) => (
            <ActionControl key={action.label} action={action} about={titleId} run={run} />
          ))}
        </div>
      )}
    </article>
  );
}

function ActionControl({
  action,
  about,
  run,
}: {
  action: DockAction;
  /** El título de su aviso: «Luego» puede estar en dos. */
  about: string;
  run: (action: () => void) => () => void;
}): JSX.Element {
  switch (action.kind) {
    case 'copy':
      return (
        <CopyButton
          text={action.text}
          label={action.label}
          className={styles.button}
          describedBy={about}
        />
      );
    case 'link':
      return (
        <a
          className={styles.button}
          href={action.href}
          target="_blank"
          rel="noreferrer"
          aria-describedby={about}
        >
          {action.label}
        </a>
      );
    case 'do':
      return (
        <button
          type="button"
          className={action.primary === true ? styles.primary : styles.button}
          aria-describedby={about}
          onClick={run(action.onClick)}
        >
          {action.label}
        </button>
      );
  }
}

function Mark({ mark }: { mark: DockNotice['mark'] }): JSX.Element {
  if (mark === 'busy') return <BusyMark />;
  return mark === 'news' ? <NewsMark /> : <StatusMark state={mark} />;
}

function stepState(step: number, current: number): 'done' | 'now' | 'next' {
  if (step === current) return 'now';
  return step < current ? 'done' : 'next';
}

function describeStep({ current, label }: NonNullable<DockNotice['step']>): string {
  return `Paso ${String(current)} de ${String(SELF_DEV_STEPS)} · ${label}`;
}

/** Lo que oye un lector de pantalla cuando llega un aviso o cambia. */
export function DockAnnouncer({ notices }: { notices: readonly DockNotice[] }): JSX.Element {
  return (
    <div className={styles.announcer} aria-live="polite" data-dock-announcer>
      {notices.map(({ id, title, text, step, detail = '' }) => (
        <p key={id}>
          {[`${title}.`, text, step === undefined ? detail : describeStep(step)].join(' ').trim()}
        </p>
      ))}
    </div>
  );
}
