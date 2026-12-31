/**
 * Control de Asistencia — Grupo Robles
 * Servidor en Google Apps Script, con una hoja de cálculo como base de datos.
 *
 * PUESTA EN MARCHA (una sola vez):
 *   1. Crea una hoja de cálculo nueva en Google Drive
 *   2. Extensiones → Apps Script
 *   3. Borra lo que haya y pega TODO este archivo
 *   4. Guarda (💾)
 *   5. Implementar → Nueva implementación → Aplicación web
 *        Ejecutar como: Yo
 *        Quién tiene acceso: Cualquier usuario
 *   6. Copia la URL que termina en /exec y pégala en el panel de la app
 *
 * Ver docs/INSTALAR-SERVIDOR.md para el paso a paso con más detalle.
 */

var TZ = 'America/Lima';

var HOJA = {
  mar: 'Marcajes',
  emp: 'Personal',
  cfg: 'Config',
  aus: 'Ausencias',
  fer: 'Feriados',
  dev: 'Dispositivos',
  ale: 'Alertas',
  per: 'Permisos',
  pro: 'Programacion',
  not: 'NotasProg',
  jef: 'Jefes',
  usu: 'Usuarios',
  blq: 'Bloqueos'
};

var COLS = {
  mar: ['ts_servidor','id','cid','emp_id','dni','nombre','area','proyecto','fecha','hora','tipo',
        'origen','estado','tardanza','anticipada','lat','lng','dist','fuera_zona','gps',
        'motivo','registrado_por','dispositivo','equipo','sede'],
  emp: ['id','nombre','dni','cargo','area','proyecto','tel','email','turno','activo','modalidad','planilla',
        'sede','vac_dias','vac_desde','dias'],
  cfg: ['clave','valor'],
  aus: ['id','emp_id','tipo','desde','hasta','lugar','actividad','motivo','autorizado_por','creado'],
  fer: ['fecha','nombre'],
  /* Un celular por persona. Vive en su propia hoja a propósito: si estuviera en
     Personal, cada vez que el panel sube el padrón se borrarían los vínculos. */
  dev: ['emp_id','nombre','dispositivo','desde','liberado_por'],
  /* Cada señal de suplantación queda escrita aquí, se haya podido mandar el correo
     o no. El correo puede fallar por mil motivos —permisos, cuota, spam— y sin este
     registro un intento no dejaba ningún rastro: se rechazaba y desaparecía. */
  ale: ['ts_servidor','fecha','hora','tipo','emp_id','nombre','detalle','dispositivo','equipo','correo'],
  /* Solicitudes de permiso. La persona las pide desde la app y administración las
     resuelve en el panel. Un permiso aprobado cambia cómo se lee ese día. */
  /* REGLA: una columna nueva va SIEMPRE al final de la lista, nunca en medio.
     La hoja ya existe con su orden; si se inserta en medio, asegurarColumnas la
     agrega igual al final y a partir de ahí los valores se escriben corridos una
     posición. Ya pasó dos veces: con 'equipo' en Marcajes y con 'hora_fin' aquí. */
  per: ['ts_servidor','id','emp_id','nombre','tipo','fecha','hora','motivo',
        'estado','resuelto_por','resuelto_el','comentario','hora_fin',
        'adjunto','visto_jefe','visto_jefe_por','visto_jefe_el','resuelto_usuario',
        // desde qué celular se pidió «No pude marcar mi entrada», con ALERTA si no es el suyo
        'constancia_celular'],
  /* Horario asignado a una persona para un día concreto. Manda sobre su turno:
     el equipo de ventas se reparte la jornada y cada quien cubre una franja
     distinta, así que el turno fijo no alcanza. */
  pro: ['ts_servidor','id','emp_id','nombre','fecha','entrada','salida','modalidad','nota',
        'estado','validado_por','validado_el'],
  /* Las notas al pie del horario. La cuadrícula dice quién cubre qué hora, pero no
     por qué: "Fátima falta el jueves porque trabaja todo el domingo" no es un
     tramo de nadie y sin eso el horario no se entiende. Van por semana y área. */
  not: ['ts_servidor','semana','area','texto','autor'],
  /* Jefes de área: dan el primer visto bueno a los permisos de su gente antes que
     Administración. Viven en su propia hoja, como los celulares, para que subir el
     padrón no los borre. El PIN se guarda solo como huella (hash), nunca tal cual. */
  jef: ['emp_id','nombre','areas','pin_hash','actualizado'],
  // Quienes entran al panel con nombre propio. La clave se guarda como huella, nunca tal cual.
  usu: ['usuario','nombre','rol','pass_hash','activo','actualizado','areas','emp_id'],
  /* Cada vez que la ubicación impide marcar una entrada: la rechaza el servidor
     (origen SERVIDOR) o el celular deja el botón bloqueado (origen CELULAR). Sirve
     para distinguir un falso «fuera de zona» (alguien en la oficina con una mala
     lectura) de alguien que de verdad estaba lejos. Por privacidad NO se guardan
     las coordenadas: con la distancia a la sede y la precisión basta para eso. */
  blq: ['ts_servidor','fecha','hora','emp_id','nombre','origen','motivo','tipo','dist','radio',
        'precision','edad_s','aproximada','gps','sede','equipo','dispositivo','cid','detalle']
};

/* v27: columnas de los controles de Config. NO están en COLS a propósito: con los
   interruptores apagados la hoja no cambia. Se agregan al final, y solo la
   primera vez que su interruptor se usa (ver colsV27). Una fila vieja sin ellas
   se lee igual.
   OJO con la rejilla: una hoja nueva de Google tiene 26 columnas (A a Z) y
   Marcajes ya usa 25. asegurarColumnas amplía la rejilla antes de escribir y
   ninguna lectura pide más columnas que las que la hoja tiene. */
var COLS_V27 = {
  //   autor_usuario   → usuario del panel que cargó o corrigió la marca
  //   revision        → '' | POR_REVISAR | APROBADA | RECHAZADA
  //   revision_motivo → por qué quedó por revisar (CELULAR_NUEVO, DIFERIDO_TARDE…)
  //   retraso_min     → minutos entre la hora del celular y la llegada (diferidos)
  mar: ['autor_usuario','revision','revision_motivo','retraso_min'],
  // pedido de trabajo desde casa con menos anticipación (emergencia) y días de aviso
  per: ['sin_aviso','dias_aviso'],
  // el celular nuevo espera aprobación; una fila sin estado cuenta como APROBADO
  dev: ['estado','dispositivo_pendiente','pendiente_desde','aprobado_por','aprobado_el']
};
function colsV27(k) { return COLS[k].concat(COLS_V27[k]); }

/* Paquete «incidencias con evidencia» (interruptor controlIncidencias, apagado por
   defecto; ver revision/incidencias/DISENO.md). Una incidencia es una fila de
   Permisos con la columna 'incidencia' llena: no hay hoja nueva. Mismas reglas que
   COLS_V27: fuera de COLS, al final, y solo la primera vez que se escribe una
   incidencia con el interruptor encendido. El orden canónico es uno solo
   (COLS + COLS_V27 + COLS_INC) para que asegurarColumnas no lo lea como «otro
   orden»; si la hoja aún no tiene las dos de v27, se agregan vacías antes.
   Permisos pasa de 19 o 21 columnas (con constancia_celular de #54) a 40: más que la rejilla de 26, así que
   asegurarColumnas la amplía antes de escribir y toda lectura usa anchoSeguro.
   Solo las compactas (incidencia, motivo, tope, aprobación previa, memorándum)
   entran en la memoria compartida (leerPermisos); ubicación, celular y evidencia
   se leen de la fila cuando hacen falta. */
var COLS_INC = {
  //   incidencia        → NO_PUDE_MARCAR | CASA_EMERGENCIA | OLVIDO_SALIDA | OLVIDO_ENTRADA | JORNADA_SIN_MARCAR
  //   incidencia_motivo → UBICACION | HORARIO | CELULAR | APP | OTRO (solo NO_PUDE_MARCAR)
  //   cuenta_tope       → SI | NO (si entra en el tope de su grupo)
  //   tope_n            → número de esa incidencia en el periodo al pedirla, p. ej. 4/3
  //   requiere_previa   → SI: no tiene efecto hasta que RR.HH. la apruebe
  //   requiere_motivo   → TOPE, LEJOS, SIN_UBICACION, CELULAR (y notas como HORARIO_SIN_TRAMO;
  //                       FOTO: se pidió evidencia; CONSTANCIA: gestión con foto de la constancia)
  //   memorandum        → '' | CORRESPONDE | ENTREGADO | NO_APLICA (olvidos de salida)
  //   copias            → resultado del correo de copia (enviado a 4, cuota baja, falló: …)
  per: ['incidencia', 'incidencia_motivo', 'cuenta_tope', 'tope_n', 'requiere_previa', 'requiere_motivo',
        'lat', 'lng', 'precision', 'dist', 'dispositivo', 'evidencia', 'evidencia_el', 'evidencia_meta',
        'evidencia_vista', 'marca_ids', 'intentos', 'memorandum', 'copias']
};
function colsInc(k) { return COLS[k].concat(COLS_V27[k] || [], COLS_INC[k]); }

/* Día de campo (controlCampo, apagado de fábrica): el plan del día (JSON), la hora de «Llegué a la primera visita»
   y dónde estaba al tocarlo. Mismas reglas: al final de todo, y solo la primera vez que se pide un día de campo. */
var COLS_CAMPO = { per: ['campo_plan', 'campo_llegada', 'campo_ubic', 'campo_hora_cel', 'campo_cierre'] };
function colsCampo(k) { return colsInc(k).concat(COLS_CAMPO[k]); }

/* ══════════════════════════════════════════════════════════════
   ENTRADA HTTP
   ══════════════════════════════════════════════════════════════ */

/**
 * PRUEBA DEL CORREO — se ejecuta A MANO desde el editor de Apps Script.
 *
 * Selecciona "probarCorreo" en el desplegable de arriba y dale a Ejecutar.
 *
 * Sirve para dos cosas:
 *   1. Dice si hay un correo configurado y a dónde va a enviar.
 *   2. Si Apps Script nunca pidió permiso para enviar correo, al ejecutarla lo pide.
 *      Ese permiso es aparte: si no se concedió, los avisos automáticos no salen
 *      y no queda ningún rastro, porque el envío está hecho para no interrumpir
 *      un marcaje aunque el correo falle.
 *
 * El resultado sale en el registro de ejecución, abajo.
 */
function probarCorreo() {
  var cfg = leerConfig();
  var crudo = String(cfg.correoAlertas || '').trim();
  if (!crudo) {
    throw new Error('No hay ningún correo configurado. Llena la fila "correoAlertas" ' +
                    'en la pestaña Config de la hoja y vuelve a ejecutar.');
  }

  var dest = crudo.split(/[,;\s]+/)
    .map(function (x) { return x.trim(); })
    .filter(function (x) { return x && x.indexOf('@') > 0 && x.indexOf('.') > 0; });

  if (!dest.length) {
    throw new Error('Hay algo escrito en correoAlertas ("' + crudo + '") pero no parece ' +
                    'un correo válido. Revisa que esté bien escrito.');
  }

  MailApp.sendEmail({
    to: dest.join(','),
    subject: '[Asistencia Grupo Robles] Prueba de aviso',
    body: 'Si estás leyendo esto, los avisos automáticos funcionan.\n\n' +
          'A partir de ahora te llegará un correo cuando:\n' +
          '  · alguien intente marcar desde un celular que no es el suyo\n' +
          '  · un mismo celular marque por varias personas el mismo día\n\n' +
          '—\nPrueba lanzada a mano desde el editor.'
  });

  var msg = 'Enviado a: ' + dest.join(', ') +
            '  |  Correos que aún puedes enviar hoy: ' + MailApp.getRemainingDailyQuota();
  Logger.log(msg);
  return msg;
}

function doGet(e)  { return manejar(e, (e && e.parameter) || {}); }

function doPost(e) {
  var p = (e && e.parameter) || {};
  if (e && e.postData && e.postData.contents) {
    try { p = mezclar(p, JSON.parse(e.postData.contents)); } catch (err) { /* queda el parameter */ }
  }
  return manejar(e, p);
}

function manejar(e, p) {
  var callback = (e && e.parameter && e.parameter.callback) || p.callback || '';
  var r;
  try {
    r = enrutar(p);
  } catch (err) {
    r = { ok: false, error: String((err && err.message) || err) };
  }
  // Quien escribe borra la memoria ANTES de escribir; un pedido que leyó la hoja
  // mientras tanto pudo dejar en ella lo de antes por 15 minutos. Se borra otra vez
  // al terminar (solo los pedidos que escribieron: marcar no pasa por aquí).
  // flush: que lo escrito ya esté en la hoja cuando el próximo pedido la relea.
  if (MEMO_ESCRIBE_) { try { SpreadsheetApp.flush(); } catch (e) { } olvidar(); }
  return responder(r, callback);
}

/**
 * Los Apps Script no permiten cabeceras CORS propias. Para una petición simple
 * (GET, o POST con text/plain) el navegador la deja pasar. Si aun así la red de
 * la oficina la bloquea, el cliente reintenta por JSONP y esto responde envuelto
 * en la función que pida.
 */
function responder(obj, callback) {
  var txt = JSON.stringify(obj);
  if (callback) {
    return ContentService
      .createTextOutput(callback + '(' + txt + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService
    .createTextOutput(txt)
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Qué puede hacer quien llama, según la clave que traiga.
 * '' = anónimo (el celular que va a marcar), 'vista' = Gerencia, 'admin' = Administración.
 */
function rolDe(p) {
  var c = String(p.clave || '');
  if (!c) return '';
  // Con usuario, manda su propio rol (y solo su clave): las claves compartidas
  // no sirven con un nombre de usuario delante.
  var u = normUsuario(p.usuario);
  if (u) {
    var x = usuarioValido(u, c);
    if (!x) return '';
    // 'servicio' es el usuario de n8n: solo pide el resumen y las salidas
    // pendientes. Nunca es 'vista' (vista se lleva el padrón entero) y con el
    // interruptor servicioN8n apagado no abre nada.
    if (x.rol === 'servicio') return controlActivo(leerConfig(), 'servicioN8n') ? 'servicio' : '';
    return x.rol === 'admin' ? 'admin' : x.rol === 'area' ? 'area' : 'vista';
  }
  var cfg = leerConfig();
  // Con usuarios administradores, la clave general de administración ya no abre
  // nada: cada uno entra con lo suyo. Si se desactivan o borran todos, vuelve a
  // servir (es la puerta de emergencia: editar la hoja Usuarios).
  if (c === String(cfg.adminPass || '')) return hayAdminUsuario() ? '' : 'admin';
  if (cfg.vistaPass && c === String(cfg.vistaPass)) return 'vista';
  return '';
}

var NO_AUTORIZADO = { ok: false, motivo: 'no_autorizado',
                      error: 'Necesitas la clave de administrador para esto.' };

/**
 * El celular de cada persona solo necesita tres cosas: saber la hora, preguntar
 * si un DNI existe, y registrar el marcaje. Nunca se lleva el padrón completo.
 *
 * Así la dirección del servidor puede ir dentro de la app —que es lo que hace que
 * funcione instalada, sin instalar, desde el QR o desde donde sea— sin que eso
 * exponga los datos de nadie. Los reportes y el padrón exigen clave.
 */
function enrutar(p) {
  var accion = p.accion || 'ping';
  var rol;

  switch (accion) {
    // ---- Abiertas: las usa el celular que marca ----
    case 'calentar':    return calentar(p);
    // Para el recordatorio de salida (n8n → notificación al celular): quién ya
    // pasó su hora de salida y no la marcó. Basta la clave de solo vista o el
    // usuario de servicio de n8n (interruptor servicioN8n).
    case 'salidaspendientes': rol = rolDe(p);
                        return (rol === 'admin' || rol === 'vista' || rol === 'servicio') ? salidasPendientes(p) : NO_AUTORIZADO;
    // 30: el tren de mejoras (salida pasada la medianoche, controles de marcas del
    // paquete 27, GPS, panel, huella, incidencias) sobre los arreglos urgentes que
    // se publicaron como 27. 28 y 29 ya se usaron en el servidor de prueba.
    // 31: permiso «Gestión externa» (controlGestion, apagado de fábrica).
    // 32: 'resolver' acepta varios días de una vez (ids). Con un solo id, igual que antes.
    // 35: incidencias con evidencia, etapas 4 a 7 (evidencia, B4/B7, B5 y consola) y aviso de casa en horas.
    // 36: permiso «Día de campo» y «Llegué a la primera visita» (controlCampo, apagado de fábrica).
    // 38: campoPideLlegue (NO de fábrica): el día de campo es solo entrada y salida; SI, como en el 37.
    // 39: kioscoSalida (NO de fábrica): con SI, la salida también se marca en el equipo de recepción.
    // 39 (también): las marcas que escribe la aprobación de un permiso llevan origen PERMISO (antes MANUAL o CORREGIDO).
    case 'ping':        return { ok: true, servidor: 'asistencia-grupo-robles', version: 39, ultimoCalentar: ultimoCalentar(),
                                 hora: ahoraISO().hora, fecha: ahoraISO().fecha };
    case 'arranque':    rol = rolDe(p);
                        return arranque(rol === 'servicio' ? '' : rol, p);
    case 'identificar': return identificar(p);
    case 'marcar':      return marcar(p);
    // Huella (llave de acceso): ficha para firmar, opciones de alta y alta (queda PENDIENTE).
    // Con llaveModo apagado responden sin hacer nada.
    case 'llaveficha':  return llaveFicha(p);
    case 'llaveopciones': return llaveOpcionesAlta(p);
    case 'llavealta':   return llaveAlta(p);
    case 'mios':        return mios(p);
    // Incidencias, etapa 4: la foto de la incidencia (con el DNI y desde el celular del pedido).
    // Apagado responde como una acción desconocida, igual que antes.
    case 'evidencia':   return evidenciaSubir(p);
    // Día de campo: «Llegué a la primera visita», desde el celular que marcó la entrada. Apagado: desconocida.
    case 'campollegue': return campoLlegue(p);
    // Punto fijo de recepción: las pide el equipo con su secreto (activar, con su código)
    case 'kioscoactivar': return kioscoActivar(p);
    case 'kioscoestado':  return kioscoEstado(p);
    case 'kioscopersona': return kioscoConsultar(p);
    case 'kioscomarcar':  return kioscoMarcar(p);
    case 'permiso':     return pedirPermiso(p);
    // Jefes de área: se identifican con su DNI y su PIN en cada pedido
    case 'jefepermisos': return jefePermisos(p);
    case 'jeferesolver': return jefeResolver(p);
    case 'jefeprog':     return jefeProgramacion(p);
    case 'jefeprogramar': return jefeProgramar(p);

    // ---- Con clave ----
    case 'entrar':      if (normUsuario(p.usuario)) return entrarUsuario(p);
                        rol = rolDe(p);
                        if (!rol && hayAdminUsuario() && String(p.clave || '') === String(leerConfig().adminPass || ''))
                          return { ok: false, error: 'La clave general de administración ya no se usa: entra con tu usuario.' };
                        return rol ? { ok: true, rol: rol }
                                   : { ok: false, error: 'Clave incorrecta' };
    case 'reporte':     rol = rolDe(p);
                        if (!rol || rol === 'servicio') return NO_AUTORIZADO;
                        return reporte(p, rol === 'area' ? ambitoDe(p) : null);
    // Marcas que no hizo la persona en el momento (manuales, corregidas, por
    // revisar) y las borradas, con su autor: el reporte de Gerencia (v27).
    case 'manuales':    rol = rolDe(p);
                        if (!rol || rol === 'servicio') return NO_AUTORIZADO;
                        return reporteManuales(p, rol === 'area' ? ambitoDe(p) : null);
    // El resumen de la semana para n8n: basta la clave de solo vista o el usuario de servicio
    // Con tipo=dia, el resumen de hoy (el del mediodía, para WhatsApp)
    case 'resumen':     rol = rolDe(p);
                        if (!rol || rol === 'area') return NO_AUTORIZADO;
                        return p.tipo === 'dia' ? resumenDia(p) : resumenSemana(p);

    // ---- Solo administración ----
    case 'instalar':    return rolDe(p) === 'admin' ? instalar(p)            : NO_AUTORIZADO;
    case 'ausencia':    return rolDe(p) === 'admin' ? guardarAusencia(p)     : NO_AUTORIZADO;
    case 'borrar':      rol = rolDe(p);
                        if (rol === 'admin') return borrarMarcajes(p, null);
                        // El jefe de área corrige marcas de su gente, una por una (nunca por rango)
                        if (rol === 'area' && (p.ids || p.id)) return borrarMarcajes(mezclar(p, { desde: '', hasta: '' }), ambitoDe(p));
                        return NO_AUTORIZADO;
    case 'liberar':     return rolDe(p) === 'admin' ? liberarDispositivo(p)  : NO_AUTORIZADO;
    // «Ver celulares vinculados»: con qué equipo se vinculó cada uno y sus rechazos
    case 'celulares':   return rolDe(p) === 'admin' ? listarCelulares()      : NO_AUTORIZADO;
    // v27: resolver de un toque lo que quedó por revisar
    case 'celular':     return rolDe(p) === 'admin' ? resolverCelular(p)     : NO_AUTORIZADO;
    // Quién aprueba huellas lo dice la lista de Config (llaveAprobadores / casaAprobadores)
    case 'llaveresolver': return usuarioDe(p) ? llaveResolver(p)           : NO_AUTORIZADO;
    case 'revisarmarcas': return rolDe(p) === 'admin' ? revisarMarcas(p)     : NO_AUTORIZADO;
    case 'resolver':    if (p.ids) return resolverVarios(p);
                        return (puedeResolver(p) || puedeResolverPorLista(p)) ? resolverPermiso(p) : NO_AUTORIZADO;
    // Incidencias (B6): quién puede lo decide entregarMemorandum (manualUsuarios, nunca lo propio)
    case 'memorandum':  return rolDe(p) ? entregarMemorandum(p) : NO_AUTORIZADO;
    // Incidencias, etapa 4: ver la foto (administración y la lista evidenciaLectores). Apagado: desconocida.
    case 'verevidencia': return evidenciaVer(p);
    // Incidencias, etapa 7: la consola por persona y del equipo (admin, vista y área con su gente). Apagado: desconocida.
    case 'consola':     return consola(p);
    case 'programar':   return puedeProgramar(p) ? guardarProgramacion(p)    : NO_AUTORIZADO;
    case 'notasprog':   return rolDe(p) === 'admin' ? guardarNotasProg(p)     : NO_AUTORIZADO;
    case 'reparar':     return rolDe(p) === 'admin' ? repararTodo()           : NO_AUTORIZADO;
    case 'borrarperm':  return rolDe(p) === 'admin' ? borrarPermiso(p)        : NO_AUTORIZADO;
    case 'personal':    return rolDe(p) === 'admin' ? guardarPersonal(p)     : NO_AUTORIZADO;
    case 'config':      return rolDe(p) === 'admin' ? guardarConfig(p)       : NO_AUTORIZADO;
    case 'guardarjefe': return rolDe(p) === 'admin' ? guardarJefe(p)         : NO_AUTORIZADO;
    case 'usuarios':    return rolDe(p) === 'admin' ? listarUsuarios()        : NO_AUTORIZADO;
    // Reportes → Bloqueos de ubicación (el jefe de área ve solo a su gente)
    case 'bloqueos':    rol = rolDe(p);
                        if (!rol || rol === 'servicio') return NO_AUTORIZADO;
                        return listarBloqueos(p, rol === 'area' ? ambitoDe(p) : null);
    case 'guardarusuario': return rolDe(p) === 'admin' ? guardarUsuario(p)    : NO_AUTORIZADO;
    // Punto fijo de recepción: equipos, permiso de emergencia y fotos
    case 'kioscos':     return rolDe(p) === 'admin' ? kioscoLista()           : NO_AUTORIZADO;
    case 'kioscoalta':  return rolDe(p) === 'admin' ? kioscoAlta(p)           : NO_AUTORIZADO;
    case 'kioscobaja':  return rolDe(p) === 'admin' ? kioscoBaja(p)           : NO_AUTORIZADO;
    case 'kioscoemergencia': return rolDe(p) === 'admin' ? kioscoEmergencia(p) : NO_AUTORIZADO;
    case 'kioscofoto':  return rolDe(p) === 'admin' ? kioscoFoto(p)           : NO_AUTORIZADO;

    default:            return { ok: false, error: 'Acción desconocida: ' + accion };
  }
}

/** Identifica a UNA persona. Devuelve solo lo justo para saludarla y calcular su turno. */
function identificar(p) {
  var emps = leerPersonal();
  var emp = buscarEmp(emps, p.ident || p.dni || '');
  if (!emp)        return { ok: false, motivo: 'no_encontrado',
                            error: 'No encontramos ese dato en el registro de personal.' };
  if (!emp.activo) return { ok: false, motivo: 'inactivo',
                            error: 'Ese colaborador ya no está activo.' };
  return {
    ok: true,
    emp: { id: emp.id, nombre: emp.nombre, cargo: emp.cargo, area: emp.area,
           turno: emp.turno, modalidad: emp.modalidad, activo: true,
           dni: emp.dni, proyecto: emp.proyecto, sede: emp.sede,
           vacDias: emp.vacDias, vacDesde: emp.vacDesde, esJefe: !!jefeDe(emp.id), dias: emp.dias }
  };
}

/**
 * Los marcajes de UNA persona, sin clave de administración.
 *
 * Existe por un problema concreto: el celular guarda una copia de sus propios
 * marcajes, y cuando administración borraba uno desde el panel ese celular no
 * tenía forma de enterarse. Seguía creyendo que la jornada estaba completa y no
 * dejaba volver a marcar, sin manera de arreglarlo desde el propio aparato.
 *
 * Pide el documento igual que 'identificar', y solo devuelve los marcajes de esa
 * persona. Nadie puede listar los de otro probando ids al azar.
 */
function mios(p) {
  var emps = leerPersonal();
  var emp = buscarEmp(emps, p.ident || p.dni || '');
  if (!emp) return { ok: false, motivo: 'no_encontrado',
                     error: 'No encontramos ese dato en el registro de personal.' };
  if (p.empId && String(p.empId) !== String(emp.id)) {
    return { ok: false, motivo: 'no_coincide',
             error: 'El documento no corresponde a ese colaborador.' };
  }

  var desde = p.desde || '0000-01-01';
  var hasta = p.hasta || '9999-12-31';
  var out = filasDesde(HOJA.mar, COLS.mar, desde)
    .filter(function (m) {
      if (String(m.emp_id) !== String(emp.id)) return false;
      var f = fechaTexto(m.fecha);
      return f >= desde && f <= hasta;
    })
    .map(filaAObjeto)
    // Se abre solo con el DNI: ni el identificador del celular ni dónde estaba (con el celular se marca y se toca «Llegué»).
    // El celular no los usa; el panel los lee con su sesión.
    .map(function (o) { delete o.dispositivo; delete o.lat; delete o.lng; return o; });

  // Además de sus marcajes, su programación y sus permisos.
  //
  // Hace falta porque la app del celular decide si pedir ubicación o no, y para eso
  // necesita saber si a esa persona la programaron desde casa ese día. Antes esos
  // datos solo se enviaban a quien entraba con clave de administración, así que el
  // celular nunca se enteraba: el servidor habría aceptado el marcaje, pero la app
  // deshabilitaba el botón antes de intentarlo.
  //
  // Solo lo suyo, nunca lo de los demás: es el mismo criterio que con los marcajes.
  var miProg = leerProgramacion().filter(function (x) {
    return String(x.empId) === String(emp.id) && x.fecha >= desde && x.fecha <= hasta;
  });
  var misPermisos = leerPermisos().filter(function (x) {
    return String(x.empId) === String(emp.id);
  }).map(sinConstancia).map(campoSinTextos_);
  // Y sus ausencias registradas: sin ellas, «Mis marcas» mostraría como falta
  // un día de vacaciones o de comisión.
  var misAusencias = leerAusencias().filter(function (x) {
    return String(x.empId) === String(emp.id) && x.hasta >= desde && x.desde <= hasta;
  });

  // Sus datos de ficha, por si administración le cambió la sede, el saldo de
  // vacaciones o lo nombró jefe después de que su celular lo guardara.
  var r = { ok: true, empId: emp.id, marcajes: out, total: out.length,
           programacion: miProg, permisos: misPermisos, ausencias: misAusencias,
           emp: { sede: emp.sede, vacDias: emp.vacDias, vacDesde: emp.vacDesde,
                  esJefe: !!jefeDe(emp.id), modalidad: emp.modalidad, turno: emp.turno,
                  dias: emp.dias, avisosJefe: avisosJefe(emp, emps) } };
  // Punto fijo: su DNI no sirve en el equipo (repetido, por ejemplo). Apagado, no viaja.
  if (controlActivo(leerConfig(), 'controlKiosco')) r.emp.sinKiosco = kioscoSinDni_().indexOf(emp.id) >= 0;
  // Día de campo: si esta persona lo puede pedir (la lista no viaja a los celulares). Apagado, no viaja.
  if (controlActivo(leerConfig(), 'controlCampo')) r.emp.campo = campoHabilitado_(leerConfig(), emp.id);
  return r;
}

/* ══════════════════════════════════════════════════════════════
   HOJAS
   ══════════════════════════════════════════════════════════════ */

function libro() { return SpreadsheetApp.getActiveSpreadsheet(); }

function hoja(nombre, cols) {
  var ss = libro();
  var h = ss.getSheetByName(nombre);
  if (!h) {
    h = ss.insertSheet(nombre);
    asegurarAncho(h, cols.length);
    h.appendRow(cols);
    h.setFrozenRows(1);
    h.getRange(1, 1, 1, cols.length).setFontWeight('bold');
    recordarCab(nombre, cols);
  }
  return h;
}

/* ── Escribir cada dato bajo SU título ─────────────────────────────────────

   Durante meses las filas se armaron en el orden de COLS, dando por sentado que
   la hoja tenía las columnas en ese mismo orden. Cuando dejó de ser cierto —una
   hoja creada antes de que existiera una columna— todo lo que venía después se
   escribió corrido una posición: el nombre cayó bajo 'fecha', la entrada bajo
   'salida', la modalidad bajo 'nota'.

   Pasó tres veces: con 'equipo' en Marcajes, con 'hora_fin' en Permisos y con
   'id' en Programación, donde arruinó el horario de una semana entera. La regla
   de "columna nueva siempre al final" ayuda, pero depende de que alguien la
   recuerde. Esto no: cada valor se busca por su título, así que el orden real de
   la hoja deja de importar. */

var CAB_ = {};   // los títulos reales de cada hoja, dentro de esta ejecución

function recordarCab(nombre, cab) {
  CAB_[nombre] = cab.map(function (x) { return String(x == null ? '' : x).trim(); });
  return CAB_[nombre];
}

/** Los títulos de la hoja, tal como están hoy. */
function cabDe(nombre, cols) {
  if (CAB_[nombre]) return CAB_[nombre];
  var h = hoja(nombre, cols);
  var ancho = Math.max(h.getLastColumn(), 1);
  return recordarCab(nombre, h.getRange(1, 1, 1, ancho).getValues()[0]);
}

/* Un texto que Sheets tomaría como fórmula (empieza con = + - @) se guarda como texto: se le
   antepone un apóstrofo, que Sheets no muestra ni devuelve al leer. Un número («-12.05»), una
   fecha o cualquier otro texto quedan idénticos. Todo lo que se escribe en las hojas pasa por aquí. */
function celda_(v) {
  if (typeof v !== 'string' || v.length < 2 || !/^(\s*=|[+\-@])/.test(v) || /^[+\-]?\d+([.,]\d+)?$/.test(v)) return v;
  return "'" + v;
}

/** Los valores de obj ordenados como están los títulos. Lo que no tenga título
    en la hoja se queda fuera; la columna sin dato queda vacía, no corrida. */
function filaSegunCab(cab, obj) {
  var out = [];
  for (var j = 0; j < cab.length; j++) {
    var n = String(cab[j] || '').trim();
    out.push(n && obj[n] !== undefined ? celda_(obj[n]) : '');
  }
  return out;
}

/* La rejilla de una hoja de Google trae 26 columnas (A a Z). Pedir un rango más
   ancho que la rejilla lanza «The coordinates of the range are outside the
   dimensions of the sheet». Se lee como mucho lo que la hoja tiene y, antes de
   escribir títulos nuevos, se amplía. */
function anchoSeguro(h, n) {
  return Math.max(1, Math.min(Math.max(h.getLastColumn(), n || 1), h.getMaxColumns()));
}
function asegurarAncho(h, n) {
  var max = h.getMaxColumns();
  if (n > max) h.insertColumnsAfter(max, n - max);
}

/** Agrega una fila poniendo cada dato en su columna. */
function anexar(h, nombre, cols, obj) {
  h.appendRow(filaSegunCab(cabDe(nombre, cols), obj));
}

/**
 * Agrega al final las columnas nuevas que falten, sin tocar los datos que ya hay.
 * Permite ampliar una hoja en uso sin rehacerla ni perder marcajes.
 */
function asegurarColumnas(nombre, cols) {
  var h = hoja(nombre, cols);
  var ancho = anchoSeguro(h, cols.length);
  var cab = h.getRange(1, 1, 1, ancho).getValues()[0].map(function (x) {
    return String(x == null ? '' : x).trim();
  });

  // Las filas se escriben SIEMPRE en el orden de cols. Así que un título que falta
  // hay que ponerlo en su sitio, no al final: si se agrega al final queda el dato en
  // una columna y el título en la siguiente, y al releerlo aparece vacío.
  // Pasó exactamente eso con 'equipo': el modelo del celular se guardaba bien pero
  // se leía en blanco, porque el título había quedado una columna corrida.
  var alineadas = true;
  for (var i = 0; i < cols.length; i++) {
    if (cab[i] && cab[i] !== cols[i]) { alineadas = false; break; }
  }

  if (alineadas) {
    var falta = false;
    for (var j = 0; j < cols.length; j++) if (cab[j] !== cols[j]) falta = true;
    if (falta) {
      asegurarAncho(h, cols.length);
      h.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
      for (var q = 0; q < cols.length; q++) cab[q] = cols[q];
    }
    // Un título suelto más a la derecha, de un intento anterior, ya no corresponde
    for (var k = cols.length; k < ancho; k++) {
      if (cab[k] && cols.indexOf(cab[k]) >= 0) { h.getRange(1, k + 1).clearContent(); cab[k] = ''; }
    }
    recordarCab(nombre, cab);
    return h;
  }

  // Los títulos están en otro orden del esperado. No se toca ninguno: reescribir la
  // fila 1 aquí renombraría columnas que tienen datos de otra cosa. Solo se agrega
  // al final lo que falte, y queda a la vista para revisarlo a mano.
  var faltan = cols.filter(function (c) { return cab.indexOf(c) < 0; });
  if (faltan.length) {
    asegurarAncho(h, ancho + faltan.length);
    h.getRange(1, ancho + 1, 1, faltan.length).setValues([faltan]).setFontWeight('bold');
    cab = cab.concat(faltan);
  }
  recordarCab(nombre, cab);
  return h;
}

/**
 * Aviso inmediato por correo cuando algo huele mal. Solo para señales fuertes:
 * si llegan diez correos al día, nadie los va a mirar.
 */
function avisarPorCorreo(cfg, asunto, cuerpo) {
  // Admite varios destinatarios separados por coma, punto y coma o espacios.
  // Se filtran los que no parezcan correo para que uno mal escrito no impida
  // que el aviso llegue a los demás.
  var dest = String(cfg.correoAlertas || '')
    .split(/[,;\s]+/)
    .map(function (x) { return x.trim(); })
    .filter(function (x) { return x && x.indexOf('@') > 0 && x.indexOf('.') > 0; })
    .join(',');
  if (!dest) return 'sin destinatario';
  try {
    MailApp.sendEmail({
      to: dest,
      subject: '[Asistencia Grupo Robles] ' + asunto,
      body: cuerpo + '\n\n—\nAviso automático del control de asistencia.\n' +
            'Para dejar de recibirlos, vacía el campo de correo en Configuración → Servidor.'
    });
    return 'enviado';
  } catch (e) {
    // Un fallo de correo NUNCA debe impedir registrar un marcaje. Pero sí se devuelve
    // el motivo, para que quede escrito en la hoja de Alertas y se vea en el panel.
    return 'falló: ' + (e && e.message ? e.message : e);
  }
}

/* Deja constancia de una señal de suplantación, pase lo que pase con el correo. */
function registrarAlerta(tipo, emp, detalle, p, correo) {
  try {
    var h = asegurarColumnas(HOJA.ale, COLS.ale);
    var ahora = ahoraISO();
    anexar(h, HOJA.ale, COLS.ale, {
      ts_servidor: new Date(), fecha: ahora.fecha, hora: ahora.hora, tipo: tipo,
      emp_id: (emp && emp.id) || '', nombre: (emp && emp.nombre) || '', detalle: detalle,
      dispositivo: String((p && p.deviceId) || ''), equipo: String((p && p.equipo) || ''),
      correo: String(correo || '')
    });
  } catch (e) { /* tampoco esto puede tumbar un marcaje */ }
}

/** Devuelve las filas como objetos, usando la primera fila como encabezado. */
/**
 * Las últimas n filas, sin traerse la hoja entera.
 *
 * Al marcar hay que mirar solo lo de hoy —si ya marcó, y si ese celular marcó por
 * otro—, pero se leía la hoja completa cada vez, y eso ocurre dentro del candado
 * que serializa a todo el mundo. Con el equipo entrando a la misma hora, la cola
 * se hacía de medio minuto. Y empeoraba solo: la hoja crece unas 23 filas al día.
 */
/**
 * Las filas desde una fecha, sin traerse la hoja entera.
 *
 * La hoja de marcajes crece unas veinticinco filas por día. Leerla completa para
 * devolverle a una persona sus dos marcajes de hoy costaba cinco segundos —medidos,
 * el 17 de septiembre con 434 filas— y cada día un poco más. Eso es lo que la gente
 * sentía como "la página está lenta": el celular esperaba al servidor.
 *
 * Primero se lee solo la columna de fechas, que es una lectura estrecha y barata, y
 * con eso se sabe en qué fila empieza el periodo. Después se lee únicamente ese
 * trozo. Dos lecturas en vez de una, pero la pesada se vuelve pequeña.
 *
 * El orden de la hoja es el de llegada, no el del calendario: un marcaje hecho sin
 * conexión se escribe después con su fecha original. Se busca la PRIMERA fila cuya
 * fecha alcanza el periodo y se lee de ahí al final, así que una fila desordenada
 * puede hacer que se lea un poco más de lo necesario, nunca menos.
 */
function filasDesde(nombre, cols, desde) {
  if (!desde || desde <= '0000-01-01') return filas(nombre, cols);
  var h = asegurarColumnas(nombre, cols);
  var ultima = h.getLastRow();
  if (ultima < 2) return [];

  var cab = cabDe(nombre, cols);
  var cFecha = cab.indexOf('fecha');
  if (cFecha < 0) return filas(nombre, cols);

  var fechas = h.getRange(2, cFecha + 1, ultima - 1, 1).getValues();
  var ini = 0;
  for (var i = 0; i < fechas.length; i++) {
    if (fechaTexto(fechas[i][0]) >= desde) { ini = i + 2; break; }
  }
  if (!ini) return [];                       // ninguna fila alcanza el periodo

  var ancho = anchoSeguro(h, cab.length);
  var datos = h.getRange(ini, 1, ultima - ini + 1, ancho).getValues();
  var out = [];
  for (var j = 0; j < datos.length; j++) {
    var o = {};
    for (var k = 0; k < cab.length; k++) o[cab[k]] = datos[j][k];
    out.push(o);
  }
  return out;
}

function filasUltimas(nombre, cols, n) {
  var h = hoja(nombre, cols);
  var total = h.getLastRow();
  if (total < 2) return [];
  var desde = Math.max(2, total - n + 1);
  var ancho = anchoSeguro(h, cols.length);
  var cab = h.getRange(1, 1, 1, ancho).getValues()[0];
  var datos = h.getRange(desde, 1, total - desde + 1, ancho).getValues();
  var out = [];
  for (var i = 0; i < datos.length; i++) {
    var o = {};
    for (var j = 0; j < cab.length; j++) o[cab[j]] = datos[i][j];
    out.push(o);
  }
  return out;
}

function filas(nombre, cols) {
  var h = hoja(nombre, cols);
  var datos = h.getDataRange().getValues();
  if (datos.length < 2) return [];
  var cab = datos[0];
  var out = [];
  for (var i = 1; i < datos.length; i++) {
    var o = {};
    for (var j = 0; j < cab.length; j++) o[cab[j]] = datos[i][j];
    out.push(o);
  }
  return out;
}

function limpiarHoja(nombre, cols) {
  var h = hoja(nombre, cols);
  if (h.getLastRow() > 1) h.getRange(2, 1, h.getLastRow() - 1, h.getLastColumn()).clearContent();
  return h;
}

function escribir(nombre, cols, registros, mapear) {
  var h = limpiarHoja(nombre, cols);
  if (!registros || !registros.length) return 0;
  var cab = cabDe(nombre, cols);
  var matriz = registros.map(function (r) { return filaSegunCab(cab, mapear(r)); });
  h.getRange(2, 1, matriz.length, cab.length).setValues(matriz);
  return matriz.length;
}

/* ══════════════════════════════════════════════════════════════
   INSTALACIÓN — el panel empuja el padrón y la configuración
   ══════════════════════════════════════════════════════════════ */

function instalar(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var datos = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : {};
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    asegurarColumnas(HOJA.mar, COLS.mar);   // agrega columnas nuevas sin borrar nada
    asegurarColumnas(HOJA.emp, COLS.emp);

    var nEmp = escribir(HOJA.emp, COLS.emp, datos.emp || [], function (e) {
      return { id: e.id, nombre: e.nombre, dni: "'" + (e.dni || ''), cargo: e.cargo || '',
               area: e.area || '', proyecto: e.proyecto || '', tel: "'" + (e.tel || ''),
               email: e.email || '', turno: e.turno || '', activo: e.activo ? 'SI' : 'NO',
               modalidad: e.modalidad || 'PRESENCIAL', planilla: e.planilla === false ? 'NO' : 'SI',
               sede: e.sede || '',
               vac_dias: (e.vacDias === null || e.vacDias === undefined || e.vacDias === '') ? '' : Number(e.vacDias),
               vac_desde: e.vacDesde ? "'" + fechaTexto(e.vacDesde) : '',
               dias: diasValidos(e.dias) ? JSON.stringify(diasValidos(e.dias)) : '' };
    });

    var cfg = datos.cfg || {};
    var pares = [];
    ['empresa','sigla','lat','lng','radio','gpsModo','tolerancia','umbralGrave',
     'inicioOperacion','cierreMargenMin','refrigerioMin','refrigerioDesdeMin','adminPass','vistaPass','exigirDispositivo','correoAlertas',
     'whatsappSoporte','resumenPara'].forEach(function (k) {
      if (cfg[k] !== undefined) pares.push([k, String(cfg[k])]);
    });
    pares.push(['turnos', JSON.stringify(cfg.turnos || [])]);
    pares.push(['proyectos', JSON.stringify(cfg.proyectos || [])]);
    pares.push(['sabadosTrabajados', JSON.stringify(cfg.sabadosTrabajados || [])]);
    pares.push(['domingosTrabajados', JSON.stringify(cfg.domingosTrabajados || [])]);
    // Sedes adicionales (fundo, almacén…). La principal sigue siendo lat/lng/radio.
    pares.push(['nombreSedePrincipal', String(cfg.nombreSedePrincipal || '')]);
    pares.push(['sedesExtra', JSON.stringify(listaSedesExtra(cfg.sedesExtra))]);
    conservarControles(cfg, pares);        // los interruptores v27 no se pierden al instalar
    var hc = limpiarHoja(HOJA.cfg, COLS.cfg);
    if (pares.length) hc.getRange(2, 1, pares.length, 2).setValues(pares.map(function (x) { return x.map(celda_); }));

    var nFer = escribir(HOJA.fer, COLS.fer, cfg.feriados || [], function (f) {
      return { fecha: f.fecha, nombre: f.nombre };
    });

    var nAus = escribir(HOJA.aus, COLS.aus, datos.aus || [], function (a) {
      return { id: a.id, emp_id: a.empId, tipo: a.tipo, desde: a.desde, hasta: a.hasta,
               lugar: a.lugar || '', actividad: a.actividad || '', motivo: a.motivo || '',
               autorizado_por: a.autorizadoPor || '', creado: a.creado || '' };
    });

    return { ok: true, personal: nEmp, feriados: nFer, ausencias: nAus, config: pares.length };
  } finally {
    lock.releaseLock();
  }
}

/* ══════════════════════════════════════════════════════════════
   LECTURA DE CONFIGURACIÓN Y PADRÓN
   ══════════════════════════════════════════════════════════════ */

/* ── Memoria de corta duración ─────────────────────────────────────────────

   Un pedido del celular abre cuatro o cinco hojas distintas: personal para saber de
   quién es el DNI, marcajes, programación y permisos. Cada apertura le cuesta a
   Apps Script entre medio segundo y uno, y ESO es lo que se siente al abrir la app.

   Medido el 18 de setiembre: un `ping` que no lee ninguna hoja tarda 1,8 s —ese es
   el piso, no se puede bajar—; el mismo pedido leyendo las hojas, 4,4 s. Acortar la
   lectura de marcajes ayudó a que no empeore con los años, pero el gasto de hoy no
   está en el tamaño de una lectura: está en la cantidad de lecturas.

   Estas tres hojas son chicas y cambian poco —el padrón, el horario, los permisos—,
   así que se guardan unos minutos. En la hora punta de la mañana, cuando veinticinco
   personas abren la app casi a la vez, la primera paga la lectura y las demás no.

   Eran un minuto; desde el 2 de octubre son cinco, porque en la llegada de la mañana
   la memoria vencía a cada rato. Igual se borra en cuanto algo se escribe.
   Importa: si la jefatura publica un horario y alguien marca enseguida, tiene que
   ver el horario nuevo o el sistema le exigirá ubicación estando en su casa. Con el
   borrado al escribir, ese caso no existe; los cinco minutos solo aplican a una
   edición hecha a mano directamente en la hoja. */
var MEMO_SEG = 900;   // quince minutos: lo escrito desde la app la borra al instante, y
                      // «calentar» (cada 10 min, desde GitHub) la renueva antes de que venza
var MEMO_ = {};                  // dentro de una misma ejecución, para no repetir
var MEMO_ESCRIBE_ = false;       // esta ejecución escribe: no deja nada en la memoria compartida
var MEMO_CLAVES = ['memo_cfg', 'memo_emp', 'memo_pro', 'memo_per', 'memo_jef', 'memo_usu', 'memo_aus', 'memo_not', 'memo_kio'];

function memo(clave, calcular) {
  if (MEMO_.hasOwnProperty(clave)) return MEMO_[clave];

  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  if (cache) {
    var guardado = null;
    try { guardado = leerMemoria(cache, clave); } catch (e) { guardado = null; }
    if (guardado) {
      try { return (MEMO_[clave] = JSON.parse(guardado)); } catch (e) { /* mal guardado: se recalcula */ }
    }
  }

  // Si alguien escribe mientras esto lee la hoja, olvidar() cambia memo_ver y lo
  // leído (ya viejo) no se guarda: lo mismo que hace calentar().
  var ver = null;
  if (cache && !MEMO_ESCRIBE_) { try { ver = cache.get('memo_ver'); } catch (e) { ver = null; } }
  var valor = calcular();
  MEMO_[clave] = valor;
  // Si no entra (100 KB por clave) se sigue sin memoria: esto es una mejora de
  // velocidad, no puede ser el motivo de que algo falle.
  // Quien escribe lee ANTES de escribir: si dejara eso en la memoria compartida,
  // los demás verían durante cinco minutos la hoja sin lo que acaba de escribir.
  if (cache && !MEMO_ESCRIBE_) {
    try { if (cache.get('memo_ver') === ver) guardarMemoria(cache, clave, JSON.stringify(valor)); } catch (e) { }
  }
  return valor;
}

/* Una clave de la memoria admite 100 KB. La programación de horarios ocupa unos
   200 bytes por turno y pasa de eso en pocas semanas: desde ahí no entraba, y cada
   marca, cada «mis marcas» y cada arranque del panel volvían a leer la hoja.
   Lo que no entra se guarda en trozos con una misma marca; si al leer falta uno o
   alguno es de otra tanda (dos pedidos guardando a la vez), se lee la hoja.
   Borrar la clave principal (olvidar) basta: los trozos sin ella no se leen. */
var MEMO_TROZO = 30000;          // caracteres: aun con tildes y símbolos queda bajo 100 KB
var MEMO_MAX_TROZOS = 12;

function guardarMemoria(cache, clave, texto) {
  if (texto.length <= MEMO_TROZO) { cache.put(clave, texto, MEMO_SEG); return; }
  var marca = String(new Date().getTime()) + String(Math.random()).slice(2, 8), partes = {};
  var i = 0, n = 0;
  while (i < texto.length) {
    var j = Math.min(i + MEMO_TROZO, texto.length);
    // Un emoji son dos unidades (par sustituto): cortarlo al medio lo estropea si
    // la memoria guarda cada trozo en UTF-8. Se corta uno antes.
    var u = texto.charCodeAt(j - 1);
    if (j < texto.length && u >= 0xD800 && u <= 0xDBFF) j--;
    if (n >= MEMO_MAX_TROZOS) return;                     // demasiado grande: sin memoria, como antes
    partes[clave + '_t' + n] = marca + '|' + texto.slice(i, j);
    n++; i = j;
  }
  cache.putAll(partes, MEMO_SEG);
  cache.put(clave, 'TROZOS|' + n + '|' + marca, MEMO_SEG);   // la principal al final
}

/* Todas las claves de la memoria: las principales y sus posibles trozos. */
function clavesDeMemoria() {
  var ks = MEMO_CLAVES.slice();
  for (var k = 0; k < MEMO_CLAVES.length; k++) {
    for (var i = 0; i < MEMO_MAX_TROZOS; i++) ks.push(MEMO_CLAVES[k] + '_t' + i);
  }
  return ks;
}

function leerMemoria(cache, clave) {
  var v = cache.get(clave);
  if (!v || v.indexOf('TROZOS|') !== 0) return v;
  var d = v.split('|'), n = Number(d[1]), marca = d[2], ks = [];
  if (!(n > 0) || n > MEMO_MAX_TROZOS || !marca) return null;
  for (var i = 0; i < n; i++) ks.push(clave + '_t' + i);
  var hay = cache.getAll(ks) || {}, out = '';
  for (var j = 0; j < n; j++) {
    var t = hay[ks[j]];
    if (!t || t.indexOf(marca + '|') !== 0) return null;
    out += t.slice(marca.length + 1);
  }
  return out;
}

/** Se llama al escribir cualquier cosa: la próxima lectura vuelve a la hoja. */
function olvidar() {
  MEMO_ = {};
  MEMO_ESCRIBE_ = true;
  try {
    var c = CacheService.getScriptCache();
    c.removeAll(clavesDeMemoria());           // las principales y todos sus trozos
    c.put('memo_ver', String(new Date().getTime()) + Math.random(), 21600);   // ver calentar()
  } catch (e) { }
}

/* ══════════════════════════════════════════════════════════════
   SALIDAS PENDIENTES
   Quién marcó su entrada hoy, ya pasó su hora de salida (entre «desdeMin» y
   «hastaMin» minutos, por defecto 15 y 180) y todavía no marcó la salida ni
   pidió corregirla. n8n lo consulta cada 12 minutos y a cada uno le manda una
   notificación al celular, una sola vez por día.
   ══════════════════════════════════════════════════════════════ */
function salidasPendientes(p) {
  var cfg = leerConfig(), prog = leerProgramacion();
  var ah = ahoraISO(), hoy = ah.fecha, ahoraMin = aMin(ah.hora);
  var desdeMin = Number(p.desdeMin) || 15, hastaMin = Number(p.hastaMin) || 180;
  var porDia = {};
  filasDesde(HOJA.mar, COLS.mar, diaDespues(hoy, -1)).map(filaAObjeto).forEach(function (m) {
    var k = m.empId + '|' + m.fecha;
    (porDia[k] = porDia[k] || []).push(m);
  });
  var pedidas = {};
  leerPermisos().forEach(function (x) {
    if (x.tipo === 'SALIDA_OLVIDO' && x.fecha === hoy && x.estado !== 'RECHAZADO') pedidas[x.empId] = true;
  });
  var out = [];
  leerPersonal().forEach(function (emp) {
    if (!emp.activo || emp.modalidad === 'EXENTO' || pedidas[emp.id]) return;
    var hor = horarioDe(emp, hoy, cfg, prog);
    if (!hor || !hor.out) return;
    var j = jornadaResumen(emp, hoy, porDia, cfg, prog);
    if (!j.entrada || j.salida) return;                       // no vino, o ya marcó salida
    var pasados = ahoraMin - aMin(hor.out);
    if (pasados < desdeMin || pasados > hastaMin) return;
    out.push({ empId: emp.id, nombre: nombreCorto(emp.nombre).split(' ')[0], salida: hor.out, minutos: pasados });
  });
  return { ok: true, fecha: hoy, hora: ah.hora, pendientes: out };
}

/* ══════════════════════════════════════════════════════════════
   CALENTAR
   Cuando la memoria compartida vence, el siguiente pedido tiene que leer seis
   hojas: así se medían arranques de 10 s, y con el panel pidiendo varias cosas a
   la vez se pasaba de los 15 s que la app espera antes de decir «sin conexión».
   El workflow «Vigilar servidor» de GitHub llama a esto cada 10 minutos en
   horario de oficina: relee las hojas y deja la memoria lista, así ningún
   celular ni el panel encuentran al servidor «dormido».
   No devuelve datos. Si algo se escribe mientras relee, no guarda lo leído (ya
   estaría viejo): para eso olvidar() deja una marca nueva en memo_ver.
   ══════════════════════════════════════════════════════════════ */
function ultimoCalentar() {
  try { return CacheService.getScriptCache().get('ultimo_calentar') || ''; } catch (e) { return ''; }
}

function calentar(p) {
  var cache;
  try { cache = CacheService.getScriptCache(); } catch (e) { return { ok: false, error: 'sin memoria' }; }
  // Quién y cuándo lo despertó por última vez: ping lo muestra, para comprobar
  // desde fuera que n8n lo está llamando (el flujo no guarda sus ejecuciones).
  try { cache.put('ultimo_calentar', ahoraISO().fecha + ' ' + ahoraISO().hora + (p && p.origen ? ' · ' + String(p.origen).slice(0, 20) : ''), 21600); } catch (e) { }
  if (cache.get('calentado')) return { ok: true, saltado: true };          // otro lo hizo hace menos de 1 min
  cache.put('calentado', '1', 60);
  var ver = cache.get('memo_ver');
  var fuentes = { memo_cfg: leerConfigDeHoja, memo_emp: leerPersonalDeHoja, memo_pro: leerProgramacionDeHoja,
                  memo_per: leerPermisosDeHoja, memo_jef: leerJefesDeHoja, memo_usu: leerUsuariosDeHoja,
                  memo_aus: leerAusenciasDeHoja, memo_not: leerNotasProgDeHoja };
  var t0 = new Date().getTime(), hechos = 0;
  for (var k in fuentes) {
    try {
      var v = fuentes[k]();
      if (cache.get('memo_ver') !== ver) return { ok: true, interrumpido: true, calentados: hechos };
      guardarMemoria(cache, k, JSON.stringify(v));
      hechos++;
    } catch (e) { /* una que no entre en memoria no impide las demás */ }
  }
  var r = { ok: true, calentados: hechos, ms: new Date().getTime() - t0 };
  // Incidencias: las fotos de más de evidenciaDias, una vez al día. Sin la carpeta de
  // evidencias (nunca se guardó una foto) no hace nada ni cambia esta respuesta.
  var purga = null;
  try { purga = evidenciaPurgar_(); } catch (e) { purga = null; }
  if (purga) r.evidencias = purga;
  // Día de campo (controlCampo): los días ya cerrados sin «Llegué» dejan su entrada por revisar (solo con campoPideLlegue). Apagado, nada.
  var cierre = null;
  try { cierre = campoCerrarDias_(); } catch (e) { cierre = null; }
  if (cierre) r.campo = cierre;
  return r;
}

function leerConfig()       { return memo('memo_cfg', leerConfigDeHoja); }
function leerPersonal()     { return memo('memo_emp', leerPersonalDeHoja); }
function leerProgramacion() { return memo('memo_pro', leerProgramacionDeHoja); }
function leerPermisos()     { return memo('memo_per', leerPermisosDeHoja); }

function leerConfigDeHoja() {
  var cfg = {};
  filas(HOJA.cfg, COLS.cfg).forEach(function (f) {
    var k = String(f.clave || '').trim();
    if (!k) return;
    var v = f.valor;
    if (k === 'turnos' || k === 'proyectos' || k === 'sabadosTrabajados' || k === 'domingosTrabajados' ||
        k === 'sedesExtra') { try { v = JSON.parse(v); } catch (e) { v = []; } }
    else if (['lat','lng','radio','tolerancia','umbralGrave','cierreMargenMin','refrigerioMin','refrigerioDesdeMin'].indexOf(k) >= 0) v = Number(v);
    // Si la hoja convirtió la fecha en fecha/hora, dejarla como texto AAAA-MM-DD.
    // Un "2026-08-24T05:00:00.000Z" rompe las comparaciones y esconde las faltas del día.
    else if (k === 'inicioOperacion' || k === 'incidenciasDesde') v = fechaTexto(v);
    cfg[k] = v;
  });
  if (!cfg.turnos || !cfg.turnos.length) {
    cfg.turnos = [{ id:'T1', nombre:'Administrativo', entrada:'09:00', salida:'18:00', trabajaSab:true, sabEntrada:'09:00', sabSalida:'13:00', trabajaDom:false, domEntrada:'10:00', domSalida:'14:00' }];
  }
  if (cfg.tolerancia == null || isNaN(cfg.tolerancia)) cfg.tolerancia = 10;
  if (cfg.umbralGrave == null || isNaN(cfg.umbralGrave)) cfg.umbralGrave = 30;
  cfg.feriados = filas(HOJA.fer, COLS.fer)
    .filter(function (f) { return f.fecha; })
    .map(function (f) { return { fecha: fechaTexto(f.fecha), nombre: String(f.nombre || '') }; });
  return cfg;
}

function leerPersonalDeHoja() {
  return filas(HOJA.emp, COLS.emp)
    .filter(function (f) { return f.id; })
    .map(function (f) {
      return {
        id: String(f.id), nombre: String(f.nombre || ''), dni: soloDigitos(f.dni),
        cargo: String(f.cargo || ''), area: String(f.area || ''), proyecto: String(f.proyecto || ''),
        tel: soloDigitos(f.tel), email: String(f.email || '').toLowerCase(),
        turno: String(f.turno || 'T1'),
        activo: String(f.activo).toUpperCase() !== 'NO',
        modalidad: String(f.modalidad || 'PRESENCIAL').toUpperCase(),
        exento: String(f.modalidad || '').toUpperCase() === 'EXENTO',
        planilla: String(f.planilla).toUpperCase() !== 'NO',
        sede: String(f.sede || ''),
        vacDias: (f.vac_dias === '' || f.vac_dias === null || f.vac_dias === undefined) ? null : Number(f.vac_dias),
        vacDesde: fechaTexto(f.vac_desde),
        dias: diasValidos(f.dias)
      };
    });
}

/* Por la memoria: solo se escriben desde instalar() y guardarAusencia(), y las
   dos llaman a olvidar(). Una edición a mano en la hoja tarda hasta 15 minutos. */
function leerAusencias() { return memo('memo_aus', leerAusenciasDeHoja); }

function leerAusenciasDeHoja() {
  return filas(HOJA.aus, COLS.aus)
    .filter(function (f) { return f.id; })
    .map(function (f) {
      return {
        id: String(f.id), empId: String(f.emp_id), tipo: String(f.tipo),
        desde: fechaTexto(f.desde), hasta: fechaTexto(f.hasta),
        lugar: String(f.lugar || ''), actividad: String(f.actividad || ''),
        motivo: String(f.motivo || ''), autorizadoPor: String(f.autorizado_por || '')
      };
    });
}

/**
 * Sin clave devuelve solo las reglas: turnos, tolerancias, feriados, ubicación.
 * Nada de eso identifica a nadie, y es lo que el celular necesita para funcionar.
 * Con clave, además, el padrón y las ausencias — eso es para el panel.
 */
function arranque(rol, p) {
  var cfg = leerConfig();

  // Las claves NUNCA salen del servidor
  var publica = {};
  for (var k in cfg) if (cfg.hasOwnProperty(k)) publica[k] = cfg[k];
  delete publica.adminPass;
  delete publica.vistaPass;
  delete publica.correoAlertas;
  // v27: las listas de usuarios y correos de los controles no viajan a los celulares
  if (rol !== 'admin') CLAVES_CONTROL_PRIVADAS.forEach(function (k) { delete publica[k]; });
  publica.tieneVistaPass = !!cfg.vistaPass;
  publica.claveAdminActiva = !hayAdminUsuario();
  // El correo no sale nunca, pero hace falta poder comprobar desde el panel
  // que hay uno puesto: si se borra, los avisos dejan de llegar sin que nadie
  // se entere, porque el envío falla en silencio a propósito.
  publica.tieneCorreoAlertas = !!String(cfg.correoAlertas || '').trim();

  var r = {
    ok: true,
    servidor: true,
    fecha: ahoraISO().fecha,
    hora: ahoraISO().hora,
    cfg: publica
  };
  // Punto fijo: en qué sedes hay equipo y si hoy se permite el celular. Apagado, no viaja.
  if (controlActivo(cfg, 'controlKiosco')) r.kiosco = kioscoParaApp_();

  if (rol === 'admin' || rol === 'vista') {
    r.emp = leerPersonal();
    r.aus = leerAusencias();
    // Una sola lectura de Dispositivos para el mapa y el total de filas (antes eran dos)
    var filasDev = filas(HOJA.dev, COLS.dev);
    // El celular de cada persona (deviceId) solo a Administración: ninguna pantalla de la vista lo usa
    if (rol === 'admin') r.dispositivos = leerDispositivos(filasDev);
    // v27: los celulares nuevos que esperan aprobación, {empId: {pend, desde}}
    if (controlActivo(cfg, 'controlCelulares')) r.celularesPendientes = celularesPendientes();
    // Huella: las llaves de cada persona (sin la parte pública), solo con llaveModo encendido
    if (rol === 'admin' && llaveModo(cfg) !== 'apagado') r.llaves = llavesParaPanel();
    // leerDispositivos devuelve un mapa por persona, así que una fila repetida se
    // perdería sin que nadie la viera. Se manda también el total de filas: si no
    // cuadra con el número de personas, el panel lo avisa.
    r.dispositivosFilas = filasDev.length;
    r.alertas = leerAlertas(60);
    filasBloqueosParaPanel(cfg, r);
    r.permisos = leerPermisos();
    r.programacion = leerProgramacion();
    r.notasProg = leerNotasProg();
    r.jefes = leerJefes().map(function (j) {             // sin la huella del PIN
      return { empId: j.empId, nombre: j.nombre, areas: j.areas, tienePin: !!j.pinHash };
    });
    r.rol = rol;
  }
  // Incidencias: si quien entró puede registrar «Memorándum entregado» (el panel
  // esconde el botón a quien el servidor rechazaría). Apagado, no viaja.
  if (rol && incidenciasActivas(cfg)) {
    var yo = quienPide(p || {});
    r.memo = { registra: registraMemorandum(cfg, yo), empId: yo && yo.empId ? String(yo.empId) : '' };
  }
  // Etapa 4 y constancias: si puede abrir las fotos (el panel esconde «Ver foto» a quien el servidor
  // rechazaría). Apagados, solo viaja si ya hay fotos guardadas: se siguen pudiendo ver.
  if (rol) {
    var conFoto = leerPermisos().filter(function (x) { return x.tieneEvidencia; });
    if (evidenciaActiva(cfg) || conFoto.some(function (x) { return !x.pideConstancia; })) r.veEvidencia = puedeVerEvidencia(cfg, quienPide(p || {}));
    if (gestionFotoObligatoria(cfg) || conFoto.some(function (x) { return x.pideConstancia; })) r.veConstancia = puedeVerConstancia(cfg, quienPide(p || {}), null);
  }
  // El jefe de área recibe lo mismo, pero solo de la gente de sus áreas
  if (rol === 'area') {
    var amb = ambitoDe(p || {});
    if (!amb) return r;
    var mio = function (x) { return !!amb.ids[String(x.empId)]; };
    r.emp = leerPersonal().filter(function (e) { return !!amb.ids[e.id]; });
    r.aus = leerAusencias().filter(mio);
    // Sin `dispositivos` (el celular de cada persona): ninguna pantalla del jefe de área lo usa
    r.dispositivosFilas = null;
    r.alertas = leerAlertas(60).filter(mio);
    filasBloqueosParaPanel(cfg, r);
    r.permisos = leerPermisos().filter(mio);
    r.programacion = leerProgramacion().filter(mio);
    r.notasProg = [];
    r.jefes = [];
    r.rol = 'area';
    r.ambito = { areas: amb.areas, empId: amb.empId };
  }
  return r;
}

/* ══════════════════════════════════════════════════════════════
   VINCULACIÓN POR DISPOSITIVO
   Cada persona queda atada al primer celular desde el que marca. Desde otro,
   el servidor rechaza. Evita que alguien marque por un compañero.
   No evita que le presten el celular desbloqueado: eso no lo resuelve el software.
   ══════════════════════════════════════════════════════════════ */

/* Las alertas recientes, para que el panel las muestre. Se leen al revés: lo
   último que pasó es lo que interesa ver primero. */
function leerAlertas(limite) {
  limite = limite || 60;
  var todas;
  try { todas = filas(HOJA.ale, COLS.ale); } catch (e) { return []; }
  var out = todas.slice(-limite).map(function (a) {
    return {
      fecha: fechaTexto(a.fecha), hora: horaTexto(a.hora),
      tipo: String(a.tipo || ''), empId: String(a.emp_id || ''),
      nombre: String(a.nombre || ''), detalle: String(a.detalle || ''),
      dispositivo: String(a.dispositivo || ''), equipo: String(a.equipo || ''),
      correo: String(a.correo || '')
    };
  });
  return out.reverse();
}

/* ══════════════════════════════════════════════════════════════
   PROGRAMACIÓN DE HORARIOS
   Un horario puesto a mano para una persona y un día. Manda sobre su turno.
   Nace de una necesidad concreta: los domingos la tienda abre todo el día y el
   equipo de ventas se reparte las franjas, unos temprano y otros tarde, algunos
   desde casa. Con un turno fijo por persona eso no se puede expresar.
   ══════════════════════════════════════════════════════════════ */

function leerProgramacionDeHoja() {
  var out;
  try { out = filas(HOJA.pro, COLS.pro); } catch (e) { return []; }
  return out.filter(function (f) { return f.emp_id && f.fecha; }).map(function (f) {
    var ent = horaTexto(f.entrada);
    return {
      // Las filas cargadas antes de que existieran los tramos no traen id. Se les
      // arma uno estable a partir de persona, día y hora de entrada, para poder
      // seguir editándolas y borrándolas como a las nuevas.
      id: String(f.id || ('G' + f.emp_id + fechaTexto(f.fecha) + ent)),
      empId: String(f.emp_id), nombre: String(f.nombre || ''),
      fecha: fechaTexto(f.fecha), entrada: ent, salida: horaTexto(f.salida),
      modalidad: String(f.modalidad || 'PRESENCIAL').toUpperCase(), nota: String(f.nota || ''),
      // Vacío cuenta como PUBLICADO: lo que ya estaba cargado antes de que
      // existieran los estados seguía en pie, y no debe desaparecer del cuadro.
      estado: String(f.estado || 'PUBLICADO').toUpperCase(),
      validadoPor: String(f.validado_por || ''), validadoEl: fechaTexto(f.validado_el)
    };
  });
}

/** Las notas al pie del horario, todas. Son pocas: una semana tiene tres o cuatro.
    Por la memoria: solo las escribe guardarNotasProg(), que llama a olvidar(). */
function leerNotasProg() { return memo('memo_not', leerNotasProgDeHoja); }

function leerNotasProgDeHoja() {
  var out;
  try { out = filas(HOJA.not, COLS.not); } catch (e) { return []; }
  return out.filter(function (f) { return f.semana && String(f.texto || '').trim(); })
            .map(function (f) {
    return { semana: fechaTexto(f.semana), area: String(f.area || ''),
             texto: String(f.texto || ''), autor: String(f.autor || '') };
  });
}

/**
 * Reemplaza las notas de una semana y un área. Llegan todas juntas desde el panel,
 * así que se borra lo que había y se escribe lo que vino: es la única forma de que
 * borrar una nota en el panel la borre de verdad aquí.
 */
function guardarNotasProg(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var semana = fechaTexto(p.semana), area = String(p.area || '');
  if (!semana) return { ok: false, error: 'Falta la semana.' };
  var lista = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : [];

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = asegurarColumnas(HOJA.not, COLS.not);
    var cab = cabDe(HOJA.not, COLS.not);
    var datos = h.getDataRange().getValues();
    var cSem = cab.indexOf('semana'), cAre = cab.indexOf('area');

    var borrar = [];
    for (var i = 1; i < datos.length; i++) {
      if (fechaTexto(datos[i][cSem]) === semana && String(datos[i][cAre] || '') === area) {
        borrar.push(i + 1);
      }
    }
    borrar.sort(function (x, y) { return y - x; });
    for (var b = 0; b < borrar.length; b++) h.deleteRow(borrar[b]);

    var n = 0;
    for (var k = 0; k < lista.length; k++) {
      var texto = String(lista[k] == null ? '' : lista[k]).trim();
      if (!texto) continue;
      anexar(h, HOJA.not, COLS.not, {
        ts_servidor: new Date(), semana: "'" + semana, area: area,
        texto: texto, autor: String(p.autor || '')
      });
      n++;
    }
    return { ok: true, notas: n };
  } finally { lock.releaseLock(); }
}

/**
 * Endereza los permisos escritos mientras 'hora_fin' estuvo en medio de la lista.
 *
 * Mismo error que en Programación, distinta hoja. Durante esas horas la hora de fin
 * se escribió bajo 'motivo', el motivo bajo 'estado' y el estado bajo 'resuelto_por'.
 * Un permiso así pedido queda invisible para administración: nunca figura como
 * PENDIENTE, así que nadie lo aprueba ni lo rechaza y la persona se queda esperando
 * una respuesta que no va a llegar.
 *
 * Se reconoce porque en 'estado' hay algo que no es PENDIENTE, APROBADO ni RECHAZADO.
 * Ninguna fila sana puede tener otra cosa ahí.
 */
function repararPermisos() {
  var h = hoja(HOJA.per, COLS.per);
  var datos = h.getDataRange().getValues();
  if (datos.length < 2) return { reparados: 0, revisados: 0 };

  var cab = datos[0].map(function (x) { return String(x == null ? '' : x).trim(); });
  var cEstado = cab.indexOf('estado');
  if (cEstado < 0) return { reparados: 0, revisados: 0 };

  // El orden exacto en que se escribieron esas filas.
  var ORDEN_VIEJO = ['ts_servidor', 'id', 'emp_id', 'nombre', 'tipo', 'fecha', 'hora',
                     'hora_fin', 'motivo', 'estado', 'resuelto_por', 'resuelto_el', 'comentario'];
  var SANOS = ['PENDIENTE', 'APROBADO', 'RECHAZADO', ''];

  var reparados = 0, ejemplo = null;
  for (var i = 1; i < datos.length; i++) {
    var v = datos[i];
    if (!String(v[1] || '').trim()) continue;                 // fila sin id: no es un permiso
    var est = String(v[cEstado] || '').trim().toUpperCase();
    if (SANOS.indexOf(est) >= 0) continue;

    var obj = {};
    for (var k = 0; k < ORDEN_VIEJO.length && k < v.length; k++) obj[ORDEN_VIEJO[k]] = v[k];
    obj.fecha    = "'" + fechaTexto(obj.fecha);
    obj.hora     = "'" + horaTexto(obj.hora);
    obj.hora_fin = "'" + horaTexto(obj.hora_fin);
    if (!obj.estado) obj.estado = 'PENDIENTE';

    h.getRange(i + 1, 1, 1, cab.length).setValues([filaSegunCab(cab, obj)]);
    if (!ejemplo) ejemplo = String(obj.nombre) + ' · ' + String(obj.tipo) + ' · ' + fechaTexto(v[5]);
    reparados++;
  }
  return { reparados: reparados, revisados: datos.length - 1, ejemplo: ejemplo };
}

/**
 * Endereza las filas de Programación que quedaron corridas una columna.
 *
 * La hoja se creó antes de que los tramos tuvieran id. Al agregarse esa columna
 * quedó al final —es lo que hace asegurarColumnas cuando no reconoce el orden—
 * pero las filas se siguieron armando en el orden de COLS. Resultado: desde la
 * segunda columna en adelante cada valor cayó bajo el título de al lado. El
 * nombre quedó bajo 'fecha', la entrada bajo 'salida', la modalidad bajo 'nota'.
 * En la práctica el horario de la semana se leía como un disparate, y a quien
 * estaba programado desde casa el sistema le seguía exigiendo ubicación.
 *
 * Se reconoce una fila corrida porque bajo 'emp_id' hay un id de tramo —G y una
 * marca de tiempo— en vez de un código de persona. Los valores están en el orden
 * de COLS empezando en la primera columna, así que se releen de ahí y se
 * reescriben por título. Correrlo dos veces no hace daño: la segunda no encuentra
 * ninguna.
 */
function repararProgramacion() {
  var h = hoja(HOJA.pro, COLS.pro);
  var datos = h.getDataRange().getValues();
  if (datos.length < 2) return { ok: true, reparadas: 0, revisadas: 0 };

  var cab = datos[0].map(function (x) { return String(x == null ? '' : x).trim(); });
  var cEmp = cab.indexOf('emp_id');
  if (cEmp < 0) return { ok: false, error: 'La hoja Programacion no tiene columna emp_id.' };

  var esIdDeTramo = /^G\d{13,}$/;
  var reparadas = 0, ejemplo = null;

  for (var i = 1; i < datos.length; i++) {
    var v = datos[i];
    if (!esIdDeTramo.test(String(v[cEmp] || '').trim())) continue;

    var obj = {};
    for (var k = 0; k < COLS.pro.length && k < v.length; k++) obj[COLS.pro[k]] = v[k];
    // Fechas y horas vuelven como texto para que la hoja no las reinterprete.
    obj.fecha   = "'" + fechaTexto(obj.fecha);
    obj.entrada = "'" + horaTexto(obj.entrada);
    obj.salida  = "'" + horaTexto(obj.salida);

    h.getRange(i + 1, 1, 1, cab.length).setValues([filaSegunCab(cab, obj)]);
    if (!ejemplo) ejemplo = obj.nombre + ' ' + fechaTexto(v[4]) + ' ' + horaTexto(v[5]);
    reparadas++;
  }
  return { ok: true, reparadas: reparadas, revisadas: datos.length - 1, ejemplo: ejemplo };
}

/** Las dos reparaciones juntas: es una sola llamada desde el panel. */
function repararTodo() {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var pro = repararProgramacion();
  var per = repararPermisos();
  return { ok: true, programacion: pro, permisos: per };
}

/**
 * Los tramos de una persona ese día, en orden.
 *
 * Son varios a propósito: el equipo de ventas parte la jornada. Brunella entra a
 * las 6 desde su casa y a las 9 se viene a la oficina hasta las 3. Eso son dos
 * tramos del mismo día con modalidades distintas, y con un solo horario por día
 * no había forma de expresarlo ni de saber cuándo exigirle ubicación.
 */
function segmentosDe(prog, empId, fecha) {
  var out = [];
  for (var i = 0; i < prog.length; i++) {
    var a = prog[i];
    if (String(a.empId) === String(empId) && a.fecha === fecha && a.entrada && a.salida) out.push(a);
  }
  out.sort(function (x, y) { return x.entrada < y.entrada ? -1 : 1; });
  return out;
}

/** El tramo que cubre esa hora. Si no cae en ninguno, el más cercano. */
function segmentoEn(prog, empId, fecha, hora, soloPublicados) {
  var segs = segmentosDe(prog, empId, fecha).filter(function (s) {
    return !soloPublicados || s.estado !== 'BORRADOR';
  });
  if (!segs.length) return null;
  var m = aMin(hora);
  for (var i = 0; i < segs.length; i++) {
    if (m >= aMin(segs[i].entrada) && m <= aMin(segs[i].salida)) return segs[i];
  }
  // Fuera de todos: se toma el más cercano, para no exigir ubicación a quien marca
  // unos minutos antes de empezar su tramo desde casa.
  var mejor = segs[0], dist = Math.abs(m - aMin(segs[0].entrada));
  for (var j = 1; j < segs.length; j++) {
    var d = Math.min(Math.abs(m - aMin(segs[j].entrada)), Math.abs(m - aMin(segs[j].salida)));
    if (d < dist) { dist = d; mejor = segs[j]; }
  }
  return mejor;
}

/** La jornada completa del día: de la primera entrada a la última salida. */
function jornadaProgramada(prog, empId, fecha) {
  var segs = segmentosDe(prog, empId, fecha).filter(function (s) { return s.estado !== 'BORRADOR'; });
  if (!segs.length) return null;
  var ent = segs[0].entrada, sal = segs[0].salida;
  for (var i = 1; i < segs.length; i++) {
    if (segs[i].entrada < ent) ent = segs[i].entrada;
    if (segs[i].salida > sal) sal = segs[i].salida;
  }
  return { in: ent, out: sal, tramos: segs };
}

/**
 * Guarda o borra asignaciones. Llega una lista de {empId, fecha, entrada, salida,
 * modalidad, nota}; si entrada o salida vienen vacías, esa asignación se borra y
 * la persona vuelve a su turno normal ese día.
 * Solo se toca lo que llega: no se reescribe la hoja entera, para que dos personas
 * programando a la vez no se pisen el trabajo.
 */
function guardarProgramacion(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var lista = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : [];
  if (!lista.length) return { ok: true, guardados: 0, borrados: 0 };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = asegurarColumnas(HOJA.pro, COLS.pro);
    var datos = h.getDataRange().getValues();
    var cab = datos[0];
    var cId = cab.indexOf('id'), cEmp = cab.indexOf('emp_id');
    var cFecha = cab.indexOf('fecha'), cEnt = cab.indexOf('entrada');

    // Cada tramo se localiza por su id. Las filas viejas no lo tienen, así que
    // también se indexan por persona+día+hora de entrada, que es como se les
    // fabrica el id al leerlas.
    var donde = {};
    for (var i = 1; i < datos.length; i++) {
      var idFila = String(datos[i][cId] || '');
      var alt = 'G' + datos[i][cEmp] + fechaTexto(datos[i][cFecha]) + horaTexto(datos[i][cEnt]);
      if (idFila) donde[idFila] = i + 1;
      donde[alt] = i + 1;
    }

    var guardados = 0, borrar = [];
    for (var k = 0; k < lista.length; k++) {
      var a = lista[k];
      var id = String(a.id || '');
      var fila = id ? donde[id] : null;
      var vacia = !a.entrada || !a.salida;

      if (vacia) { if (fila) borrar.push(fila); continue; }

      // Un tramo nuevo estrena id; uno que ya existía conserva el suyo.
      if (!id) id = 'G' + new Date().getTime() + Math.floor(Math.random() * 900 + 100);

      var valores = filaSegunCab(cab, {
        ts_servidor: new Date(), id: id, emp_id: String(a.empId), nombre: String(a.nombre || ''),
        fecha: "'" + fechaTexto(a.fecha), entrada: "'" + horaTexto(a.entrada),
        salida: "'" + horaTexto(a.salida),
        modalidad: String(a.modalidad || 'PRESENCIAL').toUpperCase(), nota: String(a.nota || ''),
        estado: String(a.estado || 'BORRADOR').toUpperCase(),
        validado_por: String(a.validadoPor || ''),
        validado_el: a.validadoEl ? "'" + fechaTexto(a.validadoEl) : ''
      });
      if (fila) h.getRange(fila, 1, 1, valores.length).setValues([valores]);
      else      h.appendRow(valores);
      guardados++;
    }

    // De abajo hacia arriba: borrar filas no corre las que faltan por borrar
    borrar.sort(function (x, y) { return y - x; });
    for (var b = 0; b < borrar.length; b++) h.deleteRow(borrar[b]);

    return { ok: true, guardados: guardados, borrados: borrar.length };
  } finally { lock.releaseLock(); }
}

/* ══════════════════════════════════════════════════════════════
   PERMISOS
   La persona pide desde la app; administración aprueba o rechaza en el panel.
   Un permiso aprobado no borra lo que pasó: la hora real se sigue registrando.
   Lo que cambia es cómo se cuenta —una tardanza justificada deja de sumar— y
   que quede escrito quién lo autorizó.
   ══════════════════════════════════════════════════════════════ */

var TIPOS_PERMISO = ['TARDANZA', 'SALIDA_ANTES', 'DIA', 'CASA', 'JORNADA', 'SALIDA_OLVIDO', 'ENTRADA_FALLIDA',
                     'ENTRADA_OLVIDO', 'GESTION'];

function leerPermisosDeHoja() {
  var out;
  try { out = filas(HOJA.per, COLS.per); } catch (e) { return []; }
  return out.filter(function (f) { return f.id; }).map(function (f) {
    var o = {
      id: String(f.id), empId: String(f.emp_id), nombre: String(f.nombre || ''),
      tipo: String(f.tipo || ''), fecha: fechaTexto(f.fecha),
      hora: horaTexto(f.hora), horaFin: horaTexto(f.hora_fin),
      motivo: String(f.motivo || ''), estado: String(f.estado || 'PENDIENTE'),
      resueltoPor: String(f.resuelto_por || ''), resueltoEl: fechaTexto(f.resuelto_el),
      comentario: String(f.comentario || ''),
      adjunto: String(f.adjunto || ''),
      vistoJefe: String(f.visto_jefe || '').toUpperCase() === 'SI',
      vistoJefePor: String(f.visto_jefe_por || ''), vistoJefeEl: fechaTexto(f.visto_jefe_el),
      resueltoUsuario: String(f.resuelto_usuario || '')
    };
    // v27: solo si se pidió sin la anticipación exigida (las filas viejas no lo traen)
    if (String(f.sin_aviso || '').toUpperCase() === 'SI') { o.sinAviso = true; o.diasAviso = Number(f.dias_aviso) || 0; }
    if (f.constancia_celular) o.constancia = String(f.constancia_celular);
    // Gestión externa pedida por adelantado: no escribe marca, habilita la de ese día
    if (o.tipo === 'GESTION' && gestionAdelantada(f.ts_servidor, o.fecha, o.hora)) o.porMarcar = true;
    // Incidencias: solo los campos compactos y solo en las filas que los tienen. La
    // ubicación, el celular y la evidencia no entran aquí: esto va a la memoria
    // compartida (100 KB) y a «mios», que abre con solo el DNI.
    if (f.incidencia) {
      o.incidencia = String(f.incidencia);
      if (f.incidencia_motivo) o.incidenciaMotivo = String(f.incidencia_motivo);
      if (String(f.cuenta_tope || '').toUpperCase() === 'SI') o.cuentaTope = true;
      if (f.tope_n) o.topeN = String(f.tope_n).replace(/^'/, '');
      if (String(f.requiere_previa || '').toUpperCase() === 'SI') o.requierePrevia = true;
      if (f.intentos) o.intentos = String(f.intentos).replace(/^'/, '').slice(0, 60);
      // La foto de más de evidenciaDias va a la papelera y la celda dice «papelera FECHA»
      if (f.evidencia) { if (/^'?papelera/.test(String(f.evidencia))) o.evidenciaBorrada = true; else o.tieneEvidencia = true; }
      // Sin foto todavía: cuándo se pidió, para que el panel diga «sin evidencia» pasado el plazo
      else if (pidioFotoFila_(f) &&
               Object.prototype.toString.call(f.ts_servidor) === '[object Date]') {
        o.pedidoEl = Utilities.formatDate(f.ts_servidor, TZ, 'yyyy-MM-dd HH:mm');
      }
    }
    // Gestión con constancia (gestionFoto): llegó, se borró o falta («constancia pendiente»)
    else if (pideConstanciaFila_(f)) {
      o.pideConstancia = true;
      if (f.evidencia) { if (/^'?papelera/.test(String(f.evidencia))) o.evidenciaBorrada = true; else o.tieneEvidencia = true; }
      else if (Object.prototype.toString.call(f.ts_servidor) === '[object Date]') {
        o.pedidoEl = Utilities.formatDate(f.ts_servidor, TZ, 'yyyy-MM-dd HH:mm');
        if (GESTION_FOTO_DESPUES && o.porMarcar) o.fotoHasta = o.fecha + ' 23:59';      // pedida antes de su hora (limiteFoto_)
      }
    }
    if (f.memorandum) o.memorandum = String(f.memorandum).split(' ')[0];
    // Día de campo: el plan y la hora de «Llegué» (la ubicación, solo para el panel: ver sinConstancia)
    if (o.tipo === 'CAMPO') campoEnPermiso_(o, f);
    return o;
  });
}

/** Un permiso aprobado de cierto tipo para esa persona y esa fecha, o null. */
function permisoAprobado(empId, fecha, tipo) {
  var todos = leerPermisos();
  for (var i = 0; i < todos.length; i++) {
    var p = todos[i];
    if (p.estado === 'APROBADO' && String(p.empId) === String(empId) &&
        p.fecha === fecha && p.tipo === tipo) return p;
  }
  return null;
}

/** La pide el propio colaborador desde la app, sin clave. */
function pedirPermiso(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var emps = leerPersonal();
  var emp = buscarEmp(emps, p.ident || p.dni || '');
  if (!emp)        return { ok: false, motivo: 'no_encontrado',
                            error: 'No encontramos ese dato en el registro de personal.' };
  if (!emp.activo) return { ok: false, motivo: 'inactivo', error: 'Ese colaborador ya no está activo.' };

  var tipo = String(p.tipo || '').toUpperCase();
  // Día de campo: solo con controlCampo encendido; apagado se rechaza como un tipo desconocido, igual que antes
  var esCampo = tipo === 'CAMPO' && controlActivo(leerConfig(), 'controlCampo');
  if ((TIPOS_PERMISO.indexOf(tipo) < 0 && !esCampo) || (tipo === 'GESTION' && !controlActivo(leerConfig(), 'controlGestion'))) {
    return { ok: false, error: 'Tipo de permiso no válido.' };
  }

  var fecha = fechaTexto(p.fecha || '');
  var hoy = ahoraISO().fecha;
  if (!fecha) return { ok: false, error: 'Indica la fecha del permiso.' };
  // El mismo pedido otra vez, porque a la app no le llegó la respuesta: se le devuelve el suyo, con su foto por enviar
  var otraVez = reintentoDePedido_(emp, tipo, fecha, p);
  if (otraVez) return otraVez;
  // Los permisos se piden antes o el mismo día. La excepción es JORNADA, que es
  // justamente para el día que ya pasó y no se marcó: sirve para regularizarlo
  // sin que administración tenga que cargarlo a mano. Se limita a una semana para
  // que no se conviertan en un cajón de sastre para justificar faltas viejas.
  // El descanso médico se avisa cuando ya empezó: se admite hasta 3 días atrás.
  // Llega como DIA con la marca "[Descanso médico]" al inicio del motivo.
  var esMedico = tipo === 'DIA' && String(p.motivo || '').indexOf('[Descanso médico]') === 0;
  if (esMedico && fecha < hoy) {
    var tope3 = new Date(new Date(hoy + 'T12:00:00').getTime() - 3 * 86400000);
    if (fecha < Utilities.formatDate(tope3, TZ, 'yyyy-MM-dd')) {
      return { ok: false, motivo: 'muy_viejo',
               error: 'El descanso médico se puede registrar hasta 3 días después. Habla con Administración.' };
    }
  }
  var haciaAtras = (tipo === 'JORNADA' || tipo === 'SALIDA_OLVIDO' || tipo === 'ENTRADA_FALLIDA' ||
                    tipo === 'ENTRADA_OLVIDO' || tipo === 'GESTION');
  if (!haciaAtras && !esMedico && fecha < hoy) {
    return { ok: false, motivo: 'fecha_pasada',
             error: 'No se puede pedir un permiso para un día que ya pasó. Habla con Administración.' };
  }
  if (tipo === 'SALIDA_OLVIDO') {
    // La salida que no se marcó: la persona solo la PIDE; se registra al aprobarse.
    if (fecha > hoy) return { ok: false, error: 'Solo se puede corregir un día que ya pasó.' };
    var tope2 = new Date(new Date(hoy + 'T12:00:00').getTime() - 7 * 86400000);
    if (fecha < Utilities.formatDate(tope2, TZ, 'yyyy-MM-dd')) {
      return { ok: false, motivo: 'muy_viejo',
               error: 'Solo se pueden corregir salidas de los últimos 7 días. Habla con Administración.' };
    }
    if (!p.hora) return { ok: false, error: 'Indica a qué hora saliste.' };
  }
  /* La entrada que no se marcó a tiempo: llegó a las 9:00 y marcó a las 11:00, o
     todavía no marca. Se PIDE con la hora real de llegada y se corrige al aprobarse. */
  if (tipo === 'ENTRADA_OLVIDO') {
    var e = validarEntradaOlvido(emp, fecha, horaTexto(p.hora || ''), hoy);
    if (e) return { ok: false, motivo: e.motivo || '', error: e.error };
  }
  /* "No pude marcar mi entrada": la persona está en el trabajo y la app no la deja
     marcar (GPS, celular cambiado…) y nadie le responde. Deja constancia de la
     hora de llegada —la del servidor, no una que escriba— y con eso ya puede
     marcar su salida. Al aprobarse se registra la entrada. */
  if (tipo === 'ENTRADA_FALLIDA') {
    if (fecha !== hoy) return { ok: false, error: 'Solo se puede registrar la llegada de hoy.' };
    p.hora = ahoraISO().hora;
    var yaPedida = leerPermisos().some(function (x) {
      return String(x.empId) === emp.id && x.tipo === 'ENTRADA_FALLIDA' && x.fecha === hoy && x.estado !== 'RECHAZADO';
    });
    if (yaPedida) return { ok: false, error: 'Ya registraste tu llegada de hoy. Ahora puedes marcar tu salida.' };
  }
  // Gestión externa (controlGestion): hora, lugar y motivo se validan juntos
  var gestion = tipo === 'GESTION' ? validarGestion(emp, fecha, p, hoy) : null;
  if (gestion && gestion.error) return { ok: false, motivo: gestion.motivo || '', error: gestion.error };
  if (gestion) { p.hora = gestion.hora; p.horaFin = ''; p.motivo = gestion.texto; }
  // Día de campo (controlCampo): el plan se valida entero aquí, nunca solo en la app
  var campo = esCampo ? validarCampo_(emp, fecha, p, hoy) : null;
  if (campo && campo.error) return { ok: false, motivo: campo.motivo || '', error: campo.error };
  if (campo) { p.hora = campo.hora; p.horaFin = ''; p.motivo = campo.texto; }
  var constancia = tipo === 'ENTRADA_FALLIDA' ? constanciaCelular(emp, p) : gestion ? constanciaGestion(emp, p) : campo ? constanciaCampo_(emp, p) : '';
  // La ubicación de una gestión se ve solo en el panel: a los correos va solo de quién es el celular
  var constanciaCorreo = gestion ? constancia.split(' · ')[0] : constancia;
  if (tipo === 'JORNADA') {
    if (fecha > hoy) return { ok: false, error: 'Solo se puede registrar una jornada ya trabajada.' };
    var tope = new Date(new Date(hoy + 'T12:00:00').getTime() - 7 * 86400000);
    if (fecha < Utilities.formatDate(tope, TZ, 'yyyy-MM-dd')) {
      return { ok: false, motivo: 'muy_viejo',
               error: 'Solo se pueden registrar jornadas de los últimos 7 días. Habla con Administración.' };
    }
    if (!p.hora || !p.horaFin) {
      return { ok: false, error: 'Indica desde qué hora hasta qué hora trabajaste.' };
    }
    if (aMin(horaTexto(p.horaFin)) <= aMin(horaTexto(p.hora))) {
      return { ok: false, error: 'La hora de salida debe ser posterior a la de entrada.' };
    }
  }

  var motivo = String(p.motivo || '').trim();
  if (motivo.length < 4) return { ok: false, error: 'Escribe el motivo del permiso.' };

  // El descanso médico exige la foto del certificado. Llega como imagen en el
  // primer día del pedido; los demás días traen el enlace que se devolvió.
  var adjuntoUrl = '';
  if (p.adjuntoUrl && /^https:\/\/(drive|docs)\.google\.com\//.test(String(p.adjuntoUrl))) {
    adjuntoUrl = String(p.adjuntoUrl);
  }
  // Los días siguientes de un descanso médico cuya foto no se pudo guardar en el
  // primero llegan sin foto (el celular no la vuelve a subir). Se aceptan solo si ya
  // hay una solicitud pendiente de esa persona, con el mismo motivo y sin certificado.
  var sinFotoAceptada = false;
  if (esMedico && !adjuntoUrl && !p.adjunto && String(p.fotoFallida) === 'true') {
    sinFotoAceptada = leerPermisosDeHoja().some(function (x) {
      return String(x.empId) === emp.id && x.estado === 'PENDIENTE' && x.motivo === motivo && !x.adjunto;
    });
  }
  if (esMedico && !adjuntoUrl && !p.adjunto && !sinFotoAceptada) {
    return { ok: false, motivo: 'sin_certificado', error: 'Adjunta la foto del certificado médico.' };
  }

  // v27 (interruptor controlCasa): trabajar desde casa es una excepción que se
  // pide con anticipación; con menos aviso solo como emergencia, y queda marcado.
  var cfgPer = tipo === 'CASA' ? leerConfig() : null;
  var casa = null;
  if (cfgPer && controlActivo(cfgPer, 'controlCasa')) {
    casa = reglaCasa(emp, fecha, hoy, p, cfgPer);
    if (casa.error) return { ok: false, motivo: casa.motivo, error: casa.error };
    // Con el aviso en horas, cuántas hubo queda escrito delante del motivo (sin columnas nuevas)
    motivo = etiquetaHorasCasa(casa) + motivo;
    if (casa.sinAviso) motivo = '[Sin aviso] ' + motivo;
  }

  // Incidencias (interruptor controlIncidencias): la copia de B2 reemplaza a los
  // correos de siempre de esta solicitud. Apagado, plan es null y nada cambia.
  var cfgInc = leerConfig();
  // Gestión con constancia: la foto llega después (accion 'evidencia'); el pedido no la espera
  var conConstancia = !!gestion && gestionFotoObligatoria(cfgInc);
  var plan = planCopia(cfgInc, emp, tipo);
  var llegada = ahoraISO();
  // Etapa 2: celular, ubicación y motivo de la incidencia, fuera del candado. El
  // conteo del tope va dentro, con la hoja recién leída. Apagado, inc es null.
  var inc = incidenciasActivas(cfgInc) ? prepararIncidencia(cfgInc, emp, emps, tipo, casa, p, fecha) : null;
  if (inc && inc.rechazo) return inc.rechazo;

  // La foto se guarda en Drive ANTES de tomar el candado: subirla tarda varios
  // segundos y, mientras el candado está tomado, nadie puede marcar. Una foto mal
  // hecha se rechaza como siempre; si lo que falla es Drive, la solicitud se
  // registra igual, sin foto, y se avisa a la persona y a Administración.
  // (Va después de las incidencias: lo que ellas rechazan no sube nada.)
  var falloAdjunto = '';
  if (p.adjunto && !adjuntoUrl) {
    var fotoMala = fotoInvalida(String(p.adjunto));
    if (fotoMala) return { ok: false, error: 'No se pudo guardar la foto: ' + fotoMala };
    // Si ya hay una solicitud pendiente igual (doble toque, o reintento tras cortarse
    // la espera) no se sube nada: dentro del candado se devuelve esa. Se lee la hoja
    // directo, sin memoria, para no dejarle una copia vieja a la comprobación de dentro.
    var yaPedidoAntes = leerPermisosDeHoja().some(function (x) {
      return String(x.empId) === emp.id && x.fecha === fecha && x.tipo === tipo && x.estado === 'PENDIENTE';
    });
    if (!yaPedidoAntes) {
      try { adjuntoUrl = guardarAdjunto(emp, fecha, String(p.adjunto)); }
      catch (e) { falloAdjunto = (e && e.message ? e.message : String(e)) || 'sin detalle'; }
    }
  }

  // Los correos se mandan DESPUÉS de soltar el candado: cada uno tarda alrededor de
  // un segundo, y mientras el candado está tomado nadie puede marcar.
  var correos = [];
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // Los dos intentos pueden venir casi juntos: el primero acaba de escribir mientras este esperaba el candado
    otraVez = reintentoDePedido_(emp, tipo, fecha, p);
    if (otraVez) return otraVez;
    // Una sola solicitud viva por persona, día y tipo: si no, se acumulan
    // duplicados de quien toca el botón dos veces y administración no sabe cuál resolver.
    // (Incidencias: con la hoja recién leída. La memoria se leyó antes del candado
    // y no ve lo que otro pedido escribió mientras este esperaba.)
    var perLock = (inc || gestion || campo) ? leerPermisosDeHoja() : null;
    var yaHay = (perLock || leerPermisos()).filter(function (x) {
      return String(x.empId) === emp.id && x.fecha === fecha &&
             x.tipo === tipo && x.estado === 'PENDIENTE';
    });
    if (yaHay.length) {
      return { ok: true, duplicado: true, permiso: campoSinTextos_(sinConstancia(yaHay[0])),
               aviso: 'Ya tienes una solicitud pendiente para ese día.' };
    }
    if (gestion && gestion.porMarcar) {
      var yaAprobada = perLock.filter(function (x) {
        return String(x.empId) === emp.id && x.tipo === 'GESTION' && x.fecha === fecha && x.hora === gestion.hora &&
               x.porMarcar && x.estado === 'APROBADO';
      })[0];
      if (yaAprobada) return { ok: true, duplicado: true, permiso: sinConstancia(yaAprobada),
                               aviso: 'Ya tienes aprobada esa gestión: ese día marca tu entrada desde donde estés.' };
    }
    // Un solo día de campo vigente por persona y día (el pendiente ya lo devolvió yaHay)
    if (campo) {
      var campoVigente = perLock.filter(function (x) {
        return String(x.empId) === emp.id && x.tipo === 'CAMPO' && x.fecha === fecha && x.estado === 'APROBADO';
      })[0];
      if (campoVigente) return { ok: true, duplicado: true, permiso: campoSinTextos_(sinConstancia(campoVigente)),
                                 aviso: 'Ya tienes aprobado un día de campo para ese día.' };
    }
    if (inc && tipo === 'ENTRADA_FALLIDA' && perLock.some(function (x) {
      return String(x.empId) === emp.id && x.tipo === 'ENTRADA_FALLIDA' && x.fecha === fecha && x.estado !== 'RECHAZADO';
    })) return { ok: false, error: 'Ya registraste tu llegada de hoy. Ahora puedes marcar tu salida.' };

    if (casa && numeroCfg(cfgPer, 'casaTopeMes', 0, false) > 0) {
      var errTope2 = topeCasa(emp, fecha, cfgPer, leerPermisosDeHoja());
      if (errTope2) return { ok: false, motivo: 'tope_casa', error: errTope2 };
    }

    var conCopia = !!plan && String(p.sinCorreo) !== 'true';
    var h = asegurarColumnas(HOJA.per, campo ? colsCampo('per') : (plan || inc || conConstancia) ? colsInc('per') : casa ? colsV27('per') : COLS.per);
    var colsDeInc = inc ? cerrarIncidencia(cfgInc, emp, fecha, inc, perLock) : {};
    var envCopia = conCopia ? envioCopia(plan) : null;
    var id = 'P' + new Date().getTime() + Math.floor(Math.random() * 900 + 100);
    var colsConst = conConstancia ? { requiere_motivo: 'CONSTANCIA', dispositivo: String(p.deviceId || '').slice(0, 60) } : {};
    var pideFoto = conConstancia || !!(inc && inc.pideFoto);
    // El identificador de este pedido (al azar, lo pone la app) espera en evidencia_meta hasta que llegue la foto
    if (pideFoto && pidPedido_(p)) colsConst.evidencia_meta = 'pedido:' + pidPedido_(p);
    if (campo) colsConst.campo_plan = campo.json;
    anexar(h, HOJA.per, COLS.per, mezclar(mezclar(colsDeInc, colsConst), {
      // En una gestión, el momento del pedido decide si se adelantó (gestionAdelantada)
      ts_servidor: gestion ? gestion.pedida : new Date(), id: id, emp_id: emp.id, nombre: emp.nombre, tipo: tipo,
      fecha: "'" + fecha, hora: "'" + horaTexto(p.hora || ''),
      hora_fin: "'" + horaTexto(p.horaFin || ''), motivo: motivo,
      estado: 'PENDIENTE', resuelto_por: '', resuelto_el: '', comentario: '',
      adjunto: adjuntoUrl, visto_jefe: '', visto_jefe_por: '', visto_jefe_el: '',
      // Con foto, también la emergencia en casa anota si el celular es el vinculado de la persona
      constancia_celular: constancia || (inc && inc.pideFoto ? constanciaCelular(emp, p) : ''),
      sin_aviso: casa ? (casa.sinAviso ? 'SI' : 'NO') : '', dias_aviso: casa ? casa.dias : '',
      copias: envCopia ? envCopia.texto : ''
    }));

    if (plan) {
      // B2: una sola copia en lugar de los tres correos de siempre. Un pedido de
      // varios días llega como una solicitud por día: copia solo con la primera.
      if (conCopia) correos.push(function () {
        var res = avisarSolicitud(cfgInc, emp, plan, envCopia, {
          tipo: tipo, fecha: fecha, hora: horaTexto(p.hora || ''), horaFin: horaTexto(p.horaFin || ''),
          llegada: llegada.fecha + ' ' + llegada.hora, motivo: motivo,
          senales: senalesIncidencia(inc, casa), tope: inc ? inc.topeTexto : '',
          topeQue: inc ? inc.topeQue : '',
          constancia: constanciaCorreo, falloAdjunto: falloAdjunto,
          estadoTexto: inc && inc.previa
            ? 'Requiere aprobación previa (' + inc.motivos.join(', ') + '): ' +
              (tipo === 'ENTRADA_FALLIDA' ? 'la llegada no cuenta hasta que se apruebe.' : 'no tiene efecto hasta que se apruebe.')
            : inc && inc.memorandum === 'CORRESPONDE' ? 'Corresponde memorándum: ' + inc.n + ' olvidos de salida ' + inc.periodo +
              ' (días ' + listaDias(inc.dias) + ').'
            : inc && inc.memorandum === 'NO_APLICA' ? 'Pasó el tope de olvidos de salida, pero no está en planilla: el memorándum no aplica.'
            : gestion ? gestion.efecto : campo ? campo.efecto : '' });
        if (res.cambio) anotarPermiso(id, { copias: res.texto });
        if (/^falló/.test(res.texto)) {
          registrarAlerta('COPIA DE SOLICITUD FALLÓ', emp, 'La copia de la solicitud del ' + fecha + ' no llegó a todos: ' +
                          res.texto + '. Revisa el correo en Personal o en Configuración (copias de solicitudes).', {}, res.texto);
        }
        // La alerta de casa sin aviso queda igual que con avisarCasa
        if (casa && casa.sinAviso) {
          registrarAlerta('CASA SIN AVISO', emp, 'Pidió trabajar desde casa el ' + fecha + ' con ' + textoAvisoCasa(casa) +
                          ' de anticipación (emergencia).', {}, res.texto);
        }
      });
    } else {
    // Trabajo desde casa: aviso a quien aprueba y a Gerencia (además de lo de siempre)
    if (casa && String(p.sinCorreo) !== 'true') correos.push(avisarCasa.bind(null, cfgPer, emp, fecha, motivo, casa));

    // Un pedido de varios días llega como una solicitud por día: se avisa solo con la primera.
    if (String(p.sinCorreo) !== 'true') correos.push(avisarPorCorreo.bind(null, leerConfig(), 'Nueva solicitud de permiso',
      (constanciaCorreo && constanciaCorreo.indexOf('ALERTA') === 0 ? constanciaCorreo + '\n\n' : '') +
      emp.nombre + ' solicitó un permiso.\n\n' +
      'Tipo: ' + (gestion ? 'Gestión externa' : campo ? 'Día de campo' : tipo) + '\nFecha: ' + fecha + (p.hora ? '\nHora: ' + p.hora : '') + '\n' +
      'Motivo: ' + (gestion || campo ? textoSeguro(motivo) : motivo) + '\n' +
      (gestion ? gestion.efecto + '\n' : campo ? campo.efecto + '\n' : '') +
      (falloAdjunto ? 'Certificado: no se pudo guardar la foto (' + falloAdjunto + '). Pídesela a la persona.\n' : '') +
      (constanciaCorreo ? 'Celular: ' + constanciaCorreo + '\n' : '') + '\n' +
      'Apruébalo o recházalo en el panel, pestaña Permisos.'));

    // Y a su jefe de área, que es quien da el primer visto bueno.
    if (String(p.sinCorreo) !== 'true') correos.push(gestion
      ? avisarJefes.bind(null, emp, 'Gestión externa', fecha, textoSeguro(motivo))
      : campo ? avisarJefes.bind(null, emp, 'Día de campo', fecha, textoSeguro(motivo))
      : avisarJefes.bind(null, emp, tipo, fecha, motivo));
    }

    // Incidencias (B6): pasado el tope de olvidos de salida, correo aparte de
    // «corresponde memorándum». Reemplaza al aviso viejo «desde el tercero».
    if (inc && inc.memorandum === 'CORRESPONDE') correos.push(avisarMemorandum.bind(null, cfgInc, emp, inc, fecha));

    // Olvidos de salida: desde el tercero del mes se avisa al jefe y a Administración
    // y lo mismo con los de entrada, contados aparte.
    // (Con el interruptor encendido se cuentan DÍAS distintos, no solicitudes: el día
    // en que se pidió la misma corrección tres veces contaba tres. El de salida lo
    // reemplaza el memorándum, salvo con memorandumModo = apagado.)
    if (inc && !inc.antes && (tipo === 'ENTRADA_OLVIDO' || (tipo === 'SALIDA_OLVIDO' && inc.memoModo === 'apagado'))) {
      var cOlv = contarIncidencias(emp, fecha, [inc.codigo], cfgInc, perLock, true);
      var nuevoDia = !cOlv.claves[fecha + '|' + inc.codigo];
      var nOlv = cOlv.n + (nuevoDia ? 1 : 0);
      if (nuevoDia && nOlv >= 3) {
        correos.push(avisarOlvidos.bind(null, emp, nOlv, fecha.slice(0, 7), tipo === 'ENTRADA_OLVIDO' ? 'entrada' : 'salida',
                                        inc.periodo === 'este mes' ? '' : inc.periodo));
      }
    } else if (!inc && (tipo === 'SALIDA_OLVIDO' || tipo === 'ENTRADA_OLVIDO')) {
      var mes = fecha.slice(0, 7);
      var olvidos = leerPermisos().filter(function (x) {
        return String(x.empId) === emp.id && x.tipo === tipo && x.fecha.slice(0, 7) === mes;
      }).length + 1;
      if (olvidos >= 3) correos.push(avisarOlvidos.bind(null, emp, olvidos, mes, tipo === 'ENTRADA_OLVIDO' ? 'entrada' : 'salida'));
    }

    var permiso = { id: id, empId: emp.id, nombre: emp.nombre, tipo: tipo,
                    fecha: fecha, motivo: motivo, estado: 'PENDIENTE',
                    hora: horaTexto(p.hora || ''), horaFin: horaTexto(p.horaFin || ''),
                    adjunto: adjuntoUrl };
    if (gestion && gestion.porMarcar) permiso.porMarcar = true;
    if (campo) permiso.campo = campo.plan;
    if (conConstancia) { permiso.pideConstancia = true; permiso.pideEvidencia = true; }
    if (inc) {
      if (inc.memorandum) permiso.memorandum = inc.memorandum;
      // Los mismos campos compactos que leerPermisos (nunca ubicación ni celular)
      permiso.incidencia = inc.codigo;
      if (inc.motivoInc) permiso.incidenciaMotivo = inc.motivoInc;
      if (inc.cuenta) permiso.cuentaTope = true;
      if (inc.topeN) permiso.topeN = inc.topeN;
      if (inc.previa) permiso.requierePrevia = true;
      // Etapa 4: la app manda la foto DESPUÉS, con su propio pedido (accion 'evidencia')
      if (inc.pideFoto) permiso.pideEvidencia = true;
    }
    var resp = { ok: true, permiso: permiso,
                 aviso: inc && inc.previa ? avisoPrevia(inc, tipo, horaTexto(p.hora || ''))
                      : inc && inc.codigo === 'OLVIDO_SALIDA' ? avisoOlvidoSalida(inc)
                      : inc && inc.codigo === 'CASA_EMERGENCIA' && evidenciaActiva(cfgInc) && controlActivo(cfgInc, 'controlCasa')
                        ? 'Pedido de emergencia registrado. Puedes marcar desde casa; RR.HH. lo revisará.'
                      : casa && casa.sinAviso ? casa.aviso
                      : gestion ? gestion.aviso : campo ? campo.aviso : undefined };
    if (falloAdjunto) resp.avisoAdjunto = 'Tu solicitud quedó registrada, pero la foto del certificado no se pudo guardar. ' +
                                          'Envíasela a Administración.';
    return resp;
  } finally {
    lock.releaseLock();
    correos.forEach(function (enviar) { try { enviar(); } catch (e) { } });
  }
}

/* Identificador al azar del pedido, puesto por la app (sin adivinarlo no sirve de nada), o ''. */
function pidPedido_(p) { var v = String(p.pid || ''); return /^[A-Za-z0-9]{20,64}$/.test(v) ? v : ''; }

/**
 * El celular repite un pedido con foto porque no le llegó la primera respuesta: se le devuelve el que ya
 * se registró, para que suba la foto. Solo si coinciden la persona, el tipo, el día, el celular y el
 * identificador al azar que puso la app; con cualquier otra cosa, null y siguen las reglas de siempre.
 */
function reintentoDePedido_(emp, tipo, fecha, p) {
  var pid = pidPedido_(p), dev = String(p.deviceId || '');
  if (!pid || !dev) return null;
  var h = hoja(HOJA.per, COLS.per), ultima = h.getLastRow();
  if (ultima < 2) return null;
  var datos = h.getRange(1, 1, ultima, anchoSeguro(h, 1)).getValues();
  var cab = datos[0].map(function (c) { return String(c == null ? '' : c).trim(); });
  var c = function (k, i) { var j = cab.indexOf(k); return j < 0 ? '' : datos[i][j]; };
  for (var i = datos.length - 1; i >= 1; i--) {
    if (String(c('evidencia_meta', i)) !== 'pedido:' + pid || String(c('emp_id', i)) !== String(emp.id) ||
        String(c('tipo', i)) !== tipo || fechaTexto(c('fecha', i)) !== fecha || !mismoCelular_(c('dispositivo', i), dev)) continue;
    var id = String(c('id', i));
    var x = leerPermisosDeHoja().filter(function (q) { return String(q.id) === id; })[0];
    if (!x) return null;
    x = sinConstancia(x);
    x.pideEvidencia = true;
    return { ok: true, duplicado: true, reintento: true, permiso: x,
             aviso: tipo === 'ENTRADA_FALLIDA'
               ? 'Tu llegada quedó registrada' + (x.hora ? ' a las ' + x.hora : '') + '.' + (x.requierePrevia ? ' RR.HH. tiene que aprobarla para que cuente.' : '')
               : tipo === 'CASA'
               ? 'Tu pedido quedó registrado.' + (x.requierePrevia ? ' RR.HH. tiene que aprobarlo antes de que marques desde casa.' : '')
               : 'Tu solicitud quedó registrada.' };
  }
  return null;
}

/* ¿El celular escrito en la hoja es ese? (la celda puede llevar delante el apóstrofo de texto) */
function mismoCelular_(celda, dev) {
  var limpio = function (v) { return String(v == null ? '' : v).replace(/^'/, ''); };
  return !!dev && limpio(celda) === limpio(String(dev));
}

/** Copia del permiso sin la constancia del celular: es para Administración, no para el celular. */
function sinConstancia(x) {
  if (!x || (!x.constancia && !x.campoUbic)) return x;
  var c = {};
  for (var k in x) if (x.hasOwnProperty(k) && k !== 'constancia' && k !== 'campoUbic') c[k] = x[k];
  return c;
}

/* «No pude marcar mi entrada» se pide solo con el DNI y NO se bloquea: es la salida
   de emergencia de quien cambió de celular o tiene mal el GPS. Queda constancia de
   desde qué celular, equipo y ubicación (la que el celular ya tenía leída) se pidió.
   ALERTA (arriba en el correo, en rojo en el panel) solo cuando de verdad lo es: el
   celular está vinculado a OTRA persona, o no es el suyo con el control de celular
   encendido. Una app sin actualizar (no manda el celular) va como AVISO. Solo lee. */
function constanciaCelular(emp, p) {
  var cel = String(p.deviceId || '').slice(0, 60);
  var devs = {};
  try { devs = leerDispositivos(); } catch (e) { devs = {}; }
  var exigir = false;
  try { exigir = String(leerConfig().exigirDispositivo) === 'true'; } catch (e) { exigir = false; }
  var suyo = devs[emp.id] || '';
  var dueno = '';
  if (cel) for (var id in devs) if (devs.hasOwnProperty(id) && id !== emp.id && devs[id] === cel) dueno = id;
  var desde;
  if (!cel) desde = 'AVISO: app sin actualizar (no mandó el celular)';
  else if (dueno) {
    var nom = dueno;
    try { leerPersonal().forEach(function (e) { if (e.id === dueno) nom = e.nombre; }); } catch (e) { }
    desde = 'ALERTA: el celular está vinculado a ' + nom;
  }
  else if (cel === suyo) desde = 'Desde su celular vinculado';
  else if (suyo) desde = exigir ? 'ALERTA: no es el celular vinculado de esta persona'
                                : 'Desde un celular que no es el suyo (control de celular apagado)';
  else desde = 'Desde un celular sin vincular';
  // Nunca el identificador del celular: basta con de quién es (o que no es de nadie).
  var partes = [desde];
  if (p.equipo) partes.push('equipo: ' + String(p.equipo).slice(0, 80));
  var hay = function (v) { return v !== undefined && v !== null && v !== '' && isFinite(Number(v)); };
  // La distancia la declara el celular (el servidor no la recalcula): se dice así.
  if (hay(p.dist)) {
    partes.push('ubicación según el celular: a ' + Math.round(Number(p.dist)) + ' m de ' + (String(p.sedeNombre || '').slice(0, 40) || 'la sede') +
                (hay(p.precision) ? ' (±' + Math.round(Number(p.precision)) + ' m)' : ''));
  } else {
    partes.push('ubicación: sin lectura' + (p.gpsEstado ? ' (' + String(p.gpsEstado).slice(0, 20) + ')' : ''));
  }
  return partes.join(' · ');
}

/* ── Marcas escritas por un permiso aprobado (servidor 39) ──
   Aprobar «Trabajé y no marqué», «No pude marcar mi entrada», «Olvidé marcar mi entrada» u «Olvidé marcar mi salida»
   (TIPOS_CON_MARCA) escribe la marca con origen PERMISO: hasta el 38 quedaba MANUAL (o CORREGIDO, la entrada corregida en
   su misma fila) y en Reportes parecía cargada a mano por quien aprobó. Un solo origen para las dos: la entrada corregida
   se sigue distinguiendo por su motivo, que dice qué hora había marcado («Entrada olvidada (marcó 08:40), …»).
   Las de antes NO se reescriben y el servidor las devuelve tal cual: el panel muestra como PERMISO una MANUAL o CORREGIDO
   cuyo motivo EMPIEZA con uno de los textos fijos que escribe la aprobación (seguido de «:», de « · », lo que agrega una revisión, o de nada), con este mismo
   criterio (aquí, solo para el rastro de una marca borrada). Una carga a mano tendría que empezar a propósito con ese
   mismo texto (con controlManuales, un motivo fuera de la lista además queda por revisar); se acepta ese riesgo.
   También la jornada de casa por emergencia con los intentos (jornadaIntentos): la escribe la aprobación del pedido y su
   motivo siempre empezó con «Jornada declarada y aprobada: Trabajo desde casa por emergencia», así que las de antes ya se
   muestran como PERMISO; las nuevas se escriben igual para no mezclar. Quién puede hacerlo no cambia (manualUsuarios). */
var ORIGEN_PERMISO = 'PERMISO';
var RE_NOTA_PERMISO = /^(Jornada declarada y aprobada|Llegada registrada sin poder marcar, aprobada|Salida olvidada, corrección aprobada|Entrada olvidada(?: \(marcó [^)]*\))?, corrección aprobada)(?::| · |$)/;

/* ¿La escribió la aprobación de un permiso? (la nueva por su origen; la de antes, por el texto del motivo) */
function esMarcaDePermiso_(origen, motivo, cid, dispositivo) {
  origen = String(origen || '');
  // Una MANUAL de antes escrita por la aprobación no tiene cid ni dispositivo; una cargada a mano (panel o API) siempre trae ambos
  var deServidor = !String(cid || '') && !String(dispositivo || '');
  return origen === ORIGEN_PERMISO || (((origen === 'MANUAL' && deServidor) || origen === 'CORREGIDO') && RE_NOTA_PERMISO.test(String(motivo || '')));
}

/* El origen que se muestra (el rastro de una marca borrada): PERMISO para las de permiso, nuevas o de antes; el resto, tal cual */
function origenMostrado_(origen, motivo, cid, dispositivo) {
  return esMarcaDePermiso_(origen, motivo, cid, dispositivo) ? ORIGEN_PERMISO : origen;
}

/* El origen que habría tenido hasta el 38 (para que cada regla siga igual): la entrada corregida en su fila era CORREGIDO, el
   resto MANUAL. Solo cambia la nueva (PERMISO); la de antes ya tiene el suyo. */
function origenAntes_(origen, motivo) {
  if (origen !== ORIGEN_PERMISO) return origen;
  return /^Entrada olvidada \(marcó /.test(String(motivo || '')) ? 'CORREGIDO' : 'MANUAL';
}

/* Un origen que el celular no puede mandar: solo lo escribe el servidor al aprobar (con cualquier mayúscula, tilde o guion bajo) */
function esOrigenPermiso_(o) {
  return typeof o === 'string' && sinTildes(o).toUpperCase().replace(/[_\s]/g, '') === ORIGEN_PERMISO;
}

/**
 * Escribe la entrada y la salida de una jornada declarada y aprobada.
 *
 * Quedan con el origen que se pase (PERMISO al aprobar un permiso; MANUAL si no
 * se pasa) y con el motivo del permiso, para que en el reporte se distinga de un
 * marcaje hecho por la persona en el momento. No se pisa lo que ya exista: si ese
 * día ya tenía entrada, se respeta la que hay.
 */
function registrarJornada(empId, fecha, entrada, salida, motivo, quien, notaFija, usuario, origen) {
  if (!empId || !fecha || (!entrada && !salida)) return 0;
  var emps = leerPersonal();
  var emp = null;
  for (var i = 0; i < emps.length; i++) if (emps[i].id === String(empId)) emp = emps[i];
  if (!emp) return 0;

  var cfg = leerConfig();
  var prog = leerProgramacion();
  var h = asegurarColumnas(HOJA.mar, usuario ? colsV27('mar') : COLS.mar);
  var yaHay = filasUltimas(HOJA.mar, COLS.mar, 800).filter(function (m) {
    return String(m.emp_id) === String(empId) && fechaTexto(m.fecha) === fecha;
  });
  var tiene = function (tipo) {
    for (var k = 0; k < yaHay.length; k++) if (String(yaHay[k].tipo) === tipo) return true;
    return false;
  };
  // Una jornada completa (entrada y salida) es otro tramo del día si ninguno de
  // los marcajes que ya hay cae dentro de ella: Dolly marca de 6 a 9 y declara
  // el tramo de 19 a 23:59 que no pudo marcar. Ese no es un duplicado.
  var tramoAparte = !!(entrada && salida) && yaHay.every(function (m) {
    var x = aMin(horaTexto(m.hora));
    return x < aMin(entrada) || x > aMin(salida);
  });

  var nota = (entrada && salida ? 'Jornada declarada y aprobada'
              : entrada ? 'Llegada registrada sin poder marcar, aprobada'
              : 'Salida olvidada, corrección aprobada') + (motivo ? ': ' + motivo : '');
  if (notaFija) nota = notaFija;
  var creados = 0;
  /* Jornada partida con el último tramo abierto: ya hay una salida (la del tramo
     de la mañana), pero lo último del día es una entrada. La salida que se aprueba
     es la de ese tramo y sí se escribe, siempre que sea posterior a esa entrada.
     No cuenta la entrada de la noche que abre el turno de madrugada del día
     siguiente: esa no es de este día. */
  var tramoAbierto = function (hora) {
    var propias = yaHay.filter(function (m) {
      return !(String(m.tipo) === 'ENTRADA' && esEntradaNocturna(emp, fecha, horaTexto(m.hora), cfg, prog));
    }).map(function (m, i) { return { m: m, i: i }; });
    propias.sort(function (a, b) { return aMin(horaTexto(a.m.hora)) - aMin(horaTexto(b.m.hora)) || a.i - b.i; });
    var ult = propias.length ? propias[propias.length - 1].m : null;
    return !!(ult && String(ult.tipo) === 'ENTRADA' && aMin(hora) > aMin(horaTexto(ult.hora)));
  };
  var poner = function (tipo, hora) {
    if (tiene(tipo) && !tramoAparte && !(tipo === 'SALIDA' && !entrada && tramoAbierto(hora))) return;
    var ev = tipo === 'ENTRADA' ? evaluarEntrada(emp, fecha, hora, cfg, prog)
                                : evaluarSalida(emp, fecha, hora, cfg, prog);
    anexar(h, HOJA.mar, COLS.mar, {
      ts_servidor: new Date(),
      id: 'M' + new Date().getTime() + Math.floor(Math.random() * 900 + 100),
      cid: '', emp_id: emp.id, dni: "'" + (emp.dni || ''), nombre: emp.nombre,
      area: emp.area, proyecto: emp.proyecto, fecha: "'" + fecha, hora: "'" + hora,
      tipo: tipo, origen: origen || 'MANUAL', estado: ev.estado,
      tardanza: ev.tardanza || 0, anticipada: ev.anticipada || 0,
      lat: '', lng: '', dist: '', fuera_zona: 'NO', gps: '',
      motivo: nota, registrado_por: quien, dispositivo: '', equipo: '',
      autor_usuario: usuario || ''
    });
    creados++;
  };
  if (entrada) poner('ENTRADA', entrada);
  if (salida) poner('SALIDA', salida);
  return creados;
}

/* Las entradas de esa persona en ese día, con su fila en la hoja (sin las de la
   noche que abren el turno de madrugada del día siguiente). */
function entradasDelDia(empId, fecha) {
  var h = hoja(HOJA.mar, COLS.mar);
  var total = h.getLastRow();
  if (total < 2) return { h: h, cab: cabDe(HOJA.mar, COLS.mar), filas: [], salidas: [] };
  var ancho = anchoSeguro(h, COLS.mar.length);
  var cab = h.getRange(1, 1, 1, ancho).getValues()[0];
  var desde = Math.max(2, total - 2000 + 1);
  var datos = h.getRange(desde, 1, total - desde + 1, ancho).getValues();
  var c = { emp: cab.indexOf('emp_id'), fecha: cab.indexOf('fecha'), tipo: cab.indexOf('tipo'), hora: cab.indexOf('hora') };
  var out = [], salidas = [];
  for (var i = 0; i < datos.length; i++) {
    if (String(datos[i][c.emp]) !== String(empId) || fechaTexto(datos[i][c.fecha]) !== fecha) continue;
    var t = String(datos[i][c.tipo]), hr = horaTexto(datos[i][c.hora]);
    if (t === 'ENTRADA') out.push({ fila: desde + i, hora: hr, motivo: String(datos[i][cab.indexOf('motivo')] || '') });
    if (t === 'SALIDA') salidas.push(hr);
  }
  return { h: h, cab: cab, filas: out, salidas: salidas };
}

/* ¿Se puede pedir corregir la entrada de ese día a esa hora? null si sí. */
function validarEntradaOlvido(emp, fecha, hora, hoy) {
  if (fecha > hoy) return { error: 'Solo se puede corregir un día que ya pasó o el de hoy.' };
  var tope = new Date(new Date(hoy + 'T12:00:00').getTime() - 7 * 86400000);
  if (fecha < Utilities.formatDate(tope, TZ, 'yyyy-MM-dd')) {
    return { motivo: 'muy_viejo', error: 'Solo se pueden corregir entradas de los últimos 7 días. Habla con Administración.' };
  }
  if (!hora) return { error: 'Indica a qué hora llegaste.' };
  if (fecha === hoy && aMin(hora) > aMin(ahoraISO().hora)) {
    return { error: 'La hora de llegada no puede ser posterior a la hora actual.' };
  }
  var d = entradasDelDia(emp.id, fecha);
  if (d.filas.length && aMin(hora) >= aMin(d.filas[0].hora)) {
    return { error: 'La hora debe ser antes de tu entrada marcada (' + d.filas[0].hora + ').' };
  }
  if (!d.filas.length && fecha < hoy && !d.salidas.length) {
    return { motivo: 'usar_jornada', error: 'Ese día no tiene ningún marcaje. Pide «Trabajé y no marqué» con tu hora de entrada y de salida.' };
  }
  for (var k = 0; k < d.salidas.length; k++) {
    if (aMin(hora) >= aMin(d.salidas[k])) return { error: 'La hora debe ser antes de tu salida (' + d.salidas[k] + ').' };
  }
  return null;
}

/**
 * Corrige la entrada de un día con la hora de llegada aprobada.
 *
 * Si ese día ya hay entrada (la que se marcó tarde), se cambia su hora y se vuelve
 * a medir la tardanza; la hora que se marcó queda escrita en el motivo, para que
 * se sepa qué se corrigió. Si no hay, se escribe una entrada nueva. El origen
 * queda PERMISO (hasta el 38, CORREGIDO), así el reporte la distingue de una
 * marcada en el momento; la de la gestión externa, GESTION.
 */
function corregirEntrada(empId, fecha, hora, motivo, quien, usuario, gestion) {
  if (!empId || !fecha || !hora) return 0;
  if (usuario) asegurarColumnas(HOJA.mar, colsV27('mar'));
  var d = entradasDelDia(empId, fecha);
  var obs = motivo ? ': ' + motivo : '';
  if (!d.filas.length) {
    return registrarJornada(empId, fecha, hora, '', motivo, quien,
                            'Entrada olvidada, corrección aprobada' + obs, usuario, gestion ? '' : ORIGEN_PERMISO);
  }
  var emp = null, emps = leerPersonal();
  for (var i = 0; i < emps.length; i++) if (emps[i].id === String(empId)) emp = emps[i];
  if (!emp) return 0;
  var ev = evaluarEntrada(emp, fecha, hora, leerConfig(), leerProgramacion());
  var f = d.filas[0], col = function (n) { return d.cab.indexOf(n) + 1; };
  var poner = function (n, v) { if (col(n) > 0) d.h.getRange(f.fila, col(n)).setValue(celda_(v)); };
  poner('hora', "'" + hora);
  poner('estado', ev.estado);
  poner('tardanza', ev.tardanza || 0);
  poner('origen', gestion ? 'GESTION' : ORIGEN_PERMISO);
  poner('motivo', gestion ? notaGestion(motivo, f.hora) : 'Entrada olvidada (marcó ' + f.hora + '), corrección aprobada' + obs);
  poner('registrado_por', quien);
  if (usuario) poner('autor_usuario', usuario);
  return 1;
}

/**
 * Borra una solicitud de permiso.
 *
 * Hasta ahora un permiso solo se podía aprobar o rechazar, y eso dejaba sin salida
 * a los que nacieron mal: una prueba, un duplicado de quien tocó dos veces, alguien
 * que se equivocó de día. Rechazarlos no es lo mismo —queda escrito que se le dijo
 * que no a una persona que en realidad nunca pidió eso— y quedaban ahí para siempre.
 *
 * Borrar el permiso NO borra los marcajes que se hayan creado al aprobarlo. Son dos
 * hechos distintos: uno es la autorización y el otro es la asistencia registrada.
 * Llevarse la asistencia por delante al limpiar una solicitud sería mucho peor que
 * el desorden que se está limpiando. Los marcajes se borran aparte, desde Corregir.
 */
function borrarPermiso(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var ids = [];
  if (p.ids)     ids = (typeof p.ids === 'string') ? JSON.parse(p.ids) : p.ids;
  else if (p.id) ids = [String(p.id)];
  if (!ids.length) return { ok: false, error: 'Indica qué permiso borrar.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = hoja(HOJA.per, COLS.per);
    var datos = h.getDataRange().getValues();
    if (datos.length < 2) return { ok: true, borrados: 0 };
    var cab = datos[0];
    var cId = cab.indexOf('id'), cNom = cab.indexOf('nombre'), cFecha = cab.indexOf('fecha');
    var cInc = cab.indexOf('incidencia'), cEmp = cab.indexOf('emp_id'), cTipo = cab.indexOf('tipo');
    var cEst = cab.indexOf('estado'), cTope = cab.indexOf('tope_n'), cSin = cab.indexOf('sin_aviso');
    var quien = usuarioDe(p);
    // Una fila sin «incidencia» escrita (de antes de encender, o escrita con el
    // interruptor apagado) también gasta tope si es de incidenciasDesde en adelante:
    // borrarla devuelve cupo y deja la misma alerta.
    var cfgB = leerConfig(), desdeB = incidenciasActivas(cfgB) ? fechaTexto(cfgB.incidenciasDesde) : '';
    var gastan = desdeB ? listaCodigosCfg(cfgB, 'incidenciaTopeCodigos', INC_TOPE_CODIGOS).concat(['OLVIDO_SALIDA']) : [];
    var codigoDeFila = function (fila) {
      if (cInc >= 0 && fila[cInc]) return String(fila[cInc]);
      if (!desdeB || fechaTexto(fila[cFecha]) < desdeB) return '';
      var c = codigoIncidencia({ tipo: String(fila[cTipo] || ''), sinAviso: cSin >= 0 && String(fila[cSin]).toUpperCase() === 'SI' });
      return gastan.indexOf(c) >= 0 ? c : '';
    };

    var borrados = 0, detalle = [];
    // De abajo hacia arriba: borrar una fila corre las que faltan por revisar.
    for (var i = datos.length - 1; i >= 1; i--) {
      if (ids.indexOf(String(datos[i][cId])) < 0) continue;
      detalle.push(fechaTexto(datos[i][cFecha]) + ' ' + String(datos[i][cNom] || ''));
      var codB = codigoDeFila(datos[i]);
      if (codB) {
        registrarAlerta('INCIDENCIA BORRADA', { id: String(datos[i][cEmp] || ''), nombre: String(datos[i][cNom] || '') },
          'Se borró su pedido ' + String(datos[i][cTipo] || '') + ' (' + codB + ') del ' +
          fechaTexto(datos[i][cFecha]) + ', estado ' + String(datos[i][cEst] || '') +
          (cTope >= 0 && datos[i][cTope] ? ', incidencia ' + String(datos[i][cTope]).replace(/^'/, '') : '') +
          '. Borró: ' + (quien ? quien.nombre + ' (' + quien.usuario + ')' : 'administración') + '.', {}, '');
      }
      var anularCampo = String(datos[i][cTipo]) === 'CAMPO' && String(datos[i][cEst]) === 'APROBADO';
      h.deleteRow(i + 1);
      borrados++;
      // Día de campo aprobado que se borra: lo marcado ese día fuera de la sede queda por revisar
      if (anularCampo) campoAnularMarcas_(cfgB, String(datos[i][cEmp] || ''), fechaTexto(datos[i][cFecha]), 'borrado');
    }
    return { ok: true, borrados: borrados, detalle: detalle };
  } finally { lock.releaseLock(); }
}

/** Varios días en un solo pedido, para no ir y volver a Google por cada uno. Cada
 *  uno pasa por el mismo control y la misma función que si llegara solo, en orden, y
 *  su respuesta va en la misma posición: que uno falle no detiene a los demás.
 *  sinCorreoIds: los que no mandan correo (el pedido ya avisó con otro de sus días). */
function resolverVarios(p) {
  if (!rolDe(p) && !usuarioDe(p)) return NO_AUTORIZADO;
  var lista = function (v) {
    var l = (typeof v === 'string') ? (v ? JSON.parse(v) : []) : v;
    return Array.isArray(l) ? l.map(String) : [];
  };
  var ids, sinCorreo;
  try { ids = lista(p.ids); sinCorreo = lista(p.sinCorreoIds); }
  catch (e) { return { ok: false, error: 'No se entendió qué permisos resolver.' }; }
  if (!ids.length) return { ok: false, error: 'Indica qué permiso resolver.' };
  if (ids.length > 20) return { ok: false, error: 'Son demasiados de una vez: 20 como máximo.' };
  return { ok: true, resultados: ids.map(function (id) {
    var uno = mezclar(p, { id: id, ids: '', sinCorreoIds: '', sinCorreo: sinCorreo.indexOf(id) >= 0 });
    try { return (puedeResolver(uno) || puedeResolverPorLista(uno)) ? resolverPermiso(uno) : NO_AUTORIZADO; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }) };
}

/** Administración aprueba o rechaza. */
function resolverPermiso(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var id = String(p.id || '');
  var decision = String(p.decision || '').toUpperCase();
  if (!id) return { ok: false, error: 'Indica qué permiso resolver.' };
  if (decision !== 'APROBADO' && decision !== 'RECHAZADO') {
    return { ok: false, error: 'La decisión debe ser APROBADO o RECHAZADO.' };
  }

  // Quien entra con su usuario firma con su nombre (no con lo que se escriba) y
  // queda su usuario, para el historial de lo que resolvió cada uno.
  var quien = usuarioDe(p);
  if (quien) p.resueltoPor = quien.nombre;

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = asegurarColumnas(HOJA.per, COLS.per);
    var datos = h.getDataRange().getValues();
    var cab = datos[0];
    var cId = cab.indexOf('id'), cEstado = cab.indexOf('estado');
    var cUsu = cab.indexOf('resuelto_usuario');
    var cPor = cab.indexOf('resuelto_por'), cEl = cab.indexOf('resuelto_el');
    var cCom = cab.indexOf('comentario');

    var cTipo = cab.indexOf('tipo'), cEmp = cab.indexOf('emp_id');
    var cNom = cab.indexOf('nombre'), cFecha = cab.indexOf('fecha');
    var cHora = cab.indexOf('hora'), cFin = cab.indexOf('hora_fin');
    var cMot = cab.indexOf('motivo');

    var cfgR = leerConfig();
    var usu = (quien && controlActivo(cfgR, 'controlManuales')) ? quien.usuario : '';
    for (var i = 1; i < datos.length; i++) {
      if (String(datos[i][cId]) === id) {
        // v27: con los controles encendidos, nadie resuelve lo suyo y cada tipo
        // lo resuelve quien diga Config (apagados, esto no hace nada).
        var bloqueo = controlResolver(cfgR, p, String(datos[i][cTipo]), decision,
          { id: String(datos[i][cEmp]), nombre: String(datos[i][cNom] || '') },
          String(datos[i][cab.indexOf('visto_jefe')] || ''));
        if (bloqueo) return { ok: false, motivo: 'no_autorizado', error: bloqueo };
        var tipoP = String(datos[i][cTipo]);
        // Gestión externa: una segunda aprobación (doble toque, o dos paneles a la vez)
        // no vuelve a escribir la marca ni a mandar el correo
        if (tipoP === 'GESTION' && decision === 'APROBADO' && String(datos[i][cEstado]) === 'APROBADO') {
          return { ok: true, id: id, estado: decision, marcajesCreados: 0, yaAprobado: true, aviso: 'Ya estaba aprobada.' };
        }
        // La web lo pide siempre, porque puede estar repitiendo un envío sin respuesta: si ya quedó
        // así, no se escribe ni se manda otro correo
        if (String(p.soloSiFalta) === 'true' && String(datos[i][cEstado]) === decision) {
          return { ok: true, id: id, estado: decision, marcajesCreados: 0, yaEstaba: true };
        }
        var estabaAprobado = String(datos[i][cEstado]) === 'APROBADO';
        // Día de campo rechazado y vuelto a aprobar: deja de contar como anulado (el cierre del día vuelve a valer)
        var cCie = cab.indexOf('campo_cierre');
        if (tipoP === 'CAMPO' && decision === 'APROBADO' && cCie >= 0 && /^'?ANULADO/.test(String(datos[i][cCie] || '')) &&
            controlActivo(cfgR, 'controlCampo')) h.getRange(i + 1, cCie + 1).setValue('');
        h.getRange(i + 1, cEstado + 1).setValue(decision);
        h.getRange(i + 1, cPor + 1).setValue(celda_(String(p.resueltoPor || 'Administración')));
        h.getRange(i + 1, cEl + 1).setValue("'" + ahoraISO().fecha);
        h.getRange(i + 1, cCom + 1).setValue(celda_(String(p.comentario || '')));
        if (cUsu >= 0) h.getRange(i + 1, cUsu + 1).setValue(quien ? quien.usuario : '');

        // Aprobar una jornada declarada no es solo cambiar un estado: hay que dejar
        // registrada la asistencia de ese día. Si no, el permiso diría "aprobado" y
        // el reporte seguiría contando falta.
        var creados = 0;
        if (decision === 'APROBADO' && String(datos[i][cTipo]) === 'JORNADA') {
          creados = registrarJornada(
            String(datos[i][cEmp]), fechaTexto(datos[i][cFecha]),
            horaTexto(datos[i][cHora]), horaTexto(datos[i][cFin]),
            String(datos[i][cMot] || ''), String(p.resueltoPor || 'Administración'), '', usu, ORIGEN_PERMISO);
        }
        // La llegada que no se pudo marcar: al aprobarla se escribe la entrada
        if (decision === 'APROBADO' && String(datos[i][cTipo]) === 'ENTRADA_FALLIDA') {
          creados = registrarJornada(
            String(datos[i][cEmp]), fechaTexto(datos[i][cFecha]),
            horaTexto(datos[i][cHora]), '',
            String(datos[i][cMot] || ''), String(p.resueltoPor || 'Administración'), '', usu, ORIGEN_PERMISO);
        }
        // La entrada olvidada: al aprobarla se corrige la hora de la entrada de ese día
        if (decision === 'APROBADO' && String(datos[i][cTipo]) === 'ENTRADA_OLVIDO') {
          creados = corregirEntrada(
            String(datos[i][cEmp]), fechaTexto(datos[i][cFecha]), horaTexto(datos[i][cHora]),
            String(datos[i][cMot] || ''), String(p.resueltoPor || 'Administración'), usu);
        }
        // La salida olvidada: al aprobarla se escribe solo la salida de ese día
        if (decision === 'APROBADO' && String(datos[i][cTipo]) === 'SALIDA_OLVIDO') {
          creados = registrarJornada(
            String(datos[i][cEmp]), fechaTexto(datos[i][cFecha]),
            '', horaTexto(datos[i][cHora]),
            String(datos[i][cMot] || ''), String(p.resueltoPor || 'Administración'), '', usu, ORIGEN_PERMISO);
        }
        // Día de campo sin «Llegué»: la salida que se acaba de escribir queda por revisar (apagado, nada)
        if (creados && decision === 'APROBADO' && (tipoP === 'SALIDA_OLVIDO' || tipoP === 'JORNADA')) {
          campoSalidaEscrita_(cfgR, String(datos[i][cEmp]), fechaTexto(datos[i][cFecha]));
        }
        // La gestión externa: si la hora ya había pasado al pedirla se escribe la entrada;
        // si se pidió por adelantado, no: ese día la marca la persona desde donde esté
        var ges = null;
        if (decision === 'APROBADO' && tipoP === 'GESTION') {
          ges = aprobarGestion(String(datos[i][cEmp]), fechaTexto(datos[i][cFecha]), horaTexto(datos[i][cHora]),
            String(datos[i][cMot] || ''), String(p.resueltoPor || 'Administración'), usu, datos[i][cab.indexOf('ts_servidor')]);
          creados = ges.creados;
        }
        // La persona se entera por correo de la respuesta, con el comentario.
        // Un pedido de varios días se resuelve día por día: el panel pide el aviso solo una vez.
        var avisado = '';
        if (String(p.sinCorreo) !== 'true') {
          avisado = avisarAlColaborador(String(datos[i][cEmp]), decision, String(datos[i][cTipo]),
            fechaTexto(datos[i][cFecha]), String(datos[i][cMot] || ''), String(p.comentario || ''),
            String(p.resueltoPor || 'Administración'), ges ? ges.paraLaPersona : notaCampo_(tipoP, decision, cfgR));
        }
        var resp = { ok: true, id: id, estado: decision, marcajesCreados: creados, avisado: avisado };
        if (ges) resp.aviso = ges.aviso;
        // Día de campo aprobado que se rechaza después: lo marcado ese día fuera de la sede queda por revisar
        if (tipoP === 'CAMPO' && decision === 'RECHAZADO' && estabaAprobado) {
          var nAnul = campoAnularMarcas_(cfgR, String(datos[i][cEmp]), fechaTexto(datos[i][cFecha]), 'rechazado');
          if (nAnul) resp.marcasPorRevisar = nAnul;
        }
        // Etapa 6 (B5): la emergencia en casa resuelve sus marcas (también si se apagó después de crearlas)
        var cInc = cab.indexOf('incidencia');
        if (tipoP === 'CASA' && cInc >= 0 && String(datos[i][cInc]) === 'CASA_EMERGENCIA') {
          var empC = { id: String(datos[i][cEmp]), nombre: String(datos[i][cNom] || '') }, fechaC = fechaTexto(datos[i][cFecha]);
          var firmaC = quien ? firmaDe(quien) : String(p.resueltoPor || 'Administración');
          var cMid = cab.indexOf('marca_ids');
          var nCasa = resolverMarcasCasa_(empC, fechaC, decision, firmaC, cMid >= 0 ? listaDeCelda_(datos[i][cMid]) : []);
          if (nCasa || evidenciaActiva(cfgR)) resp[decision === 'APROBADO' ? 'marcasAprobadas' : 'marcasBorradas'] = nCasa;
          // Pasó el tope y la persona no pudo marcar: con jornadaIntentos, la jornada con el primer y el último intento
          var cInt = cab.indexOf('intentos');
          var ints = cInt >= 0 ? String(datos[i][cInt] || '').replace(/^'/, '').split(',').filter(function (s) { return /^\d{1,2}:\d{2}$/.test(s); }).sort() : [];
          var pideJornada = decision === 'APROBADO' && String(p.jornadaIntentos) === 'true' && ints.length;
          if (pideJornada && controlActivo(cfgR, 'controlManuales') &&
              !autorizadoPorLista(cfgR, 'manualUsuarios', quienPide(p), empC, esAdministrador)) {
            // Es otra forma de cargar una marca manual: quien no está en esa lista aprueba el pedido, y nada más
            var cargan = listaUsuarios(cfgR.manualUsuarios).map(function (u) { var q = usuarioPorNombre(u); return q ? q.nombre : u; });
            resp.jornadaSinCargar = true;
            resp.aviso = 'Su jornada no se registró: eso lo hace quien carga las marcas manuales (' +
                         (cargan.length ? cargan.join(', ') : 'Administración') + '). Quedan anotados sus intentos: ' + ints.join(', ') + '.';
          } else if (pideJornada) {
            resp.marcajesCreados = registrarJornada(empC.id, fechaC, ints[0], ints.length > 1 ? ints[ints.length - 1] : '',
              'Trabajo desde casa por emergencia: jornada con el primer y el último intento de marcar',
              String(p.resueltoPor || 'Administración'), '', usu, ORIGEN_PERMISO);
          }
        }
        return resp;
      }
    }
    return { ok: false, error: 'No se encontró ese permiso.' };
  } finally { lock.releaseLock(); }
}

/** Correo al colaborador con la respuesta a su permiso. Nunca interrumpe nada si falla. */
function avisarAlColaborador(empId, decision, tipo, fecha, motivo, comentario, quien, nota) {
  var emp = null, emps = leerPersonal();
  for (var i = 0; i < emps.length; i++) if (emps[i].id === String(empId)) emp = emps[i];
  if (!emp || !emp.email || emp.email.indexOf('@') < 0) return 'sin correo';
  var NOMBRES = { TARDANZA: 'Llegar tarde', SALIDA_ANTES: 'Salir antes', DIA: 'Día de permiso',
                  CASA: 'Trabajar desde casa', JORNADA: 'Trabajé y no marqué',
                  SALIDA_OLVIDO: 'Olvidé marcar mi salida', ENTRADA_FALLIDA: 'No pude marcar mi entrada',
                  ENTRADA_OLVIDO: 'Olvidé marcar mi entrada', GESTION: 'Gestión externa', CAMPO: 'Día de campo' };
  var que = NOMBRES[tipo] || tipo;
  if (tipo === 'CAMPO') motivo = textoSeguro(motivo);
  if (tipo === 'GESTION') {
    que = (motivo.match(/^\[([^\]]+)\]/) || [])[1] || que;        // con el lugar
    motivo = textoSeguro(motivo);
  }
  if (motivo.indexOf('[Vacaciones]') === 0) que = 'Vacaciones';
  if (motivo.indexOf('[Descanso médico]') === 0) que = 'Descanso médico';
  try {
    MailApp.sendEmail({
      to: emp.email,
      subject: '[Asistencia] Tu solicitud fue ' + (decision === 'APROBADO' ? 'APROBADA' : 'RECHAZADA'),
      body: 'Hola ' + emp.nombre.split(' ')[0] + ',\n\n' +
            'Tu solicitud de «' + que + '» para el ' + fecha + ' fue ' +
            (decision === 'APROBADO' ? 'APROBADA' : 'RECHAZADA') + ' por ' + quien + '.\n' +
            (nota ? '\n' + nota + '\n' : '') +
            (comentario ? '\nComentario: ' + comentario + '\n' : '') +
            '\nMotivo que indicaste: ' + motivo.replace(/^\[[^\]]+\]\s*/, '') + '\n\n' +
            '—\nAviso automático del control de asistencia.'
    });
    return 'enviado';
  } catch (e) { return 'falló: ' + (e && e.message ? e.message : e); }
}

/* ══════════════════════════════════════════════════════════════
   CERTIFICADOS MÉDICOS
   La foto llega del celular como imagen en base64 y se guarda en una carpeta de
   Drive del dueño del script. En la hoja queda solo el enlace.
   ══════════════════════════════════════════════════════════════ */
var CARPETA_CERT = 'Asistencia – Certificados médicos';

/** Lo que se le puede decir a la persona si la foto no sirve, o '' si sirve. Sin tocar Drive. */
function fotoInvalida(dataUrl) {
  var m = String(dataUrl).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) return 'El archivo debe ser una foto (JPG o PNG).';
  if (Math.floor(m[2].length * 3 / 4) > 6 * 1024 * 1024) return 'La foto pesa demasiado.';
  // Un base64 roto no es una falla de Drive: se rechaza como antes, sin registrar nada.
  try { Utilities.base64Decode(m[2]); } catch (e) { return (e && e.message ? e.message : 'La foto no se pudo leer.'); }
  return '';
}

function guardarAdjunto(emp, fecha, dataUrl) {
  var m = String(dataUrl).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) throw new Error('El archivo debe ser una foto (JPG o PNG).');
  var bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > 6 * 1024 * 1024) throw new Error('La foto pesa demasiado.');
  var carpeta = carpetaCertificados();
  var ext = m[1] === 'image/png' ? 'png' : (m[1] === 'image/webp' ? 'webp' : 'jpg');
  var nombre = fecha + ' ' + emp.nombre + ' (' + emp.id + ').' + ext;
  var archivo = carpeta.createFile(Utilities.newBlob(bytes, m[1], nombre));
  return archivo.getUrl();
}

/* La carpeta de certificados. Su id queda guardado en las propiedades del script,
   así que buscarla o crearla pasa una sola vez en la vida del sistema. Esa vez se
   hace bajo un candado corto (solo buscar o crear la carpeta, nunca la subida):
   sin él, dos certificados a la vez podían crear dos carpetas con el mismo nombre. */
function carpetaCertificados() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('carpetaCertificados');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* la borraron: se busca otra vez */ } }
  var lock = null;
  try { lock = LockService.getDocumentLock(); } catch (e) { lock = null; }
  if (!lock) lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var otra = props.getProperty('carpetaCertificados');
    if (otra && otra !== id) { try { return DriveApp.getFolderById(otra); } catch (e) { } }
    var carpetas = DriveApp.getFoldersByName(CARPETA_CERT);
    var carpeta = carpetas.hasNext() ? carpetas.next() : DriveApp.createFolder(CARPETA_CERT);
    try { props.setProperty('carpetaCertificados', carpeta.getId()); } catch (e) { }
    return carpeta;
  } finally { lock.releaseLock(); }
}

/** Ejecútala una vez desde el editor para conceder el permiso de Drive. */
function autorizarDrive() {
  var c = DriveApp.getFoldersByName(CARPETA_CERT);
  Logger.log(c.hasNext() ? 'La carpeta ya existe: ' + c.next().getUrl()
                         : 'Permiso concedido. La carpeta se crea con el primer certificado.');
}

/* ══════════════════════════════════════════════════════════════
   JEFES DE ÁREA
   ══════════════════════════════════════════════════════════════ */

function leerJefes() { return memo('memo_jef', leerJefesDeHoja); }

function leerJefesDeHoja() {
  var out;
  try { out = filas(HOJA.jef, COLS.jef); } catch (e) { return []; }
  return out.filter(function (f) { return f.emp_id; }).map(function (f) {
    return { empId: String(f.emp_id), nombre: String(f.nombre || ''),
             areas: String(f.areas || '').split('|').map(function (a) { return a.trim(); })
                                         .filter(function (a) { return a; }),
             pinHash: String(f.pin_hash || '') };
  });
}

function jefeDe(empId) {
  var js = leerJefes();
  for (var i = 0; i < js.length; i++) if (js[i].empId === String(empId)) return js[i];
  return null;
}

function huellaPin(empId, pin) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'asistencia|' + empId + '|' + pin);
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/** Administración nombra, cambia o quita a un jefe. El PIN solo se cambia si llega uno. */
function guardarJefe(p) {
  olvidar();
  var empId = String(p.empId || '');
  var emp = null, emps = leerPersonal();
  for (var i = 0; i < emps.length; i++) if (emps[i].id === empId) emp = emps[i];
  if (!emp) return { ok: false, error: 'No se encontró a ese colaborador.' };
  var areas = p.areas ? (typeof p.areas === 'string' ? JSON.parse(p.areas) : p.areas) : [];
  var pin = String(p.pin || '');
  var borrar = String(p.borrar) === 'true' || p.borrar === true;
  if (!borrar && !areas.length) return { ok: false, error: 'Elige al menos un área.' };
  if (pin && !/^\d{4,6}$/.test(pin)) return { ok: false, error: 'El PIN debe tener de 4 a 6 números.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = asegurarColumnas(HOJA.jef, COLS.jef);
    var datos = h.getDataRange().getValues();
    var cab = cabDe(HOJA.jef, COLS.jef);
    var cEmp = cab.indexOf('emp_id'), cPin = cab.indexOf('pin_hash');
    var fila = 0, hashPrevio = '';
    for (var k = 1; k < datos.length; k++) {
      if (String(datos[k][cEmp]) === empId) { fila = k + 1; hashPrevio = String(datos[k][cPin] || ''); }
    }
    if (borrar) { if (fila) h.deleteRow(fila); return { ok: true, borrado: !!fila }; }
    var hash = pin ? huellaPin(empId, pin) : hashPrevio;
    if (!hash) return { ok: false, error: 'Ponle un PIN al jefe para que pueda entrar.' };
    var valores = filaSegunCab(cab, { emp_id: empId, nombre: emp.nombre, areas: areas.join('|'),
                                      pin_hash: hash, actualizado: new Date() });
    if (fila) h.getRange(fila, 1, 1, valores.length).setValues([valores]);
    else h.appendRow(valores);
    return { ok: true, jefe: { empId: empId, nombre: emp.nombre, areas: areas, tienePin: true } };
  } finally { lock.releaseLock(); }
}

/* ══════════════════════════════════════════════════════════════
   USUARIOS DEL PANEL
   Cada uno entra con su usuario y su clave, y tiene su rol: 'admin' (puede
   cambiar cosas) o 'vista' (solo mira). Las claves compartidas de siempre
   (adminPass, vistaPass) siguen sirviendo; n8n usa la de solo vista.
   ══════════════════════════════════════════════════════════════ */
function normUsuario(u) { return String(u || '').trim().toLowerCase(); }

/* admin: todo · area: jefe de área, solo su equipo (ve, programa, aprueba y
   corrige marcas) · permisos: ve todo y además aprueba o rechaza permisos ·
   vista: solo mira · servicio (v27): el usuario de n8n, solo resumen y salidas
   pendientes y solo con el interruptor servicioN8n; nunca entra al panel */
var ROLES_USUARIO = ['admin', 'area', 'permisos', 'vista', 'servicio'];

/* Lo que puede ver y tocar un jefe de área: la gente de sus áreas (activa o no),
   sin él mismo para lo que cambia algo. null = sin límite (los demás roles). */
function ambitoDe(p) {
  var x = usuarioDe(p);
  if (!x || x.rol !== 'area') return null;
  var ids = {};
  var areas = x.areas || [];             // una copia en memoria de antes de esta versión no las trae
  leerPersonal().forEach(function (e) { if (areas.indexOf(e.area) >= 0) ids[e.id] = true; });
  return { areas: areas, empId: x.empId || '', ids: ids, nombre: x.nombre };
}
/* ¿Puede cambiar algo de esta persona? Su gente, nunca él mismo. */
function enAmbito(amb, empId) {
  return !amb || (!!amb.ids[String(empId)] && String(empId) !== String(amb.empId));
}

/* El usuario con el que vino el pedido, si vino con uno válido. */
function usuarioDe(p) {
  var u = normUsuario(p.usuario);
  return u ? usuarioValido(u, String(p.clave || '')) : null;
}

/* Aprobar o rechazar permisos: administración, un usuario con rol permisos, o el
   jefe de área para la gente de su equipo (nunca los suyos). */
function puedeResolver(p) {
  if (rolDe(p) === 'admin') return true;
  var x = usuarioDe(p);
  if (x && x.rol === 'permisos') return true;
  if (x && x.rol === 'area') {
    var amb = ambitoDe(p), id = String(p.id || '');
    var per = leerPermisos().filter(function (q) { return q.id === id; })[0];
    return !!(per && enAmbito(amb, per.empId));
  }
  return false;
}

/* Programar: administración, o el jefe de área solo con tramos de su gente. */
function puedeProgramar(p) {
  if (rolDe(p) === 'admin') return true;
  var amb = ambitoDe(p);
  if (!amb) return false;
  var lista = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : [];
  var dueno = {};
  leerProgramacion().forEach(function (x) { dueno[x.id] = String(x.empId); });
  for (var i = 0; i < lista.length; i++) {
    if (!enAmbito(amb, lista[i].empId)) return false;
    if (lista[i].id && dueno[lista[i].id] && !enAmbito(amb, dueno[lista[i].id])) return false;
  }
  return true;
}

function huellaUsuario(usuario, clave) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'usuario|' + usuario + '|' + clave);
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function leerUsuarios() { return memo('memo_usu', leerUsuariosDeHoja); }

function leerUsuariosDeHoja() {
  var out;
  try { out = filas(HOJA.usu, COLS.usu); } catch (e) { return []; }
  return out.filter(function (f) { return f.usuario; }).map(function (f) {
    return { usuario: normUsuario(f.usuario), nombre: String(f.nombre || ''),
             rol: ROLES_USUARIO.indexOf(String(f.rol || '').toLowerCase()) >= 0 ? String(f.rol).toLowerCase() : 'vista',
             passHash: String(f.pass_hash || ''), activo: String(f.activo).toUpperCase() !== 'NO',
             areas: String(f.areas || '').split('|').map(function (a) { return a.trim(); }).filter(function (a) { return a; }),
             empId: String(f.emp_id || '') };
  });
}

/* ¿Hay al menos un administrador con usuario propio que pueda entrar? */
function hayAdminUsuario() {
  return leerUsuarios().some(function (x) { return x.activo && x.rol === 'admin' && x.passHash; });
}

function usuarioValido(usuario, clave) {
  var us = leerUsuarios(), h = null;
  for (var i = 0; i < us.length; i++) {
    var x = us[i];
    if (x.usuario !== usuario || !x.activo || !x.passHash) continue;
    h = h || huellaUsuario(usuario, clave);
    if (x.passHash !== h) continue;
    // Un usuario vinculado a un colaborador que ya no está activo (por ejemplo,
    // una jefa que dejó la empresa) deja de poder entrar, aunque nadie haya
    // desactivado su usuario a mano.
    if (x.empId && !colaboradorActivo(x.empId)) return null;
    return x;
  }
  return null;
}

function colaboradorActivo(empId) {
  var emps = leerPersonal();
  for (var i = 0; i < emps.length; i++) if (emps[i].id === String(empId)) return emps[i].activo;
  return false;
}

/* Entrar con usuario: cinco intentos fallidos lo bloquean 15 minutos. */
function entrarUsuario(p) {
  var u = normUsuario(p.usuario);
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  var claveFallos = 'usufallos_' + u;
  var fallos = cache ? Number(cache.get(claveFallos) || 0) : 0;
  if (fallos >= 5) return { ok: false, error: 'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.' };
  var x = usuarioValido(u, String(p.clave || ''));
  if (!x) {
    if (cache) { try { cache.put(claveFallos, String(fallos + 1), 900); } catch (e) { } }
    return { ok: false, error: (function () {
      // Si la clave es la correcta pero su colaborador está inactivo, se dice claro
      var us = leerUsuarios();
      for (var i = 0; i < us.length; i++) {
        var y = us[i];
        if (y.usuario === u && y.activo && y.empId && y.passHash === huellaUsuario(u, String(p.clave || '')) && !colaboradorActivo(y.empId))
          return 'Este usuario está vinculado a un colaborador inactivo. Pide a Administración que lo revise.';
      }
      return 'Usuario o clave incorrectos';
    })() };
  }
  if (cache) { try { cache.remove(claveFallos); } catch (e) { } }
  // El usuario de servicio (n8n) no entra al panel: si su clave se filtra, no
  // abre ni el padrón ni los reportes.
  if (x.rol === 'servicio') return { ok: false, error: 'Este usuario es de un servicio automático y no entra al panel.' };
  return { ok: true, rol: x.rol === 'admin' ? 'admin' : x.rol === 'area' ? 'area' : 'vista', usuario: x.usuario, nombre: x.nombre,
           aprueba: x.rol !== 'vista', rolUsuario: x.rol, areas: x.areas || [] };
}

function listarUsuarios() {
  return { ok: true, usuarios: leerUsuarios().map(function (x) {
    return { usuario: x.usuario, nombre: x.nombre, rol: x.rol, activo: x.activo, tieneClave: !!x.passHash,
             areas: x.areas, empId: x.empId };
  }) };
}

/** Crea, cambia o quita un usuario. La clave solo se cambia si llega una. */
function guardarUsuario(p) {
  olvidar();
  var u = normUsuario(p.nuevoUsuario || p.cual);
  if (!/^[a-z0-9._-]{3,30}$/.test(u))
    return { ok: false, error: 'El usuario debe tener de 3 a 30 letras o números, sin espacios ni tildes.' };
  var borrar = String(p.borrar) === 'true' || p.borrar === true;
  var nombre = String(p.nombre || '').trim().replace(/\s+/g, ' ');
  var rolNuevo = ROLES_USUARIO.indexOf(String(p.rol || '').toLowerCase()) >= 0 ? String(p.rol).toLowerCase() : 'vista';
  var clave = String(p.nuevaClave || '');
  var activo = !(String(p.activo) === 'false' || p.activo === false);
  var areas = p.areas ? (typeof p.areas === 'string' ? (p.areas.charAt(0) === '[' ? JSON.parse(p.areas) : p.areas.split('|')) : p.areas) : [];
  areas = areas.map(function (a) { return String(a).trim(); }).filter(function (a) { return a; });
  var empVinc = String(p.empId || '');
  if (!borrar && nombre.length < 3) return { ok: false, error: 'Escribe el nombre de quien usará este acceso.' };
  if (!borrar && rolNuevo === 'area' && !areas.length) return { ok: false, error: 'Elige al menos un área para el jefe de área.' };
  if (rolNuevo !== 'area') { areas = []; }
  if (clave && clave.length < 8) return { ok: false, error: 'La clave debe tener al menos 8 caracteres.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = asegurarColumnas(HOJA.usu, COLS.usu);
    var datos = h.getDataRange().getValues();
    var cab = cabDe(HOJA.usu, COLS.usu);
    var cU = cab.indexOf('usuario'), cP = cab.indexOf('pass_hash');
    var fila = 0, hashPrevio = '';
    for (var k = 1; k < datos.length; k++) {
      if (normUsuario(datos[k][cU]) === u) { fila = k + 1; hashPrevio = String(datos[k][cP] || ''); }
    }
    if (borrar) { if (fila) h.deleteRow(fila); return { ok: true, borrado: !!fila }; }
    if (p.nuevoUsuario && fila && String(p.crear) === 'true') {
      // El mismo alta otra vez (se perdió la respuesta): ya está, no es un error. Solo si
      // coincide todo, también la clave; con cualquier diferencia es otro usuario.
      var de = function (col) { return String(datos[fila - 1][cab.indexOf(col)] == null ? '' : datos[fila - 1][cab.indexOf(col)]); };
      var mismo = clave && hashPrevio === huellaUsuario(u, clave) && de('nombre') === nombre && de('rol') === rolNuevo &&
                  de('activo') === 'SI' && de('areas') === areas.join('|') && de('emp_id') === empVinc;
      if (!mismo) return { ok: false, error: 'Ya existe un usuario «' + u + '».' };
      return { ok: true, yaEstaba: true, usuario: { usuario: u, nombre: nombre, rol: rolNuevo, activo: true, tieneClave: true,
                                                    areas: areas, empId: empVinc } };
    }
    var hash = clave ? huellaUsuario(u, clave) : hashPrevio;
    if (!hash) return { ok: false, error: 'Ponle una clave al usuario para que pueda entrar.' };
    var valores = filaSegunCab(cab, { usuario: u, nombre: nombre, rol: rolNuevo, pass_hash: hash,
                                      activo: activo ? 'SI' : 'NO', actualizado: new Date(),
                                      areas: areas.join('|'), emp_id: empVinc });
    if (fila) h.getRange(fila, 1, 1, valores.length).setValues([valores]);
    else h.appendRow(valores);
    return { ok: true, usuario: { usuario: u, nombre: nombre, rol: rolNuevo, activo: activo, tieneClave: true,
                                  areas: areas, empId: empVinc } };
  } finally { lock.releaseLock(); }
}

/* Comprueba DNI + PIN del jefe. Cinco intentos fallidos lo bloquean 15 minutos.
   Si el sistema exige celular vinculado, tiene que ser el suyo. */
function autenticarJefe(p) {
  var emps = leerPersonal();
  var emp = buscarEmp(emps, p.ident || '');
  if (!emp || !emp.activo) return { error: 'No encontramos ese dato en el registro de personal.' };
  var jefe = jefeDe(emp.id);
  if (!jefe) return { error: 'No figuras como jefe de área.' };

  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  var claveFallos = 'pinfallos_' + emp.id;
  var fallos = cache ? Number(cache.get(claveFallos) || 0) : 0;
  if (fallos >= 5) return { error: 'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.' };

  if (!jefe.pinHash || huellaPin(emp.id, String(p.pin || '')) !== jefe.pinHash) {
    if (cache) { try { cache.put(claveFallos, String(fallos + 1), 900); } catch (e) { } }
    return { error: 'PIN incorrecto.' };
  }
  if (cache) { try { cache.remove(claveFallos); } catch (e) { } }

  var cfg = leerConfig();
  if (String(cfg.exigirDispositivo) === 'true') {
    var suyo = leerDispositivos()[emp.id] || '';
    if (suyo && suyo !== String(p.deviceId || '')) {
      return { error: 'Entra desde tu propio celular, el que usas para marcar.' };
    }
  }
  return { emp: emp, jefe: jefe, emps: emps };
}

/* Los permisos de la gente de sus áreas. Los suyos propios no: esos van directo
   a Administración, nadie se aprueba a sí mismo. */
function jefePermisos(p) {
  var a = autenticarJefe(p);
  if (a.error) return { ok: false, error: a.error };
  var areaDe = {};
  a.emps.forEach(function (e) { areaDe[e.id] = e.area; });
  var hoy = ahoraISO().fecha;
  var hace30 = diaDespues(hoy, -30);
  var mios = leerPermisos().filter(function (x) {
    return x.empId !== a.emp.id && a.jefe.areas.indexOf(areaDe[x.empId]) >= 0;
  }).map(function (x) {
    if (x.tipo !== 'GESTION') return x.campoUbic ? sinConstancia(x) : x;    // día de campo: sin la ubicación de «Llegué»
    var y = sinConstancia(x);                                   // su ubicación se ve solo en el panel
    if (/^ALERTA/.test(x.constancia || '')) y.otroCelular = true;   // pero que no la pidió desde el suyo, sí
    return y;
  });
  return {
    ok: true, jefe: { nombre: a.emp.nombre, areas: a.jefe.areas },
    pendientes: mios.filter(function (x) { return x.estado === 'PENDIENTE' && !x.vistoJefe; }),
    recientes: mios.filter(function (x) {
      return (x.vistoJefe || x.estado !== 'PENDIENTE') && x.fecha >= hace30;
    }).slice(-60)
  };
}

/* La gente que un jefe puede programar: la activa de sus áreas, sin él mismo
   (igual que con los permisos, nadie se arma su propio horario) y sin exentos. */
function equipoDeJefe(a) {
  return a.emps.filter(function (e) {
    return e.activo && e.id !== a.emp.id && a.jefe.areas.indexOf(e.area) >= 0 &&
           String(e.modalidad || '') !== 'EXENTO';
  });
}

/* La programación de su equipo en un rango de fechas (una semana, un mes). */
function jefeProgramacion(p) {
  var a = autenticarJefe(p);
  if (a.error) return { ok: false, error: a.error };
  var hoy = ahoraISO().fecha;
  var desde = fechaTexto(p.desde || '') || diaDespues(hoy, -7);
  var hasta = fechaTexto(p.hasta || '') || diaDespues(hoy, 21);
  var equipo = equipoDeJefe(a);
  var ids = equipo.map(function (e) { return e.id; });
  return {
    ok: true, jefe: { nombre: a.emp.nombre, areas: a.jefe.areas },
    equipo: equipo.map(function (e) {
      return { id: e.id, nombre: e.nombre, area: e.area, turno: e.turno,
               modalidad: e.modalidad, dias: e.dias, activo: true };
    }),
    programacion: leerProgramacion().filter(function (x) {
      return ids.indexOf(String(x.empId)) >= 0 && x.fecha >= desde && x.fecha <= hasta;
    })
  };
}

/* El jefe guarda tramos de su gente. Solo de su gente: cada tramo que llega, y el
   que ya estaba en la hoja con ese id, tienen que ser de alguien de sus áreas.
   Lo que valida queda firmado con su nombre. Si publica, se avisa a Administración. */
function jefeProgramar(p) {
  var a = autenticarJefe(p);
  if (a.error) return { ok: false, error: a.error };
  var lista = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : [];
  if (!lista.length) return { ok: true, guardados: 0, borrados: 0 };

  var equipo = equipoDeJefe(a), nombres = {};
  equipo.forEach(function (e) { nombres[e.id] = e.nombre; });
  var dueno = {};
  leerProgramacion().forEach(function (x) { dueno[x.id] = String(x.empId); });
  var hoy = ahoraISO().fecha, publicados = 0;

  for (var i = 0; i < lista.length; i++) {
    var t = lista[i];
    var empId = String(t.empId || '');
    if (!nombres[empId]) return { ok: false, error: 'Solo puedes programar a la gente de tu equipo.' };
    if (t.id && dueno[t.id] && !nombres[dueno[t.id]]) {
      return { ok: false, error: 'Solo puedes programar a la gente de tu equipo.' };
    }
    t.nombre = nombres[empId];
    var est = String(t.estado || 'BORRADOR').toUpperCase();
    if (['BORRADOR', 'PUBLICADO', 'VALIDADO'].indexOf(est) < 0) est = 'BORRADOR';
    t.estado = est;
    if (est === 'VALIDADO') {
      t.validadoPor = a.emp.nombre + ' (jefe de área)';
      t.validadoEl = t.validadoEl || hoy;
    } else {
      t.validadoPor = ''; t.validadoEl = '';
    }
    if (est === 'PUBLICADO' && t.entrada && t.salida) publicados++;
  }

  var r = guardarProgramacion({ datos: lista });
  if (r.ok && publicados && String(p.sinCorreo) !== 'true') {
    avisarPorCorreo(leerConfig(), 'Programación publicada por ' + a.emp.nombre,
      a.emp.nombre + ' (jefe de ' + a.jefe.areas.join(', ') + ') publicó ' + publicados +
      ' turno(s) de su equipo.\n\nPuedes verlos en el panel, pestaña Programación.');
  }
  return r;
}

/* Lo que espera al jefe, para avisarle apenas abre la app (sin pedirle el PIN):
   solo cuántos, nunca de quién ni el detalle, que eso queda detrás del PIN.
   - permisos de su gente sin su visto bueno (agrupados como los ve él: un permiso
     de varios días cuenta una vez)
   - gente de su equipo sin programar: la que tuvo turnos publicados en las cuatro
     semanas anteriores y no tiene ninguno en la semana que toca. De lunes a
     miércoles mira la semana en curso; desde el jueves, la siguiente.
   - turnos en borrador de esa semana, que todavía no cuentan para nadie. */
function avisosJefe(emp, emps) {
  var jefe = jefeDe(emp.id);
  if (!jefe) return null;
  var equipo = equipoDeJefe({ emp: emp, jefe: jefe, emps: emps }), enEquipo = {};
  equipo.forEach(function (e) { enEquipo[e.id] = true; });
  var areaDe = {};
  emps.forEach(function (e) { areaDe[e.id] = e.area; });
  var grupos = {};
  leerPermisos().forEach(function (x) {
    if (x.estado !== 'PENDIENTE' || x.vistoJefe || x.empId === emp.id) return;
    if (jefe.areas.indexOf(areaDe[x.empId]) < 0) return;
    grupos[x.empId + '|' + x.tipo + '|' + (x.motivo || '') + '|' + x.estado + '|' + (x.hora || '')] = true;
  });

  var hoy = ahoraISO().fecha;
  var dow = (new Date(hoy + 'T12:00:00').getDay() + 6) % 7;            // 0 = lunes
  var lunes = diaDespues(hoy, -dow);
  var semana = dow >= 3 ? diaDespues(lunes, 7) : lunes;
  var finSemana = diaDespues(semana, 6), desde4 = diaDespues(semana, -28);
  var usa = {}, tiene = {}, borradores = 0;
  leerProgramacion().forEach(function (x) {
    if (!enEquipo[x.empId] || !x.entrada || !x.salida) return;
    if (x.fecha >= desde4 && x.fecha < semana && x.estado !== 'BORRADOR') usa[x.empId] = true;
    if (x.fecha >= semana && x.fecha <= finSemana) {
      tiene[x.empId] = true;
      if (x.estado === 'BORRADOR') borradores++;
    }
  });
  var sin = equipo.filter(function (e) { return usa[e.id] && !tiene[e.id]; }).length;
  return { permisos: Object.keys(grupos).length, sinProgramar: sin, borradores: borradores,
           semana: semana, proxima: semana > lunes };
}

/* El jefe da el visto bueno (queda para Administración) o rechaza (y ahí termina). */
function jefeResolver(p) {
  var a = autenticarJefe(p);
  if (a.error) return { ok: false, error: a.error };
  olvidar();
  var ids = p.ids ? (typeof p.ids === 'string' ? JSON.parse(p.ids) : p.ids) : [];
  var decision = String(p.decision || '').toUpperCase();
  if (decision !== 'VISTO' && decision !== 'RECHAZADO') return { ok: false, error: 'Decisión no válida.' };
  var comentario = String(p.comentario || '').trim();
  if (decision === 'RECHAZADO' && comentario.length < 4) return { ok: false, error: 'Escribe el motivo del rechazo.' };

  var areaDe = {};
  a.emps.forEach(function (e) { areaDe[e.id] = e.area; });
  // v27: con controlCasa y casaJefe = 'aviso', el jefe solo se entera del
  // trabajo desde casa; ni lo da por visto ni lo rechaza.
  var cfgJ = leerConfig();
  var casaSoloAviso = controlActivo(cfgJ, 'controlCasa') && modoJefeCasa(cfgJ) === 'aviso';
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = asegurarColumnas(HOJA.per, COLS.per);
    var datos = h.getDataRange().getValues();
    var cab = cabDe(HOJA.per, COLS.per);
    var c = {}; ['id','emp_id','estado','tipo','fecha','motivo','comentario','resuelto_por','resuelto_el',
                 'visto_jefe','visto_jefe_por','visto_jefe_el'].forEach(function (n) { c[n] = cab.indexOf(n); });
    var hechos = 0, avisados = {};
    for (var i = 1; i < datos.length; i++) {
      var fila = datos[i];
      if (ids.indexOf(String(fila[c.id])) < 0) continue;
      var empId = String(fila[c.emp_id]);
      if (empId === a.emp.id || a.jefe.areas.indexOf(areaDe[empId]) < 0) continue;   // no es de su gente
      if (String(fila[c.estado]) !== 'PENDIENTE') continue;
      if (casaSoloAviso && String(fila[c.tipo]) === 'CASA') continue;
      if (decision === 'VISTO') {
        h.getRange(i + 1, c.visto_jefe + 1).setValue('SI');
        h.getRange(i + 1, c.visto_jefe_por + 1).setValue(celda_(a.emp.nombre));
        h.getRange(i + 1, c.visto_jefe_el + 1).setValue("'" + ahoraISO().fecha);
      } else {
        h.getRange(i + 1, c.estado + 1).setValue('RECHAZADO');
        h.getRange(i + 1, c.resuelto_por + 1).setValue(celda_(a.emp.nombre + ' (jefe de área)'));
        h.getRange(i + 1, c.resuelto_el + 1).setValue("'" + ahoraISO().fecha);
        h.getRange(i + 1, c.comentario + 1).setValue(celda_(comentario));
        var clave = empId + '|' + String(fila[c.motivo]);
        if (!avisados[clave]) {
          avisados[clave] = true;
          avisarAlColaborador(empId, 'RECHAZADO', String(fila[c.tipo]), fechaTexto(fila[c.fecha]),
                              String(fila[c.motivo] || ''), comentario, a.emp.nombre + ' (jefe de área)');
        }
      }
      hechos++;
    }
    if (decision === 'VISTO' && hechos) {
      avisarPorCorreo(leerConfig(), 'Permiso con visto bueno del jefe',
        a.emp.nombre + ' dio su visto bueno a ' + hechos + ' día(s) de permiso.\n\n' +
        'Falta tu aprobación final en el panel, pestaña Permisos.');
    }
    return { ok: true, resueltos: hechos };
  } finally { lock.releaseLock(); }
}

/* Desde el tercer olvido del mes (de salida o de entrada): correo al jefe de área y a Administración. */
function avisarOlvidos(emp, n, mes, que, periodo) {
  que = que || 'salida';
  // periodo: solo con el control de incidencias y 30 días corridos («en 30 días corridos»)
  var cuerpo = emp.nombre + ' (' + emp.area + ') ya lleva ' + n + ' olvidos de marcar su ' + que + ' ' +
               (periodo || 'en ' + mes) + '.\n\n' +
               'Cada olvido queda como solicitud de corrección para aprobar. Conviene conversarlo con esa persona.';
  avisarPorCorreo(leerConfig(), emp.nombre + ': ' + n + ' olvidos de ' + que + ' ' + (periodo || 'este mes'), cuerpo);
  var emps = leerPersonal();
  leerJefes().forEach(function (j) {
    if (j.empId === emp.id || j.areas.indexOf(emp.area) < 0) return;
    for (var i = 0; i < emps.length; i++) {
      if (emps[i].id === j.empId && emps[i].email) {
        try { MailApp.sendEmail({ to: emps[i].email, subject: '[Asistencia] ' + emp.nombre + ': ' + n + ' olvidos de ' + que,
                                  body: cuerpo }); } catch (e) { }
      }
    }
  });
}

/* Correo al jefe o jefes del área de esa persona cuando pide un permiso. */
function avisarJefes(emp, tipo, fecha, motivo) {
  var emps = leerPersonal();
  leerJefes().forEach(function (j) {
    if (j.empId === emp.id || j.areas.indexOf(emp.area) < 0) return;
    var yo = null;
    for (var i = 0; i < emps.length; i++) if (emps[i].id === j.empId) yo = emps[i];
    if (!yo || !yo.email) return;
    try {
      MailApp.sendEmail({ to: yo.email, subject: '[Asistencia] ' + emp.nombre + ' pidió un permiso',
        body: emp.nombre + ' (' + emp.area + ') pidió un permiso.\n\nTipo: ' + tipo + '\nFecha: ' + fecha +
              '\nMotivo: ' + motivo + '\n\nRevísalo en la app de asistencia: "Permisos de mi equipo".' });
    } catch (e) { }
  });
}

function leerDispositivos(yaLeidas) {
  var m = {};
  (yaLeidas || filas(HOJA.dev, COLS.dev)).forEach(function (f) {
    if (f.emp_id) m[String(f.emp_id)] = String(f.dispositivo || '');
  });
  return m;
}

function registrarDispositivo(emp, deviceId) {
  var h = hoja(HOJA.dev, COLS.dev);
  var datos = h.getDataRange().getValues();
  var cab = datos[0], cEmp = cab.indexOf('emp_id');
  var valores = filaSegunCab(cab, { emp_id: emp.id, nombre: emp.nombre,
                                    dispositivo: deviceId, desde: new Date(), liberado_por: '' });
  for (var i = 1; i < datos.length; i++) {
    if (String(datos[i][cEmp]) === emp.id) {
      h.getRange(i + 1, 1, 1, valores.length).setValues([valores]);
      return;
    }
  }
  h.appendRow(valores);
}

/* ── Celulares vinculados, para entender un rechazo de un vistazo ──────────
   Lo aprendido el 04/12: un asesor nuevo no podía marcar porque su primera marca
   la hizo desde otro navegador (un enlace abierto dentro de WhatsApp), y ese quedó
   como «su celular». La hoja Dispositivos solo guarda un identificador; el equipo
   y el navegador salen de lo que declaró el celular en sus marcas, y los intentos
   rechazados, de la hoja Alertas. Solo lee: la regla no cambia. */
function fechaHoraTexto(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm');
  }
  return String(v);
}

/* El id lo arma la app: 'D' + la hora en que ese navegador abrió la app por
   primera vez (base 36) + 6 caracteres al azar. De ahí sale esa fecha. */
function creadoDelId(id) {
  var m = /^D([0-9a-z]+)[0-9a-z]{6}$/.exec(String(id || ''));
  if (!m) return '';
  var ms = parseInt(m[1], 36);
  if (!(ms > 1704067200000 && ms < new Date().getTime() + 86400000)) return '';
  return Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM-dd HH:mm');
}

/* Marcas y rechazos de los últimos CEL_DIAS días: con un vínculo viejo, leer desde
   su fecha era leer casi todo Marcajes (y Alertas se leía entera) en cada consulta. */
var CEL_DIAS = 60;
function listarCelulares() {
  var porEmp = {}, out = [], minDesde = '';
  var hoy = ahoraISO().fecha;
  var corte = Utilities.formatDate(new Date(new Date(hoy + 'T12:00:00').getTime() - CEL_DIAS * 86400000), TZ, 'yyyy-MM-dd');
  filas(HOJA.dev, COLS.dev).forEach(function (f) {
    if (!f.emp_id) return;
    var x = { empId: String(f.emp_id), nombre: String(f.nombre || ''), dispositivo: String(f.dispositivo || ''),
              desde: fechaHoraTexto(f.desde), idCreado: creadoDelId(f.dispositivo),
              pendiente: String(f.dispositivo_pendiente || ''),
              equipo: '', primeraMarca: '', marcas: 0, intentos: 0, ultimoIntento: null, equiposRechazados: [] };
    porEmp[x.empId] = x; out.push(x);
    var d = x.desde.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (!minDesde || d < minDesde)) minDesde = d;
  });
  if (!out.length) return { ok: true, celulares: [], dias: CEL_DIAS, desde: corte };
  // El equipo con que se vinculó: lo que declaró el celular en su primera marca con ese
  // id dentro de la ventana (si se vinculó antes, la primera de los últimos CEL_DIAS días)
  var mar = filasDesde(HOJA.mar, COLS.mar, minDesde && minDesde > corte ? minDesde : corte);
  for (var i = 0; i < mar.length; i++) {
    var x = porEmp[String(mar[i].emp_id)];
    if (!x || !x.dispositivo || String(mar[i].dispositivo) !== x.dispositivo) continue;
    if (fechaTexto(mar[i].fecha) < corte) continue;      // una fila fuera de orden, anterior a la ventana
    x.marcas++;
    if (!x.primeraMarca) { x.primeraMarca = fechaTexto(mar[i].fecha) + ' ' + horaTexto(mar[i].hora); x.equipo = String(mar[i].equipo || ''); }
  }
  // Intentos rechazados desde otro equipo, desde que tiene este vínculo
  var hAle = libro().getSheetByName(HOJA.ale);
  if (hAle && hAle.getLastRow() > 1) {
    filasDesde(HOJA.ale, COLS.ale, corte).forEach(function (a) {
      var y = porEmp[String(a.emp_id)];
      if (!y || String(a.tipo || '').indexOf('MARCAJE RECHAZADO') !== 0) return;
      var f = fechaTexto(a.fecha);
      if (f < corte) return;
      if (y.desde && f < y.desde.slice(0, 10)) return;
      y.intentos++;
      var eq = String(a.equipo || '');
      y.ultimoIntento = { fecha: f, hora: horaTexto(a.hora), equipo: eq };
      if (eq && y.equiposRechazados.indexOf(eq) < 0 && y.equiposRechazados.length < 5) y.equiposRechazados.push(eq);
    });
  }
  return { ok: true, celulares: out, dias: CEL_DIAS, desde: corte };
}

/** Libera el vínculo para que la persona pueda registrar otro celular. */
function liberarDispositivo(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var ids = [];
  if (p.ids)         ids = (typeof p.ids === 'string') ? JSON.parse(p.ids) : p.ids;
  else if (p.id)     ids = [p.id];
  else if (p.empId)  ids = [p.empId];   // se admite el otro nombre: una app en caché
                                        // podría mandarlo así, y quedarse sin liberar
                                        // deja a esa persona sin poder marcar
  if (!ids.length) return { ok: false, error: 'Indica de quién liberar el celular.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = hoja(HOJA.dev, COLS.dev);
    var datos = h.getDataRange().getValues();
    var cab = datos[0], cEmp = cab.indexOf('emp_id');
    var n = 0;
    for (var i = datos.length - 1; i >= 1; i--) {
      if (ids.indexOf(String(datos[i][cEmp])) >= 0) { h.deleteRow(i + 1); n++; }
    }
    // v27 (controlCelulares): liberar no dejaba rastro de quién lo hizo
    if (n && controlActivo(leerConfig(), 'controlCelulares')) {
      registrarAlerta('CELULAR LIBERADO', null, 'Celular liberado de ' + ids.join(', ') + ' por ' + firmaDe(usuarioDe(p)), {}, '');
    }
    return { ok: true, liberados: n };
  } finally { lock.releaseLock(); }
}

/* ── v27: un celular aprobado por persona (interruptor controlCelulares) ────

   Con el interruptor apagado todo lo de arriba sigue igual. Encendido:
     · el celular de OTRA persona (aprobado o esperando) se rechaza siempre, con
       'otro_dispositivo', que la app vieja ya explica en pantalla y saca de la
       cola: la cola manda confirmar:true sin preguntar y ya no sirve para nada;
     · un celular nuevo (primero, cambio de teléfono, navegador borrado) NO se
       rechaza: la marca se guarda POR_REVISAR y el celular queda esperando que
       Administración lo apruebe de un toque (acción 'celular'). */

/* El vínculo de cada persona: el celular aprobado y el que espera aprobación. */
function leerCelulares() {
  var m = {};
  filas(HOJA.dev, COLS.dev).forEach(function (f) {
    if (f.emp_id) m[String(f.emp_id)] = { disp: String(f.dispositivo || ''), pend: String(f.dispositivo_pendiente || ''),
                                          pendDesde: f.pendiente_desde ? new Date(f.pendiente_desde).getTime() || 0 : 0,
                                          nombre: String(f.nombre || '') };
  });
  return m;
}

function celularesPendientes() {
  var out = {}, cels = leerCelulares();
  for (var id in cels) if (cels.hasOwnProperty(id) && cels[id].pend) {
    out[id] = { pend: cels[id].pend, desde: cels[id].pendDesde, tenia: !!cels[id].disp };
  }
  return out;
}

/* De quién es ese celular APROBADO, sin contar a la persona dada. Un celular que
   otra persona solo tiene «esperando» no la hace dueña: el verdadero dueño podría
   ser quien marca ahora, y no puede perder las marcas de su cola. */
function duenoDeCelular(cels, deviceId, salvo) {
  for (var eid in cels) {
    if (!cels.hasOwnProperty(eid) || eid === String(salvo)) continue;
    if (cels[eid].disp === deviceId) return eid;
  }
  return '';
}

/* Quién más lo tiene esperando (para avisarlo), sin contar a la persona dada. */
function esperandoPorOtro(cels, deviceId, salvo) {
  for (var eid in cels) {
    if (!cels.hasOwnProperty(eid) || eid === String(salvo)) continue;
    if (cels[eid].pend === deviceId) return eid;
  }
  return '';
}

function nombreDeEmp(emps, id, cels) {
  for (var q = 0; q < emps.length; q++) if (emps[q].id === id) return emps[q].nombre;
  return (cels && cels[id] && cels[id].nombre) || id;
}

/* Con el control apagado: ¿ese celular es el que esta persona tiene esperando? */
function celularEsperando(empId, deviceId) {
  if (!deviceId) return false;
  var cels = leerCelulares();
  var c = cels[String(empId)];
  if (!(c && c.pend && c.pend === deviceId)) return false;
  return !duenoDeCelular(cels, deviceId, empId);       // si ya es el aprobado de otro, no
}

/* Escribe solo los campos dados de la fila de esa persona; los demás se conservan. */
function guardarCelular(emp, campos) {
  var h = asegurarColumnas(HOJA.dev, colsV27('dev'));
  var datos = h.getDataRange().getValues();
  var cab = datos[0].map(function (x) { return String(x == null ? '' : x).trim(); });
  var cEmp = cab.indexOf('emp_id');
  for (var i = 1; i < datos.length; i++) {
    if (String(datos[i][cEmp]) === String(emp.id)) {
      var obj = {};
      for (var j = 0; j < cab.length; j++) if (cab[j]) obj[cab[j]] = datos[i][j];
      for (var k in campos) if (campos.hasOwnProperty(k)) obj[k] = campos[k];
      var valores = filaSegunCab(cab, obj);
      h.getRange(i + 1, 1, 1, valores.length).setValues([valores]);
      return;
    }
  }
  var nuevo = { emp_id: emp.id, nombre: emp.nombre };
  for (var q in campos) if (campos.hasOwnProperty(q)) nuevo[q] = campos[q];
  h.appendRow(filaSegunCab(cab, nuevo));
}

/**
 * La parte de marcar() que decide sobre el celular cuando controlCelulares está
 * encendido. Devuelve {rechazo} (cortar con esa respuesta), {nuevo} (se registra
 * POR_REVISAR) o {} (es su celular aprobado).
 */
function controlCelular(emp, emps, deviceId, p, cfg, cuando) {
  var cels = leerCelulares();
  var mio = cels[emp.id] || { disp: '', pend: '' };
  if (mio.disp && mio.disp === deviceId) return {};
  var dueno = duenoDeCelular(cels, deviceId, emp.id);
  if (dueno) {
    var otroNombre = nombreDeEmp(emps, dueno, cels);
    avisarCelularAjeno(emp, otroNombre, p, cfg, cuando);
    return { rechazo: respuestaCelularAjeno(emp, otroNombre) };
  }
  var otro = esperandoPorOtro(cels, deviceId, emp.id);
  return { nuevo: { deviceId: deviceId, tenia: mio.disp, yaEsperaba: mio.pend === deviceId, reemplaza: mio.pend && mio.pend !== deviceId,
                    esperaOtro: otro ? nombreDeEmp(emps, otro, cels) : '' } };
}

/* Celular APROBADO de otra persona: rechazo definitivo (la app vieja lo explica y
   lo saca de la cola), con alerta y correo. */
function respuestaCelularAjeno(emp, otroNombre) {
  return { ok: false, motivo: 'otro_dispositivo',
           error: 'Este celular es el de ' + otroNombre + '. Marca desde tu propio celular.',
           nombre: emp.nombre };
}

function avisarCelularAjeno(emp, otroNombre, p, cfg, cuando) {
  var envio = avisarPorCorreo(cfg, 'Intento de marcar desde el celular de otra persona',
    emp.nombre + ' intentó marcar desde el celular de ' + otroNombre + '.\n\n' +
    'Fecha: ' + ahoraISO().fecha + ' ' + ahoraISO().hora + (cuando ? '\nMarcado en el celular: ' + cuando : '') + '\n' +
    'Equipo usado: ' + (p.equipo || 'desconocido') + '\n\n' +
    'El marcaje fue RECHAZADO. Cada persona marca desde su propio celular.');
  registrarAlerta('MARCAJE RECHAZADO · celular de otra persona', emp,
    'Intentó marcar desde el celular de ' + otroNombre + (cuando ? ' (enviado con retraso, marcado ' + cuando + ')' : '') +
    '. Rechazado.', p, envio);
}

/* Deja el celular esperando aprobación. Se llama DESPUÉS de escribir la marca,
   dentro del candado: un rechazo por GPS ya no deja nada vinculado. */
function guardarCelularNuevo(emp, nuevo) {
  if (nuevo.yaEsperaba) return;
  guardarCelular(emp, { dispositivo_pendiente: nuevo.deviceId, pendiente_desde: new Date(),
                        estado: nuevo.tenia ? 'APROBADO' : 'PENDIENTE' });
}

/* El correo y la alerta del celular nuevo, ya fuera del candado. Una sola vez:
   las marcas siguientes desde el mismo celular no vuelven a avisar. */
function avisarCelularNuevo(emp, nuevo, p, cfg) {
  if (nuevo.compartidoCon) {
    registrarAlerta('UN CELULAR, VARIAS PERSONAS', emp, 'Marcó desde un celular que no es el suyo aprobado y que hoy ya marcó por: ' +
      nuevo.compartidoCon + '. Se registró POR REVISAR.', p, '');
  }
  if (nuevo.yaEsperaba) return;
  var envio = avisarPorCorreo(cfg, 'Celular nuevo por aprobar',
    emp.nombre + ' marcó desde un celular nuevo' + (nuevo.tenia ? ' (ya tenía otro aprobado)' : '') + '.\n\n' +
    'Fecha: ' + ahoraISO().fecha + ' ' + ahoraISO().hora + '\n' +
    'Equipo usado: ' + (p.equipo || 'desconocido') + '\n\n' +
    'La marca se guardó POR REVISAR. Apruébalo o recházalo en el panel.');
  registrarAlerta('CELULAR NUEVO POR APROBAR', emp,
    'Marcó desde un celular nuevo' + (nuevo.reemplaza ? ' (reemplaza a otro que esperaba)' : '') +
    (nuevo.esperaOtro ? ' (también lo tiene esperando ' + nuevo.esperaOtro + ')' : '') +
    '. La marca quedó por revisar.', p, envio);
}

/**
 * Administración aprueba o rechaza el celular nuevo de una persona, de un toque.
 * Aprobar lo deja como su celular y da por buenas las marcas que quedaron por
 * revisar SOLO por ser de ese celular. Rechazar quita el pedido: esas marcas
 * siguen POR_REVISAR y se borran desde Corregir (queda rastro).
 */
function resolverCelular(p) {
  olvidar();
  var empId = String(p.empId || p.id || '');
  var decision = String(p.decision || '').toUpperCase();
  if (decision !== 'APROBAR' && decision !== 'RECHAZAR') return { ok: false, error: 'La decisión debe ser APROBAR o RECHAZAR.' };
  var emp = null, emps = leerPersonal();
  for (var i = 0; i < emps.length; i++) if (emps[i].id === empId) emp = emps[i];
  if (!emp) return { ok: false, error: 'No encontramos a esa persona.' };
  var x = usuarioDe(p);
  if (!x || !x.empId) return { ok: false, motivo: 'no_autorizado', error: MSG_SIN_VINCULO };
  if (mismaPersona(x, emp)) return { ok: false, motivo: 'no_autorizado', error: 'No puedes aprobar tu propio celular.' };
  var firma = firmaDe(x);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var cel = leerCelulares()[empId];
    if (!cel || !cel.pend) return { ok: false, error: 'Esa persona no tiene un celular esperando aprobación.' };
    var pend = cel.pend, marcas = 0;
    if (decision === 'APROBAR') {
      guardarCelular(emp, { dispositivo: pend, desde: new Date(), liberado_por: '', estado: 'APROBADO',
                            dispositivo_pendiente: '', pendiente_desde: '', aprobado_por: firma, aprobado_el: new Date() });
      marcas = quitarMotivoRevision(function (f) {
        return String(f.emp_id) === empId && String(f.dispositivo) === pend;
      }, ['CELULAR_NUEVO', 'CELULAR_COMPARTIDO'], 'celular aprobado por ' + firma);
      // Ya tiene dueño: nadie más puede tenerlo «esperando» (ni siquiera con el
      // control apagado, ver celularEsperando).
      var todos = leerCelulares();
      for (var oid in todos) {
        if (!todos.hasOwnProperty(oid) || oid === empId || todos[oid].pend !== pend) continue;
        guardarCelular({ id: oid, nombre: todos[oid].nombre },
                       { dispositivo_pendiente: '', pendiente_desde: '', estado: todos[oid].disp ? 'APROBADO' : '' });
        registrarAlerta('CELULAR RECHAZADO', { id: oid, nombre: todos[oid].nombre },
          'El celular que tenía esperando se aprobó para ' + emp.nombre + ' (por ' + firma + '). Sus marcas desde él siguen por revisar.',
          { deviceId: pend }, '');
      }
    } else {
      guardarCelular(emp, { dispositivo_pendiente: '', pendiente_desde: '', estado: cel.disp ? 'APROBADO' : '' });
    }
    registrarAlerta(decision === 'APROBAR' ? 'CELULAR APROBADO' : 'CELULAR RECHAZADO', emp,
      (decision === 'APROBAR' ? 'Celular nuevo aprobado' : 'Celular nuevo rechazado') + ' por ' + firma +
      (marcas ? '. ' + marcas + ' marca(s) desde ese celular quedan aprobadas.' : '.'), { deviceId: pend }, '');
    return { ok: true, decision: decision, marcasAprobadas: marcas };
  } finally { lock.releaseLock(); }
}

/* ══════════════════════════════════════════════════════════════
   MARCAJE — el servidor decide la hora y el estado, nunca el celular
   ══════════════════════════════════════════════════════════════ */

/* kio: solo lo pasa kioscoMarcar(), después de comprobar el secreto del equipo de
   recepción ({sede, codigo, foto, fotoId}). Un pedido de fuera no puede traerlo:
   enrutar llama a marcar(p) con un solo argumento. */
function marcar(p, kio) {
  if (!kio) p.origen = origenSinKiosco_(p.origen);
  // ── FUERA DEL CANDADO ──────────────────────────────────────────────────────
  // Todo esto solo lee. Tenerlo dentro obligaba a cada persona a esperar a que la
  // anterior terminara SEIS consultas a la hoja, y con el equipo entrando a la
  // misma hora la cola llegaba a medio minuto: la app cortaba y los marcajes se
  // iban a la cola del celular. Dentro del candado queda únicamente lo que de
  // verdad necesita exclusividad: comprobar duplicados y escribir.
  var cfg  = leerConfig();
  var emps = leerPersonal();
  var emp  = buscarEmp(emps, p.id || p.dni || p.ident || '');

  // Solo las últimas filas: los controles que las usan miran el día de hoy, y
  // traerse la hoja entera se vuelve más caro cada día que pasa.
  var _mar = null;
  var marTodos = function () {
    if (_mar === null) _mar = filasUltimas(HOJA.mar, COLS.mar, 400);
    return _mar;
  };
    if (!emp)        return { ok: false, error: 'No encontramos ese dato en el registro de personal.', motivo: 'no_encontrado' };
    if (!emp.activo) return { ok: false, error: 'Ese colaborador está inactivo.', motivo: 'inactivo' };

    // --- Vinculación por dispositivo ---
    // El registro manual se salta el candado del celular y además fija la hora que
    // le manden. Eso solo puede hacerlo administración: sin esta comprobación,
    // cualquiera que supiera un DNI podía mandar origen MANUAL y marcar por otra
    // persona, a la hora que quisiera, esquivando todo el control.
    var manualAdmin = (p.origen === 'MANUAL');
    // v27 (controlManuales): quién carga lo dice Config, nunca uno mismo, con un
    // motivo de la lista y firmado con el usuario que entró, no con lo escrito.
    var ctlManual = manualAdmin && controlActivo(cfg, 'controlManuales');
    var autorManual = null;
    if (ctlManual) {
      autorManual = controlManual(p, emp, cfg);
      if (autorManual.error) return { ok: false, motivo: 'no_autorizado', error: autorManual.error };
    }
    // El jefe de área también registra a mano, pero solo a la gente de su equipo
    var rolManual = (manualAdmin && !ctlManual) ? rolDe(p) : '';
    if (manualAdmin && !ctlManual && rolManual === 'area' && !enAmbito(ambitoDe(p), emp.id)) {
      return { ok: false, motivo: 'no_autorizado', error: 'Solo puedes registrar marcas de la gente de tu equipo.' };
    }
    if (manualAdmin && !ctlManual && rolManual !== 'admin' && rolManual !== 'area') {
      return { ok: false, motivo: 'no_autorizado',
               error: 'El registro manual solo lo puede hacer administración.' };
    }
    // --- Punto fijo de recepción ---
    // Con controlKiosco apagado devuelve null. Va antes del celular y del GPS.
    var reglaKio = (kio || manualAdmin) ? null : kioscoRegla_(emp, p, cfg, marTodos);
    if (reglaKio && reglaKio.rechazo) return reglaKio.rechazo;
    // --- Huella (llave de acceso) ---
    // Con llaveModo apagado devuelve null y nada de lo que sigue cambia. Va antes del
    // celular y del GPS: una firma inválida no debe dejar ningún celular vinculado.
    // manualAdmin ya pasó la comprobación de rol de arriba: solo ESA marca no pide huella.
    var llave = kio ? null : llaveParaMarca(p, emp, cfg, manualAdmin);
    if (llave && llave.rechazar) return llave.rechazo;

    // v27 (controlCelulares, solo con exigirDispositivo): celular ajeno rechazado
    // siempre, celular nuevo registrado POR_REVISAR. Apagado, el bloque de siempre.
    var ctlCel = !manualAdmin && !kio && String(cfg.exigirDispositivo) === 'true' && controlActivo(cfg, 'controlCelulares');
    var diferidoPedido = (String(p.diferido) === 'true' || p.diferido === true) && !!p.fecha && !!p.hora;
    var marcadoEn = diferidoPedido ? String(p.fecha) + ' ' + String(p.hora) : '';
    var celularNuevo = null;
    if (ctlCel) {
      if (!String(p.deviceId || '')) {
        return { ok: false, motivo: 'sin_dispositivo',
                 error: 'No se pudo identificar este celular. Prueba a recargar la página.' };
      }
      var rc = controlCelular(emp, emps, String(p.deviceId), p, cfg, marcadoEn);
      if (rc.rechazo) return rc.rechazo;
      celularNuevo = rc.nuevo || null;
    }
    if (!manualAdmin && !kio && String(cfg.exigirDispositivo) === 'true' && !ctlCel) {
      var deviceId = String(p.deviceId || '');
      if (!deviceId) {
        return { ok: false, motivo: 'sin_dispositivo',
                 error: 'No se pudo identificar este celular. Prueba a recargar la página.' };
      }
      var devs = leerDispositivos();
      var suyo = devs[emp.id] || '';
      if (!suyo) {
        // Todavía no tiene celular propio, así que este marcaje se lo va a asignar.
        // Antes hay que mirar de quién es ese celular: si ya es el de otra persona,
        // esto es justo el caso de "marco por mi compañero desde mi teléfono", y sin
        // esta comprobación quedaba amarrado en silencio y sin aviso a nadie.
        var dueno = '';
        for (var eid in devs) {
          if (devs.hasOwnProperty(eid) && devs[eid] === deviceId && eid !== emp.id) dueno = eid;
        }
        if (dueno) {
          var otroNombre = '';
          for (var q = 0; q < emps.length; q++) if (emps[q].id === dueno) otroNombre = emps[q].nombre;
          otroNombre = otroNombre || dueno;

          if (!p.confirmar) {
            return { ok: false, motivo: 'celular_compartido', requiereConfirmar: true,
                     esDeOtro: true, otros: [otroNombre],
                     error: 'Este celular es el de ' + otroNombre + '.' };
          }
          var envio2 = avisarPorCorreo(cfg, 'Alguien marcó desde el celular de otra persona',
            emp.nombre + ' marcó desde el celular vinculado a ' + otroNombre + '.\n\n' +
            'Fecha: ' + ahoraISO().fecha + ' ' + ahoraISO().hora + '\n' +
            'Equipo usado: ' + (p.equipo || 'desconocido') + '\n\n' +
            'El marcaje SE REGISTRÓ, porque la persona confirmó en pantalla, y a partir\n' +
            'de ahora ese celular queda vinculado a ' + emp.nombre + '.\n' +
            'Si no corresponde, libera el vínculo en el panel, pestaña Celulares.');
          registrarAlerta('MARCÓ DESDE EL CELULAR DE OTRO', emp,
            'Marcó desde el celular vinculado a ' + otroNombre + '. Confirmó en pantalla y se registró.',
            p, envio2);
        }
        registrarDispositivo(emp, deviceId);          // primer marcaje: queda vinculado
      } else if (suyo !== deviceId && !celularEsperando(emp.id, deviceId)) {
        // (v27: el celular que quedó esperando aprobación mientras controlCelulares
        // estuvo encendido sigue siendo de esa persona aunque se apague el control)
        var envio1 = avisarPorCorreo(cfg, 'Intento de marcar desde otro celular',
          emp.nombre + ' intentó marcar desde un celular que no es el suyo.\n\n' +
          'Fecha: ' + ahoraISO().fecha + ' ' + ahoraISO().hora + '\n' +
          'Equipo usado: ' + (p.equipo || 'desconocido') + '\n\n' +
          'El marcaje fue RECHAZADO. Si cambió de teléfono, libera su vínculo en\n' +
          'Configuración → Un celular por persona.');
        registrarAlerta('MARCAJE RECHAZADO · celular ajeno', emp,
          'Intentó marcar desde un celular que no es el suyo. El marcaje fue rechazado.',
          p, envio1);
        return { ok: false, motivo: 'otro_dispositivo',
                 error: 'Este celular no está vinculado a tu registro. Si cambiaste de teléfono, pídele a Administración que lo libere.',
                 nombre: emp.nombre };
      }
    }

    // La hoja se prepara antes de leerla (marTodos) y de hacer cola. Las columnas
    // v27 solo se agregan si algún control que las usa está encendido.
    var usaColsV27 = ctlCel || ctlManual || controlActivo(cfg, 'controlDiferidos') || !!(reglaKio && reglaKio.codigo);
    var hMar = asegurarColumnas(HOJA.mar, kio ? colsKioscoMar() : llave ? colsLlaveMar() : usaColsV27 ? colsV27('mar') : COLS.mar);

    // --- Un mismo celular marcando por varias personas el mismo día ---
    // Es la señal más clara de que alguien está marcando por un compañero.
    // No se bloquea (a veces es legítimo: un celular prestado de verdad), pero
    // se pide confirmar y queda constancia, con aviso inmediato por correo.
    if (!manualAdmin && p.deviceId) {
      var hoyF = ahoraISO().fecha;
      var otros = {};
      marTodos().forEach(function (m) {
        if (String(m.dispositivo) === String(p.deviceId) &&
            fechaTexto(m.fecha) === hoyF &&
            String(m.emp_id) !== emp.id &&
            // v27: con control de celulares solo cuentan las marcas hechas desde
            // un celular, no las que el panel cargó a mano desde ese aparato
            !(ctlCel && String(m.origen || 'APP') !== 'APP')) {
          otros[String(m.emp_id)] = String(m.nombre);
        }
      });
      var nombres = [];
      for (var k in otros) if (otros.hasOwnProperty(k)) nombres.push(otros[k]);

      if (nombres.length) {
        // v27: un celular que no es el aprobado de nadie y que hoy ya marcó por otra
        // persona no se rechaza (podría ser el verdadero dueño, con marcas en su
        // cola): se guarda POR_REVISAR, sin preguntar, con alerta. Si es SU celular
        // aprobado, sigue lo de siempre: confirmar y aviso.
        if (ctlCel && celularNuevo) celularNuevo.compartidoCon = nombres.join(', ');
        else if (!p.confirmar) {
          return { ok: false, motivo: 'celular_compartido',
                   requiereConfirmar: true,
                   otros: nombres,
                   error: 'Este celular ya marcó hoy por ' + nombres.join(', ') + '.' };
        }
        if (!(ctlCel && celularNuevo)) {
        var envio3 = avisarPorCorreo(cfg, 'Un celular marcó por varias personas',
          'Se registró un marcaje de ' + emp.nombre + ' desde un celular que hoy ya había\n' +
          'marcado por: ' + nombres.join(', ') + '\n\n' +
          'Fecha: ' + hoyF + ' ' + ahoraISO().hora + '\n' +
          'Equipo: ' + (p.equipo || 'desconocido') + '\n\n' +
          'La persona confirmó que quería hacerlo. Puede ser legítimo —un celular\n' +
          'prestado— o puede ser que alguien esté marcando por un compañero.\n' +
          'Revísalo en el panel, pestaña Análisis.');
        registrarAlerta('UN CELULAR, VARIAS PERSONAS', emp,
          'Marcó desde un celular que hoy ya había marcado por: ' + nombres.join(', ') +
          '. Confirmó en pantalla y se registró.', p, envio3);
        }
      }
    }

    var t = ahoraISO();
    var fecha = p.fecha || t.fecha;
    var hora  = p.hora  || t.hora;
    // El celular NO decide la hora de un marcaje normal: la pone el servidor.
    // Se respeta la que llega solo en dos casos, ambos de un día ya pasado:
    //   MANUAL    → lo carga administración con un motivo
    //   DECLARADO → la persona declara al día siguiente la salida que olvidó
    // 'diferido' es un marcaje que la persona hizo en su celular pero que no pudo
    // enviarse en el momento por falta de red. La hora buena es la de entonces, no
    // la de ahora: si se la pusiéramos ahora, alguien que marcó a las 9 y recuperó
    // señal a mediodía aparecería con tres horas de tardanza que no cometió.
    // Se acepta acotada —nunca al futuro, nunca más de quince días atrás— porque es
    // la única vía por la que el celular puede influir en la hora de un marcaje.
    // Fueron tres días hasta octubre de 2026: el servidor estuvo caído del 3 al 7,
    // la gente abrió la app recién el 9 y las entradas del lunes 5 quedaron
    // registradas con la fecha y la hora del viernes.
    var diferido = (String(p.diferido) === 'true' || p.diferido === true) && !!p.fecha && !!p.hora;
    // v27 (controlDiferidos): un diferido NUNCA se rechaza, pero el sospechoso
    // queda POR_REVISAR. DECLARADO es solo lo que fue: la SALIDA de un día ya
    // pasado que la persona declara después (la app actual ya no lo manda). Con
    // cualquier otra cosa fijaba su propia hora y se saltaba el GPS, también en una
    // entrada de hoy. Esa regla va SIEMPRE, sin interruptor (arreglo urgente 27);
    // fuera de ese caso se registra como una marca normal.
    var ctlDif = controlActivo(cfg, 'controlDiferidos');
    var revision = [], retrasoMin = '';
    if (autorManual && autorManual.revision) revision.push(autorManual.revision);
    if (p.origen === 'DECLARADO' &&
        !(String(p.tipo || '').toUpperCase() === 'SALIDA' && !!p.fecha && String(p.fecha) < t.fecha)) {
      p.origen = 'APP';
    }
    if (p.origen === 'GESTION') p.origen = 'APP';                 // ese origen solo lo escribe el servidor al aprobar
    if (String(p.origen || '').toUpperCase() === 'CORREGIDO') p.origen = 'APP';   // CORREGIDO tampoco (39): ningún cliente lo manda
    if (esOrigenPermiso_(p.origen)) p.origen = 'APP';             // PERMISO tampoco (39): la de un pedido es una marca normal
    var conFechaPropia = (p.origen === 'MANUAL' || p.origen === 'DECLARADO' || diferido);
    if (!conFechaPropia) { fecha = t.fecha; hora = t.hora; }
    if (conFechaPropia && fecha > t.fecha) {                                        // nunca al futuro
      fecha = t.fecha; hora = t.hora;
      if (ctlDif && diferido) revision.push('DIFERIDO_FUTURO');
    }
    if (diferido) {
      var limite = new Date(new Date(t.fecha + 'T12:00:00').getTime() - 15 * 86400000);
      if (fecha < Utilities.formatDate(limite, TZ, 'yyyy-MM-dd')) {
        fecha = t.fecha; hora = t.hora;
        if (ctlDif) revision.push('DIFERIDO_VIEJO');
      }
    }
    if (ctlDif && diferido) {
      // Hoy, con una hora posterior a la de llegada: el reloj del celular estaba
      // adelantado (así una salida temprana parecía completa). Vale la de llegada.
      if (fecha === t.fecha && aMin(String(hora).slice(0, 5)) > aMin(t.hora) + 2) {
        hora = t.hora;
        if (revision.indexOf('DIFERIDO_FUTURO') < 0) revision.push('DIFERIDO_FUTURO');
      }
      retrasoMin = minutosDeRetraso(fecha, hora, t);
      if (retrasoMin === '') revision.push('DIFERIDO_ILEGIBLE');
      else if (retrasoMin > numeroCfg(cfg, 'diferidoHorasMax', 12, true) * 60) revision.push('DIFERIDO_TARDE');
    }
    // DECLARADO (salida de un día pasado): el mismo plazo de 15 días que un
    // diferido y, si llega con más de diferidoHorasMax de retraso, por revisar.
    if (ctlDif && p.origen === 'DECLARADO') {
      // Más de 15 días: se guarda con SU fecha y por revisar. Pasarlo a hoy (como
      // un diferido) inventaba una salida de hoy y la salida real salía duplicada.
      var limiteD = new Date(new Date(t.fecha + 'T12:00:00').getTime() - 15 * 86400000);
      var declViejo = fecha < Utilities.formatDate(limiteD, TZ, 'yyyy-MM-dd');
      if (declViejo) revision.push('DECLARADO_VIEJO');
      retrasoMin = minutosDeRetraso(fecha, hora, t);
      if (retrasoMin === '') revision.push('DIFERIDO_ILEGIBLE');
      else if (!declViejo && retrasoMin > numeroCfg(cfg, 'diferidoHorasMax', 12, true) * 60) revision.push('DECLARADO_TARDE');
    }

    var tipo = String(p.tipo || '').toUpperCase() === 'SALIDA' ? 'SALIDA' : 'ENTRADA';
    // asegurarColumnas y no hoja(): si el modelo de datos ganó una columna nueva,
    // la hoja se pone al día sola antes de escribir. Sin esto la fila se guarda
    // con un dato en una columna sin cabecera, y al releerla ese dato no aparece.
    // Fue lo que pasó con 'equipo': se enviaba, se escribía, y se leía vacío.
    // Evaluar el horario y validar la ubicación son solo lecturas, y si el GPS
    // rechaza no hace falta ni abrir el candado. Van antes, para que la parte
    // que hace cola sea lo más corta posible.
    var prog = leerProgramacion();
    var ev = tipo === 'ENTRADA' ? evaluarEntrada(emp, fecha, hora, cfg, prog)
                                : evaluarSalida(emp, fecha, hora, cfg, prog);
    // v27: dentro del plazo, la trampa es atrasar el reloj y marcar sin red. Se
    // reconoce porque la hora del celular borra una tardanza que la de llegada sí
    // tendría. No se rechaza: queda por revisar.
    if (ctlDif && diferido && tipo === 'ENTRADA' && fecha === t.fecha && revision.indexOf('DIFERIDO_TARDE') < 0 &&
        retrasoMin !== '' && retrasoMin >= minutosParaRevisar(cfg)) {
      var evLlegada = evaluarEntrada(emp, t.fecha, t.hora, cfg, prog);
      if (evLlegada.estado !== ev.estado || (evLlegada.tardanza || 0) > (ev.tardanza || 0)) revision.push('DIFERIDO_HORA');
    }
    if (llave && llave.codigo) revision.push(llave.codigo);
    if (celularNuevo) revision.push('CELULAR_NUEVO');
    if (celularNuevo && celularNuevo.compartidoCon) revision.push('CELULAR_COMPARTIDO');
    if (reglaKio && reglaKio.codigo) revision.push(reglaKio.codigo);
    if (kio && kio.codigo) revision.push(kio.codigo);
    // Día de campo: la salida de un día sin «Llegué a la primera visita» queda por revisar (nunca se bloquea)
    // (también la del equipo de recepción; la manual de Administración no)
    if (tipo === 'SALIDA' && !manualAdmin && campoSinLlegada_(cfg, emp.id, fecha)) {
      revision.push('CAMPO_SIN_LLEGADA');
      hMar = asegurarColumnas(HOJA.mar, kio ? colsKioscoMar() : llave ? colsLlaveMar() : colsV27('mar'));
    }
    // Día de campo rechazado o borrado después de usarlo: la salida desde fuera de la sede también se revisa
    var campoAnulado = tipo === 'SALIDA' && !manualAdmin && !kio && campoAnuladoHoy_(cfg, emp.id, fecha);
    // Se mide contra la sede más cercana de las que le corresponden a la persona
    // (oficina, fundo o cualquiera). Sin sedes adicionales, es la oficina de siempre.
    // El equipo de recepción no se mueve: su sede es la del alta.
    var ubic = kio ? { sede: kio.sede, sedeNombre: '', dist: null, dentro: true } : ubicacionEnSedes(emp, cfg, p.lat, p.lng);
    var dist = ubic.dist === null ? '' : ubic.dist;
    var fueraZona = (dist !== '') ? !ubic.dentro : false;

    // La ubicación se exigía SOLO en el celular. Aquí se guardaba la distancia pero
    // el marcaje se aceptaba igual, viniera de donde viniera. Daba lo mismo abrir por
    // el QR, por el enlace o desde la app instalada: la regla vivía en el aparato, y
    // el aparato es justo lo que no se puede dar por bueno. Con el modo "bloquear"
    // la decisión tiene que tomarse acá.
    //   - Teletrabajo y exentos quedan fuera: marcan legítimamente desde su casa.
    //   - MANUAL lo carga administración, que ya se identificó con su clave.
    //   - DECLARADO es la salida de un día anterior que la persona reconoce después;
    //     exigirle GPS a eso no tendría sentido, y queda marcado como declarado.
    // Un permiso aprobado de trabajo desde casa exime del GPS ese día: es
    // exactamente para lo que sirve, y sin esto la persona no podría marcar.
    // Programado para trabajar desde casa ese día: no se le exige ubicación.
    // Cuál de sus tramos cubre la hora a la que está marcando: si en ese momento
    // le toca estar en casa no se le exige ubicación, y si le toca oficina sí.
    // La misma persona el mismo día puede tener las dos cosas.
    var tramoAhora = segmentoEn(prog, emp.id, fecha, hora, true);
    var remotoProgramado = !!(tramoAhora && tramoAhora.modalidad === 'REMOTO');
    // El permiso solo se consulta si el GPS fuera a bloquear de verdad: leer la hoja
    // de permisos en cada marcaje cuesta tiempo dentro del candado, y casi nunca hay uno.
    // La SALIDA no se bloquea por ubicación: quien ya salió y olvidó marcar la
    // declaraba de memoria al día siguiente. Mejor la hora real desde la calle,
    // con su distancia a la vista, que una hora inventada. Queda como fuera de zona.
    var vaAValidarGps = tipo === 'ENTRADA' && !kio &&
                        !manualAdmin && p.origen !== 'DECLARADO' && !remotoProgramado &&
                        String(cfg.gpsModo) === 'bloquear' &&
                        String(emp.modalidad || 'PRESENCIAL') === 'PRESENCIAL';
    var permisoCasa = vaAValidarGps ? permisoAprobado(emp.id, fecha, 'CASA') : null;
    // La programación viene de la memoria (hasta 15 min). Antes de rechazar a alguien
    // por la ubicación se relee la hoja: si la jefatura acaba de ponerle hoy un tramo
    // desde casa (desde la app o a mano), no se le exige estar en la oficina.
    var sinCoords = p.lat === undefined || p.lat === '' || p.lat === null ||
                    p.lng === undefined || p.lng === '' || p.lng === null;
    if (vaAValidarGps && !permisoCasa && (sinCoords || fueraZona)) {
      var progHoja = null;
      try { progHoja = leerProgramacionDeHoja(); } catch (e) { progHoja = null; }
      var tramoHoja = progHoja ? segmentoEn(progHoja, emp.id, fecha, hora, true) : null;
      if (tramoHoja && tramoHoja.modalidad === 'REMOTO') {
        prog = progHoja;
        ev = evaluarEntrada(emp, fecha, hora, cfg, prog);
        vaAValidarGps = false;
      }
    }
    // Gestión externa aprobada por adelantado (controlGestion): abre esa entrada desde
    // donde esté. Se guarda igual la ubicación y la distancia. Apagado, siempre null.
    // Una marca de la cola (sin señal) trae la hora del celular: si es de más tarde que
    // ahora vale la de llegada, y siempre queda por revisar, porque aquí no hay ubicación
    // de la oficina que la respalde.
    var horaGes = diferido && fecha === t.fecha && aMin(String(hora).slice(0, 5)) > aMin(t.hora) + 2 ? t.hora : hora;
    var gestion = vaAValidarGps && !permisoCasa && (sinCoords || fueraZona)
      ? gestionParaMarcar(cfg, emp, fecha, horaGes, marTodos()) : null;
    // Día de campo aprobado (controlCampo): abre la entrada desde donde empiece, desde una hora antes. Apagado, null.
    var campoMar = vaAValidarGps && !permisoCasa && !gestion && (sinCoords || fueraZona) ? campoParaMarcar_(cfg, emp, fecha, horaGes) : null;
    // Dijo que empezaba en la oficina y la entrada es lejos de la sede: se registra, por revisar
    if (campoMar && !sinCoords && fueraZona && campoMar.inicio === 'OFICINA') {
      revision.push('CAMPO_INICIO_FUERA');
      hMar = asegurarColumnas(HOJA.mar, llave ? colsLlaveMar() : colsV27('mar'));
    }
    if (campoMar && sinCoords) {
      revision.push('CAMPO_SIN_UBICACION');
      hMar = asegurarColumnas(HOJA.mar, llave ? colsLlaveMar() : colsV27('mar'));
    }
    if (campoAnulado && (sinCoords || fueraZona)) {
      revision.push('CAMPO_ANULADO');
      hMar = asegurarColumnas(HOJA.mar, llave ? colsLlaveMar() : colsV27('mar'));
    }
    // Etapa 6 (B5): casa por emergencia pendiente. Sin aprobación previa abre la marca desde
    // casa y queda por revisar; con ella, no abre nada (el intento se anota más abajo). Solo
    // cuenta para la marca que sin ese pedido se habría bloqueado: la salida, la de quien
    // trabaja remoto o la que ya abre una gestión aprobada siguen como siempre, y rechazar
    // el pedido no las toca.
    var emerg = vaAValidarGps && !permisoCasa && !gestion && !campoMar && (sinCoords || fueraZona) ? casaEmergenciaVigente(cfg, emp.id, fecha) : null;
    if (emerg && !emerg.previa) {
      permisoCasa = emerg;
      revision.push('INCIDENCIA_CASA');
      hMar = asegurarColumnas(HOJA.mar, llave ? colsLlaveMar() : colsV27('mar'));
    }
    if (gestion && diferido) {
      if (horaGes !== hora) { hora = horaGes; ev = evaluarEntrada(emp, fecha, hora, cfg, prog); }
      if (retrasoMin === '') retrasoMin = minutosDeRetraso(fecha, hora, t);
      revision.push('DIFERIDO_GESTION');
      hMar = asegurarColumnas(HOJA.mar, llave ? colsLlaveMar() : colsV27('mar'));
    }
    if (vaAValidarGps && !permisoCasa && !gestion && emerg && emerg.previa) {
      // Etapa 6: pasó el tope (u otra razón de aprobación previa). Se anota el intento con su hora
      agregarAPermiso_(emerg.id, 'intentos', String(hora).slice(0, 5));
      registrarBloqueoServidor(emp, cfg, p, sinCoords ? 'sin_ubicacion' : 'fuera_zona', tipo, sinCoords ? null : ubic, diferido);
      return { ok: false, motivo: sinCoords ? 'sin_ubicacion' : 'fuera_zona',
               error: 'Tu pedido de emergencia pasó el tope del mes: RR.HH. tiene que aprobarlo antes. Cuando lo apruebe podrás marcar.' };
    }
    if (vaAValidarGps && !permisoCasa && !gestion && !campoMar) {
      if (sinCoords) {
        registrarBloqueoServidor(emp, cfg, p, 'sin_ubicacion', tipo, null, diferido);
        return { ok: false, motivo: 'sin_ubicacion',
                 error: 'Sin ubicación activada no se puede registrar tu asistencia. ' +
                        'Actívala y vuelve a intentar.' };
      }
      if (fueraZona) {
        registrarBloqueoServidor(emp, cfg, p, 'fuera_zona', tipo, ubic, diferido);
        return { ok: false, motivo: 'fuera_zona',
                 error: 'Estás a ' + dist + ' m de ' + (ubic.sedeNombre || 'la oficina') +
                        '. Acércate e inténtalo de nuevo.' };
      }
    }

    var id = 'M' + new Date().getTime() + Math.floor(Math.random() * 900 + 100);
    // Día con permiso de emergencia: la marca dice quién permitió el celular y por qué
    if (reglaKio && reglaKio.nota) {
      p.motivo = [String(p.motivo || '') || (diferido ? 'Enviado con retraso: el celular no tenía conexión al marcar' : ''),
                  reglaKio.nota].filter(function (x) { return x; }).join('. ');
    }

    // ── DESDE AQUÍ SÍ, CON CANDADO ────────────────────────────────────────────
    // Comprobar que no haya marcado ya y escribir tienen que ser una sola cosa:
    // si dos peticiones suyas llegaran a la vez, ambas verían "no ha marcado".
    var lock = LockService.getScriptLock();
    // La hoja y sus columnas se preparan antes: es una lectura de la cabecera y
    // no tiene por qué hacer cola.
    var despues = null;   // correos y alertas que no tienen por qué hacer cola
    var pedidoEmerg = null;   // etapa 6: la fila del pedido de emergencia, releída con el candado puesto

    lock.waitLock(30000);
    try {
    // Relectura fresca a propósito: si el control de duplicados usara la foto
    // tomada antes del candado, dos peticiones simultáneas de la misma persona
    // verían las dos "todavía no marcó" y se escribirían dos veces.
    var todos = filasUltimas(HOJA.mar, COLS.mar, 400);

    /* Tramo de 19:00 a 23:59 cuya salida se marca pasada la medianoche. Antes se
       rechazaba con sin_entrada: el día nuevo no tiene entrada y la de anoche solo
       se buscaba si era de las 21:00 en adelante. Ahora, si anoche quedó una entrada
       abierta y todavía no venció el margen de cierre, la salida va a ESE día a las
       23:59, la última hora que el día admite: escrita a las 00:02 quedaría antes
       de la entrada de la mañana y todos los cálculos del día la leerían al revés.
       La hora real queda en el motivo. El turno de madrugada no pasa por aquí. */
    var motivoCierre = '';
    if (tipo === 'SALIDA' && !manualAdmin && p.origen !== 'DECLARADO') {
      var cierre = tramoNocturnoAbierto(emp, fecha, hora, todos, cfg, prog);
      if (cierre && cierre.yaCerrado) {
        return { ok: true, duplicado: true, marcaje: filaAObjeto(cierre.yaCerrado),
                 aviso: 'Ya registraste tu salida de anoche.' };
      }
      if (cierre) {
        motivoCierre = 'Salida marcada a las ' + hora + ' del ' + fecha + ': ' + CIERRE_NOCHE;
        fecha = cierre.fecha;
        hora = '23:59';
        ev = evaluarSalida(emp, fecha, hora, cfg, prog);
      }
    }

    // Deduplicación: mismo cid, o misma persona + tipo + fecha
    // Excepción: la entrada de la noche (desde las 21:00) que abre un turno de
    // madrugada del día siguiente no choca con la entrada normal de ese día.
    var nocturna = tipo === 'ENTRADA' && esEntradaNocturna(emp, fecha, hora, cfg, prog);
    var cid = String(p.cid || '');
    var repetido = null, delDia = [];
    for (var i = 0; i < todos.length; i++) {
      var m = todos[i];
      var mismaFecha = fechaTexto(m.fecha) === fecha;
      if (cid && String(m.cid) === cid) {
        return { ok: true, duplicado: true, marcaje: filaAObjeto(m) };
      }
      if (String(m.emp_id) !== emp.id || !mismaFecha) continue;
      var mNoche = aMin(horaTexto(m.hora)) >= 21 * 60;
      // La entrada de la noche que abre el turno de mañana no es de este día
      if (String(m.tipo) === 'ENTRADA' && mNoche && esEntradaNocturna(emp, fecha, horaTexto(m.hora), cfg, prog)) {
        if (tipo === 'ENTRADA' && nocturna) repetido = m;
        continue;
      }
      delDia.push(m);
      if (String(m.tipo) === tipo && !(tipo === 'ENTRADA' && nocturna)) repetido = m;
    }
    /* Jornada partida: de 6 a 9 desde casa y de 19 a 23:59, o de 6 a 9 y de 10:30
       a 18 en la oficina. Cada tramo tiene su entrada y su salida. Una segunda
       entrada se admite si lo último del día fue una salida y lo que toca a esta
       hora es un tramo que empieza después de esa salida; una segunda salida, si
       lo último fue una entrada. Lo demás sigue siendo un doble toque. */
    if (repetido && !nocturna) {
      delDia.sort(function (a, b) { return aMin(horaTexto(a.hora)) - aMin(horaTexto(b.hora)); });
      var ult = delDia[delDia.length - 1];
      var permitido = false;
      if (ult && aMin(hora) > aMin(horaTexto(ult.hora))) {
        if (tipo === 'ENTRADA' && String(ult.tipo) === 'SALIDA') {
          var tramoSig = segmentoEn(prog, emp.id, fecha, hora, true);
          // Administración, que carga con su clave, puede registrar el otro tramo aunque no esté programado
          permitido = manualAdmin || !!(tramoSig && aMin(tramoSig.entrada) >= aMin(horaTexto(ult.hora)) - 60) ||
                      tramoEnMargen_(cfg, prog, emp.id, fecha, horaTexto(ult.hora), hora);
        }
        if (tipo === 'SALIDA' && String(ult.tipo) === 'ENTRADA') permitido = true;
      }
      if (!permitido) {
        return { ok: true, duplicado: true, marcaje: filaAObjeto(repetido),
                 aviso: tipo === 'ENTRADA' ? 'Ya registraste tu entrada hoy.' : 'Ya registraste tu salida hoy.' };
      }
    } else if (repetido) {
      return { ok: true, duplicado: true, marcaje: filaAObjeto(repetido), aviso: 'Ya registraste tu entrada hoy.' };
    }

    if (tipo === 'SALIDA') {
      var ayer = diaDespues(fecha, -1);
      var tieneEntrada = todos.some(function (m) {
        if (String(m.emp_id) !== emp.id || String(m.tipo) !== 'ENTRADA') return false;
        if (fechaTexto(m.fecha) === fecha) return true;
        // Turno de madrugada: la entrada se marcó anoche, pasadas las 21:00
        return fechaTexto(m.fecha) === ayer && aMin(horaTexto(m.hora)) >= 21 * 60;
      });
      // Quien registró su llegada porque no pudo marcarla puede marcar la salida
      // aunque todavía nadie la haya aprobado.
      if (!tieneEntrada) tieneEntrada = leerPermisos().some(function (x) {
        return String(x.empId) === emp.id && esLlegadaPorPermiso(x) &&
               x.fecha === fecha && x.estado !== 'RECHAZADO';
      });
      if (!tieneEntrada) return { ok: false, error: 'No hay una entrada registrada hoy.', motivo: 'sin_entrada' };
    }

    // v27: lo que se decidió del celular fuera del candado puede haber cambiado
    // (Administración aprobó ese celular para otra persona mientras tanto, u otra
    // marca de esta persona ya lo dejó esperando). Se vuelve a mirar aquí.
    if (ctlCel && celularNuevo) {
      var celsAhora = leerCelulares();
      var mioAhora = celsAhora[emp.id] || { disp: '', pend: '' };
      if (mioAhora.disp === celularNuevo.deviceId) {
        celularNuevo = null;
        revision = revision.filter(function (c) { return c !== 'CELULAR_NUEVO' && c !== 'CELULAR_COMPARTIDO'; });
      } else {
        var duenoAhora = duenoDeCelular(celsAhora, celularNuevo.deviceId, emp.id);
        if (duenoAhora) {
          var nomAhora = nombreDeEmp(emps, duenoAhora, celsAhora);
          despues = avisarCelularAjeno.bind(null, emp, nomAhora, p, cfg, marcadoEn);
          return respuestaCelularAjeno(emp, nomAhora);
        }
        celularNuevo.yaEsperaba = mioAhora.pend === celularNuevo.deviceId;
      }
    }

    // Etapa 6: mientras esta marca esperaba el candado pudieron resolver o borrar el pedido.
    // Aprobado: ya no hay nada que revisar. Rechazado o borrado: la marca se guarda igual y
    // queda por revisar, y se resuelve desde «Por revisar» como cualquiera.
    if (emerg && !emerg.previa) {
      try { pedidoEmerg = permisoPorId_(emerg.id); } catch (e) { pedidoEmerg = null; }
      var estEmerg = pedidoEmerg ? String(pedidoEmerg.f.estado || 'PENDIENTE') : '';
      if (estEmerg === 'APROBADO') revision = revision.filter(function (c) { return c !== 'INCIDENCIA_CASA'; });
      if (estEmerg !== 'PENDIENTE') pedidoEmerg = null;
    }

    // La programación del día manda sobre el turno: sin esto, alguien programado
    // de 6 a 12 un domingo saldría con una tardanza enorme contra su turno normal.
    var fila = llaveAnotar(llave, {
      ts_servidor: new Date(), id: id, cid: cid, emp_id: emp.id, dni: "'" + (emp.dni || ''),
      nombre: emp.nombre, area: emp.area, proyecto: emp.proyecto,
      fecha: fecha, hora: hora, tipo: tipo, origen: p.origen || 'APP', estado: ev.estado,
      tardanza: ev.tardanza || 0, anticipada: ev.anticipada || 0,
      lat: p.lat !== undefined ? p.lat : '', lng: p.lng !== undefined ? p.lng : '',
      dist: dist, fuera_zona: fueraZona ? 'SI' : 'NO', gps: p.gps || '',
      // El texto del cierre de la noche (motivoDeFila) va también en la marca que
      // queda por revisar: sin él, un segundo toque de esa salida no se reconocería.
      motivo: conGestion(gestion || campoMar, autorManual ? autorManual.motivo
            : revision.length ? (function (base) { return (base ? base + ' · ' : '') + textoRevision(revision, retrasoMin, tipo, p.origen); })
                                (motivoDeFila(String(p.motivo || ''), motivoCierre, false))
            : motivoDeFila(String(p.motivo || ''), motivoCierre, diferido)),
      registrado_por: autorManual ? autorManual.nombre : (p.registradoPor || ''),
      dispositivo: p.deviceId || '', equipo: p.equipo || '',
      sede: ubic.sede || '',
      autor_usuario: autorManual ? autorManual.usuario : '',
      revision: revision.length ? 'POR_REVISAR' : '', revision_motivo: revision.join(','),
      retraso_min: retrasoMin
    });
    if (kio) { fila.foto = kio.foto; fila.foto_id = kio.fotoId ? "'" + kio.fotoId : ''; }
    anexar(hMar, HOJA.mar, COLS.mar, fila);
    // Etapa 6: el id de la marca va al pedido que la abrió (con el candado puesto: quien lo
    // resuelva después ya la encuentra). Si no se pudo anotar, la marca se revisa aparte.
    if (pedidoEmerg) { try { anotarEnFila_(pedidoEmerg, 'marca_ids', id); } catch (e) { pedidoEmerg = null; } }
    if (celularNuevo) {
      guardarCelularNuevo(emp, celularNuevo);
      despues = avisarCelularNuevo.bind(null, emp, celularNuevo, p, cfg);
    }

    var respuesta = {
      ok: true,
      marcaje: {
        id: id, cid: cid, empId: emp.id, nombre: emp.nombre, dni: emp.dni, area: emp.area,
        proyecto: emp.proyecto, fecha: fecha, hora: hora, tipo: tipo,
        origen: p.origen || 'APP', estado: ev.estado,
        tardanza: ev.tardanza || 0, anticipada: ev.anticipada || 0,
        lat: p.lat || null, lng: p.lng || null, dist: dist === '' ? null : dist,
        fueraZona: fueraZona, gps: p.gps || '', sede: ubic.sede || '', srv: true
      },
      emp: { id: emp.id, nombre: emp.nombre, cargo: emp.cargo, area: emp.area, turno: emp.turno,
             modalidad: emp.modalidad, sede: emp.sede }
    };
    // v27: solo cuando quedó por revisar. La app vieja ignora las dos claves y
    // dice «registrada», que es cierto: la marca está guardada.
    if (revision.length) respuesta.marcaje.revision = 'POR_REVISAR';
    if (celularNuevo) respuesta.aviso = 'Tu marca quedó guardada. Este celular es nuevo: Administración tiene que aprobarlo.';
    else if (pedidoEmerg) respuesta.aviso = 'Marca registrada desde casa. RR.HH. la revisa con tu pedido de emergencia.';
    else if (revision.indexOf('INCIDENCIA_CASA') >= 0) respuesta.aviso = 'Marca registrada desde casa. Tu pedido de emergencia ya no está pendiente: RR.HH. revisa esta marca aparte.';
    return llaveRespuesta(llave, emp, p, respuesta);
  } finally {
    lock.releaseLock();
    if (despues) { try { despues(); } catch (e) { } }
  }
}

/* ══════════════════════════════════════════════════════════════
   BLOQUEOS DE UBICACIÓN
   Un rechazo por ubicación no dejaba rastro: no había forma de saber si quien
   quedó «fuera de zona» estaba de verdad lejos o dentro de la oficina con una
   mala lectura del GPS. marcar() lo anota cuando rechaza una entrada por
   fuera_zona o sin_ubicacion, con lo que trae ese mismo pedido: la distancia la
   calcula el servidor, el radio es el de la sede en Config, y el celular agrega
   la precisión (±m), cuántos segundos tenía la lectura y si era la aproximada.
   No hay otra forma de escribir aquí: solo queda quien de verdad intentó marcar.
   Solo informa y viene APAGADO: se enciende con registroBloqueos = true en Config
   (con él encendido, el celular en modo «bloquear» deja tocar el botón de la
   entrada aunque vea «fuera» y el servidor valida y anota). Apagado, el celular y
   el servidor se portan como en producción 27 y no se crea la hoja. Un fallo aquí
   nunca tumba un marcaje (todo va en try/catch y la respuesta no cambia).
   ══════════════════════════════════════════════════════════════ */
var BLOQ_MAX = 40;            // filas por persona cada 6 horas, como mucho
var BLOQ_EDAD_VIEJA = 120;    // segundos: una lectura más vieja no dice dónde estaba al marcar

function registroBloqueosActivo(cfg) {
  return controlActivo(cfg, 'registroBloqueos');      // encendido solo con true, SI, sí o 1
}

/* Filas de la hoja para el arranque del panel: solo con el registro encendido o si
   la hoja ya tiene algo (lo anotado antes de apagarlo se sigue viendo). Apagado y
   sin filas no viaja: el arranque queda igual que en la 27. */
function filasBloqueosParaPanel(cfg, r) {
  var n = contarBloqueos();
  if (n > 0 || registroBloqueosActivo(cfg)) r.bloqueosFilas = n;
}

function numBloq(v, max) {
  if (v === undefined || v === null || v === '') return '';
  var n = Number(v);
  if (isNaN(n) || n < 0) return '';
  return Math.min(Math.round(n), max || 100000000);
}

/* Texto para la hoja: sin saltos, corto, y nunca empezando con = + - @, que Sheets
   tomaría como fórmula. Se le antepone un apóstrofo (Sheets no lo muestra). */
function txtBloq(v, n) {
  var s = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').slice(0, n || 80);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/* Tope por persona: aunque solo escribe marcar(), nadie debe poder llenar la hoja. */
function cupoBloqueo(empId) {
  try {
    var c = CacheService.getScriptCache(), k = 'blq_n_' + empId;
    var n = Number(c.get(k)) || 0;
    if (n >= BLOQ_MAX) return false;
    c.put(k, String(n + 1), 21600);
  } catch (e) { }
  return true;
}

function anotarBloqueo(fila) {
  var h = asegurarColumnas(HOJA.blq, COLS.blq);
  anexar(h, HOJA.blq, COLS.blq, fila);
}

function radioDeSede(emp, cfg, sedeId) {
  var s = sedesDe(emp, cfg);
  for (var i = 0; i < s.length; i++) if (s[i].id === sedeId) return s[i].radio;
  return s.length ? s[0].radio : '';
}

/* Lo llama marcar() justo antes de devolver el rechazo. No cambia la respuesta. */
function registrarBloqueoServidor(emp, cfg, p, motivo, tipo, ubic, diferido) {
  try {
    if (!registroBloqueosActivo(cfg) || !cupoBloqueo(emp.id)) return;
    var ah = ahoraISO();
    var precision = numBloq(p.precision);
    var hayLectura = precision !== '' || (p.aproximada !== undefined && p.aproximada !== '');
    var aprox = String(p.aproximada) === 'true' || p.aproximada === true || (precision !== '' && precision >= 1000);
    anotarBloqueo({
      ts_servidor: new Date(), fecha: ah.fecha, hora: ah.hora, emp_id: emp.id, nombre: txtBloq(emp.nombre, 120),
      origen: 'SERVIDOR', motivo: motivo, tipo: tipo,
      dist: (ubic && ubic.dist !== null && ubic.dist !== undefined) ? ubic.dist : '',
      radio: (ubic && ubic.sede) ? radioDeSede(emp, cfg, ubic.sede) : '',
      precision: precision, edad_s: numBloq(p.edad, 864000), aproximada: hayLectura ? (aprox ? 'SI' : 'NO') : '',
      gps: txtBloq(p.gps, 20), sede: txtBloq((ubic && ubic.sede) || '', 30),
      equipo: txtBloq(p.equipo, 80), dispositivo: txtBloq(p.deviceId, 40), cid: txtBloq(p.cid, 40),
      detalle: diferido ? 'enviada desde la cola del celular' : ''
    });
  } catch (e) { /* solo informa: nunca puede tumbar un marcaje */ }
}

/* ¿Falla de lectura o de verdad lejos? La precisión es el radio de duda del
   celular: si alcanza para cubrir lo que le faltaba para entrar en la zona (con el
   radio de la sede del servidor), la persona pudo estar dentro. Una lectura
   aproximada o de más de dos minutos tampoco dice dónde estaba al marcar. */
function clasificarBloqueo(b) {
  if (b.dist === null) return 'SIN_UBICACION';
  if (b.aproximada) return 'FALLA_LECTURA';
  if (b.edadS !== null && b.edadS > BLOQ_EDAD_VIEJA) return 'FALLA_LECTURA';
  if (b.precision === null) return 'SIN_PRECISION';
  var sobrante = b.radio !== null ? b.dist - b.radio : b.dist;
  return b.precision >= sobrante ? 'FALLA_LECTURA' : 'LEJOS';
}

/* Cuántas filas tiene la hoja (sin leerlas): el panel muestra la sub pestaña solo si hay algo */
function contarBloqueos() {
  try { var h = libro().getSheetByName(HOJA.blq); return h ? Math.max(0, h.getLastRow() - 1) : 0; }
  catch (e) { return 0; }
}

function listarBloqueos(p, amb) {
  var hoyF = ahoraISO().fecha;
  var desde = p.desde || diaDespues(hoyF, -30), hasta = p.hasta || hoyF;
  var activo = registroBloqueosActivo(leerConfig());
  var h = libro().getSheetByName(HOJA.blq);
  if (!h || h.getLastRow() < 2) return { ok: true, activo: activo, bloqueos: [] };
  var n = function (v) { return (v === '' || v === null || v === undefined || isNaN(Number(v))) ? null : Number(v); };
  var out = filasDesde(HOJA.blq, COLS.blq, desde).map(function (f) {
    var b = {
      fecha: fechaTexto(f.fecha), hora: horaTexto(f.hora), empId: String(f.emp_id || ''), nombre: String(f.nombre || ''),
      origen: String(f.origen || ''), motivo: String(f.motivo || ''), tipo: String(f.tipo || ''),
      dist: n(f.dist), radio: n(f.radio), precision: n(f.precision), edadS: n(f.edad_s),
      aproximada: String(f.aproximada).toUpperCase() === 'SI', gps: String(f.gps || ''), sede: String(f.sede || ''),
      equipo: String(f.equipo || ''), detalle: String(f.detalle || '')
    };
    b.sobrante = (b.dist !== null && b.radio !== null) ? b.dist - b.radio : null;
    b.clasif = clasificarBloqueo(b);
    return b;
  }).filter(function (b) {
    return b.fecha >= desde && b.fecha <= hasta && (!amb || amb.ids[b.empId]);
  });
  out.reverse();
  return { ok: true, activo: activo, desde: desde, hasta: hasta, bloqueos: out };
}

function reporte(p, amb) {
  var desde = p.desde || '0000-01-01';
  var hasta = p.hasta || '9999-12-31';
  var out = filasDesde(HOJA.mar, COLS.mar, desde)
    .filter(function (m) {
      var f = fechaTexto(m.fecha);
      return f >= desde && f <= hasta && (!amb || amb.ids[String(m.emp_id)]);
    })
    .map(filaAObjeto);
  return { ok: true, marcajes: out, total: out.length };
}

/**
 * Borra marcajes: por id concreto, o todos los de un rango de fechas.
 * Sirve para limpiar los marcajes de prueba antes de arrancar en serio, y para
 * corregir un registro equivocado sin tener que buscar la fila a mano.
 */
function borrarMarcajes(p, amb) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var ids = [];
  if (p.ids)      ids = (typeof p.ids === 'string') ? JSON.parse(p.ids) : p.ids;
  else if (p.id)  ids = [p.id];
  var desde = p.desde || '', hasta = p.hasta || '';
  if (!ids.length && !(desde && hasta)) {
    return { ok: false, error: 'Indica los marcajes a borrar (id) o un rango de fechas (desde y hasta).' };
  }

  // v27 (controlManuales): borrar y volver a cargar era la otra forma de corregir
  // una marca y no dejaba rastro. Encendido, queda en Alertas quién borró qué, y
  // nadie borra lo suyo.
  var ctlBorrar = controlActivo(leerConfig(), 'controlManuales');
  var quienBorra = ctlBorrar ? quienPide(p) : null;
  if (ctlBorrar && (!quienBorra || !quienBorra.empId)) return { ok: false, motivo: 'no_autorizado', error: MSG_SIN_VINCULO };
  var propias = 0, rastro = [];

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = hoja(HOJA.mar, COLS.mar);
    var datos = h.getDataRange().getValues();
    if (datos.length < 2) return { ok: true, borrados: 0 };
    var cab = datos[0];
    var cId = cab.indexOf('id'), cFecha = cab.indexOf('fecha');
    var borrados = 0, detalle = [];
    // De abajo hacia arriba: borrar filas no corre las que faltan por revisar
    for (var i = datos.length - 1; i >= 1; i--) {
      var id = String(datos[i][cId]);
      var f  = fechaTexto(datos[i][cFecha]);
      var coincide = ids.length ? (ids.indexOf(id) >= 0) : (f >= desde && f <= hasta);
      if (coincide && amb && !enAmbito(amb, datos[i][cab.indexOf('emp_id')])) coincide = false;   // no es de su gente
      if (coincide && ctlBorrar && mismaPersona(quienBorra, { id: String(datos[i][cab.indexOf('emp_id')]),
                                                             nombre: String(datos[i][cab.indexOf('nombre')] || '') })) {
        coincide = false; propias++;
      }
      if (coincide) {
        detalle.push(f + ' ' + String(datos[i][cab.indexOf('nombre')]) + ' ' + String(datos[i][cab.indexOf('tipo')]));
        if (ctlBorrar) rastro.push(f + ' ' + horaTexto(datos[i][cab.indexOf('hora')]) + ' ' + String(datos[i][cab.indexOf('tipo')]) +
                                   ' de ' + String(datos[i][cab.indexOf('nombre')]) + ' (' + origenMostrado_(String(datos[i][cab.indexOf('origen')] || 'APP'), datos[i][cab.indexOf('motivo')], datos[i][cab.indexOf('cid')], datos[i][cab.indexOf('dispositivo')]) +
                                   ', id ' + id + ')');
        h.deleteRow(i + 1);
        borrados++;
      }
    }
    var r = { ok: true, borrados: borrados, detalle: detalle.slice(0, 50) };
    if (propias) r.propias = propias;
    if (ctlBorrar && borrados) {
      registrarAlerta('MARCAS BORRADAS', null, borrados + ' marca(s) borrada(s) por ' + firmaDe(quienBorra) +
        (desde && !ids.length ? ' (rango ' + desde + ' a ' + hasta + ')' : '') + ': ' +
        rastro.slice(0, 20).join('; ') + (rastro.length > 20 ? '…' : ''), {}, '');
    }
    return r;
  } finally { lock.releaseLock(); }
}

function filaAObjeto(m) {
  var o = {
    id: String(m.id), cid: String(m.cid || ''), empId: String(m.emp_id),
    dni: soloDigitos(m.dni), nombre: String(m.nombre || ''), area: String(m.area || ''),
    proyecto: String(m.proyecto || ''),
    fecha: fechaTexto(m.fecha), hora: horaTexto(m.hora), tipo: String(m.tipo),
    origen: String(m.origen || 'APP'), estado: String(m.estado || ''),
    tardanza: Number(m.tardanza) || 0, anticipada: Number(m.anticipada) || 0,
    lat: m.lat === '' ? null : Number(m.lat), lng: m.lng === '' ? null : Number(m.lng),
    dist: m.dist === '' ? null : Number(m.dist),
    fueraZona: String(m.fuera_zona).toUpperCase() === 'SI',
    gps: String(m.gps || ''), motivo: String(m.motivo || ''),
    registradoPor: String(m.registrado_por || ''),
    dispositivo: String(m.dispositivo || ''),
    equipo: String(m.equipo || ''),
    sede: String(m.sede || ''),
    ts: new Date(m.ts_servidor).getTime() || 0,
    srv: true
  };
  if (m.autor_usuario) o.autorUsuario = String(m.autor_usuario);
  if (m.revision) { o.revision = String(m.revision); o.revisionMotivo = String(m.revision_motivo || ''); }
  if (m.retraso_min !== '' && m.retraso_min != null) o.retrasoMin = Number(m.retraso_min);
  if (m.llave) { o.llave = String(m.llave); o.llaveDetalle = String(m.llave_detalle || ''); }
  if (m.foto) o.foto = String(m.foto);          // equipo de recepción: si hay foto, nunca cuál
  return o;
}

/* ══════════════════════════════════════════════════════════════
   AUSENCIAS Y PADRÓN — el panel los sincroniza al servidor
   ══════════════════════════════════════════════════════════════ */

function guardarAusencia(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var lista = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : [];
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var n = escribir(HOJA.aus, COLS.aus, lista, function (a) {
      return { id: a.id, emp_id: a.empId, tipo: a.tipo, desde: a.desde, hasta: a.hasta,
               lugar: a.lugar || '', actividad: a.actividad || '', motivo: a.motivo || '',
               autorizado_por: a.autorizadoPor || '', creado: a.creado || '' };
    });
    return { ok: true, ausencias: n };
  } finally { lock.releaseLock(); }
}

/**
 * Escribir el padrón REEMPLAZA la hoja entera. Si llega una lista vacía o mucho
 * más corta que la actual, casi seguro es un error del que llama —un navegador
 * desactualizado, una sincronización a medias— y no una baja masiva real.
 * En ese caso se rechaza. Perder el padrón deja a todos sin poder marcar.
 */
function guardarPersonal(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var lista = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : [];
  var actual = leerPersonal().length;

  if (!lista.length && actual > 0) {
    return { ok: false, motivo: 'padron_vacio',
             error: 'Se rechazó: llegó un padrón vacío y en el servidor hay ' + actual +
                    ' colaboradores. Si de verdad quieres vaciarlo, hazlo desde la hoja de cálculo.' };
  }
  if (actual >= 5 && lista.length < actual / 2 && !p.forzar) {
    return { ok: false, motivo: 'padron_sospechoso',
             error: 'Se rechazó: llegaron ' + lista.length + ' colaboradores y en el servidor hay ' +
                    actual + '. Parece una sincronización incompleta. Recarga el panel y vuelve a intentar.' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    asegurarColumnas(HOJA.emp, COLS.emp);   // por si la columna 'planilla' aún no existe
    var n = escribir(HOJA.emp, COLS.emp, lista, function (e) {
      return { id: e.id, nombre: e.nombre, dni: "'" + (e.dni || ''), cargo: e.cargo || '',
               area: e.area || '', proyecto: e.proyecto || '', tel: "'" + (e.tel || ''),
               email: e.email || '', turno: e.turno || '', activo: e.activo ? 'SI' : 'NO',
               modalidad: e.modalidad || 'PRESENCIAL', planilla: e.planilla === false ? 'NO' : 'SI',
               sede: e.sede || '',
               vac_dias: (e.vacDias === null || e.vacDias === undefined || e.vacDias === '') ? '' : Number(e.vacDias),
               vac_desde: e.vacDesde ? "'" + fechaTexto(e.vacDesde) : '',
               dias: diasValidos(e.dias) ? JSON.stringify(diasValidos(e.dias)) : '' };
    });
    return { ok: true, personal: n };
  } finally { lock.releaseLock(); }
}

function guardarConfig(p) {
  olvidar();               // lo que se escriba aquí tiene que verse en el próximo pedido
  var cfg = p.datos ? (typeof p.datos === 'string' ? JSON.parse(p.datos) : p.datos) : {};
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // Guardar reescribe la hoja Config entera. Y estas tres nunca salen del servidor
    // —arranque las quita a propósito, para que no viajen a los celulares—, así que
    // el panel no las tiene y las mandaría en blanco. Sin esta guarda, cambiar una
    // tolerancia borraría la clave de administración y nadie podría volver a entrar.
    // Si llegan vacías se conserva lo que ya había. Para cambiarlas de verdad hay que
    // mandar un valor; para dejarlas en blanco, editar la hoja a mano.
    var previo = leerConfig();
    ['adminPass', 'vistaPass', 'correoAlertas'].forEach(function (k) {
      if (cfg[k] === undefined || String(cfg[k]) === '') cfg[k] = previo[k] || '';
    });

    var pares = [];
    ['empresa','sigla','lat','lng','radio','gpsModo','tolerancia','umbralGrave',
     'inicioOperacion','cierreMargenMin','refrigerioMin','refrigerioDesdeMin','adminPass','vistaPass','exigirDispositivo','correoAlertas',
     'whatsappSoporte','resumenPara'].forEach(function (k) {
      if (cfg[k] !== undefined) pares.push([k, String(cfg[k])]);
    });
    pares.push(['turnos', JSON.stringify(cfg.turnos || [])]);
    pares.push(['proyectos', JSON.stringify(cfg.proyectos || [])]);
    pares.push(['sabadosTrabajados', JSON.stringify(cfg.sabadosTrabajados || [])]);
    pares.push(['domingosTrabajados', JSON.stringify(cfg.domingosTrabajados || [])]);
    // Sedes adicionales (fundo, almacén…). La principal sigue siendo lat/lng/radio.
    pares.push(['nombreSedePrincipal', String(cfg.nombreSedePrincipal || '')]);
    pares.push(['sedesExtra', JSON.stringify(listaSedesExtra(cfg.sedesExtra))]);
    conservarControles(cfg, pares);        // un panel que no los conoce no los borra
    var hc = limpiarHoja(HOJA.cfg, COLS.cfg);
    if (pares.length) hc.getRange(2, 1, pares.length, 2).setValues(pares.map(function (x) { return x.map(celda_); }));
    var nFer = escribir(HOJA.fer, COLS.fer, cfg.feriados || [], function (f) { return { fecha: f.fecha, nombre: f.nombre }; });
    // Huella encendida: el disparador que reverifica las marcas SIN_COMPROBAR. Si
    // falla (permiso), no importa: también se instala a mano (llaveInstalarDisparador).
    if (llaveModo(leerConfigDeHoja()) !== 'apagado') { try { llaveInstalarDisparador(); } catch (e) { } }
    if (pares.some(function (x) { return x[0] === 'controlKiosco' && controlActivo({ controlKiosco: x[1] }, 'controlKiosco'); })) {
      kioscoTrasConfig_(controlActivo(previo, 'controlKiosco'));
    }
    // Salida en el equipo recién encendida: lo que sale después de la cola con hora anterior es de las de siempre
    if (!controlActivo(previo, 'kioscoSalida') && pares.some(function (x) { return x[0] === 'kioscoSalida' && controlActivo({ kioscoSalida: x[1] }, 'kioscoSalida'); })) {
      try { var tS = ahoraISO(); PropertiesService.getScriptProperties().setProperty('KIOSCO_SALIDA_DESDE', tS.fecha + ' ' + tS.hora); } catch (e) { }
    }
    return { ok: true, config: pares.length, feriados: nFer };
  } finally { lock.releaseLock(); }
}

/* ══════════════════════════════════════════════════════════════
   CONTROLES DE MARCAS (v27)
   Cada control tiene su interruptor en la hoja Config (clave / valor) y viene
   APAGADO: sin la fila, o con un valor distinto de true / SI / 1, el servidor
   se porta exactamente como en v26. Ver revision/servidor/API-v27.md.
     controlCelulares  · un celular aprobado por persona (con exigirDispositivo)
     controlManuales   · marcas manuales: quién, nunca lo propio, motivo de lista
     controlCasa       · trabajo desde casa con anticipación, aprobado por lista
     controlDiferidos  · marcas enviadas con retraso: las sospechosas, por revisar
     servicioN8n       · el usuario de servicio de n8n (rol 'servicio')
     controlGestion    · permiso «Gestión externa» (notaría, banco, trámite): ver su sección
   ══════════════════════════════════════════════════════════════ */

var CLAVES_CONTROL = ['controlCelulares', 'controlManuales', 'controlCasa', 'controlDiferidos', 'servicioN8n',
                      'manualUsuarios', 'aprobadoresSuplentes', 'casaAprobadores', 'casaDiasAnticipacion',
                      'casaJefe', 'casaTopeMes', 'correoGerencia', 'diferidoHorasMax', 'diferidoMinRevisar',
                      'llaveModo', 'llaveAprobadores',
                      // Punto fijo de recepción (ver la sección KIOSCO, al final)
                      'controlKiosco',
                      // registro de bloqueos de ubicación: APAGADO salvo «true» (solo informa)
                      'registroBloqueos',
                      // Incidencias con evidencia (ver la sección INCIDENCIAS). Todas aquí,
                      // también las de etapas que todavía no actúan: así guardar
                      // Configuración desde un panel que no las conoce no las borra.
                      'controlIncidencias', 'incidenciasDesde', 'incidenciaTopeMes', 'incidenciaTopeCodigos',
                      'incidenciaVentana', 'incidenciaCuentaRechazadas', 'incidenciaDistMax', 'olvidoSalidaTope',
                      'memorandumModo', 'copiaSolicitudes', 'copiaTipos', 'copiaJefe', 'copiaAlertas', 'evidenciaExigida',
                      'evidenciaPlazoH', 'evidenciaLectores', 'evidenciaDias', 'casaAvisoModo',
                      'casaHorasAnticipacion', 'tramoMargenMin',
                      // Etapas 4 a 7: su propio interruptor (requiere además controlIncidencias)
                      'controlEvidencia',
                      // B8: la app guarda la marca en el celular ANTES de enviarla (solo lo usa la web)
                      'controlColaPrevia',
                      // Permiso «Gestión externa» y quién lo aprueba (vacía: quien aprueba permisos)
                      'controlGestion', 'gestionAprobadores',
                      // Constancia de la gestión: '' (no se pide, de fábrica) u OBLIGATORIA
                      'gestionFoto',
                      // Día de campo: el interruptor, quiénes lo piden (ids de Personal) y quiénes lo aprueban
                      'controlCampo', 'campoPersonas', 'campoAprobadores',
                      // Día de campo: pedir «Llegué a la primera visita» (SI); ausente o vacía, NO: solo entrada y salida. Viaja a los celulares
                      'campoPideLlegue',
                      // Aviso para todos en la pantalla de marcar (texto corto; vacío = sin aviso). Viaja a los celulares
                      'avisoApp',
                      // Punto fijo: la salida también en el equipo (SI); ausente o vacía, NO (la salida, desde el celular). Viaja a los celulares
                      'kioscoSalida'];
// Las que nombran usuarios o correos: no viajan a los celulares
var CLAVES_CONTROL_PRIVADAS = ['manualUsuarios', 'aprobadoresSuplentes', 'casaAprobadores', 'correoGerencia', 'llaveAprobadores',
                               'copiaSolicitudes', 'evidenciaLectores', 'gestionAprobadores', 'campoPersonas', 'campoAprobadores'];

function controlActivo(cfg, k) {
  var v = String(cfg && cfg[k] != null ? cfg[k] : '').trim().toLowerCase();
  return v === 'true' || v === 'si' || v === 'sí' || v === '1';
}

function numeroCfg(cfg, k, porDefecto, soloPositivo) {
  var v = cfg ? cfg[k] : undefined;
  if (v === '' || v === null || v === undefined) return porDefecto;
  var n = Number(v);
  if (isNaN(n) || n < 0 || (soloPositivo && n === 0)) return porDefecto;
  return n;
}

function listaUsuarios(txt) {
  return String(txt || '').split(/[,;|\s]+/).map(normUsuario).filter(function (u) { return u; });
}

function correosLista(txt) {
  return String(txt || '').split(/[,;\s]+/).map(function (x) { return x.trim(); })
    .filter(function (x) { return x && x.indexOf('@') > 0 && x.indexOf('.') > 0; });
}

/* Guardar Config o instalar reescriben la hoja entera con las claves que conocen.
   Un panel en caché no conoce estas: si no llegan, se conserva lo que había. Sin
   esto, cambiar una tolerancia apagaría los controles sin que nadie lo note. */
function conservarControles(cfg, pares) {
  var previo = leerConfigDeHoja();
  var puestos = {};
  CLAVES_CONTROL.forEach(function (k) {
    var v = cfg[k] !== undefined ? cfg[k] : previo[k];
    // La fecha desde la que cuentan los topes de incidencias no se borra con un
    // campo vacío: si se perdiera, se volvería a fijar con la fecha del día y
    // los topes «olvidarían» lo ya usado.
    if (k === 'incidenciasDesde' && (v === undefined || v === null || String(v) === '')) v = previo[k];
    if (k === 'incidenciasDesde' && v) v = "'" + fechaTexto(v);
    // El aviso para todos: una línea, hasta 140 letras
    // Siempre como texto (apóstrofo): ni fórmula (también un solo «=») ni fecha u hora que la hoja convierta
    if (k === 'avisoApp' && v != null) { v = String(v).replace(/\s+/g, ' ').trim().slice(0, 140); if (v) v = "'" + v; }
    if (v !== undefined && v !== null && String(v) !== '') { pares.push([k, String(v)]); puestos[k] = String(v); }
  });
  // Primer encendido de controlIncidencias: desde hoy cuentan los topes (nada
  // anterior, por ejemplo los fallos de la app de B1, gasta cupo).
  if (controlActivo(puestos, 'controlIncidencias') && !puestos.incidenciasDesde) {
    pares.push(['incidenciasDesde', "'" + ahoraISO().fecha]);
  }
}

function sinTildes(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, ''); }

/* ¿Es la misma persona? Por el colaborador vinculado al usuario y, si no lo tiene,
   por el nombre: todas las palabras del nombre del usuario (dos como mínimo) tienen
   que estar en el del colaborador. Conviene vincular cada usuario a su colaborador. */
function mismaPersona(x, emp) {
  if (!x || !emp) return false;
  if (x.empId) return String(x.empId) === String(emp.id);
  var limpio = function (s) {
    return sinTildes(s).toUpperCase().split(/\s+/).filter(function (w) { return w.length > 1; });
  };
  var a = limpio(x.nombre), b = limpio(emp.nombre);
  if (a.length < 2) return false;
  return a.every(function (w) { return b.indexOf(w) >= 0; });
}

function usuarioPorNombre(u) {
  var us = leerUsuarios();
  for (var i = 0; i < us.length; i++) if (us[i].usuario === u) return us[i];
  return null;
}

/* Quién pide: su usuario o, solo si no hay ningún administrador con usuario (la
   puerta de emergencia), la clave general de administración. */
function quienPide(p) {
  var x = usuarioDe(p);
  if (x) return x;
  if (!normUsuario(p.usuario) && rolDe(p) === 'admin') {
    return { usuario: 'clave-general', nombre: 'Clave general de administración', rol: 'admin', empId: '' };
  }
  return null;
}

/* ¿Hay algún control encendido? Con alguno, aprobar o cargar exige un usuario
   vinculado a su colaborador: sin ese vínculo «nunca lo propio» no se puede
   comprobar (el nombre no alcanza). */
function algunControl(cfg) {
  return ['controlCelulares', 'controlManuales', 'controlCasa', 'controlDiferidos']
    .some(function (k) { return controlActivo(cfg, k); });
}
var MSG_SIN_VINCULO = 'Tu usuario no está vinculado a tu colaborador. Pide a Administración que lo vincule ' +
                      '(Configuración → Usuarios → «Es este colaborador») para poder aprobar o cargar marcas.';

function firmaDe(x) { return x ? x.nombre + ' (' + x.usuario + ')' : 'clave general'; }
function esAdministrador(x) { return !!x && x.rol === 'admin'; }
function apruebaPorRol(x) { return !!x && (x.rol === 'admin' || x.rol === 'permisos'); }

/**
 * ¿Puede x actuar sobre lo de emp? Nunca sobre lo suyo. Si Config trae la lista
 * (claveLista), solo los de la lista; si no, lo que diga `respaldo`. Lo de una
 * persona de la lista (lo de la propia Bárbara) lo resuelven los de
 * aprobadoresSuplentes; sin suplentes, otro de la lista o el respaldo.
 */
function autorizadoPorLista(cfg, claveLista, x, emp, respaldo) {
  if (!x || x.rol === 'servicio' || mismaPersona(x, emp)) return false;
  var principales = listaUsuarios(cfg[claveLista]);
  var suplentes = listaUsuarios(cfg.aprobadoresSuplentes);
  var deUnPrincipal = principales.some(function (u) { return mismaPersona(usuarioPorNombre(u), emp); });
  if (deUnPrincipal) {
    if (suplentes.length) return suplentes.indexOf(x.usuario) >= 0;
    return principales.indexOf(x.usuario) >= 0 || respaldo(x);
  }
  return principales.length ? principales.indexOf(x.usuario) >= 0 : respaldo(x);
}

/* ── Marcas manuales (controlManuales) ── */

/* La lista cerrada de motivos. NO incluye trabajo desde casa: eso va solo con el
   permiso «Trabajar desde casa» (tipo CASA). */
var MOTIVOS_MANUAL = [
  { codigo: 'OLVIDO',        texto: 'Olvidó marcar' },
  { codigo: 'FALLA_CELULAR', texto: 'Falla del celular' },
  { codigo: 'FALLA_APP',     texto: 'Falla de la app o del servidor' },
  { codigo: 'SIN_SENAL',     texto: 'Sin señal o sin internet' },
  { codigo: 'OTRO',          texto: 'Otro', conDetalle: true }
];
var RE_CASA = /\b(casa|home ?office|teletrabaj\w*|remot[oa]s?|domicilio)\b/i;

function codigoDeMotivo(txt) {
  var t = sinTildes(txt).toLowerCase().trim();
  for (var i = 0; i < MOTIVOS_MANUAL.length; i++) {
    var et = sinTildes(MOTIVOS_MANUAL[i].texto).toLowerCase();
    if (t.indexOf(et) === 0 && (t.length === et.length || !/[a-z0-9]/.test(t.charAt(et.length)))) return MOTIVOS_MANUAL[i];
  }
  return null;
}

/* El motivo de la marca manual: motivoCodigo (+ motivoDetalle) del panel nuevo, o
   un texto que empiece por uno de la lista (el panel de antes lo manda escrito). */
function motivoManual(p) {
  var cod = String(p.motivoCodigo || '').trim().toUpperCase();
  var detalle = String(p.motivoDetalle || '').trim().replace(/\s+/g, ' ');
  var item = null;
  if (cod) {
    for (var i = 0; i < MOTIVOS_MANUAL.length; i++) if (MOTIVOS_MANUAL[i].codigo === cod) item = MOTIVOS_MANUAL[i];
  } else {
    var txt = String(p.motivo || '').trim().replace(/\s+/g, ' ');
    item = codigoDeMotivo(txt);
    if (item && !detalle) detalle = txt.slice(item.texto.length).replace(/^[\s:.,;]+/, '');
  }
  // Lo que no encaja no se rechaza: se guarda y queda POR_REVISAR con la razón.
  // Así una marca cargada por quien sí puede nunca se pierde (el panel la manda
  // a su cola si falla, y un rechazo la borraría de ahí en silencio).
  if (!item) {
    var libre = String(p.motivo || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    return { codigo: '', texto: libre || '(sin motivo)',
             revision: RE_CASA.test(sinTildes(libre)) ? 'MOTIVO_CASA' : 'MOTIVO_FUERA_DE_LISTA' };
  }
  detalle = detalle.slice(0, 200);
  var texto = item.texto + (detalle ? ': ' + detalle : '');
  if (item.conDetalle && detalle.length < 10) return { codigo: item.codigo, texto: texto, revision: 'MOTIVO_SIN_DETALLE' };
  if (RE_CASA.test(sinTildes(detalle))) return { codigo: item.codigo, texto: texto, revision: 'MOTIVO_CASA' };
  return { codigo: item.codigo, texto: texto };
}

/* Las reglas de la marca manual del panel. {nombre, usuario, motivo} o {error}. */
function controlManual(p, emp, cfg) {
  var x = quienPide(p);
  if (!x) return { error: 'Para cargar una marca a mano entra al panel con tu usuario.' };
  if (!x.empId) return { error: MSG_SIN_VINCULO };
  if (mismaPersona(x, emp)) return { error: 'No puedes cargar tu propia asistencia. La tiene que cargar otra persona.' };
  if (!autorizadoPorLista(cfg, 'manualUsuarios', x, emp, esAdministrador)) {
    return { error: 'Tu usuario no está autorizado para cargar marcas a mano.' };
  }
  var m = motivoManual(p);
  return { nombre: x.nombre, usuario: x.usuario, motivo: m.texto, codigo: m.codigo, revision: m.revision || '' };
}

/* ── Permisos con control (controlManuales y controlCasa) ── */

// Aprobar estos tipos escribe marcas: es otra forma de cargar una marca manual
var TIPOS_CON_MARCA = ['JORNADA', 'ENTRADA_FALLIDA', 'ENTRADA_OLVIDO', 'SALIDA_OLVIDO'];

function modoJefeCasa(cfg) {
  var m = String(cfg.casaJefe || '').trim().toLowerCase();
  return (m === 'visto' || m === 'aviso') ? m : '';
}

/* ¿Tiene un jefe de área (que no sea él mismo)? */
function tieneJefe(emp) {
  var e = null;
  leerPersonal().forEach(function (x) { if (x.id === String(emp.id)) e = x; });
  if (!e) return false;
  return leerJefes().some(function (j) { return j.empId !== e.id && j.areas.indexOf(e.area) >= 0; });
}

/* '' si puede resolver; si no, el motivo. Con los dos controles apagados, ''. */
function controlResolver(cfg, p, tipo, decision, emp, vistoJefe) {
  var ctlMan = controlActivo(cfg, 'controlManuales') && TIPOS_CON_MARCA.indexOf(tipo) >= 0 && decision === 'APROBADO';
  var ctlCasa = controlActivo(cfg, 'controlCasa') && tipo === 'CASA';
  var ctlGes = controlActivo(cfg, 'controlGestion') && tipo === 'GESTION';
  var ctlCampo = controlActivo(cfg, 'controlCampo') && tipo === 'CAMPO';
  var vinculo = decision === 'APROBADO' && (algunControl(cfg) || ctlGes || ctlCampo);
  if (!ctlMan && !ctlCasa && !ctlGes && !ctlCampo && !vinculo) return '';
  var x = quienPide(p);
  if (!x) return 'Para resolver este permiso entra al panel con tu usuario.';
  if (vinculo && !x.empId) return MSG_SIN_VINCULO;
  if (!ctlMan && !ctlCasa && !ctlGes && !ctlCampo) return mismaPersona(x, emp) ? 'No puedes resolver tu propio permiso. Lo tiene que resolver otra persona.' : '';
  if (mismaPersona(x, emp)) return 'No puedes resolver tu propio permiso. Lo tiene que resolver otra persona.';
  if (ctlMan && !autorizadoPorLista(cfg, 'manualUsuarios', x, emp, esAdministrador)) {
    return 'Aprobar este permiso escribe marcas en la asistencia, y eso solo lo hace quien carga las marcas manuales.';
  }
  if (ctlGes) {
    // Sin lista (ver listaDeGestion), los mismos que hoy aprueban permisos (la jefatura, solo los
    // de su gente: eso lo mira puedeResolver). Con lista, la jefatura todavía puede rechazar.
    var jefeRechazaG = decision === 'RECHAZADO' && x.rol === 'area';
    if (!jefeRechazaG && !autorizadoPorLista(cfg, listaDeGestion(cfg), x, emp, function (q) { return apruebaPorRol(q) || q.rol === 'area'; })) {
      return 'La gestión externa la resuelve quien indica Configuración.';
    }
  }
  if (ctlCampo) {
    // Lo aprueba Administración (la lista del día de campo o, vacía, la de la gestión externa); la jefatura
    // da su visto desde la app y, desde el panel, solo puede rechazarlo. Con jefe de área, sin su visto no se aprueba.
    var jefeRechazaC = decision === 'RECHAZADO' && x.rol === 'area';
    if (!jefeRechazaC && !autorizadoPorLista(cfg, listaDeCampo_(cfg), x, emp, apruebaPorRol)) {
      return 'El día de campo lo resuelve quien indica Configuración.';
    }
    if (decision === 'APROBADO' && tieneJefe(emp) && String(vistoJefe || '').toUpperCase() !== 'SI') {
      return 'Falta el visto bueno del jefe de área.';
    }
  }
  if (ctlCasa) {
    // Con el circuito de siempre (casaJefe vacío o 'visto') el jefe de área puede rechazar
    var jefeRechaza = decision === 'RECHAZADO' && x.rol === 'area' && modoJefeCasa(cfg) !== 'aviso';
    if (!jefeRechaza && !autorizadoPorLista(cfg, 'casaAprobadores', x, emp, apruebaPorRol)) {
      return 'El trabajo desde casa lo resuelve quien indica Configuración.';
    }
    if (decision === 'APROBADO' && modoJefeCasa(cfg) === 'visto' && tieneJefe(emp) &&
        String(vistoJefe || '').toUpperCase() !== 'SI') {
      return 'Falta el visto bueno del jefe de área.';
    }
  }
  return '';
}

/* Quien está en la lista puede resolver aunque su rol no lo permita (por ejemplo,
   RR.HH. con rol de solo vista). Apagados los controles, nunca. */
function puedeResolverPorLista(p) {
  var cfg = leerConfig();
  var ctlCasa = controlActivo(cfg, 'controlCasa'), ctlMan = controlActivo(cfg, 'controlManuales');
  var ctlGes = controlActivo(cfg, 'controlGestion'), ctlCampo = controlActivo(cfg, 'controlCampo');
  if (!ctlCasa && !ctlMan && !ctlGes && !ctlCampo) return false;
  var x = usuarioDe(p);
  if (!x || x.rol === 'servicio' || !x.empId) return false;
  var id = String(p.id || '');
  var per = leerPermisos().filter(function (q) { return q.id === id; })[0];
  if (!per) return false;
  var emp = { id: per.empId, nombre: per.nombre };
  var nadie = function () { return false; };
  if (ctlCasa && per.tipo === 'CASA') return autorizadoPorLista(cfg, 'casaAprobadores', x, emp, nadie);
  if (ctlMan && TIPOS_CON_MARCA.indexOf(per.tipo) >= 0) return autorizadoPorLista(cfg, 'manualUsuarios', x, emp, nadie);
  if (ctlGes && per.tipo === 'GESTION') return autorizadoPorLista(cfg, listaDeGestion(cfg), x, emp, nadie);
  if (ctlCampo && per.tipo === 'CAMPO') return autorizadoPorLista(cfg, listaDeCampo_(cfg), x, emp, nadie);
  return false;
}

/* ══════════════════════════════════════════════════════════════
   GESTIÓN EXTERNA (interruptor controlGestion, apagado de fábrica)
   Quien empieza el día en una notaría, un banco o un trámite por encargo del
   trabajo. Pide el permiso con el día, la hora en que empieza, el lugar y el motivo.
     · La hora ya pasó al pedirlo (hoy, o hasta 7 días atrás): al aprobarlo se
       escribe su ENTRADA a esa hora, con origen GESTION.
     · Pedido por adelantado: aprobarlo no escribe nada; abre UNA entrada ese día,
       desde una hora antes de la indicada, sin el límite de distancia. La hora la
       pone el servidor y se guarda dónde estaba.
   No es trabajo desde casa, ni olvido, ni gasta del tope de incidencias. La tardanza
   se mide como siempre. Cuál de los dos casos es sale de comparar la hora pedida con
   ts_servidor (el momento del pedido), así la hoja no necesita columnas nuevas.
   La ubicación del pedido va en constancia_celular: se ve en el panel, nunca en correos.
   Apagado: el tipo se rechaza como uno desconocido y ninguna aprobada abre marcas.
   Constancia (gestionFoto = OBLIGATORIA): la app no envía el pedido sin la foto de la
   constancia (notaría, banco, trámite). La foto viaja DESPUÉS, por la acción 'evidencia'
   de la etapa 4: fuera del candado, a la carpeta privada de evidencias, nunca en correos,
   a la papelera a los evidenciaDias (90). La fila lleva requiere_motivo CONSTANCIA y el
   celular del pedido; mientras la foto no llega, el panel la muestra como «constancia
   pendiente» y la persona la reintenta desde su celular. El pedido nunca depende de la
   foto. Vacía (de fábrica): nada de esto existe y todo responde como antes.
   ══════════════════════════════════════════════════════════════ */

var GESTION_MARGEN_MIN = 60;

/* ¿La gestión pide la foto de la constancia? Solo con controlGestion y gestionFoto = OBLIGATORIA. */
function gestionFotoObligatoria(cfg) {
  return controlActivo(cfg, 'controlGestion') && String((cfg && cfg.gestionFoto) || '').trim().toUpperCase() === 'OBLIGATORIA';
}

/* REGLA POR CONFIRMAR (21/12/2026): si la gestión se pidió ANTES de su hora, la foto no se exige al pedirla y se recibe
   hasta el final del día de la gestión; si la hora ya pasó, la app la exige al pedirla y rige evidenciaPlazoH.
   Para volver a exigirla siempre al pedirla: false aquí y en GESTION_FOTO_DESPUES de index.html. */
var GESTION_FOTO_DESPUES = true;

/* Hasta cuándo se recibe la foto de esa fila: un Date, o null si la fila no dice cuándo se pidió. */
function limiteFoto_(f, plazoH) {
  var ts = f.ts_servidor, fecha = fechaTexto(f.fecha);
  if (Object.prototype.toString.call(ts) !== '[object Date]' || isNaN(ts.getTime())) return null;
  if (GESTION_FOTO_DESPUES && pideConstanciaFila_(f) && gestionAdelantada(ts, fecha, horaTexto(f.hora))) return new Date(fecha + 'T23:59:59-05:00');
  return new Date(ts.getTime() + plazoH * 3600000);
}

/* ¿Esa fila de Permisos es una gestión que pidió constancia? */
function pideConstanciaFila_(f) {
  return !!f && String(f.tipo || '') === 'GESTION' && /(^|,)CONSTANCIA(,|$)/.test(String(f.requiere_motivo || ''));
}

/* ¿Puede ver la constancia? Quien ve las fotos de las incidencias (administración y su
   lista) y quien aprueba la gestión: la lista de la gestión o, vacía, administración y
   quienes aprueban permisos. El jefe de área solo si está en la lista (y en evidenciaVer,
   solo la de su gente). Con emp, la regla completa de autorizadoPorLista (nunca la propia). */
function puedeVerConstancia(cfg, x, emp) {
  if (!x || x.rol === 'servicio') return false;
  if (puedeVerEvidencia(cfg, x)) return true;
  var clave = listaDeGestion(cfg), lista = listaUsuarios(cfg[clave]);
  if (x.rol === 'area' && lista.indexOf(x.usuario) < 0) return false;
  if (emp) return autorizadoPorLista(cfg, clave, x, emp, apruebaPorRol);
  return lista.indexOf(x.usuario) >= 0 || listaUsuarios(cfg.aprobadoresSuplentes).indexOf(x.usuario) >= 0 ||
         (!lista.length && apruebaPorRol(x));
}

/* ¿La hora pedida era posterior al momento del pedido? */
function gestionAdelantada(ts, fecha, hora) {
  if (Object.prototype.toString.call(ts) !== '[object Date]' || isNaN(ts.getTime())) return false;
  return fecha + ' ' + hora > Utilities.formatDate(ts, TZ, 'yyyy-MM-dd HH:mm');
}

/* Solo texto de una línea, sin corchetes (separan el lugar del motivo). */
function limpioGestion(v, largo) {
  return String(v == null ? '' : v).replace(/[\[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, largo).trim();
}

/* {error, motivo} o {hora, texto, porMarcar, pedida, aviso, efecto}. */
function validarGestion(emp, fecha, p, hoy) {
  var hora = horaTexto(p.hora || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { error: 'Indica el día de la gestión.' };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) return { error: 'Indica a qué hora empieza tu gestión.' };
  var lugar = limpioGestion(p.lugar, 60), detalle = limpioGestion(p.motivo, 200);
  if (lugar.length < 3) return { error: 'Escribe el lugar de la gestión.' };
  if (detalle.length < 4) return { error: 'Escribe el motivo de la gestión.' };
  var ahora = new Date(), porMarcar = gestionAdelantada(ahora, fecha, hora);
  var out = { hora: hora, porMarcar: porMarcar, pedida: ahora, texto: '[Gestión externa: ' + lugar + '] ' + detalle };
  // Ya tiene una entrada de antes, abierta, y no le queda otro tramo: no hace falta
  // ningún permiso, porque la salida se marca desde donde esté
  if (fecha === hoy) {
    var d = entradasDelDia(emp.id, fecha);
    if (d.filas.length && d.salidas.length < d.filas.length && aMin(hora) >= aMin(d.filas[0].hora) &&
        !tieneTramoPosterior(emp, fecha, ahoraISO().hora, leerConfig())) {
      return { motivo: 'ya_marco', error: 'Ya marcaste tu entrada hoy a las ' + d.filas[0].hora +
               '. No necesitas este permiso: puedes marcar tu salida desde donde estés.' };
    }
  }
  if (porMarcar) {
    if (fecha > diaDespues(hoy, 60)) return { error: 'Una gestión se puede pedir hasta con 60 días de anticipación.' };
    out.aviso = 'Si lo aprueban, marca tu entrada desde donde estés, a partir de las ' + horaGestion(hora) + '.';
    out.efecto = 'Al aprobarlo no se escribe ninguna marca: ese día marca su entrada desde donde esté.';
    return out;
  }
  var e = validarEntradaOlvido(emp, fecha, hora, hoy);
  if (e && e.motivo !== 'usar_jornada') return { motivo: e.motivo || '', error: e.error };
  out.aviso = 'Al aprobarlo se registra tu entrada a las ' + hora + '. ' +
              (fecha === hoy ? 'Al terminar, marca tu salida desde donde estés.'
                             : 'Si ese día no marcaste tu salida, pídela con «Olvidé marcar mi salida» cuando lo aprueben.');
  out.efecto = 'Al aprobarlo se registra su entrada a las ' + hora + '.';
  return out;
}

/* Desde qué hora puede marcar: una hora antes de la indicada. */
function horaGestion(hora) {
  var m = Math.max(0, aMin(hora) - GESTION_MARGEN_MIN);
  return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2);
}

/* De quién es el celular y dónde estaba al pedirla. La distancia la calcula el servidor. */
function constanciaGestion(emp, p) {
  var partes = constanciaCelular(emp, { deviceId: p.deviceId, equipo: p.equipo }).split(' · ').slice(0, -1);
  var lat = numeroLectura(p.lat), lng = numeroLectura(p.lng), prec = numeroLectura(p.precision);
  if (lat === null || lng === null || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    partes.push('SIN UBICACIÓN al pedirla');
  } else {
    var u = ubicacionEnSedes(emp, leerConfig(), lat, lng);
    partes.push('ubicación al pedirla: ' + lat.toFixed(5) + ', ' + lng.toFixed(5) +
                (prec !== null && isFinite(prec) && prec >= 0 ? ' (±' + Math.round(prec) + ' m)' : '') +
                (u.dist === null ? '' : ', a ' + u.dist + ' m de ' + (u.sedeNombre || 'la sede')));
  }
  return partes.join(' · ');
}

/* El motivo de la entrada que escribe una gestión aprobada. */
function notaGestion(motivo, marco) {
  return (motivo || '[Gestión externa]') + ' · hora declarada y aprobada' + (marco ? ' (había marcado ' + marco + ')' : '');
}

/* El motivo de la entrada que la persona marcó con su gestión aprobada. */
function conGestion(gestion, texto) {
  return gestion ? [gestion.motivo, texto].filter(function (x) { return x; }).join(' · ') : texto;
}

/**
 * Lo que pasa al aprobar una gestión, dentro del candado de resolverPermiso.
 * {creados, aviso (para quien aprueba), paraLaPersona (para su correo)}
 */
function aprobarGestion(empId, fecha, hora, motivo, quien, usuario, ts) {
  if (gestionAdelantada(ts, fecha, hora)) {
    var desde = horaGestion(hora), ah = ahoraISO();
    var encendido = controlActivo(leerConfig(), 'controlGestion');
    var tarde = fecha + ' ' + hora < ah.fecha + ' ' + ah.hora && !entradasDelDia(empId, fecha).filas.length;
    return { creados: 0,
             aviso: !encendido ? 'Gestión externa está apagada en Configuración: esta aprobación no habilita la marca.'
                  : tarde ? 'La hora de la gestión ya pasó y no tiene entrada. Si ya había empezado, que la pida de nuevo con su hora real.'
                  : 'No se escribió ninguna marca: ese día marca su entrada desde donde esté, a partir de las ' + desde + '.',
             paraLaPersona: encendido && fecha >= ah.fecha ? 'Abre la app y marca tu entrada desde donde estés, a partir de las ' + desde + ' del ' + fecha + '.' : '' };
  }
  // Sin la fecha del pedido (hoja editada a mano) una gestión futura parece ya pasada:
  // nunca se escribe una entrada de una hora que todavía no llega.
  var aho = ahoraISO();
  if (fecha + ' ' + hora > aho.fecha + ' ' + aho.hora) {
    return { creados: 0, paraLaPersona: '',
             aviso: 'No se escribió la entrada: esa hora todavía no llega y no se pudo leer cuándo la pidió. Recházala y que la pida de nuevo.' };
  }
  var d = entradasDelDia(empId, fecha), creados = 0;
  // Se validó al pedirla, pero el día pudo cambiar mientras esperaba
  var chocaSalida = (d.salidas || []).some(function (x) { return aMin(hora) >= aMin(x); });
  if (!chocaSalida && !d.filas.length) {
    creados = registrarJornada(empId, fecha, hora, '', motivo, quien, notaGestion(motivo, ''), usuario, 'GESTION');
  } else if (!chocaSalida && aMin(hora) < aMin(d.filas[0].hora)) {
    creados = corregirEntrada(empId, fecha, hora, motivo, quien, usuario, true);
  }
  return { creados: creados,
           aviso: creados ? 'Se registró su entrada a las ' + hora + '.'
                : 'No se escribió la entrada: ese día ya tiene una anterior, o una salida antes de las ' + hora + '. Revísalo en Hoy.',
           paraLaPersona: creados ? 'Tu entrada quedó registrada a las ' + hora + '. ' +
                                     (fecha === ahoraISO().fecha ? 'Al terminar, marca tu salida.'
                                      : 'Si ese día no marcaste tu salida, pídela con «Olvidé marcar mi salida».') : '' };
}

/* La gestión adelantada y aprobada que permite ESTA entrada, o null. Una sola entrada
   por permiso: si ya hay una desde que se abrió, la siguiente vuelve a la regla de siempre.
   Se lee la hoja, no la memoria (hasta 15 min vieja): lo recién aprobado abre enseguida y
   lo recién rechazado cierra enseguida. Solo ocurre cuando la marca se iba a rechazar. */
function gestionParaMarcar(cfg, emp, fecha, hora, marcas) {
  if (!controlActivo(cfg, 'controlGestion')) return null;
  var sirve = function (x) {
    if (x.tipo !== 'GESTION' || !x.porMarcar || x.estado !== 'APROBADO' || String(x.empId) !== emp.id || x.fecha !== fecha) return false;
    var desde = aMin(x.hora) - GESTION_MARGEN_MIN;
    return aMin(hora) >= desde && !marcas.some(function (m) {
      return String(m.emp_id) === emp.id && String(m.tipo) === 'ENTRADA' && fechaTexto(m.fecha) === fecha &&
             aMin(horaTexto(m.hora)) >= desde;
    });
  };
  return leerPermisosDeHoja().filter(sirve)[0] || null;
}

/* Un permiso que da por llegada a la persona aunque todavía nadie lo apruebe: con él
   puede marcar su salida. La gestión adelantada no: todavía tiene que marcar su entrada. */
function esLlegadaPorPermiso(x) {
  if (x.tipo === 'ENTRADA_FALLIDA' || x.tipo === 'ENTRADA_OLVIDO') return true;
  if (x.tipo !== 'GESTION' || x.porMarcar) return false;
  // La gestión admite días pasados. Sin aprobar vale solo el mismo día, para poder marcar
  // la salida: si valiera después, bastaría con pedirla para borrar una falta.
  return x.estado === 'APROBADO' || x.fecha === ahoraISO().fecha;
}

/* Con qué lista se aprueba: la propia; si está vacía y las marcas manuales tienen dueño,
   la de ellas (aprobar una gestión escribe marcas). Sin ninguna, quien aprueba permisos. */
function listaDeGestion(cfg) {
  return !listaUsuarios(cfg.gestionAprobadores).length && controlActivo(cfg, 'controlManuales') &&
         listaUsuarios(cfg.manualUsuarios).length ? 'manualUsuarios' : 'gestionAprobadores';
}

/* ══════════════════════════════════════════════════════════════
   DÍA DE CAMPO (interruptor controlCampo, apagado de fábrica)
   Quien empieza el día en casa o en la oficina y sale a visitas programadas (cobranza).
   Lo pide la víspera quien esté en campoPersonas (ids de Personal), con lo mínimo: el día,
   dónde empieza (casa, oficina o la primera visita), la hora de la primera visita y dónde
   termina; si empieza en casa, qué hará. La hora de inicio NO la escribe la persona: es la
   de entrada de su horario de ese día (horarioDe), o la de su turno si ese día no tiene.
   La jefatura da su visto desde la app y lo aprueba quien diga campoAprobadores (vacía:
   la lista de la gestión externa, o quien aprueba permisos). Nadie aprueba lo suyo.
   Aprobado: ese día la entrada se marca desde donde esté, desde una hora antes del inicio
   (sin la regla de sede ni el equipo de recepción) y se guarda la ubicación como siempre.
   «Llegué a la primera visita» (campoPideLlegue = SI; ausente o vacía es NO y el día de campo es
   solo entrada y salida: la evidencia de las visitas la guarda la jefatura fuera de la app, nada
   queda por revisar por no tocarlo y un «Llegué» que llegue igual, de una app vieja, se guarda
   sin dejar nada por revisar). Con SI, la acción campollegue guarda la hora del servidor y la
   ubicación en la PROPIA fila del permiso (campo_llegada, campo_ubic): no es una marca, así
   la tardanza, la jornada, los reportes y el Excel no cambian. Solo desde el celular que
   marcó la entrada de hoy o el vinculado a su nombre (la misma identidad que el marcaje; con
   llaveModo, además la huella, con su propio desafío LLEGUE); dos toques, un registro; después
   de la salida, no. Guarda también la hora del celular (campo_hora_cel).
   Por revisar (las marcas, con el mecanismo de siempre; una marca ya resuelta no se reabre, solo
   se anota): la entrada, si «Llegué» llegó más de 60 min después de la primera visita, a menos de
   200 m de la entrada en casa, con la hora del celular a más de 10 min o sin la huella comprobada;
   la entrada sin ubicación (CAMPO_SIN_UBICACION); la salida sin «Llegué» (del celular, del equipo
   de recepción o de un olvido de salida aprobado); la entrada de un día ya cerrado sin «Llegué»
   (calentar, que n8n llama cada pocos minutos: campo_cierre) (estas, de «Llegué», solo con SI;
   con NO el cierre igual anota campo_cierre, sin marcar nada); y lo marcado fuera de la sede si el
   día de campo se rechaza o se borra después de aprobado (CAMPO_ANULADO).
   La ubicación de la casa no se juzga y nada de esto bloquea una marca. Todo lo que lee Permisos
   por esto mira antes controlCampo y campoPersonas: nadie más paga esa lectura.
   Apagado: el tipo se rechaza como desconocido, la acción no existe y nada de esto corre.
   ══════════════════════════════════════════════════════════════ */

var CAMPO_INICIO = { CASA: 'casa', OFICINA: 'oficina', VISITA: 'la primera visita' };
var CAMPO_ACT = { LEADS: 'gestión de leads', COBRANZA: 'llamadas de cobranza', PREPARAR: 'preparar visitas', OTRO: 'otro' };
var CAMPO_FIN = { ULTIMA: 'la última visita', OFICINA: 'la oficina' };
var CAMPO_TARDE_MIN = 60;
var CAMPO_MISMO_SITIO_M = 200;    // «Llegué» más cerca que esto de la entrada en casa: por revisar
var CAMPO_DESFASE_MIN = 10;       // hora del celular contra la del servidor al tocar «Llegué»

/* ¿Esa persona puede pedirlo? (campoPersonas: ids de Personal separados por coma) */
function campoHabilitado_(cfg, empId) {
  return String((cfg && cfg.campoPersonas) || '').split(/[,;|\s]+/).filter(function (x) { return x; })
    .indexOf(String(empId)) >= 0;
}

/* Con qué lista se aprueba: la propia; vacía, la de la gestión externa (o quien aprueba permisos). */
function listaDeCampo_(cfg) {
  return listaUsuarios(cfg.campoAprobadores).length ? 'campoAprobadores' : listaDeGestion(cfg);
}

/* Texto de una línea, sin corchetes, corto y nunca empezando como fórmula. */
function limpioCampo_(v, largo) {
  var s = limpioGestion(v, largo);
  return /^[=+\-@]/.test(s) ? txtBloq(s.slice(0, largo - 1), largo) : s;
}

/* La hora en que empieza: la de entrada de su horario de ese día; si no tiene, la de su turno. */
function inicioCampo_(emp, fecha, cfg) {
  var h = horarioDe(emp, fecha, cfg, leerProgramacion());
  var t = turnoDe(cfg, emp.turno) || {};
  return horaTexto((h && h.in) || t.entrada || '09:00');
}

/* «09:00 casa, gestión de leads · 1.ª visita 10:00 Breña · termina en la última visita» */
function textoPlanCampo_(hora, plan) {
  var empieza = plan.inicio === 'VISITA' ? 'en la primera visita' : 'en ' + CAMPO_INICIO[plan.inicio];
  var que = plan.inicio === 'CASA' ? ', ' + (plan.act === 'OTRO' ? plan.actTxt : CAMPO_ACT[plan.act]) : '';
  return hora + ' ' + empieza + que + ' · 1.ª visita ' + plan.vHora + (plan.vLugar ? ' ' + plan.vLugar : '') +
         ' · termina en ' + CAMPO_FIN[plan.fin];
}

/* {error, motivo} o {hora, plan, json, texto, aviso, efecto}. No confía en nada de la app. */
function validarCampo_(emp, fecha, p, hoy) {
  var cfg = leerConfig();
  if (!campoHabilitado_(cfg, emp.id)) {
    return { motivo: 'no_habilitado', error: 'No tienes habilitado el día de campo. Si lo necesitas, pídelo a RR.HH.' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { error: 'Indica el día.' };
  if (fecha > diaDespues(hoy, 60)) return { error: 'Un día de campo se puede pedir hasta con 60 días de anticipación.' };
  var re = /^([01]\d|2[0-3]):[0-5]\d$/;
  var inicio = String(p.inicio || '').trim().toUpperCase();
  if (!CAMPO_INICIO.hasOwnProperty(inicio)) return { error: 'Indica dónde empiezas: casa, oficina o la primera visita.' };
  var vHora = horaTexto(String(p.visitaHora || '').trim());
  if (!re.test(vHora)) return { error: 'Indica a qué hora es tu primera visita.' };
  var hora = inicioCampo_(emp, fecha, cfg);
  // Quien empieza en la visita misma, si es antes de su hora de entrada, empieza a esa hora
  if (inicio === 'VISITA' && aMin(vHora) < aMin(hora)) hora = vHora;
  if (aMin(vHora) < aMin(hora)) {
    return { motivo: 'visita_antes', error: 'La primera visita (' + vHora + ') no puede ser antes de tu hora de inicio (' + hora + ').' };
  }
  if (fecha === hoy && aMin(ahoraISO().hora) >= aMin(hora)) {
    return { motivo: 'hora_pasada', error: 'Para hoy solo se puede pedir antes de tu hora de inicio (' + hora + ').' };
  }
  var act = '', actTxt = '';
  if (inicio === 'CASA') {
    act = String(p.actividad || 'LEADS').trim().toUpperCase();
    if (!CAMPO_ACT.hasOwnProperty(act)) return { error: 'Indica qué harás en casa.' };
    if (act === 'OTRO') {
      actTxt = limpioCampo_(p.actividadTxt, 60);
      if (actTxt.length < 4) return { error: 'Escribe qué harás en casa.' };
    }
  }
  var vLugar = limpioCampo_(p.visitaLugar, 60);
  var fin = String(p.fin || 'ULTIMA').trim().toUpperCase();
  if (!CAMPO_FIN.hasOwnProperty(fin)) return { error: 'Indica dónde terminas: en la última visita o en la oficina.' };
  var plan = { inicio: inicio, act: act, actTxt: actTxt, vHora: vHora, vLugar: vLugar, fin: fin };
  return { hora: hora, plan: plan, json: JSON.stringify(plan), texto: '[Día de campo] ' + textoPlanCampo_(hora, plan),
           aviso: 'Si te lo aprueban, ese día marca tu entrada donde empieces, desde las ' + horaGestion(hora) +
                  (campoPideLlegue_(cfg) ? ', toca «Llegué» en tu primera visita y marca tu salida donde termines.' : ', y tu salida donde termines.'),
           efecto: 'Al aprobarlo no se escribe ninguna marca: ese día marca su entrada y su salida desde donde esté' +
                   (campoPideLlegue_(cfg) ? ' y toca «Llegué» en la primera visita.' : '.') };
}

/* De quién es el celular con el que lo pidió. Nunca la ubicación del pedido. */
function constanciaCampo_(emp, p) {
  return constanciaCelular(emp, { deviceId: p.deviceId, equipo: p.equipo }).split(' · ').slice(0, -1).join(' · ');
}

/* Lo del día de campo en el objeto del permiso (leerPermisosDeHoja). */
/* Para lo que se abre solo con el DNI: el día de campo sin el lugar ni el texto de «otro» (tampoco en el motivo). */
function campoSinTextos_(x) {
  if (!x || x.tipo !== 'CAMPO' || !x.campo) return x;
  var c = {}, k;
  for (k in x) if (x.hasOwnProperty(k)) c[k] = x[k];
  c.campo = {};
  for (k in x.campo) if (x.campo.hasOwnProperty(k)) c.campo[k] = (k === 'vLugar' || k === 'actTxt') ? '' : x.campo[k];
  c.motivo = '[Día de campo] ' + textoPlanCampo_(x.hora, { inicio: c.campo.inicio, act: c.campo.act, actTxt: 'otra tarea',
                                                          vHora: c.campo.vHora, vLugar: '', fin: c.campo.fin });
  return c;
}

function campoEnPermiso_(o, f) {
  var plan = null;
  try { plan = JSON.parse(String(f.campo_plan || '').replace(/^'/, '')); } catch (e) { plan = null; }
  if (plan && typeof plan === 'object') {
    o.campo = {};
    ['inicio', 'act', 'actTxt', 'vHora', 'vLugar', 'fin'].forEach(function (k) { o.campo[k] = String(plan[k] == null ? '' : plan[k]).slice(0, 60); });
  }
  if (f.campo_llegada) o.campoLlego = horaTexto(String(f.campo_llegada).replace(/^'/, ''));
  if (f.campo_ubic) o.campoUbic = String(f.campo_ubic).replace(/^'/, '').slice(0, 80);
  if (f.campo_hora_cel) o.campoHoraCel = horaTexto(String(f.campo_hora_cel).replace(/^'/, ''));
  if (f.campo_cierre) o.campoCierre = String(f.campo_cierre).replace(/^'/, '').slice(0, 30);
}

/* La nota del correo a la persona cuando se lo aprueban ('' para todo lo demás). */
function notaCampo_(tipo, decision, cfg) {
  if (tipo !== 'CAMPO' || decision !== 'APROBADO') return '';
  return campoPideLlegue_(cfg || leerConfig())
    ? 'Ese día marca tu entrada donde empieces, toca «Llegué» en tu primera visita y marca tu salida donde termines.'
    : 'Ese día marca tu entrada donde empieces y tu salida donde termines.';
}

/* ¿Se pide «Llegué a la primera visita»? Solo con campoPideLlegue = SI (como cualquier interruptor: SI, sí, true o 1).
   Ausente o vacía: NO, el día de campo es solo entrada y salida. */
function campoPideLlegue_(cfg) { return controlActivo(cfg, 'campoPideLlegue'); }

/* El día de campo aprobado de esa persona y fecha, leído de la hoja (lo recién aprobado vale al instante).
   Solo con el interruptor encendido y para quien está en campoPersonas: nadie más paga esta lectura. */
function campoAprobado_(cfg, empId, fecha) {
  if (!controlActivo(cfg, 'controlCampo') || !campoHabilitado_(cfg, empId)) return null;
  return leerPermisosDeHoja().filter(function (x) {
    return x.tipo === 'CAMPO' && x.estado === 'APROBADO' && String(x.empId) === String(empId) && x.fecha === fecha;
  })[0] || null;
}

/* ¿Abre esta entrada fuera de la sede? Solo si la marca se iba a rechazar. */
function campoParaMarcar_(cfg, emp, fecha, hora) {
  var x = campoAprobado_(cfg, emp.id, fecha);
  if (!x || aMin(String(hora).slice(0, 5)) < aMin(x.hora) - GESTION_MARGEN_MIN) return null;
  return { motivo: '[Día de campo]', id: x.id, inicio: String((x.campo || {}).inicio || '') };
}

/* ¿Día de campo aprobado sin «Llegué»? (para la salida). Sin campoPideLlegue, nunca (y sin leer Permisos). */
function campoSinLlegada_(cfg, empId, fecha) {
  if (!campoPideLlegue_(cfg)) return false;
  var x = campoAprobado_(cfg, empId, fecha);
  return !!x && !x.campoLlego;
}

/* ¿Tuvo ese día un día de campo que se rechazó después de aprobarlo? (lo deja dicho campoAnularMarcas_ en campo_cierre) */
function campoAnuladoHoy_(cfg, empId, fecha) {
  if (!controlActivo(cfg, 'controlCampo') || !campoHabilitado_(cfg, empId)) return false;
  return leerPermisosDeHoja().some(function (x) {
    return x.tipo === 'CAMPO' && x.estado === 'RECHAZADO' && String(x.empId) === String(empId) && x.fecha === fecha &&
           String(x.campoCierre || '').indexOf('ANULADO') === 0;
  });
}

/* Lo marcado ese día desde el celular fuera de la sede (o sin ubicación) queda POR_REVISAR con CAMPO_ANULADO
   (dentro del candado de resolverPermiso o de borrarPermiso). Devuelve cuántas. */
function campoAnularMarcas_(cfg, empId, fecha, como) {
  if (!controlActivo(cfg, 'controlCampo')) return 0;
  var y = null;
  if (como === 'rechazado') {
    asegurarColumnas(HOJA.per, colsCampo('per'));
    y = leerPermisosDeHoja().filter(function (x) {
      return x.tipo === 'CAMPO' && x.estado === 'RECHAZADO' && String(x.empId) === String(empId) && x.fecha === fecha;
    }).map(function (x) { return permisoPorId_(x.id); })[0] || null;
    if (y && y.cab.indexOf('campo_cierre') >= 0) escribirCeldas_(y, { campo_cierre: 'ANULADO ' + ahoraISO().fecha });
  }
  var n = 0;
  filasUltimas(HOJA.mar, COLS.mar, 3000).forEach(function (o) {
    if (String(o.emp_id) !== String(empId) || fechaTexto(o.fecha) !== fecha) return;
    if (String(o.origen || 'APP') !== 'APP') return;                     // recepción y manuales: en la sede o de Administración
    var fuera = String(o.fuera_zona).toUpperCase() === 'SI' || o.lat === '' || o.lat === null;
    if (fuera && campoMarcarRevision_(o.id, 'CAMPO_ANULADO', 'día de campo ' + como + ' después de usarlo', 3000)) n++;
  });
  olvidar();
  return n;
}

/* La salida que acaba de escribir un olvido de salida aprobado (o una jornada): si el día de campo no tuvo «Llegué». */
function campoSalidaEscrita_(cfg, empId, fecha) {
  if (!campoSinLlegada_(cfg, empId, fecha)) return false;
  var sal = filasUltimas(HOJA.mar, COLS.mar, 800).filter(function (m) {
    return String(m.emp_id) === String(empId) && fechaTexto(m.fecha) === fecha && String(m.tipo) === 'SALIDA';
  }).pop();
  return !!sal && campoMarcarRevision_(sal.id, 'CAMPO_SIN_LLEGADA', 'día de campo sin «Llegué a la primera visita»', 800);
}

/* Al cerrar el día (desde calentar, que n8n llama cada pocos minutos): el día de campo aprobado de los últimos 7 días,
   ya pasado y sin «Llegué», deja su entrada POR_REVISAR (CAMPO_SIN_LLEGADA). Una vez por permiso (campo_cierre).
   Sin campoPideLlegue no marca nada, pero cierra igual el día: encender SI después no juzga días ya trabajados sin pedirlo.
   Apagado o sin ninguno pendiente: null, sin leer nada más que la memoria. */
function campoCerrarDias_() {
  var cfg = leerConfig();
  if (!controlActivo(cfg, 'controlCampo')) return null;
  var hoy = ahoraISO().fecha, desde = diaDespues(hoy, -7);
  var pend = leerPermisos().filter(function (x) {
    return x.tipo === 'CAMPO' && x.estado === 'APROBADO' && x.fecha < hoy && x.fecha >= desde && !x.campoLlego && !x.campoCierre;
  });
  if (!pend.length) return null;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return null;
  try {
    asegurarColumnas(HOJA.per, colsCampo('per'));
    var pide = campoPideLlegue_(cfg);
    var marcas = pide ? filasUltimas(HOJA.mar, COLS.mar, 3000) : [], n = 0;
    pend.forEach(function (x) {
      var y = permisoPorId_(x.id);
      if (!y || String(y.f.estado) !== 'APROBADO' || String(y.f.campo_llegada || '') || String(y.f.campo_cierre || '')) return;
      var ent = marcas.filter(function (m) {
        return String(m.emp_id) === String(x.empId) && fechaTexto(m.fecha) === x.fecha && String(m.tipo) === 'ENTRADA';
      }).sort(function (a, b) { return aMin(horaTexto(a.hora)) - aMin(horaTexto(b.hora)); })[0];
      if (pide && ent && campoMarcarRevision_(ent.id, 'CAMPO_SIN_LLEGADA', 'no tocó «Llegué» en la primera visita', 3000)) n++;
      escribirCeldas_(y, { campo_cierre: "'" + hoy });
    });
    olvidar();
    return { cerrados: pend.length, porRevisar: n };
  } finally { lock.releaseLock(); }
}

/**
 * «Llegué a la primera visita». La pide el celular con el DNI y su identificador, que tiene que
 * ser el MISMO que marcó la entrada de hoy (la identidad del marcaje: nunca basta el DNI). Guarda
 * la hora del servidor y la ubicación en la fila del permiso. Repetida (doble toque o reintento),
 * devuelve la ya guardada. Si llegó más de 60 min después de la hora de la visita, la entrada
 * del día queda POR_REVISAR (CAMPO_LLEGADA_TARDE). Apagado: acción desconocida, como antes.
 * Sin campoPideLlegue (una app vieja en caché todavía muestra el botón): las mismas comprobaciones de identidad y se
 * guarda, pero no se juzga (ni tarde, ni mismo sitio, ni hora del celular, ni huella sin comprobar).
 */
function campoLlegue(p) {
  var cfg = leerConfig();
  if (!controlActivo(cfg, 'controlCampo')) return accionDesconocida_('campollegue');
  var emp = buscarEmp(leerPersonal(), p.ident || p.dni || '');
  if (!emp)        return { ok: false, motivo: 'no_encontrado', error: 'No encontramos ese dato en el registro de personal.' };
  if (!emp.activo) return { ok: false, motivo: 'inactivo', error: 'Ese colaborador ya no está activo.' };
  if (p.empId && String(p.empId) !== String(emp.id)) {
    return { ok: false, motivo: 'no_coincide', error: 'El documento no corresponde a ese colaborador.' };
  }
  var dev = String(p.deviceId || '');
  if (!dev) return { ok: false, motivo: 'sin_dispositivo', error: 'No se pudo identificar este celular. Prueba a recargar la página.' };
  var t = ahoraISO();
  var x = campoAprobado_(cfg, emp.id, t.fecha);
  if (!x) return { ok: false, motivo: 'sin_campo', error: 'Hoy no tienes un día de campo aprobado.' };
  var lat = numeroLectura(p.lat), lng = numeroLectura(p.lng), prec = numeroLectura(p.precision);
  if (lat === null || lng === null || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return { ok: false, motivo: 'sin_ubicacion', error: 'No tenemos tu ubicación. Actívala y toca Reintentar.' };
  }
  // La huella (llaveModo): la misma firma que una marca, con su propio desafío. Apagado, null. Fuera del candado.
  var llave = llaveParaMarca(mezclar(p, { diferido: '', fecha: '', hora: '' }), emp, cfg, false, 'LLEGUE');
  if (llave && llave.rechazar) return llave.rechazo;
  // La hora del celular al tocar (HH:MM); sin ella (una app vieja) no se compara
  var horaCel = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(p.horaCel || '')) ? String(p.horaCel) : '';
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var delDia = filasUltimas(HOJA.mar, COLS.mar, 400).filter(function (m) {
      return String(m.emp_id) === emp.id && fechaTexto(m.fecha) === t.fecha;
    }).sort(function (a, b) { return aMin(horaTexto(a.hora)) - aMin(horaTexto(b.hora)); });
    var entrada = delDia.filter(function (m) { return String(m.tipo) === 'ENTRADA'; })[0];
    if (!entrada) return { ok: false, motivo: 'sin_entrada', error: 'Primero marca tu entrada.' };
    // Su celular: el de la entrada de hoy o el vinculado a su nombre (si marcó en el equipo de recepción)
    if (!mismoCelular_(entrada.dispositivo, dev) && !mismoCelular_(leerDispositivos()[emp.id], dev)) {
      return { ok: false, motivo: 'otro_dispositivo', error: 'Toca «Llegué» desde tu celular, el mismo con el que marcas.' };
    }
    asegurarColumnas(HOJA.per, colsCampo('per'));
    var y = permisoPorId_(x.id);
    if (!y || String(y.f.estado) !== 'APROBADO') return { ok: false, motivo: 'sin_campo', error: 'Hoy no tienes un día de campo aprobado.' };
    var ya = String(y.f.campo_llegada || '').replace(/^'/, '');
    if (ya) return { ok: true, duplicado: true, llegada: { hora: horaTexto(ya) }, aviso: 'Ya registraste tu llegada a las ' + horaTexto(ya) + '.' };
    // Ya salió (lo último del día es una salida): «Llegué» no tiene sentido
    if (String(delDia[delDia.length - 1].tipo) === 'SALIDA') {
      return { ok: false, motivo: 'ya_salio', error: 'Ya marcaste tu salida: «Llegué» ya no se puede registrar hoy.' };
    }
    var plan = {};
    try { plan = JSON.parse(String(y.f.campo_plan || '').replace(/^'/, '')) || {}; } catch (e) { plan = {}; }
    var u = ubicacionEnSedes(emp, cfg, lat, lng);
    escribirCeldas_(y, { campo_llegada: "'" + t.hora, campo_hora_cel: horaCel ? "'" + horaCel : '',
      campo_ubic: "'" + lat.toFixed(5) + ',' + lng.toFixed(5) + (prec !== null && isFinite(prec) && prec >= 0 ? ',' + Math.round(prec) : ',') +
                  (u.dist === null ? '' : ',' + u.dist) });
    if (!campoPideLlegue_(cfg)) {
      olvidar();
      return llaveRespuesta(llave, emp, p, { ok: true, llegada: { hora: t.hora, tarde: false }, aviso: 'Llegada registrada a las ' + t.hora + '.' });
    }
    var tarde = /^\d{2}:\d{2}$/.test(String(plan.vHora || '')) && aMin(t.hora) > aMin(plan.vHora) + CAMPO_TARDE_MIN;
    if (tarde) campoMarcarRevision_(entrada.id, 'CAMPO_LLEGADA_TARDE', 'llegó a la primera visita a las ' + t.hora + ' (era a las ' + plan.vHora + ')');
    // «Llegué» a menos de 200 m de la entrada (la casa misma no se juzga). Con cualquier inicio salvo la primera visita,
    // donde la entrada ES la visita y el mismo sitio es lo esperado.
    var eLat = numeroLectura(entrada.lat), eLng = numeroLectura(entrada.lng);
    if (plan.inicio !== 'VISITA' && eLat !== null && eLng !== null && isFinite(eLat) && isFinite(eLng) &&
        haversine(eLat, eLng, lat, lng) < CAMPO_MISMO_SITIO_M) {
      campoMarcarRevision_(entrada.id, 'CAMPO_LLEGADA_EN_INICIO', 'tocó «Llegué» a menos de ' + CAMPO_MISMO_SITIO_M + ' m de donde marcó su entrada');
    }
    // La hora del celular, a más de 10 min de la del servidor
    var desfase = horaCel ? Math.abs(aMin(horaCel) - aMin(t.hora)) : 0;
    desfase = Math.min(desfase, 1440 - desfase);     // 23:58 contra 00:03 son 5 minutos
    if (desfase > CAMPO_DESFASE_MIN) {
      campoMarcarRevision_(entrada.id, 'CAMPO_HORA_CELULAR', 'al tocar «Llegué» su celular decía ' + horaCel + ' y el servidor ' + t.hora);
    }
    if (llave && llave.codigo) campoMarcarRevision_(entrada.id, 'CAMPO_LLEGADA_HUELLA', '«Llegué» sin la huella comprobada (' + llave.resultado + ')');
    olvidar();
    return llaveRespuesta(llave, emp, p, { ok: true, llegada: { hora: t.hora, tarde: tarde }, aviso: 'Llegada registrada a las ' + t.hora + '.' });
  } finally { lock.releaseLock(); }
}

/* Deja una marca POR_REVISAR con ese código (dentro del candado). Si ya la resolvieron (APROBADA o RECHAZADA),
   solo anota el código y la nota: no la reabre. */
function campoMarcarRevision_(id, codigo, nota, cuantas) {
  asegurarColumnas(HOJA.mar, colsV27('mar'));
  var m = marcasRecientes(cuantas || 400);
  var col = function (k) { return m.cab.indexOf(k) + 1; };
  if (!col('revision') || !col('revision_motivo')) return false;
  for (var i = m.filas.length - 1; i >= 0; i--) {
    var o = m.filas[i];
    if (String(o.id) !== String(id)) continue;
    var cods = String(o.revision_motivo || '').split(',').filter(function (c) { return c; });
    if (cods.indexOf(codigo) < 0) cods.push(codigo);
    var resuelta = String(o.revision) === 'APROBADA' || String(o.revision) === 'RECHAZADA';
    if (!resuelta) m.h.getRange(o._fila, col('revision')).setValue('POR_REVISAR');
    m.h.getRange(o._fila, col('revision_motivo')).setValue(cods.join(','));
    m.h.getRange(o._fila, col('motivo')).setValue(celda_((String(o.motivo || '') ? String(o.motivo) + ' · ' : '') + (resuelta ? 'Anotado: ' : 'Por revisar: ') + nota));
    return true;
  }
  return false;
}

/* ── Trabajo desde casa (controlCasa) ── */

/* Días hábiles (lunes a viernes, sin feriados) ESTRICTAMENTE entre hoy y la fecha.
   Pedido el lunes: para el jueves hay 2 (martes y miércoles); para el miércoles, 1. */
function diasHabilesEntre(desde, hasta, cfg) {
  var n = 0, d = diaDespues(desde, 1), vueltas = 0;
  while (d < hasta && vueltas++ < 400) {
    var dow = new Date(d + 'T12:00:00').getDay();
    if (dow !== 0 && dow !== 6 && !esFeriado(cfg, d)) n++;
    d = diaDespues(d, 1);
  }
  return n;
}

/* {sinAviso, dias} o {motivo, error}. La app de antes de v27 no manda
   'emergencia': su pedido con poco aviso se acepta como emergencia, que es lo
   mismo que obtendría declarándola, y queda igual de marcado. */
function reglaCasa(emp, fecha, hoy, p, cfg) {
  var minimo = numeroCfg(cfg, 'casaDiasAnticipacion', 2, false);
  var dias = diasHabilesEntre(hoy, fecha, cfg);
  var sinAviso = false;
  // Aviso en horas corridas (casaHorasAnticipacion > 0, la regla de Gerencia): desde que el
  // pedido llega al servidor hasta la hora de entrada de ese día. Manda sobre los días hábiles.
  var horasMin = horasCasaCfg(cfg), horas = horasMin > 0 ? horasDeAvisoCasa(emp, fecha, cfg) : null;
  var falta = horasMin > 0 ? horas.ms < horasMin * 3600000 : dias < minimo;
  if (falta) {
    var em = p.emergencia;
    var declara = em === true || String(em).toLowerCase() === 'true';
    var noLoManda = em === undefined || em === null || em === '';
    if (!declara && !noLoManda) {
      return { motivo: 'poca_anticipacion',
               error: 'Trabajar desde casa se pide con al menos ' + textoAnticipacionCasa(horasMin, minimo) + ' de anticipación. ' +
                      'Si es una emergencia, márcalo como emergencia: quedará registrado como pedido sin aviso.' };
    }
    sinAviso = true;
  }
  var errTope = topeCasa(emp, fecha, cfg, leerPermisos());
  if (errTope) return { motivo: 'tope_casa', error: errTope };
  var r = { sinAviso: sinAviso, dias: dias, minimo: minimo,
            aviso: sinAviso ? 'Quedó como pedido sin aviso: tiene menos de ' + textoAnticipacionCasa(horasMin, minimo) + ' de anticipación.' : '' };
  if (horasMin > 0) { r.horas = horas.h; r.horasMin = horasMin; r.desde = horas.desde; }
  return r;
}

/* Horas de anticipación exigidas para trabajar desde casa (casaHorasAnticipacion). 0 o
   vacío: la regla de días hábiles de siempre (casaDiasAnticipacion), sin cambios. */
function horasCasaCfg(cfg) { return numeroCfg(cfg, 'casaHorasAnticipacion', 0, false); }

/* «48 horas» o «2 días hábiles», para los textos. */
function textoAnticipacionCasa(horasMin, minimo) {
  return horasMin > 0 ? horasMin + ' hora' + (horasMin === 1 ? '' : 's')
                      : minimo + ' día' + (minimo === 1 ? '' : 's') + ' hábil' + (minimo === 1 ? '' : 'es');
}

/* Horas corridas entre ahora (la llegada del pedido, su ts_servidor) y la hora de entrada
   de ese día: la de su programación o su turno (en jornada partida, la del primer tramo);
   sin horario ese día, las 00:00. Los feriados no cuentan aparte: son horas corridas.
   {ms, h (horas enteras, hacia abajo), desde ('09:00')} */
function horasDeAvisoCasa(emp, fecha, cfg) {
  var h = null;
  try { h = horarioDe(emp, fecha, cfg, leerProgramacion()); } catch (e) { h = null; }
  var desde = h && h.in && /^\d{1,2}:\d{2}/.test(String(h.in)) ? String(h.in).slice(0, 5) : '00:00';
  if (desde.length === 4) desde = '0' + desde;
  var inicio = new Date(fecha + 'T' + desde + ':00-05:00').getTime();      // Lima, sin horario de verano
  var ms = inicio - new Date().getTime();
  return { ms: ms, h: Math.floor(Math.max(0, ms) / 3600000), desde: desde };
}

/* La etiqueta de las horas de aviso al inicio del motivo, para quien revisa: «[71 h de aviso] ». */
function etiquetaHorasCasa(casa) { return casa && casa.horasMin > 0 ? '[' + casa.horas + ' h de aviso] ' : ''; }

/* '' o el error si con este día pasa el tope del mes (casaTopeMes; 0 = sin tope).
   Se mira dos veces: antes, para responder rápido, y dentro del candado con la
   hoja recién leída, para que dos pedidos a la vez no pasen el tope. */
function topeCasa(emp, fecha, cfg, permisos) {
  var tope = numeroCfg(cfg, 'casaTopeMes', 0, false);
  if (!(tope > 0)) return '';
  var mes = fecha.slice(0, 7), usados = {};
  permisos.forEach(function (x) {
    if (String(x.empId) === String(emp.id) && x.tipo === 'CASA' && x.estado !== 'RECHAZADO' &&
        x.fecha.slice(0, 7) === mes && x.fecha !== fecha) usados[x.fecha] = true;
  });
  var n = Object.keys(usados).length;
  return n >= tope ? 'Ya tienes ' + n + ' día(s) desde casa en ' + mes + ' y el tope del mes es ' + tope + '. Habla con RR.HH.' : '';
}

/* Correo a quien aprueba (su colaborador vinculado) y a Gerencia (correoGerencia).
   El aviso de siempre a correoAlertas y al jefe de área sale aparte. */
function avisarCasa(cfg, emp, fecha, motivo, casa) {
  var dest = [];
  listaUsuarios(cfg.casaAprobadores).forEach(function (u) {
    var x = usuarioPorNombre(u);
    if (!x || !x.empId) return;
    leerPersonal().forEach(function (e) { if (e.id === x.empId && e.email && e.email.indexOf('@') > 0) dest.push(e.email); });
  });
  dest = dest.concat(correosLista(cfg.correoGerencia)).filter(function (d, i, a) { return a.indexOf(d) === i; });
  var envio = 'sin destinatario';
  if (dest.length) {
    try {
      MailApp.sendEmail({
        to: dest.join(','),
        subject: '[Asistencia Grupo Robles] ' + (casa.sinAviso ? 'SIN AVISO: ' : '') + emp.nombre +
                 ' pide trabajar desde casa el ' + fecha,
        body: emp.nombre + ' (' + emp.area + ') pidió trabajar desde casa.\n\n' +
              'Fecha: ' + fecha + '\n' + (casa.horasMin > 0
                ? 'Horas de anticipación: ' + casa.horas + ' hasta su entrada de las ' + casa.desde + ' (se piden ' + casa.horasMin + ')\n'
                : 'Días hábiles de anticipación: ' + casa.dias + ' (se piden ' + casa.minimo + ')\n') +
              (casa.sinAviso ? 'Pedido SIN AVISO (emergencia).\n' : '') +
              'Motivo: ' + motivo + '\n\n' +
              'Sin el permiso aprobado tiene que marcar en la oficina. Apruébalo o recházalo en el panel, pestaña Permisos.' +
              '\n\n—\nAviso automático del control de asistencia.'
      });
      envio = 'enviado';
    } catch (e) { envio = 'falló: ' + (e && e.message ? e.message : e); }
  }
  if (casa.sinAviso) {
    registrarAlerta('CASA SIN AVISO', emp, 'Pidió trabajar desde casa el ' + fecha + ' con ' + textoAvisoCasa(casa) +
                    ' de anticipación (emergencia).', {}, envio);
  }
  return envio;
}

/* «47 hora(s)» con el aviso en horas; «1 día(s) hábiles» con la regla de siempre (mismo texto que antes). */
function textoAvisoCasa(casa) {
  return casa.horasMin > 0 ? casa.horas + ' hora(s)' : casa.dias + ' día(s) hábiles';
}

/* ══════════════════════════════════════════════════════════════
   INCIDENCIAS CON EVIDENCIA (interruptor controlIncidencias)
   Pedidos B2 a B7 de RR.HH.; diseño en revision/incidencias/DISENO.md.
   Apagado (sin la fila, o con un valor distinto de true/SI/1) nada de esto
   actúa: ninguna hoja gana columnas, ningún correo cambia, ningún rechazo nuevo.
   Parámetros de Config, todos con un valor prudente si faltan:
     incidenciasDesde                fecha del primer encendido (se llena sola);
                                     nada anterior cuenta para los topes
     incidenciaTopeMes          3    tope de «no pude marcar» y casa por emergencia
     incidenciaTopeCodigos           qué cuenta para ese tope (NO_PUDE_MARCAR,CASA_EMERGENCIA)
     incidenciaVentana          mes  'mes' calendario o '30dias' corridos
     incidenciaCuentaRechazadas SI   una rechazada también gasta cupo
     incidenciaDistMax          300  metros (ver reglaUbicacionInc)
     olvidoSalidaTope           3    olvidos de salida sin consecuencia (tope aparte)
     memorandumModo             avisar  'avisar' (marca y correo) o 'apagado'
     copiaSolicitudes                correos o usuarios del panel; vacío = sin copias
     copiaTipos                      qué solicitudes llevan copia
     copiaJefe                  SI   la jefa o jefe del área recibe la copia
     copiaAlertas               SI   correoAlertas sigue recibiendo la copia («Nueva solicitud»)
   Las de evidencia, casaAvisoModo y tramoMargenMin son de etapas posteriores:
   están en CLAVES_CONTROL para que no se pierdan, pero todavía no actúan.
   ══════════════════════════════════════════════════════════════ */

var INC_TOPE_CODIGOS = 'NO_PUDE_MARCAR,CASA_EMERGENCIA';
var INC_POR_TIPO = { ENTRADA_FALLIDA: 'NO_PUDE_MARCAR', SALIDA_OLVIDO: 'OLVIDO_SALIDA',
                     ENTRADA_OLVIDO: 'OLVIDO_ENTRADA', JORNADA: 'JORNADA_SIN_MARCAR' };
var INC_MOTIVOS = ['UBICACION', 'HORARIO', 'CELULAR', 'APP', 'OTRO'];

function incidenciasActivas(cfg) { return controlActivo(cfg, 'controlIncidencias'); }
/* Etapas 4 a 7 (foto, motivo, margen del tramo, casa por emergencia, consola): interruptor propio,
   controlEvidencia, apagado de fábrica, y además controlIncidencias. Apagarlo deja de PEDIR y de ABRIR;
   lo que ya se creó encendido (fotos, marcas de casa por revisar, intentos) se termina de revisar igual,
   porque eso se decide por lo que trae cada fila y no por el interruptor. */
function evidenciaActiva(cfg) { return incidenciasActivas(cfg) && controlActivo(cfg, 'controlEvidencia'); }

/* Una lista de códigos de Config (separados por coma), en mayúsculas. */
function listaCodigosCfg(cfg, k, porDefecto) {
  var v = cfg && cfg[k] != null && String(cfg[k]).trim() !== '' ? String(cfg[k]) : porDefecto;
  return String(v).split(/[,;|\s]+/).map(function (x) { return x.trim().toUpperCase(); })
    .filter(function (x) { return x; });
}

/* SI/NO de Config con su valor por defecto si falta. */
function siNoCfg(cfg, k, porDefecto) {
  var v = String(cfg && cfg[k] != null ? cfg[k] : '').trim().toLowerCase();
  if (!v) return porDefecto;
  return v === 'si' || v === 'sí' || v === 'true' || v === '1';
}

/* El código de incidencia de una fila de Permisos: el escrito o, si la fila se
   escribió con el interruptor apagado, el que corresponde a su tipo. */
function codigoIncidencia(x) {
  if (x.incidencia) return x.incidencia;
  if (x.tipo === 'CASA') return x.sinAviso ? 'CASA_EMERGENCIA' : '';
  return INC_POR_TIPO[x.tipo] || '';
}

function ventana30Inc(cfg) { return String(cfg.incidenciaVentana || '').trim().toLowerCase() === '30dias'; }

/* ¿La fecha f puede compartir periodo con ref? Mes calendario, o (30dias) a
   menos de 30 días hacia atrás O hacia adelante: un pedido puede ser de un día
   anterior a otros ya pedidos (un olvido de ayer pedido después del de hoy). */
function enVentanaInc(cfg, f, ref) {
  if (ventana30Inc(cfg)) return f >= diaDespues(ref, -29) && f <= diaDespues(ref, 29);
  return f.slice(0, 7) === ref.slice(0, 7);
}

/**
 * Cuántas incidencias de esos códigos tiene la persona en el periodo de `fecha`:
 * una por día y código (tocar dos veces no gasta dos), solo desde
 * incidenciasDesde, y las rechazadas según incidenciaCuentaRechazadas (o lo que
 * diga conRechazadas). {n, claves: {'fecha|CODIGO': true}, dias: [fechas en orden]}
 *
 * Con «mes», el periodo es el mes calendario de `fecha`. Con «30dias» la regla es:
 * NINGUNA ventana de 30 días corridos que contenga `fecha` puede pasar el tope.
 * Se miran las 30 ventanas posibles (la que termina en `fecha`, la que termina un
 * día después, … la que empieza en `fecha`) y n es la que más tiene; dias son los
 * de esa ventana. Así da igual el orden en que se pidan: un olvido del día 8
 * pedido después del del día 9 ve al del 9. (claves trae todo lo de ±29 días, que
 * es lo que sirve para saber si ese día y código ya estaban.)
 */
function contarIncidencias(emp, fecha, codigos, cfg, permisos, conRechazadas) {
  var desde = fechaTexto(cfg.incidenciasDesde) || '';
  if (conRechazadas === undefined) conRechazadas = siNoCfg(cfg, 'incidenciaCuentaRechazadas', true);
  var claves = {}, dias = {};
  (permisos || []).forEach(function (x) {
    if (String(x.empId) !== String(emp.id)) return;
    var c = codigoIncidencia(x);
    if (!c || codigos.indexOf(c) < 0) return;
    if (!x.fecha || (desde && x.fecha < desde) || !enVentanaInc(cfg, x.fecha, fecha)) return;
    if (x.estado === 'RECHAZADO' && !conRechazadas) return;
    claves[x.fecha + '|' + c] = true;
    dias[x.fecha] = true;
  });
  if (!ventana30Inc(cfg)) return { n: Object.keys(claves).length, claves: claves, dias: Object.keys(dias).sort() };
  var lista = Object.keys(claves), mejor = { n: -1, dias: [] };
  for (var k = 0; k < 30; k++) {
    var ini = diaDespues(fecha, k - 29), fin = diaDespues(fecha, k), d = {}, n = 0;
    lista.forEach(function (cl) {
      var f = cl.split('|')[0];
      if (f >= ini && f <= fin) { n++; d[f] = true; }
    });
    if (n > mejor.n) mejor = { n: n, dias: Object.keys(d).sort() };
  }
  return { n: mejor.n, claves: claves, dias: mejor.dias };
}

/* Si el interruptor se encendió editando la hoja a mano, la fecha desde la que
   cuentan los topes todavía no existe: se fija la primera vez que se usa. Se
   llama dentro del candado. */
function asegurarIncidenciasDesde(cfg) {
  var d = fechaTexto(cfg.incidenciasDesde);
  if (d || !incidenciasActivas(cfg)) return d;
  try {
    var previo = fechaTexto(leerConfigDeHoja().incidenciasDesde);
    if (previo) { cfg.incidenciasDesde = previo; return previo; }
    d = ahoraISO().fecha;
    hoja(HOJA.cfg, COLS.cfg).appendRow(['incidenciasDesde', "'" + d]);
    try { CacheService.getScriptCache().remove('memo_cfg'); } catch (e) { }
  } catch (e) { d = ahoraISO().fecha; }
  cfg.incidenciasDesde = d;
  return d;
}

/* ── Etapa 2: modelo y tope ────────────────────────────────────────────────
   Con el interruptor encendido, cada solicitud de incidencia escribe sus columnas
   (COLS_INC) y las que pasan por el tope se cuentan DENTRO del candado con la hoja
   recién leída. «Aprobación previa» (requiere_previa = SI) no bloquea el registro:
   lo que espera es el efecto (contar como llegada, eximir del GPS). */

/* El código de incidencia de la solicitud que se está pidiendo, o ''. Casa solo
   es incidencia si se pidió sin la anticipación exigida (controlCasa). */
function codigoDeSolicitud(tipo, casa) {
  if (tipo === 'CASA') return casa && casa.sinAviso ? 'CASA_EMERGENCIA' : '';
  return INC_POR_TIPO[tipo] || '';
}

function numeroLectura(v) {
  if (v === undefined || v === null || v === '') return null;
  var n = Number(v);
  return isNaN(n) ? null : n;
}

/* «A 4,8 KM» o «A 450 M», para el asunto de la copia. */
function textoDistancia(d) {
  if (d === '' || d === null || d === undefined) return '';
  d = Number(d);
  return d >= 1000 ? 'A ' + String(Math.round(d / 100) / 10).replace('.', ',') + ' KM' : 'A ' + Math.round(d) + ' M';
}

/**
 * Regla de ubicación de «No pude marcar». LEJOS solo si la lectura está a más de
 * incidenciaDistMax de TODAS sus sedes y ninguna cabe en el círculo de error
 * (dist − precisión > radio): la «ubicación aproximada» de ±2 km que incluye la
 * oficina no castiga a quien está dentro; una lectura precisa a 5 km, sí.
 * Sin lectura: SIN_UBICACION. Quien trabaja en casa en ese momento (modalidad,
 * tramo remoto o permiso de casa aprobado) no pasa por la regla.
 */
function reglaUbicacionInc(emp, cfg, p, fecha, hora) {
  var lat = numeroLectura(p.lat), lng = numeroLectura(p.lng);
  var prec = numeroLectura(p.precision);
  if (prec === null || prec < 0) prec = 0;
  var out = { lat: lat === null ? '' : lat, lng: lng === null ? '' : lng,
              precision: lat === null ? '' : Math.round(prec), dist: '', motivo: '' };
  if (String(emp.modalidad || 'PRESENCIAL') !== 'PRESENCIAL') return out;
  var tramo = segmentoEn(leerProgramacion(), emp.id, fecha, hora, true);
  if (tramo && tramo.modalidad === 'REMOTO') return out;
  if (permisoAprobado(emp.id, fecha, 'CASA')) return out;
  if (controlActivo(cfg, 'controlGestion') && permisoAprobado(emp.id, fecha, 'GESTION')) return out;
  if (controlActivo(cfg, 'controlCampo') && permisoAprobado(emp.id, fecha, 'CAMPO')) return out;
  if (lat === null || lng === null) { out.motivo = 'SIN_UBICACION'; return out; }
  if (!cfg.lat) return out;                                   // sin sede configurada no hay con qué comparar
  var max = numeroCfg(cfg, 'incidenciaDistMax', 300, false);
  var mejor = null, cabe = false;
  sedesDe(emp, cfg).forEach(function (x) {
    var d = Math.round(haversine(lat, lng, x.lat, x.lng));
    if (mejor === null || d < mejor) mejor = d;
    if (d <= max || d - prec <= x.radio) cabe = true;
  });
  out.dist = mejor === null ? '' : mejor;
  if (!cabe) out.motivo = 'LEJOS';
  return out;
}

/**
 * Control de celular de «No pude marcar» y de casa de emergencia (solo con
 * exigirDispositivo y controlCelulares). Celular aprobado de otra persona:
 * {rechazo} (otro_dispositivo, definitivo) con alerta y correo. Celular nuevo o
 * sin identificar (la app de hoy no lo manda con las solicitudes): {motivo:
 * 'CELULAR'}, aprobación previa. Nunca deja el celular esperando aprobación: eso
 * lo hace solo una marca.
 */
function celularDeIncidencia(emp, emps, cfg, p, tipo) {
  if (String(cfg.exigirDispositivo) !== 'true' || !controlActivo(cfg, 'controlCelulares')) return {};
  var dev = String(p.deviceId || '');
  if (!dev) return { motivo: 'CELULAR' };
  var cels = leerCelulares();
  var mio = cels[emp.id] || { disp: '' };
  if (mio.disp && mio.disp === dev) return {};
  var dueno = duenoDeCelular(cels, dev, emp.id);
  if (dueno) {
    var otroNombre = nombreDeEmp(emps, dueno, cels);
    var que = NOMBRE_SOLICITUD[tipo] || tipo;
    var envio = avisarPorCorreo(cfg, 'Pedido de incidencia desde el celular de otra persona',
      emp.nombre + ' intentó pedir «' + que + '» desde el celular de ' + otroNombre + '.\n\n' +
      'Fecha: ' + ahoraISO().fecha + ' ' + ahoraISO().hora + '\n' +
      'Equipo usado: ' + (p.equipo || 'desconocido') + '\n\n' +
      'El pedido fue RECHAZADO. Cada persona pide sus incidencias desde su propio celular.');
    registrarAlerta('INCIDENCIA RECHAZADA · celular de otra persona', emp,
      'Intentó pedir «' + que + '» desde el celular de ' + otroNombre + '. Rechazado.', p, envio);
    return { rechazo: respuestaCelularAjeno(emp, otroNombre) };
  }
  return { motivo: 'CELULAR' };
}

/* «Llegué antes y no me dejó»: ¿tiene hoy un tramo que empiece más tarde que ahora? */
function tieneTramoPosterior(emp, fecha, hora, cfg) {
  var h = horarioDe(emp, fecha, cfg, leerProgramacion());
  if (!h) return false;
  var ahora = aMin(hora);
  var inicios = h.tramos && h.tramos.length ? h.tramos.map(function (t) { return t.entrada; }) : [h.in];
  return inicios.some(function (x) { return x && aMin(x) > ahora; });
}

/**
 * Lo que se decide FUERA del candado sobre una solicitud de incidencia: celular,
 * ubicación y motivo. {rechazo} corta el pedido. Si no, {codigo, motivoInc,
 * motivos[] (los que piden aprobación previa), notas[] (para quien revisa, no
 * bloquean), ubic, dispositivo}.
 */
function prepararIncidencia(cfg, emp, emps, tipo, casa, p, fecha) {
  var codigo = codigoDeSolicitud(tipo, casa);
  if (!codigo) return null;
  var inc = { codigo: codigo, motivoInc: '', motivos: [], notas: [],
              ubic: { lat: '', lng: '', precision: '', dist: '', motivo: '' }, dispositivo: String(p.deviceId || '') };
  if (codigo === 'NO_PUDE_MARCAR' || codigo === 'CASA_EMERGENCIA') {
    var cel = celularDeIncidencia(emp, emps, cfg, p, tipo);
    if (cel.rechazo) return { rechazo: cel.rechazo };
    if (codigo === 'NO_PUDE_MARCAR') {
      var m = String(p.incidenciaMotivo || '').trim().toUpperCase();
      inc.motivoInc = INC_MOTIVOS.indexOf(m) >= 0 ? m : '';
      inc.ubic = reglaUbicacionInc(emp, cfg, p, fecha, ahoraISO().hora);
      if (inc.ubic.motivo) inc.motivos.push(inc.ubic.motivo);
      if (inc.motivoInc === 'HORARIO' && !tieneTramoPosterior(emp, fecha, ahoraISO().hora, cfg)) inc.notas.push('HORARIO_SIN_TRAMO');
    }
    if (cel.motivo) inc.motivos.push(cel.motivo);
  }
  return inc;
}

/**
 * Lo que se decide DENTRO del candado: el conteo con la hoja recién leída (dos
 * pedidos simultáneos no pasan los dos con el último cupo). Completa inc con
 * cuenta, n, topeN, topeTexto y previa, y devuelve las columnas de la fila.
 */
function cerrarIncidencia(cfg, emp, fecha, inc, permisos) {
  var desde = asegurarIncidenciasDesde(cfg);
  var codTope = listaCodigosCfg(cfg, 'incidenciaTopeCodigos', INC_TOPE_CODIGOS);
  // Un día anterior a incidenciasDesde no cuenta para ningún tope (contarIncidencias
  // ya lo deja fuera en lo que hay): tampoco el que se está pidiendo.
  inc.antes = !!desde && fecha < desde;
  inc.cuenta = codTope.indexOf(inc.codigo) >= 0 && !inc.antes;
  inc.topeN = ''; inc.topeTexto = ''; inc.memorandum = '';
  inc.periodo = ventana30Inc(cfg) ? 'en 30 días corridos' : 'este mes';
  if (inc.antes) {
    // sin conteo: ni tope, ni memorándum, ni aviso de olvidos
  } else if (inc.codigo === 'OLVIDO_SALIDA') {
    // B6: tope propio (olvidoSalidaTope), por días distintos y con las rechazadas
    // (el olvido existió igual). La misma corrección pedida varias veces el mismo
    // día cuenta una, y solo un día nuevo pasado el tope marca memorándum.
    var co = contarIncidencias(emp, fecha, ['OLVIDO_SALIDA'], cfg, permisos, true);
    inc.diaNuevo = !co.claves[fecha + '|OLVIDO_SALIDA'];
    inc.n = co.n + (inc.diaNuevo ? 1 : 0);
    inc.dias = inc.diaNuevo ? co.dias.concat([fecha]).sort() : co.dias;
    inc.tope = numeroCfg(cfg, 'olvidoSalidaTope', 3, false);            // 0 = sin tope
    inc.topeN = inc.tope > 0 ? inc.n + '/' + inc.tope : String(inc.n);
    inc.topeTexto = inc.tope > 0 ? inc.n + ' de ' + inc.tope : String(inc.n);
    inc.topeQue = 'olvido de salida';
    inc.memoModo = String(cfg.memorandumModo || '').trim().toLowerCase() === 'apagado' ? 'apagado' : 'avisar';
    if (inc.tope > 0 && inc.n > inc.tope && inc.diaNuevo && inc.memoModo !== 'apagado') {
      inc.memorandum = emp.planilla === false ? 'NO_APLICA' : 'CORRESPONDE';
      // Si en el periodo ya hay uno por entregar o entregado, este se anota pero
      // no manda otro correo «corresponde memorándum» (queda la alerta).
      inc.yaAvisado = (permisos || []).some(function (x) {
        return String(x.empId) === String(emp.id) && codigoIncidencia(x) === 'OLVIDO_SALIDA' &&
               (x.memorandum === 'CORRESPONDE' || x.memorandum === 'ENTREGADO') && inc.dias.indexOf(x.fecha) >= 0;
      });
    }
  } else if (inc.cuenta) {
    var cnt = contarIncidencias(emp, fecha, codTope, cfg, permisos);
    inc.n = cnt.n + (cnt.claves[fecha + '|' + inc.codigo] ? 0 : 1);   // el mismo día y código no gasta otro
    var tope = numeroCfg(cfg, 'incidenciaTopeMes', 3, false);          // 0 = sin tope
    inc.topeN = tope > 0 ? inc.n + '/' + tope : String(inc.n);
    inc.topeTexto = tope > 0 ? inc.n + ' de ' + tope : String(inc.n);
    inc.tope = tope;
    if (tope > 0 && inc.n > tope) inc.motivos.unshift('TOPE');
  }
  inc.previa = inc.motivos.length > 0;
  // Etapa 4: queda escrito en la fila que se le pidió la foto (FOTO en requiere_motivo)
  inc.pideFoto = evidenciaActiva(cfg) && evidenciaExigidaCfg(cfg).indexOf(inc.codigo) >= 0;
  return {
    incidencia: inc.codigo, incidencia_motivo: inc.motivoInc,
    cuenta_tope: inc.cuenta ? 'SI' : 'NO',
    tope_n: inc.topeN ? "'" + inc.topeN : '',                         // texto: «3/3» no es una fecha
    requiere_previa: inc.previa ? 'SI' : '',
    requiere_motivo: inc.motivos.concat(inc.notas, inc.pideFoto ? ['FOTO'] : []).join(','),
    lat: inc.ubic.lat, lng: inc.ubic.lng, precision: inc.ubic.precision, dist: inc.ubic.dist,
    dispositivo: inc.dispositivo, memorandum: inc.memorandum
  };
}

/* Las señales del asunto de la copia (B2). */
function senalesIncidencia(inc, casa) {
  var s = [];
  if (casa && casa.sinAviso) s.push('SIN AVISO');
  if (!inc) return s;
  inc.motivos.forEach(function (m) {
    if (m === 'TOPE') s.push('PASA EL TOPE');
    else if (m === 'LEJOS') s.push(textoDistancia(inc.ubic.dist));
    else if (m === 'SIN_UBICACION') s.push('SIN UBICACIÓN');
    else if (m === 'CELULAR') s.push('CELULAR NO APROBADO');
  });
  if (inc.memorandum === 'CORRESPONDE') s.push('CORRESPONDE MEMORÁNDUM');
  return s;
}

/* «3, 9, 15 y 22» (o «28/11 y 2/12» si cruza de mes) */
function listaDias(dias) {
  var mes = {};
  dias.forEach(function (d) { mes[d.slice(0, 7)] = true; });
  var uno = Object.keys(mes).length === 1;
  var t = dias.map(function (d) { return uno ? String(Number(d.slice(8, 10))) : Number(d.slice(8, 10)) + '/' + Number(d.slice(5, 7)); });
  return t.length > 1 ? t.slice(0, -1).join(', ') + ' y ' + t[t.length - 1] : t.join('');
}

var ORDINALES = ['', 'primero', 'segundo', 'tercero', 'cuarto', 'quinto', 'sexto', 'séptimo', 'octavo', 'noveno', 'décimo'];

/* Qué le dice la app a la persona al pedir una salida olvidada (B6). */
function avisoOlvidoSalida(inc) {
  if (inc.antes) return undefined;                                  // anterior al inicio del control
  var lleva = (inc.periodo === 'este mes' ? 'Este mes llevas ' : 'En 30 días corridos llevas ') +
              inc.n + ' olvido' + (inc.n === 1 ? '' : 's') + ' de salida';
  if (!(inc.tope > 0) || inc.memoModo === 'apagado') return lleva + '.';
  if (inc.n > inc.tope) return lleva + (inc.memorandum === 'NO_APLICA' ? '.' : ': RR.HH. evalúa un memorándum.');
  return lleva + '. Desde el ' + (ORDINALES[inc.tope + 1] || (inc.tope + 1) + '.º') + ', RR.HH. evalúa un memorándum.';
}

/* «Corresponde memorándum»: correo aparte a quienes cargan las marcas manuales
   (manualUsuarios, Bárbara) o, si la lista está vacía, a correoAlertas. */
function avisarMemorandum(cfg, emp, inc, fecha) {
  var dest = correosDeLista(cfg.manualUsuarios);
  var cfgCorreo = dest.length ? mezclar(cfg, { correoAlertas: dest.join(',') }) : cfg;
  var cuando = inc.periodo === 'este mes' ? 'en ' + MESES[Number(fecha.slice(5, 7)) - 1] : inc.periodo;
  var resumen = inc.n + ' olvidos de salida ' + cuando + ' (días ' + listaDias(inc.dias) + ')';
  var envio = inc.yaAvisado ? 'sin correo: el periodo ya tiene uno por entregar o entregado'
    : avisarPorCorreo(cfgCorreo, 'Corresponde memorándum por olvidos de salida (pedido del ' + fecha + ')',
    'Corresponde memorándum: ' + emp.nombre + ' (' + (emp.area || 'sin área') + ') lleva ' + resumen + '.\n\n' +
    'El tope sin consecuencia es ' + inc.tope + (inc.periodo === 'este mes' ? ' al mes' : ' en 30 días corridos') +
    '. El pedido de la salida sigue su curso normal: apruébalo o ' +
    'recházalo en el panel. Cuando entregues el memorándum, regístralo en la pestaña Permisos con «Memorándum entregado».');
  registrarAlerta('CORRESPONDE MEMORÁNDUM', emp, resumen + '.', {}, envio);
  return envio;
}

/**
 * «Memorándum entregado» (acción memorandum): lo registra quien carga las marcas
 * manuales (manualUsuarios, sea cual sea su rol; sin lista, administración), con
 * su usuario vinculado, nunca sobre lo propio, y solo si la fila dice CORRESPONDE.
 */
function registraMemorandum(cfg, x) {
  if (!x || !x.empId || x.rol === 'servicio') return false;
  var lista = listaUsuarios(cfg.manualUsuarios);
  if (!lista.length) return esAdministrador(x);
  return lista.indexOf(x.usuario) >= 0 || listaUsuarios(cfg.aprobadoresSuplentes).indexOf(x.usuario) >= 0;
}

function entregarMemorandum(p) {
  olvidar();
  var cfg = leerConfig();
  if (!incidenciasActivas(cfg)) return { ok: false, error: 'El control de incidencias está apagado.' };
  var x = quienPide(p);
  if (!x) return { ok: false, motivo: 'no_autorizado', error: 'Entra al panel con tu usuario.' };
  if (!x.empId) return { ok: false, motivo: 'no_autorizado', error: MSG_SIN_VINCULO };
  // Como resolver un permiso con la lista: manda manualUsuarios (ahí puede estar
  // RR.HH. con rol de solo vista); sin lista, administración. Lo verifica
  // autorizadoPorLista con la fila ya leída (nunca lo propio).
  var id = String(p.id || '');
  if (!id) return { ok: false, error: 'Indica qué solicitud.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = hoja(HOJA.per, COLS.per);
    var datos = h.getRange(1, 1, Math.max(h.getLastRow(), 1), anchoSeguro(h, 1)).getValues();
    var cab = datos[0].map(function (c) { return String(c == null ? '' : c).trim(); });
    var cId = cab.indexOf('id'), cMemo = cab.indexOf('memorandum');
    for (var i = 1; i < datos.length; i++) {
      if (String(datos[i][cId]) !== id) continue;
      var f = {};
      cab.forEach(function (c, j) { if (c) f[c] = datos[i][j]; });
      var emp = leerPersonal().filter(function (e) { return e.id === String(f.emp_id); })[0] ||
                { id: String(f.emp_id || ''), nombre: String(f.nombre || '') };
      if (mismaPersona(x, emp)) return { ok: false, motivo: 'no_autorizado', error: 'No puedes registrar tu propio memorándum.' };
      if (!autorizadoPorLista(cfg, 'manualUsuarios', x, emp, esAdministrador)) {
        return { ok: false, motivo: 'no_autorizado', error: 'El memorándum lo registra quien carga las marcas manuales (Configuración).' };
      }
      var estado = cMemo >= 0 ? String(f.memorandum || '').split(' ')[0] : '';
      if (estado === 'ENTREGADO') return { ok: false, error: 'Ese memorándum ya se registró como entregado.' };
      if (estado !== 'CORRESPONDE') return { ok: false, error: 'Esa solicitud no tiene un memorándum por entregar.' };
      var ah = ahoraISO();
      var texto = 'ENTREGADO · ' + ah.fecha + ' ' + ah.hora + ' · ' + firmaDe(x);
      h.getRange(i + 1, cMemo + 1).setValue(celda_(texto));
      registrarAlerta('MEMORÁNDUM ENTREGADO', emp, 'Por el olvido de salida del ' + fechaTexto(f.fecha) +
        (f.tope_n ? ' (' + String(f.tope_n).replace(/^'/, '') + ')' : '') + '. Lo registró ' + firmaDe(x) + '.', {}, '');
      return { ok: true, id: id, memorandum: 'ENTREGADO', detalle: texto };
    }
    return { ok: false, error: 'No encontré esa solicitud.' };
  } finally { lock.releaseLock(); }
}

/* Qué le dice la app a la persona cuando su incidencia quedó con aprobación previa. */
function avisoPrevia(inc, tipo, hora) {
  var por = inc.motivos.map(function (m) {
    return { TOPE: 'ya usaste ' + (inc.n - 1) + ' de ' + inc.tope + ' ' + inc.periodo,
             LEJOS: 'tu ubicación no coincide con tu lugar de trabajo',
             SIN_UBICACION: 'no llegó tu ubicación',
             CELULAR: 'no es tu celular aprobado' }[m] || '';
  }).filter(function (x) { return x; }).join('; ');
  var cabeza = tipo === 'ENTRADA_FALLIDA'
    ? 'Tu llegada quedó registrada a las ' + hora + '. RR.HH. tiene que aprobarla para que cuente'
    : 'Tu pedido quedó registrado. RR.HH. tiene que aprobarlo antes';
  return cabeza + (por ? ' (' + por + ').' : '.');
}

/* ── B2: copia de las solicitudes ──────────────────────────────────────────
   Con el interruptor encendido y alguien en copiaSolicitudes, las solicitudes de
   los tipos de copiaTipos mandan UN correo (a la primera persona de la lista, el
   resto en copia) en lugar de los tres de siempre («Nueva solicitud» a
   correoAlertas, el del jefe de área y, para casa, el de avisarCasa). correoAlertas
   sigue en la copia salvo copiaAlertas = NO. Los demás tipos siguen como hoy.
   Nunca lleva la foto, coordenadas ni enlaces, y el asunto solo dice quién y qué:
   las señales (tope, memorándum, distancia) van en el cuerpo.
   Una dirección mala no tumba la copia: lo que no es un correo se descarta antes
   y, si el envío igual falla, se reintenta de a una. Lo que no llegó queda en la
   columna copias (empieza con «falló») y como alerta COPIA DE SOLICITUD FALLÓ. */

var INC_COPIA_TIPOS = 'ENTRADA_FALLIDA,SALIDA_OLVIDO,ENTRADA_OLVIDO,JORNADA,CASA';
var NOMBRE_SOLICITUD = { TARDANZA: 'Llegar tarde', SALIDA_ANTES: 'Salir antes', DIA: 'Día de permiso',
  CASA: 'Trabajar desde casa', JORNADA: 'Trabajé y no marqué', SALIDA_OLVIDO: 'Olvidé marcar mi salida',
  ENTRADA_FALLIDA: 'No pude marcar mi entrada', ENTRADA_OLVIDO: 'Olvidé marcar mi entrada', GESTION: 'Gestión externa',
  CAMPO: 'Día de campo' };
var CUOTA_RESERVA = 10;   // correos que se guardan para las alertas de seguridad del día

function correoValido(x) {
  return /^[^@\s,;]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(String(x || ''));
}

/* El correo de Personal del colaborador vinculado a un usuario ACTIVO del panel
   (desactivar el usuario corta sus copias). '' si no hay; null si está desactivado. */
function correoDeUsuario(u) {
  var x = usuarioPorNombre(normUsuario(u));
  if (x && !x.activo) return null;
  if (!x || !x.empId) return '';
  var e = leerPersonal().filter(function (q) { return q.id === String(x.empId); })[0];
  if (e && e.activo === false) return null;
  return e && correoValido(e.email) ? e.email : '';
}

/* Correos o usuarios del panel, en el orden escrito. Lo mal escrito se descarta
   (no impide que lleguen los demás) y, si se pasa malos, se anota ahí; un
   usuario desactivado se salta sin más. */
function correosDeLista(txt, malos) {
  var out = [];
  String(txt || '').split(/[,;|\s]+/).forEach(function (x) {
    x = x.trim();
    if (!x) return;
    var c = x.indexOf('@') >= 0 ? (correoValido(x) ? x : '') : correoDeUsuario(x);
    if (c) out.push(c);
    else if (c !== null && malos) malos.push(x);
  });
  return out;
}

function sinRepetidos(lista) {
  var vistos = {};
  return lista.filter(function (c) {
    var k = String(c).toLowerCase();
    if (vistos[k]) return false;
    vistos[k] = true;
    return true;
  });
}

/* A quién va la copia de esta solicitud, o null si no lleva copia (y salen los
   correos de siempre). {principales, alertas, jefes, casa, todos, malos} */
function planCopia(cfg, emp, tipo) {
  if (!incidenciasActivas(cfg)) return null;
  if (listaCodigosCfg(cfg, 'copiaTipos', INC_COPIA_TIPOS).indexOf(tipo) < 0) return null;
  var malos = [];
  var principales = correosDeLista(cfg.copiaSolicitudes, malos);
  if (!principales.length) return null;                       // vacío = B2 apagado
  // correoAlertas recibía «Nueva solicitud»: sigue recibiéndola dentro de la copia
  var alertas = siNoCfg(cfg, 'copiaAlertas', true) ? correosDeLista(String(cfg.correoAlertas || ''), malos) : [];
  var jefes = [];
  if (siNoCfg(cfg, 'copiaJefe', true)) {
    var emps = leerPersonal();
    leerJefes().forEach(function (j) {
      if (j.empId === emp.id || j.areas.indexOf(emp.area) < 0) return;   // nadie es jefe de sí mismo
      emps.forEach(function (e) {
        if (e.id !== j.empId || !String(e.email || '').trim()) return;
        if (correoValido(String(e.email).trim())) jefes.push(String(e.email).trim()); else malos.push(String(e.email).trim());
      });
    });
  }
  var casa = [];
  if (tipo === 'CASA' && controlActivo(cfg, 'controlCasa')) {
    casa = correosDeLista(cfg.casaAprobadores, malos).concat(correosDeLista(cfg.correoGerencia, malos));
  }
  return { principales: principales, alertas: alertas, jefes: jefes, casa: casa, malos: sinRepetidos(malos),
           todos: sinRepetidos(principales.concat(alertas, jefes, casa)) };
}

/* A quién sale la copia y qué se escribe en la columna copias, decidido DENTRO del
   candado para guardarlo con la misma escritura de la fila (sin un segundo
   candado por solicitud). Cuota: si no alcanza para todos más la reserva, va
   solo a la primera persona. {para[], texto} */
function envioCopia(plan) {
  var cuota = 1000;
  try { cuota = MailApp.getRemainingDailyQuota(); } catch (e) { }
  var env = { para: plan.todos.slice(), malos: plan.malos.slice() };
  if (!env.para.length) { env.texto = 'sin destinatario'; }
  else if (cuota < env.para.length + CUOTA_RESERVA) {
    env.para = cuota < 1 ? [] : [plan.todos[0]];
    env.texto = cuota < 1 ? 'sin cuota' : 'cuota baja: solo a ' + plan.todos[0];
  } else {
    env.texto = 'enviado a ' + env.para.length;
  }
  if (env.malos.length) env.texto = textoFallo(env.malos.map(function (x) { return x + ': no es un correo válido'; }), env.texto);
  return env;
}

function textoFallo(fallos, resto) {
  return ('falló para ' + fallos.length + ' (' + fallos.join('; ') + ')').slice(0, 300) + (resto ? '; ' + resto : '');
}

/* El motivo tal como lo escribió la persona, sin enlaces ni nada que parezca
   una coordenada: la ubicación y los archivos se ven solo en el panel. */
function textoSeguro(t) {
  return String(t || '').replace(/https?:\/\/\S+/gi, '[enlace]')
    .replace(/-?\d{1,3}[.,]\d{4,}/g, '[número]').slice(0, 600);
}

/**
 * Manda la copia a env.para (de envioCopia). d = {tipo, fecha, hora, horaFin,
 * llegada, motivo, senales[], tope (texto «2 de 3»), topeQue, estadoTexto,
 * constancia (la de «No pude marcar mi entrada», #54), falloAdjunto}.
 * Devuelve {texto, cambio}: texto es lo que debe quedar en la columna copias y
 * cambio dice si difiere de env.texto (ya escrito) porque algo no salió.
 */
function avisarSolicitud(cfg, emp, plan, env, d) {
  if (!env.para.length) return { texto: env.texto, cambio: false };
  var que = NOMBRE_SOLICITUD[d.tipo] || d.tipo;
  var senales = (d.senales || []).filter(function (x) { return x; });
  var hora = d.hora ? (d.horaFin ? d.hora + ' a ' + d.horaFin : d.hora) : '';
  // El asunto se ve en la bandeja y en las notificaciones: solo quién y qué
  var asunto = '[Asistencia Grupo Robles] Nueva solicitud de ' + emp.nombre + ': ' + que + ' (' + d.fecha + ')';
  // El motivo de un descanso médico no sale por correo (dato de salud)
  var medico = d.tipo === 'DIA' && String(d.motivo || '').indexOf('[Descanso médico]') === 0;
  // De la constancia del celular (#54) la copia lleva solo de quién es el celular:
  // la ubicación se ve solo en el panel, como el resto de lo de incidencias.
  var celular = String(d.constancia || '').split(' · ')[0];
  var cuerpo = (celular.indexOf('ALERTA') === 0 ? celular + '\n\n' : '') +
    emp.nombre + ' (' + (emp.area || 'sin área') + ') pidió: ' + que + '.\n\n' +
    (senales.length ? 'Señales: ' + senales.join(', ') + '\n' : '') +
    'Fecha: ' + d.fecha + '\n' +
    (hora ? (d.tipo === 'ENTRADA_FALLIDA' ? 'Hora que vale (la del servidor): ' : 'Hora que declara: ') + hora + '\n' : '') +
    'Llegó al servidor: ' + d.llegada + '\n' +
    'Motivo: ' + (medico ? 'descanso médico (el detalle y el certificado se ven solo en el panel)' : textoSeguro(d.motivo)) + '\n' +
    (d.tope ? (d.topeQue ? 'Olvidos de salida: ' : 'Incidencia: ') + d.tope + ' en el periodo\n' : '') +
    (celular ? 'Celular: ' + celular + '\n' : '') +
    (d.falloAdjunto ? 'Certificado: no se pudo guardar la foto (' + d.falloAdjunto + '). Pídesela a la persona.\n' : '') +
    (d.estadoTexto ? '\n' + d.estadoTexto + '\n' : '') +
    '\nApruébalo o recházalo en el panel, pestaña Permisos. La ubicación y la evidencia se ven solo en el panel.' +
    '\n\n—\nCopia automática del control de asistencia (va a ' + env.para.length + ' persona' +
    (env.para.length === 1 ? '' : 's') + ').';
  var mandar = function (lista) {
    var m = { to: lista[0], subject: asunto, body: cuerpo };
    if (lista.length > 1) m.cc = lista.slice(1).join(',');
    MailApp.sendEmail(m);
  };
  var error = function (e) { return String(e && e.message ? e.message : e).slice(0, 120); };
  try {
    mandar(env.para);
    return { texto: env.texto, cambio: false };
  } catch (e) {
    // Una sola dirección que MailApp rechace tumba el envío entero: de a una
    var fallos = env.malos.map(function (x) { return x + ': no es un correo válido'; }), bien = 0;
    if (env.para.length === 1) fallos.push(env.para[0] + ': ' + error(e));
    else env.para.forEach(function (c) {
      try { mandar([c]); bien++; } catch (e2) { fallos.push(c + ': ' + error(e2)); }
    });
    return { texto: textoFallo(fallos, bien ? 'enviado a ' + bien : ''), cambio: true };
  }
}

/* Escribe unas columnas de una solicitud ya guardada (buscada por id). Toma el
   candado un instante; si no lo consigue, no pasa nada: es solo una anotación
   (la copia solo lo usa cuando un envío falló, y entonces queda además la alerta). */
function anotarPermiso(id, campos) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return false; }
  try {
    var h = hoja(HOJA.per, COLS.per);
    var ultima = h.getLastRow();
    if (ultima < 2) return false;
    var cab = h.getRange(1, 1, 1, anchoSeguro(h, 1)).getValues()[0].map(function (x) { return String(x == null ? '' : x).trim(); });
    var cId = cab.indexOf('id');
    if (cId < 0) return false;
    var ids = h.getRange(2, cId + 1, ultima - 1, 1).getValues();
    for (var i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i][0]) !== String(id)) continue;
      for (var k in campos) {
        var c = cab.indexOf(k);
        if (campos.hasOwnProperty(k) && c >= 0) h.getRange(i + 2, c + 1).setValue(celda_(campos[k]));
      }
      return true;
    }
    return false;
  } catch (e) { return false; }
  finally { lock.releaseLock(); }
}

/* ── Marcas por revisar (controlDiferidos y controlCelulares) ── */

/* Desde cuántos minutos de retraso se compara con la hora de llegada: 2 por
   defecto (lo que tarda la cola en reintentar). Si con la hora de llegada el
   estado sería otro (puntual, en tolerancia, tardanza), queda por revisar. Nunca
   más que la tolerancia: un umbral mayor dejaría atrasar el reloj sin revisión. */
function minutosParaRevisar(cfg) {
  var tol = Number(cfg.tolerancia);
  if (isNaN(tol) || tol < 0) tol = 10;
  return Math.min(numeroCfg(cfg, 'diferidoMinRevisar', 2, false), tol);
}

/* Minutos entre la hora del celular (fecha + hora) y la llegada. '' si ilegible. */
function minutosDeRetraso(fecha, hora, t) {
  var f = fechaTexto(fecha), h = String(hora || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{1,2}:\d{2}/.test(h)) return '';
  var dias = Math.round((new Date(t.fecha + 'T12:00:00').getTime() - new Date(f + 'T12:00:00').getTime()) / 86400000);
  var r = dias * 1440 + aMin(t.hora) - aMin(h);
  return isNaN(r) ? '' : Math.max(0, r);
}

var KIOSCO_DIFERIDO_SALIDA = 'salida desde el celular enviada con retraso, cuando tocaba el equipo de recepción';
var KIOSCO_DECLARADA_SALIDA = 'salida declarada después desde el celular, cuando tocaba el equipo de recepción';
var TEXTO_REVISION = {
  CELULAR_NUEVO: 'celular nuevo, pendiente de aprobación',
  DIFERIDO_TARDE: 'enviado con {h} h de retraso, vale la hora del celular',
  DIFERIDO_HORA: 'enviado con {m} min de retraso y con la hora de llegada tendría tardanza',
  DIFERIDO_FUTURO: 'la hora del celular iba adelantada, vale la hora de llegada',
  DIFERIDO_VIEJO: 'llegó con más de 15 días de retraso, vale la hora de llegada',
  DIFERIDO_ILEGIBLE: 'no se pudo leer la hora del celular',
  DIFERIDO_GESTION: 'entrada de una gestión externa enviada sin señal, vale la hora del celular',
  DECLARADO_TARDE: 'salida declarada con {h} h de retraso',
  DECLARADO_VIEJO: 'salida declarada de hace más de 15 días',
  CELULAR_COMPARTIDO: 'ese celular ya marcó hoy por otra persona',
  INCIDENCIA_CASA: 'marcada desde casa con un pedido de emergencia pendiente: se resuelve con ese pedido',
  MOTIVO_FUERA_DE_LISTA: 'motivo fuera de la lista',
  MOTIVO_SIN_DETALLE: '«Otro» sin detalle suficiente',
  MOTIVO_CASA: 'el motivo habla de trabajo desde casa (va con el permiso «Trabajar desde casa»)',
  LLAVE_SIN_ACTIVAR: 'aún no tiene su huella activada y aprobada',
  LLAVE_SIN_FIRMA: 'marcó sin desbloquear con su huella',
  LLAVE_VENCIDA: 'la huella llegó fuera de tiempo',
  LLAVE_PENDIENTE: 'su huella espera aprobación',
  LLAVE_SIN_COMPROBAR: 'no se pudo comprobar la huella (se reintenta sola)',
  LLAVE_INVALIDA: 'la huella no corresponde',
  LLAVE_REVOCADA: 'marcó con una huella que Administración ya retiró',
  KIOSCO_SIN_FOTO: 'el equipo de recepción no pudo tomar la foto',
  KIOSCO_FOTO_FALLO: 'la foto del equipo de recepción no se pudo guardar',
  KIOSCO_FOTO_OSCURA: 'la foto de recepción salió tapada o sin una cara a la vista',
  KIOSCO_DIFERIDO: 'entrada desde el celular enviada con retraso, cuando tocaba el equipo de recepción',
  CAMPO_SIN_LLEGADA: 'día de campo sin «Llegué a la primera visita»',
  CAMPO_LLEGADA_TARDE: 'día de campo: tocó «Llegué» más de una hora después de la primera visita',
  CAMPO_SIN_UBICACION: 'día de campo: entrada sin ubicación',
  CAMPO_LLEGADA_EN_INICIO: 'día de campo: tocó «Llegué» en el mismo lugar donde marcó su entrada',
  CAMPO_HORA_CELULAR: 'día de campo: la hora del celular al tocar «Llegué» no coincide con la del servidor',
  CAMPO_LLEGADA_HUELLA: 'día de campo: «Llegué» sin la huella comprobada',
  CAMPO_ANULADO: 'día de campo rechazado o borrado después de usarlo',
  CAMPO_INICIO_FUERA: 'día de campo: dijo que empezaba en la oficina y marcó su entrada lejos de la sede'
};

function textoRevision(rev, retrasoMin, tipo, origen) {
  var h = String(Math.round((Number(retrasoMin) || 0) / 6) / 10).replace('.', ',');
  return 'Por revisar: ' + rev.map(function (k) {
    // La salida de la cola con kioscoSalida lleva el mismo código; el texto dice «salida»
    return (k === 'KIOSCO_DIFERIDO' && tipo === 'SALIDA' ? (origen === 'DECLARADO' ? KIOSCO_DECLARADA_SALIDA : KIOSCO_DIFERIDO_SALIDA) : TEXTO_REVISION[k] || k).replace('{h}', h).replace('{m}', String(retrasoMin));
  }).join('; ');
}

/* Las últimas filas de Marcajes con su número de fila y su cabecera. */
function marcasRecientes(n) {
  var h = asegurarColumnas(HOJA.mar, COLS.mar);
  var total = h.getLastRow();
  var ancho = anchoSeguro(h, COLS.mar.length);
  var cab = h.getRange(1, 1, 1, ancho).getValues()[0].map(function (x) { return String(x == null ? '' : x).trim(); });
  if (total < 2) return { h: h, cab: cab, filas: [] };
  var desde = Math.max(2, total - n + 1);
  var datos = h.getRange(desde, 1, total - desde + 1, ancho).getValues();
  return { h: h, cab: cab, filas: datos.map(function (d, i) {
    var o = { _fila: desde + i };
    for (var j = 0; j < cab.length; j++) if (cab[j]) o[cab[j]] = d[j];
    return o;
  }) };
}

/* Quita un motivo de revisión a las marcas que cumplan `coincide`. Sin motivos
   pendientes, la marca queda APROBADA. Devuelve cuántas quedaron aprobadas. */
function quitarMotivoRevision(coincide, codigos, nota) {
  if (typeof codigos === 'string') codigos = [codigos];
  var m = marcasRecientes(3000), n = 0;
  var col = function (k) { return m.cab.indexOf(k) + 1; };
  if (!col('revision') || !col('revision_motivo')) return 0;
  m.filas.forEach(function (o) {
    if (String(o.revision) !== 'POR_REVISAR' || !coincide(o)) return;
    var antes = String(o.revision_motivo || '').split(',').filter(function (c) { return c; });
    var quedan = antes.filter(function (c) { return codigos.indexOf(c) < 0; });
    if (quedan.length === antes.length) return;
    m.h.getRange(o._fila, col('revision_motivo')).setValue(quedan.join(','));
    m.h.getRange(o._fila, col('motivo')).setValue(celda_(String(o.motivo || '') + ' · ' + nota + ' el ' + ahoraISO().fecha));
    if (!quedan.length) { m.h.getRange(o._fila, col('revision')).setValue('APROBADA'); n++; }
  });
  return n;
}

/**
 * Resuelve marcas POR_REVISAR de un toque (Administración, nunca las propias).
 *   APROBADA  → quedan como están, con quién y cuándo en el motivo.
 *   RECHAZADA → solo las de hora (DIFERIDO_*) que llegaron el MISMO día: la hora
 *               pasa a ser la de llegada y se vuelve a medir. Las demás (llegaron
 *               otro día, o son de celular nuevo) no tienen una hora mejor que
 *               poner: si no valen se borran desde Corregir, y eso deja rastro.
 */
function revisarMarcas(p) {
  olvidar();
  var ids = p.ids ? (typeof p.ids === 'string' ? JSON.parse(p.ids) : p.ids) : (p.id ? [String(p.id)] : []);
  ids = ids.map(String);
  var decision = String(p.decision || '').toUpperCase();
  if (!ids.length) return { ok: false, error: 'Indica qué marcas revisar.' };
  if (decision !== 'APROBADA' && decision !== 'RECHAZADA') return { ok: false, error: 'La decisión debe ser APROBADA o RECHAZADA.' };
  var x = quienPide(p);
  if (!x || !x.empId) return { ok: false, motivo: 'no_autorizado', error: MSG_SIN_VINCULO };
  var firma = firmaDe(x);
  var emps = leerPersonal(), cfg = leerConfig(), prog = leerProgramacion();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var m = marcasRecientes(3000);
    var col = function (k) { return m.cab.indexOf(k) + 1; };
    if (!col('revision')) return { ok: true, revisadas: 0, noAplica: [], propias: 0 };
    var hechas = 0, noAplica = [], propias = 0, deCasa = 0;
    m.filas.forEach(function (o) {
      if (ids.indexOf(String(o.id)) < 0 || String(o.revision) !== 'POR_REVISAR') return;
      if (mismaPersona(x, { id: String(o.emp_id), nombre: String(o.nombre || '') })) { propias++; return; }
      // Etapa 6: las de casa por emergencia se resuelven en su pedido (una sola puerta)
      // (si el pedido ya no está pendiente, porque lo resolvieron o lo borraron antes de que la
      // marca llegara, o no la tiene anotada, se revisan aquí como cualquiera)
      if (String(o.revision_motivo || '').split(',').indexOf('INCIDENCIA_CASA') >= 0 && pedidoDeLaMarca_(o)) {
        noAplica.push(String(o.id)); deCasa++; return;
      }
      var nota, quedanCampo = [];
      if (decision === 'RECHAZADA') {
        var cods = String(o.revision_motivo || '').split(',').filter(function (c) { return c; });
        // Los del día de campo no son de hora: se corrige la hora y la marca sigue POR_REVISAR con ellos (apagado no existen)
        quedanCampo = cods.filter(function (c) { return c.indexOf('CAMPO_') === 0; });
        var llegada = new Date(o.ts_servidor);
        var fecha = fechaTexto(o.fecha);
        // (un código del día de campo al lado no lo impide: la hora se corrige igual y el código queda anotado)
        var deHora = cods.length && cods.some(function (c) { return c.indexOf('DIFERIDO_') === 0; }) &&
                     cods.every(function (c) { return c.indexOf('DIFERIDO_') === 0 || c.indexOf('CAMPO_') === 0; });
        if (!deHora || isNaN(llegada.getTime()) || Utilities.formatDate(llegada, TZ, 'yyyy-MM-dd') !== fecha) {
          noAplica.push(String(o.id)); return;
        }
        var horaLlegada = Utilities.formatDate(llegada, TZ, 'HH:mm');
        var emp = null;
        for (var k = 0; k < emps.length; k++) if (emps[k].id === String(o.emp_id)) emp = emps[k];
        if (emp) {
          var ev = String(o.tipo) === 'SALIDA' ? evaluarSalida(emp, fecha, horaLlegada, cfg, prog)
                                               : evaluarEntrada(emp, fecha, horaLlegada, cfg, prog);
          m.h.getRange(o._fila, col('hora')).setValue("'" + horaLlegada);
          m.h.getRange(o._fila, col('estado')).setValue(ev.estado);
          m.h.getRange(o._fila, col('tardanza')).setValue(ev.tardanza || 0);
          m.h.getRange(o._fila, col('anticipada')).setValue(ev.anticipada || 0);
        }
        nota = 'rechazada (vale la hora de llegada; el celular decía ' + horaTexto(o.hora) + ')' +
               (quedanCampo.length ? '; sigue por revisar por el día de campo' : '');
      } else {
        nota = 'aprobada';
      }
      if (quedanCampo.length) m.h.getRange(o._fila, col('revision_motivo')).setValue(quedanCampo.join(','));
      else m.h.getRange(o._fila, col('revision')).setValue(decision);
      m.h.getRange(o._fila, col('motivo')).setValue(celda_(String(o.motivo || '') + ' · ' + nota + ' por ' + firma + ' el ' + ahoraISO().fecha));
      hechas++;
    });
    var otras = noAplica.length - deCasa;
    return { ok: true, revisadas: hechas, noAplica: noAplica, propias: propias,
             aviso: (otras ? otras + ' no tienen una hora mejor que poner (llegaron otro día o son de un celular nuevo). Si no valen, bórralas desde Corregir.' : '') +
                    (deCasa ? (otras ? ' ' : '') + deCasa + ' se resuelven en su pedido de trabajo desde casa (Permisos).' : '') };
  } finally { lock.releaseLock(); }
}

/**
 * Para Gerencia: las marcas que no hizo la persona en el momento (MANUAL,
 * CORREGIDO, DECLARADO y, desde el 39, PERMISO: las escritas al aprobar un
 * permiso, que el panel separa de las cargadas a mano; su autor es quien aprobó)
 * y las que quedaron por revisar, con su autor, más las
 * borradas (rastro en Alertas). Sirve también para la historia de antes de v27:
 *   autorregistro → quien la cargó es la misma persona (por usuario o por nombre)
 *   sinAutor      → no dice quién la cargó
 *   homeOffice    → el motivo habla de trabajo desde casa (ya no se admite a mano)
 */
function reporteManuales(p, amb) {
  var r = reporte(p, amb);
  var porUsuario = {};
  leerUsuarios().forEach(function (u) { porUsuario[u.usuario] = u; });
  var out = r.marcajes.filter(function (m) { return (m.origen !== 'APP' && m.origen !== 'KIOSCO') || !!m.revision; }).map(function (m) {
    var emp = { id: m.empId, nombre: m.nombre };
    var autor = m.autorUsuario ? porUsuario[m.autorUsuario] : null;
    // 39: la de un permiso aprobado (origen PERMISO) se juzga como el origen que tenía hasta el 38: mismas señales
    var antes = origenAntes_(m.origen, m.motivo);
    m.sinAutor = (antes === 'MANUAL' || antes === 'CORREGIDO') && !m.registradoPor && !m.autorUsuario;
    m.autorregistro = autor ? mismaPersona(autor, emp)
                            : (!!m.registradoPor && mismaPersona({ nombre: m.registradoPor.replace(/\s*\([^)]*\)\s*$/, '') }, emp));
    var cod = (antes === 'MANUAL') ? codigoDeMotivo(m.motivo) : null;
    m.motivoCodigo = cod ? cod.codigo : '';
    m.homeOffice = antes === 'MANUAL' && RE_CASA.test(sinTildes(m.motivo));
    return m;
  });
  var resumen = {};
  out.forEach(function (m) {
    if (m.origen === 'APP' || m.origen === 'KIOSCO') return;
    var k = m.autorUsuario || m.registradoPor || '(sin autor)';
    var x = resumen[k] = resumen[k] || { autor: k, total: 0, autorregistros: 0, homeOffice: 0 };
    x.total++;
    if (m.autorregistro) x.autorregistros++;
    if (m.homeOffice) x.homeOffice++;
  });
  var desde = p.desde || '0000-01-01', hasta = p.hasta || '9999-12-31';
  var borradas = amb ? [] : leerAlertas(100000).filter(function (a) {
    return a.tipo === 'MARCAS BORRADAS' && a.fecha >= desde && a.fecha <= hasta;
  });
  return { ok: true, marcajes: out, total: out.length,
           porAutor: Object.keys(resumen).map(function (k) { return resumen[k]; }),
           porRevisar: out.filter(function (m) { return m.revision === 'POR_REVISAR'; }).length,
           borradas: borradas };
}

/* ══════════════════════════════════════════════════════════════
   REGLAS DE NEGOCIO — espejo exacto de las del cliente
   ══════════════════════════════════════════════════════════════ */

function buscarEmp(emps, txt) {
  var v = String(txt || '').trim();
  if (!v) return null;
  var d = soloDigitos(v);
  var i;
  if (d.length >= 7 && d.length <= 9) {
    for (i = 0; i < emps.length; i++) if (emps[i].dni && emps[i].dni === d) return emps[i];
  }
  for (i = 0; i < emps.length; i++) if (emps[i].id === v) return emps[i];
  if (d.length >= 8) {
    for (i = 0; i < emps.length; i++) if (emps[i].tel && emps[i].tel === d) return emps[i];
  }
  var mail = v.toLowerCase();
  if (mail.indexOf('@') > 0) {
    for (i = 0; i < emps.length; i++) if (emps[i].email && emps[i].email === mail) return emps[i];
  }
  return null;
}

function esFeriado(cfg, fechaISO) {
  for (var i = 0; i < (cfg.feriados || []).length; i++) {
    if (cfg.feriados[i].fecha === fechaISO) return cfg.feriados[i];
  }
  return null;
}

function turnoDe(cfg, id) {
  for (var i = 0; i < cfg.turnos.length; i++) if (cfg.turnos[i].id === id) return cfg.turnos[i];
  return cfg.turnos[0];
}

function enCalendario(cfg, clave, fechaISO) {
  var lista = (cfg && cfg[clave]) || [];
  return lista.indexOf(fechaISO) >= 0;
}

function horarioDe(emp, fechaISO, cfg, prog) {
  // Un horario asignado a mano manda sobre todo lo demás, incluidos feriados y
  // domingos: si administración programó a alguien ese día, es porque trabaja.
  if (prog) {
    // Un borrador no cambia la jornada de nadie: mientras la jefa lo esté armando,
    // esa persona sigue con su turno normal. Solo lo publicado manda.
    var j = jornadaProgramada(prog, emp.id, fechaISO);
    if (j) return { in: j.in, out: j.out, programado: j.tramos[0], tramos: j.tramos };
  }
  if (esFeriado(cfg, fechaISO)) return null;
  var d = new Date(fechaISO + 'T12:00:00').getDay();
  // Horario propio de la persona (columna "dias" de Personal): manda sobre su turno
  var propios = diasValidos(emp.dias);
  if (propios) {
    var v = propios[d];
    return (v && v.in && v.out) ? { in: v.in, out: v.out } : null;
  }
  var t = turnoDe(cfg, emp.turno);
  // El servidor consultaba solo el turno y se saltaba el calendario: daba por
  // laborable cualquier sábado del turno, marcara o no la empresa ese día concreto.
  // Eso hacía que el estado de un marcaje se calculara distinto aquí y en el panel.
  if (d === 0) return (enCalendario(cfg, 'domingosTrabajados', fechaISO) && siNo(t.trabajaDom))
                      ? { in: t.domEntrada || '10:00', out: t.domSalida || '14:00' } : null;
  if (d === 6) return (enCalendario(cfg, 'sabadosTrabajados', fechaISO) && siNo(t.trabajaSab))
                      ? { in: t.sabEntrada, out: t.sabSalida } : null;
  return { in: t.entrada, out: t.salida };
}

function evaluarEntrada(emp, fechaISO, hora, cfg, prog) {
  var m = aMin(hora);
  // Turno de madrugada marcado la noche anterior (23:58 para el de las 00:00):
  // llegó 2 minutos antes, no 1.438 tarde.
  if (esEntradaNocturna(emp, fechaISO, hora, cfg, prog)) {
    var hs = horarioDe(emp, diaDespues(fechaISO, 1), cfg, prog);
    return clasificarEntrada(m - 1440 - aMin(hs.in), cfg);
  }
  var h = horarioDe(emp, fechaISO, cfg, prog);
  if (!h) return { estado: 'FUERA DE HORARIO', tardanza: 0 };
  return clasificarEntrada(m - aMin(inicioParaEntrada(h, m)), cfg);
}

/* Con varios tramos en el día (de 6 a 9 y de 19 a 23:59) la entrada se mide
   contra el primer tramo que todavía no terminó: 18:57 para el de las 19:00 es
   puntual, no 777 minutos tarde por el de las 6. */
function inicioParaEntrada(h, m) {
  if (!h.tramos || h.tramos.length < 2) return h.in;
  for (var i = 0; i < h.tramos.length; i++) {
    if (aMin(h.tramos[i].salida) > m) return h.tramos[i].entrada;
  }
  return h.tramos[h.tramos.length - 1].entrada;
}

/* Con la jornada partida, cada salida se mide contra el fin de SU tramo: el
   último que ya empezó a esa hora. Salir a las 9:08 del tramo de 6 a 9 es una
   salida completa, no una anticipada de 14 horas contra el fin del día. */
function finParaSalida(h, m) {
  if (!h.tramos || h.tramos.length < 2) return h.out;
  var orden = h.tramos.slice().sort(function (a, b) { return aMin(a.entrada) - aMin(b.entrada); });
  var t = orden[0];
  for (var i = 0; i < orden.length; i++) if (aMin(orden[i].entrada) <= m) t = orden[i];
  return t.salida;
}

/* ¿Es una entrada de la noche (desde las 21:00) para un turno que empieza entre
   las 00:00 y las 02:00 del día siguiente? */
function esEntradaNocturna(emp, fechaISO, hora, cfg, prog) {
  if (aMin(hora) < 21 * 60) return false;
  var hs = horarioDe(emp, diaDespues(fechaISO, 1), cfg, prog);
  return !!(hs && aMin(hs.in) <= 120);
}

/* Texto fijo del motivo de una salida que cerró el tramo de anoche: sirve también
   para reconocerla si la persona vuelve a tocar el botón. */
var CIERRE_NOCHE = 'cierra el tramo de la noche anterior';

/* ¿Esta salida (fecha y hora en que se marca) cierra un tramo que quedó abierto
   anoche? Devuelve {fecha: ayer} si sí; {yaCerrado: fila} si dentro de la misma
   ventana anoche ya terminó en una salida (la cerró este mismo arreglo, una
   corrección aprobada o una salida a las 23:5x): es la misma salida que llega otra
   vez, por un segundo toque o desde la cola; null en cualquier otro caso. Condiciones:
     - hoy no hay ninguna entrada suya anterior a esta salida, ni marcada ni
       registrada por permiso;
     - el horario de ayer no cruza la medianoche (ese turno sigue como en la 27);
     - lo último de ayer, por hora, es una entrada (o la salida que ya la cerró);
     - esa entrada no es la que abre un turno de madrugada de hoy (ese caso ya
       funciona y la salida va con la fecha de hoy);
     - no pasó el margen de cierre (cierreMargenMin) desde el fin de su horario de
       ayer; sin horario ayer, se cuenta desde la medianoche. */
/* El motivo que se escribe en la fila. El texto del cierre no se pierde aunque el
   celular mande su propio motivo (la salida de anoche que sale de la cola ya lo
   trae armado con la hora real): sin él, un segundo toque no se reconocería. Y un
   motivo que diga que cierra la noche anterior solo se acepta si de verdad la cerró. */
function motivoDeFila(delCelular, motivoCierre, diferido) {
  var traeCierre = delCelular.indexOf(CIERRE_NOCHE) >= 0;
  if (traeCierre && motivoCierre) return delCelular;
  if (traeCierre) delCelular = '';
  var propio = delCelular || (diferido ? 'Enviado con retraso: el celular no tenía conexión al marcar' : '');
  return [motivoCierre, propio].filter(function (x) { return x; }).join('. ');
}

/* ¿El horario (o alguno de sus tramos programados) empieza un día y termina el
   siguiente? Entrada posterior a la salida: 22:00 a 06:00. */
function cruzaMedianoche(h) {
  if (!h) return false;
  if (h.in && h.out && aMin(h.in) > aMin(h.out)) return true;
  return (h.tramos || []).some(function (t) {
    return t && t.entrada && t.salida && aMin(t.entrada) > aMin(t.salida);
  });
}

/* ¿Hoy tiene una llegada registrada por permiso, no rechazada, de esta hora o antes?
   Sin hora en el permiso, cuenta igual. */
function llegadaPorPermisoHoy(emp, fecha, hora) {
  return leerPermisos().some(function (x) {
    return String(x.empId) === emp.id && esLlegadaPorPermiso(x) &&
           x.fecha === fecha && x.estado !== 'RECHAZADO' && (!x.hora || aMin(x.hora) <= aMin(hora));
  });
}

function tramoNocturnoAbierto(emp, fecha, hora, todos, cfg, prog) {
  var ayer = diaDespues(fecha, -1), deAyer = [];
  for (var i = 0; i < todos.length; i++) {
    var m = todos[i];
    if (String(m.emp_id) !== emp.id) continue;
    var f = fechaTexto(m.fecha);
    // Una entrada de hoy anterior a esta salida: la salida es de hoy. Una posterior
    // (el tramo de la mañana) no cuenta: pasa con la salida de las 00:02 que el
    // celular guardó sin conexión y recién envía a media mañana.
    if (f === fecha && String(m.tipo) === 'ENTRADA' && aMin(horaTexto(m.hora)) <= aMin(hora)) return null;
    if (f === ayer) deAyer.push({ m: m, i: i });
  }
  if (!deAyer.length) return null;
  deAyer.sort(function (a, b) { return aMin(horaTexto(a.m.hora)) - aMin(horaTexto(b.m.hora)) || a.i - b.i; });
  var ult = deAyer[deAyer.length - 1].m;

  var h = horarioDe(emp, ayer, cfg, prog);
  // Horario de ayer que cruza la medianoche (22:00 a 06:00, por turno, por días
  // propios o por un tramo programado): ese turno ya funcionaba en la 27 y la salida
  // de esta mañana es de HOY. El tramo nocturno es solo para los horarios que
  // terminan el mismo día (hasta las 23:59, o de 14:00 a 23:00 con salida a las 00:40).
  if (cruzaMedianoche(h)) return null;
  var fin = (h && h.out) ? aMin(h.out) : 1440;
  var margen = (cfg.cierreMargenMin === '' || cfg.cierreMargenMin === null ||
                cfg.cierreMargenMin === undefined || isNaN(Number(cfg.cierreMargenMin)))
               ? 120 : Number(cfg.cierreMargenMin);
  margen = Math.max(0, Math.min(margen, 360));
  if (1440 + aMin(hora) > fin + margen) return null;

  // Una llegada de hoy registrada por permiso («No pude marcar» u «Olvidé marcar mi
  // entrada», pendiente o aprobada) vale como la entrada de hoy: la salida es de hoy,
  // ni se lleva a anoche ni se toma por la salida de anoche repetida.
  if (llegadaPorPermisoHoy(emp, fecha, hora)) return null;

  // Sin esto, la salida de las 00:02 que llega de la cola a media mañana caía en
  // hoy, antes de la entrada de la mañana, si anoche ya se había corregido.
  if (String(ult.tipo) === 'SALIDA') return { yaCerrado: ult };
  if (String(ult.tipo) !== 'ENTRADA') return null;
  if (esEntradaNocturna(emp, ayer, horaTexto(ult.hora), cfg, prog)) return null;
  return { fecha: ayer };
}

function clasificarEntrada(diff, cfg) {
  if (diff <= 0)                 return { estado: 'PUNTUAL',        tardanza: 0 };
  if (diff <= cfg.tolerancia)    return { estado: 'EN TOLERANCIA',  tardanza: 0 };
  if (diff <= cfg.umbralGrave)   return { estado: 'TARDANZA',       tardanza: diff };
  return                                { estado: 'TARDANZA GRAVE', tardanza: diff };
}

/* Siete casillas (0 = domingo … 6 = sábado) con {in, out} o null; si no llega eso, null. */
function diasValidos(v) {
  if (!v) return null;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return null; } }
  if (Object.prototype.toString.call(v) !== '[object Array]' || v.length !== 7) return null;
  return v.map(function (x) {
    return (x && x.in && x.out) ? { in: horaTexto(x.in), out: horaTexto(x.out) } : null;
  });
}

function siNo(v) { return v === true || v === 1 || v === '1' || v === 'true' || v === 'SI'; }

function diaDespues(fechaISO, dias) {
  var d = new Date(new Date(fechaISO + 'T12:00:00').getTime() + dias * 86400000);
  return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

/* ── Sedes ─────────────────────────────────────────────────────────────── */

function listaSedesExtra(v) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = []; } }
  return (v || []).filter(function (s) {
    return s && s.id && s.lat !== null && s.lat !== '' && !isNaN(Number(s.lat)) &&
           s.lng !== null && s.lng !== '' && !isNaN(Number(s.lng));
  }).map(function (s) {
    return { id: String(s.id), nombre: String(s.nombre || 'Sede'), lat: Number(s.lat),
             lng: Number(s.lng), radio: Number(s.radio) || 300 };
  });
}

/* Las sedes donde puede marcar esa persona. Columna "sede" de Personal:
   vacía o PRINCIPAL = oficina, TODAS = cualquiera, o el id de una sede. */
function sedesDe(emp, cfg) {
  var todas = [{ id: 'PRINCIPAL', nombre: String(cfg.nombreSedePrincipal || 'la oficina'),
                 lat: Number(cfg.lat), lng: Number(cfg.lng), radio: Number(cfg.radio) || 150 }]
              .concat(listaSedesExtra(cfg.sedesExtra));
  var s = String(emp.sede || '');
  if (!s || s === 'PRINCIPAL') return [todas[0]];
  if (s === 'TODAS') return todas;
  var una = todas.filter(function (x) { return x.id === s; });
  return una.length ? una : [todas[0]];
}

/* La sede más cercana de las suyas: {sede, sedeNombre, dist, dentro}. */
function ubicacionEnSedes(emp, cfg, lat, lng) {
  if (lat === undefined || lat === '' || lat === null || lng === undefined || lng === '' || lng === null ||
      isNaN(Number(lat)) || isNaN(Number(lng)) || !cfg.lat) {
    return { sede: '', sedeNombre: '', dist: null, dentro: false };
  }
  var mejor = null;
  sedesDe(emp, cfg).forEach(function (x) {
    var d = Math.round(haversine(Number(lat), Number(lng), x.lat, x.lng));
    if (!mejor || d < mejor.dist) mejor = { sede: x.id, sedeNombre: x.nombre, dist: d, dentro: d <= x.radio };
  });
  return mejor;
}

function evaluarSalida(emp, fechaISO, hora, cfg, prog) {
  var h = horarioDe(emp, fechaISO, cfg, prog);
  if (!h) return { estado: '—', anticipada: 0 };
  var diff = aMin(finParaSalida(h, aMin(hora))) - aMin(hora);
  if (diff <= 0) return { estado: 'COMPLETA', anticipada: 0 };
  return { estado: 'SALIDA ANTICIPADA', anticipada: diff };
}

/* ══════════════════════════════════════════════════════════════
   UTILIDADES
   ══════════════════════════════════════════════════════════════ */

function ahoraISO() {
  var d = new Date();
  return {
    fecha: Utilities.formatDate(d, TZ, 'yyyy-MM-dd'),
    hora:  Utilities.formatDate(d, TZ, 'HH:mm')
  };
}

function fechaTexto(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v).replace(/^'/, '').slice(0, 10);
}

function horaTexto(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'HH:mm');
  var s = String(v);
  return s.length >= 5 ? s.slice(0, 5) : s;
}

function soloDigitos(v) { return String(v == null ? '' : v).replace(/\D/g, ''); }

function aMin(hm) {
  var p = String(hm || '').split(':');
  return (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0);
}

function haversine(la1, lo1, la2, lo2) {
  var R = 6371000, r = Math.PI / 180;
  var dLa = (la2 - la1) * r, dLo = (lo2 - lo1) * r;
  var a = Math.sin(dLa / 2) * Math.sin(dLa / 2) +
          Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function mezclar(a, b) {
  var o = {}, k;
  for (k in a) if (a.hasOwnProperty(k)) o[k] = a[k];
  for (k in b) if (b.hasOwnProperty(k)) o[k] = b[k];
  return o;
}

/* ══════════════════════════════════════════════════════════════
   PRUEBA MANUAL — ejecútala desde el editor para verificar que todo responde
   ══════════════════════════════════════════════════════════════ */

function probar() {
  Logger.log('ping     → ' + JSON.stringify(enrutar({ accion: 'ping' })));
  Logger.log('arranque → ' + JSON.stringify(enrutar({ accion: 'arranque' })).slice(0, 400));
  Logger.log('reporte  → ' + JSON.stringify(enrutar({ accion: 'reporte' })).slice(0, 400));
}

/* ══════════════════════════════════════════════════════════════
   RESUMEN SEMANAL
   Lo pide n8n cada lunes (con la clave de solo vista) y lo reparte por correo
   o WhatsApp. Se calcula aquí, con las mismas reglas que el panel —mismo horario,
   mismos permisos, mismas ausencias—, para que el número del correo y el de la
   pestaña Reportes sean el mismo. Sin fechas, toma la semana pasada (lunes a
   domingo) y la compara con la anterior.
   ══════════════════════════════════════════════════════════════ */
function resumenSemana(p) {
  var cfg = leerConfig(), prog = leerProgramacion();
  var hoy = ahoraISO().fecha;
  var desde = fechaTexto(p.desde || ''), hasta = fechaTexto(p.hasta || '');
  var dow = (new Date(hoy + 'T12:00:00').getDay() + 6) % 7;          // 0 = lunes
  var lunesEsta = diaDespues(hoy, -dow);
  if (!desde || !hasta) { desde = diaDespues(lunesEsta, -7); hasta = diaDespues(lunesEsta, -1); }
  if (hasta >= hoy) hasta = diaDespues(hoy, -1);                     // hoy todavía no cerró
  var largo = Math.round((new Date(hasta + 'T12:00:00') - new Date(desde + 'T12:00:00')) / 86400000) + 1;
  var antDesde = diaDespues(desde, -largo), antHasta = diaDespues(desde, -1);

  var emps = leerPersonal().filter(function (e) {
    return e.activo && String(e.modalidad || '') !== 'EXENTO';
  });
  var porDia = {};
  filasDesde(HOJA.mar, COLS.mar, diaDespues(antDesde, -1)).map(filaAObjeto).forEach(function (m) {
    var k = m.empId + '|' + m.fecha;
    (porDia[k] = porDia[k] || []).push(m);
  });
  var permisos = leerPermisos(), aprob = {}, llegada = {}, pendientes = [];
  permisos.forEach(function (x) {
    if (x.estado === 'APROBADO') aprob[x.empId + '|' + x.fecha + '|' + x.tipo] = x;
    if (esLlegadaPorPermiso(x) && x.estado !== 'RECHAZADO' &&
        (!x.requierePrevia || x.estado === 'APROBADO')) llegada[x.empId + '|' + x.fecha] = x;
    if (x.estado === 'PENDIENTE') pendientes.push(x);
  });
  var aus = leerAusencias();
  var ausDe = function (id, f) {
    for (var i = 0; i < aus.length; i++) if (aus[i].empId === id && aus[i].desde <= f && aus[i].hasta >= f) return aus[i];
    return null;
  };

  var jornada = function (emp, f) { return jornadaResumen(emp, f, porDia, cfg, prog); };

  var acumular = function (d1, d2) {
    var tot = { programados: 0, asistidos: 0, faltas: 0, justificadas: 0, tardanzas: 0, minutos: 0,
                puntuales: 0, olvidos: 0, trabajados: 0, diasConJornada: 0 };
    var personas = emps.map(function (emp) {
      var a = { id: emp.id, nombre: emp.nombre, area: emp.area, programados: 0, asistidos: 0, faltas: 0,
                justificadas: 0, tardanzas: 0, minutos: 0, puntuales: 0, olvidos: 0, trabajados: 0,
                diasConJornada: 0, diasFalta: [] };
      for (var f = d1; f <= d2; f = diaDespues(f, 1)) {
        var hor = horarioDe(emp, f, cfg, prog);
        if (!hor) continue;                                           // no laborable o feriado
        var j = jornada(emp, f);
        if (cfg.inicioOperacion && f < fechaTexto(cfg.inicioOperacion) && !j.entrada) continue;
        if (aprob[emp.id + '|' + f + '|DIA'] && !j.entrada) { a.justificadas++; continue; }
        var au = ausDe(emp.id, f);
        if (au && !j.entrada) {
          if (au.tipo === 'COMISION') { a.programados++; a.asistidos++; } else a.justificadas++;
          continue;
        }
        a.programados++;
        if (!j.entrada) {
          if (llegada[emp.id + '|' + f]) { a.asistidos++; a.puntuales++; continue; }
          a.faltas++; a.diasFalta.push(f); continue;
        }
        a.asistidos++;
        var ev = evaluarEntrada(emp, j.entrada.fecha, j.entrada.hora, cfg, prog);
        var tard = ev.tardanza > 0 && !aprob[emp.id + '|' + f + '|TARDANZA'] ? ev.tardanza : 0;
        if (tard > 0) { a.tardanzas++; a.minutos += tard; } else a.puntuales++;
        if (!j.salida || j.salida.origen === 'DECLARADO' || aprob[emp.id + '|' + f + '|SALIDA_OLVIDO']) a.olvidos++;
        // Como el panel: cuentan los tramos cerrados, aunque el último del día quedara sin salida
        if (j.min > 0) { a.trabajados += j.min; a.diasConJornada++; }
      }
      for (var k in tot) tot[k] += a[k];
      return a;
    });
    return { tot: tot, personas: personas };
  };
  var pct = function (n, d) { return d ? Math.round(1000 * n / d) / 10 : null; };
  var indicadores = function (t) {
    return { asistencia: pct(t.asistidos, t.programados),
             puntualidad: pct(t.puntuales, t.puntuales + t.tardanzas),
             faltas: t.faltas, tardanzas: t.tardanzas, minutosTardanza: t.minutos,
             olvidosSalida: t.olvidos, justificadas: t.justificadas,
             horasPromedio: t.diasConJornada ? Math.round(t.trabajados / t.diasConJornada / 6) / 10 : null };
  };

  var actual = acumular(desde, hasta), anterior = acumular(antDesde, antHasta);
  var areas = {};
  actual.personas.forEach(function (x) {
    var g = areas[x.area] = areas[x.area] || { area: x.area, programados: 0, asistidos: 0, puntuales: 0, tardanzas: 0 };
    g.programados += x.programados; g.asistidos += x.asistidos; g.puntuales += x.puntuales; g.tardanzas += x.tardanzas;
  });
  var listaAreas = Object.keys(areas).sort().map(function (k) {
    var g = areas[k];
    return { area: k, asistencia: pct(g.asistidos, g.programados), puntualidad: pct(g.puntuales, g.puntuales + g.tardanzas) };
  }).filter(function (g) { return g.asistencia !== null; });
  var conDias = actual.personas.filter(function (x) { return x.programados > 0; });
  var perfectos = conDias.filter(function (x) { return x.asistidos >= 3 && x.faltas === 0 && x.tardanzas === 0; })
                         .map(function (x) { return x.nombre; });
  var tardes = conDias.filter(function (x) { return x.minutos > 0; })
                      .sort(function (a, b) { return b.minutos - a.minutos; }).slice(0, 5)
                      .map(function (x) { return { nombre: x.nombre, tardanzas: x.tardanzas, minutos: x.minutos }; });
  var faltan = conDias.filter(function (x) { return x.faltas > 0; })
                      .sort(function (a, b) { return b.faltas - a.faltas; })
                      .map(function (x) { return { nombre: x.nombre, faltas: x.faltas, dias: x.diasFalta }; });
  var olvidadizos = conDias.filter(function (x) { return x.olvidos >= 2; })
                           .sort(function (a, b) { return b.olvidos - a.olvidos; })
                           .map(function (x) { return { nombre: x.nombre, olvidos: x.olvidos }; });

  // ¿Está programada la semana que empieza? Quien tuvo tramos la semana pasada y
  // no tiene ninguno en esta, probablemente quedó sin programar.
  var tenia = {}, tiene = {};
  prog.forEach(function (x) {
    if (x.estado === 'BORRADOR') return;
    if (x.fecha >= diaDespues(lunesEsta, -7) && x.fecha < lunesEsta) tenia[x.empId] = x.nombre || x.empId;
    if (x.fecha >= lunesEsta && x.fecha <= diaDespues(lunesEsta, 6)) tiene[x.empId] = true;
  });
  var sinProgramar = Object.keys(tenia).filter(function (id) {
    return !tiene[id] && emps.some(function (e) { return e.id === id; });
  }).map(function (id) { return tenia[id]; });
  var nombreDe = {}; emps.forEach(function (e) { nombreDe[e.id] = e.nombre; });
  var pend = pendientes.filter(function (x) { return nombreDe[x.empId]; }).map(function (x) {
    return { nombre: x.nombre || nombreDe[x.empId], tipo: NOMBRE_PERMISO[x.tipo] || x.tipo, fecha: x.fecha };
  });

  var r = { ok: true, periodo: { desde: desde, hasta: hasta }, anterior: { desde: antDesde, hasta: antHasta },
            indicadores: indicadores(actual.tot), indicadoresAnterior: indicadores(anterior.tot),
            areas: listaAreas, puntualesPerfectos: perfectos, masTardanzas: tardes, faltas: faltan,
            olvidosSalida: olvidadizos, permisosPendientes: pend, semanaSinProgramar: sinProgramar,
            personas: actual.personas, para: destinatariosResumen(cfg) };
  r.texto = textoResumenSemana(r, cfg);
  r.html = htmlResumenSemana(r, cfg);
  r.asunto = 'Resumen semanal de asistencia · ' + fechaCortaSrv(desde) + ' al ' + fechaCortaSrv(hasta);
  return r;
}

/* La jornada de un día, como la arma el panel: la entrada de la noche anterior
   que abre un turno de madrugada es de este día; la de esta noche, del siguiente.
   porDia agrupa los marcajes por 'empId|fecha'. */
function jornadaResumen(emp, f, porDia, cfg, prog) {
  var ms = (porDia[emp.id + '|' + f] || []).filter(function (m) {
    return !(m.tipo === 'ENTRADA' && esEntradaNocturna(emp, f, m.hora, cfg, prog));
  }).sort(function (a, b) { return aMin(a.hora) - aMin(b.hora) || a.ts - b.ts; });
  var pares = [], previa = null;
  if (!ms.some(function (m) { return m.tipo === 'ENTRADA'; })) {
    var ayer = diaDespues(f, -1);
    (porDia[emp.id + '|' + ayer] || []).forEach(function (m) {
      if (m.tipo === 'ENTRADA' && esEntradaNocturna(emp, ayer, m.hora, cfg, prog)) previa = m;
    });
    if (previa) pares.push({ entrada: previa, salida: null, ini: aMin(previa.hora) - 1440 });
  }
  ms.forEach(function (m) {
    var u = pares[pares.length - 1];
    if (m.tipo === 'ENTRADA') { if (!u || u.salida) pares.push({ entrada: m, salida: null, ini: aMin(m.hora) }); }
    else if (u) u.salida = m;
    else pares.push({ entrada: null, salida: m, ini: null });
  });
  var ent = null;
  for (var i = 0; i < pares.length; i++) if (pares[i].entrada) { ent = pares[i]; break; }
  var ult = pares[pares.length - 1];
  var min = 0, hueco = 0, finPrevio = null;
  pares.forEach(function (x) {
    if (!(x.entrada && x.salida)) return;
    if (finPrevio !== null) hueco = Math.max(hueco, x.ini - finPrevio);
    min += Math.max(0, aMin(x.salida.hora) - x.ini);
    finPrevio = aMin(x.salida.hora);
  });
  var refri = refrigerioDe(min, hueco, cfg);
  return { entrada: ent ? ent.entrada : null, salida: ult ? ult.salida : null, min: min - refri, bruto: min, refrigerio: refri };
}

/* El refrigerio no es trabajo: en una jornada continua de más de
   refrigerioDesdeMin (6 h) se descuentan refrigerioMin (60) minutos. Si la
   persona marcó salida y regreso para almorzar (un hueco de 30 min o más), ese
   tiempo ya quedó fuera y no se descuenta otra vez. Igual que el panel. */
function refrigerioDe(bruto, huecoMax, cfg) {
  var ref = (cfg.refrigerioMin === undefined || cfg.refrigerioMin === '' || cfg.refrigerioMin === null) ? 60 : (Number(cfg.refrigerioMin) || 0);
  var desde = (cfg.refrigerioDesdeMin === undefined || cfg.refrigerioDesdeMin === '' || cfg.refrigerioDesdeMin === null) ? 360 : (Number(cfg.refrigerioDesdeMin) || 0);
  if (!ref || bruto <= desde || huecoMax >= 30) return 0;
  return Math.min(ref, bruto);
}

/* ══════════════════════════════════════════════════════════════
   RESUMEN DEL DÍA
   El mismo resumen que el panel arma con el botón «Resumen del día» (cuántos
   vinieron, quién falta, quién llegó tarde, qué queda pendiente), calculado aquí
   para que n8n lo mande solo por WhatsApp a mediodía, sin que nadie abra el
   panel. Lo pide con  accion=resumen&tipo=dia  y la clave de solo vista.
   ══════════════════════════════════════════════════════════════ */
var NOMBRE_AUSENCIA = { COMISION: 'comisión de servicio', VACACIONES: 'vacaciones', MEDICO: 'descanso médico',
  PERMISO: 'permiso', LICENCIA: 'licencia', JUSTIFICADA: 'falta justificada' };
var DIAS_SEMANA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre',
  'octubre', 'noviembre', 'diciembre'];

function resumenDia(p) {
  var cfg = leerConfig(), prog = leerProgramacion();
  var ah = ahoraISO(), hoy = ah.fecha, ayer = diaDespues(hoy, -1), ahoraMin = aMin(ah.hora);
  var personal = leerPersonal();
  var emps = personal.filter(function (e) { return e.activo && e.modalidad !== 'EXENTO'; });
  var porDia = {};
  filasDesde(HOJA.mar, COLS.mar, diaDespues(hoy, -2)).map(filaAObjeto).forEach(function (m) {
    var k = m.empId + '|' + m.fecha;
    (porDia[k] = porDia[k] || []).push(m);
  });
  var permisos = leerPermisos();
  var buscar = function (id, f, cond) {
    for (var i = 0; i < permisos.length; i++) {
      var x = permisos[i];
      if (x.empId === id && x.fecha === f && cond(x)) return x;
    }
    return null;
  };
  var aprobado = function (id, f, tipo) {
    return buscar(id, f, function (x) { return x.estado === 'APROBADO' && x.tipo === tipo; });
  };
  // Incidencias: la llegada con aprobación previa (pasó el tope, lejos, sin
  // ubicación, celular no aprobado) no cuenta como presente hasta aprobarse.
  // Solo existe en filas escritas con controlIncidencias encendido.
  var llegadaDe = function (id, f, conPrevia) {
    return buscar(id, f, function (x) {
      return esLlegadaPorPermiso(x) && x.estado !== 'RECHAZADO' &&
             (conPrevia || !x.requierePrevia || x.estado === 'APROBADO');
    });
  };
  var aus = leerAusencias();
  var ausDe = function (id, f) {
    for (var i = 0; i < aus.length; i++) if (aus[i].empId === id && aus[i].desde <= f && aus[i].hasta >= f) return aus[i];
    return null;
  };
  var tol = Number(cfg.tolerancia) || 0;

  var presentes = 0, programados = 0, minutos = 0;
  var faltan = [], tardes = [], llegadas = [], previas = [], conPermiso = [], sinSalidaAyer = [], gestiones = [];
  emps.forEach(function (emp) {
    var n = nombreCorto(emp.nombre);

    // Ayer: marcó entrada (o registró su llegada) y no marcó salida ni pidió corregirla
    var jAyer = jornadaResumen(emp, ayer, porDia, cfg, prog);
    if (!jAyer.salida && (jAyer.entrada || llegadaDe(emp.id, ayer, true)) &&
        !buscar(emp.id, ayer, function (x) { return x.tipo === 'SALIDA_OLVIDO' && x.estado === 'PENDIENTE'; }))
      sinSalidaAyer.push({ n: n, d: '' });

    var hor = horarioDe(emp, hoy, cfg, prog);
    if (!hor) return;                                                 // no le toca hoy
    var j = jornadaResumen(emp, hoy, porDia, cfg, prog);
    if (cfg.inicioOperacion && hoy < fechaTexto(cfg.inicioOperacion) && !j.entrada) return;
    if (aprobado(emp.id, hoy, 'DIA') && !j.entrada) { conPermiso.push({ n: n, d: 'permiso' }); return; }
    var au = ausDe(emp.id, hoy);
    if (au && !j.entrada) {
      if (au.tipo === 'COMISION') { programados++; presentes++; }
      conPermiso.push({ n: n, d: NOMBRE_AUSENCIA[au.tipo] || 'ausencia' });
      return;
    }
    programados++;
    var lleg = !j.entrada ? llegadaDe(emp.id, hoy) : null;
    if (lleg) {
      presentes++;
      if (lleg.tipo === 'ENTRADA_FALLIDA' && lleg.estado === 'PENDIENTE') llegadas.push({ n: n, d: lleg.hora || '' });
      if (lleg.tipo === 'GESTION' && lleg.estado === 'PENDIENTE') gestiones.push({ n: n, d: (lleg.hora || '') + ' · por aprobar' });
      return;
    }
    var previa = !j.entrada ? llegadaDe(emp.id, hoy, true) : null;
    if (previa) { previas.push({ n: n, d: (previa.hora || '') + (previa.topeN ? ' · ' + previa.topeN : '') }); return; }
    if (j.entrada) {
      presentes++;
      var ev = evaluarEntrada(emp, j.entrada.fecha, j.entrada.hora, cfg, prog);
      if (ev.tardanza > 0 && !aprobado(emp.id, hoy, 'TARDANZA')) {
        tardes.push({ n: n, d: ev.tardanza + ' min', min: ev.tardanza });
        minutos += ev.tardanza;
      }
      return;
    }
    // Gestión aprobada por adelantado: hasta su hora no le falta marcar
    var gesHoy = buscar(emp.id, hoy, function (x) { return x.tipo === 'GESTION' && x.porMarcar && x.estado === 'APROBADO'; });
    if (gesHoy && controlActivo(cfg, 'controlGestion') && ahoraMin <= aMin(gesHoy.hora) + tol) {
      gestiones.push({ n: n, d: gesHoy.hora + ' · aún no marca' });
      return;
    }
    if (ahoraMin > aMin(hor.in) + tol) faltan.push({ n: n, d: 'entra ' + hor.in });
  });
  tardes.sort(function (a, b) { return b.min - a.min; });
  var desde7 = diaDespues(hoy, -7);
  var pendientes = permisos.filter(function (x) { return x.estado === 'PENDIENTE' && x.fecha >= desde7; }).length;

  // Los viernes, quién tiene programación esta semana y todavía no la de la próxima
  var sinProgramar = [];
  var dow = new Date(hoy + 'T12:00:00').getDay();
  if (dow === 5) {
    var lunes = diaDespues(hoy, -4), lunesSig = diaDespues(hoy, 3);
    var tiene = {}, tieneSig = {};
    prog.forEach(function (x) {
      if (x.estado === 'BORRADOR') return;
      if (x.fecha >= lunes && x.fecha < lunesSig) tiene[x.empId] = true;
      if (x.fecha >= lunesSig && x.fecha <= diaDespues(lunesSig, 6)) tieneSig[x.empId] = true;
    });
    sinProgramar = emps.filter(function (e) { return tiene[e.id] && !tieneSig[e.id]; })
                       .map(function (e) { return nombreCorto(e.nombre); });
  }

  var d = new Date(hoy + 'T12:00:00');
  var fecha = DIAS_SEMANA[d.getDay()].replace(/^./, function (c) { return c.toUpperCase(); }) + ' ' +
              Number(hoy.slice(8, 10)) + ' de ' + MESES[Number(hoy.slice(5, 7)) - 1];
  var r = {
    ok: true, tipo: 'dia', fecha: hoy, hora: ah.hora, fechaTexto: fecha,
    asistencia: programados ? Math.round(presentes / programados * 100) : null,
    presentes: presentes, programados: programados, minutosTardanza: minutos,
    secciones: [
      { titulo: 'No marcaron entrada', items: faltan },
      { titulo: 'Llegaron tarde', items: tardes.map(function (x) { return { n: x.n, d: x.d }; }) },
      { titulo: 'Llegada registrada sin poder marcar (por aprobar)', items: llegadas },
      { titulo: 'Llegada registrada, espera aprobación previa (no cuenta)', items: previas },
      { titulo: 'En gestión externa', items: gestiones },
      { titulo: 'Con permiso, comisión o ausencia', items: conPermiso },
      { titulo: 'Ayer no marcaron salida', items: sinSalidaAyer }
    ].filter(function (s) { return s.items.length; }),
    permisosPendientes: pendientes, semanaSiguienteSinProgramar: sinProgramar,
    para: destinatariosResumen(cfg, personal)
  };
  r.texto = textoResumenDia(r, faltan.length, tardes.length);
  r.asunto = 'Resumen de asistencia · ' + fecha;
  return r;
}

/* El texto con el formato de WhatsApp (*negrita*), igual al del botón del panel. */
function textoResumenDia(r, falta, tarde) {
  var t = '📊 *Resumen de asistencia*\n' + r.fechaTexto + ' · corte ' + r.hora + '\n\n' +
    '✅ Asistencia: *' + (r.asistencia === null ? '—' : r.asistencia + '%') + '* (' + r.presentes + ' de ' + r.programados + ')\n' +
    '❌ Faltan: *' + falta + '*\n' +
    '⏰ Tardanzas: *' + tarde + '*' + (r.minutosTardanza ? ' (' + r.minutosTardanza + ' min en total)' : '') + '\n';
  r.secciones.forEach(function (sec) {
    t += '\n*' + sec.titulo + ' (' + sec.items.length + ')*\n' +
         sec.items.map(function (it) { return '• ' + it.n + (it.d ? ' — ' + it.d : ''); }).join('\n') + '\n';
  });
  if (!r.secciones.length) t += '\n✓ Todo en orden: nadie falta y nadie llegó tarde.\n';
  if (r.permisosPendientes) t += '\n📝 ' + r.permisosPendientes + ' permiso' + (r.permisosPendientes === 1 ? '' : 's') + ' por responder en el panel.';
  if (r.semanaSiguienteSinProgramar.length)
    t += '\n🗓️ Falta programar la próxima semana: ' + r.semanaSiguienteSinProgramar.join(', ') + '.';
  return t.trim();
}

/* Quienes reciben los resúmenes por WhatsApp: los marcados en Configuración →
   «Resumen del día» (resumenPara, ids de Personal) que tengan celular. El número
   sale con el código de Perú delante, como lo pide WhatsApp. */
function destinatariosResumen(cfg, personal) {
  personal = personal || leerPersonal();
  return String(cfg.resumenPara || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean)
    .map(function (id) {
      for (var i = 0; i < personal.length; i++) if (personal[i].id === id) return personal[i];
      return null;
    })
    .filter(function (e) { return e && e.tel; })
    .map(function (e) {
      var t = soloDigitos(e.tel);
      if (t.length === 9) t = '51' + t;
      return { nombre: nombreCorto(e.nombre), numero: t };
    });
}

function fechaCortaSrv(f) { return f.slice(8, 10) + '/' + f.slice(5, 7); }
var NOMBRE_PERMISO = { TARDANZA: 'llegar tarde', SALIDA_ANTES: 'salir antes', DIA: 'día de permiso',
  CASA: 'desde casa', JORNADA: 'trabajé y no marqué', SALIDA_OLVIDO: 'olvidó la salida',
  ENTRADA_FALLIDA: 'no pudo marcar', ENTRADA_OLVIDO: 'olvidó la entrada', GESTION: 'gestión externa', CAMPO: 'día de campo' };
function nombreCorto(n) {
  return String(n || '').toLowerCase().split(' ').slice(0, 2)
    .map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' ');
}
function textoResumenSemana(r, cfg) {
  var i = r.indicadores, a = r.indicadoresAnterior, L = [];
  L.push('📊 *Resumen semanal de asistencia*');
  L.push((cfg.empresa || 'Grupo Robles') + ' · ' + fechaCortaSrv(r.periodo.desde) + ' al ' + fechaCortaSrv(r.periodo.hasta));
  L.push('');
  L.push('✅ Asistencia: *' + i.asistencia + '%*' + (a.asistencia !== null ? ' (semana anterior ' + a.asistencia + '%)' : ''));
  L.push('⏰ Puntualidad: *' + i.puntualidad + '%*' + (a.puntualidad !== null ? ' (antes ' + a.puntualidad + '%)' : ''));
  L.push('❌ Faltas: ' + i.faltas + ' · Tardanzas: ' + i.tardanzas + ' (' + i.minutosTardanza + ' min)');
  L.push('🚪 Salidas sin marcar: ' + i.olvidosSalida + (i.horasPromedio ? ' · Promedio ' + i.horasPromedio + ' h/día' : ''));
  if (r.areas.length) {
    L.push(''); L.push('*Por área* (asistencia · puntualidad)');
    r.areas.forEach(function (g) { L.push('• ' + g.area + ': ' + g.asistencia + '% · ' + (g.puntualidad === null ? '—' : g.puntualidad + '%')); });
  }
  if (r.puntualesPerfectos.length) { L.push(''); L.push('🏅 *Sin faltas ni tardanzas:* ' + r.puntualesPerfectos.map(nombreCorto).join(', ')); }
  if (r.masTardanzas.length) {
    L.push(''); L.push('🐢 *Más minutos de tardanza*');
    r.masTardanzas.forEach(function (x) { L.push('• ' + nombreCorto(x.nombre) + ': ' + x.minutos + ' min en ' + x.tardanzas + ' día(s)'); });
  }
  if (r.faltas.length) {
    L.push(''); L.push('❌ *Faltas*');
    r.faltas.forEach(function (x) { L.push('• ' + nombreCorto(x.nombre) + ': ' + x.faltas + ' (' + x.dias.map(fechaCortaSrv).join(', ') + ')'); });
  }
  if (r.olvidosSalida.length) { L.push(''); L.push('🚪 *Olvidan la salida:* ' + r.olvidosSalida.map(function (x) { return nombreCorto(x.nombre) + ' (' + x.olvidos + ')'; }).join(', ')); }
  var hay = r.permisosPendientes.length || r.semanaSinProgramar.length;
  if (hay) {
    L.push(''); L.push('⚠️ *Para atender esta semana*');
    if (r.permisosPendientes.length) L.push('• Permisos sin resolver: ' + r.permisosPendientes.map(function (x) {
      return nombreCorto(x.nombre) + ' (' + x.tipo + ', ' + fechaCortaSrv(x.fecha) + ')'; }).join('; '));
    if (r.semanaSinProgramar.length) L.push('• Sin programación esta semana: ' + r.semanaSinProgramar.map(nombreCorto).join(', '));
  }
  return L.join('\n');
}

function htmlResumenSemana(r, cfg) {
  var e = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var i = r.indicadores, a = r.indicadoresAnterior;
  var tarjeta = function (t, v, ant, malo) {
    var dif = (v !== null && ant !== null) ? Math.round((v - ant) * 10) / 10 : null;
    var bien = dif === null ? null : (malo ? dif < 0 : dif > 0);
    // Bloques que se acomodan solos: cuatro en fila en la computadora, dos y dos en
    // el celular. Con una tabla de cuatro columnas el celular cortaba la cuarta.
    return '<div style="display:inline-block;vertical-align:top;box-sizing:border-box;width:22%;min-width:132px;' +
             'margin:0 6px 8px 0;padding:10px 12px;border:1px solid #e3e8e6;border-radius:10px">' +
      '<div style="font-size:12px;color:#5b6b66">' + t + '</div>' +
      '<div style="font-size:24px;font-weight:800;color:#1b2b4a">' + (v === null ? '—' : v) + '</div>' +
      (dif === null || dif === 0 ? '<div style="font-size:11px;color:#8a9692">igual que la semana anterior</div>'
        : '<div style="font-size:11px;color:' + (bien ? '#1f7a4d' : '#b3261e') + '">' + (dif > 0 ? '▲ +' : '▼ ') + dif + ' vs. semana anterior</div>') +
      '</div>';
  };
  var lista = function (titulo, items) {
    if (!items.length) return '';
    return '<h3 style="font-size:15px;margin:18px 0 6px;color:#1b2b4a">' + titulo + '</h3><ul style="margin:0;padding-left:18px">' +
      items.map(function (x) { return '<li style="margin:2px 0">' + x + '</li>'; }).join('') + '</ul>';
  };
  // lang="es": sin esto Gmail ofrecía traducirlo «del inglés»
  var h = '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Language" content="es"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0"><div lang="es" style="font-family:Arial,Helvetica,sans-serif;color:#22302c;max-width:640px">' +
    '<h2 style="margin:0;color:#1b2b4a">Resumen semanal de asistencia</h2>' +
    '<div style="color:#5b6b66;margin:4px 0 14px">' + e(cfg.empresa || 'Grupo Robles') + ' · del ' +
      fechaCortaSrv(r.periodo.desde) + ' al ' + fechaCortaSrv(r.periodo.hasta) + '</div>' +
    '<div>' +
      tarjeta('Asistencia %', i.asistencia, a.asistencia) + tarjeta('Puntualidad %', i.puntualidad, a.puntualidad) +
      tarjeta('Faltas', i.faltas, a.faltas, true) + tarjeta('Salidas sin marcar', i.olvidosSalida, a.olvidosSalida, true) +
    '</div>' +
    '<div style="font-size:13px;color:#5b6b66;margin:4px 6px">Tardanzas: ' + i.tardanzas + ' (' + i.minutosTardanza + ' min)' +
      (i.horasPromedio ? ' · Promedio trabajado: ' + i.horasPromedio + ' h por día' : '') + ' · Días justificados: ' + i.justificadas + '</div>';
  if (r.areas.length) {
    h += '<h3 style="font-size:15px;margin:18px 0 6px;color:#1b2b4a">Por área</h3><table style="border-collapse:collapse;font-size:13px;width:100%;max-width:640px;table-layout:fixed">' +
      '<tr style="background:#f2f5f4"><th style="text-align:left;padding:6px;width:50%">Área</th><th style="text-align:right;padding:6px">Asist.</th><th style="text-align:right;padding:6px">Puntual.</th></tr>' +
      r.areas.map(function (g) {
        return '<tr><td style="padding:6px;border-top:1px solid #e3e8e6;word-wrap:break-word">' + e(g.area) + '</td>' +
               '<td style="padding:6px;border-top:1px solid #e3e8e6;text-align:right">' + g.asistencia + '%</td>' +
               '<td style="padding:6px;border-top:1px solid #e3e8e6;text-align:right">' + (g.puntualidad === null ? '—' : g.puntualidad + '%') + '</td></tr>';
      }).join('') + '</table>';
  }
  h += lista('🏅 Sin faltas ni tardanzas', r.puntualesPerfectos.length ? [r.puntualesPerfectos.map(function (n) { return e(nombreCorto(n)); }).join(', ')] : []);
  h += lista('Más minutos de tardanza', r.masTardanzas.map(function (x) { return e(nombreCorto(x.nombre)) + ': <b>' + x.minutos + ' min</b> en ' + x.tardanzas + ' día(s)'; }));
  h += lista('Faltas', r.faltas.map(function (x) { return e(nombreCorto(x.nombre)) + ': <b>' + x.faltas + '</b> (' + x.dias.map(fechaCortaSrv).join(', ') + ')'; }));
  h += lista('Olvidan marcar la salida', r.olvidosSalida.map(function (x) { return e(nombreCorto(x.nombre)) + ': ' + x.olvidos + ' día(s)'; }));
  var at = [];
  if (r.permisosPendientes.length) at.push('<b>' + r.permisosPendientes.length + ' permiso(s) sin resolver</b>: ' +
    r.permisosPendientes.map(function (x) { return e(nombreCorto(x.nombre)) + ' (' + e(x.tipo) + ', ' + fechaCortaSrv(x.fecha) + ')'; }).join('; '));
  if (r.semanaSinProgramar.length) at.push('<b>Sin programación esta semana</b> (la tenían la pasada): ' + r.semanaSinProgramar.map(function (n) { return e(nombreCorto(n)); }).join(', '));
  if (at.length) h += '<div style="background:#fff6e5;border:1px solid #f0d9a8;border-radius:10px;padding:10px 12px;margin-top:18px">' +
    '<b>⚠️ Para atender esta semana</b><ul style="margin:6px 0 0;padding-left:18px">' + at.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul></div>';
  h += '<p style="font-size:11px;color:#8a9692;margin-top:18px">Calculado con las mismas reglas del panel (pestaña Reportes). Aviso automático del control de asistencia.</p></div></body></html>';
  return h;
}

/* ══════════════════════════════════════════════════════════════
   LLAVE DE ACCESO: huella, rostro o PIN del propio celular (mejora #7)

   Al marcar, el celular pide el desbloqueo de su dueño y firma la marca con una
   llave que nunca sale del teléfono. Aquí se guarda solo la parte PÚBLICA: sirve
   para comprobar la firma, no para firmar. Nada biométrico llega ni se guarda:
   la huella o el rostro se comparan dentro del teléfono y lo único que llega es
   «el dueño desbloqueó» más la firma.

   Apps Script no sabe comprobar firmas ECDSA P-256 (Utilities solo calcula HMAC
   y firma RSA), así que la cuenta la hace un Worker de Cloudflare sin memoria
   (revision/huella-v2/worker/verificador.js). Todo lo demás vive aquí: quién
   tiene qué llave, las fichas, las reglas de tiempo y qué hacer con cada
   resultado. Si el Worker no responde, la marca se guarda igual (SIN_COMPROBAR)
   y llaveReverificar la vuelve a mirar cada 15 minutos.

   INTERRUPTOR: clave `llaveModo` de la hoja Config, como los controles v27.
     vacía o 'apagado' → no hace NADA: ni columnas, ni hojas, ni respuestas distintas.
     'avisar'          → comprueba y anota en Marcajes; nunca bloquea ni deja por revisar.
     'obligatorio'     → firma inválida en vivo = rechazo `llave_invalida`; todo lo
                         demás que no sea VERIFICADA / EXENTA / NO_APLICA se guarda
                         POR_REVISAR (una marca nunca se pierde; las de la cola
                         tampoco se rechazan: quedan por revisar con alerta).
   `llaveAprobadores` (Config, privada): quién aprueba huellas. Vacía = la lista
   `casaAprobadores`; vacía también = administradores. Lo de una persona de la
   lista lo resuelven los `aprobadoresSuplentes`. Nunca lo propio y siempre con
   el usuario vinculado a su colaborador.

   Propiedades del script (nunca en la hoja ni en el repositorio):
     LLAVE_VERIFICADOR_URL    dirección del Worker (https://….workers.dev)
     LLAVE_VERIFICADOR_CLAVE  la misma que el secreto CLAVE_VERIFICADOR del Worker
     LLAVE_SECRETO            firma las fichas; se crea sola la primera vez

   Cómo se combina con controlCelulares: son dos preguntas distintas y las dos
   tienen que dar bien para una marca válida (más el GPS). controlCelulares pregunta
   «¿es su celular aprobado?» (deviceId); la llave, «¿desbloqueó el dueño de la
   huella aprobada?». Cada una agrega su propio motivo de revisión y aprobar una
   no borra el motivo de la otra. Una marca de celular nuevo con la huella
   VERIFICADA es la mejor señal de que es la misma persona que cambió de teléfono
   o de navegador: el panel lo muestra junto al celular por aprobar.

   Va pegado al final de Codigo.gs: el flujo de publicación solo reemplaza
   archivos que ya existen en el proyecto; un Llave.gs nuevo no llegaría solo.
   ══════════════════════════════════════════════════════════════ */

var LLAVE_HOJA = 'Llaves';
/* REGLA de siempre: una columna nueva va al final. */
var LLAVE_COLS = ['emp_id','nombre','cred_id','clave_x','clave_y','alg','aaguid','proveedor','sincronizable',
                  'dispositivo','equipo','desde_celular_aprobado','creada','estado','resuelto_por','resuelto_el','detalle',
                  'contador','creada_por','origen'];
/* Se agregan al final de Marcajes, detrás de las de v27, solo con el interruptor encendido. */
var LLAVE_COLS_MAR = ['llave','llave_detalle','llave_prueba'];
function colsLlaveMar() { return colsV27('mar').concat(LLAVE_COLS_MAR); }

var LLAVE_HORAS_FICHA = 72;      // una ficha vale 72 h (con o sin señal)
var LLAVE_MIN_FICHA_FRESCA = 15; // más vieja que esto se anota en el detalle (no cambia el resultado)
var LLAVE_MIN_DESFASE = 10;      // marca con señal: la hora firmada, a menos de 10 min de la del servidor
var LLAVE_MIN_FICHA_ALTA = 10;   // alta: 10 min para completar el desbloqueo
var LLAVE_MAX_PENDIENTES = 3;    // altas esperando aprobación por persona
var LLAVE_SEG_LENTO = 8;         // una consulta más lenta que esto pone el verificador en pausa
var LLAVE_SEG_PAUSA = 300;       // pausa de 5 min: las marcas no esperan a un verificador caído
var LLAVE_MAX_REVERIFICAR = 40;  // tope de marcas por corrida del disparador (cada una es una consulta)
var LLAVE_SEG_REVERIFICAR = 240; // y de tiempo: el disparador no debe acercarse a los 6 min de Apps Script

/* Quién guarda la llave (informativo para Administración, no decide nada). */
var LLAVE_PROVEEDORES = {
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'Llavero de iCloud',
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'Llavero de iCloud (administrado)'
};

var LLAVE_BIEN = ['VERIFICADA', 'EXENTA', 'NO_APLICA'];
/* El motivo de revisión (columna revision_motivo) de cada resultado, en obligatorio */
var LLAVE_CODIGO = { SIN_LLAVE: 'LLAVE_SIN_ACTIVAR', SIN_FIRMA: 'LLAVE_SIN_FIRMA', VENCIDA: 'LLAVE_VENCIDA',
                     LLAVE_PENDIENTE: 'LLAVE_PENDIENTE', SIN_COMPROBAR: 'LLAVE_SIN_COMPROBAR', INVALIDA: 'LLAVE_INVALIDA',
                     REVOCADA: 'LLAVE_REVOCADA' };

function llaveModo(cfg) {
  var m = String((cfg || leerConfig()).llaveModo || '').trim().toLowerCase();
  return (m === 'avisar' || m === 'obligatorio') ? m : 'apagado';
}

/* ───────────── Al marcar ───────────── */

/**
 * Se llama en marcar() después de encontrar a la persona y de las reglas de la
 * marca manual, y ANTES del vínculo de celular y del GPS: una firma inválida no
 * debe dejar ningún celular vinculado. Fuera del candado (la consulta tarda).
 * Devuelve null con el interruptor apagado. Si no, {resultado, detalle, prueba,
 * rechazar?, rechazo?, codigo?} — codigo es el motivo de revisión a agregar.
 */
function llaveParaMarca(p, emp, cfg, esManual, tipoReto) {
  var modo = llaveModo(cfg);
  if (modo === 'apagado') return null;
  llaveSecreto_();          // si hace falta crearla, que sea aquí, fuera del candado de marcar()
  var r = llaveEvaluar_(p, emp, esManual === true, tipoReto);
  r.modo = modo;
  var diferido = (String(p.diferido) === 'true' || p.diferido === true) && !!p.fecha && !!p.hora;
  if (r.alertaConfig) llaveAlertaConfig_(cfg, r.alertaConfig);
  if (r.resultado === 'VERIFICADA' && r.llaveUsada) llaveTrasVerificada_(emp, r.llaveUsada, r.contador);
  if (r.resultado === 'REVOCADA')
    registrarAlerta('HUELLA RETIRADA USADA', emp, 'Marcó con una huella que Administración ya retiró: ' + r.detalle +
                    '. La marca se guardó' + (modo === 'obligatorio' ? ' por revisar.' : '.'), p, '');
  if (r.resultado === 'INVALIDA') {
    var enCola = diferido ? ' (enviada desde la cola del celular)' : '';
    // Tope: un correo por persona y por hora (llaveficha es abierta: cualquiera con
    // un DNI podría generar un correo por intento y agotar la cuota de MailApp).
    var envio = llavePuedeAvisar_(emp.id)
      ? avisarPorCorreo(cfg, 'Marca con una huella que no corresponde',
          emp.nombre + ' intentó marcar con una firma que no corresponde' + enCola + '.\n\nDetalle: ' + r.detalle + '\n' +
          'Fecha: ' + ahoraISO().fecha + ' ' + ahoraISO().hora + '\nEquipo usado: ' + (p.equipo || 'desconocido') + '\n\n' +
          (modo === 'obligatorio' ? (diferido ? 'La marca se guardó POR REVISAR.' : 'La marca fue RECHAZADA.') : 'Modo avisar: la marca se registró igual.') +
          '\n\nSi se repite en la próxima hora, solo queda en Alertas (sin otro correo).')
      : 'sin correo: ya se avisó de esta persona en la última hora';
    registrarAlerta('LLAVE INVÁLIDA', emp, 'Marca con una firma que no corresponde' + enCola + ': ' + r.detalle, p, envio);
    if (modo === 'obligatorio') {
      // Lo que sale de la cola nunca se rechaza (principio de v27): queda por revisar.
      if (diferido) r.codigo = LLAVE_CODIGO.INVALIDA;
      else {
        r.rechazar = true;
        r.rechazo = { ok: false, motivo: 'llave_invalida',
                      error: 'No pudimos confirmar que eres tú. Vuelve a marcar y desbloquea con tu huella, rostro o PIN.' };
      }
    }
  } else if (modo === 'obligatorio' && LLAVE_BIEN.indexOf(r.resultado) < 0) {
    r.codigo = LLAVE_CODIGO[r.resultado] || 'LLAVE_INVALIDA';
  }
  return r;
}

/** Agrega a la fila de Marcajes lo de la llave (con el interruptor apagado la deja igual). */
function llaveAnotar(r, fila) {
  if (!r) return fila;
  fila.llave = r.resultado;
  fila.llave_detalle = String(r.detalle || '').slice(0, 300);
  fila.llave_prueba = r.prueba || '';
  return fila;
}

/** Lo que se agrega a la respuesta de marcar: el resultado y la ficha para la próxima. */
function llaveRespuesta(r, emp, p, resp) {
  if (!r) return resp;
  resp.llave = { resultado: r.resultado, revisar: !!r.codigo, ficha: llaveEmitirFicha_('M', emp.id, p.deviceId) };
  return resp;
}

function llaveEvaluar_(p, emp, esManual, tipoReto) {
  // Solo la marca MANUAL que marcar() ya comprobó (rol o lista de controlManuales)
  // no pide huella. Cualquier otro origen que mande el celular (DECLARADO incluido)
  // pasa por la huella como una marca normal.
  if (esManual) return { resultado: 'NO_APLICA', detalle: 'registro manual de Administración' };
  var todas = llaveFilas_();
  var mias = todas.filter(function (k) { return String(k.emp_id) === String(emp.id); });
  if (mias.some(function (k) { return k.estado === 'EXENTA'; })) return { resultado: 'EXENTA', detalle: 'exenta por Administración' };

  var h = p.llave;
  if (typeof h === 'string') { try { h = JSON.parse(h); } catch (e) { h = null; } }   // por JSONP llega como texto
  if (!h || typeof h !== 'object' || !h.ficha || !h.firma || !h.credId) {
    var aprob = mias.some(function (k) { return k.estado === 'APROBADA'; });
    var porque = p.llaveError ? 'el teléfono respondió: ' + String(p.llaveError).slice(0, 80) : '';
    return { resultado: aprob ? 'SIN_FIRMA' : 'SIN_LLAVE', detalle: porque };
  }

  var f = llaveLeerFicha_(h.ficha);
  if (!f || f.t !== 'M') return { resultado: 'INVALIDA', detalle: 'ficha alterada o de otro tipo' };
  if (String(f.e) !== String(emp.id)) return { resultado: 'INVALIDA', detalle: 'la ficha es de otra persona (' + f.e + ')' };

  // El desafío que el teléfono debió firmar: la ficha más ESTA marca exacta.
  // Cambiar persona, tipo, cid, hora o celular cambia el desafío.
  // tipoReto: «LLEGUE» para «Llegué a la primera visita» (día de campo); una marca nunca lo trae
  var tipo = tipoReto || (String(p.tipo || '').toUpperCase() === 'SALIDA' ? 'SALIDA' : 'ENTRADA');
  var reto = llaveReto_(['ASIS1', 'M', h.ficha, emp.id, String(p.cid || ''), tipo,
                         String(h.fecha || ''), String(h.hora || ''), String(p.deviceId || '')].join('|'));

  // Reglas de tiempo. No anulan la firma: si fallan, queda VENCIDA (por revisar).
  // Una ficha vale 72 h con o sin señal: lo que acota una marca con señal es que
  // la hora firmada esté a menos de 10 min de la del servidor. (Exigir una ficha
  // de 15 min no protegía más: la misma firma podía mandarse como diferida.)
  // Tolerancia SIMÉTRICA: 10 min hacia cada lado, más 1 min hacia atrás porque la
  // hora firmada va truncada al minuto (las 08:59:50 se firman «08:59»). Antes, un
  // celular 2 min atrasado salía VENCIDA y uno 9 min adelantado no.
  var ahora = Date.now(), firmada = llaveMsLima_(h.fecha, h.hora), vencida = '', nota = '';
  var tolAtras = LLAVE_MIN_DESFASE * 60000 + 60000, tolAdelante = LLAVE_MIN_DESFASE * 60000;
  var diferido = (String(p.diferido) === 'true' || p.diferido === true) && !!p.fecha && !!p.hora;
  if (isNaN(firmada)) return { resultado: 'INVALIDA', detalle: 'fecha u hora firmadas ilegibles' };
  if (diferido && (String(p.fecha) !== String(h.fecha) || String(p.hora) !== String(h.hora)))
    return { resultado: 'INVALIDA', detalle: 'la hora enviada (' + p.fecha + ' ' + p.hora + ') no es la que se firmó' };
  if (ahora - f.ts > LLAVE_HORAS_FICHA * 3600000) vencida = 'ficha de más de ' + LLAVE_HORAS_FICHA + ' h';
  else if (firmada < f.ts - tolAtras) vencida = 'hora firmada anterior a la ficha (¿reloj del celular atrasado?)';
  else if (firmada > ahora + tolAdelante) vencida = 'hora firmada en el futuro (¿reloj del celular adelantado?)';
  else if (!diferido && firmada < ahora - tolAtras)
    vencida = 'hora del teléfono desfasada ' + Math.round((firmada - ahora) / 60000) + ' min';
  if (ahora - f.ts > LLAVE_MIN_FICHA_FRESCA * 60000) nota = 'ficha de hace ' + llaveDuracion_(ahora - f.ts);
  if (diferido) nota = 'firmada sin señal a las ' + h.hora + (nota ? ', ' + nota : '');

  var prueba = JSON.stringify({ c: h.credId, a: h.authenticatorData, d: h.clientDataJSON, s: h.firma, r: reto, v: vencida, n: nota });
  var llave = null;
  for (var i = 0; i < todas.length; i++) if (String(todas[i].cred_id) === String(h.credId)) llave = todas[i];
  if (!llave) return { resultado: 'INVALIDA', detalle: 'llave desconocida', prueba: prueba };
  if (String(llave.emp_id) !== String(emp.id))
    return { resultado: 'INVALIDA', detalle: 'llave registrada a nombre de otra persona (' + llave.emp_id + ')', prueba: prueba };
  // Una huella que Administración retiró o rechazó: es una decisión administrativa,
  // no una suplantación (el celular puede tenerla aún en su lista unos minutos).
  // Se guarda con su motivo, por revisar en obligatorio, sin rechazo ni correo.
  if (llave.estado === 'REVOCADA' || llave.estado === 'RECHAZADA')
    return { resultado: 'REVOCADA', detalle: 'huella ' + (llave.estado === 'REVOCADA' ? 'retirada' : 'rechazada') + ' por Administración' +
             (llave.detalle ? ' (' + String(llave.detalle).slice(0, 80) + ')' : ''), prueba: prueba };
  if (llave.estado !== 'APROBADA' && llave.estado !== 'PENDIENTE')
    return { resultado: 'INVALIDA', detalle: 'llave ' + String(llave.estado || 'sin estado').toLowerCase(), prueba: prueba };
  if (String(llave.dispositivo || '') && String(llave.dispositivo) !== String(p.deviceId || ''))
    nota = (nota ? nota + ', ' : '') + 'desde otro aparato que el del alta';

  return llaveConcluir_(llave, { a: h.authenticatorData, d: h.clientDataJSON, s: h.firma, r: reto, v: vencida, n: nota }, prueba, false);
}

/* Motivos del verificador que prueban una firma falsa: la cuenta criptográfica no
   cierra, el desafío no es el de esta marca o el teléfono no verificó al dueño.
   Todo lo demás (respuesta rara, error interno, sitio mal configurado en el Worker)
   NO acusa a la persona: queda SIN_COMPROBAR y se avisa una vez a Sistemas.
   «formato» es una prueba del celular ilegible (el Worker la distingue de «interno»,
   su propio error, y de «clave», una llave guardada que no se puede leer). */
var LLAVE_MOTIVOS_FALSA = ['firma', 'desafio', 'uv', 'presencia', 'tipo', 'formato'];

/* pr = {a, d, s, r, v, n}: lo que se guardó en llave_prueba. */
function llaveConcluir_(llave, pr, prueba, forzar) {
  var v = llaveLlamar_('/verificar', { clave: { x: String(llave.clave_x), y: String(llave.clave_y) }, authenticatorData: pr.a,
                                       clientDataJSON: pr.d, firma: pr.s, retoEsperado: pr.r,
                                       contadorAnterior: Number(llave.contador) || 0 }, forzar);
  var nota = pr.n ? ' (' + pr.n + ')' : '';
  if (v.caido) return { resultado: 'SIN_COMPROBAR', detalle: 'el verificador no respondió: ' + v.error, prueba: prueba };
  if (typeof v.ok !== 'boolean') {
    return { resultado: 'SIN_COMPROBAR', detalle: 'respuesta del verificador sin resultado', prueba: prueba,
             alertaConfig: 'El verificador respondió algo que no es un sí o un no (' + JSON.stringify(v).slice(0, 80) + ').' };
  }
  if (!v.ok) {
    var mot = String(v.motivo || '');
    var falsa = LLAVE_MOTIVOS_FALSA.indexOf(mot) >= 0 ||
                ((mot === 'rp' || mot === 'origen') && !llaveCoincideConAlta_(llave, pr));
    if (falsa) return { resultado: 'INVALIDA', detalle: (mot || 'firma') + ': ' + (v.error || 'no corresponde'), prueba: prueba };
    return { resultado: 'SIN_COMPROBAR', detalle: 'el verificador no pudo comprobarla (' + mot + ': ' + String(v.error || '').slice(0, 80) + ')',
             prueba: prueba,
             alertaConfig: (mot === 'rp' || mot === 'origen')
               ? 'El verificador rechaza el sitio con el que se activaron las huellas (' + mot + ': ' + String(v.error || '') +
                 '). Revisa RP_ID y ORIGENES del Worker: ¿quedó el del entorno de prueba?'
               : 'El verificador no pudo comprobar una huella (' + mot + ': ' + String(v.error || '').slice(0, 100) +
                 '). Si pasa con todas las marcas, revisa el Worker.' };
  }
  // Orden: lo vencido primero. Una huella pendiente no puede esconder una hora
  // firmada fuera de regla (si no, aprobar la huella daría la marca por buena).
  if (pr.v) return { resultado: 'VENCIDA', detalle: pr.v + (llave.estado === 'PENDIENTE' ? ', huella sin aprobar' : '') + nota, prueba: prueba };
  if (llave.estado === 'PENDIENTE') return { resultado: 'LLAVE_PENDIENTE', detalle: 'firma correcta, huella sin aprobar' + nota, prueba: prueba };
  return { resultado: 'VERIFICADA', detalle: (llave.proveedor || 'llave') + (v.bs ? ', sincronizada' : '') +
           (v.contadorSospechoso ? ', contador repetido (¿copia de la llave?)' : '') + nota, prueba: prueba,
           llaveUsada: llave, contador: Number(v.contador) || 0 };
}

/**
 * El Worker dijo «otro sitio» (rp u origen). ¿Es de verdad otro sitio o es el
 * Worker el que está mal configurado? Se compara la firma con lo que se guardó al
 * activar la huella: mismo origen, sin marco ajeno, y la huella del sitio (rpIdHash)
 * igual al dominio de ese origen. Si coincide, el problema está en el Worker.
 */
function llaveCoincideConAlta_(llave, pr) {
  var origen = String(llave.origen || '');
  var host = (origen.match(/^https?:\/\/([^\/:]+)/) || [])[1];
  if (!host) return false;
  try {
    var cd = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(llavePad_(String(pr.d)))).getDataAsString());
    if (!cd || cd.origin !== origen || cd.crossOrigin === true) return false;
    var ad = Utilities.base64DecodeWebSafe(llavePad_(String(pr.a)));
    if (!ad || ad.length < 37) return false;
    return llaveB64u_(ad.slice(0, 32)) === llaveB64u_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, host, Utilities.Charset.UTF_8));
  } catch (e) { return false; }
}

/* Un aviso de configuración por hora, no uno por marca. Solo en Alertas, sin correo:
   el correo de alertas es para señales sobre una persona y esto es de Sistemas. */
function llaveAlertaConfig_(cfg, texto) {
  try {
    var cache = CacheService.getScriptCache();
    if (cache.get('llave_alerta_cfg')) return;
    cache.put('llave_alerta_cfg', '1', 3600);
  } catch (e) { }
  registrarAlerta('VERIFICADOR DE HUELLAS', { id: '', nombre: '' }, texto +
    ' Las marcas no se pierden: quedan sin comprobar y se reintentan solas cada 15 min. (Este aviso sale como mucho una vez por hora.)', {}, '');
}

/* Un correo de «huella que no corresponde» por persona y por hora. */
function llavePuedeAvisar_(empId) {
  try {
    var cache = CacheService.getScriptCache(), k = 'llave_correo_' + empId;
    if (cache.get(k)) return false;
    cache.put(k, '1', 3600);
  } catch (e) { }
  return true;
}

/**
 * Después de una marca VERIFICADA: guarda el contador (para detectar una copia de
 * la llave) y, si esa huella es la más nueva de la persona, retira las anteriores.
 * Así, aprobar una huella nueva no deja sin marcar a quien sigue con la de siempre:
 * la vieja se retira recién cuando la persona usa la nueva.
 */
function llaveTrasVerificada_(emp, k, contador) {
  var nueva = k.resuelto_el ? new Date(k.resuelto_el).getTime() : 0;
  var viejas = llaveFilas_().filter(function (x) {
    return String(x.emp_id) === String(emp.id) && x.estado === 'APROBADA' && String(x.cred_id) !== String(k.cred_id) &&
           (x.resuelto_el ? new Date(x.resuelto_el).getTime() : 0) < nueva;
  }).map(function (x) { return String(x.cred_id); });
  var subeContador = contador > (Number(k.contador) || 0);
  if (!viejas.length && !subeContador) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;          // no es imprescindible: se hará en la próxima marca
  try {
    var h = asegurarColumnas(LLAVE_HOJA, LLAVE_COLS);
    var datos = h.getDataRange().getValues(), cab = datos[0].map(String);
    var cC = cab.indexOf('cred_id'), cS = cab.indexOf('estado');
    var poner = function (i, campo, valor) { if (cab.indexOf(campo) >= 0) h.getRange(i + 1, cab.indexOf(campo) + 1).setValue(celda_(valor)); };
    for (var i = 1; i < datos.length; i++) {
      var c = String(datos[i][cC]);
      if (c === String(k.cred_id) && subeContador) poner(i, 'contador', contador);
      if (viejas.indexOf(c) >= 0 && String(datos[i][cS]) === 'APROBADA') {
        poner(i, 'estado', 'REVOCADA'); poner(i, 'resuelto_por', 'sistema'); poner(i, 'resuelto_el', new Date());
        poner(i, 'detalle', 'reemplazada: la persona ya marcó con su huella nueva');
      }
    }
  } finally { lock.releaseLock(); }
  if (viejas.length) registrarAlerta('HUELLA REEMPLAZADA', emp, 'Marcó con su huella nueva; la anterior quedó retirada.', {}, '');
}

/**
 * Para el disparador cada 15 min (llaveInstalarDisparador): vuelve a comprobar
 * las marcas que quedaron SIN_COMPROBAR. Las cuentas se hacen fuera del candado;
 * la escritura, dentro, buscando cada marca por su id (borrar una fila corre las
 * demás, así que el número de fila leído antes no sirve).
 */
function llaveReverificar() {
  var cfg = leerConfig();
  if (llaveModo(cfg) === 'apagado') return { ok: true, revisadas: 0 };
  var m = marcasRecientes(1500);
  if (m.cab.indexOf('llave') < 0) return { ok: true, revisadas: 0 };
  var llaves = llaveFilas_(), hechos = {}, n = 0, consultas = 0, t0 = Date.now(), alertaCfg = '';
  m.filas.forEach(function (o) {
    if (String(o.llave) !== 'SIN_COMPROBAR') return;
    // Tope por corrida: lo que no alcance queda para la siguiente (cada 15 min)
    if (consultas >= LLAVE_MAX_REVERIFICAR || Date.now() - t0 > LLAVE_SEG_REVERIFICAR * 1000) return;
    var pr; try { pr = JSON.parse(o.llave_prueba); } catch (e) { return; }
    var k = null;
    for (var i = 0; i < llaves.length; i++) if (String(llaves[i].cred_id) === String(pr.c)) k = llaves[i];
    var res;
    if (!k || String(k.emp_id) !== String(o.emp_id)) res = { resultado: 'INVALIDA', detalle: 'llave desconocida o de otra persona' };
    // Se mira el estado de HOY de la huella: si Administración la rechazó o la retiró
    // mientras la marca esperaba, la marca no puede quedar aprobada sola.
    // (Salvo la que retiró el sistema al usar la persona su huella nueva DESPUÉS de esta
    // marca: cuando marcó, esa huella valía.)
    else if (k.estado === 'REVOCADA' && String(k.resuelto_por) === 'sistema' &&
             new Date(k.resuelto_el).getTime() > new Date(o.ts_servidor).getTime()) {
      consultas++; res = llaveConcluir_(Object.assign({}, k, { estado: 'APROBADA' }), pr, '', true);
    }
    else if (k.estado !== 'APROBADA' && k.estado !== 'PENDIENTE')
      res = { resultado: 'INVALIDA', detalle: 'la huella fue ' + (k.estado === 'RECHAZADA' ? 'rechazada' : 'retirada') +
              ' por Administración mientras la marca esperaba' };
    else { consultas++; res = llaveConcluir_(k, pr, '', true); }
    if (res.alertaConfig) alertaCfg = res.alertaConfig;
    if (res.resultado !== 'SIN_COMPROBAR') hechos[String(o.id)] = res;
  });
  if (alertaCfg) llaveAlertaConfig_(cfg, alertaCfg);
  if (!Object.keys(hechos).length) return { ok: true, revisadas: 0 };

  var avisar = [];
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var m2 = marcasRecientes(1500);
    var col = function (k) { return m2.cab.indexOf(k) + 1; };
    m2.filas.forEach(function (o) {
      var res = hechos[String(o.id)];
      if (!res || String(o.llave) !== 'SIN_COMPROBAR') return;
      m2.h.getRange(o._fila, col('llave')).setValue(res.resultado);
      m2.h.getRange(o._fila, col('llave_detalle')).setValue(celda_(String(res.detalle || '').slice(0, 280) + ' (reverificada)'));
      var cods = String(o.revision_motivo || '').split(',').filter(function (c) { return c; });
      var i = cods.indexOf(LLAVE_CODIGO.SIN_COMPROBAR);
      if (String(o.revision) === 'POR_REVISAR' && i >= 0 && col('revision_motivo')) {
        if (LLAVE_BIEN.indexOf(res.resultado) >= 0) cods.splice(i, 1);
        else cods[i] = LLAVE_CODIGO[res.resultado] || LLAVE_CODIGO.INVALIDA;
        m2.h.getRange(o._fila, col('revision_motivo')).setValue(cods.join(','));
        m2.h.getRange(o._fila, col('motivo')).setValue(celda_(String(o.motivo || '') + ' · huella comprobada al reintentar: ' +
          res.resultado.toLowerCase() + ' el ' + ahoraISO().fecha));
        if (!cods.length) m2.h.getRange(o._fila, col('revision')).setValue('APROBADA');
      }
      if (res.resultado === 'INVALIDA') avisar.push({ id: String(o.emp_id), nombre: String(o.nombre || ''), det: res.detalle });
      n++;
    });
  } finally { lock.releaseLock(); }
  avisar.forEach(function (x) { registrarAlerta('LLAVE INVÁLIDA', x, 'Al reverificar: ' + x.det, {}, ''); });
  return { ok: true, revisadas: n };
}

/** Se ejecuta UNA vez a mano desde el editor (y lo intenta solo guardarConfig al encender). */
function llaveInstalarDisparador() {
  var ya = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'llaveReverificar'; });
  if (!ya) ScriptApp.newTrigger('llaveReverificar').timeBased().everyMinutes(15).create();
  return { ok: true, creado: !ya };
}

/**
 * Prueba de conexión: se ejecuta A MANO desde el editor. Autoriza el permiso de
 * conexiones externas (UrlFetchApp) y dice si el Worker responde con la clave.
 */
function llaveProbarVerificador() {
  var v = llaveLlamar_('/salud', {}, true);
  if (v.caido) throw new Error('El verificador no respondió: ' + v.error);
  if (!v.ok) throw new Error('El verificador respondió con error: ' + (v.error || JSON.stringify(v)));
  Logger.log('Verificador bien. Sitio (RP_ID): ' + v.rpId + ' · orígenes: ' + v.origenes);
  return v;
}

/* ───────────── Fichas y alta (acciones abiertas del celular) ───────────── */

/** 'llaveficha': la ficha para la próxima marca y las llaves de la persona. */
function llaveFicha(p) {
  var modo = llaveModo();
  if (modo === 'apagado') return { ok: true, modo: modo };
  var emp = buscarEmp(leerPersonal(), p.id || p.dni || p.ident || '');
  if (!emp || !emp.activo) return { ok: false, error: 'No encontramos a esa persona.', motivo: 'no_encontrado' };
  var mias = llaveFilas_().filter(function (k) { return String(k.emp_id) === emp.id; });
  // Esta acción es abierta (basta un id o un DNI): que alguien esté exento solo se
  // le dice a su propio celular aprobado, para no publicar a quién no se le pide huella.
  var cel = leerCelulares()[emp.id];
  var suyo = !!(cel && cel.disp && cel.disp === String(p.deviceId || ''));
  var r = { ok: true, modo: modo, ficha: llaveEmitirFicha_('M', emp.id, p.deviceId), ts: Date.now(),
           llaves: mias.filter(function (k) { return k.estado === 'APROBADA' || k.estado === 'PENDIENTE'; })
                       .map(function (k) { return { id: String(k.cred_id), estado: String(k.estado) }; }) };
  if (suyo && mias.some(function (k) { return k.estado === 'EXENTA'; })) r.exenta = true;
  return r;
}

/** 'llaveopciones': lo que el teléfono necesita para crear la llave. */
function llaveOpcionesAlta(p) {
  if (llaveModo() === 'apagado') return { ok: false, motivo: 'apagado', error: 'La verificación con huella no está activada.' };
  var emp = buscarEmp(leerPersonal(), p.id || p.dni || p.ident || '');
  if (!emp || !emp.activo) return { ok: false, error: 'No encontramos a esa persona.', motivo: 'no_encontrado' };
  var ficha = llaveEmitirFicha_('A', emp.id, p.deviceId);
  var mias = llaveFilas_().filter(function (k) { return String(k.emp_id) === emp.id && (k.estado === 'APROBADA' || k.estado === 'PENDIENTE'); });
  var nombre = String(emp.nombre || '').split(' ')[0] || emp.id;
  return { ok: true, ficha: ficha, publicKey: {
    challenge: llaveReto_(['ASIS1', 'A', ficha, emp.id, String(p.deviceId || '')].join('|')),
    rp: { name: 'Asistencia' },          // sin id: el navegador usa el dominio de la página
    // Identificador opaco: ni DNI, ni nombre completo, ni correo.
    user: { id: llaveB64u_(Utilities.computeHmacSha256Signature('usuario|' + emp.id, llaveSecreto_()).slice(0, 16)),
            name: 'asistencia-' + emp.id, displayName: 'Asistencia · ' + nombre },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    attestation: 'none', timeout: 120000,
    excludeCredentials: mias.map(function (k) { return { type: 'public-key', id: String(k.cred_id) }; })
  } };
}

/** 'llavealta': guarda la llave nueva como PENDIENTE. Nunca se aprueba sola. */
function llaveAlta(p) {
  var cfg = leerConfig();
  if (llaveModo(cfg) === 'apagado') return { ok: false, motivo: 'apagado', error: 'La verificación con huella no está activada.' };
  var emp = buscarEmp(leerPersonal(), p.id || p.dni || p.ident || '');
  if (!emp || !emp.activo) return { ok: false, error: 'No encontramos a esa persona.', motivo: 'no_encontrado' };
  var f = llaveLeerFicha_(p.ficha);
  if (!f || f.t !== 'A' || String(f.e) !== emp.id || String(f.d) !== String(p.deviceId || ''))
    return { ok: false, motivo: 'llave_invalida', error: 'El pedido de alta no corresponde. Vuelve a empezar.' };
  if (Date.now() - f.ts > LLAVE_MIN_FICHA_ALTA * 60000)
    return { ok: false, motivo: 'llave_vencida', error: 'Pasó demasiado tiempo. Vuelve a tocar «Activar huella».' };
  var v = llaveLlamar_('/registro', { attestationObject: p.attestationObject, clientDataJSON: p.clientDataJSON, credId: p.credId,
                                      retoEsperado: llaveReto_(['ASIS1', 'A', p.ficha, emp.id, String(p.deviceId || '')].join('|')) }, true);
  if (v.caido) return { ok: false, motivo: 'verificador', error: 'No pudimos registrar tu huella ahora. Inténtalo en unos minutos; tus marcas siguen como siempre.' };
  if (!v.ok) return { ok: false, motivo: 'llave_invalida', error: 'El teléfono no confirmó al dueño (' + (v.motivo || '') + '). Vuelve a intentarlo.' };

  // Desde qué sesión del panel (si la había abierta en ese navegador) y qué sitio:
  // sirven para que nadie apruebe lo que creó él mismo y para distinguir, si el
  // verificador dice «otro sitio», un Worker mal configurado de un sitio ajeno.
  var autor = usuarioDe(p);
  var origenAlta = '';
  try { origenAlta = String(JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(llavePad_(String(p.clientDataJSON)))).getDataAsString()).origin || ''); }
  catch (e) { origenAlta = ''; }
  var desdeAprobado = false;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var todas = llaveFilas_();
    if (todas.some(function (k) { return String(k.cred_id) === v.credId; })) return { ok: false, error: 'Esa huella ya estaba registrada.' };
    var pend = todas.filter(function (k) { return String(k.emp_id) === emp.id && k.estado === 'PENDIENTE'; }).length;
    if (pend >= LLAVE_MAX_PENDIENTES) return { ok: false, error: 'Ya tienes pedidos esperando a Administración. Pídele que los revise.' };
    var cel = leerCelulares()[emp.id];
    desdeAprobado = !!(cel && cel.disp) && cel.disp === String(p.deviceId || '');
    anexar(asegurarColumnas(LLAVE_HOJA, LLAVE_COLS), LLAVE_HOJA, LLAVE_COLS, {
      // Con apóstrofo: un texto que empieza con '-' o parece número lo convertiría Sheets.
      emp_id: emp.id, nombre: emp.nombre, cred_id: "'" + v.credId, clave_x: "'" + v.clave.x, clave_y: "'" + v.clave.y, alg: v.alg,
      aaguid: "'" + v.aaguid, proveedor: LLAVE_PROVEEDORES[v.aaguid] || 'otro o sin identificar',
      sincronizable: v.be ? 'SI' : 'NO', dispositivo: String(p.deviceId || ''), equipo: String(p.equipo || '').slice(0, 120),
      desde_celular_aprobado: desdeAprobado ? 'SI' : 'NO', creada: new Date(), estado: 'PENDIENTE',
      resuelto_por: '', resuelto_el: '', detalle: '',
      contador: Number(v.contador) || 0, creada_por: autor ? autor.usuario : '', origen: origenAlta.slice(0, 120)
    });
  } finally { lock.releaseLock(); }
  var texto = 'Pidió activar su huella' + (desdeAprobado ? ' desde su celular aprobado.' :
              ' desde un celular que NO es el suyo aprobado: aprobar solo con la persona delante.');
  var envio = avisarPorCorreo(cfg, 'Huella nueva por aprobar', emp.nombre + ': ' + texto + '\n\nEquipo: ' + (p.equipo || 'desconocido') +
                              '\n\nApruébala o recházala en el panel (Personal → Celulares vinculados).');
  registrarAlerta('HUELLA NUEVA POR APROBAR', emp, texto, p, envio);
  return { ok: true, estado: 'PENDIENTE', credId: v.credId,
           mensaje: 'Listo. Administración tiene que aprobar tu huella; hasta entonces marcas como siempre.' };
}

/* ───────────── Administración ───────────── */

/* ¿Puede x resolver la huella de emp? Usuario vinculado, nunca lo propio, y la lista. */
function llavePuedeResolver(p, emp, cfg) {
  var x = usuarioDe(p);
  if (!x || !x.empId) return { error: MSG_SIN_VINCULO };
  if (mismaPersona(x, emp)) return { error: 'No puedes resolver tu propia huella.' };
  var lista = String(cfg.llaveAprobadores || '').trim() ? 'llaveAprobadores' : 'casaAprobadores';
  if (!autorizadoPorLista(cfg, lista, x, emp, esAdministrador)) return { error: 'Tu usuario no está autorizado para aprobar huellas.' };
  return { x: x };
}

/**
 * 'llaveresolver': APROBAR | RECHAZAR | REVOCAR | EXENTAR | QUITAR_EXENCION.
 * Aprobar una llave revoca las anteriores de esa persona (una sola activa) y da
 * por buenas sus marcas que quedaron por revisar SOLO por esperar esa aprobación.
 */
function llaveResolver(p) {
  olvidar();
  var cfg = leerConfig();
  var dec = String(p.decision || '').toUpperCase();
  if (['APROBAR', 'RECHAZAR', 'REVOCAR', 'EXENTAR', 'QUITAR_EXENCION'].indexOf(dec) < 0) return { ok: false, error: 'Decisión desconocida.' };
  var emp = null, emps = leerPersonal();
  for (var q = 0; q < emps.length; q++) if (emps[q].id === String(p.empId || '')) emp = emps[q];
  if (!emp) return { ok: false, error: 'No encontramos a esa persona.' };
  var auth = llavePuedeResolver(p, emp, cfg);
  if (auth.error) return { ok: false, motivo: 'no_autorizado', error: auth.error };
  var firma = firmaDe(auth.x), credId = String(p.credId || ''), marcas = 0;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var h = asegurarColumnas(LLAVE_HOJA, LLAVE_COLS);
    var datos = h.getDataRange().getValues(), cab = datos[0].map(String), cambios = 0;
    var cE = cab.indexOf('emp_id'), cC = cab.indexOf('cred_id'), cS = cab.indexOf('estado');
    var poner = function (fila, campos) {
      for (var k in campos) if (campos.hasOwnProperty(k) && cab.indexOf(k) >= 0) h.getRange(fila + 1, cab.indexOf(k) + 1).setValue(celda_(campos[k]));
      cambios++;
    };
    var sello = function (o) { o.resuelto_por = firma; o.resuelto_el = new Date(); return o; };
    if (dec === 'APROBAR') {
      // Solo si esa llave existe y espera: si no, nada se cambia por error.
      var fila = null;
      for (var j = 1; j < datos.length; j++)
        if (String(datos[j][cE]) === emp.id && String(datos[j][cC]) === credId && String(datos[j][cS]) === 'PENDIENTE') fila = j;
      if (fila === null) return { ok: false, error: 'Esa huella no está esperando aprobación.' };
      // Nadie aprueba una huella que salió de su propio celular o de su propia sesión
      // del panel: sería activar una huella a nombre de otro y aprobársela uno mismo.
      var deAqui = llaveCreadaPor_(auth.x, datos[fila], cab);
      if (deAqui) return { ok: false, motivo: 'no_autorizado', error: 'Esa huella se activó ' + deAqui + ': la tiene que aprobar otra persona.' };
    }
    if (dec === 'EXENTAR') {
      if (datos.some(function (d, i) { return i > 0 && String(d[cE]) === emp.id && String(d[cS]) === 'EXENTA'; }))
        return { ok: false, error: 'Esa persona ya está exenta.' };
      anexar(h, LLAVE_HOJA, LLAVE_COLS, sello({ emp_id: emp.id, nombre: emp.nombre, estado: 'EXENTA', creada: new Date(),
                                                detalle: String(p.motivo || '').slice(0, 200) }));
      cambios++;
    } else {
      for (var i = 1; i < datos.length; i++) {
        if (String(datos[i][cE]) !== emp.id) continue;
        var est = String(datos[i][cS]), esta = credId && String(datos[i][cC]) === credId;
        if (dec === 'QUITAR_EXENCION' && est === 'EXENTA') poner(i, sello({ estado: 'SIN_EXENCION' }));
        if (dec === 'APROBAR' && esta && est === 'PENDIENTE') poner(i, sello({ estado: 'APROBADA' }));
        // La huella anterior NO se retira al aprobar la nueva: se retira sola cuando la
        // persona marque con la nueva (llaveTrasVerificada_). Así un error al aprobar
        // no deja a nadie rechazado con su propia huella.
        if (dec === 'APROBAR' && !esta && est === 'APROBADA') poner(i, { detalle: 'se retira cuando use su huella nueva' });
        if (dec === 'RECHAZAR' && esta && est === 'PENDIENTE') poner(i, sello({ estado: 'RECHAZADA', detalle: String(p.motivo || '').slice(0, 200) }));
        if (dec === 'REVOCAR' && esta && (est === 'APROBADA' || est === 'PENDIENTE'))
          poner(i, sello({ estado: 'REVOCADA', detalle: String(p.motivo || '').slice(0, 200) }));
      }
    }
    if (!cambios) return { ok: false, error: 'No había nada que cambiar con esa decisión.' };
    if (dec === 'APROBAR') {
      marcas = quitarMotivoRevision(function (o) {
        if (String(o.emp_id) !== emp.id || String(o.llave) !== 'LLAVE_PENDIENTE') return false;
        try { return String(JSON.parse(o.llave_prueba).c) === credId; } catch (e) { return false; }
      }, [LLAVE_CODIGO.LLAVE_PENDIENTE], 'huella aprobada por ' + firma);
    }
  } finally { lock.releaseLock(); }
  registrarAlerta('HUELLA ' + ({ APROBAR: 'APROBADA', RECHAZAR: 'RECHAZADA', REVOCAR: 'REVOCADA', EXENTAR: 'EXENTA',
                                  QUITAR_EXENCION: 'SIN EXENCIÓN' })[dec], emp,
    dec + ' por ' + firma + (credId ? ' (huella ' + credId.slice(0, 10) + '…)' : '') + (p.motivo ? ': ' + String(p.motivo).slice(0, 120) : '') +
    (marcas ? '. ' + marcas + ' marca(s) quedan aprobadas.' : '.'), {}, '');
  return { ok: true, decision: dec, cambios: cambios, marcasAprobadas: marcas };
}

/**
 * ¿Salió esta huella del celular o de la sesión de quien aprueba? Devuelve el texto
 * del motivo o ''. Se mira: la sesión del panel abierta al activarla, su celular
 * vinculado (también el que espera aprobación), los aparatos de sus propias huellas
 * y los celulares desde los que marcó hace poco.
 */
function llaveCreadaPor_(x, fila, cab) {
  var c = function (k) { var i = cab.indexOf(k); return i >= 0 ? String(fila[i] == null ? '' : fila[i]) : ''; };
  if (c('creada_por') && c('creada_por') === String(x.usuario)) return 'con tu sesión del panel abierta';
  var disp = c('dispositivo');
  if (!disp) return '';
  var cel = leerCelulares()[x.empId];
  if (cel && (cel.disp === disp || cel.pend === disp)) return 'desde tu celular';
  if (llaveFilas_().some(function (k) { return String(k.emp_id) === String(x.empId) && String(k.dispositivo) === disp; }))
    return 'desde el celular de tu propia huella';
  if (filasUltimas(HOJA.mar, COLS.mar, 400).some(function (m) { return String(m.emp_id) === String(x.empId) && String(m.dispositivo) === disp; }))
    return 'desde un celular con el que tú marcaste';
  return '';
}

/** Para el panel (arranque de administración): las llaves sin la parte pública. */
function llavesParaPanel() {
  return llaveFilas_().map(function (k) {
    var c = k.creada ? new Date(k.creada).getTime() : 0, r = k.resuelto_el ? new Date(k.resuelto_el).getTime() : 0;
    return { empId: String(k.emp_id), nombre: String(k.nombre || ''), credId: String(k.cred_id || ''), estado: String(k.estado || ''),
             proveedor: String(k.proveedor || ''), sincronizable: String(k.sincronizable) === 'SI', equipo: String(k.equipo || ''),
             dispositivo: String(k.dispositivo || ''), desdeAprobado: String(k.desde_celular_aprobado) === 'SI',
             creada: c || 0, resueltoPor: String(k.resuelto_por || ''), resueltoEl: r || 0, detalle: String(k.detalle || ''),
             creadaPor: String(k.creada_por || '') };
  });
}

/* ───────────── Piezas ───────────── */

function llaveFilas_() {
  if (!libro().getSheetByName(LLAVE_HOJA)) return [];
  return filas(LLAVE_HOJA, LLAVE_COLS).filter(function (k) { return k.emp_id !== '' && k.emp_id != null; });
}

function llaveSecreto_() {
  var pr = PropertiesService.getScriptProperties();
  var s = pr.getProperty('LLAVE_SECRETO');
  if (s) return s;
  // Con candado: dos pedidos a la vez crearían dos secretos y las fichas del
  // primero dejarían de valer. (llaveParaMarca lo crea antes del candado de marcar.)
  var lock = LockService.getScriptLock();
  var tengo = lock.tryLock(15000);
  try {
    s = pr.getProperty('LLAVE_SECRETO');
    if (!s) {
      s = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
      pr.setProperty('LLAVE_SECRETO', s);
    }
  } finally { if (tengo) lock.releaseLock(); }
  return s;
}

function llaveEmitirFicha_(tipo, empId, deviceId) {
  var datos = { v: 1, t: tipo, e: String(empId), d: String(deviceId || ''), ts: Date.now(),
                n: Utilities.getUuid().replace(/-/g, '') };
  var cuerpo = llaveB64u_(Utilities.newBlob(JSON.stringify(datos)).getBytes());
  return cuerpo + '.' + llaveMac_(cuerpo);
}

function llaveMac_(cuerpo) { return llaveB64u_(Utilities.computeHmacSha256Signature('ficha|' + cuerpo, llaveSecreto_())); }

function llaveLeerFicha_(ficha) {
  var partes = String(ficha || '').split('.');
  if (partes.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(partes[0]) || !partes[1]) return null;
  if (!llaveIguales_(llaveMac_(partes[0]), partes[1])) return null;
  try {
    var f = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(llavePad_(partes[0]))).getDataAsString());
    return (f && typeof f.ts === 'number') ? f : null;
  } catch (e) { return null; }
}

/** Desafío = SHA-256 del texto, en base64url sin relleno (así lo devuelve el navegador). */
function llaveReto_(texto) {
  return llaveB64u_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8));
}

function llaveB64u_(bytes) { return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, ''); }
function llavePad_(s) { return s + '==='.slice((s.length + 3) % 4); }

function llaveIguales_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function llaveDuracion_(ms) {
  var min = Math.round(ms / 60000);
  return min < 120 ? min + ' min' : Math.round(min / 60) + ' h';
}

/** 'AAAA-MM-DD' + 'HH:mm' de Lima → milisegundos (Perú no cambia de hora). */
function llaveMsLima_(fecha, hora) {
  var f = String(fecha || '').match(/^(\d{4})-(\d{2})-(\d{2})$/), h = String(hora || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!f || !h) return NaN;
  return Date.UTC(+f[1], +f[2] - 1, +f[3], +h[1], +h[2]) + 5 * 3600000;
}

/**
 * Consulta al Worker. UrlFetchApp no admite un tiempo límite propio, así que el
 * límite se hace con una pausa: si una consulta falla o tarda más de
 * LLAVE_SEG_LENTO, las marcas de los próximos LLAVE_SEG_PAUSA segundos no
 * consultan (quedan SIN_COMPROBAR y se reverifican). `forzar` (alta y
 * reverificación) consulta igual y, si sale bien, levanta la pausa.
 */
function llaveLlamar_(ruta, cuerpo, forzar) {
  var pr = PropertiesService.getScriptProperties();
  var url = pr.getProperty('LLAVE_VERIFICADOR_URL'), clave = pr.getProperty('LLAVE_VERIFICADOR_CLAVE');
  if (!url || !clave) return { caido: true, error: 'verificador sin configurar' };
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  if (!forzar && cache) {
    var pausa = null;
    try { pausa = cache.get('llave_pausa'); } catch (e) { pausa = null; }
    if (pausa) return { caido: true, error: 'en pausa tras una falla (' + pausa + ')' };
  }
  var t0 = Date.now(), fallo = '', res = null;
  try {
    var r = UrlFetchApp.fetch(String(url).replace(/\/$/, '') + ruta, {
      method: 'post', contentType: 'application/json', headers: { 'X-Clave': clave },
      payload: JSON.stringify(cuerpo), muteHttpExceptions: true, followRedirects: false });
    if (r.getResponseCode() !== 200) fallo = 'HTTP ' + r.getResponseCode();
    else res = JSON.parse(r.getContentText());
  } catch (e) {
    fallo = String((e && e.message) || e).slice(0, 120);
  }
  var lento = Date.now() - t0 > LLAVE_SEG_LENTO * 1000;
  if (cache) {
    try {
      if (fallo || lento) cache.put('llave_pausa', fallo || 'lento', LLAVE_SEG_PAUSA);
      else if (forzar) cache.remove('llave_pausa');
    } catch (e) { }
  }
  return fallo ? { caido: true, error: fallo } : (res || { caido: true, error: 'respuesta vacía' });
}

/* ══════════════════════════════════════════════════════════════
   PUNTO FIJO DE MARCAJE EN RECEPCIÓN («KIOSCO»)
   Un equipo de la empresa en la entrada: la persona escribe su DNI, el equipo le
   toma una foto en ese momento y marca su entrada o su salida.

   Interruptor `controlKiosco` (Config), APAGADO de fábrica. Apagado: no se crea
   ninguna hoja, columna ni carpeta, ningún equipo puede marcar y el celular
   funciona como siempre. Lo único que se puede hacer apagado es dejar listo el
   equipo (alta desde el panel), para que el día que se encienda ya esté andando.

   Cómo se reconoce al equipo: Administración lo da de alta y recibe un código de
   un solo uso (15 minutos). El equipo cambia ese código por un secreto largo, que
   queda solo en él. Aquí se guarda su huella (SHA-256), nunca el secreto: ni
   leyendo la hoja se puede fabricar una marca de kiosco. Dar de baja el equipo lo
   corta al instante. Una marca con origen KIOSCO escrita por cualquier otro pedido
   se registra como una marca normal de celular (ver marcar()).

   La hora es siempre la del servidor. El equipo no guarda marcas para después: si
   no hay conexión lo dice en pantalla y no registra nada, porque una hora puesta
   por el aparato se podría inventar. Para eso está «permitir celulares hoy».

   La foto va a una carpeta privada de Drive aparte, se sube ANTES del candado y,
   si Drive falla, la marca se guarda igual y queda POR_REVISAR. No se compara la
   cara con nada: la mira una persona de Administración si hay una duda. Se borra
   sola a los KIOSCO_DIAS_FOTO días (disparador diario kioscoBorrarFotos).

   Con el interruptor encendido y un equipo activo en su sede, la ENTRADA en oficina
   ya no se marca desde el celular (motivo usa_kiosco). Siguen con el celular: las
   salidas, quien no es PRESENCIAL, quien tiene un tramo desde casa, «Trabajar desde
   casa» aprobado, una gestión externa aprobada ese día (con controlGestion encendido)
   o una comisión de servicio, y las sedes sin equipo.

   Opción kioscoSalida (servidor 39; ausente o vacía = NO, exactamente lo de antes). Con
   SI, la SALIDA también va al equipo, con las mismas excepciones que la entrada y dos más,
   para que nadie se quede sin dónde marcarla:
     · la entrada que esa salida cierra se marcó con el celular por una excepción (tramo
       desde casa, casa, gestión, día de campo, comisión), aunque la excepción ya terminó
       (turno de anoche con casa aprobada, tramo desde casa que acabó hace un rato);
     · el equipo no le ofrecería la salida en este momento (kioscoToca_ distinto de SALIDA
       o RECIEN): entonces decide marcar() como siempre (duplicado, sin entrada, etc.).
   La salida de la cola (sin señal) nunca se pierde: queda POR_REVISAR (KIOSCO_DIFERIDO),
   salvo la anterior a que se encendiera la opción (KIOSCO_SALIDA_DESDE). La salida
   DECLARADA de un día pasado se mira con su fecha y hora: si le tocaba el equipo, queda
   POR_REVISAR igual (KIOSCO_DIFERIDO); nunca se rechaza. La marca manual y las salidas que
   escribe el servidor al aprobar un permiso («Olvidé marcar mi salida») no pasan por aquí. Quien ya se fue sin
   pasar por el equipo pide «Olvidé marcar mi salida».

   Permisos de Google: usa los que el proyecto ya tenía (Drive, disparadores,
   propiedades, correo). No agrega ninguno.

   Va al final de Codigo.gs por lo mismo que la huella: el flujo de publicación
   solo reemplaza archivos que ya existen en el proyecto.
   ══════════════════════════════════════════════════════════════ */

var KIOSCO_HOJA = 'Kioscos';
/* REGLA de siempre: una columna nueva va al final. */
var KIOSCO_COLS = ['id','nombre','sede','estado','codigo_hash','codigo_vence','secreto_hash',
                   'creado','creado_por','activado','equipo','baja_el','baja_por'];
/* Se agregan al final de Marcajes, detrás de las de la huella, con la primera marca del equipo.
     foto    → OK | SIN_FOTO (el equipo no la tomó) | FALLO (Drive no la guardó)
     foto_id → el archivo en Drive; nunca sale del servidor */
var KIOSCO_COLS_MAR = ['foto','foto_id'];
function colsKioscoMar() { return colsLlaveMar().concat(KIOSCO_COLS_MAR); }

var KIOSCO_MIN_CODIGO = 15;          // minutos que vale el código de alta
var KIOSCO_MAX_FALLOS = 10;          // códigos equivocados en 15 min: se deja de probar
var KIOSCO_MIN_RECIEN = 10;          // tras marcar, el equipo no ofrece otra marca por 10 min
var KIOSCO_DIAS_FOTO = 90;           // días que se conservan las fotos
var KIOSCO_MAX_FOTO = 1500000;       // caracteres de la foto en texto (la del equipo ronda los 60 mil)
var KIOSCO_ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 32, sin las que se confunden (I, O, 0, 1)
var KIOSCO_NO = { ok: false, motivo: 'kiosco_no_autorizado',
                  error: 'Este equipo no está dado de alta. Avisa a Administración.' };
var KIOSCO_APAGADO = { ok: false, motivo: 'kiosco_apagado',
                       error: 'El marcaje en este equipo todavía no está encendido. Marca desde tu celular.' };
var KIOSCO_SIN_PERSONA = { ok: false, motivo: 'no_encontrado',
                           error: 'No encontramos ese DNI. Revísalo o avisa a Administración.' };

/* ───────────── El equipo ───────────── */

function kioscoHuella_(tipo, texto) {
  return llaveB64u_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'kiosco|' + tipo + '|' + texto));
}

/** Las filas de Kioscos con su número de fila. Si la hoja no existe, no la crea. */
function kioscoFilas_() {
  if (!libro().getSheetByName(KIOSCO_HOJA)) return [];
  return filas(KIOSCO_HOJA, KIOSCO_COLS).map(function (k, i) { k._fila = i + 2; return k; })
    .filter(function (k) { return k.id !== '' && k.id != null; });
}

function kioscoEscribir_(fila, campos) {
  var h = hoja(KIOSCO_HOJA, KIOSCO_COLS), cab = cabDe(KIOSCO_HOJA, KIOSCO_COLS);
  for (var k in campos) {
    if (!campos.hasOwnProperty(k)) continue;
    var c = cab.indexOf(k);
    if (c < 0) throw new Error('A la hoja ' + KIOSCO_HOJA + ' le falta la columna ' + k);
    h.getRange(fila, c + 1).setValue(campos[k] === '' ? '' : "'" + campos[k]);
  }
}

/** Equipos activos: [{id, sede}]. En la memoria compartida (sin huellas ni nombres).
    Cuenta recién con su primer contacto: si al activarlo se perdió la respuesta, nadie
    tiene su secreto, y exigirlo dejaría a todos sin dónde marcar. */
function kioscosActivos_() {
  return memo('memo_kio', function () {
    var pr = PropertiesService.getScriptProperties();
    return kioscoFilas_().filter(function (k) { return String(k.estado) === 'ACTIVO' && !!pr.getProperty('KIOSCO_VISTO_' + k.id); })
      .map(function (k) { return { id: String(k.id), sede: String(k.sede || 'PRINCIPAL') }; });
  });
}

/**
 * ¿El pedido viene de un equipo dado de alta? Devuelve su fila o null. Lee la hoja
 * (no la memoria): una baja corta al equipo en el pedido siguiente.
 */
function kioscoDe_(p) {
  var id = String(p.kiosco || ''), secreto = String(p.secreto || '');
  if (!id || !/^[0-9a-f]{64}$/.test(secreto)) return null;
  var h = kioscoHuella_('secreto', id + '|' + secreto), suyo = null;
  kioscoFilas_().forEach(function (k) {
    if (String(k.id) === id && String(k.estado) === 'ACTIVO' && String(k.secreto_hash) &&
        llaveIguales_(String(k.secreto_hash), h)) suyo = k;
  });
  if (suyo) kioscoVisto_(id);
  return suyo;
}

/* Último contacto del equipo, para que el panel muestre si está vivo. Cada 5 min como mucho. */
function kioscoVisto_(id) {
  try {
    var pr = PropertiesService.getScriptProperties(), k = 'KIOSCO_VISTO_' + id, ahora = new Date().getTime(), antes = Number(pr.getProperty(k)) || 0;
    if (ahora - antes > 5 * 60000) pr.setProperty(k, String(ahora));
    if (!antes) olvidar();          // su primer contacto: desde ahora se le exige a la gente
  } catch (e) { }
}

function kioscoSede_(cfg, sede) {
  var s = sedesDe({ sede: 'TODAS' }, cfg).filter(function (x) { return x.id === sede; })[0];
  return s ? s.nombre : sede;
}

/* ───────────── Administración: alta, baja, emergencia, lista ───────────── */

/** Da de alta un equipo: devuelve el código de un solo uso que se escribe en él. */
function kioscoAlta(p) {
  olvidar();
  var cfg = leerConfig(), x = quienPide(p);
  var nombre = String(p.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  var sede = String(p.sede || 'PRINCIPAL');
  if (nombre.length < 3) return { ok: false, error: 'Ponle un nombre al equipo, por ejemplo «Recepción».' };
  if (!sedesDe({ sede: 'TODAS' }, cfg).some(function (s) { return s.id === sede; })) {
    return { ok: false, error: 'Esa sede no existe en Configuración.' };
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ahora = new Date().getTime(), todos = kioscoFilas_();
    if (todos.some(function (k) { return String(k.estado) === 'ACTIVO' && String(k.nombre).toLowerCase() === nombre.toLowerCase(); })) {
      return { ok: false, error: 'Ya hay un equipo activo con ese nombre. Dale de baja primero o usa otro nombre.' };
    }
    // Un solo código vigente a la vez: pedir otro anula el que no se usó
    todos.forEach(function (k) {
      if (String(k.estado) === 'PENDIENTE') kioscoEscribir_(k._fila, { estado: 'VENCIDO', codigo_hash: '' });
    });
    var h = asegurarColumnas(KIOSCO_HOJA, KIOSCO_COLS);
    var id = 'K' + ahora.toString(36) + Utilities.getUuid().replace(/-/g, '').slice(0, 6);
    var codigo = kioscoCodigo_(), t = ahoraISO();
    anexar(h, KIOSCO_HOJA, KIOSCO_COLS, {
      id: "'" + id, nombre: "'" + nombre, sede: "'" + sede, estado: 'PENDIENTE',
      codigo_hash: "'" + kioscoHuella_('codigo', codigo), codigo_vence: ahora + KIOSCO_MIN_CODIGO * 60000,
      secreto_hash: '', creado: "'" + t.fecha + ' ' + t.hora, creado_por: "'" + firmaDe(x),
      activado: '', equipo: '', baja_el: '', baja_por: ''
    });
    registrarAlerta('KIOSCO DADO DE ALTA', null, firmaDe(x) + ' pidió el código para el equipo «' + nombre + '» (' +
                    kioscoSede_(cfg, sede) + '). Vale ' + KIOSCO_MIN_CODIGO + ' minutos.', {}, '');
    return { ok: true, id: id, nombre: nombre, codigo: codigo.slice(0, 4) + '-' + codigo.slice(4), minutos: KIOSCO_MIN_CODIGO };
  } finally { lock.releaseLock(); }
}

/* Ocho letras al azar (40 bits). Salen de getUuid, que es criptográfico, y no de
   Math.random; se saltan los dígitos del UUID que son fijos (versión y variante). */
function kioscoCodigo_() {
  var u = Utilities.getUuid().replace(/-/g, ''), hex = u.slice(0, 12) + u.slice(20, 32), out = '';
  for (var i = 0; i < 8; i++) out += KIOSCO_ALFABETO.charAt(parseInt(hex.substr(i * 2, 2), 16) % 32);
  return out;
}

function kioscoBaja(p) {
  olvidar();
  var x = quienPide(p), id = String(p.id || '');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var k = kioscoFilas_().filter(function (f) { return String(f.id) === id; })[0];
    if (!k) return { ok: false, error: 'No se encontró ese equipo.' };
    if (String(k.estado) === 'BAJA') return { ok: true, yaEstaba: true };
    var t = ahoraISO();
    kioscoEscribir_(k._fila, { estado: 'BAJA', codigo_hash: '', secreto_hash: '', baja_el: t.fecha + ' ' + t.hora, baja_por: firmaDe(x) });
    registrarAlerta('KIOSCO DADO DE BAJA', null, firmaDe(x) + ' dio de baja el equipo «' + k.nombre + '». Ya no puede marcar.', {}, '');
    try { PropertiesService.getScriptProperties().deleteProperty('KIOSCO_VISTO_' + id); } catch (e) { }
    olvidar();                      // otro pedido pudo recordarlo activo mientras se escribía
    return { ok: true };
  } finally { lock.releaseLock(); }
}

/** Salida de emergencia: hoy se puede marcar la entrada desde el celular. Vence sola al acabar el día. */
function kioscoEmergencia(p) {
  var x = quienPide(p), cfg = leerConfig(), t = ahoraISO();
  if (!controlActivo(cfg, 'controlKiosco')) {
    return { ok: false, error: 'El punto fijo está apagado: los celulares ya pueden marcar.' };
  }
  var abrir = String(p.permitir) === 'true' || p.permitir === true;
  var motivo = String(p.motivo || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (abrir && motivo.length < 5) return { ok: false, error: 'Escribe en pocas palabras qué pasó con el equipo.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var dias = kioscoLibres_(), ya = dias[t.fecha];
    // «Reintentar» tras perderse la respuesta: ya quedó abierto, no se avisa otra vez
    if (abrir && ya && !ya.hasta && ya.por === firmaDe(x) && ya.motivo === motivo) return { ok: true, yaEstaba: true, libre: ya };
    if (abrir) dias[t.fecha] = { por: firmaDe(x), hora: t.hora, motivo: motivo };
    else if (!dias[t.fecha] || dias[t.fecha].hasta) return { ok: true, yaEstaba: true, libre: null };
    // Cerrarlo no borra quién lo abrió, y lo marcado hasta esta hora sigue valiendo
    else dias[t.fecha].hasta = t.hora;
    var corte = diaDespues(t.fecha, -20);
    Object.keys(dias).forEach(function (f) { if (f < corte) delete dias[f]; });
    PropertiesService.getScriptProperties().setProperty('KIOSCO_LIBRE', JSON.stringify(dias));
  } finally { lock.releaseLock(); }
  var ks = kioscoSalida_(cfg);
  var txt = abrir ? firmaDe(x) + ' permitió marcar ' + (ks ? 'la entrada y la salida' : 'la entrada') + ' desde el celular por hoy, ' + t.fecha + ', a las ' + t.hora + '. Motivo: ' + motivo
                  : firmaDe(x) + ' volvió a exigir el equipo de recepción a las ' + t.hora + ' del ' + t.fecha + '.';
  var envio = avisarPorCorreo(cfg, abrir ? (ks ? 'Hoy se permite marcar la entrada y la salida desde el celular' : 'Hoy se permite marcar la entrada desde el celular')
                                         : (ks ? 'La entrada y la salida vuelven al equipo de recepción' : 'La entrada vuelve al equipo de recepción'),
    txt + (abrir ? '\n\nEl permiso vence solo al terminar el día. La ubicación se sigue exigiendo como siempre.' : ''));
  registrarAlerta(abrir ? 'KIOSCO · CELULARES PERMITIDOS' : 'KIOSCO · CELULARES CERRADOS', null, txt, {}, envio);
  return { ok: true, libre: kioscoLibreHoy_() };
}

function kioscoLibres_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('KIOSCO_LIBRE') || '{}') || {}; }
  catch (e) { return {}; }
}
/** El permiso de emergencia que valía a esa fecha y hora, o null. */
function kioscoLibreEn_(fecha, hora) {
  var d = kioscoLibres_()[fecha];
  return d && (!d.hasta || aMin(hora) < aMin(d.hasta)) ? d : null;
}
function kioscoLibreHoy_() { var t = ahoraISO(); return kioscoLibreEn_(t.fecha, t.hora); }

/** Lo que el arranque le cuenta a la app: sedes con equipo y si hoy se permite el celular. */
function kioscoParaApp_() {
  var sedes = {};
  kioscosActivos_().forEach(function (k) { sedes[k.sede] = true; });
  return { sedes: Object.keys(sedes), libre: !!kioscoLibreHoy_() };
}

function kioscoLista() {
  var cfg = leerConfig(), props = {};
  try { props = PropertiesService.getScriptProperties().getProperties(); } catch (e) { props = {}; }
  var ahora = new Date().getTime();
  var out = kioscoFilas_().map(function (k) {
    var est = String(k.estado || '');
    if (est === 'PENDIENTE' && Number(k.codigo_vence) < ahora) est = 'VENCIDO';
    var v = Number(props['KIOSCO_VISTO_' + k.id]) || 0;
    return { id: String(k.id), nombre: String(k.nombre || ''), sede: String(k.sede || 'PRINCIPAL'),
             sedeNombre: kioscoSede_(cfg, String(k.sede || 'PRINCIPAL')), estado: est,
             creado: fechaHoraTexto(k.creado), creadoPor: String(k.creado_por || ''), activado: fechaHoraTexto(k.activado),
             equipo: String(k.equipo || ''), bajaEl: fechaHoraTexto(k.baja_el), bajaPor: String(k.baja_por || ''),
             visto: v ? Utilities.formatDate(new Date(v), TZ, 'yyyy-MM-dd HH:mm') : '',
             vistoMin: v ? Math.max(0, Math.round((ahora - v) / 60000)) : null };
  });
  var purga = null;
  try { purga = JSON.parse(props.KIOSCO_PURGA || 'null'); } catch (e) { purga = null; }
  return { ok: true, kioscos: out, sinDni: kioscoSinDni_(), libre: kioscoLibreHoy_(), disparador: kioscoHayDisparador_(), purga: purga, dias: KIOSCO_DIAS_FOTO };
}

/* ───────────── El equipo: activación, estado, persona y marca ───────────── */

/** El equipo cambia el código por su secreto. Es la única vez que el secreto sale del servidor. */
function kioscoActivar(p) {
  var codigo = String(p.codigo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  var h = kioscoHuella_('codigo', codigo), equipo = String(p.equipo || '').slice(0, 120), k = null, secreto = '';
  var buscar = function () {
    var ahora = new Date().getTime();
    return codigo.length !== 8 ? null : kioscoFilas_().filter(function (f) {
      return String(f.estado) === 'PENDIENTE' && Number(f.codigo_vence) >= ahora && llaveIguales_(String(f.codigo_hash), h);
    })[0] || null;
  };
  // Un código equivocado ni toma el candado (lo necesitan las marcas) ni cierra el paso al
  // bueno: cualquiera podía mandar diez inventados y dejar sin activar el equipo.
  // Adivinarlo no es posible: son 40 bits y vale 15 minutos.
  var no = function () {
    var cache = CacheService.getScriptCache(), fallos = Number(cache.get('kiosco_fallos')) || 0;
    cache.put('kiosco_fallos', String(fallos + 1), 900);
    return { ok: false, motivo: 'codigo', error: fallos >= KIOSCO_MAX_FALLOS
      ? 'Demasiados intentos con códigos que no valen. Pide un código nuevo en el panel.'
      : 'Ese código no vale o ya venció. Pide uno nuevo en el panel.' };
  };
  if (!buscar()) return no();
  olvidar();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    k = buscar();                   // dos a la vez con el mismo código: solo uno
    if (!k) return no();
    secreto = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
    var t = ahoraISO();
    kioscoEscribir_(k._fila, { estado: 'ACTIVO', codigo_hash: '', secreto_hash: kioscoHuella_('secreto', k.id + '|' + secreto),
                               activado: t.fecha + ' ' + t.hora, equipo: equipo });
  } finally { lock.releaseLock(); }
  CacheService.getScriptCache().remove('kiosco_fallos');
  registrarAlerta('KIOSCO ACTIVADO', null, 'El equipo «' + k.nombre + '» quedó listo para marcar. Lo dio de alta ' + k.creado_por + '.',
                  { equipo: equipo }, '');
  // La carpeta y el disparador se preparan aquí para que la primera marca no espere
  try { kioscoCarpeta_(); } catch (e) { }
  try { kioscoInstalarDisparador(); } catch (e) { }
  return { ok: true, id: String(k.id), secreto: secreto, nombre: String(k.nombre) };
}

/** Para el reloj de la pantalla y para saber si el equipo puede marcar. */
function kioscoEstado(p) {
  var k = kioscoDe_(p);
  if (!k) return KIOSCO_NO;
  var cfg = leerConfig();
  return { ok: true, nombre: String(k.nombre), empresa: String(cfg.empresa || ''), encendido: controlActivo(cfg, 'controlKiosco'),
           ahora: new Date().getTime() };
}

/* Solo por documento completo, nunca por código interno, teléfono o correo. */
function kioscoPersona_(p) {
  var d = String(p.dni || '');
  if (!KIOSCO_DNI.test(d)) return null;
  var e = leerPersonal().filter(function (x) { return x.activo && kioscoDni_(x) === d; });
  return e.length === 1 ? e[0] : null;
}
var KIOSCO_DNI = /^\d{8,9}$/;
/* Un DNI que empieza con 0 y se escribió a mano en la hoja queda con 7 dígitos */
function kioscoDni_(emp) { var d = String(emp.dni || ''); return d.length === 7 ? '0' + d : d; }

/**
 * Los presenciales a los que el equipo no puede reconocer: sin DNI, con uno que no tiene
 * 8 o 9 dígitos, o repetido. A ellos no se les exige el equipo: se quedarían sin dónde marcar.
 */
function kioscoSinDni_() {
  var act = leerPersonal().filter(function (e) { return e.activo; }), n = {};
  act.forEach(function (e) { var d = kioscoDni_(e); n[d] = (n[d] || 0) + 1; });
  return act.filter(function (e) {
    var d = kioscoDni_(e);
    return e.modalidad === 'PRESENCIAL' && (!KIOSCO_DNI.test(d) || n[d] > 1);
  }).map(function (e) { return e.id; });
}

/** Nombre corto, qué le toca y qué conviene decirle. Nada más: ni horas, ni cargo, ni área. */
function kioscoConsultar(p) {
  if (!kioscoDe_(p)) return KIOSCO_NO;
  var cfg = leerConfig();
  if (!controlActivo(cfg, 'controlKiosco')) return KIOSCO_APAGADO;
  var emp = kioscoPersona_(p);
  if (!emp) return KIOSCO_SIN_PERSONA;
  var todos = filasUltimas(HOJA.mar, COLS.mar, 400), toca = kioscoToca_(emp, cfg, todos), a = kioscoAviso_(emp, cfg, todos, toca);
  return { ok: true, nombre: nombreCorto(emp.nombre), toca: toca, ya: a.ya, pregunta: a.pregunta };
}

/**
 * Lo que evita el toque equivocado, porque el equipo ofrece un solo botón:
 *   ya        ENTRADA (hoy ya la tiene) o LLEGADA (la avisó con un permiso). Sin esto, quien
 *             vuelve a probar a las 9:20 tocaba SALIDA y su salida de verdad ya no entraba.
 *   pregunta  true: antes del botón se pregunta «¿ya te vas?» (falta más de una hora para su
 *             salida) o «¿estás llegando recién?» (3 horas tarde o casi al final del día: la
 *             misma regla de confirmarEntradaTardia en la app).
 */
function kioscoAviso_(emp, cfg, todos, toca) {
  var out = { ya: '', pregunta: false };
  if (toca !== 'ENTRADA' && toca !== 'SALIDA') return out;
  var t = ahoraISO(), m = aMin(t.hora), prog = leerProgramacion(), h = horarioDe(emp, t.fecha, cfg, prog);
  if (toca === 'ENTRADA') {
    if (!h || !h.in || !h.out || esEntradaNocturna(emp, t.fecha, t.hora, cfg, prog)) return out;
    // Llega a la hora de su gestión aprobada: ya se sabe por qué
    var conGestion = controlActivo(cfg, 'controlGestion') && leerPermisos().some(function (x) {
      return x.tipo === 'GESTION' && x.estado === 'APROBADO' && String(x.empId) === emp.id && x.fecha === t.fecha &&
             x.hora && m <= aMin(x.hora) + 120;
    });
    out.pregunta = !conGestion && (m - aMin(inicioParaEntrada(h, m)) >= 180 || (aMin(h.out) > aMin(h.in) && m >= aMin(h.out) - 60));
    return out;
  }
  var entro = todos.some(function (x) {
    return String(x.emp_id) === emp.id && String(x.tipo) === 'ENTRADA' && fechaTexto(x.fecha) === t.fecha && aMin(horaTexto(x.hora)) <= m;
  });
  out.ya = entro ? 'ENTRADA' : llegadaPorPermisoHoy(emp, t.fecha, t.hora) ? 'LLEGADA' : '';
  if (!out.ya || !h || !h.out) return out;              // cierra el turno de anoche, o no tiene horario hoy
  var fin = aMin(finParaSalida(h, m));
  if (cruzaMedianoche(h) && fin < m) fin += 1440;
  out.pregunta = fin - m > 60;
  return out;
}

/**
 * Qué le toca marcar a esta persona ahora: ENTRADA, SALIDA, COMPLETA (ya terminó
 * el día) o RECIEN (acaba de marcar: sin esto, un segundo toque por costumbre
 * registraría una salida a las 9:01). Son las mismas reglas con las que marcar()
 * acepta o rechaza; aquí se adelantan para poner el botón correcto.
 */
function kioscoToca_(emp, cfg, todos) {
  var t = ahoraISO(), hoy = t.fecha, ayer = diaDespues(hoy, -1), prog = leerProgramacion();
  var ahora = new Date().getTime(), suyas = [];
  todos.forEach(function (m, i) {
    if (String(m.emp_id) !== emp.id) return;
    suyas.push({ m: m, i: i, f: fechaTexto(m.fecha), h: horaTexto(m.hora), tipo: String(m.tipo) });
  });
  suyas.sort(function (a, b) { return a.f < b.f ? -1 : a.f > b.f ? 1 : (aMin(a.h) - aMin(b.h) || a.i - b.i); });

  // Recién marcó: cuenta también la hora de la marca, no solo cuándo se escribió (una
  // marca vieja que sale ahora de la cola de su celular no frena la entrada de hoy).
  var ventana = KIOSCO_MIN_RECIEN * 60000;
  var recien = suyas.some(function (x) {
    var o = String(x.m.origen || 'APP');
    if (o !== 'APP' && o !== 'KIOSCO') return false;
    var escrita = ahora - new Date(x.m.ts_servidor).getTime();
    if (!(escrita >= 0 && escrita < ventana)) return false;
    return Math.abs(ahora - llaveMsLima_(x.f, x.h)) < ventana + 60000 || String(x.m.motivo || '').indexOf(CIERRE_NOCHE) >= 0;
  });
  if (recien) return 'RECIEN';

  var noche = tramoNocturnoAbierto(emp, hoy, t.hora, todos, cfg, prog);
  if (noche && noche.fecha) return 'SALIDA';

  var delDia = [], conNocturna = false;
  suyas.forEach(function (x) {
    if (x.f !== hoy) return;
    if (x.tipo === 'ENTRADA' && esEntradaNocturna(emp, hoy, x.h, cfg, prog)) conNocturna = true;
    else delDia.push(x);
  });
  var ult = delDia[delDia.length - 1];
  if (ult && ult.tipo === 'ENTRADA') return 'SALIDA';
  if (esEntradaNocturna(emp, hoy, t.hora, cfg, prog)) return conNocturna ? 'COMPLETA' : 'ENTRADA';

  if (!ult) {
    // Turno que entró anoche (desde las 21:00) y sale hoy, hasta 4 horas después de su fin
    var deAyer = suyas.filter(function (x) { return x.f === ayer; }), u = deAyer[deAyer.length - 1];
    if (u && u.tipo === 'ENTRADA' && aMin(u.h) >= 21 * 60) {
      var madrugada = esEntradaNocturna(emp, ayer, u.h, cfg, prog);
      var h = horarioDe(emp, madrugada ? hoy : ayer, cfg, prog);
      if (h && h.out && (madrugada || cruzaMedianoche(h)) && aMin(t.hora) <= aMin(h.out) + 240) return 'SALIDA';
    }
    return llegadaPorPermisoHoy(emp, hoy, t.hora) ? 'SALIDA' : 'ENTRADA';
  }
  // Lo último fue una salida: ¿queda otro tramo? (la misma regla de marcar)
  var sig = segmentoEn(prog, emp.id, hoy, t.hora, true);
  if (sig && aMin(t.hora) > aMin(ult.h) && aMin(sig.entrada) >= aMin(ult.h) - 60) return 'ENTRADA';
  // Hoy solo tiene salidas: la del turno de anoche (22:00 a 06:00) o la que quedó al borrarle
  // una entrada. La de hoy falta, y marcar() la acepta. Recién salido de la noche no se le ofrece.
  if (!delDia.some(function (x) { return x.tipo === 'ENTRADA'; }) && !conNocturna && !llegadaPorPermisoHoy(emp, hoy, t.hora)) {
    var previas = suyas.filter(function (x) { return x.f === ayer; }), p = previas[previas.length - 1];
    if (!(p && p.tipo === 'ENTRADA' && aMin(t.hora) - aMin(ult.h) < 240)) return 'ENTRADA';
  }
  return 'COMPLETA';
}

/** La marca del equipo. Única puerta por la que marcar() recibe su segundo argumento. */
function kioscoMarcar(p) {
  var k = kioscoDe_(p);
  if (!k) return KIOSCO_NO;
  var cfg = leerConfig();
  if (!controlActivo(cfg, 'controlKiosco')) return KIOSCO_APAGADO;
  var emp = kioscoPersona_(p);
  if (!emp) return KIOSCO_SIN_PERSONA;
  var tipo = String(p.tipo || '').toUpperCase(), cid = String(p.cid || '');
  var mal = { ok: false, motivo: 'pedido', error: 'No se pudo registrar. Vuelve a empezar.' };
  if ((tipo !== 'ENTRADA' && tipo !== 'SALIDA') || !/^K[A-Za-z0-9]{10,40}$/.test(cid)) return mal;

  var corto = nombreCorto(emp.nombre), todos = filasUltimas(HOJA.mar, COLS.mar, 400);
  // El mismo toque que llega otra vez porque se perdió la respuesta: ya está guardado
  for (var i = todos.length - 1; i >= 0; i--) {
    if (String(todos[i].cid) !== cid) continue;
    if (String(todos[i].emp_id) !== emp.id) return mal;
    return { ok: true, duplicado: true, nombre: corto, tipo: String(todos[i].tipo),
             hora: Utilities.formatDate(new Date(todos[i].ts_servidor), TZ, 'HH:mm') };
  }
  var toca = kioscoToca_(emp, cfg, todos);
  if (toca !== tipo) return { ok: false, motivo: 'no_toca', toca: toca, nombre: corto, error: 'Tu marca ya cambió. Vuelve a escribir tu DNI.' };

  // Fuera del candado: subir una foto tarda uno o dos segundos
  var foto = kioscoGuardarFoto_(p.foto, emp, tipo, ahoraISO(), cfg);
  var codigo = foto.estado === 'FALLO' ? 'KIOSCO_FOTO_FALLO' : foto.estado === 'SIN_FOTO' ? 'KIOSCO_SIN_FOTO'
             : (String(p.oscura) === 'true' || p.oscura === true) ? 'KIOSCO_FOTO_OSCURA' : '';
  var r = null, t = ahoraISO();
  try {
    r = marcar({ id: emp.id, tipo: tipo, cid: cid, gps: 'kiosco', origen: 'KIOSCO', equipo: 'Equipo fijo · ' + k.nombre },
               { sede: String(k.sede || 'PRINCIPAL'), codigo: codigo, foto: foto.estado, fotoId: foto.id || '' });
  } catch (e) {
    // Google falló: puede haber sido justo después de escribirla. Solo se tira si no quedó
    var quedo = true;
    try {
      SpreadsheetApp.flush();
      quedo = filasUltimas(HOJA.mar, COLS.mar, 400).some(function (x) { return String(x.cid) === cid; });
    } catch (e2) { }
    if (foto.id && !quedo) kioscoTirarFoto_(foto.id);
    throw e;
  }
  // No se registró (o ya estaba): la foto no tiene a qué marca pertenecer
  if (foto.id && !(r && r.ok && !r.duplicado)) kioscoTirarFoto_(foto.id);
  if (!r.ok) return { ok: false, motivo: r.motivo || 'error', error: r.error || 'No se pudo registrar.' };
  return { ok: true, duplicado: !!r.duplicado, nombre: corto, tipo: String(r.marcaje.tipo),
           hora: r.duplicado ? r.marcaje.hora : t.hora, revisar: !!codigo };
}

/* ───────────── Al marcar desde el celular ───────────── */

/* El origen de un pedido que no viene del equipo. KIOSCO escrito a mano (con cualquier
   mayúscula, tilde o espacio) o cualquier cosa que no sea una palabra simple (una
   fórmula de la hoja que termine mostrando KIOSCO) pasa a ser una marca de celular. */
function origenSinKiosco_(o) {
  if (o === undefined || o === null || o === '') return o;
  var s = sinTildes(String(o)).toUpperCase();
  return (!/^[A-Z_]+$/.test(s) || s.replace(/_/g, '') === 'KIOSCO') ? 'APP' : o;
}

/**
 * ¿La entrada (y, con kioscoSalida, la salida) de esta persona va en el equipo de
 * recepción? Se llama en marcar() antes del celular y del GPS, para que un intento
 * rechazado no vincule celulares ni mande avisos. Devuelve null (sigue como siempre),
 * {rechazo}, {codigo} (motivo de revisión) o {nota} (día con permiso de emergencia).
 * marTodos: las marcas recientes que marcar() ya lee (solo se piden para una salida).
 */
function kioscoRegla_(emp, p, cfg, marTodos) {
  var salida = String(p.tipo || '').toUpperCase() === 'SALIDA';
  if (!controlActivo(cfg, 'controlKiosco') || (salida && !kioscoSalida_(cfg))) return null;

  // La misma fecha y hora con las que marcar() la va a registrar
  var t = ahoraISO(), fecha = t.fecha, hora = t.hora;
  // La salida de un día pasado que se declara después (DECLARADO, la misma condición con la que marcar() la acepta):
  // el equipo ya no puede marcarla, así que no se rechaza; se mira con SU fecha y hora y, si le tocaba el equipo,
  // queda por revisar como una de la cola (antes pasaba limpia, con la hora que la persona quisiera)
  var declarada = salida && p.origen === 'DECLARADO' && !!p.fecha && String(p.fecha) < t.fecha;
  if (!kioscoDebe_(emp, cfg, p)) return null;
  var diferido = (String(p.diferido) === 'true' || p.diferido === true) && !!p.fecha && !!p.hora;
  if (declarada) {
    var hm = String(p.hora || '').replace(/^'/, '').match(/^(\d{1,2}):(\d{2})/);
    fecha = String(p.fecha); hora = hm ? ('0' + hm[1]).slice(-2) + ':' + hm[2] : '23:59';
    diferido = true;
  } else if (diferido && String(p.fecha) <= t.fecha && String(p.fecha) >= diaDespues(t.fecha, -15)) {
    fecha = String(p.fecha); hora = String(p.hora).slice(0, 5);
  }
  if (kioscoExento_(emp, fecha, hora, cfg, leerProgramacion(), leerPermisos())) return null;

  var libre = kioscoLibreEn_(fecha, hora);
  if (libre) return { nota: 'Celular permitido por ' + libre.por + ' (equipo de recepción: ' + libre.motivo + ')' };
  var marcas = salida ? (marTodos ? marTodos() : filasUltimas(HOJA.mar, COLS.mar, 400)) : null;
  // Salida que cierra una entrada marcada con el celular por una excepción, aunque ya terminó
  if (salida && kioscoEntradaExenta_(emp, fecha, hora, cfg, marcas, leerProgramacion(), leerPermisos())) return null;
  if (diferido) {
    // De antes de que empezara la regla: es una marca de las de siempre
    var desde = '', desdeS = '';
    try {
      var pr = PropertiesService.getScriptProperties();
      desde = pr.getProperty('KIOSCO_DESDE') || '';
      if (salida) desdeS = pr.getProperty('KIOSCO_SALIDA_DESDE') || '';
    } catch (e) { desde = ''; desdeS = ''; }
    if (desdeS > desde) desde = desdeS;
    if (desde && fecha + ' ' + hora < desde) return null;
    // Una marca de la cola nunca se pierde (principio de v27): se guarda por revisar
    return { codigo: 'KIOSCO_DIFERIDO' };
  }
  // La programación y los permisos vienen de la memoria: antes de rechazar se releen las
  // hojas, por si la jefatura acaba de ponerle un tramo desde casa (lo mismo que con el
  // GPS) o de aprobarle la gestión externa.
  try {
    var progH = leerProgramacionDeHoja(), permH = leerPermisosDeHoja();
    if (kioscoExento_(emp, fecha, hora, cfg, progH, permH)) return null;
    if (salida && kioscoEntradaExenta_(emp, fecha, hora, cfg, marcas, progH, permH)) return null;
  } catch (e) { }
  // Salida: solo se rechaza si el equipo se la ofrece ahora (o en minutos, tras marcar). Si no, decide
  // marcar() como siempre: nadie queda con el celular cerrado y el equipo sin su botón.
  if (salida) {
    var toca = kioscoToca_(emp, cfg, marcas);
    if (toca !== 'SALIDA' && toca !== 'RECIEN') return null;
  }
  return { rechazo: { ok: false, motivo: 'usa_kiosco',
                      error: salida ? 'Tu salida se marca en el equipo de recepción. Si el equipo no funciona, avisa a Administración.'
                                    : 'Tu entrada se marca en el equipo de recepción. Si el equipo no funciona, avisa a Administración.' } };
}

/* ¿La salida también va al equipo? Solo con kioscoSalida = SI (como cualquier interruptor). Ausente o vacía, NO. */
function kioscoSalida_(cfg) { return controlActivo(cfg, 'kioscoSalida'); }

/* La entrada que cierra esta salida (la última de hoy o de ayer sin una salida después, hasta esta
   hora) se marcó con el celular y en su momento estaba eximida del equipo. Ejemplos: tramo desde
   casa que ya terminó, turno de anoche con «Trabajar desde casa» aprobado para ayer. */
function kioscoEntradaExenta_(emp, fecha, hora, cfg, todos, prog, permisos) {
  var ayer = diaDespues(fecha, -1), hasta = fecha + ' ' + String(hora).slice(0, 5), suyas = [];
  (todos || []).forEach(function (m, i) {
    if (String(m.emp_id) !== emp.id) return;
    var f = fechaTexto(m.fecha), h = horaTexto(m.hora), c = f + ' ' + h;
    if ((f === fecha || f === ayer) && c <= hasta) suyas.push({ m: m, c: c, i: i, f: f, h: h });
  });
  suyas.sort(function (a, b) { return a.c < b.c ? -1 : a.c > b.c ? 1 : a.i - b.i; });
  var u = suyas[suyas.length - 1];
  if (!u || String(u.m.tipo) !== 'ENTRADA' || String(u.m.origen || 'APP') === 'KIOSCO') return false;
  return kioscoExento_(emp, u.f, u.h, cfg, prog, permisos);
}

/* Presencial y con un equipo activo en su sede. Sin equipos activos no se exige a nadie. */
function kioscoDebe_(emp, cfg, p) {
  if (String(emp.modalidad || 'PRESENCIAL') !== 'PRESENCIAL') return false;
  var con = kioscosActivos_().map(function (k) { return k.sede; });
  if (!con.length) return false;
  var suyas = sedesDe(emp, cfg).map(function (s) { return s.id; });
  var conEquipo = suyas.filter(function (s) { return con.indexOf(s) >= 0; });
  if (!conEquipo.length) return false;
  if (kioscoSinDni_().indexOf(emp.id) >= 0) return false;      // el equipo no lo reconocería
  if (conEquipo.length === suyas.length) return true;
  // Va a varias sedes y alguna no tiene equipo: decide dónde está (la más cercana). Sin
  // ubicación no se sabe, y en el fundo no hay equipo: lo resuelve la regla del GPS.
  var u = ubicacionEnSedes(emp, cfg, p.lat, p.lng);
  return !!u.sede && con.indexOf(u.sede) >= 0;
}

/* La misma regla que kioscoExige() en la app. Eximir del equipo no exime de la ubicación:
   eso lo sigue decidiendo marcar() (la gestión, desde una hora antes de la indicada). */
function kioscoExento_(emp, fecha, hora, cfg, prog, permisos) {
  var tramo = segmentoEn(prog, emp.id, fecha, hora, true);
  if (tramo && tramo.modalidad === 'REMOTO') return true;
  var aprobado = function (tipo) {
    return permisos.some(function (x) {
      return x.estado === 'APROBADO' && x.tipo === tipo && String(x.empId) === emp.id && x.fecha === fecha;
    });
  };
  if (aprobado('CASA')) return true;
  var em = casaEmergenciaVigente(cfg, emp.id, fecha, permisos);       // etapa 6; apagado, null
  if (em && !em.previa) return true;
  if (controlActivo(cfg, 'controlGestion') && aprobado('GESTION')) return true;
  if (controlActivo(cfg, 'controlCampo') && aprobado('CAMPO')) return true;           // día de campo
  return leerAusencias().some(function (a) {
    return String(a.empId) === emp.id && a.tipo === 'COMISION' && a.desde <= fecha && a.hasta >= fecha;
  });
}

/* Al guardar Configuración con el interruptor encendido: desde cuándo rige la regla
   (antes = ya estaba encendido) y el borrado diario de las fotos. */
function kioscoTrasConfig_(antes) {
  var t = ahoraISO();
  if (!antes) { try { PropertiesService.getScriptProperties().setProperty('KIOSCO_DESDE', t.fecha + ' ' + t.hora); } catch (e) { } }
  try { kioscoInstalarDisparador(); } catch (e) { }
}

/* ───────────── Las fotos ───────────── */

/** {estado: OK | SIN_FOTO | FALLO, id}. Nunca lanza: una foto no puede tumbar una marca. */
function kioscoGuardarFoto_(dataUrl, emp, tipo, t, cfg) {
  var s = String(dataUrl || ''), pre = 'data:image/jpeg;base64,';
  if (!s || s.length > KIOSCO_MAX_FOTO || s.indexOf(pre) !== 0) return { estado: 'SIN_FOTO' };
  var bytes = null;
  try { bytes = Utilities.base64Decode(s.slice(pre.length)); } catch (e) { bytes = null; }
  // Los primeros bytes de todo JPEG (en Apps Script los bytes van de -128 a 127)
  if (!bytes || bytes.length < 500 || (bytes[0] & 255) !== 255 || (bytes[1] & 255) !== 216) return { estado: 'SIN_FOTO' };
  try {
    // Nombre de la persona (nunca el DNI) primero: en la carpeta del día, ordenar por nombre junta las fotos de cada una
    var nombre = nombreParaArchivo_(emp) + ' · ' + t.fecha + ' ' + t.hora.replace(':', '') + ' ' + tipo + ' (' + emp.id + ').jpg';
    var f = kioscoCarpetaDia_(t.fecha).createFile(Utilities.newBlob(bytes, 'image/jpeg', nombre));
    return { estado: 'OK', id: f.getId() };
  } catch (e) {
    kioscoAvisoFoto_(cfg, emp, String((e && e.message) || e).slice(0, 160));
    return { estado: 'FALLO' };
  }
}

/* Un solo aviso por hora: si Drive cae a las 9 fallan todas las fotos a la vez. */
function kioscoAvisoFoto_(cfg, emp, error) {
  try {
    var c = CacheService.getScriptCache();
    if (c.get('kiosco_foto_aviso')) return;
    c.put('kiosco_foto_aviso', '1', 3600);
    var envio = avisarPorCorreo(cfg, 'Las fotos del equipo de recepción no se están guardando',
      'Google Drive no guardó la foto de una marca. Las marcas SÍ se registran y quedan por revisar.\n\nDetalle: ' + error);
    registrarAlerta('KIOSCO · FOTO SIN GUARDAR', emp, 'Drive no guardó la foto (' + error + '). La marca se registró por revisar.', {}, envio);
  } catch (e) { }
}

function kioscoTirarFoto_(id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { } }

/* La carpeta recordada en esa propiedad; null solo si de verdad hay que crear otra: está en la
   papelera, o Drive lleva más de CARPETA_ESPERA_MS sin abrirla ni una vez. Un tropiezo pasajero de
   Drive no es lo mismo que una carpeta borrada, y el texto del error no los distingue: se reintenta
   una vez y, si sigue, se lanza el error (la foto vuelve a intentarse o la marca queda sin foto y por
   revisar). Antes de darla por perdida se insiste dos veces más, con pausas más largas: dos tropiezos
   sueltos separados por más de una hora no crean otra. */
var CARPETA_ESPERA_MS = 3600000;      // una hora
function carpetaPorId_(pr, prop, id) {
  var error = null, ahora = new Date().getTime(), f = null, vencida = false;
  for (var v = 0; v < (vencida ? 4 : 2); v++) {
    try {
      var c = DriveApp.getFolderById(id), tirada = c.isTrashed();
      if (pr.getProperty(prop + '_FALLA')) pr.deleteProperty(prop + '_FALLA');
      return tirada ? null : c;
    } catch (e) {
      error = e;
      if (!f) { f = String(pr.getProperty(prop + '_FALLA') || '').split('|'); vencida = f[0] === id && ahora - Number(f[1]) > CARPETA_ESPERA_MS; }
      if (v < (vencida ? 3 : 1)) Utilities.sleep(v ? 1000 * v : 300);
    }
  }
  if (vencida) return null;      // el aviso queda hasta que la nueva funcione: si crearla falla, no se espera otra hora
  if (f[0] !== id) pr.setProperty(prop + '_FALLA', id + '|' + ahora);
  throw new Error('Drive no abrió la carpeta de las fotos: ' + String((error && error.message) || error).slice(0, 120));
}

/* La carpeta raíz. Se recuerda por su id y NO se busca por nombre: la copia de
   prueba puede vivir en la misma cuenta, y por el nombre escribiría en la otra. */
function kioscoCarpeta_() {
  var pr = PropertiesService.getScriptProperties(), id = pr.getProperty('KIOSCO_CARPETA');
  var c = id ? carpetaPorId_(pr, 'KIOSCO_CARPETA', id) : null;
  if (c) return c;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var otra = pr.getProperty('KIOSCO_CARPETA');
    if (otra && otra !== id) return DriveApp.getFolderById(otra);
    var nueva = DriveApp.createFolder('Asistencia · Fotos del equipo de recepción (' + libro().getName() + ')');
    if (!kioscoPrivada_(nueva)) { try { nueva.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.EDIT); } catch (e) { } }
    if (!kioscoPrivada_(nueva)) { nueva.setTrashed(true); throw new Error('la carpeta de fotos no quedó privada'); }
    pr.setProperty('KIOSCO_CARPETA', nueva.getId());
    return nueva;
  } finally { lock.releaseLock(); }
}
/* El nombre de la persona para el nombre de un archivo: sin tildes ni signos (ni / ni comillas), hasta 50 letras */
function nombreParaArchivo_(emp) {
  // Sin números largos: si alguien cargó el DNI dentro del nombre en Personal, no llega al archivo
  var n = sinTildes(String(emp && emp.nombre || '')).replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/\d{5,}/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50).trim();
  return n || 'Sin nombre';
}
function kioscoPrivada_(c) { return String(c.getSharingAccess()) === String(DriveApp.Access.PRIVATE); }

/* Una subcarpeta por día: borrar un día es una sola operación. Si dos marcas a la
   vez crean dos del mismo día no pasa nada, el borrado las recorre todas. */
function kioscoCarpetaDia_(fecha) {
  var raiz = kioscoCarpeta_(), pr = PropertiesService.getScriptProperties(), d = null;
  try { d = JSON.parse(pr.getProperty('KIOSCO_DIA') || 'null'); } catch (e) { d = null; }
  if (d && d.fecha === fecha && d.raiz === raiz.getId()) {
    try { var c = DriveApp.getFolderById(d.id); if (!c.isTrashed()) return c; } catch (e) { }
  }
  var ya = raiz.getFoldersByName(fecha), dia = ya.hasNext() ? ya.next() : raiz.createFolder(fecha);
  pr.setProperty('KIOSCO_DIA', JSON.stringify({ fecha: fecha, id: dia.getId(), raiz: raiz.getId() }));
  return dia;
}

/** Administración pide ver la foto de una marca: por el id de la marca, nunca por el del archivo. */
function kioscoFoto(p) {
  var id = String(p.id || ''), m = marcasRecientes(6000).filas.filter(function (x) { return String(x.id) === id; })[0];
  // Por la foto y no por el origen: una marca corregida pasa a CORREGIDO y su foto es la misma
  if (!id || !m || !(String(m.origen) === 'KIOSCO' || m.foto_id)) return { ok: false, error: 'Esa marca no es del equipo de recepción.' };
  if (!m.foto_id) return { ok: false, motivo: 'sin_foto', error: 'Esta marca se guardó sin foto.' };
  try {
    var f = DriveApp.getFileById(String(m.foto_id));
    if (f.isTrashed() || fechaTexto(m.fecha) < diaDespues(ahoraISO().fecha, -KIOSCO_DIAS_FOTO)) throw new Error('borrada');
    return { ok: true, foto: 'data:image/jpeg;base64,' + Utilities.base64Encode(f.getBlob().getBytes()) };
  } catch (e) {
    return { ok: false, motivo: 'sin_foto', error: 'La foto ya no está: se borran a los ' + KIOSCO_DIAS_FOTO + ' días.' };
  }
}

function kioscoHayDisparador_() {
  try { return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'kioscoBorrarFotos'; }); }
  catch (e) { return false; }
}
/** Se instala solo al activar un equipo o encender el interruptor; también se puede ejecutar a mano. */
function kioscoInstalarDisparador() {
  if (kioscoHayDisparador_()) return { ok: true, creado: false };
  ScriptApp.newTrigger('kioscoBorrarFotos').timeBased().everyDays(1).atHour(3).create();
  return { ok: true, creado: true };
}

/**
 * Cada madrugada: a la papelera los días con más de KIOSCO_DIAS_FOTO (Google vacía
 * la papelera a los 30 días). Funciona también con el interruptor apagado: lo ya
 * tomado se tiene que borrar igual. De paso comprueba que nadie compartió la carpeta.
 */
function kioscoBorrarFotos() {
  var pr = PropertiesService.getScriptProperties(), id = pr.getProperty('KIOSCO_CARPETA');
  if (!id) return { ok: true, borrados: 0 };
  var t = ahoraISO(), corte = diaDespues(t.fecha, -KIOSCO_DIAS_FOTO), n = 0, problema = '', t0 = new Date().getTime();
  try {
    var raiz = DriveApp.getFolderById(id), viejas = [], dias = raiz.getFolders();
    while (dias.hasNext()) {
      var d = dias.next(), f = String(d.getName());
      if (/^\d{4}-\d{2}-\d{2}$/.test(f) && f < corte && !d.isTrashed()) viejas.push(d);
    }
    for (var i = 0; i < viejas.length; i++) {
      if (new Date().getTime() - t0 > 240000) break;      // sigue mañana: Apps Script corta a los 6 min
      viejas[i].setTrashed(true); n++;
    }
    if (!kioscoPrivada_(raiz) || raiz.getEditors().length || raiz.getViewers().length) {
      problema = 'La carpeta de fotos está compartida con alguien. Debe ser privada: quita el acceso en Google Drive.';
    }
  } catch (e) {
    problema = 'No se pudieron borrar las fotos de más de ' + KIOSCO_DIAS_FOTO + ' días: ' + String((e && e.message) || e).slice(0, 160);
  }
  pr.setProperty('KIOSCO_PURGA', JSON.stringify({ el: t.fecha + ' ' + t.hora, dias: n, problema: problema }));
  if (problema) {
    var envio = avisarPorCorreo(leerConfig(), 'Revisar las fotos del equipo de recepción', problema);
    registrarAlerta('KIOSCO · FOTOS', null, problema, {}, envio);
  }
  return { ok: !problema, borrados: n, problema: problema };
}


/* ══════════════════════════════════════════════════════════════
   INCIDENCIAS, ETAPA 4: EVIDENCIA (interruptores controlIncidencias y controlEvidencia)
   La foto de «No pude marcar» y de la emergencia en casa. Dos pasos: el pedido (que
   nunca depende de la foto) y después la foto, con su propio pedido (accion
   'evidencia'), guardada en Drive FUERA del candado; el candado se toma solo para
   escribir el id en la fila. Carpeta propia y privada, distinta de la de
   certificados, recordada por su id (la copia de prueba vive en la misma cuenta y por
   el nombre escribiría en la otra: el nombre lleva el de la hoja). Solo se ve desde el
   panel (accion 'verevidencia'), nunca en correos ni por «mios». Se borra a los
   evidenciaDias (90) desde calentar, salvo las pendientes y las de memorándum.
   Apagado: las dos acciones responden como una acción desconocida, igual que antes.
     evidenciaExigida   NO_PUDE_MARCAR,CASA_EMERGENCIA   dónde la app pide foto
     evidenciaPlazoH    24    horas para que llegue la foto; después, «sin evidencia»
     evidenciaLectores        usuarios que ven las fotos; vacía: casaAprobadores y
                              manualUsuarios (siempre, además, administración)
     evidenciaDias      90    días que se guarda la foto
   ══════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════
   INCIDENCIAS, ETAPA 6: B5, TRABAJO DESDE CASA POR EMERGENCIA
   Con controlIncidencias, controlEvidencia y controlCasa: el pedido de casa sin aviso (CASA_EMERGENCIA),
   pendiente y SIN aprobación previa, abre ese día la marca desde casa a su hora. Cada
   marca hecha fuera de la sede (o sin ubicación) queda POR_REVISAR con INCIDENCIA_CASA y
   su id va a marca_ids del pedido. Aprobar el pedido aprueba esas marcas; rechazarlo
   las borra con rastro (sin permiso es falta). Solo cuenta la entrada que sin ese pedido
   se habría bloqueado; la salida, que siempre se admite, no se marca ni se borra. Con aprobación previa (pasó el tope, otro
   celular) no abre nada: el intento se anota en intentos y, al aprobar, el panel puede
   escribir la jornada con el primer y el último intento. Apagado: null en todo.
   ══════════════════════════════════════════════════════════════ */
function casaEmergenciaVigente(cfg, empId, fecha, permisos) {
  if (!evidenciaActiva(cfg) || !controlActivo(cfg, 'controlCasa')) return null;
  return emergenciaPendiente_(empId, fecha, permisos);
}

/* El pedido de casa por emergencia pendiente de esa persona y día, sin mirar interruptores. */
function emergenciaPendiente_(empId, fecha, permisos) {
  var todos = permisos || leerPermisos();
  for (var i = todos.length - 1; i >= 0; i--) {
    var x = todos[i];
    if (String(x.empId) === String(empId) && x.fecha === fecha && x.tipo === 'CASA' && x.estado === 'PENDIENTE' &&
        codigoIncidencia(x) === 'CASA_EMERGENCIA') return { id: x.id, previa: !!x.requierePrevia };
  }
  return null;
}

/* ¿Hay un pedido de emergencia pendiente con esa marca anotada? (el que la resolverá) */
function pedidoDeLaMarca_(o) {
  var e = emergenciaPendiente_(o.emp_id, fechaTexto(o.fecha)), y = e ? permisoPorId_(e.id) : null;
  return !!y && listaDeCelda_(y.f.marca_ids).indexOf(String(o.id)) >= 0;
}

/* Agrega un texto a una columna de la solicitud (marca_ids, intentos), sin repetir. Toma el candado un instante. */
function agregarAPermiso_(id, col, texto) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return false; }
  try {
    return anotarEnFila_(permisoPorId_(id), col, texto);
  } catch (e) { return false; }
  finally { lock.releaseLock(); }
}

/* Lo mismo sobre una fila ya leída (permisoPorId_) y con el candado ya puesto. */
function anotarEnFila_(y, col, texto) {
  if (!y || y.cab.indexOf(col) < 0) return false;
  var antes = listaDeCelda_(y.f[col]);
  if (antes.indexOf(texto) >= 0) return true;
  var o = {}; o[col] = "'" + antes.concat([texto]).join(',');
  escribirCeldas_(y, o);
  olvidar();
  return true;
}
function listaDeCelda_(v) { return String(v || '').replace(/^'/, '').split(',').filter(function (s) { return s; }); }

/* Al resolver un CASA_EMERGENCIA (DENTRO del candado de resolverPermiso): aprobado, las marcas de
   ese día hechas desde casa pasan a APROBADA (si no les queda otro motivo); rechazado, las que ESE
   pedido abrió (marcaIds) se borran con alerta MARCAS BORRADAS y las demás no se tocan. */
function resolverMarcasCasa_(emp, fecha, decision, firma, marcaIds) {
  var coincide = function (o) {
    return String(o.emp_id) === String(emp.id) && fechaTexto(o.fecha) === fecha &&
           String(o.revision_motivo || '').split(',').indexOf('INCIDENCIA_CASA') >= 0;
  };
  if (decision === 'APROBADO') return quitarMotivoRevision(coincide, 'INCIDENCIA_CASA', 'casa por emergencia aprobada por ' + firma);
  var m = marcasRecientes(3000), rastro = [];
  for (var i = m.filas.length - 1; i >= 0; i--) {
    var o = m.filas[i];
    if (String(o.revision) !== 'POR_REVISAR' || !coincide(o) || marcaIds.indexOf(String(o.id)) < 0) continue;
    rastro.unshift(fecha + ' ' + horaTexto(o.hora) + ' ' + String(o.tipo) + ' a ' + (o.dist === '' ? '¿?' : o.dist) + ' m, celular ' +
                   String(o.dispositivo || '').slice(0, 12) + ' (id ' + String(o.id) + ')');
    m.h.deleteRow(o._fila);
  }
  if (rastro.length) {
    registrarAlerta('MARCAS BORRADAS', emp, rastro.length + ' marca(s) de trabajo desde casa por emergencia borradas al rechazar el pedido (' +
                    firma + '): ' + rastro.join('; '), {}, '');
  }
  return rastro.length;
}

/* Etapa 5 (controlEvidencia): un tramo publicado que empieza después de la última salida y a
   esta hora ya está dentro de tramoMargenMin (60). Apagado: false, la regla de siempre. */
function tramoEnMargen_(cfg, prog, empId, fecha, ultHora, hora) {
  if (!evidenciaActiva(cfg)) return false;
  var margen = numeroCfg(cfg, 'tramoMargenMin', 60, false), m = aMin(hora), u = aMin(ultHora);
  return segmentosDe(prog, empId, fecha).some(function (s) {
    return s.estado !== 'BORRADOR' && aMin(s.entrada) > u && m >= aMin(s.entrada) - margen && m < aMin(s.salida);
  });
}

var EVID_MAX_B64 = 409600;            // caracteres en base64 (~300 KB); el celular manda 80 a 150 KB
var EVID_MIN_VIEJA = 10;              // minutos: más vieja que eso al enviarse, «foto vieja»
var EVID_MAX_PURGA = 20;              // archivos a la papelera por vuelta de calentar
var EVID_MAX_INTENTOS = 3;            // días que se intenta con un archivo que Drive no deja borrar
var EVID_MAX_SEGUIDOS = 5;            // si fallan estos y no sale ninguno, Drive está caído: mañana se sigue
var EVID_CODIGOS = 'NO_PUDE_MARCAR,CASA_EMERGENCIA';

function accionDesconocida_(accion) { return { ok: false, error: 'Acción desconocida: ' + accion }; }
/* ¿A esa fila se le pidió la foto de la incidencia? (escrito al pedirla, ver cerrarIncidencia) */
function pidioFotoFila_(f) { return !!f && !!f.incidencia && /(^|,)FOTO(,|$)/.test(String(f.requiere_motivo || '')); }
function evidenciaExigidaCfg(cfg) { return listaCodigosCfg(cfg, 'evidenciaExigida', EVID_CODIGOS); }
function evidenciaPlazoHCfg(cfg) { return numeroCfg(cfg, 'evidenciaPlazoH', 24, true); }
function evidenciaDiasCfg(cfg) { return numeroCfg(cfg, 'evidenciaDias', 90, true); }

/* Una solicitud entera por su id, leída de la hoja (sin memoria): {h, cab, fila, f} o null. */
function permisoPorId_(id) {
  if (!id) return null;
  var h = hoja(HOJA.per, COLS.per), ultima = h.getLastRow();
  if (ultima < 2) return null;
  var datos = h.getRange(1, 1, ultima, anchoSeguro(h, 1)).getValues();
  var cab = datos[0].map(function (c) { return String(c == null ? '' : c).trim(); });
  var cId = cab.indexOf('id');
  for (var i = datos.length - 1; i >= 1; i--) {
    if (String(datos[i][cId]) !== String(id)) continue;
    var f = {};
    cab.forEach(function (c, j) { if (c) f[c] = datos[i][j]; });
    return { h: h, cab: cab, fila: i + 1, f: f };
  }
  return null;
}

/* Escribe columnas de esa fila (ya leída); las que la hoja no tenga se saltan. */
function escribirCeldas_(x, campos) {
  for (var k in campos) {
    var c = x.cab.indexOf(k);
    if (campos.hasOwnProperty(k) && c >= 0) x.h.getRange(x.fila, c + 1).setValue(celda_(campos[k]));
  }
}

/* '' si la foto sirve; si no, qué decirle a la persona. JPEG, PNG o WEBP de verdad. */
function evidenciaInvalida_(dataUrl) {
  var m = String(dataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) return 'La evidencia tiene que ser una foto (JPG, PNG o WEBP).';
  if (m[2].length > EVID_MAX_B64) return 'La foto pesa demasiado (más de 400 KB). Vuelve a tomarla.';
  var b;
  try { b = Utilities.base64Decode(m[2]); } catch (e) { return 'La foto no se pudo leer.'; }
  var u = function (i) { return b[i] & 255; };
  var esJpeg = u(0) === 0xff && u(1) === 0xd8 && u(2) === 0xff;
  var esPng = u(0) === 0x89 && u(1) === 0x50 && u(2) === 0x4e && u(3) === 0x47;
  var esWebp = u(0) === 0x52 && u(1) === 0x49 && u(2) === 0x46 && u(3) === 0x46 && u(8) === 0x57 && u(9) === 0x45;
  if (b.length < 500 || !(esJpeg || esPng || esWebp)) return 'La evidencia tiene que ser una foto (JPG, PNG o WEBP).';
  return '';
}

/* Lo que se anota de la foto para quien revisa: tamaño, hora según el celular y si es vieja. */
function metaEvidencia_(meta, b64, ahora) {
  var m = meta;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { m = {}; } }
  m = m || {};
  var kb = Math.round(String(b64 || '').length * 3 / 4 / 1024);
  var partes = [kb + ' KB'];
  var tomada = Number(m.tomada);
  if (tomada > 0 && isFinite(tomada)) {
    partes.push('foto de las ' + Utilities.formatDate(new Date(tomada), TZ, 'HH:mm') + ' del ' + Utilities.formatDate(new Date(tomada), TZ, 'dd/MM'));
    var min = Math.round((ahora.getTime() - tomada) / 60000);
    if (min > EVID_MIN_VIEJA) {
      partes.push('FOTO VIEJA (de ' + (min >= 2880 ? Math.floor(min / 1440) + ' días' : min >= 120 ? Math.floor(min / 60) + ' h' : min + ' min') + ' antes de enviarse)');
    }
  } else partes.push('sin hora de la foto');
  if (m.camara === true || String(m.camara) === 'true') partes.push('desde la cámara');
  return partes.join(' · ').slice(0, 200);
}

/* La carpeta privada de las evidencias. Por su id, nunca buscada por nombre. */
function evidenciaCarpeta_() {
  var pr = PropertiesService.getScriptProperties(), id = pr.getProperty('EVID_CARPETA');
  var c = id ? carpetaPorId_(pr, 'EVID_CARPETA', id) : null;
  if (c) return c;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var otra = pr.getProperty('EVID_CARPETA');
    if (otra && otra !== id) return DriveApp.getFolderById(otra);
    var nueva = DriveApp.createFolder('Asistencia · Evidencias de incidencias (' + libro().getName() + ')');
    if (!kioscoPrivada_(nueva)) { try { nueva.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.EDIT); } catch (e) { } }
    if (!kioscoPrivada_(nueva)) { nueva.setTrashed(true); throw new Error('la carpeta de evidencias no quedó privada'); }
    pr.setProperty('EVID_CARPETA', nueva.getId());
    return nueva;
  } finally { lock.releaseLock(); }
}

/* Un solo aviso por hora si Drive no guarda (a las 9 fallarían todas a la vez). */
function evidenciaAvisoFallo_(cfg, emp, error) {
  try {
    var c = CacheService.getScriptCache();
    if (c.get('evid_aviso')) return;
    c.put('evid_aviso', '1', 3600);
    var envio = avisarPorCorreo(cfg, 'Las fotos de las incidencias no se están guardando',
      'Google Drive no guardó la foto de una incidencia. El pedido SÍ está registrado; el celular vuelve a intentar ' +
      'la foto solo.\n\nDetalle: ' + error);
    registrarAlerta('EVIDENCIA SIN GUARDAR', emp, 'Drive no guardó la foto (' + error + '). El pedido está registrado.', {}, envio);
  } catch (e) { }
}

/**
 * La persona sube la foto de su incidencia: con su DNI, desde el MISMO celular que hizo el
 * pedido, dentro de evidenciaPlazoH. Repetir el envío no duplica nada. Lo que la app puede
 * reintentar (Drive caído) responde evidencia_fallo; lo demás es definitivo.
 */
function evidenciaSubir(p) {
  var cfg = leerConfig();
  olvidar();
  var x = permisoPorId_(String(p.id || ''));
  // Una foto que se pidió encendido y quedó en el celular todavía entra (dentro del plazo) si se apagó después
  if (!evidenciaActiva(cfg) && !gestionFotoObligatoria(cfg) && !(x && (pidioFotoFila_(x.f) || pideConstanciaFila_(x.f)))) return accionDesconocida_('evidencia');
  var emp = buscarEmp(leerPersonal(), p.ident || p.dni || '');
  if (!emp) return { ok: false, motivo: 'no_encontrado', error: 'No encontramos ese dato en el registro de personal.' };
  var id = String(p.id || ''), dev = String(p.deviceId || '');
  if (!x || String(x.f.emp_id) !== String(emp.id)) return { ok: false, motivo: 'evidencia_ajena', error: 'Esa solicitud no es tuya.' };
  var codigo = String(x.f.incidencia || ''), esConstancia = pideConstanciaFila_(x.f);
  if (!esConstancia && !pidioFotoFila_(x.f) && (!codigo || !evidenciaActiva(cfg) || evidenciaExigidaCfg(cfg).indexOf(codigo) < 0)) {
    return { ok: false, motivo: 'evidencia_no_aplica', error: 'Esa solicitud no lleva foto.' };
  }
  if (!mismoCelular_(x.f.dispositivo, dev)) {
    return { ok: false, motivo: 'evidencia_ajena', error: 'La foto se envía desde el mismo celular con el que hiciste el pedido.' };
  }
  if (x.f.evidencia) return { ok: true, duplicado: true, id: id };
  var ahora = new Date(), plazo = evidenciaPlazoHCfg(cfg), limite = limiteFoto_(x.f, plazo);
  if (limite && ahora.getTime() > limite.getTime()) {
    return { ok: false, motivo: 'evidencia_fuera_de_plazo',
             error: esConstancia && GESTION_FOTO_DESPUES && limite.getTime() !== x.f.ts_servidor.getTime() + plazo * 3600000
               ? 'La constancia se recibía hasta el final del día de la gestión. Avisa a quien la aprueba.'
               : 'Pasaron más de ' + plazo + ' horas desde el pedido: la foto ya no se recibe. RR.HH. ve tu pedido sin foto.' };
  }
  var malo = evidenciaInvalida_(p.foto);
  if (malo) return { ok: false, motivo: 'evidencia_invalida', error: malo };
  var m = String(p.foto).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  var meta = metaEvidencia_(p.meta, m[2], ahora);

  // Drive, FUERA del candado: tarda segundos y mientras tanto nadie podría marcar
  var archivoId = '';
  try {
    var ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg';
    // Nombre de la persona (pedido de Sistemas del 2026-12-23, para buscarla en Drive), fecha, id del pedido y su código; nunca el DNI
    var nombre = nombreParaArchivo_(emp) + ' · ' + fechaTexto(x.f.fecha) + ' ' + id + ' (' + emp.id + ').' + ext;
    archivoId = evidenciaCarpeta_().createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], nombre)).getId();
  } catch (e) {
    evidenciaAvisoFallo_(cfg, emp, String((e && e.message) || e).slice(0, 160));
    return { ok: false, motivo: 'evidencia_fallo', error: 'No se pudo guardar la foto ahora. Tu pedido está registrado; la foto se vuelve a enviar sola.' };
  }
  var lock = LockService.getScriptLock(), ya = false, perdido = false;
  try { lock.waitLock(20000); }
  catch (e) { kioscoTirarFoto_(archivoId); return { ok: false, motivo: 'evidencia_fallo', error: 'El servidor está ocupado. La foto se vuelve a enviar sola.' }; }
  try {
    var y = permisoPorId_(id);                                  // relectura: pudo cambiar mientras subía
    if (!y) perdido = true;
    else if (y.f.evidencia) ya = true;
    else {
      var t = ahoraISO();
      escribirCeldas_(y, { evidencia: "'" + archivoId, evidencia_el: "'" + t.fecha + ' ' + t.hora, evidencia_meta: meta });
    }
  } finally { lock.releaseLock(); }
  if (perdido || ya) kioscoTirarFoto_(archivoId);
  if (perdido) return { ok: false, motivo: 'evidencia_ajena', error: 'Esa solicitud ya no existe.' };
  if (ya) return { ok: true, duplicado: true, id: id };
  return { ok: true, id: id, evidencia: true };
}

/* ¿Puede ver las fotos? Administración siempre; además la lista evidenciaLectores o, vacía,
   quienes aprueban casa y cargan marcas manuales (RR.HH.). Nunca el usuario de servicio. */
function puedeVerEvidencia(cfg, x) {
  if (!x || x.rol === 'servicio') return false;
  if (esAdministrador(x)) return true;
  var lista = listaUsuarios(cfg.evidenciaLectores);
  if (!lista.length) lista = listaUsuarios(cfg.casaAprobadores).concat(listaUsuarios(cfg.manualUsuarios));
  return lista.indexOf(x.usuario) >= 0;
}

/** El panel pide ver la foto de una solicitud. Queda anotado quién y cuándo (evidencia_vista). */
function evidenciaVer(p) {
  var cfg = leerConfig();
  var fila = permisoPorId_(String(p.id || ''));
  // Apagados, una foto ya guardada se sigue pudiendo ver (con las mismas reglas de quién)
  var guardada = !!fila && !!fila.f.evidencia;
  if (!evidenciaActiva(cfg) && !gestionFotoObligatoria(cfg) && !guardada) return accionDesconocida_('verevidencia');
  var x = quienPide(p);
  if (!x) return NO_AUTORIZADO;
  var veInc = (evidenciaActiva(cfg) || guardada) && puedeVerEvidencia(cfg, x);
  var noVe = { ok: false, motivo: 'no_autorizado', error: 'Las fotos de las incidencias las ve RR.HH. (o quien indique Configuración).' };
  if (!veInc && !((gestionFotoObligatoria(cfg) || guardada) && puedeVerConstancia(cfg, x, null))) return noVe;
  if (!fila) return { ok: false, error: 'No encontré esa solicitud.' };
  if (pideConstanciaFila_(fila.f)) {
    if (!puedeVerConstancia(cfg, x, { id: String(fila.f.emp_id), nombre: String(fila.f.nombre || '') })) {
      return { ok: false, motivo: 'no_autorizado', error: 'La constancia de la gestión la ve Administración y quien la aprueba.' };
    }
  } else if (!veInc) return noVe;
  if (x.rol === 'area' && !enAmbito(ambitoDe(p), fila.f.emp_id)) return { ok: false, motivo: 'no_autorizado', error: 'Solo ves lo de tu equipo.' };
  var evid = String(fila.f.evidencia || '').replace(/^'/, '');
  if (!evid) return { ok: false, motivo: 'sin_foto', error: 'Esa solicitud no tiene foto.' };
  var dias = evidenciaDiasCfg(cfg);
  if (/^papelera/.test(evid)) return { ok: false, motivo: 'sin_foto', error: 'La foto ya se borró: se guardan ' + dias + ' días.' };
  var foto;
  try {
    var f = DriveApp.getFileById(evid);
    if (f.isTrashed()) throw new Error('borrada');
    var blob = f.getBlob();
    foto = 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes());
  } catch (e) {
    return { ok: false, motivo: 'sin_foto', error: 'La foto ya no está en Drive (se guardan ' + dias + ' días).' };
  }
  var t = ahoraISO();
  anotarVista_(fila.f.id, t.fecha + ' ' + t.hora + ' ' + x.usuario);
  return { ok: true, id: String(fila.f.id), foto: foto, meta: String(fila.f.evidencia_meta || ''),
           celular: String(fila.f.constancia_celular || '').split(' · ')[0],
           el: String(fila.f.evidencia_el || '').replace(/^'/, '') };
}

/* Agrega «fecha hora usuario» a evidencia_vista. Es una anotación: si no consigue el candado, no pasa nada. */
function anotarVista_(id, texto) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return false; }
  try {
    var y = permisoPorId_(id);
    if (!y || y.cab.indexOf('evidencia_vista') < 0) return false;
    var antes = String(y.f.evidencia_vista || '');
    escribirCeldas_(y, { evidencia_vista: (antes ? antes + '; ' : '') + texto });
    return true;
  } catch (e) { return false; }
  finally { lock.releaseLock(); }
}

/**
 * Limpieza (la llama calentar, una vez al día y hasta EVID_MAX_PURGA archivos por vuelta):
 * a la papelera de Drive las fotos de más de evidenciaDias, salvo las de solicitudes
 * pendientes y las de un memorándum por entregar o entregado. La celda queda «papelera
 * FECHA». Funciona también apagado: lo ya guardado se tiene que borrar igual. Sin la
 * carpeta (nunca se guardó una foto) no hace nada. Nunca lanza.
 * Termina siempre, diga lo que diga el error de Drive: cada archivo que falla se intenta una vez
 * al día y EVID_MAX_INTENTOS días; después la celda queda «papelera FECHA sin borrar ID» y sale
 * una sola alerta para que alguien lo borre a mano.
 */
function evidenciaPurgar_() {
  var pr = PropertiesService.getScriptProperties();
  if (!pr.getProperty('EVID_CARPETA')) return null;
  var t = ahoraISO();
  if (pr.getProperty('EVID_PURGA_DIA') === t.fecha) return null;
  var n = 0, problema = '', quedan = false, fallos = {}, fallaron = 0, cambio = false, perdidos = [], sinHoja = false;
  try { fallos = JSON.parse(pr.getProperty('EVID_PURGA_FALLOS') || '{}') || {}; } catch (e) { fallos = {}; }
  try {
    var cfg = leerConfig(), corte = diaDespues(t.fecha, -evidenciaDiasCfg(cfg));
    var h = hoja(HOJA.per, COLS.per), ultima = h.getLastRow();
    var datos = ultima < 2 ? [[]] : h.getRange(1, 1, ultima, anchoSeguro(h, 1)).getValues();
    var cab = datos[0].map(function (c) { return String(c == null ? '' : c).trim(); });
    var cE = cab.indexOf('evidencia'), cF = cab.indexOf('fecha'), cS = cab.indexOf('estado'), cM = cab.indexOf('memorandum');
    var borradas = [];
    if (cE >= 0) for (var i = 1; i < datos.length; i++) {
      var ev = String(datos[i][cE] || '').replace(/^'/, '');
      if (!ev || /^papelera/.test(ev) || !(fechaTexto(datos[i][cF]) < corte)) continue;
      if (String(datos[i][cS] || 'PENDIENTE') === 'PENDIENTE') continue;
      if (cM >= 0 && /^(CORRESPONDE|ENTREGADO)/.test(String(datos[i][cM] || ''))) continue;
      var fa = fallos[ev];
      if (fa && fa.d === t.fecha) continue;                      // hoy ya se intentó
      if (borradas.length + fallaron >= EVID_MAX_PURGA) { quedan = true; break; }
      var nota = '';
      try { DriveApp.getFileById(ev).setTrashed(true); }
      catch (e) {
        // Si el texto dice que ya no existe, listo (alguien lo borró a mano). Con cualquier otro, se cuenta el intento
        if (!/no existe|not found|no item|no se ha encontrado|no se encontr/i.test(String(e && e.message))) {
          problema = String((e && e.message) || e).slice(0, 160); fallaron++; cambio = true;
          var va = (fa ? Number(fa.n) || 0 : 0) + 1;
          if (va < EVID_MAX_INTENTOS) {
            fallos[ev] = { n: va, d: t.fecha };
            if (fallaron >= EVID_MAX_SEGUIDOS && !borradas.length) break;
            continue;
          }
          nota = ' sin borrar ' + ev;
        }
      }
      if (fa) { delete fallos[ev]; cambio = true; }
      borradas.push({ fila: i + 1, id: ev, nota: nota });
    }
    if (borradas.length) {
      var lock = LockService.getScriptLock();
      if (lock.tryLock(5000)) {
        try {
          borradas.forEach(function (b) {
            if (String(h.getRange(b.fila, cE + 1).getValue()).replace(/^'/, '') === b.id) { h.getRange(b.fila, cE + 1).setValue('papelera ' + t.fecha + b.nota); if (b.nota) perdidos.push(b.id); else n++; }
          });
        } finally { lock.releaseLock(); }
        olvidar();
      } else quedan = true;                                     // los archivos ya están en la papelera; la celda, en la próxima vuelta
    }
  } catch (e) { problema = String((e && e.message) || e).slice(0, 160); sinHoja = true; quedan = false; }
  try {
    if (cambio) pr.setProperty('EVID_PURGA_FALLOS', JSON.stringify(fallos));
    if (!quedan) pr.setProperty('EVID_PURGA_DIA', t.fecha);
    if (perdidos.length) {
      registrarAlerta('EVIDENCIAS · LIMPIEZA', null, 'Drive no dejó borrar ' + perdidos.length + ' foto(s) de más de los días configurados en ' +
                      EVID_MAX_INTENTOS + ' días de intentos. Bórralas a mano en Drive: ' + perdidos.slice(0, 10).join(', ') + '. Último error: ' + problema, {}, '');
    }
    // La limpieza entera no pudo correr (la hoja, los permisos de Drive): se dice una vez, no cada día
    if (sinHoja && !pr.getProperty('EVID_PURGA_AVISO')) {
      registrarAlerta('EVIDENCIAS · LIMPIEZA', null, 'La limpieza de fotos no pudo correr: ' + problema + '. Se vuelve a intentar cada día.', {}, '');
      pr.setProperty('EVID_PURGA_AVISO', t.fecha);
    } else if (!sinHoja && pr.getProperty('EVID_PURGA_AVISO')) pr.deleteProperty('EVID_PURGA_AVISO');
  } catch (e) { }
  return { borradas: n, problema: problema };
}

/* ===================== Incidencias, etapa 7 (B3): la consola ===================== */
/* Por persona ({empId, desde, hasta}): sus solicitudes del periodo leídas de la fila completa
   (sin coordenadas ni la foto: la foto se abre aparte con verevidencia), sus marcas por revisar
   y los contadores que usa el servidor para los topes. Sin empId, la vista del equipo: quién
   está en el tope, quién lo estuvo dos periodos seguidos y los memorándums por entregar.
   Administración y vista ven a todos; el jefe de área, solo su gente. Faltas y tardanzas no
   se calculan aquí: el panel usa el mismo cálculo de sus reportes. Apagado: desconocida. */
var CONSOLA_MAX_DIAS = 400;

function consola(p) {
  var cfg = leerConfig();
  if (!evidenciaActiva(cfg)) return accionDesconocida_('consola');
  var rol = rolDe(p);
  if (rol !== 'admin' && rol !== 'vista' && rol !== 'area') return NO_AUTORIZADO;
  var amb = rol === 'area' ? ambitoDe(p) : null;
  var x = quienPide(p), veFoto = !!x && puedeVerEvidencia(cfg, x);
  var hoy = ahoraISO().fecha, emps = leerPersonal(), perm = leerPermisos();
  var t = { inc: numeroCfg(cfg, 'incidenciaTopeMes', 3, false), olv: numeroCfg(cfg, 'olvidoSalidaTope', 3, false),
            casa: numeroCfg(cfg, 'casaTopeMes', 0, false), cod: listaCodigosCfg(cfg, 'incidenciaTopeCodigos', INC_TOPE_CODIGOS) };
  if (!p.empId) return consolaEquipo_(cfg, amb, emps, perm, hoy, t);
  var emp = emps.filter(function (e) { return e.id === String(p.empId); })[0];
  if (!emp) return { ok: false, error: 'No encontré a esa persona.' };
  if (amb && !amb.ids[emp.id]) return { ok: false, motivo: 'no_autorizado', error: 'Solo ves lo de tu equipo.' };
  var desde = String(p.desde || hoy.slice(0, 8) + '01'), hasta = String(p.hasta || hoy);
  var RE = /^\d{4}-\d{2}-\d{2}$/;
  if (!RE.test(desde) || !RE.test(hasta) || desde > hasta || diaDespues(desde, CONSOLA_MAX_DIAS) < hasta) {
    return { ok: false, error: 'Revisa el periodo: desde y hasta, de como máximo ' + CONSOLA_MAX_DIAS + ' días.' };
  }
  var ref = hasta < hoy ? hasta : hoy;
  var ci = contarIncidencias(emp, ref, t.cod, cfg, perm), co = contarIncidencias(emp, ref, ['OLVIDO_SALIDA'], cfg, perm, true);
  var casa = { conAviso: {}, sinAviso: {}, mes: {} };
  var lista = filas(HOJA.per, COLS.per).filter(function (f) {
    var d = fechaTexto(f.fecha);
    return f.id && String(f.emp_id) === emp.id && d >= desde && d <= hasta;
  }).map(function (f) {
    var o = consolaFila_(f);
    if (o.tipo === 'CASA' && o.estado !== 'RECHAZADO') (o.sinAviso ? casa.sinAviso : casa.conAviso)[o.fecha] = true;
    return o;
  }).sort(function (a, b) { return a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0; });
  perm.forEach(function (q) {
    if (q.empId === emp.id && q.tipo === 'CASA' && q.estado !== 'RECHAZADO' && q.fecha.slice(0, 7) === ref.slice(0, 7)) casa.mes[q.fecha] = true;
  });
  var revisar = filasDesde(HOJA.mar, COLS.mar, desde).filter(function (m) {
    var d = fechaTexto(m.fecha);
    return String(m.emp_id) === emp.id && d >= desde && d <= hasta && String(m.revision || '') === 'POR_REVISAR';
  }).map(function (m) {
    return { id: String(m.id), fecha: fechaTexto(m.fecha), hora: horaTexto(m.hora), tipo: String(m.tipo || ''),
             motivo: String(m.revision_motivo || '') };
  });
  return {
    ok: true, empId: emp.id, nombre: emp.nombre, desde: desde, hasta: hasta, ref: ref, veFoto: veFoto,
    periodo: ventana30Inc(cfg) ? '30dias' : 'mes',
    contadores: {
      incidencias: ci.n, incidenciasTope: t.inc, olvidos: co.n, olvidosTope: t.olv,
      memorandums: lista.filter(function (o) { return o.memorandum === 'CORRESPONDE'; }).length,
      casaConAviso: Object.keys(casa.conAviso).length, casaSinAviso: Object.keys(casa.sinAviso).length,
      casaMes: Object.keys(casa.mes).length, casaTope: t.casa, porRevisar: revisar.length
    },
    solicitudes: lista, porRevisar: revisar
  };
}

/* Una fila de Permisos para la consola: lo que sirve para revisar, sin coordenadas ni el archivo. */
function consolaFila_(f) {
  var limpio = function (v) { return String(v == null ? '' : v).replace(/^'/, ''); };
  var ev = limpio(f.evidencia), sinAviso = String(f.sin_aviso || '').toUpperCase() === 'SI';
  var o = {
    id: String(f.id), fecha: fechaTexto(f.fecha), tipo: String(f.tipo || ''), estado: String(f.estado || 'PENDIENTE'),
    hora: horaTexto(f.hora), horaFin: horaTexto(f.hora_fin), motivo: String(f.motivo || '').slice(0, 200),
    comentario: String(f.comentario || '').slice(0, 200), resueltoPor: String(f.resuelto_por || ''),
    llegada: Object.prototype.toString.call(f.ts_servidor) === '[object Date]' ? Utilities.formatDate(f.ts_servidor, TZ, 'yyyy-MM-dd HH:mm') : '',
    sinAviso: sinAviso
  };
  o.incidencia = String(f.incidencia || '') || (o.tipo === 'CASA' ? (sinAviso ? 'CASA_EMERGENCIA' : '') : (INC_POR_TIPO[o.tipo] || ''));
  if (f.incidencia_motivo) o.incidenciaMotivo = String(f.incidencia_motivo);
  if (String(f.cuenta_tope || '').toUpperCase() === 'SI') o.cuentaTope = true;
  if (f.tope_n) o.topeN = limpio(f.tope_n);
  if (String(f.requiere_previa || '').toUpperCase() === 'SI') o.requierePrevia = true;
  if (f.requiere_motivo) o.requiereMotivo = String(f.requiere_motivo);
  if (f.dist !== '' && f.dist != null && !isNaN(Number(f.dist))) o.dist = Math.round(Number(f.dist));
  if (f.dispositivo) o.celular = '…' + String(f.dispositivo).slice(-6);
  if (ev) o.evidencia = /^papelera/.test(ev) ? 'BORRADA' : 'CON_FOTO';
  if (pidioFotoFila_(f)) o.pidioFoto = true;
  if (f.evidencia_el) o.evidenciaEl = limpio(f.evidencia_el);
  if (f.evidencia_vista) o.vistas = String(f.evidencia_vista).split('; ').length;
  if (f.intentos) o.intentos = limpio(f.intentos).slice(0, 60);
  if (f.marca_ids) o.marcas = String(f.marca_ids).split(',').filter(function (s) { return s; }).length;
  if (f.memorandum) o.memorandum = String(f.memorandum).split(' ')[0];
  return o;
}

/* La vista del equipo: con la memoria de Permisos (compacta), sin leer la hoja entera. */
function consolaEquipo_(cfg, amb, emps, perm, hoy, t) {
  var antes = ventana30Inc(cfg) ? diaDespues(hoy, -30) : diaDespues(hoy.slice(0, 8) + '01', -1);
  var out = [];
  emps.forEach(function (e) {
    if (!e.activo || (amb && !amb.ids[e.id])) return;
    var n = contarIncidencias(e, hoy, t.cod, cfg, perm).n, a = contarIncidencias(e, antes, t.cod, cfg, perm).n;
    var o = contarIncidencias(e, hoy, ['OLVIDO_SALIDA'], cfg, perm, true).n;
    var memos = perm.filter(function (q) { return q.empId === e.id && q.memorandum === 'CORRESPONDE'; }).length;
    if (!n && !a && !o && !memos) return;
    out.push({ empId: e.id, nombre: e.nombre, area: e.area, incidencias: n, anterior: a, olvidos: o, memorandums: memos,
               enTope: t.inc > 0 && n >= t.inc, dosSeguidos: t.inc > 0 && n >= t.inc && a >= t.inc,
               olvidosPasados: t.olv > 0 && o > t.olv });
  });
  out.sort(function (x, y) { return (y.incidencias - x.incidencias) || (y.memorandums - x.memorandums) || x.nombre.localeCompare(y.nombre); });
  return { ok: true, equipo: out, hoy: hoy, antes: antes, periodo: ventana30Inc(cfg) ? '30dias' : 'mes',
           incidenciasTope: t.inc, olvidosTope: t.olv };
}
