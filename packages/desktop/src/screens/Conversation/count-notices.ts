/** «1 aviso», «3 avisos»: lo dicen el historial plegado y la barra lateral. */
export function countNotices(count: number): string {
  return count === 1 ? '1 aviso' : `${String(count)} avisos`;
}
