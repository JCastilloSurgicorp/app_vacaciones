import { environment } from '../../../environments/environment';

/**
 * Convierte una URL absoluta de la API (enlaces y paginación de DRF) en una ruta del mismo
 * origen bajo environment.apiUrl.
 *
 * La API ya devuelve los enlaces con su prefijo público (p. ej. https://dev.appsurgicorperu.com/cloud/users/5/);
 * si la ruta ya empieza por apiUrl no se vuelve a anteponer, para no generar /cloud/cloud/...
 */
export function aRutaApi(url: string): string {
    const ruta = url.replace(/^https?:\/\/[^\/]+/, '');
    const base = environment.apiUrl;
    if (!base || ruta === base || ruta.startsWith(base + '/')) {
        return ruta;
    }
    return base + ruta;
}
