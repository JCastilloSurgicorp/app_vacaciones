// Middleware de Vercel: hace en Vercel lo mismo que nginx.conf.template hace en el servidor propio.
// Reenvía las rutas de la API al backend definido en la variable de entorno BACKEND_URL
// (Vercel → Settings → Environment Variables). No se usa en Docker/nginx ni en `ng serve`.
import { rewrite, next } from '@vercel/functions';

export const config = {
  matcher: [
    '/api/:path*',
    '/users/:path*',
    '/SolicitudVacaciones/:path*',
    '/EU_Area/:path*',
    '/EU_Puesto/:path*',
    '/EU_Oficina/:path*',
    '/Empresa/:path*',
    '/groups/:path*',
    '/NewAPI/:path*',
    '/admin/:path*',
  ],
};

export default function middleware(request) {
  const backend = (process.env.BACKEND_URL || '').trim().replace(/\/+$/, '');
  if (!backend) {
    console.error('[middleware] BACKEND_URL no está configurado en Vercel');
    return next();
  }

  const url = new URL(request.url);
  return rewrite(new URL(url.pathname + url.search, backend));
}
