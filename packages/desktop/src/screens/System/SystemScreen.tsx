/**
 * SystemScreen — el destino «Sistema»: cómo va todo por debajo (RD-2).
 *
 * Reúne lo que eran las pantallas Setup y Módulos, en tres apartados: el
 * estado de los servicios, las claves, y los módulos y ajustes. La
 * comprobación de salud y el guardado de claves se montan aquí y no en su
 * apartado: cambiar de uno a otro no los reinicia.
 */

import { useBus } from '../../use-bus';
import { useConnectionState } from '../../connection/use-connection';
import { useDisconnectedFor } from '../../connection/use-disconnected-for';
import { useSystemHealth } from '../../health/useSystemHealth';
import { useSecretsSave } from '../../health/useSecretsSave';
import { SYSTEM_TABS, TabLead, TabbedPage, type SystemTabId } from '../../layout';
import { useCompanion } from '../../state/use-companion';
import { ActivitySection } from './ActivitySection';
import { InitiativeSection } from './InitiativeSection';
import { KeysSection } from './KeysSection';
import { LiveSection } from './LiveSection';
import { MemorySection } from './MemorySection';
import { ModulesSection } from './ModulesSection';
import { NotesSection } from './NotesSection';
import { NoticesSection } from './NoticesSection';
import { SensesSection } from './SensesSection';
import { ServicesSection } from './ServicesSection';
import { ShortcutsSection } from './ShortcutsSection';
import { useKeyDrafts } from './use-key-drafts';
import styles from './SystemScreen.module.css';

const LEAD: Record<SystemTabId, string> = {
  status:
    'Lo que necesito para pensar, oírte y recordar. Si algo falta te digo con qué comando levantarlo; mientras tanto sigo con lo que haya.',
  keys: 'Las claves de los servicios de fuera. Sin ellas sigo aquí, pero con menos.',
  settings: 'Cómo me comporto contigo y de qué estoy hecha.',
};

export interface SystemScreenProps {
  tab: SystemTabId;
  onTabChange: (next: SystemTabId) => void;
}

export function SystemScreen({ tab, onTabChange }: SystemScreenProps): JSX.Element {
  const bus = useBus();
  const [{ activity, initiative, live, notes, senses }] = useCompanion();
  const connected = useConnectionState() === 'open';
  // La tarjeta por «sin conexión» espera la misma gracia que el banner.
  const disconnectedAWhile = useDisconnectedFor();
  const { report, checking, timedOut, refresh } = useSystemHealth({ bus });
  const secrets = useSecretsSave(bus, connected);
  const keyDrafts = useKeyDrafts(secrets);
  // Sin reporte y sin respuesta del core-host: no hay nada que mostrar salvo el aviso.
  const unreachable = report === null && (timedOut || disconnectedAWhile);
  const isPublic = activity?.scope === 'public';

  return (
    <TabbedPage label="Apartados de Sistema" tabs={SYSTEM_TABS} active={tab} onChange={onTabChange}>
      <TabLead>{LEAD[tab]}</TabLead>

      {(timedOut || disconnectedAWhile) && (
        <div className={styles.section} role="alert">
          <h2 className={styles.sectionTitle}>El core-host no responde</h2>
          <p className={styles.degraded}>
            Shiro no consigue hablar con su servidor local, así que no se puede comprobar nada ni
            guardar keys. Reinicia el core-host (o la app) y pulsa «rechequear» en Estado.
          </p>
        </div>
      )}

      {tab === 'status' && (
        <ServicesSection
          report={report}
          checking={checking}
          unreachable={unreachable}
          refresh={refresh}
        />
      )}
      {tab === 'keys' && (
        <KeysSection
          report={report}
          checking={checking}
          unreachable={unreachable}
          secrets={secrets}
          keyDrafts={keyDrafts}
        />
      )}
      {tab === 'settings' && (
        <>
          <ActivitySection bus={bus} connected={connected} activity={activity} />
          <InitiativeSection bus={bus} connected={connected} initiative={initiative} />
          <NoticesSection hidden={isPublic} />
          <NotesSection bus={bus} connected={connected} notes={notes} hidden={isPublic} />
          <SensesSection connected={connected} senses={senses} hidden={isPublic} />
          <LiveSection connected={connected} live={live} senses={senses} isPublic={isPublic} />
          <MemorySection bus={bus} connected={connected} />
          <ModulesSection />
          <ShortcutsSection />
        </>
      )}
    </TabbedPage>
  );
}
