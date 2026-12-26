/**
 * App — layout final del cliente desktop.
 *
 * `BusProvider` envuelve todo; dentro, `ConnectionProvider` expone el estado
 * de conexión del transport (P-07a) y `CompanionProvider` monta el state
 * del companion **una sola vez**, por encima del switch de pantallas, y
 * `AudioProvider` el reproductor TTS (fuera del `ErrorBoundary`: un fallo de
 * render no corta la voz, y esta no se corta al cambiar de pantalla). Eso
 * es clave: el historial de chat y la suscripción a `memory:snapshot` viven
 * en el provider, no en `ConversationScreen`, así que la conversación
 * **sobrevive a los cambios de pantalla** (antes se perdía al navegar —
 * ver `state/companion-context.tsx`). El `Sidebar` elige entre los tres
 * destinos (Conversación, Shiro y Sistema) y el `Header` es común a todos.
 * Solo se renderiza el destino activo.
 *
 * El `bus` se inyecta desde `main.tsx` (producción) con
 * `WebSocketTransport` al server. Si se omite (tests, demos), el
 * `BusProvider` cae al default `InProcessTransport`.
 */

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { EventMap, IEventBus } from '@proyecto-shiro/core';
import { BusProvider } from './bus-context';
import { ConnectionProvider, type ConnectionSource } from './connection/connection-context';
import { ConnectionBanner } from './connection/ConnectionBanner';
import { useWakeUp } from './health/use-wake-up';
import { CompanionProvider } from './state/companion-context';
import { useCompanion } from './state/use-companion';
import { usePresenceReporter } from './state/use-presence-reporter';
import { SystemNotices } from './notices/SystemNotices';
import { AudioProvider } from './audio/audio-context';
import { ErrorBoundary } from './components/ErrorBoundary';
import { readFlag, writeFlag } from './layout/stored-flag';
import { Sidebar, Header, type ScreenId, type ShiroTabId, type SystemTabId } from './layout';
import { ConversationScreen, ShiroScreen, SystemScreen } from './screens';
import { countNotices } from './screens/Conversation/count-notices';
import { draftScope, isDrafting, NO_DRAFTS, type Drafts } from './screens/Conversation/drafts';
import { DockAnnouncer } from './screens/Conversation/NoticeDock';
import { useDockNotices } from './screens/Conversation/useDockNotices';
import { ToolApprovalModal } from './components/ToolApproval';
import { ActivityChip } from './components/Activity';
import { UsageChip } from './components/Usage';
import styles from './App.module.css';

export interface AppProps {
  /** Bus de producción inyectado desde `main.tsx`. Omitir en tests. */
  bus?: IEventBus<EventMap>;
  /** Transport observable del bus de producción. Omitir => siempre conectado. */
  connection?: ConnectionSource;
  /** URL del bus de producción: de ella sale el servidor del audio. Omitir => el local. */
  hostUrl?: string;
}

export function App({ bus, connection, hostUrl }: AppProps = {}): JSX.Element {
  return (
    <BusProvider bus={bus}>
      <ConnectionProvider source={connection}>
        <CompanionProvider>
          {/* Red de seguridad: si algo en el árbol lanza al renderizar, antes
            se llevaba TODA la app a blanco. Ahora el boundary muestra el
            error (diagnosticable) en vez de una pantalla muerta. El Avatar
            tiene además su propio boundary que cae al Orbe sin molestar. */}
          <AudioProvider hostUrl={hostUrl}>
            <AppSession />
          </AudioProvider>
        </CompanionProvider>
      </ConnectionProvider>
    </BusProvider>
  );
}

/**
 * Lo que dura toda la sesión de la app, por encima del límite de errores de
 * la interfaz: el informe de presencia (ADR 0036, §4), al que la pantalla de
 * conversación le dice si hay un mensaje a medias, y los avisos que el
 * servidor pide sacar como notificación del sistema (nota de SE-2). Estos van
 * en un componente aparte para que el estado de la conversación, que leen,
 * no repinte toda la app con cada cambio.
 */
function AppSession(): JSX.Element {
  const [composing, setComposing] = useState(false);
  usePresenceReporter(composing);

  return (
    <>
      <SystemNotices />
      <ErrorBoundary fallback={(error) => <AppCrashFallback error={error} />}>
        <AppShell onComposingChange={setComposing} />
      </ErrorBoundary>
    </>
  );
}

/**
 * Mientras se mira otra pantalla, el mensaje a medias sigue contando: el del
 * modo puesto, que se cambia justo desde ahí (Sistema).
 */
function AwayDraft({
  drafts,
  onChange,
}: {
  drafts: MutableRefObject<Drafts>;
  onChange: (composing: boolean) => void;
}): null {
  const [state] = useCompanion();
  const scope = draftScope(state);
  useEffect(() => {
    onChange(isDrafting(drafts.current, scope));
  }, [drafts, onChange, scope]);
  return null;
}

/** Fallback de último recurso cuando algo del árbol crashea al renderizar. */
function AppCrashFallback({ error }: { error: Error }): JSX.Element {
  return (
    <div
      role="alert"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        height: '100vh',
        padding: 24,
        textAlign: 'center',
        fontFamily: 'system-ui, sans-serif',
      }}
    >
      <h1 style={{ margin: 0, fontSize: 20 }}>Algo se rompió en la interfaz</h1>
      <p style={{ margin: 0, opacity: 0.7, maxWidth: 480 }}>
        Shiro encontró un error inesperado al renderizar. El detalle de abajo ayuda a
        diagnosticarlo.
      </p>
      <pre
        style={{
          maxWidth: 560,
          overflow: 'auto',
          padding: 12,
          borderRadius: 'var(--radius-sm)',
          background: 'rgba(0,0,0,0.06)',
          fontSize: 12,
        }}
      >
        {error.message}
      </pre>
      <button
        type="button"
        onClick={() => {
          window.location.reload();
        }}
        style={{ padding: '8px 16px', borderRadius: 'var(--radius-sm)', cursor: 'pointer' }}
      >
        Recargar
      </button>
    </div>
  );
}

/**
 * Shell de UI: vive dentro de `CompanionProvider`, mantiene el destino activo
 * y el apartado abierto en cada uno, y renderiza el layout. Estado puramente de UI — el state
 * del companion lo lee cada pantalla con `useCompanion()`.
 */
function AppShell({
  onComposingChange,
}: {
  onComposingChange: (value: boolean) => void;
}): JSX.Element {
  const [screen, setScreen] = useState<ScreenId>('chat');
  const [shiroTab, setShiroTab] = useState<ShiroTabId>('profile');
  const [systemTab, setSystemTab] = useState<SystemTabId>('status');
  const [menuHidden, setMenuHidden] = useState(() => readFlag('menu-hidden', false));
  // Lo que hay a medio escribir sobrevive al cambio de pantalla, no a cerrar la
  // app: puede ser privado, así que no va al disco.
  const savedDrafts = useRef(NO_DRAFTS);
  const wakeUp = useWakeUp();
  const notices = useDockNotices(wakeUp.health);

  function toggleMenu(): void {
    writeFlag('menu-hidden', !menuHidden);
    setMenuHidden(!menuHidden);
  }

  return (
    <div className={menuHidden ? `${styles.app} ${styles.menuHidden}` : styles.app}>
      {/* Los avisos (self-dev, versión nueva y copia) van al pie del hilo. */}
      <DockAnnouncer notices={notices} />
      {/* La conexión no es uno de ellos (P-07a): en Conversación la dice el
          escenario y, hasta que llegue el chip de estado, flota en las demás. */}
      <ConnectionBanner hidden={screen === 'chat'} />
      {/* Modal de aprobación de tools agénticas confirm (ADR 0022 §4).
          Invisible salvo cuando Shiro pide permiso para una acción. */}
      <ToolApprovalModal />
      <Sidebar
        active={screen}
        onChange={setScreen}
        hidden={menuHidden}
        onToggle={toggleMenu}
        notices={notices.length === 0 ? undefined : countNotices(notices.length)}
      />
      <main className={styles.main}>
        <Header screen={screen}>
          <ActivityChip />
          <UsageChip />
        </Header>
        <div className={styles.content}>
          {screen === 'chat' && (
            <ConversationScreen
              onComposingChange={onComposingChange}
              wakeUp={wakeUp}
              onOpenSystem={() => {
                setSystemTab('status');
                setScreen('system');
              }}
              onCheckKey={() => {
                setSystemTab('keys');
                setScreen('system');
              }}
              savedDrafts={savedDrafts}
              notices={notices}
            />
          )}
          {screen !== 'chat' && <AwayDraft drafts={savedDrafts} onChange={onComposingChange} />}
          {screen === 'shiro' && <ShiroScreen tab={shiroTab} onTabChange={setShiroTab} />}
          {screen === 'system' && <SystemScreen tab={systemTab} onTabChange={setSystemTab} />}
        </div>
      </main>
    </div>
  );
}
