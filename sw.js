/**
 * Service worker — Asistencia Grupo Robles
 *
 * Hace dos cosas:
 *  1. Permite que el navegador ofrezca "Instalar aplicación"
 *  2. Guarda la app para que abra aunque no haya internet
 *
 * Lo que NUNCA se guarda en caché son las llamadas al servidor: los marcajes y
 * el padrón siempre se piden en vivo. Si no hay red, la app lo detecta y usa su
 * propia cola, que ya sabe reintentar.
 */

// Avisos al celular (OneSignal): recibe y muestra las notificaciones, y al
// tocarlas abre la app. Si no carga (sin internet al instalar), la app sigue igual.
try { importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js'); } catch (e) { }

// v2: al estrenarse borra la anterior, donde cada comprobación de versión había ido
// dejando una copia entera de la app.
var CACHE = 'asistencia-v2';
var ARCHIVOS = ['./index.html', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(ARCHIVOS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (nombres) {
        return Promise.all(nombres.map(function (n) {
          return n === CACHE ? null : caches.delete(n);
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var url = e.request.url;

  // El servidor nunca se cachea: la asistencia tiene que ser siempre la de verdad
  if (url.indexOf('script.google.com') >= 0 || url.indexOf('googleusercontent.com') >= 0) return;
  if (url.indexOf('onesignal.com') >= 0) return;
  if (e.request.method !== 'GET') return;
  // La comprobación de versión nueva no deja copia. No basta con mirar 'no-store': no siempre llega hasta aquí
  var abre = e.request.mode === 'navigate';
  if (e.request.cache === 'no-store' || (!abre && /[?&]v=\d+$/.test(url))) return;
  // La app es una sola página: una sola copia, aunque se abra con ?v= o ?appId= en la dirección.
  // Abrir en una pestaña un ícono o xlsx.js no es abrir la app: no puede ocupar su copia
  var pagina = abre && /\/(index\.html)?$/.test(new URL(url).pathname);
  var clave = pagina ? './index.html' : e.request;

  // Para la app: primero la red, y si falla, lo guardado.
  // Así una versión nueva llega sola en cuanto haya internet.
  e.respondWith(
    fetch(e.request)
      .then(function (r) {
        if (r && r.status === 200 && r.type === 'basic') {
          var copia = r.clone();
          caches.open(CACHE).then(function (c) { c.put(clave, copia); });
        }
        return r;
      })
      .catch(function () {
        // A un archivo suelto (xlsx.js) que no está guardado no se le contesta con la página
        return caches.match(clave).then(function (c) { return c || Response.error(); });
      })
  );
});
