import { Component, OnInit } from '@angular/core';
import { EMPTY } from 'rxjs';
import { expand, map, reduce } from 'rxjs/operators';
import { AuthService } from '../core/services/auth.service';
import { SolicitudService } from '../core/services/solicitud.service';
import { UsuarioService } from '../core/services/usuario.service';
import { VacacionesService } from '../core/services/vacaciones.service';
import { RefreshService } from '../core/services/refresh.service';
import { SolicitudVacaciones, EstadoSolicitud } from '../core/models/solicitud-vacaciones.model';
import { separarObservaciones, unirObservaciones } from '../core/utils/avisos-sistema';

type FiltroAdministrador = 'Pendiente' | 'Aprobado Supervisor' | 'Aprobado' | 'Rechazado';

interface FilaSolicitud extends SolicitudVacaciones {
    nombreUsuario: string;
    avatarUsuario: string | null;
    areaNombre: string;
    puestoNombre: string;
}

@Component({
    selector: 'app-aprobaciones',
    templateUrl: './aprobaciones.component.html',
    styleUrls: ['./aprobaciones.component.css'],
    standalone: false
})
export class AprobacionesComponent implements OnInit {
    // Estados de carga
    cargandoSolicitudes = true;

    // Datos de solicitudes
    todasSolicitudes: FilaSolicitud[] = [];
    solicitudesFiltradas: FilaSolicitud[] = [];
    filtroEstado: FiltroAdministrador = 'Pendiente';
    opcionesFiltroAdmin: FiltroAdministrador[] = ['Pendiente', 'Aprobado Supervisor', 'Aprobado', 'Rechazado'];

    // Conteos para los botones de filtro
    conteos = {
        'Pendiente': 0,
        'Aprobado Supervisor': 0,
        'Aprobado': 0,
        'Rechazado': 0
    };

    // Buscador de texto para filtrar solicitudes por nombre
    textoBusqueda = '';

    // Estado para la Vista Detalle
    solicitudDetalle: FilaSolicitud | null = null;
    // Avisos del sistema de la solicitud abierta (solo lectura) y comentario editable del jefe o gerente
    avisosDetalle: string[] = [];
    observacionDetalle: string = '';
    procesandoDetalle = false;

    // Estados para el flujo de rechazo
    mostrandoConfirmacionRechazo = false;
    rechazoExitoso = false;

    // Estados para el flujo de aprobación
    mostrandoConfirmacionAprobacion = false;
    aprobacionExitosa = false;
    modoPreviewPDF = false;
    aprobacionExitosaGerente = false;
    fechaFirma: Date = new Date();

    // ID de solicitud procesando aprobación directa con 1 clic
    solicitudAprobandoId: number | null = null;

    // Aprobación en espera de confirmación porque la solicitud tiene un "System Message" en obs
    conflictoPendiente: { solicitud: FilaSolicitud; mensajes: string[]; continuar: () => void } | null = null;

    // Estados para cancelar vacaciones aprobadas que aún no empiezan
    mostrandoConfirmacionCancelacion = false;
    cancelando = false;
    errorCancelacion = '';

    // Mensajes de error
    errorRechazo = '';

    constructor(
        public authService: AuthService,
        private solicitudService: SolicitudService,
        public usuarioService: UsuarioService,
        public vacacionesService: VacacionesService,
        private refreshService: RefreshService
    ) { }

    ngOnInit(): void {
        this.cargarDatos();

        // Escuchar refrescos manuales
        this.refreshService.refresh$.subscribe(() => {
            this.cargarDatos();
        });
    }

    /**
     * Carga las solicitudes y usuarios desde el servidor aplicando los filtros de área.
     */
    cargarDatos(): void {
        const usuarioActual = this.authService.usuarioActual;
        if (!usuarioActual) return;

        this.cargandoSolicitudes = true;

        const filtroAdicional = this.obtenerFiltroAreaBackend();
        const urlSolicitudes = `${this.solicitudService.URL_SOLICITUDES}${filtroAdicional}`;

        // Páginas de 1000 (URL_SOLICITUDES): normalmente basta una sola petición
        const peticionSolicitudes = this.solicitudService.obtenerSolicitudes(urlSolicitudes).pipe(
            expand((resp: any) => {
                if (!resp.next) return EMPTY;
                // Nos aseguramos de que el link de 'next' mantenga los filtros si el backend no los incluye
                let proximaUrl = resp.next;
                if (!proximaUrl.includes('area_nombre') && filtroAdicional) {
                    proximaUrl += filtroAdicional;
                }
                return this.solicitudService.obtenerSolicitudes(proximaUrl);
            }),
            map((resp: any) => Array.isArray(resp) ? resp : (resp.results || [])),
            reduce((acumulado: any[], actual: any[]) => acumulado.concat(actual), [])
        );

        // Nombre, área y puesto del solicitante y nombres de firmantes vienen en cada solicitud:
        // ya no se descarga la tabla completa de usuarios.
        peticionSolicitudes.subscribe({
            next: (listaSolicitudes: any[]) => {
                this.todasSolicitudes = listaSolicitudes.map((sol: SolicitudVacaciones): FilaSolicitud => {
                    return this.mapearSolicitud(sol);
                }).filter((sol: FilaSolicitud) => {
                    // Filtrado de seguridad en memoria según áreas autorizadas
                    if (this.authService.esRecursosHumanos) return true;
                    const areasPermitidas = this.authService.getAreasVisibles().map(a => a.toLowerCase().trim());
                    if (areasPermitidas.includes('*')) return true;
                    return areasPermitidas.includes((sol.areaNombre || '').toLowerCase().trim());
                }).sort((a: FilaSolicitud, b: FilaSolicitud) => {
                    // Orden descendente por fecha de solicitud (las más recientes primero)
                    return (b.fecha_solicitud || '').localeCompare(a.fecha_solicitud || '');
                });

                this.aplicarFiltroSolicitudes();
                this.cargandoSolicitudes = false;
            },
            error: (error: any) => {
                console.error('Error cargando solicitudes:', error);
                this.cargandoSolicitudes = false;
            }
        });
    }

    /**
     * Mapea una solicitud cruda del backend al formato de fila con información de usuario extendida.
     */
    private mapearSolicitud(sol: SolicitudVacaciones): FilaSolicitud {
        // Identificación del usuario y su área
        let nombreUsuario = 'Usuario';
        let areaUsuario = 'Sin Área';
        let puestoUsuario = 'Usuario';

        // Información serializada por el backend en el objeto usuario_id
        const infoUsuarioObj = (typeof sol.usuario_id === 'object' && sol.usuario_id !== null) ? (sol.usuario_id as any) : null;

        if (infoUsuarioObj) {
            nombreUsuario = infoUsuarioObj.fullname || nombreUsuario;
            areaUsuario = infoUsuarioObj.area || areaUsuario;
            puestoUsuario = infoUsuarioObj.puesto || puestoUsuario;
        }

        // Si el backend envía el nombre del área directamente en el campo raíz por compatibilidad
        const areaOriginal = typeof sol.area_id === 'string' && !sol.area_id.includes('/') ? sol.area_id : (sol as any).area_nombre;
        const areaFinal = areaOriginal || areaUsuario;
        const idSolicitud = this.vacacionesService.obtenerIdSolicitud(sol) || undefined;

        return {
            ...sol,
            id: idSolicitud,
            nombreUsuario: nombreUsuario,
            avatarUsuario: this.solicitudService.obtenerUrlAvatar(infoUsuarioObj?.avatar || ''),
            areaNombre: areaFinal,
            puestoNombre: puestoUsuario
        };
    }


    /**
     * Define los parámetros de filtro por área para la consulta al backend.
     */
    private obtenerFiltroAreaBackend(): string {
        const usuarioActual = this.authService.usuarioActual;
        if (!usuarioActual) return '';

        // Personal de Recursos Humanos: ve solicitudes de todas las áreas
        if (this.authService.esRecursosHumanos) {
            return '';
        }

        // Reutilización centralizada de áreas según permisos del usuario
        const areasVisibles = this.authService.getAreasVisibles();
        if (areasVisibles.includes('*')) {
            return '';
        }

        const areasFiltradas = areasVisibles.filter(a => a && a.trim() !== '');
        return areasFiltradas.length > 0 ? `&area_nombre=${encodeURIComponent(areasFiltradas.join(','))}` : '';
    }

    /**
     * Determina si el usuario actual tiene permitido aprobar la solicitud detallada.
     */
    puedeAprobarSolicitud(sol: FilaSolicitud | null): boolean {
        if (!sol) return false;
        return this.authService.puedeAprobarEnArea(sol.areaNombre);
    }

    /**
     * Determina si una solicitud puede ser aprobada rápidamente desde el badge.
     */
    puedeAprobarRapido(sol: FilaSolicitud): boolean {
        if (!sol) return false;
        const codigo = this.vacacionesService.obtenerCodigoEstado(sol.estado_solicitud);
        if (codigo !== 'PD' && codigo !== 'AS') return false;
        // Si ya está aprobada por supervisor ('AS'), solo un gerente puede dar la aprobación final
        if (codigo === 'AS' && !this.authService.esGerente) return false;
        return this.puedeAprobarSolicitud(sol);
    }

    /**
     * Aprueba la solicitud inmediatamente al dar clic en el badge con rayo,
     * determinando el rol en automático (Gerente -> AP, Supervisor -> AS).
     */
    alHacerClicBadge(event: Event, sol: FilaSolicitud): void {
        event.stopPropagation();
        if (!this.puedeAprobarRapido(sol)) return;
        if (this.solicitudAprobandoId === sol.id) return; // Evitar doble clic

        const esGerente = this.authService.esGerente;
        const rol: 'gerente' | 'supervisor' = esGerente ? 'gerente' : 'supervisor';
        this.confirmarSiHayConflicto(sol, () => this.ejecutarAprobacionDirecta(sol, rol));
    }

    /**
     * Extrae los avisos "System Message" guardados en las observaciones (uno por cada conflicto de fechas).
     */
    private obtenerMensajesSistema(obs: string | null | undefined): string[] {
        return separarObservaciones(obs).avisos
            .map(aviso => aviso.replace(/^System Message:\s*/i, ''))
            .filter(texto => texto !== '');
    }

    /**
     * Continúa con la aprobación o, si la solicitud tiene avisos de conflicto, abre antes el modal de advertencia.
     */
    private confirmarSiHayConflicto(solicitud: FilaSolicitud, continuar: () => void): void {
        const mensajes = this.obtenerMensajesSistema(solicitud.obs);
        if (mensajes.length === 0) {
            continuar();
            return;
        }
        this.conflictoPendiente = { solicitud, mensajes, continuar };
    }

    cancelarConflicto(): void {
        this.conflictoPendiente = null;
    }

    aprobarConConflicto(): void {
        const pendiente = this.conflictoPendiente;
        this.conflictoPendiente = null;
        pendiente?.continuar();
    }

    /**
     * Envía la aprobación directa al servidor DRF y actualiza el estado de forma inmediata.
     */
    ejecutarAprobacionDirecta(sol: FilaSolicitud, rol: 'supervisor' | 'gerente'): void {
        if (!sol?.url) return;
        const usuarioActual = this.authService.usuarioActual;
        if (!usuarioActual) return;

        this.solicitudAprobandoId = sol.id ?? null;
        const fechaActualIso = new Date().toISOString();
        const payloadAuditoria: any = {};

        if (rol === 'gerente') {
            payloadAuditoria['estado_solicitud'] = 'AP';
            payloadAuditoria['gerente_id'] = usuarioActual.url;
            payloadAuditoria['fecha_gerente'] = fechaActualIso;
            if (!sol.jefe_id) {
                payloadAuditoria['jefe_id'] = usuarioActual.url;
                payloadAuditoria['fecha_jefe'] = fechaActualIso;
            }
        } else {
            payloadAuditoria['estado_solicitud'] = 'AS';
            payloadAuditoria['jefe_id'] = usuarioActual.url;
            payloadAuditoria['fecha_jefe'] = fechaActualIso;
        }

        const urlSolicitud = sol.url;
        this.solicitudService.actualizarSolicitud(urlSolicitud, payloadAuditoria).subscribe({
            next: () => {
                if (rol === 'gerente') {
                    this.solicitudService.enviarNotificacion(urlSolicitud).subscribe({
                        error: (err) => console.warn('Aviso: error secundario en notificación:', err)
                    });
                }
                this.solicitudAprobandoId = null;
                // Feedback reactivo inmediato
                sol.estado_solicitud = rol === 'gerente' ? 'AP' : 'AS';
                this.cargarDatos();
            },
            error: (error) => {
                this.solicitudAprobandoId = null;
                console.error('Error al realizar aprobación directa:', error);
                alert('No se pudo completar la aprobación en este momento.');
            }
        });
    }

    /**
     * Aplica el filtro en memoria basado en el estado seleccionado en los botones.
     */
    aplicarFiltroSolicitudes(): void {
        this.recalcularConteos(this.todasSolicitudes);

        const mapaFiltroACodigo: Record<string, string> = {
            'Pendiente': 'PD',
            'Aprobado Supervisor': 'AS',
            'Aprobado': 'AP',
            'Rechazado': 'RC'
        };
        const codigoBuscado = mapaFiltroACodigo[this.filtroEstado];
        let filtradas = this.todasSolicitudes.filter((sol: FilaSolicitud) => {
            const codigo = this.vacacionesService.obtenerCodigoEstado(sol.estado_solicitud);
            // Las canceladas se listan junto a las rechazadas, igual que en Mis Solicitudes
            return codigo === codigoBuscado || (codigoBuscado === 'RC' && codigo === 'CN');
        });

        // Filtro por texto de búsqueda (ID de solicitud, nombre, área o puesto)
        const busq = this.textoBusqueda.toLowerCase().trim();
        if (busq) {
            const busqId = busq.replace('#', '').trim();
            filtradas = filtradas.filter(sol =>
                (sol.id && String(sol.id).includes(busqId)) ||
                sol.nombreUsuario.toLowerCase().includes(busq) ||
                sol.areaNombre.toLowerCase().includes(busq) ||
                sol.puestoNombre.toLowerCase().includes(busq)
            );
        }

        this.solicitudesFiltradas = filtradas;
    }

    /**
     * Calcula los conteos de cada estado para mostrar en los botones de filtro.
     */
    recalcularConteos(solicitudes: FilaSolicitud[]): void {
        this.conteos = {
            'Pendiente': solicitudes.filter(s => this.vacacionesService.obtenerCodigoEstado(s.estado_solicitud) === 'PD').length,
            'Aprobado Supervisor': solicitudes.filter(s => this.vacacionesService.obtenerCodigoEstado(s.estado_solicitud) === 'AS').length,
            'Aprobado': solicitudes.filter(s => this.vacacionesService.obtenerCodigoEstado(s.estado_solicitud) === 'AP').length,
            'Rechazado': solicitudes.filter(s => ['RC', 'CN'].includes(this.vacacionesService.obtenerCodigoEstado(s.estado_solicitud))).length
        };
    }

    /**
     * Gestión de Vista Detalle
     */
    verDetalle(solicitud: FilaSolicitud): void {
        this.solicitudDetalle = solicitud;
        const { avisos, comentario } = separarObservaciones(solicitud.obs);
        this.avisosDetalle = avisos;
        this.observacionDetalle = comentario;
    }

    cerrarDetalle(): void {
        this.solicitudDetalle = null;
        this.avisosDetalle = [];
        this.observacionDetalle = '';
    }

    // Texto completo que se guarda en obs: avisos del sistema y, después, el comentario
    get observacionCompleta(): string {
        return unirObservaciones(this.avisosDetalle, this.observacionDetalle);
    }

    /**
     * Procesa la aprobación o rechazo de una solicitud.
     */
    procesarDetalle(accion: 'aprobar' | 'rechazar', vieneDeFirma: boolean = false): void {
        if (!this.solicitudDetalle?.url) return;

        const usuarioActual = this.authService.usuarioActual;
        if (!usuarioActual) return;

        this.procesandoDetalle = true;
        const esGerente = this.authService.esGerente;

        let nuevoEstado: string = 'RC';
        let payloadAuditoria: any = { obs: this.observacionCompleta };
        const fechaActualIso = new Date().toISOString();

        if (accion === 'aprobar') {
            if (esGerente) {
                nuevoEstado = 'AP';
                payloadAuditoria['gerente_id'] = usuarioActual.url;
                payloadAuditoria['fecha_gerente'] = fechaActualIso;

                // Si la solicitud aún no tiene firma de jefe (ej. salto de paso), el gerente firma por ambos para completar la auditoría
                if (!this.solicitudDetalle.jefe_id) {
                    payloadAuditoria['jefe_id'] = usuarioActual.url;
                    payloadAuditoria['fecha_jefe'] = fechaActualIso;
                }
            } else {
                nuevoEstado = 'AS';
                payloadAuditoria['jefe_id'] = usuarioActual.url;
                payloadAuditoria['fecha_jefe'] = fechaActualIso;
            }
        } else {
            // Caso de rechazo (Se registra quién rechazó)
            if (esGerente) {
                payloadAuditoria['gerente_id'] = usuarioActual.url;
                payloadAuditoria['fecha_gerente'] = fechaActualIso;
            } else {
                payloadAuditoria['jefe_id'] = usuarioActual.url;
                payloadAuditoria['fecha_jefe'] = fechaActualIso;
            }
        }

        payloadAuditoria['estado_solicitud'] = nuevoEstado;

        this.solicitudService.actualizarSolicitud(this.solicitudDetalle.url, payloadAuditoria)
            .subscribe({
                next: () => {
                    if (accion === 'rechazar') {
                        this.procesandoDetalle = false;
                        this.rechazoExitoso = true;
                    } else if (accion === 'aprobar') {
                        if (esGerente && vieneDeFirma) {
                            this.ejecutarNotificacionFinal();
                        } else if (esGerente) {
                            this.procesandoDetalle = false;
                            this.modoPreviewPDF = true;
                            this.fechaFirma = new Date();
                        } else {
                            this.procesandoDetalle = false;
                            this.aprobacionExitosa = true;
                        }
                    } else {
                        this.procesandoDetalle = false;
                        this.cerrarDetalle();
                        this.cargarDatos();
                    }
                },
                error: (error) => {
                    console.error('Error al procesar detalle:', error);
                    this.procesandoDetalle = false;
                    if (accion === 'rechazar') {
                        this.errorRechazo = this.solicitudService.mensajeErrorEstado(error, 'rechazar');
                        this.mostrandoConfirmacionRechazo = true;
                    }
                }
            });
    }

    /**
     * Flujo de Rechazo
     */
    confirmarRechazo(): void {
        this.mostrandoConfirmacionRechazo = true;
    }

    cancelarRechazo(): void {
        this.mostrandoConfirmacionRechazo = false;
        this.errorRechazo = '';
    }

    ejecutarRechazo(): void {
        if (!this.observacionDetalle || this.observacionDetalle.trim() === '') {
            this.errorRechazo = 'El campo observaciones es Obligatorio y se debe indicar el motivo del rechazo.';
            return;
        }
        this.errorRechazo = '';
        this.mostrandoConfirmacionRechazo = false;
        this.procesarDetalle('rechazar');
    }

    /**
     * Flujo de Cancelación de vacaciones aprobadas (quién y hasta cuándo lo decide el backend).
     */
    puedeCancelarAprobada(): boolean {
        if (!this.solicitudDetalle?.puede_cancelar) return false;
        return ['AS', 'AP'].includes(this.vacacionesService.obtenerCodigoEstado(this.solicitudDetalle.estado_solicitud));
    }

    confirmarCancelacion(): void {
        this.errorCancelacion = '';
        this.mostrandoConfirmacionCancelacion = true;
    }

    cerrarCancelacion(): void {
        if (this.cancelando) return;
        this.mostrandoConfirmacionCancelacion = false;
    }

    ejecutarCancelacion(): void {
        if (!this.solicitudDetalle?.url || this.cancelando) return;
        this.cancelando = true;
        this.errorCancelacion = '';
        this.solicitudService.cancelarSolicitud(this.solicitudDetalle.url).subscribe({
            next: () => {
                this.cancelando = false;
                this.mostrandoConfirmacionCancelacion = false;
                this.cerrarDetalle();
                this.cargarDatos();
            },
            error: (error) => {
                console.error('Error al cancelar la solicitud:', error);
                this.cancelando = false;
                this.errorCancelacion = this.solicitudService.mensajeErrorEstado(error, 'cancelar');
            }
        });
    }

    /**
     * Flujo de Aprobación
     */
    cambiarFiltroEstado(estado: FiltroAdministrador): void {
        this.filtroEstado = estado;
        this.aplicarFiltroSolicitudes();
    }

    retornarDeExito(): void {
        this.rechazoExitoso = false;
        this.aprobacionExitosa = false;
        this.aprobacionExitosaGerente = false;
        this.modoPreviewPDF = false;
        this.errorRechazo = '';
        this.cerrarDetalle();
        this.cargarDatos();
    }

    confirmarAprobacion(): void {
        if (!this.solicitudDetalle) return;

        // Con conflicto, el modal de advertencia reemplaza a la confirmación normal
        if (this.obtenerMensajesSistema(this.solicitudDetalle.obs).length > 0) {
            this.confirmarSiHayConflicto(this.solicitudDetalle, () => this.ejecutarAprobacion());
            return;
        }
        this.mostrandoConfirmacionAprobacion = true;
    }

    cancelarAprobacion(): void {
        this.mostrandoConfirmacionAprobacion = false;
    }

    ejecutarAprobacion(): void {
        this.mostrandoConfirmacionAprobacion = false;

        const usuarioActual = this.authService.usuarioActual;
        const nombrePuesto = (usuarioActual?.puesto_id?.nombre || '').trim().toLowerCase();

        if (nombrePuesto === 'gerente') {
            this.modoPreviewPDF = true;
            this.fechaFirma = new Date();
        } else {
            this.procesarDetalle('aprobar');
        }
    }

    /**
     * Gestión de Firma y Notificaciones (Rol Gerente)
     */
    cancelarPreview(): void {
        this.modoPreviewPDF = false;
        this.cerrarDetalle();
        this.cargarDatos();
    }

    firmarYEnviar(): void {
        this.procesarDetalle('aprobar', true);
    }

    private ejecutarNotificacionFinal(): void {
        if (!this.solicitudDetalle?.url) return;

        this.solicitudService.enviarNotificacion(this.solicitudDetalle.url).subscribe({
            next: () => {
                this.procesandoDetalle = false;
                this.modoPreviewPDF = false;
                this.aprobacionExitosaGerente = true;
            },
            error: (error) => {
                this.procesandoDetalle = false;
                console.error('Error al enviar notificación:', error);
                alert('La solicitud fue aprobada pero hubo un error al enviar el correo de notificación.');
                this.modoPreviewPDF = false;
                this.aprobacionExitosaGerente = true;
            }
        });
    }

    /**
     * Descarga de Documentos y Utilidades
     */
    descargarDocumento(): void {
        if (!this.solicitudDetalle?.url) return;

        this.solicitudService.descargarPDF(this.solicitudDetalle.url).subscribe({
            next: (datosBlob) => {
                const urlDescarga = window.URL.createObjectURL(datosBlob);
                const elementoLink = document.createElement('a');
                elementoLink.href = urlDescarga;
                const partesUrl = this.solicitudDetalle?.url.split('/') || [];
                const idSolicitud = partesUrl.filter(p => p).pop() || 'documento';
                elementoLink.download = `Solicitud_Vacaciones_${idSolicitud}.pdf`;
                elementoLink.click();
                window.URL.revokeObjectURL(urlDescarga);
            },
            error: (error) => {
                console.error('Error al descargar PDF:', error);
                alert('No se pudo descargar el documento en este momento.');
            }
        });
    }

    claseEstado(estado: EstadoSolicitud): string {
        const codigoEstado = this.vacacionesService.obtenerCodigoEstado(estado);
        const clasesCSS: Record<string, string> = {
            'AP': 'estado-aprobado',
            'PD': 'estado-pendiente',
            'RC': 'estado-rechazado',
            'AS': 'estado-supervisor',
            'CN': 'estado-rechazado'
        };
        return clasesCSS[codigoEstado] || '';
    }

    /**
     * Determina si un gerente puede rechazar una solicitud ya aprobada.
     * Solo si: es gerente, la solicitud está aprobada (AP) y las vacaciones aún no empiezan (el backend también lo valida).
     */
    puedeRechazarAprobada(): boolean {
        if (!this.solicitudDetalle) return false;
        if (!this.authService.esGerente) return false;
        const codigoEstado = this.vacacionesService.obtenerCodigoEstado(this.solicitudDetalle.estado_solicitud);
        return codigoEstado === 'AP' && !this.vacacionesIniciadas(this.solicitudDetalle.fecha_inicio);
    }

    private vacacionesIniciadas(fechaInicio: string): boolean {
        if (!fechaInicio) return true;
        const inicio = new Date(`${fechaInicio.split('T')[0]}T00:00:00`);
        return new Date() >= inicio;
    }

    /**
     * Aplicar filtro reactivo al escribir en el buscador.
     */
    onBusquedaChange(): void {
        this.aplicarFiltroSolicitudes();
    }
}
