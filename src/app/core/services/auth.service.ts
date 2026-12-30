import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { BehaviorSubject, Observable, of, tap, catchError, throwError, switchMap, map } from 'rxjs';
import { environment } from '../../../environments/environment';
import { RespuestaToken, SesionUsuario, Usuario } from '../models/usuario.model';

// Grupos con permisos de aprobación de vacaciones
const GRUPOS_APROBADORES = ['Jefes', 'Gerentes', 'Administradores', 'jefes', 'gerentes', 'administradores'];

@Injectable({
    providedIn: 'root'
})
export class AuthService {
    private readonly CLAVE_SESION = 'vacaciones_sesion';
    // Sesión de Atenciones: está en el mismo dominio (appsurgicorperu.com) y usa el mismo login del droplet
    private readonly CLAVE_REFRESH_ATENCIONES = 'atenciones.refresh';
    // Tras cerrar sesión a mano no se vuelve a entrar sola con la sesión de Atenciones (solo en esta pestaña)
    private readonly CLAVE_SIN_SESION_COMPARTIDA = 'vacaciones_sin_sesion_compartida';
    private readonly URL_TOKEN = `${environment.apiUrl}/api/token/?format=json`;
    private readonly URL_REFRESH = `${environment.apiUrl}/api/token/refresh/?format=json`;
    private readonly URL_USUARIOS = `${environment.apiUrl}/users/?format=json`;

    // Observable para que los componentes reaccionen a cambios de sesión
    private sesionSubject = new BehaviorSubject<SesionUsuario | null>(this.cargarSesion());
    public sesion$ = this.sesionSubject.asObservable();

    constructor(private http: HttpClient, private router: Router) { }

    // Inicia sesión con usuario y contraseña
    iniciarSesion(username: string, password: string): Observable<any> {
        console.log('Iniciando sesión para:', username);
        return this.http.post<RespuestaToken>(this.URL_TOKEN, { username, password }).pipe(
            switchMap((resp: RespuestaToken) => {
                console.log('Token obtenido con éxito. Buscando datos del usuario con filtro de servidor...');
                // Buscamos directamente al usuario por su username para eficiencia
                const urlFiltrada = `${this.URL_USUARIOS}&username=${encodeURIComponent(username)}`;

                return this.http.get<any>(urlFiltrada, {
                    headers: { Authorization: `Bearer ${resp.access}` }
                }).pipe(
                    tap((respUsuarios: any) => {
                        // DRF puede devolver un array o un objeto paginado { results: [] }
                        const usuarios: Usuario[] = Array.isArray(respUsuarios) ? respUsuarios : (respUsuarios.results || []);

                        // Buscamos en los resultados (debería haber solo uno o pocos)
                        const usuarioActual = usuarios.find(u =>
                            u.username.toLowerCase() === username.toLowerCase() ||
                            u.email.toLowerCase() === username.toLowerCase()
                        );

                        if (!usuarioActual) {
                            console.error('Usuario no encontrado tras filtrar por username:', username);
                            throw new Error(`El usuario '${username}' no está registrado en el sistema de personal.`);
                        }

                        console.log('Usuario encontrado y verificado:', usuarioActual.username);
                        const sesion: SesionUsuario = {
                            token: resp.access,
                            refresh: resp.refresh,
                            usuario: usuarioActual
                        };
                        this.guardarSesion(sesion);
                    })
                );
            }),
            catchError(err => {
                console.error('Error en autenticación:', err);
                let mensaje = 'Error de conexión con el servidor.';

                if (err.status === 401) {
                    mensaje = 'Credenciales incorrectas.';
                } else if (err.status === 403) {
                    mensaje = 'No tienes permiso para acceder a esta aplicación.';
                } else if (err.error?.detail) {
                    mensaje = err.error.detail;
                } else if (err.message) {
                    mensaje = err.message;
                } else if (typeof err === 'string') {
                    mensaje = err;
                }

                return throwError(() => new Error(mensaje));
            })
        );
    }

    /**
     * Entra con la sesión que ya tiene Atenciones en este navegador, para no pedir el login otra vez
     * al abrir Vacaciones desde su pestaña. Usa el refresh token de Atenciones (el servidor no lo rota,
     * así que Atenciones sigue con su sesión). Devuelve false si no hay sesión o no es válida.
     */
    sesionDesdeAtenciones(): Observable<boolean> {
        const refresh = localStorage.getItem(this.CLAVE_REFRESH_ATENCIONES);
        if (!refresh || sessionStorage.getItem(this.CLAVE_SIN_SESION_COMPARTIDA)) return of(false);
        return this.http.post<{ access: string }>(this.URL_REFRESH, { refresh }).pipe(
            switchMap((resp) => {
                const usuarioId = idUsuarioDelToken(resp.access);
                if (usuarioId === null) return of(false);
                return this.http.get<Usuario>(`${environment.apiUrl}/users/${usuarioId}/?format=json`, {
                    headers: { Authorization: `Bearer ${resp.access}` }
                }).pipe(
                    map((usuario) => {
                        this.guardarSesion({ token: resp.access, refresh, usuario });
                        return true;
                    })
                );
            }),
            catchError(() => of(false))
        );
    }

    /**
     * Al abrir el app vuelve a pedir los datos del usuario, para que los cambios del admin (áreas a cargo,
     * puesto, etc.) se apliquen sin cerrar sesión. Solo hace esperar al app si la sesión guardada es anterior
     * al campo de áreas a cargo, y como máximo 5 segundos.
     */
    async actualizarUsuarioAlIniciar(): Promise<void> {
        const usuario = this.usuarioActual;
        if (!usuario?.id) return;
        const peticion = new Promise<void>((listo) => {
            this.http.get<Usuario>(`${environment.apiUrl}/users/${usuario.id}/?format=json`).subscribe({
                next: (actualizado) => {
                    const sesion = this.sesionSubject.value;
                    if (sesion?.usuario.id === actualizado.id) this.guardarSesion({ ...sesion, usuario: actualizado });
                    listo();
                },
                error: () => listo() // Se sigue con los datos guardados; si la sesión venció, lo maneja el interceptor
            });
        });
        if (usuario.areas_a_cargo) return;
        await Promise.race([peticion, new Promise<void>((listo) => setTimeout(listo, 5000))]);
    }

    // Cierra la sesión y redirige al login
    cerrarSesion(): void {
        sessionStorage.setItem(this.CLAVE_SIN_SESION_COMPARTIDA, '1');
        localStorage.removeItem(this.CLAVE_SESION);
        this.sesionSubject.next(null);
        this.router.navigate(['/login']);
    }

    // Verifica si el usuario está autenticado
    get estaAutenticado(): boolean {
        return this.sesionSubject.value !== null;
    }

    // Obtiene el usuario actual de la sesión
    get usuarioActual(): Usuario | null {
        return this.sesionSubject.value?.usuario ?? null;
    }

    // Obtiene el token de acceso actual
    get tokenAcceso(): string | null {
        return this.sesionSubject.value?.token ?? null;
    }

    // Obtiene el nombre completo del usuario actual
    get nombreCompleto(): string {
        const u = this.usuarioActual;
        if (!u) return '';
        return `${u.first_name} ${u.last_name}`.trim() || u.username;
    }

    // Verifica si el usuario pertenece al área de Recursos Humanos
    get esRecursosHumanos(): boolean {
        const u = this.usuarioActual;
        if (!u) return false;
        return (u.area_id?.nombre || '').toLowerCase() === 'recursos humanos';
    }

    // Verifica si el usuario es jefe del área de Recursos Humanos (tiene visibilidad Y permisos de aprobación)
    get esJefeRecursosHumanos(): boolean {
        const u = this.usuarioActual;
        if (!u) return false;
        if (!this.esRecursosHumanos) return false;
        const puesto = (u.puesto_id?.nombre || '').toLowerCase();
        return puesto.includes('jefe') || puesto.includes('gerente');
    }

    // Verifica si el usuario tiene rol de aprobador (jefe/gerente/supervisor)
    get esAprobador(): boolean {
        const u = this.usuarioActual;
        if (!u) return false;

        // Solo el jefe de RRHH puede aprobar, no todo el personal de RRHH
        if (this.esJefeRecursosHumanos) return true;

        const grupos = u.groups ?? [];
        const tieneGrupo = grupos.some(g => GRUPOS_APROBADORES.includes(g));

        const puesto = (u.puesto_id?.nombre || '').toLowerCase();
        const tienePuesto = puesto.includes('jefe') || puesto.includes('gerente') || puesto.includes('supervisor');

        return tieneGrupo || tienePuesto;
    }

    // Alias para esAprobador usado en el formulario de nueva solicitud
    get esJefeOGerente(): boolean {
        return this.esAprobador;
    }

    // Verifica específicamente si el usuario tiene rol de Gerente
    get esGerente(): boolean {
        const u = this.usuarioActual;
        if (!u) return false;
        if (this.esJefeRecursosHumanos) return true;
        const puesto = (u.area_puesto?.puesto_nombre || u.puesto_id?.nombre || '').toLowerCase();
        return puesto.includes('gerente') || (u.groups ?? []).some(g => g.toLowerCase() === 'gerentes');
    }

    // Verifica si el usuario es el Gerente de Operaciones (gerente del área Operaciones)
    get esGerenteOperaciones(): boolean {
        const u = this.usuarioActual;
        if (!u) return false;
        const area = (u.area_id?.nombre || u.area || '').toLowerCase().trim();
        const puesto = (u.area_puesto?.puesto_nombre || u.puesto_id?.nombre || '').toLowerCase();
        return area === 'operaciones' && puesto.includes('gerente');
    }

    // Verifica si el usuario es Gerente General (gerente del área Gerencia)
    get esGerenteGeneral(): boolean {
        const u = this.usuarioActual;
        if (!u) return false;
        const area = (u.area_id?.nombre || '').toLowerCase().trim();
        const puesto = (u.area_puesto?.puesto_nombre || u.puesto_id?.nombre || '').toLowerCase();
        return (area === 'gerencia' || area === 'gerencia general') && puesto.includes('gerente');
    }

    // Áreas que dirige además de la suya; se asignan en el admin (campo "Áreas a cargo")
    private get areasACargo(): string[] {
        return (this.usuarioActual?.areas_a_cargo ?? []).map(a => (a.nombre || '').trim()).filter(Boolean);
    }

    // Verifica si el usuario es el jefe de Distribución y Atenciones (tiene las dos áreas a cargo)
    get esJefeDistribucionAtenciones(): boolean {
        const areas = this.areasACargo.map(a => a.toLowerCase());
        return areas.includes('distribución') && areas.includes('atenciones');
    }

    // Retorna los nombres de las áreas que el usuario puede ver: la suya y las que tiene a cargo.
    // ['*'] significa todas (Recursos Humanos).
    getAreasVisibles(): string[] {
        const u = this.usuarioActual;
        if (!u) return [];

        if (this.esRecursosHumanos) {
            return ['*'];
        }

        const areaUser = (u.area_id?.nombre || '').trim();
        return [...new Set([areaUser, ...this.areasACargo])].filter(Boolean);
    }

    // Verifica si el usuario puede ver al personal de un área
    puedeVerArea(areaNombre: string | null | undefined): boolean {
        const area = (areaNombre || '').trim().toLowerCase();
        return this.getAreasVisibles().some(a => a === '*' || a.toLowerCase() === area);
    }

    // Retorna la lista de nombres de áreas que el usuario tiene permiso para visualizar exclusivamente en el Calendario
    getAreasVisiblesCalendario(): string[] {
        const u = this.usuarioActual;
        if (!u) return [];

        // Personal de Recursos Humanos: acceso a todo el personal
        if (this.esRecursosHumanos) {
            return ['*'];
        }

        const areaUser = (u.area_id?.nombre || '').trim();
        const areaLower = areaUser.toLowerCase();
        const puesto = (u.area_puesto?.puesto_nombre || u.puesto_id?.nombre || '').toLowerCase();
        const esCoordinadorOSupervisor = puesto.includes('coordinador') || puesto.includes('supervisor') || puesto.includes('jefe') || puesto.includes('gerente');

        const areasOperacionesLower = ["distribución", "atenciones", "almacenes", "facturación", "desarrollo software", "logística inversa", "operaciones"];
        const areasOperaciones = ["Distribución", "Atenciones", "Almacenes", "Facturación", "Desarrollo Software", "Logística Inversa", "Operaciones"];

        // Quien tiene áreas a cargo ve solo esas (y la suya) también en el Calendario
        if (this.areasACargo.length > 0) {
            return this.getAreasVisibles();
        }

        // Si es coordinador o supervisor en alguna subárea de Operaciones, accede a todas las subáreas de Gerencia de Operaciones
        if (esCoordinadorOSupervisor && areasOperacionesLower.includes(areaLower)) {
            return areasOperaciones;
        }

        return this.getAreasVisibles();
    }

    // Verifica si el usuario actual tiene permitido aprobar una solicitud en un área específica
    puedeAprobarEnArea(areaNombre: string): boolean {
        const u = this.usuarioActual;
        if (!u) return false;

        const areaNormalizada = (areaNombre || '').trim().toLowerCase();

        // Áreas de operaciones
        const areasOperaciones = ["distribución", "atenciones", "almacenes", "facturación", "desarrollo software", "logística inversa", "operaciones"];

        // Solo el jefe de Recursos Humanos puede aprobar (el personal regular de RRHH solo tiene visibilidad)
        if (this.esJefeRecursosHumanos) {
            return !areasOperaciones.includes(areaNormalizada);
        }

        // Para otros aprobadores, pueden aprobar si el área está dentro de sus áreas visibles
        return this.puedeVerArea(areaNormalizada);
    }

    // Refresca el token de acceso usando el refresh token
    refrescarToken(): Observable<any> {
        const refresh = this.sesionSubject.value?.refresh;
        if (!refresh) return throwError(() => new Error('Sin token de refresco'));

        return this.http.post<{ access: string }>(this.URL_REFRESH, { refresh }).pipe(
            tap(resp => {
                const sesionActual = this.sesionSubject.value;
                if (sesionActual) {
                    const sesionActualizada = { ...sesionActual, token: resp.access };
                    this.guardarSesion(sesionActualizada);
                }
            })
        );
    }

    // Carga la sesión desde localStorage
    private cargarSesion(): SesionUsuario | null {
        try {
            const datos = localStorage.getItem(this.CLAVE_SESION);
            return datos ? JSON.parse(datos) : null;
        } catch {
            return null;
        }
    }

    // Guarda la sesión en localStorage y actualiza el Subject
    private guardarSesion(sesion: SesionUsuario): void {
        localStorage.setItem(this.CLAVE_SESION, JSON.stringify(sesion));
        this.sesionSubject.next(sesion);
    }
}

/** user_id del access token JWT (simplejwt), o null si no se puede leer. */
function idUsuarioDelToken(token: string): number | null {
    try {
        const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const id = Number(JSON.parse(atob(base64)).user_id);
        return Number.isFinite(id) ? id : null;
    } catch {
        return null;
    }
}
