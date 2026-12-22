import { Injectable } from '@angular/core';
import { CanActivate, Router, ActivatedRouteSnapshot, UrlTree } from '@angular/router';
import { Observable, map, of } from 'rxjs';
import { AuthService } from '../services/auth.service';

@Injectable({
    providedIn: 'root'
})
export class AuthGuard implements CanActivate {
    constructor(private authService: AuthService, private router: Router) { }

    canActivate(route: ActivatedRouteSnapshot): Observable<boolean | UrlTree> {
        if (this.authService.estaAutenticado) return of(this.verificarRol(route));
        // Sin sesión propia: se intenta con la de Atenciones (mismo dominio); si no hay, al login
        return this.authService.sesionDesdeAtenciones().pipe(
            map((ok) => (ok ? this.verificarRol(route) : this.router.parseUrl('/login')))
        );
    }

    private verificarRol(route: ActivatedRouteSnapshot): boolean {
        // Verificar si la ruta requiere rol de aprobador
        // Personal de Recursos Humanos tiene acceso aunque no sea jefe/gerente
        const requiereAprobador = route.data['requiereAprobador'];
        if (requiereAprobador && !this.authService.esAprobador && !this.authService.esRecursosHumanos) {
            this.router.navigate(['/dashboard']);
            return false;
        }

        // Verificar si la ruta requiere rol de gerente
        const requiereGerente = route.data['requiereGerente'];
        if (requiereGerente && !this.authService.esGerente) {
            this.router.navigate(['/dashboard']);
            return false;
        }

        return true;
    }
}
