/**
 * ShiroScreen — el destino «Shiro»: quién es y cómo se la ve (RD-2).
 *
 * Reúne lo que eran las pantallas Personaje y Avatar. Voz y oído, memoria y
 * la ficha leída del servidor llegan con RD-8.
 */

import { SHIRO_TABS, TabbedPage, type ShiroTabId } from '../../layout';
import { AppearanceTab } from './AppearanceTab';
import { ProfileTab } from './ProfileTab';

export interface ShiroScreenProps {
  tab: ShiroTabId;
  onTabChange: (next: ShiroTabId) => void;
}

export function ShiroScreen({ tab, onTabChange }: ShiroScreenProps): JSX.Element {
  return (
    <TabbedPage label="Apartados de Shiro" tabs={SHIRO_TABS} active={tab} onChange={onTabChange}>
      {tab === 'profile' ? <ProfileTab /> : <AppearanceTab />}
    </TabbedPage>
  );
}
