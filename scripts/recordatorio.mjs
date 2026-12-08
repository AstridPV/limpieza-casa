#!/usr/bin/env node
// Envía un recordatorio de limpieza a un hilo de Discord mediante un webhook.
//
// Uso:
//   node scripts/recordatorio.mjs <basura|aspirar|sabado|domingo|auto> [--fecha=AAAA-MM-DD] [--simular]
//
// "auto" elige el recordatorio según el cron que disparó el workflow (variable CRON).
// --simular solo imprime el mensaje, no lo envía.
//
// Variables de entorno (en GitHub: Settings → Secrets and variables → Actions → Secrets):
//   DISCORD_WEBHOOK      URL del webhook del canal (obligatoria para enviar)
//   DISCORD_THREAD_ID    ID del hilo donde publicar (opcional: sin él publica en el canal)
//   DISCORD_ID_ASTRID, DISCORD_ID_JIMMY, DISCORD_ID_SOLE   IDs de usuario para etiquetar
//
// Las reglas (personas, bloques, días) se leen del bloque <script id="rotacion"> de index.html,
// así la página y los recordatorios nunca se contradicen.

import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PAGINA = process.env.PAGINA_URL || 'https://astridpv.github.io/limpieza-casa/';

// Debe coincidir con los cron de .github/workflows/recordatorios.yml (hora UTC; Lima = UTC-5).
// Cada recordatorio tiene un cron principal (unos minutos antes de la hora, porque GitHub suele
// retrasarse y a veces descarta los que caen en punto) y uno de respaldo 30 minutos después.
// El workflow evita que el respaldo lo envíe de nuevo si el principal ya salió.
const CRONES = {
  '52 10 * * *': 'basura',     // ~6:00 am Lima, todos los días
  '22 11 * * *': 'basura',     //   respaldo
  '52 21 * * 2,4': 'aspirar',  // ~5:00 pm Lima, martes y jueves
  '22 22 * * 2,4': 'aspirar',  //   respaldo
  '52 13 * * 6': 'sabado',     // ~9:00 am Lima, sábado
  '22 14 * * 6': 'sabado',     //   respaldo
  '52 15 * * 0': 'domingo',    // ~11:00 am Lima, domingo
  '22 16 * * 0': 'domingo',    //   respaldo
};

/* ---------- Cargar las reglas desde index.html ---------- */
const raizRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(raizRepo, 'index.html'), 'utf8');
const bloque = html.match(/<script id="rotacion">([\s\S]*?)<\/script>/);
if (!bloque) throw new Error('No encontré <script id="rotacion"> en index.html');
const contexto = vm.createContext({});
vm.runInContext(bloque[1], contexto);
const R = contexto.Rotacion;

/* ---------- Argumentos ---------- */
const args = process.argv.slice(2);
const simular = args.includes('--simular');
const argFecha = args.find((a) => a.startsWith('--fecha='));
let tipo = args.find((a) => !a.startsWith('--')) || 'auto';
const automatico = tipo === 'auto';
if (automatico) tipo = CRONES[process.env.CRON || ''];
if (!['basura', 'aspirar', 'sabado', 'domingo', 'prueba'].includes(tipo || '')) {
  console.error(`Tipo de recordatorio desconocido (tipo="${tipo}", CRON="${process.env.CRON || ''}").`);
  process.exit(1);
}
// --resolver: solo imprime qué recordatorio corresponde (lo usa el workflow para no duplicar).
if (args.includes('--resolver')) {
  console.log(tipo);
  process.exit(0);
}

const hoy = argFecha ? R.isoAMs(argFecha.slice(8)) : R.hoyMs(new Date());
const semana = R.semanaDe(hoy);
const dia = R.diaIdx(hoy);

if (semana < 1) {
  console.log('La rotación todavía no empieza; no se envía nada.');
  process.exit(0);
}

/* ---------- Ventana de horario (solo en las programadas) ---------- */
// GitHub a veces lanza las tareas programadas con horas de retraso (el 8 dic, la basura de las 6 am
// corrió a las 5 pm). Si llega fuera de su ventana, no se envía. --hora=HH:MM sirve para probar.
const VENTANAS = {
  basura: ['05:30', '09:00'],
  aspirar: ['16:30', '19:30'],
  sabado: ['08:30', '12:00'],
  domingo: ['10:30', '13:30'],
};
const argHora = args.find((a) => a.startsWith('--hora='));
const horaLima = argHora ? argHora.slice(7) : new Intl.DateTimeFormat('en-GB', {
  timeZone: R.ZONA_HORARIA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(new Date());
if (automatico && VENTANAS[tipo]) {
  const [desde, hasta] = VENTANAS[tipo];
  if (horaLima < desde || horaLima > hasta) {
    console.log(`::warning::GitHub lanzó "${tipo}" a las ${horaLima} (Lima), fuera de su horario (${desde}–${hasta}); no se envía.`);
    process.exit(0);
  }
}

/* ---------- Menciones ---------- */
const idDiscord = (p) => (process.env[`DISCORD_ID_${p.id.toUpperCase()}`] || '').trim();
const mencion = (p) => (idDiscord(p) ? `<@${idDiscord(p)}>` : `**${p.nombre}**`);
const mencionados = new Set();
const etiquetar = (p) => { if (idDiscord(p)) mencionados.add(idDiscord(p)); return mencion(p); };

/* ---------- Mensajes ---------- */
// Cada tipo tiene varias versiones; se elige una según la fecha (cambia cada día,
// pero si el workflow se vuelve a correr el mismo día sale la misma).
const elegir = (opciones) => opciones[Math.floor(hoy / R.DIA_MS) % opciones.length];
const REACCIONES = '_Reacciona con 👀 si ya lo viste y con ✅ cuando esté hecho._';

const BASURA = [
  (p) => `🗑️ ¡Buenos días, ${p}! Hoy eres el héroe de los tachos 🦸`,
  (p) => `☀️ Arriba, ${p}, que la basura no se saca sola (lo intentamos, no quiso).`,
  (p) => `🐱 Comunicado oficial de los michis: ${p}, hoy te toca la basura.`,
  (p) => `🚛 Misión del día para ${p}: sacar la basura antes de que pase el camión.`,
  (p) => `🗑️ ${p}, los tachos te extrañan. Hoy te toca sacarlos a pasear.`,
  (p) => `🌅 Nuevo día, nueva oportunidad de brillar, ${p}: ¡te toca la basura!`,
];

const ASPIRAR = [
  (p) => `🧹 ${p}, hora de sacar a pasear la aspiradora por la sala y el pasadizo.`,
  (p) => `🌪️ Alerta de pelusas en la sala y el pasadizo. ${p}, eres nuestra única esperanza.`,
  (p) => `🐈 Los michis dejaron pelitos de regalo en la sala y el pasadizo. ${p}, toca aspirar.`,
  (p) => `🎶 ${p}, pon tu playlist favorita y dale con la aspiradora: sala y pasadizo.`,
];

const SABADO = [
  '🧽 **¡Llegó el finde de limpieza!**',
  '🎉 **Sábado de bloques:** la casa cuenta con ustedes',
  '🦸 **Los Vengadores de la limpieza se reúnen**',
  '🫧 **Operación Casa Reluciente: ¡comienza!**',
];

const DOMINGO = [
  '⏰ **Último día, gente.** Si tu bloque sigue pendiente, este es tu momento ✨',
  '🏁 **Recta final del finde.** Quien ya terminó: ✅ y a descansar. Quien no: ¡tú puedes! 💪',
  '🕚 **Domingo, 11 am:** hora perfecta para hacer tu bloque y tener la tarde libre 😎',
  '🧘 **Domingo de paz… cuando el bloque esté hecho.** ¡Último día!',
];

function lineasBloques() {
  return R.PERSONAS.map((p, i) => {
    const b = R.bloqueDe(i, semana);
    return `${b.icono} ${etiquetar(p)} → Bloque ${b.letra} · ${b.nombre} (~${b.minutos} min)`;
  });
}

function mensaje() {
  // En modo automático no se envía nada si el día no corresponde (por ejemplo, si GitHub se retrasa mucho).
  if (tipo === 'basura') {
    const p = R.basuraDe(semana, dia);
    return [
      elegir(BASURA)(etiquetar(p)),
      'Los 3 tachos: cocina, arena de gatos y baño.',
      REACCIONES,
    ].join('\n');
  }
  if (tipo === 'aspirar') {
    if (automatico && !R.tocaAspirar(dia)) return null;
    const p = R.persona(R.ASPIRADO.personaId);
    return [elegir(ASPIRAR)(etiquetar(p)), REACCIONES].join('\n');
  }
  if (tipo === 'sabado') {
    if (automatico && dia !== 5) return null;
    return [
      `${elegir(SABADO)} · Semana ${semana} (${R.fmtRango(semana, new Date(hoy).getUTCFullYear())})`,
      ...lineasBloques(),
      ...(R.esPar(semana) ? ['🧊 Bonus de esta semana: la refri **por dentro** (sí, hasta el táper olvidado del fondo 🥡).'] : []),
      `Hoy o mañana, tú eliges. Checklist: <${PAGINA}>`,
      '_Reacciona con 👀 si ya lo viste y con ✅ cuando termines tu bloque. ¡Aplausos garantizados! 👏_',
    ].join('\n');
  }
  if (tipo === 'domingo') {
    if (automatico && dia !== 6) return null;
    return [
      elegir(DOMINGO),
      `Bloques de la Semana ${semana}:`,
      ...lineasBloques(),
      `Checklist: <${PAGINA}>`,
      '_¿Ya terminaste? Reacciona con ✅. ¿Estás en eso? Reacciona con 🧽._',
    ].join('\n');
  }
  if (tipo === 'prueba') {
    // Usa mencion() y no etiquetar(): las etiquetas se ven pero no notifican a nadie.
    return [
      '✅ **Prueba del bot de limpieza.** Los recordatorios ya están configurados (hora de Lima):',
      '🗑️ Todos los días, 6:00 am: basura',
      '🧹 Martes y jueves, 5:00 pm: aspirar sala y pasadizo',
      '🧽 Sábado, 9:00 am: bloques del fin de semana',
      '⏰ Domingo, 11:00 am: último día para el bloque',
      `Etiquetas (esta prueba no notifica): ${R.PERSONAS.map(mencion).join(' · ')}`,
      `Checklist: <${PAGINA}>`,
    ].join('\n');
  }
  return null;
}

/* ---------- Envío ---------- */
// NOTIFICAR=false (ejecución manual de prueba): se ven las etiquetas pero no notifican a nadie.
const notificar = (process.env.NOTIFICAR || '').trim() !== 'false';
let contenido = mensaje();
if (contenido && !notificar) {
  mencionados.clear();
  contenido = `🧪 _Vista previa (no notifica a nadie)_\n${contenido}`;
}
if (!contenido) {
  console.log(`Hoy no corresponde el recordatorio "${tipo}"; no se envía nada.`);
  process.exit(0);
}

const webhook = (process.env.DISCORD_WEBHOOK || '').trim();
if (simular) {
  console.log(`--- ${tipo} · ${R.fmtFecha(hoy)} · Semana ${semana} ---\n${contenido}\n`);
  process.exit(0);
}
if (!webhook) {
  console.log('::warning::Falta el secreto DISCORD_WEBHOOK; no se envió el recordatorio.');
  process.exit(0);
}

const url = new URL(webhook);
url.searchParams.set('wait', 'true');
const hilo = (process.env.DISCORD_THREAD_ID || '').trim();
if (hilo) url.searchParams.set('thread_id', hilo);

const respuesta = await fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    content: contenido,
    username: 'Limpieza de la casa',
    allowed_mentions: { parse: [], users: [...mencionados] },
  }),
});
if (!respuesta.ok) {
  // No se imprime la URL del webhook para no filtrarla en los registros públicos.
  console.error(`Discord respondió ${respuesta.status}: ${(await respuesta.text()).slice(0, 300)}`);
  process.exit(1);
}
console.log(`Recordatorio "${tipo}" enviado (Semana ${semana}).`);
// Avisa al workflow que sí se envió, para que deje la marca del día y el respaldo no lo repita.
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'enviado=true\n');
