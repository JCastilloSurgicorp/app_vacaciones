/**
 * Avisos de conflicto de fechas guardados en `obs` como "System Message: ... al AAAA-MM-DD.".
 * El servidor aplica la misma regla (Vacaciones/domain/avisos.py): no se pueden borrar ni modificar.
 *
 * Un aviso termina en el punto que sigue a la fecha final; si no tiene ese formato, en el primer punto.
 */
const AVISO = /System Message:(?:(?:(?!System Message:)[^\n])*?\bal \d{4}-\d{2}-\d{2}\.|[^.\n]*\.?)/gi;

/** Separa las observaciones en los avisos del sistema y el comentario editable. */
export function separarObservaciones(obs: string | null | undefined): { avisos: string[]; comentario: string } {
    const texto = obs || '';
    const avisos = (texto.match(AVISO) || []).map(a => a.trim());
    if (avisos.length === 0) return { avisos, comentario: texto };

    // Al quitar los avisos quedan sus separadores "|" sueltos
    const comentario = texto.replace(AVISO, '\u0000')
        .replace(/\u0000(?:\s*\|\s*\u0000)*/g, '\u0000')
        .split('\u0000')
        .map(parte => parte.trim())
        .filter(parte => parte !== '')
        .join('\n');
    return { avisos, comentario };
}

/** Une los avisos con el comentario del jefe o gerente, que va después. */
export function unirObservaciones(avisos: string[], comentario: string): string {
    return [avisos.join(' | '), comentario].filter(parte => parte.trim() !== '').join('\n');
}
