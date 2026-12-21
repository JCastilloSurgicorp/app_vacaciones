// Configuración de entorno de producción
export const environment = {
    produccion: true,
    // API del droplet (Supabase) en el mismo origen: el Worker manda /cloud/ a bk.appsurgicorperu.com
    apiUrl: '/cloud',
    baseHref: '/app_vacaciones/'
};
