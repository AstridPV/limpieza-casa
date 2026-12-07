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

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PAGINA = process.env.PAGINA_URL || 'https://astridpv.github.io/limpieza-casa/';

// Debe coincidir con los cron de .github/workflows/recordatorios.yml (hora UTC; Lima = UTC-5).
const CRONES = {
  '0 11 * * *': 'basura',    // 6:00 am Lima, todos los días
  '0 22 * * 2,4': 'aspirar', // 5:00 pm Lima, martes y jueves
  '0 14 * * 6': 'sabado',    // 9:00 am Lima, sábado
  '0 16 * * 0': 'domingo',   // 11:00 am Lima, domingo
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

const hoy = argFecha ? R.isoAMs(argFecha.slice(8)) : R.hoyMs(new Date());
const semana = R.semanaDe(hoy);
const dia = R.diaIdx(hoy);

if (semana < 1) {
  console.log('La rotación todavía no empieza; no se envía nada.');
  process.exit(0);
}

/* ---------- Menciones ---------- */
const idDiscord = (p) => (process.env[`DISCORD_ID_${p.id.toUpperCase()}`] || '').trim();
const mencion = (p) => (idDiscord(p) ? `<@${idDiscord(p)}>` : `**${p.nombre}**`);
const mencionados = new Set();
const etiquetar = (p) => { if (idDiscord(p)) mencionados.add(idDiscord(p)); return mencion(p); };

/* ---------- Mensajes ---------- */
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
    return `🗑️ ¡Buenos días, ${etiquetar(p)}! Hoy te toca sacar la basura: los 3 tachos (cocina, arena de gatos y baño).`;
  }
  if (tipo === 'aspirar') {
    if (automatico && !R.tocaAspirar(dia)) return null;
    const p = R.persona(R.ASPIRADO.personaId);
    return `🧹 ${etiquetar(p)}, hoy toca aspirar la sala y el pasadizo.`;
  }
  if (tipo === 'sabado') {
    if (automatico && dia !== 5) return null;
    return [
      `🧽 **¡Fin de semana de bloques!** · Semana ${semana} (${R.fmtRango(semana, new Date(hoy).getUTCFullYear())})`,
      ...lineasBloques(),
      ...(R.esPar(semana) ? ['🧊 Esta semana toca limpiar la refri **por dentro**.'] : []),
      `Hoy o mañana, tú eliges el día. Checklist: <${PAGINA}>`,
    ].join('\n');
  }
  if (tipo === 'domingo') {
    if (automatico && dia !== 6) return null;
    return [
      `⏰ **Hoy es el último día** para hacer tu bloque de la Semana ${semana}:`,
      ...lineasBloques(),
      `Si ya lo hiciste, ¡gracias! ✅ Checklist: <${PAGINA}>`,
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
const contenido = mensaje();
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
