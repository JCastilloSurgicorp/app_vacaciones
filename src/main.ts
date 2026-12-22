import { platformBrowser } from '@angular/platform-browser';
import { AppModule } from './app/app-module';

// Abierta dentro de otra app (p. ej. la pestaña Vacaciones de Atenciones): estilos compactos, ver styles.css
if (window.self !== window.top) {
  document.documentElement.classList.add('embebido');
}

platformBrowser()
  .bootstrapModule(AppModule, {})
  .catch((err) => console.error(err));
