/**
 * ChatPanel — el hilo de la conversación, a la derecha y plegable.
 *
 * Qué filas tiene lo decide `thread-view.ts`. Se abre por el último mensaje y
 * sigue a los nuevos, salvo que se haya subido a leer: entonces dice cuántos
 * hay y lleva abajo. Al pie, la zona de actividad (`NoticeDock`).
 */

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { threadItems, type ThreadInput, type ThreadItem } from './thread-view';
import type { DockNotice } from './dock-notices';
import { NoticeDock } from './NoticeDock';
import { ThreadMessage } from './ThreadMessage';
import { ActionRow, FailureRow, VoiceCutRow, type ThreadActions } from './ThreadRows';
import { useToday } from './use-today';
import styles from './ChatPanel.module.css';

export interface ChatPanelProps extends Omit<ThreadInput, 'today'> {
  open: boolean;
  onToggle: () => void;
  actions: ThreadActions;
  /** Los avisos de la zona de actividad. */
  notices?: readonly DockNotice[] | undefined;
}

const NO_NOTICES: readonly DockNotice[] = [];

/** A cuánto del final se sigue contando como estar abajo. */
const NEAR_END_PX = 40;

/** Memorizado: la pantalla se repinta con cada tecla que se escribe en el campo. */
export const ChatPanel = memo(function ChatPanel({
  history,
  pendingTurnIds,
  subtitle,
  open,
  onToggle,
  actions,
  notices = NO_NOTICES,
}: ChatPanelProps): JSX.Element {
  const today = useToday();
  const items = useMemo(
    () => threadItems({ history, pendingTurnIds, subtitle, today }),
    [history, pendingTurnIds, subtitle, today],
  );

  const thread = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const seen = useRef(0);
  // Dónde estaba la última vez que se miró, para saber si se ha subido.
  const lastTop = useRef(0);
  const toggle = useRef<HTMLButtonElement>(null);
  // Cuántos mensajes había al subir a leer. `null` estando abajo.
  const [leftAt, setLeftAt] = useState<number | null>(null);

  function follow(): void {
    if (thread.current === null) return;
    thread.current.scrollTop = thread.current.scrollHeight;
    lastTop.current = thread.current.scrollTop;
  }

  /** ¿Se ve ya el final? Entonces se vuelve a seguir a lo nuevo. */
  function look(el: HTMLElement): void {
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END_PX;
    setLeftAt((before) => (atEnd.current ? null : (before ?? seen.current)));
  }

  useLayoutEffect(() => {
    // Al abrirlo, con la lista vacía y al mandar un mensaje se va al final aunque
    // se hubiera subido. Que el servidor acepte el mensaje también cambia la
    // lista, pero no la alarga: eso no mueve a quien está leyendo.
    const sent = history.length > seen.current && history.at(-1)?.role === 'user';
    if (!open || history.length === 0 || sent) atEnd.current = true;
    seen.current = history.length;
    if (!atEnd.current) return;
    follow();
    setLeftAt(null);
  }, [history, items, open]);

  // Si el panel encoge, o el texto crece al cargar su letra, el navegador
  // conserva la posición y el último mensaje se queda por debajo del borde. Si
  // crece mientras se lee más arriba, puede que el final ya se vea.
  useEffect(() => {
    if (thread.current === null || content.current === null) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) follow();
      else if (thread.current !== null) look(thread.current);
    });
    observer.observe(thread.current);
    observer.observe(content.current);
    return () => {
      observer.disconnect();
    };
  }, [open]);

  const fresh =
    leftAt === null ? 0 : history.slice(leftAt).filter(({ role }) => role === 'shiro').length;

  return (
    <aside
      className={`${styles.panel} ${open ? styles.open : styles.closed}`}
      aria-label="Historial"
    >
      <button
        ref={toggle}
        type="button"
        className={styles.toggle}
        onClick={onToggle}
        aria-expanded={open}
      >
        {open ? 'Cerrar chat' : 'Abrir chat'}
        <span className={styles.count}>{history.length}</span>
      </button>
      {open && (
        <div className={styles.thread}>
          {/* Lo nuevo lo lee el escenario, que está siempre a la vista: si lo
              anunciara también el hilo, se oiría dos veces. */}
          <div
            ref={thread}
            className={styles.scroll}
            role="log"
            aria-label="Mensajes"
            aria-live="off"
            tabIndex={0}
            onScroll={({ currentTarget: el }) => {
              const movedUp = el.scrollTop < lastTop.current;
              lastTop.current = el.scrollTop;
              // Este aviso llega tarde: si se estaba abajo y no se ha subido, lo
              // que cambió fue algún alto, y el observador vuelve a bajar.
              if (atEnd.current && !movedUp) return;
              look(el);
            }}
          >
            <div ref={content}>
              {history.length === 0 ? (
                <p className={styles.empty}>Lo que digamos se queda aquí y en mi memoria.</p>
              ) : (
                <ol className={styles.list}>
                  {items.map((item) => (
                    <Row key={item.key} item={item} actions={actions} />
                  ))}
                </ol>
              )}
            </div>
          </div>
          {leftAt !== null && (
            <button
              type="button"
              className={styles.jump}
              onClick={() => {
                atEnd.current = true;
                follow();
                setLeftAt(null);
                thread.current?.focus();
              }}
            >
              {describeFresh(fresh)}
            </button>
          )}
        </div>
      )}
      <NoticeDock notices={notices} open={open} onOpen={onToggle} focusHome={toggle} />
    </aside>
  );
});

function describeFresh(count: number): string {
  if (count === 0) return 'Ir al último';
  return count === 1 ? '1 mensaje nuevo' : `${String(count)} mensajes nuevos`;
}

function Row({ item, actions }: { item: ThreadItem; actions: ThreadActions }): JSX.Element {
  switch (item.kind) {
    case 'day':
      return <li className={styles.day}>{item.label}</li>;
    case 'message':
      return <ThreadMessage message={item.message} sounding={item.sounding} actions={actions} />;
    case 'action':
      return (
        <li>
          <ActionRow action={item.action} />
        </li>
      );
    case 'failure':
      return (
        <li>
          <FailureRow item={item} actions={actions} />
        </li>
      );
    case 'voice-cut':
      return (
        <li>
          <VoiceCutRow item={item} actions={actions} />
        </li>
      );
  }
}
