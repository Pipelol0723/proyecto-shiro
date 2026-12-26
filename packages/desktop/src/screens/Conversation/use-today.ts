/** El día de hoy, `AAAA-MM-DD`; cambia solo a medianoche. */

import { useEffect, useState } from 'react';
import { localDay } from '@proyecto-shiro/core';

export function useToday(): string {
  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => {
    // Un segundo de margen: un temporizador que se adelanta vería aún el día viejo.
    const midnight = new Date().setHours(24, 0, 1, 0);
    const timer = setTimeout(() => {
      setToday(localDay(new Date()));
    }, midnight - Date.now());
    return () => {
      clearTimeout(timer);
    };
  }, [today]);
  return today;
}
