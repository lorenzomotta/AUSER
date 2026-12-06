/**
 * Calendario web per GitHub Pages — accesso operatori con Supabase Auth.
 *
 * Setup:
 * 1. Copia config.public.example.json → config.public.json (con url e anon_key)
 * 2. Su Supabase: abilita Auth email/password e crea account operatori
 * 3. Tabella user_permissions: user_id + Calendario = true (o is_admin = true)
 * 4. Esegui supabase-calendario-web.sql per le policy RLS
 * 5. Pubblica su GitHub Pages i file: CALENDARIO_WEB.html, calendario-web.css,
 *    calendario-web.js, calendario-web-excel.js, calendario.css, tratta-riepilogo.js,
 *    rifornimento-mobile.js, rifornimento-mobile.css, config.public.json,
 *    calendario-pwa.js, calendario-sw.js, manifest.webmanifest e la cartella pwa/
 */

import {
    testoNoteFineVisibile,
    parseTrattaDaNote,
    normalizzaPayloadTratta,
    htmlContenutoRiepilogoTratta,
    mergeTrattaInNote
} from './tratta-riepilogo.js?v=2';
import {
    isUtenteAdmin,
    htmlDettaglioServizioEditabile,
    valorizzaNoteFineEditabili,
    raccogliDatiModaleAdmin,
    buildPayloadUpdateServizio,
    payloadSenzaMeta,
    OPZIONI_DEFAULT
} from './calendario-web-edit.js?v=29';
import { generaExcelCalendarioWeb } from './calendario-web-excel.js?v=1';
import { avviaMascheraRifornimento } from './rifornimento-mobile.js?v=3';

let supabaseClient = null;
let publicConfig = null;
let nominativiMap = {};
let allOperatori = [];
/** Soci con mansione ACCOMPAGNATORE (per select in scheda servizio). */
let allAccompagnatori = [];
let calendar = null;
let allAutomezzi = [];
const serviziPerRangeCache = new Map();
const serviziById = new Map();
/** Servizi caricati per la vista/periodo corrente (per export Excel) */
let serviziVistaCorrente = [];
let vistaCorrente = 'dayGridMonth';
let permessiCorrenti = null;
/** @type {object|null} utente Auth Supabase corrente */
let utenteAuthCorrente = null;

/** Rimette il blocco tratta nascosto dopo la modifica delle note utente */
function mergeNoteFineConTratta(noteUtente, noteOriginali) {
    const parsed = parseTrattaDaNote(noteOriginali);
    if (!parsed.tratta) return String(noteUtente || '').trim();
    return mergeTrattaInNote(noteUtente, parsed.tratta);
}

/** Riga riepilogo tratta (come in elenco servizi), solo se la donazione deriva da una tratta */
function htmlRigaTrattaSePresente(servizio) {
    const trattaSalvata = normalizzaPayloadTratta(servizio?.tratta_fuori_asti)
        || parseTrattaDaNote(servizio?.note_fine_servizio).tratta;
    if (!trattaSalvata) return '';
    const has = !!(trattaSalvata.comune || trattaSalvata.localita
        || (trattaSalvata.id !== '' && trattaSalvata.id != null));
    if (!has) return '';
    return `
            <div class="dettaglio-row dettaglio-row-tratta">
                <div class="ns-tratta-selezionata cal-tratta-riepilogo">
                    ${htmlContenutoRiepilogoTratta(trattaSalvata)}
                </div>
            </div>`;
}

function isVistaMobileCalendario() {
    return window.matchMedia('(max-width: 768px)').matches;
}

function vistaCalendarioEffettiva(nomeVista) {
    if (!isVistaMobileCalendario()) return nomeVista;
    if (nomeVista === 'dayGridWeek') return 'listWeek';
    return nomeVista;
}

function isVistaListaMobile(viewType) {
    return viewType === 'listWeek';
}

function configuraVistaInizialeMobile() {
    if (isVistaMobileCalendario()) {
        vistaCorrente = 'dayGridDay';
    }
}
let loadRequestId = 0;
let calendarioInizializzato = false;
let servizioCorrente = null;

// ─── Utility ───────────────────────────────────────────────────────────────

function escapeHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function isTruthyFlag(value) {
    const v = String(value ?? '').trim().toLowerCase();
    return v === 'si' || v === 'sì' || v === 'true' || v === '1' || v === 'yes';
}

function getFieldAny(row, names) {
    if (!row || typeof row !== 'object') return '';
    for (const name of names) {
        if (row[name] !== undefined && row[name] !== null && String(row[name]).trim() !== '') {
            return String(row[name]).trim();
        }
    }
    const keys = Object.keys(row);
    for (const name of names) {
        const found = keys.find(k => k.toLowerCase() === name.toLowerCase());
        if (found != null && row[found] != null && String(row[found]).trim() !== '') {
            return String(row[found]).trim();
        }
    }
    return '';
}

function valoreCampoRow(row, key) {
    if (!row || key == null || row[key] === undefined || row[key] === null) return '';
    return String(row[key]).trim();
}

function trovaChiaveRow(row, predicates) {
    if (!row || typeof row !== 'object') return null;
    const keys = Object.keys(row);
    for (const p of predicates) {
        const exact = keys.find(k => k.toLowerCase() === p.toLowerCase());
        if (exact) return exact;
    }
    for (const p of predicates) {
        const partial = keys.find(k => k.toLowerCase().includes(p.toLowerCase()));
        if (partial) return partial;
    }
    return null;
}

function buildTempoDaRow(row) {
    const tempo = formatTimeIso(getFieldAny(row, ['Tempo', 'TEMPO', 'TEMPO_ORE', 'Tempo_Ore']));
    if (tempo) return tempo;
    const ore = getFieldAny(row, ['Tempo_Ore', 'TEMPO_ORE']);
    const minuti = getFieldAny(row, ['Tempo_Minuti', 'TEMPO_MINUTI']);
    const oreNum = parseInt(ore, 10) || 0;
    const minNum = parseInt(minuti, 10) || 0;
    if (oreNum > 0 || minNum > 0) {
        return `${String(oreNum).padStart(2, '0')}:${String(minNum).padStart(2, '0')}`;
    }
    return '';
}

function formatKmDaRow(row) {
    const key = trovaChiaveRow(row, ['km']) || 'Km';
    const v = row?.[key];
    if (v === undefined || v === null || v === '') return '';
    const n = Number(v);
    if (!Number.isNaN(n) && Number.isFinite(n)) {
        return String(Number.isInteger(n) ? n : n);
    }
    return String(v).trim();
}

function formatTempoDaRow(row) {
    const key = trovaChiaveRow(row, ['tempo']) || 'Tempo';
    const v = row?.[key];
    if (v === undefined || v === null || v === '') return buildTempoDaRow(row);
    return formatTimeIso(v);
}

function leggiCampiFineServizioDaRow(row) {
    const kNote = trovaChiaveRow(row, [
        'notefineservizio', 'note_fine_servizio', 'notafineservizio'
    ]);
    const kUscita = trovaChiaveRow(row, ['km_uscita', 'kmuscita']) || 'Km_uscita';
    const kRientro = trovaChiaveRow(row, ['km_rientro', 'kmrientro']) || 'Km_rientro';
    return {
        km: formatKmDaRow(row),
        km_uscita: valoreCampoRow(row, kUscita),
        km_rientro: valoreCampoRow(row, kRientro),
        tempo: formatTempoDaRow(row),
        note_fine_servizio: kNote ? valoreCampoRow(row, kNote) : '',
        _colKm: trovaChiaveRow(row, ['km']) || 'Km',
        _colKmUscita: kUscita,
        _colKmRientro: kRientro,
        _colTempo: trovaChiaveRow(row, ['tempo']) || 'Tempo',
        _colNote: kNote || 'NoteFineServizio'
    };
}

function formatDateItalian(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.includes('/')) return s;
    const iso = s.split('T')[0];
    const parts = iso.split('-');
    if (parts.length !== 3) return s;
    return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`;
}

function formatTimeIso(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^\d{1,2}:\d{2}$/.test(s)) return s;
    if (/^\d{1,2}:\d{2}:\d{2}/.test(s)) return s.slice(0, 5);
    if (s.includes('T')) {
        const t = s.split('T')[1];
        if (t) return t.slice(0, 5);
    }
    return s;
}

function formatEuroItaliano(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.includes('€')) return s;
    const n = parseFloat(s.replace(',', '.'));
    if (Number.isNaN(n)) return s;
    return n.toFixed(2).replace('.', ',') + ' €';
}

function parseDataItaliana(dataStr) {
    if (!dataStr || typeof dataStr !== 'string') return null;
    const trimmed = dataStr.trim();
    const slash = trimmed.split('/');
    if (slash.length === 3) {
        const day = parseInt(slash[0], 10);
        const month = parseInt(slash[1], 10) - 1;
        const year = parseInt(slash[2], 10);
        if (Number.isNaN(day) || Number.isNaN(month) || Number.isNaN(year)) return null;
        return new Date(year, month, day);
    }
    const iso = trimmed.split('T')[0].split('-');
    if (iso.length === 3) {
        const year = parseInt(iso[0], 10);
        const month = parseInt(iso[1], 10) - 1;
        const day = parseInt(iso[2], 10);
        if (Number.isNaN(day) || Number.isNaN(month) || Number.isNaN(year)) return null;
        return new Date(year, month, day);
    }
    return null;
}

function parseOra(oraStr) {
    if (!oraStr || typeof oraStr !== 'string') return null;
    const parts = oraStr.trim().split(':');
    if (parts.length < 2) return null;
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return { h, m };
}

function minutiDaOra(oraStr) {
    const ora = parseOra(oraStr);
    if (!ora) return 0;
    return ora.h * 60 + ora.m;
}

function dataOraToIso(dataPrelievo, oraInizio) {
    const data = parseDataItaliana(dataPrelievo);
    if (!data) return null;
    const ora = parseOra(oraInizio);
    if (ora) {
        const y = data.getFullYear();
        const mo = String(data.getMonth() + 1).padStart(2, '0');
        const d = String(data.getDate()).padStart(2, '0');
        const hh = String(ora.h).padStart(2, '0');
        const mm = String(ora.m).padStart(2, '0');
        return `${y}-${mo}-${d}T${hh}:${mm}:00`;
    }
    const y = data.getFullYear();
    const mo = String(data.getMonth() + 1).padStart(2, '0');
    const d = String(data.getDate()).padStart(2, '0');
    return `${y}-${mo}-${d}`;
}

function normalizzaNumero(val) {
    if (val === undefined || val === null) return '';
    const s = String(val).trim();
    if (s === '') return '';
    const n = parseFloat(s.replace(',', '.'));
    if (!Number.isNaN(n) && Number.isFinite(n)) {
        return String(Math.trunc(n) === n ? Math.trunc(n) : n);
    }
    return s;
}

function dateToIsoGiorno(date) {
    const d = date instanceof Date ? date : new Date(date);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/** FullCalendar usa activeEnd esclusivo: ultimo giorno visibile = end - 1 ms */
function fineRangeInclusive(endEsclusivo) {
    const d = new Date(endEsclusivo);
    d.setMilliseconds(d.getMilliseconds() - 1);
    return dateToIsoGiorno(d);
}

function chiaveRangeCache(start, endEsclusivo) {
    return `${dateToIsoGiorno(start)}_${dateToIsoGiorno(endEsclusivo)}`;
}

function servizioNelRange(servizio, start, endEsclusivo) {
    const d = parseDataItaliana(servizio.data_prelievo);
    if (!d) return false;
    const giorno = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const startT = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
    const endT = new Date(endEsclusivo.getFullYear(), endEsclusivo.getMonth(), endEsclusivo.getDate()).getTime();
    return giorno >= startT && giorno < endT;
}

function invalidaCacheServizi() {
    serviziPerRangeCache.clear();
}

// ─── Config e Supabase ─────────────────────────────────────────────────────

/** JWT sessione operatore: su iPhone Headers+fetch a volte lo perde; lo teniamo qui. */
let accessTokenCorrente = '';

function impostaAccessToken(session) {
    accessTokenCorrente = String(session?.access_token || '').trim();
}

function copiaHeadersInOggetto(initHeaders) {
    const out = {};
    try {
        new Headers(initHeaders || {}).forEach((value, key) => {
            out[key] = value;
        });
    } catch (err) {
        if (initHeaders && typeof initHeaders === 'object' && !Array.isArray(initHeaders)) {
            Object.entries(initHeaders).forEach(([key, value]) => {
                if (value != null) out[key] = String(value);
            });
        }
    }
    return out;
}

function jwtDaAuthorization(auth) {
    const s = String(auth || '').trim();
    const m = s.match(/^Bearer\s+(.+)$/i);
    const token = m ? m[1].trim() : s;
    return token.startsWith('eyJ') ? token : '';
}

/**
 * Login (auth): apikey + Bearer della chiave pubblica.
 * Dati (rest): apikey + Bearer JWT dell'operatore loggato.
 * Senza JWT utente, UPDATE su Servizi_supa restituisce 0 righe (RLS).
 * Non chiamare getSession() qui (su alcuni browser entra in loop).
 */
function creaFetchSupabase(apiKey) {
    return (input, init = {}) => {
        const reqUrl = String(typeof input === 'string' ? input : (input && input.url) || '');
        const headers = copiaHeadersInOggetto(init.headers);
        headers.apikey = apiKey;

        const userJwt = jwtDaAuthorization(headers.Authorization || headers.authorization)
            || (accessTokenCorrente.startsWith('eyJ') ? accessTokenCorrente : '');
        delete headers.authorization;

        const isAuth = reqUrl.includes('/auth/v1/');
        if (isAuth) {
            headers.Authorization = `Bearer ${userJwt || apiKey}`;
        } else if (userJwt) {
            headers.Authorization = `Bearer ${userJwt}`;
        } else if (String(apiKey).startsWith('eyJ')) {
            headers.Authorization = `Bearer ${apiKey}`;
        } else {
            delete headers.Authorization;
        }

        return fetch(input, { ...init, headers });
    };
}

async function caricaConfigPubblica() {
    // Percorso relativo: funziona sia in GitHub Pages sia nell'app Tauri installata
    const risposta = await fetch('./config.public.json', { cache: 'no-store' });
    if (!risposta.ok) {
        throw new Error(
            'File config.public.json non trovato. Copia config.public.example.json e inserisci url e anon_key Supabase.'
        );
    }
    publicConfig = await risposta.json();
    const url = publicConfig?.supabase?.url?.trim();
    const publishable = String(publicConfig?.supabase?.publishable_key || '').trim();
    const anonJwt = String(publicConfig?.supabase?.anon_key || '').trim();
    // Il login Auth accetta la chiave publishable; la JWT anon vecchia dà 401.
    const key = publishable || anonJwt;
    if (!url || !key) {
        throw new Error(
            'config.public.json incompleto: servono supabase.url e publishable_key (sb_publishable_...)'
        );
    }
    if (typeof window.supabase?.createClient !== 'function') {
        throw new Error('Libreria Supabase non caricata');
    }
    supabaseClient = window.supabase.createClient(url, key, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        },
        global: { fetch: creaFetchSupabase(key) }
    });
    supabaseClient.auth.onAuthStateChange((event, session) => {
        impostaAccessToken(session);
        if (event === 'SIGNED_OUT') mostraSchermataLogin();
    });
}

function tabella(nome) {
    return publicConfig?.supabase?.tables?.[nome] || nome;
}

// ─── Autenticazione operatori ──────────────────────────────────────────────

function mostraErroreLogin(msg) {
    const el = document.getElementById('web-login-errore');
    if (!el) return;
    if (msg) {
        el.textContent = msg;
        el.hidden = false;
    } else {
        el.textContent = '';
        el.hidden = true;
    }
}

function mostraSchermataLogin() {
    document.getElementById('web-login-screen')?.removeAttribute('hidden');
    document.getElementById('web-calendario-app')?.setAttribute('hidden', 'hidden');
}

function mostraCalendario(email) {
    document.getElementById('web-login-screen')?.setAttribute('hidden', 'hidden');
    const app = document.getElementById('web-calendario-app');
    app?.removeAttribute('hidden');
    const label = document.getElementById('web-user-label');
    if (label && email) {
        const ruolo = isUtenteAdmin(permessiCorrenti)
            ? '<span class="web-user-ruolo">ADMIN</span>'
            : '';
        label.innerHTML = `<span class="web-user-dot" aria-hidden="true"></span><span class="web-user-nome">${escapeHtml(email)}</span>${ruolo}`;
    }
}

async function verificaOperatore(user) {
    if (!user?.id) return false;

    const { data: perm, error } = await supabaseClient
        .from(tabella('user_permissions'))
        .select('Calendario, is_admin, username')
        .eq('user_id', user.id)
        .maybeSingle();

    if (error) {
        console.warn('Errore lettura permessi:', error.message);
        return false;
    }
    if (!perm) return false;

    if (perm.is_admin === true) return true;
    if (perm.Calendario === true) return true;

    return false;
}

function etichettaUtente(user, perm) {
    if (perm?.username) return perm.username;
    return user?.email || '';
}

/** Solo username (es. "mario.rossi") per CreatoDa / ModificatoDa */
function formatoAccountCorrente() {
    const username = String(permessiCorrenti?.username || '').trim();
    if (username) return username;
    const email = String(utenteAuthCorrente?.email || '').trim();
    if (email.includes('@')) return email.split('@')[0];
    return email;
}

function applicaAuditModificaSuPayload(payload, servizio) {
    const account = formatoAccountCorrente();
    if (!account || !payload) return;
    const row = servizio?._raw || {};
    const keys = Object.keys(row);
    const findCol = (candidates, fallback) => {
        if (keys.length) {
            for (const c of candidates) {
                const found = keys.find((k) => k.toLowerCase() === c.toLowerCase());
                if (found) return found;
            }
        }
        return fallback;
    };
    payload[findCol(['ModificatoDa', 'modificato_da', 'Modificato_Da'], 'ModificatoDa')] = account;
    payload[findCol(
        ['update_at', 'Update_At', 'updated_at', 'Updated_At', 'Updated', 'updated', 'modificated', 'Modificated', 'modified', 'Modified'],
        'update_at'
    )] = new Date().toISOString();
}

async function caricaPermessiUtente(user) {
    const { data: perm, error } = await supabaseClient
        .from(tabella('user_permissions'))
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();
    if (error) {
        console.warn('Errore lettura permessi:', error.message);
        return null;
    }
    return perm;
}

async function gestisciLogin(event) {
    event.preventDefault();
    const btn = document.getElementById('web-login-submit');
    const email = document.getElementById('web-login-email')?.value.trim();
    const password = document.getElementById('web-login-password')?.value;
    if (!email || !password) return;

    mostraErroreLogin('');
    if (btn) btn.disabled = true;

    try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) throw error;
        impostaAccessToken(data.session);

        const ok = await verificaOperatore(data.user);
        if (!ok) {
            await supabaseClient.auth.signOut();
            throw new Error('Accesso negato: non hai il permesso Calendario. Contatta l\'amministratore.');
        }

        const perm = await caricaPermessiUtente(data.user);
        await avviaCalendario(data.user, perm);
    } catch (err) {
        mostraErroreLogin(err.message || 'Errore di accesso. Verifica email e password.');
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function gestisciLogout() {
    accessTokenCorrente = '';
    await supabaseClient.auth.signOut();
    invalidaCacheServizi();
    serviziById.clear();
    serviziVistaCorrente = [];
    nominativiMap = {};
    allOperatori = [];
    allAccompagnatori = [];
    permessiCorrenti = null;
    utenteAuthCorrente = null;
    mostraSchermataLogin();
    mostraErroreLogin('');
}

async function controllaSessioneEsistente() {
    const { data: { session } } = await supabaseClient.auth.getSession();
    impostaAccessToken(session);
    if (!session?.user) return false;

    const ok = await verificaOperatore(session.user);
    if (!ok) {
        await supabaseClient.auth.signOut();
        mostraErroreLogin('Il tuo account non ha più i permessi operatore.');
        return false;
    }

    await avviaCalendario(session.user, await caricaPermessiUtente(session.user));
    return true;
}

// ─── Dati Supabase ───────────────────────────────────────────────────────────

function haMansioneAccompagnatore(disponibilita) {
    return String(disponibilita || '')
        .split(/[,;]/)
        .map((s) => s.trim().toUpperCase())
        .includes('ACCOMPAGNATORE');
}

async function caricaNominativi() {
    if (Object.keys(nominativiMap).length) return;
    const { data } = await supabaseClient.from(tabella('tesserati')).select('*').limit(5000);
    const operatori = [];
    const accompagnatori = [];
    (data || []).forEach(row => {
        const id = String(getFieldAny(row, ['IdSocio', 'IDSOCIO', 'idsocio']) || '').trim();
        const nom = getFieldAny(row, ['NominativoSocio', 'NOMINATIVO', 'Nominativo', 'nominativo']);
        if (id && nom) {
            nominativiMap[id] = nom;
            const idNum = parseInt(id, 10);
            if (!Number.isNaN(idNum)) nominativiMap[String(idNum)] = nom;
        }
        const opFlag = getFieldAny(row, ['Operatore', 'OPERATORE', 'operatore']);
        if (id && nom && isTruthyFlag(opFlag)) {
            operatori.push({ value: idOperatoreNorm(id), label: nom });
        }
        const disp = getFieldAny(row, ['Disponibilita', 'DISPONIBILITA', 'disponibilita']);
        if (nom && haMansioneAccompagnatore(disp)) {
            accompagnatori.push({ value: nom, label: nom });
        }
    });
    allOperatori = operatori.sort((a, b) => a.label.localeCompare(b.label, 'it'));
    allAccompagnatori = accompagnatori.sort((a, b) => a.label.localeCompare(b.label, 'it'));
}

/** Solo colonne ID operatore (non il flag/testo Operatore) */
function idOperatoreDaRow(row) {
    return String(
        getFieldAny(row, ['IdOperatore', 'IDOPERATORE', 'Id_Operatore']) || ''
    ).trim();
}

function nomeOperatoreDaId(idOp) {
    const key = String(idOp || '').trim();
    if (!key) return '';
    if (nominativiMap[key]) return nominativiMap[key];
    const n = parseInt(key, 10);
    if (!Number.isNaN(n) && nominativiMap[String(n)]) return nominativiMap[String(n)];
    return '';
}

function idOperatoreNorm(val) {
    const s = String(val ?? '').trim();
    if (!s || s === '0') return '';
    return s.endsWith('.0') ? s.slice(0, -2) : s;
}

function testoOperatoreRiga(row) {
    const operText = String(getFieldAny(row, ['Oper', 'OPER']) || '').trim();
    if (operText && !/^-?\d+(\.0)?$/.test(operText)) return operText;
    return '';
}

function resolveOperatoreNome(row) {
    const dalTesto = testoOperatoreRiga(row);
    if (dalTesto) return dalTesto;
    const idOp = idOperatoreDaRow(row);
    const daMappa = nomeOperatoreDaId(idOp);
    if (daMappa) return daMappa;
    return idOp;
}

function resolveOperatoreId(row) {
    return idOperatoreDaRow(row);
}

/** Risolve di nuovo il nominativo (utile se i servizi erano in cache prima dei tesserati) */
function arricchisciNomeOperatore(servizio) {
    if (!servizio) return servizio;
    const attuale = String(servizio.operatore || '').trim();
    const idOp = idOperatoreNorm(servizio.operatore_id)
        || (/^-?\d+(\.0)?$/.test(attuale) ? idOperatoreNorm(attuale) : '');
    if (attuale && !/^-?\d+(\.0)?$/.test(attuale)) {
        if (servizio.operatore_id === idOp) return servizio;
        return { ...servizio, operatore_id: idOp || servizio.operatore_id };
    }
    const nome = nomeOperatoreDaId(idOp);
    if (!nome) return servizio;
    if (servizio.operatore === nome && servizio.operatore_id === idOp) return servizio;
    return {
        ...servizio,
        operatore_id: idOp || servizio.operatore_id,
        operatore: nome
    };
}

/** Id da selezionare nel menu: prima il nominativo scritto sul servizio, poi l'id. */
function idOperatorePerSelect(servizio, operatori) {
    const lista = Array.isArray(operatori) ? operatori : [];
    const nome = String(servizio?.operatore || '').trim();
    if (nome && !/^-?\d+(\.0)?$/.test(nome)) {
        const nomeKey = nome.toUpperCase();
        const perNome = lista.find((o) => String(o.label || '').trim().toUpperCase() === nomeKey);
        if (perNome) return idOperatoreNorm(perNome.value);
    }
    const id = idOperatoreNorm(servizio?.operatore_id);
    if (id && lista.some((o) => idOperatoreNorm(o.value) === id)) return id;
    return id;
}

function nominativoOperatoreVisibile(servizio) {
    const nome = String(servizio?.operatore || '').trim();
    if (nome && !/^-?\d+(\.0)?$/.test(nome)) return nome;
    return nomeOperatoreDaId(servizio?.operatore_id) || nomeOperatoreDaId(nome) || nome;
}

function buildTipoServizioDaRow(row) {
    if (isTruthyFlag(getFieldAny(row, ['Sollevatore', 'SOLLEVATORE']))) return 'SOLLEVATORE';
    if (isTruthyFlag(getFieldAny(row, ['Standard', 'STANDARD']))) return 'STANDARD';
    return getFieldAny(row, ['Tipo_Servizio', 'TIPO_SERVIZIO', 'TipoServizio']);
}

function trovaColonnaRow(row, candidates) {
    if (!row || typeof row !== 'object') return candidates[0];
    for (const name of candidates) {
        if (Object.prototype.hasOwnProperty.call(row, name)) return name;
    }
    const keys = Object.keys(row);
    for (const name of candidates) {
        const found = keys.find(k => k.toLowerCase() === name.toLowerCase());
        if (found) return found;
    }
    return candidates[0];
}

/** Nomi possibili nella riga già scaricata (solo lettura in JavaScript). */
function candidatiIdServizioInRiga() {
    return ['idservizio', 'IdServizio', 'Id_Servizio', 'IDSERVIZIO', 'id_servizio'];
}

/**
 * Nomi colonna da usare nei filtri Supabase (.eq / .or / update).
 * Importante: NON inventare varianti (es. IdServizio) — se la colonna
 * non esiste PostgreSQL fallisce e (prima del fix) bloccava tutto il salvataggio.
 */
function colonneIdFiltroSupabase(servizio) {
    const raw = servizio?._raw;
    if (raw && typeof raw === 'object') {
        const keys = Object.keys(raw);
        const trovata = keys.find((k) =>
            candidatiIdServizioInRiga().some((c) => c.toLowerCase() === k.toLowerCase())
        );
        if (trovata) return [trovata];
    }
    // Schema reale di Servizi_supa: idservizio (tutto minuscolo)
    return ['idservizio'];
}

/** @deprecated usare colonneIdFiltroSupabase / candidatiIdServizioInRiga */
function colonneIdServizio() {
    return candidatiIdServizioInRiga();
}

function valoriIdPerFiltro(id) {
    // Preferisci il numero: in Supabase idservizio è numerico
    const vals = [];
    const n = parseInt(String(id), 10);
    if (!Number.isNaN(n)) vals.push(n);
    vals.push(String(id).trim());
    return [...new Set(vals)];
}

function rowToServizioCompleto(row) {
    const id = getFieldAny(row, candidatiIdServizioInRiga());
    if (!id) return null;

    const incassato = getFieldAny(row, ['Incassato', 'INCASSATO']);
    const donazioni = getFieldAny(row, ['Donazioni', 'DONAZIONI']);

    const base = {
        id: String(id),
        idColonna: trovaColonnaRow(row, candidatiIdServizioInRiga()),
        _colKm: trovaColonnaRow(row, ['Km', 'KM']),
        _colTempo: trovaColonnaRow(row, ['Tempo', 'TEMPO', 'TEMPO_ORE']),
        _colNote: trovaColonnaRow(row, ['NoteFineServizio', 'NOTAFINESERVIZIO', 'NOTE_FINE_SERVIZIO']),
        data_prelievo: formatDateItalian(getFieldAny(row, ['Prelievo_Data', 'DATA_PRELIEVO', 'Data_Prelievo'])),
        idsocio: getFieldAny(row, ['IdSocio', 'IDSOCIO']),
        socio_trasportato: getFieldAny(row, ['Trasportato', 'TRASP', 'Trasp']),
        ora_inizio: formatTimeIso(getFieldAny(row, ['Prelievo_Ora', 'ORA_PRELIEVO', 'OraPrelievo'])),
        comune_prelievo: getFieldAny(row, ['Prelievo_Comune', 'PRELIEVO_COMUNE']),
        luogo_prelievo: getFieldAny(row, ['Prelievo_Indirizzo', 'PRELIEVO_INDIRIZZO']),
        tipo_servizio: buildTipoServizioDaRow(row),
        carrozzina: getFieldAny(row, ['Carrozzina', 'CARROZZINA']),
        richiedente: getFieldAny(row, ['Richiedente', 'RICHIEDENTE']),
        motivazione: getFieldAny(row, ['Motivazione', 'MOTIVAZIONE']),
        ora_arrivo: formatDateItalian(getFieldAny(row, ['Destinazione_Data', 'DATA_DESTINAZIONE'])),
        comune_destinazione: getFieldAny(row, ['Destinazione_Comune', 'DESTINAZIONE_COMUNE']),
        luogo_destinazione: getFieldAny(row, ['Destinazione_Indirizzo', 'DESTINAZIONE_INDIRIZZO']),
        pagamento: formatEuroItaliano(donazioni),
        stato_incasso: incassato || 'DA INCASSARE',
        operatore: resolveOperatoreNome(row),
        operatore_id: resolveOperatoreId(row),
        operatore_2: (() => {
            const raw = getFieldAny(row, [
                'Accompagnatore', 'ACCOMPAGNATORE', 'accompagnatore', 'Oper2', 'OPER2'
            ]);
            if (!raw) return '';
            return nomeOperatoreDaId(raw) || raw;
        })(),
        mezzo_usato: '',
        mezzo: getFieldAny(row, ['Mezzo', 'MEZZO']),
        tempo: formatTempoDaRow(row),
        km: formatKmDaRow(row),
        km_uscita: getFieldAny(row, ['Km_uscita', 'KM_USCITA', 'km_uscita']),
        km_rientro: getFieldAny(row, ['Km_rientro', 'KM_RIENTRO', 'km_rientro']),
        tipo_pagamento: getFieldAny(row, ['TipoPagamento', 'TIPOPAGAMENTO']),
        data_bonifico: formatDateItalian(getFieldAny(row, ['Bonifico_Data', 'DATABONIFICO'])),
        data_ricevuta: formatDateItalian(getFieldAny(row, ['Ricevuta_Data', 'DATARICEVUTA'])),
        numero_ricevuta: getFieldAny(row, ['Ricevuta_numero', 'Ricevuta_Numero']),
        stato_servizio: getFieldAny(row, ['StatoServizio', 'STATOSERVIZIO']),
        note_prelievo: getFieldAny(row, [
            'Prelievo_Note', 'PRELIEVO_NOTE', 'Note_Prelievo', 'NotePrelievo', 'PrelievoNote'
        ]),
        note_arrivo: getFieldAny(row, [
            'Destinazione_Note', 'DESTINAZIONE_NOTE', 'Note_Destinazione', 'NoteDestinazione'
        ]),
        note_fine_servizio: getFieldAny(row, [
            'NoteFineServizio', 'NOTAFINESERVIZIO', 'NOTE_FINE_SERVIZIO', 'NotaFineServizio'
        ]),
        archivia: getFieldAny(row, ['Archiviazione', 'ARCHIVIAZIONE']),
        pagamento_cumulativo: isTruthyFlag(getFieldAny(row, [
            'PagamentoCumulativo', 'PAGAMENTOCUMULATIVO', 'pagamento_cumulativo'
        ])),
        pagamento_cumulativo_rif: getFieldAny(row, [
            'PagamentoCumulativo_Rif', 'PagamentoCumulativo_RIF', 'pagamento_cumulativo_rif'
        ]),
        pagamento_cumulativo_gruppo: getFieldAny(row, [
            'PagamentoCumulativo_Gruppo', 'PagamentoCumulativo_GRUPPO', 'pagamento_cumulativo_gruppo'
        ]),
        pagamento_cumulativo_numero: (() => {
            const raw = getFieldAny(row, [
                'PagamentoCumulativo_Numero', 'PagamentoCumulativo_NUMERO', 'pagamento_cumulativo_numero'
            ]);
            const n = parseInt(String(raw || '').trim(), 10);
            return Number.isFinite(n) && n > 0 ? n : 0;
        })(),
        _raw: row
    };
    const fine = leggiCampiFineServizioDaRow(row);
    return {
        ...base,
        km: fine.km || base.km,
        km_uscita: fine.km_uscita || base.km_uscita,
        km_rientro: fine.km_rientro || base.km_rientro,
        tempo: fine.tempo || base.tempo,
        note_fine_servizio: fine.note_fine_servizio || base.note_fine_servizio,
        _colKm: fine._colKm || base._colKm,
        _colKmUscita: fine._colKmUscita || 'Km_uscita',
        _colKmRientro: fine._colKmRientro || 'Km_rientro',
        _colTempo: fine._colTempo || base._colTempo,
        _colNote: fine._colNote || base._colNote,
        _raw: row
    };
}

const SUPABASE_PAGE_SIZE = 1000;
const SUPABASE_MAX_PAGES = 100;

async function scaricaRighePaginate(buildQuery) {
    const tutte = [];
    for (let page = 0; page < SUPABASE_MAX_PAGES; page++) {
        const from = page * SUPABASE_PAGE_SIZE;
        const to = from + SUPABASE_PAGE_SIZE - 1;
        const { data, error } = await buildQuery(from, to);
        if (error) throw error;
        const batch = data || [];
        tutte.push(...batch);
        if (batch.length < SUPABASE_PAGE_SIZE) break;
    }
    if (tutte.length >= SUPABASE_PAGE_SIZE * SUPABASE_MAX_PAGES) {
        console.warn('Supabase: raggiunto limite massimo righe scaricate per tabella servizi');
    }
    return tutte;
}

async function fetchServiziRange(start, endEsclusivo, forceRefresh = false) {
    const key = chiaveRangeCache(start, endEsclusivo);
    if (!forceRefresh && serviziPerRangeCache.has(key)) {
        return serviziPerRangeCache.get(key);
    }

    const serviziTable = tabella('servizi');
    const inizio = dateToIsoGiorno(start);
    const fine = fineRangeInclusive(endEsclusivo);

    let data;
    try {
        data = await scaricaRighePaginate((from, to) =>
            supabaseClient
                .from(serviziTable)
                .select('*')
                .gte('Prelievo_Data', inizio)
                .lte('Prelievo_Data', fine)
                .order('Prelievo_Data', { ascending: true })
                .range(from, to)
        );
    } catch (error) {
        console.warn('Filtro periodo fallito, scarico con paginazione:', error.message);
        data = await scaricaRighePaginate((from, to) =>
            supabaseClient
                .from(serviziTable)
                .select('*')
                .order('Prelievo_Data', { ascending: true })
                .range(from, to)
        );
    }

    const servizi = (data || [])
        .map(rowToServizioCompleto)
        .filter(Boolean)
        .filter(s => servizioNelRange(s, start, endEsclusivo));

    serviziPerRangeCache.set(key, servizi);
    return servizi;
}

async function caricaAutomezzi() {
    const { data, error } = await supabaseClient.from(tabella('automezzi')).select('*');
    if (error) {
        console.warn('Automezzi non caricati:', error.message);
        allAutomezzi = [];
        return;
    }
    allAutomezzi = (data || []).map(row => ({
        id: getFieldAny(row, ['IdAutomezzo', 'ID_AUTOMEZZO', 'id_automezzo', 'IdMezzo', 'idmezzo']),
        nr_automezzo: getFieldAny(row, ['Numero_Mezzo', 'NR_AUTOMEZZO', 'NumeroAutomezzo']),
        colore_mezzo: getFieldAny(row, ['ColoreMezzo', 'Colore_Mezzo', 'colore_mezzo', 'COLOREMEZZO']),
        marca: getFieldAny(row, ['Marca', 'MARCA']),
        modello: getFieldAny(row, ['Modello', 'MODELLO']),
        targa: getFieldAny(row, ['Targa', 'TARGA'])
    }));
}

/** Il servizio salva IdAutomezzo nel campo Mezzo. Numero_Mezzo spesso è vuoto. */
function chiaveMezzo(val) {
    const s = String(val ?? '').trim();
    if (!s || s === '0') return '';
    return s.endsWith('.0') ? s.slice(0, -2) : s;
}

function trovaAutomezzoCalendario(idSalvato) {
    const key = chiaveMezzo(idSalvato);
    if (!key || !allAutomezzi.length) return null;
    return allAutomezzi.find((a) => chiaveMezzo(a.id) === key)
        || allAutomezzi.find((a) => chiaveMezzo(a.nr_automezzo) === key)
        || null;
}

async function caricaServiziPerRange(start, endEsclusivo) {
    const servizi = await fetchServiziRange(start, endEsclusivo);
    const arricchiti = servizi.map((s) => {
        const completo = arricchisciNomeOperatore(s);
        if (completo.id) serviziById.set(String(completo.id), completo);
        return completo;
    });
    // Aggiorna la cache del range con i nomi risolti (evita ID “congelati”)
    const key = chiaveRangeCache(start, endEsclusivo);
    serviziPerRangeCache.set(key, arricchiti);
    return arricchiti;
}

function costruisciStringaMezzo(servizio) {
    const automezzo = trovaAutomezzoCalendario(servizio?.mezzo);
    const testo = etichettaAutomezzo(automezzo);
    if (testo) return testo;
    return servizio?.mezzo_usato || '';
}

/** Mezzo completo (n. interno, marca/modello, targa, colore) per la vista giorno mobile */
function mezzoETargaDaServizio(servizio) {
    const automezzo = trovaAutomezzoCalendario(servizio?.mezzo);
    const mezzo = etichettaAutomezzo(automezzo) || String(servizio?.mezzo_usato || '').trim();
    // targa e colore sono già nella stringa unica
    return { mezzo, targa: '' };
}

// ─── UI Calendario ───────────────────────────────────────────────────────────

function coloriStatoServizioCalendario(stato) {
    const s = String(stato || 'DA ESEGUIRE').trim().toUpperCase();
    if (s === 'COMPLETATO') {
        return { backgroundColor: '#e57373', borderColor: '#c62828', textColor: '#1a1a1a' };
    }
    if (s === 'ESEGUITO') {
        return { backgroundColor: '#5cb85c', borderColor: '#449d44', textColor: '#1a1a1a' };
    }
    if (s === 'ANNULLATO') {
        return { backgroundColor: '#bdbdbd', borderColor: '#9e9e9e', textColor: '#424242' };
    }
    return { backgroundColor: '#ffd966', borderColor: '#d4a800', textColor: '#1a1a1a' };
}

function classeStatoServizioCalendario(stato) {
    const s = String(stato || 'DA ESEGUIRE').trim().toUpperCase();
    if (s === 'COMPLETATO') return 'cal-stato-completato';
    if (s === 'ESEGUITO') return 'cal-stato-eseguito';
    if (s === 'ANNULLATO') return 'cal-stato-annullato';
    return 'cal-stato-da-eseguire';
}

function applicaColoriEventoCalendario(info) {
    const servizio = info.event.extendedProps?.servizio;
    const colori = coloriStatoServizioCalendario(servizio?.stato_servizio);
    const el = info.el;
    el.style.setProperty('--fc-event-bg-color', colori.backgroundColor);
    el.style.setProperty('--fc-event-border-color', colori.borderColor);
    el.style.backgroundColor = colori.backgroundColor;
    el.style.borderColor = colori.borderColor;
    el.style.color = colori.textColor;
    el.classList.add(classeStatoServizioCalendario(servizio?.stato_servizio));
}

function servizioToEvent(servizio) {
    const start = dataOraToIso(servizio.data_prelievo, null);
    if (!start) return null;
    const colori = coloriStatoServizioCalendario(servizio.stato_servizio);
    return {
        id: String(servizio.id || `tmp-${Math.random()}`),
        title: servizio.socio_trasportato || 'Servizio',
        start,
        allDay: true,
        order: minutiDaOra(servizio.ora_inizio),
        backgroundColor: colori.backgroundColor,
        borderColor: colori.borderColor,
        textColor: colori.textColor,
        classNames: [classeStatoServizioCalendario(servizio.stato_servizio)],
        extendedProps: { servizio }
    };
}

const MESI_ITALIANI = [
    'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
    'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'
];
const GIORNI_SETTIMANA = [
    'Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'
];

function formattaGiornoMobile(date) {
    const d = date instanceof Date ? date : new Date(date);
    return {
        data: `${d.getDate()} ${MESI_ITALIANI[d.getMonth()]} ${d.getFullYear()}`,
        giorno: GIORNI_SETTIMANA[d.getDay()]
    };
}

function htmlIntestazioneGiornoMobile(date) {
    const { data, giorno } = formattaGiornoMobile(date);
    return `<div class="cal-week-day-header">
        <div class="cal-week-day-data">${escapeHtml(data)}</div>
        <div class="cal-week-day-nome">${escapeHtml(giorno)}</div>
    </div>`;
}

function dayHeaderDidMountListaMobile(arg) {
    if (!isVistaMobileCalendario() || !isVistaListaMobile(arg.view?.type)) return;
    if (arg.el) arg.el.innerHTML = htmlIntestazioneGiornoMobile(arg.date);
}

function dataDaElementoGiornoList(el) {
    if (!el?.classList) return null;
    const cls = [...el.classList].find(c => /^fc-day-\d{4}-\d{2}-\d{2}$/.test(c));
    if (!cls) return null;
    const [y, m, d] = cls.replace('fc-day-', '').split('-').map(Number);
    return new Date(y, m - 1, d);
}

function applicaIntestazioniGiornoListaMobile() {
    if (!isVistaMobileCalendario() || !calendar || !isVistaListaMobile(calendar.view?.type)) return;
    const mount = document.getElementById('calendario-mount');
    if (!mount) return;
    mount.querySelectorAll('.fc-listWeek-view .fc-list-day').forEach((dayEl) => {
        const data = dataDaElementoGiornoList(dayEl);
        const cushion = dayEl.querySelector('.fc-list-day-cushion');
        if (!data || !cushion) return;
        cushion.innerHTML = htmlIntestazioneGiornoMobile(data);
    });
}

function htmlIconaCarrozzina(carrozzina) {
    const v = String(carrozzina || '').trim().toUpperCase();
    let file = '';
    let label = '';
    if (v === 'SOCIO') {
        file = 'assets/carrozzina-bleu.png?v=4';
        label = 'Carrozzina socio';
    } else if (v === 'AUSER') {
        file = 'assets/carrozzina-verde.png?v=2';
        label = 'Carrozzina AUSER';
    } else {
        return '';
    }
    return `<img class="cal-icona-carrozzina" src="${file}" alt="${escapeHtml(label)}" title="${escapeHtml(label)}" width="16" height="16" decoding="async">`;
}

/** Nome + icona opzionale (es. carrozzina) */
function htmlTestoConIcona(testo, iconaHtml) {
    const nome = String(testo || '').trim();
    if (!nome && !iconaHtml) return '';
    if (!nome) return iconaHtml || '';
    if (!iconaHtml) return escapeHtml(nome);
    return `<span class="cal-event-socio-wrap">${escapeHtml(nome)}${iconaHtml}</span>`;
}

function renderEventContent(arg) {
    const raw = arg.event.extendedProps.servizio || {};
    const fromMap = raw.id ? serviziById.get(String(raw.id)) : null;
    const s = arricchisciNomeOperatore(fromMap || raw);
    const vista = arg.view?.type || '';
    const isGiorno = vista === 'dayGridDay';
    const ora = s.ora_inizio || '';
    const socio = s.socio_trasportato || '';
    const op = s.operatore || '';
    const tipoCarr = String(s.carrozzina || '').trim().toUpperCase();
    const icona = htmlIconaCarrozzina(s.carrozzina);

    // Mese/settimana/lista: icona sul trasportato
    // Vista giorno: SOCIO → trasportato, AUSER → operatore
    let iconaTrasportato = icona;
    let iconaOperatore = '';
    if (isGiorno) {
        if (tipoCarr === 'AUSER') {
            iconaTrasportato = '';
            iconaOperatore = icona;
        } else if (tipoCarr === 'SOCIO') {
            iconaTrasportato = icona;
            iconaOperatore = '';
        }
    }

    const socioHtml = htmlTestoConIcona(socio, iconaTrasportato);
    const opHtml = htmlTestoConIcona(op, iconaOperatore);
    const acc = String(s.operatore_2 || '').trim();
    const isSettimana = vista === 'dayGridWeek' || isVistaListaMobile(vista);
    const titleText = [ora, socio, op, isSettimana || isGiorno ? acc : '']
        .filter(p => String(p).trim() !== '')
        .join(' · ') || '—';
    const titleAttr = escapeHtml(titleText);

    if (isSettimana) {
        const { mezzo, targa } = mezzoETargaDaServizio(s);
        const mezzoTarga = [mezzo, targa].filter(p => String(p).trim() !== '');
        const mezzoHtml = mezzoTarga.length
            ? `<span class="cal-event-mezzo">${escapeHtml(mezzoTarga.join(' '))}</span>`
            : '';
        const partiSinistra = [];
        if (ora.trim()) partiSinistra.push(`<span class="cal-event-ora">${escapeHtml(ora)}</span>`);
        if (socioHtml) partiSinistra.push(socioHtml);
        const sinistraHtml = partiSinistra.length
            ? `<span class="cal-event-week-main">${partiSinistra.join(' · ')}</span>`
            : '';
        const riga1 = (sinistraHtml || mezzoHtml)
            ? `<span class="cal-event-riga-settimana">${sinistraHtml}${mezzoHtml}</span>`
            : '';
        const accHtml = acc
            ? `<span class="cal-event-acc">${escapeHtml(acc)}</span>`
            : '';
        const riga2 = (op.trim() || acc)
            ? `<span class="cal-event-riga-op">${op.trim() ? `<span class="cal-event-op">${escapeHtml(op)}</span>` : '<span class="cal-event-op"></span>'}${accHtml}</span>`
            : '';
        const titleWeek = [ora, socio, op, acc, ...mezzoTarga]
            .filter(p => String(p).trim() !== '')
            .join(' · ') || '—';
        const righe = [riga1, riga2].filter(Boolean);
        return {
            html: `<div class="cal-event cal-event-week" title="${escapeHtml(titleWeek)}">${righe.length ? righe.join('') : '—'}</div>`
        };
    }

    if (isVistaMobileCalendario() && isGiorno) {
        const { mezzo, targa } = mezzoETargaDaServizio(s);
        const mezzoTarga = [mezzo, targa].filter(p => String(p).trim() !== '');
        const mezzoHtml = mezzoTarga.length
            ? `<span class="cal-event-mezzo">${escapeHtml(mezzoTarga.join(' '))}</span>`
            : '';
        const rigaOra = (ora.trim() || mezzoHtml)
            ? `<span class="cal-event-riga-ora">${ora.trim() ? `<span class="cal-event-ora">${escapeHtml(ora)}</span>` : ''}${mezzoHtml}</span>`
            : '';
        const accHtml = acc
            ? `<span class="cal-event-acc">${escapeHtml(acc)}</span>`
            : '';
        const rigaOp = (op.trim() || acc)
            ? `<span class="cal-event-riga-op">${opHtml || '<span class="cal-event-op"></span>'}${accHtml}</span>`
            : '';
        const titleDay = [ora, socio, op, acc, ...mezzoTarga]
            .filter(p => String(p).trim() !== '')
            .join(' · ') || '—';
        const righe = [
            rigaOra,
            socioHtml ? `<span class="cal-event-socio">${socioHtml}</span>` : '',
            rigaOp
        ].filter(Boolean);
        const html = righe.length
            ? `<div class="cal-event cal-event-mobile" title="${escapeHtml(titleDay)}">${righe.join('')}</div>`
            : `<div class="cal-event cal-event-mobile" title="—">—</div>`;
        return { html };
    }

    const parti = [];
    if (ora.trim()) parti.push(escapeHtml(ora));
    if (socioHtml) parti.push(socioHtml);
    if (op.trim()) {
        // Fuori dalla vista giorno l'icona resta sul trasportato; operatore solo testo
        const opTesto = isGiorno ? opHtml : escapeHtml(op);
        parti.push(`<span class="cal-event-op">${opTesto}</span>`);
    }
    const riga = parti.length ? parti.join(' · ') : '—';
    return { html: `<div class="cal-event" title="${titleAttr}">${riga}</div>` };
}

function aggiornaContatore(num) {
    const el = document.getElementById('calendario-count');
    if (el) el.textContent = `(${num})`;
}

function setLoading(visible, messaggio) {
    const el = document.getElementById('calendario-loading');
    if (!el) return;
    if (visible) {
        el.textContent = messaggio || 'Caricamento servizi...';
        el.classList.remove('hidden');
    } else {
        el.classList.add('hidden');
    }
}

let modalitaAnteprima = false;

async function aggiornaEventiCalendario() {
    if (modalitaAnteprima) {
        setLoading(false);
        return;
    }
    if (!calendar) return;
    const reqId = ++loadRequestId;
    setLoading(true);
    try {
        const view = calendar.view;
        const servizi = await caricaServiziPerRange(view.activeStart, view.activeEnd);
        if (reqId !== loadRequestId) return;
        serviziVistaCorrente = servizi;
        const eventi = servizi.map(servizioToEvent).filter(Boolean);
        calendar.removeAllEvents();
        calendar.addEventSource(eventi);
        aggiornaContatore(eventi.length);
        setLoading(false);
        requestAnimationFrame(() => {
            applicaIntestazioniGiornoListaMobile();
            aggiornaSottotitoloMobile();
        });
    } catch (error) {
        if (reqId !== loadRequestId) return;
        serviziVistaCorrente = [];
        console.error('Errore aggiornamento calendario:', error);
        setLoading(true, `Errore: ${error.message || error}`);
    }
}

function normalizzaTempoPerSupabase(tempoStr) {
    const s = String(tempoStr || '').trim();
    if (!s) return null;
    const match = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return s;
    const h = String(parseInt(match[1], 10)).padStart(2, '0');
    const m = match[2];
    const sec = match[3] || '00';
    return `${h}:${m}:${sec}`;
}

function invalidaCachePeriodoServizio() {
    invalidaCacheServizi();
}

async function ricaricaServizioDaSupabase(servizio) {
    if (!servizio?.id || !supabaseClient) return servizio;

    const table = tabella('servizi');
    const id = String(servizio.id).trim();
    const idNum = parseInt(id, 10);

    // idservizio è numerico in Supabase — prova prima con numero
    if (!Number.isNaN(idNum)) {
        const { data, error } = await supabaseClient
            .from(table)
            .select('*')
            .eq('idservizio', idNum)
            .limit(1);

        if (!error && data?.length) {
            const completo = rowToServizioCompleto(data[0]);
            if (completo) {
                aggiornaServizioInCache(completo);
                if (calendar) {
                    const ev = calendar.getEventById(String(completo.id));
                    if (ev) ev.setExtendedProp('servizio', completo);
                }
                return completo;
            }
        }
        if (error) console.warn('Ricarica idservizio numerico:', error.message);
    }

    // Solo colonne davvero presenti nello schema (niente IdServizio fittizio nell'.or)
    const idCols = colonneIdFiltroSupabase(servizio);

    for (const idCol of idCols) {
        for (const idVal of valoriIdPerFiltro(servizio.id)) {
            const { data, error } = await supabaseClient
                .from(table)
                .select('*')
                .eq(idCol, idVal)
                .limit(1);

            if (error) {
                console.warn('Ricarica servizio fallita:', idCol, error.message);
                continue;
            }
            if (data?.length) {
                const completo = rowToServizioCompleto(data[0]);
                if (completo) {
                    aggiornaServizioInCache(completo);
                    if (calendar) {
                        const ev = calendar.getEventById(String(completo.id));
                        if (ev) ev.setExtendedProp('servizio', completo);
                    }
                    return completo;
                }
            }
        }
    }

    console.warn('Servizio non ricaricato da Supabase, id=', id);
    return servizio;
}

function buildPayloadFineServizio(servizio, km, kmUscita, kmRientro, tempoRaw, note) {
    const payload = {};
    payload[servizio._colKm || 'Km'] = km;
    payload[servizio._colKmUscita || 'Km_uscita'] = kmUscita;
    payload[servizio._colKmRientro || 'Km_rientro'] = kmRientro;
    payload[servizio._colNote || 'NoteFineServizio'] = note;
    const colTempo = servizio._colTempo || 'Tempo';
    const tempoNorm = normalizzaTempoPerSupabase(tempoRaw);
    if (tempoNorm !== null) payload[colTempo] = tempoNorm;

    // Dopo compilazione dati fine servizio → stato COMPLETATO
    const raw = servizio._raw || {};
    const keys = Object.keys(raw);
    let colStato = 'StatoServizio';
    if (keys.length) {
        const found = keys.find((k) => ['statoservizio', 'stato_servizio'].includes(k.toLowerCase()))
            || keys.find((k) => k.toLowerCase().includes('statoservizio') || k.toLowerCase() === 'stato');
        if (found) colStato = found;
    }
    payload[colStato] = 'COMPLETATO';
    applicaAuditModificaSuPayload(payload, servizio);

    return payload;
}

function messaggioErroreSalvataggio(error) {
    const msg = error?.message || String(error);
    // Messaggio già completo (con istruzioni SQL): non aggiungere altro
    if (/SQL Editor|supabase-policy-update-servizi/i.test(msg)) return msg;
    if (/policy|permission|42501|403|JWT/i.test(msg)) {
        return `${msg}\n\nVerifica di aver eseguito su Supabase la policy UPDATE (file supabase-policy-update-servizi.sql).`;
    }
    return msg;
}

async function patchFineServizioSupabase(servizio, km, kmUscita, kmRientro, tempoRaw, note) {
    const table = tabella('servizi');
    const payload = buildPayloadFineServizio(servizio, km, kmUscita, kmRientro, tempoRaw, note);
    const idCols = colonneIdFiltroSupabase(servizio);

    let ultimoErrore = null;

    for (const idCol of idCols) {
        for (const idVal of valoriIdPerFiltro(servizio.id)) {
            const { data, error } = await supabaseClient
                .from(table)
                .update(payload)
                .eq(idCol, idVal)
                .select('*');

            if (error) {
                ultimoErrore = error;
                continue;
            }
            if (data && data.length > 0) {
                const aggiornato = rowToServizioCompleto(data[0]);
                if (aggiornato) return aggiornato;
            }
        }
    }

    if (ultimoErrore) throw ultimoErrore;
    throw new Error(
        'Nessuna riga aggiornata su Supabase. Controlla permessi UPDATE (SQL operatori_aggiornano_servizi) e idservizio.'
    );
}

function aggiornaServizioInCache(servizioAggiornato) {
    if (!servizioAggiornato?.id) return;
    serviziById.set(String(servizioAggiornato.id), servizioAggiornato);
    serviziPerRangeCache.forEach((lista) => {
        if (!Array.isArray(lista)) return;
        const idx = lista.findIndex(s => String(s.id) === String(servizioAggiornato.id));
        if (idx >= 0) lista[idx] = { ...lista[idx], ...servizioAggiornato };
    });
}

function creaCampoDettaglio(label, value, classe = '') {
    return `<div class="dettaglio-field ${classe}">
        <label>${escapeHtml(label)}</label>
        <input type="text" value="${escapeHtml(value)}" readonly>
    </div>`;
}

function creaNotaDettaglio(label, value) {
    return `<div class="dettaglio-field field-note">
        <label>${escapeHtml(label)}</label>
        <textarea readonly>${escapeHtml(value)}</textarea>
    </div>`;
}

function formatTelefonoConRiferimento(t) {
    const num = String(t?.Telefono ?? t?.telefono ?? '').trim();
    if (!num) return '';
    const rif = String(t?.Riferimento ?? t?.riferimento ?? '').trim();
    return rif ? `${num} (${rif})` : num;
}

function isTelefonoPrincipaleRow(t) {
    const p = t?.Principale ?? t?.principale;
    return p === true || p === 'true' || p === 'TRUE' || p === 1 || p === '1';
}

/** Telefono principale + altri da Telefoni_supa (via IdSocio) */
async function caricaTelefoniSocio(idsocio) {
    const id = String(idsocio || '').trim();
    if (!id || !supabaseClient) return { principale: '', altri: '' };

    try {
        const table = tabella('telefoni') || 'Telefoni_supa';
        const idNum = parseInt(id, 10);
        const filtro = Number.isNaN(idNum) ? id : idNum;
        const { data, error } = await supabaseClient
            .from(table)
            .select('*')
            .eq('IdSocio', filtro)
            .order('OrdineUtilizzo', { ascending: true, nullsFirst: false });

        if (error) throw error;
        const telefoni = Array.isArray(data) ? data : [];

        const principaleItem = telefoni.find((t) => isTelefonoPrincipaleRow(t) && formatTelefonoConRiferimento(t))
            || telefoni.find((t) => formatTelefonoConRiferimento(t));

        const principale = principaleItem ? formatTelefonoConRiferimento(principaleItem) : '';
        const altri = telefoni
            .filter((t) => t !== principaleItem && formatTelefonoConRiferimento(t))
            .map(formatTelefonoConRiferimento)
            .filter(Boolean)
            .join(' · ');

        return { principale, altri };
    } catch (err) {
        console.warn('Telefoni socio non disponibili:', err);
        return { principale: '', altri: '' };
    }
}

function etichettaAutomezzo(automezzo) {
    if (!automezzo) return '';
    const nrInterno = String(automezzo.nr_automezzo || '').trim();
    const nome = [automezzo.marca, automezzo.modello]
        .map((p) => String(p || '').trim())
        .filter(Boolean)
        .join(' - ');
    const targa = String(automezzo.targa || '').trim();
    const colore = String(automezzo.colore_mezzo || '').trim();

    let base = '';
    if (nome && targa) base = `${nome} (${targa})`;
    else if (nome) base = nome;
    else if (targa) base = `(${targa})`;

    const parti = [];
    if (nrInterno) parti.push(nrInterno);
    if (base) parti.push(base);
    if (colore) parti.push(colore);
    return parti.join(' · ');
}

function stringaMezzoVisibile(servizio) {
    const auto = trovaAutomezzoCalendario(servizio?.mezzo);
    const testo = etichettaAutomezzo(auto);
    if (testo) return testo;
    const id = chiaveMezzo(servizio?.mezzo);
    return id ? `Mezzo ${id}` : '';
}

function getOpzioniModificaAdmin() {
    const mezzi = (allAutomezzi || [])
        .map((a) => {
            const value = chiaveMezzo(a.id) || chiaveMezzo(a.nr_automezzo);
            if (!value) return null;
            const label = etichettaAutomezzo(a) || `Mezzo ${value}`;
            return { value, label };
        })
        .filter(Boolean)
        .sort((a, b) => a.label.localeCompare(b.label, 'it'));

    return {
        ...OPZIONI_DEFAULT,
        operatori: allOperatori.length ? allOperatori : [],
        accompagnatori: allAccompagnatori.length ? allAccompagnatori : [],
        mezzi
    };
}

function aggiornaPulsantiFooterModale() {
    const btnSalva = document.getElementById('btn-salva-modifiche-servizio');
    const admin = isUtenteAdmin(permessiCorrenti);
    if (btnSalva) {
        if (admin) btnSalva.removeAttribute('hidden');
        else btnSalva.setAttribute('hidden', 'hidden');
    }
}

function apriModalServizio(servizio) {
    const modal = document.getElementById('modal-servizio');
    const body = document.getElementById('modal-servizio-body');
    const title = document.getElementById('modal-servizio-title');
    if (!modal || !body) return;

    servizioCorrente = servizio;
    if (title) title.textContent = `SERVIZIO ${servizio.id || ''} — ${servizio.socio_trasportato || ''}`;

    body.innerHTML = '<p class="modal-caricamento">Caricamento dati servizio...</p>';
    aggiornaPulsantiFooterModale();
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
}

async function renderModalServizio(servizio) {
    const body = document.getElementById('modal-servizio-body');
    const title = document.getElementById('modal-servizio-title');
    if (!body) return;

    servizioCorrente = servizio;
    const mezzo = stringaMezzoVisibile(servizio);
    if (title) title.textContent = `SERVIZIO ${servizio.id || ''} — ${servizio.socio_trasportato || ''}`;
    aggiornaPulsantiFooterModale();

    const telefoni = await caricaTelefoniSocio(servizio.idsocio);

    if (isUtenteAdmin(permessiCorrenti)) {
        const opzioni = getOpzioniModificaAdmin();
        const idOpSelect = idOperatorePerSelect(servizio, opzioni.operatori);
        const nomeOp = String(servizio.operatore || '').trim();
        if (idOpSelect && nomeOp && !/^-?\d+(\.0)?$/.test(nomeOp)
            && !opzioni.operatori.some((o) => idOperatoreNorm(o.value) === idOpSelect)) {
            opzioni.operatori = [{ value: idOpSelect, label: nomeOp }, ...opzioni.operatori];
        }
        const nomeAcc = String(servizio.operatore_2 || '').trim();
        if (nomeAcc && !opzioni.accompagnatori.some((o) => o.value === nomeAcc)) {
            opzioni.accompagnatori = [{ value: nomeAcc, label: nomeAcc }, ...opzioni.accompagnatori];
        }
        const servizioForm = { ...servizio, operatore_id: idOpSelect || servizio.operatore_id };
        body.innerHTML = htmlDettaglioServizioEditabile(servizioForm, opzioni, telefoni)
            + htmlRigaTrattaSePresente(servizio);
        valorizzaNoteFineEditabili(body, testoNoteFineVisibile(servizio.note_fine_servizio));
        return;
    }

    body.innerHTML = `
        <div class="dettaglio-section">
            <div class="dettaglio-row">
                ${creaCampoDettaglio('IDSERVIZIO', servizio.id, 'field-small')}
                ${creaCampoDettaglio('IDSOCIO', servizio.idsocio, 'field-small')}
                ${creaCampoDettaglio('DATA PRELIEVO', servizio.data_prelievo, 'field-medium')}
                ${creaCampoDettaglio('ORA SOTTOCASA', servizio.ora_inizio, 'field-small')}
                ${creaCampoDettaglio('COMUNE PRELIEVO', servizio.comune_prelievo)}
                ${creaCampoDettaglio('LUOGO PRELIEVO', servizio.luogo_prelievo, 'field-large')}
            </div>
            <div class="dettaglio-row">
                ${creaNotaDettaglio('NOTE PRELIEVO', servizio.note_prelievo)}
            </div>
            <div class="dettaglio-row">
                ${creaCampoDettaglio('TRASPORTATO', servizio.socio_trasportato, 'field-trasportato')}
                ${creaCampoDettaglio('RICHIEDENTE', servizio.richiedente)}
                ${creaCampoDettaglio('TIPO SERVIZIO', servizio.tipo_servizio, 'field-tipo-servizio')}
                ${creaCampoDettaglio('CARROZZINA', servizio.carrozzina, 'field-carrozzina')}
                ${creaCampoDettaglio('MOTIVAZIONE', servizio.motivazione, 'field-large')}
            </div>
            <div class="dettaglio-row">
                ${creaCampoDettaglio('ORA ARRIVO', servizio.ora_arrivo, 'field-small')}
                ${creaCampoDettaglio('COMUNE DESTINAZIONE', servizio.comune_destinazione)}
                ${creaCampoDettaglio('LUOGO DESTINAZIONE', servizio.luogo_destinazione, 'field-large')}
                ${creaCampoDettaglio('STATO INCASSO', servizio.stato_incasso)}
                ${creaCampoDettaglio('TIPO PAGAMENTO', servizio.tipo_pagamento)}
            </div>
            <div class="dettaglio-row dettaglio-row-telefoni">
                ${creaCampoDettaglio('TELEFONO PRINCIPALE', telefoni.principale, 'field-tel-principale')}
                ${creaCampoDettaglio('ALTRI TELEFONI', telefoni.altri, 'field-altri-telefoni')}
            </div>
            <div class="dettaglio-row">
                ${creaNotaDettaglio('NOTE ARRIVO', servizio.note_arrivo)}
            </div>
            <div class="dettaglio-row">
                ${creaCampoDettaglio('OPERATORE', nominativoOperatoreVisibile(servizio), 'field-half')}
                ${creaCampoDettaglio('ACCOMPAGNATORE', servizio.operatore_2 || '', 'field-half')}
                ${creaCampoDettaglio('MEZZO USATO', mezzo, 'field-large')}
                ${creaCampoDettaglio('TEMPO', servizio.tempo, 'field-small')}
                ${creaCampoDettaglio('KM', servizio.km, 'field-small')}
            </div>
            <div class="dettaglio-row">
                ${creaCampoDettaglio('PAGAMENTO', servizio.pagamento)}
                ${creaCampoDettaglio('DATA BONIFICO', servizio.data_bonifico)}
                ${creaCampoDettaglio('DATA RICEVUTA', servizio.data_ricevuta)}
                ${creaCampoDettaglio('NUMERO RICEVUTA', servizio.numero_ricevuta)}
                ${creaCampoDettaglio('STATO SERVIZIO', servizio.stato_servizio)}
            </div>
            ${htmlRigaTrattaSePresente(servizio)}
            <div class="dettaglio-row">
                ${creaNotaDettaglio('NOTE FINE SERVIZIO', testoNoteFineVisibile(servizio.note_fine_servizio))}
            </div>
        </div>
    `;
}

async function assicuratiSessionePerSalvataggio() {
    if (accessTokenCorrente.startsWith('eyJ')) return true;
    try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        impostaAccessToken(session);
        return !!(session?.access_token);
    } catch (err) {
        console.warn('Sessione non recuperata prima del salvataggio:', err);
        return false;
    }
}

async function patchServizioCompletoSupabase(servizio, payloadConMeta) {
    const table = tabella('servizi');
    const payload = payloadSenzaMeta(payloadConMeta);
    const idCols = colonneIdFiltroSupabase(servizio);
    let ultimoErrore = null;
    let rigaTrovataInLettura = false;

    // Verifica che la riga esista in lettura con lo stesso filtro
    for (const idCol of idCols) {
        for (const idVal of valoriIdPerFiltro(servizio.id)) {
            const { data: found, error: errFind } = await supabaseClient
                .from(table)
                .select('*')
                .eq(idCol, idVal)
                .limit(1);
            if (!errFind && found?.length) {
                rigaTrovataInLettura = true;
                break;
            }
        }
        if (rigaTrovataInLettura) break;
    }

    for (const idCol of idCols) {
        for (const idVal of valoriIdPerFiltro(servizio.id)) {
            const { data, error } = await supabaseClient
                .from(table)
                .update(payload)
                .eq(idCol, idVal)
                .select('*');

            if (error) {
                ultimoErrore = error;
                const msg = String(error.message || error);
                // Se manca la colonna usata nel filtro, prova il nome successivo
                const filtroAssente = new RegExp(
                    '\\b' + idCol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b'
                ).test(msg) && /does not exist|could not find/i.test(msg);
                if (filtroAssente) continue;
                // Errori di schema sul payload: non ha senso ritentare con lo stesso payload
                if (/column|schema|PGRST204|Could not find|invalid input/i.test(msg)) {
                    throw error;
                }
                continue;
            }
            if (data && data.length > 0) {
                const aggiornato = rowToServizioCompleto(data[0]);
                if (aggiornato) return aggiornato;
            }
        }
    }

    if (ultimoErrore) throw ultimoErrore;
    if (rigaTrovataInLettura) {
        throw new Error(
            'Il servizio esiste ma non è stato aggiornato.\n\n' +
            'Cosa fare (una sola volta):\n' +
            '1) Apri Supabase → SQL Editor\n' +
            '2) Incolla e premi Run il contenuto del file supabase-policy-update-servizi.sql\n' +
            '3) Sul telefono: esci, rientra e riprova a salvare'
        );
    }
    throw new Error(
        'Nessuna riga aggiornata su Supabase. Controlla permessi UPDATE e idservizio.'
    );
}

function mostraErroreModaleServizio(msg) {
    const body = document.getElementById('modal-servizio-body');
    if (!body) return;
    let el = document.getElementById('modal-servizio-errore-edit');
    if (!msg) {
        el?.remove();
        return;
    }
    if (!el) {
        el = document.createElement('p');
        el.id = 'modal-servizio-errore-edit';
        el.className = 'modal-servizio-errore-edit';
        el.setAttribute('role', 'alert');
        body.prepend(el);
    }
    el.textContent = msg;
}

function mostraOkModaleServizio(msg) {
    const body = document.getElementById('modal-servizio-body');
    if (!body) return;
    document.getElementById('modal-servizio-errore-edit')?.remove();
    let el = document.getElementById('modal-servizio-ok-edit');
    if (!msg) {
        el?.remove();
        return;
    }
    if (!el) {
        el = document.createElement('p');
        el.id = 'modal-servizio-ok-edit';
        el.className = 'modal-servizio-ok-edit';
        el.setAttribute('role', 'status');
        body.prepend(el);
    }
    el.textContent = msg;
}

async function salvaModificheServizioAdmin() {
    if (!isUtenteAdmin(permessiCorrenti) || !servizioCorrente?.id) return;

    const body = document.getElementById('modal-servizio-body');
    const btn = document.getElementById('btn-salva-modifiche-servizio');
    const dati = raccogliDatiModaleAdmin(body);

    if (dati.tempo && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(dati.tempo)) {
        mostraErroreModaleServizio('Formato TEMPO non valido. Usa ore:minuti, es. 01:30');
        return;
    }

    const sessioneOk = await assicuratiSessionePerSalvataggio();
    if (!sessioneOk) {
        mostraErroreModaleServizio('Sessione scaduta. Esci e rientra, poi riprova a salvare.');
        return;
    }

    // Ricarica sempre la riga grezza prima del salvataggio (nomi colonna reali)
    try {
        servizioCorrente = await ricaricaServizioDaSupabase(servizioCorrente);
    } catch (err) {
        console.warn('Ricarica prima del salvataggio:', err);
    }

    mostraErroreModaleServizio('');
    mostraOkModaleServizio('');
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'SALVATAGGIO...';
    }

    try {
        const payload = buildPayloadUpdateServizio(
            servizioCorrente,
            { ...dati, modificato_da: formatoAccountCorrente() },
            mergeNoteFineConTratta
        );
        const noteAttese = String(dati.note_prelievo ?? '');
        console.log('Salvataggio servizio', servizioCorrente.id, {
            note_prelievo: noteAttese,
            colNote: payload.__meta?.colNotePrelievo,
            chiaviPayload: Object.keys(payloadSenzaMeta(payload)),
            haToken: accessTokenCorrente.startsWith('eyJ')
        });

        if (noteAttese && !payload.__meta?.colNotePrelievo) {
            console.warn('Colonna note prelievo non risoluta, provo comunque Prelievo_Note');
        }

        let aggiornato = await patchServizioCompletoSupabase(servizioCorrente, payload);

        // Verifica rileggendo da Supabase (evita falsi positivi)
        aggiornato = await ricaricaServizioDaSupabase(aggiornato);
        const noteLette = String(aggiornato?.note_prelievo ?? '');
        if (noteAttese && noteLette.trim() !== noteAttese.trim()) {
            throw new Error(
                `Salvataggio non confermato su Supabase.\n` +
                `Note inviate: "${noteAttese}"\n` +
                `Note rilette: "${noteLette || '(vuoto)'}"\n` +
                `Colonna usata: ${payload.__meta?.colNotePrelievo || '?'}`
            );
        }

        servizioCorrente = aggiornato;
        aggiornaServizioInCache(aggiornato);
        invalidaCachePeriodoServizio();
        if (calendar) {
            const ev = calendar.getEventById(String(aggiornato.id));
            if (ev) {
                ev.setExtendedProp('servizio', aggiornato);
                const colori = coloriStatoServizioCalendario(aggiornato.stato_servizio);
                ev.setProp('backgroundColor', colori.backgroundColor);
                ev.setProp('borderColor', colori.borderColor);
                ev.setProp('textColor', colori.textColor);
            }
            await aggiornaEventiCalendario();
        }
        renderModalServizio(aggiornato);
        mostraOkModaleServizio('Modifiche salvate su Supabase.');
    } catch (err) {
        console.error('Errore salvataggio modifiche servizio:', err);
        mostraErroreModaleServizio(messaggioErroreSalvataggio(err));
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'SALVA MODIFICHE';
        }
    }
}

async function apriModalServizioConRefresh(servizio) {
    apriModalServizio(servizio);
    try {
        const fresco = await ricaricaServizioDaSupabase(servizio);
        renderModalServizio(fresco);
    } catch (err) {
        console.error('Errore ricarica servizio:', err);
        renderModalServizio(servizio);
    }
}

function chiudiModalServizio() {
    chiudiModalCompila();
    const modal = document.getElementById('modal-servizio');
    if (!modal) return;
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
    servizioCorrente = null;
}

function parseNumeroKm(val) {
    const s = String(val || '').trim().replace(',', '.');
    if (!s) return null;
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : null;
}

function formattaKmCalcolato(n) {
    return String(Math.trunc(n) === n ? Math.trunc(n) : n);
}

/** Se uscita e rientro sono entrambi compilati, imposta KM = rientro - uscita */
function aggiornaKmCalcolatoDaUscitaRientro() {
    const uscitaEl = document.getElementById('compila-km-uscita');
    const rientroEl = document.getElementById('compila-km-rientro');
    const kmEl = document.getElementById('compila-km');
    if (!uscitaEl || !rientroEl || !kmEl) return;

    const uscitaRaw = uscitaEl.value.trim();
    const rientroRaw = rientroEl.value.trim();
    if (!uscitaRaw || !rientroRaw) return;

    const uscita = parseNumeroKm(uscitaRaw);
    const rientro = parseNumeroKm(rientroRaw);
    if (uscita === null || rientro === null) return;

    kmEl.value = formattaKmCalcolato(rientro - uscita);
}

function parseKmConfrontoCompila(raw) {
    const s = String(raw ?? '').trim().replace(/\s/g, '');
    if (!s) return null;
    let numero;
    if (s.includes('.') && s.includes(',')) {
        numero = parseFloat(s.replace(/\./g, '').replace(',', '.'));
    } else if (s.includes(',')) {
        numero = parseFloat(s.replace(',', '.'));
    } else {
        numero = parseFloat(s);
    }
    if (!Number.isFinite(numero) || numero <= 0) return null;
    return numero;
}

function formattaKmMemorizzatiCompila(n) {
    const arrotondato = Math.round(n * 100) / 100;
    if (Number.isInteger(arrotondato)) return String(arrotondato);
    return String(arrotondato).replace('.', ',');
}

function normalizzaMezzoKeyCompila(raw) {
    let t = String(raw ?? '').trim();
    if (!t) return '';
    if (t.endsWith('.0')) t = t.slice(0, -2);
    if (/^\d+$/.test(t)) return String(parseInt(t, 10));
    return t.toUpperCase();
}

function normalizzaDataKmCompila(raw) {
    const s = String(raw ?? '').trim();
    if (s.length >= 10 && s[4] === '-') return s.slice(0, 10);
    const parts = s.split('/');
    if (parts.length === 3 && parts[2].length === 4) {
        const mese = parts[1].padStart(2, '0');
        const giorno = parts[0].padStart(2, '0');
        return `${parts[2]}-${mese}-${giorno}`;
    }
    return '';
}

function servizioKmPiuRecente(data, id, attualeData, attualeId) {
    if (data) {
        if (!attualeData || data > attualeData) return true;
        return data === attualeData && id > attualeId;
    }
    return !attualeData && id > attualeId;
}

function servizioKmEPrecedente(data, id, dataCorrente, idCorrente) {
    if (id === idCorrente) return false;
    if (dataCorrente && data) {
        if (data < dataCorrente) return true;
        return data === dataCorrente && id < idCorrente;
    }
    return !dataCorrente;
}

function scegliKmRientroPrecedente(rows, servizio) {
    const mezzoKey = normalizzaMezzoKeyCompila(servizio?.mezzo);
    const escludiId = parseInt(servizio?.id, 10) || 0;
    const dataCorrente = normalizzaDataKmCompila(servizio?.data_prelievo);
    let precedente = null;
    let altro = null;

    for (const row of rows || []) {
        const mezzoRiga = normalizzaMezzoKeyCompila(getFieldAny(row, ['Mezzo', 'MEZZO']));
        if (!mezzoKey || mezzoRiga !== mezzoKey) continue;
        const km = parseKmConfrontoCompila(getFieldAny(row, [
            'Km_Rientro', 'Km_rientro', 'KM_RIENTRO', 'km_rientro'
        ]));
        if (km == null) continue;
        const data = normalizzaDataKmCompila(getFieldAny(row, [
            'Prelievo_Data', 'PRELIEVO_DATA', 'Data', 'DATA'
        ]));
        const id = parseInt(getFieldAny(row, ['idservizio', 'IdServizio', 'IDSERVIZIO', 'id']), 10) || 0;
        if (id === escludiId) continue;

        const meglio = (slot) => {
            if (!slot || servizioKmPiuRecente(data, id, slot.data, slot.id)) {
                return { data, id, km };
            }
            return slot;
        };
        altro = meglio(altro);
        if (servizioKmEPrecedente(data, id, dataCorrente, escludiId)) {
            precedente = meglio(precedente);
        }
    }

    return (precedente || altro)?.km ?? null;
}

let kmCompilaCache = null;
let kmCompilaToken = 0;
let kmCompilaIgnorato = null;
let verificaCompilaInCorso = null;

function precaricaKmCompila() {
    const servizio = servizioCorrente;
    const chiave = [
        servizio?.id || '',
        normalizzaMezzoKeyCompila(servizio?.mezzo),
        normalizzaDataKmCompila(servizio?.data_prelievo)
    ].join('|');
    if (kmCompilaCache && kmCompilaCache.chiave === chiave) return kmCompilaCache.promise;

    const token = ++kmCompilaToken;
    const promise = leggiKmRientroPrecedenteCompila(servizio).then((km) => {
        if (kmCompilaCache && kmCompilaCache.token === token) {
            kmCompilaCache.km = km;
            kmCompilaCache.pronto = true;
        }
        return km;
    }).catch((error) => {
        console.warn('Controllo km precedenti:', error);
        if (kmCompilaCache && kmCompilaCache.token === token) {
            kmCompilaCache.km = null;
            kmCompilaCache.pronto = true;
        }
        return null;
    });
    kmCompilaCache = { chiave, token, promise, pronto: false, km: null };
    return promise;
}

async function leggiKmRientroPrecedenteCompila(servizio) {
    const mezzo = String(servizio?.mezzo ?? '').trim();
    if (!mezzo || !supabaseClient) return null;

    const table = tabella('servizi');
    let query = supabaseClient
        .from(table)
        .select('idservizio,Mezzo,Km_Rientro,Prelievo_Data')
        .eq('Mezzo', mezzo);
    const dataIso = normalizzaDataKmCompila(servizio.data_prelievo);
    if (dataIso) query = query.lte('Prelievo_Data', dataIso);
    const { data, error } = await query
        .order('Prelievo_Data', { ascending: false })
        .limit(100);
    if (error) throw error;
    return scegliKmRientroPrecedente(data, servizio);
}

function chiediKmUscitaDiversiCompila(kmMemorizzati) {
    return new Promise((resolve) => {
        const overlay = document.getElementById('compila-dialog-km');
        const messaggio = document.getElementById('compila-dialog-km-messaggio');
        const btnUsa = document.getElementById('compila-dialog-km-usa');
        const btnIgnora = document.getElementById('compila-dialog-km-ignora');
        if (!overlay || !messaggio || !btnUsa || !btnIgnora) {
            resolve('ignora');
            return;
        }

        messaggio.textContent = `KM IN USCITA DIVERSI DA ULTIMI KM IN RIENTRO (${formattaKmMemorizzatiCompila(kmMemorizzati)})`;
        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');
        const ignoraSfondoFino = Date.now() + 350;

        let chiuso = false;
        const fine = (scelta) => {
            if (chiuso) return;
            chiuso = true;
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            btnUsa.removeEventListener('click', onUsa);
            btnIgnora.removeEventListener('click', onIgnora);
            overlay.removeEventListener('click', onSfondo);
            document.removeEventListener('keydown', onTasto, true);
            resolve(scelta);
        };
        const onUsa = (event) => {
            event.preventDefault();
            fine('usa');
        };
        const onIgnora = (event) => {
            event.preventDefault();
            fine('ignora');
        };
        const onSfondo = (event) => {
            if (event.target !== overlay) return;
            if (Date.now() < ignoraSfondoFino) return;
            fine('annulla');
        };
        const onTasto = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            fine('annulla');
        };

        btnUsa.addEventListener('click', onUsa);
        btnIgnora.addEventListener('click', onIgnora);
        overlay.addEventListener('click', onSfondo);
        document.addEventListener('keydown', onTasto, true);
        btnUsa.focus();
    });
}

function verificaKmUscitaCompila() {
    if (verificaCompilaInCorso) return verificaCompilaInCorso;
    verificaCompilaInCorso = eseguiVerificaKmCompila().finally(() => {
        verificaCompilaInCorso = null;
    });
    return verificaCompilaInCorso;
}

async function eseguiVerificaKmCompila() {
    const campo = document.getElementById('compila-km-uscita');
    const kmInseriti = parseKmConfrontoCompila(campo?.value);
    const mezzo = normalizzaMezzoKeyCompila(servizioCorrente?.mezzo);
    if (kmInseriti == null || !mezzo) return 'procedi';

    const chiave = [
        servizioCorrente?.id || '',
        mezzo,
        normalizzaDataKmCompila(servizioCorrente?.data_prelievo)
    ].join('|');
    let memorizzati = null;
    if (kmCompilaCache && kmCompilaCache.chiave === chiave && kmCompilaCache.pronto) {
        memorizzati = kmCompilaCache.km;
    } else {
        memorizzati = await precaricaKmCompila();
    }

    if (memorizzati == null || Math.abs(kmInseriti - memorizzati) < 0.01) {
        kmCompilaIgnorato = null;
        return 'procedi';
    }
    if (
        kmCompilaIgnorato
        && Math.abs(kmCompilaIgnorato.inseriti - kmInseriti) < 0.01
        && Math.abs(kmCompilaIgnorato.memorizzati - memorizzati) < 0.01
    ) {
        return 'procedi';
    }

    const scelta = await chiediKmUscitaDiversiCompila(memorizzati);
    if (scelta === 'usa' && campo) {
        campo.value = formattaKmMemorizzatiCompila(memorizzati);
        campo.dispatchEvent(new Event('input', { bubbles: true }));
        kmCompilaIgnorato = null;
        return 'procedi';
    }
    if (scelta === 'ignora') {
        kmCompilaIgnorato = { inseriti: kmInseriti, memorizzati };
        return 'procedi';
    }
    return 'annulla';
}

function mostraErroreCompila(msg) {
    const el = document.getElementById('modal-compila-errore');
    if (!el) return;
    if (msg) {
        el.textContent = msg;
        el.hidden = false;
    } else {
        el.textContent = '';
        el.hidden = true;
    }
}

function apriModalCompila() {
    if (!servizioCorrente?.id) return;

    const modal = document.getElementById('modal-compila-servizio');
    const info = document.getElementById('modal-compila-info');
    const kmInput = document.getElementById('compila-km');
    const kmUscitaInput = document.getElementById('compila-km-uscita');
    const kmRientroInput = document.getElementById('compila-km-rientro');
    const tempoInput = document.getElementById('compila-tempo');
    const noteInput = document.getElementById('compila-note');
    if (!modal || !kmInput || !tempoInput || !noteInput) return;

    const s = servizioCorrente;
    if (info) {
        info.textContent = `Servizio ${s.id} — ${s.socio_trasportato || ''} del ${s.data_prelievo || ''}`;
    }
    if (kmUscitaInput) kmUscitaInput.value = s.km_uscita || '';
    if (kmRientroInput) kmRientroInput.value = s.km_rientro || '';
    kmInput.value = s.km || '';
    tempoInput.value = formatTimeIso(s.tempo) || '';
    noteInput.value = testoNoteFineVisibile(s.note_fine_servizio);
    mostraErroreCompila('');
    kmCompilaIgnorato = null;
    precaricaKmCompila();

    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
    kmInput.focus();
}

function chiudiModalCompila() {
    const dialogKm = document.getElementById('compila-dialog-km');
    if (dialogKm) {
        dialogKm.hidden = true;
        dialogKm.setAttribute('aria-hidden', 'true');
    }
    const modal = document.getElementById('modal-compila-servizio');
    if (!modal) return;
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
    mostraErroreCompila('');
}

async function salvaDatiFineServizio() {
    if (!servizioCorrente?.id) return;

    const esitoKm = await verificaKmUscitaCompila();
    if (esitoKm === 'annulla') return;

    const btn = document.getElementById('btn-salva-compila');
    const tempoRaw = document.getElementById('compila-tempo')?.value.trim() ?? '';
    const note = mergeNoteFineConTratta(
        document.getElementById('compila-note')?.value ?? '',
        servizioCorrente?.note_fine_servizio || ''
    );

    if (tempoRaw && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(tempoRaw)) {
        mostraErroreCompila('Formato TEMPO non valido. Usa ore:minuti, es. 01:30');
        return;
    }

    mostraErroreCompila('');
    if (btn) btn.disabled = true;

    try {
        aggiornaKmCalcolatoDaUscitaRientro();
        const km = document.getElementById('compila-km')?.value.trim() ?? '';
        const kmUscita = document.getElementById('compila-km-uscita')?.value.trim() ?? '';
        const kmRientro = document.getElementById('compila-km-rientro')?.value.trim() ?? '';
        const aggiornato = await patchFineServizioSupabase(servizioCorrente, km, kmUscita, kmRientro, tempoRaw, note);

        servizioCorrente = aggiornato;
        aggiornaServizioInCache(aggiornato);
        invalidaCachePeriodoServizio();
        if (calendar) {
            const ev = calendar.getEventById(String(aggiornato.id));
            if (ev) ev.setExtendedProp('servizio', aggiornato);
        }

        chiudiModalCompila();
        renderModalServizio(aggiornato);
    } catch (err) {
        console.error('Errore salvataggio fine servizio:', err);
        mostraErroreCompila(messaggioErroreSalvataggio(err));
    } finally {
        if (btn) btn.disabled = false;
    }
}

function initCalendario() {
    if (calendarioInizializzato) return;
    const mount = document.getElementById('calendario-mount');
    if (!mount || typeof FullCalendar === 'undefined') {
        setLoading(true, 'Errore: libreria calendario non caricata');
        return;
    }

    calendar = new FullCalendar.Calendar(mount, {
        locale: 'it',
        initialView: vistaCalendarioEffettiva(vistaCorrente),
        firstDay: 1,
        height: 'auto',
        dayMinHeight: 118,
        moreLinkClick: 'popover',
        views: {
            dayGridMonth: { dayMaxEvents: 8 },
            dayGridWeek: { dayMaxEvents: 8 },
            dayGridDay: { dayMaxEvents: false, dayMaxEventRows: false },
            listWeek: {
                type: 'list',
                duration: { weeks: 1 },
                listDayFormat: false,
                listDaySideFormat: false
            }
        },
        eventOrder: 'order',
        headerToolbar: isVistaMobileCalendario()
            ? { left: 'prev today next', center: 'title', right: '' }
            : { left: '', center: 'title', right: 'prev,next today' },
        buttonText: { today: 'Oggi' },
        nowIndicator: false,
        eventContent: renderEventContent,
        eventDidMount: applicaColoriEventoCalendario,
        dayHeaderDidMount: dayHeaderDidMountListaMobile,
        eventClick(info) {
            info.jsEvent.preventDefault();
            const id = info.event.id;
            const servizio = (id && serviziById.get(String(id))) || info.event.extendedProps.servizio;
            if (servizio) apriModalServizioConRefresh(servizio);
        },
        datesSet() {
            aggiornaEventiCalendario();
            requestAnimationFrame(() => {
                applicaIntestazioniGiornoListaMobile();
                aggiornaSottotitoloMobile();
            });
        }
    });

    calendar.render();
    calendarioInizializzato = true;
}

function aggiornaPulsanteRifornimento() {
    const btn = document.getElementById('btn-apri-rifornimento');
    if (!btn) return;
    const giorno = vistaCorrente === 'dayGridDay' && isVistaMobileCalendario();
    btn.hidden = !giorno;
    if (!giorno) {
        const overlay = document.getElementById('rif-mobile-overlay');
        if (overlay) overlay.hidden = true;
    }
}

function contaServiziNelGiornoVisibile() {
    if (!calendar?.view) return 0;
    const inizio = calendar.view.currentStart;
    const fine = calendar.view.currentEnd;
    return calendar.getEvents().filter((ev) => ev.start && ev.start >= inizio && ev.start < fine).length;
}

function aggiornaSottotitoloMobile() {
    const chunk = document.querySelector('.web-calendario-app .fc-toolbar-chunk:nth-child(2)');
    if (!chunk) return;
    const mostra = isVistaMobileCalendario() && vistaCorrente === 'dayGridDay' && calendar;
    let sub = chunk.querySelector('.cal-sottotitolo-giorno');
    if (!mostra) {
        if (sub) sub.remove();
        return;
    }
    if (!sub) {
        sub = document.createElement('p');
        sub.className = 'cal-sottotitolo-giorno';
        chunk.appendChild(sub);
    }
    const data = calendar.view?.currentStart || new Date();
    const nomi = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
    const n = contaServiziNelGiornoVisibile();
    let frase = 'Nessun servizio in programma';
    if (n === 1) frase = '1 servizio in programma';
    else if (n > 1) frase = `${n} servizi in programma`;
    sub.textContent = `${nomi[data.getDay()]} (${frase})`;
}

function impostaVista(nomeVista) {
    vistaCorrente = nomeVista;
    document.querySelectorAll('.btn-vista').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.vista === nomeVista);
    });
    aggiornaPulsanteRifornimento();
    if (calendar) {
        calendar.changeView(vistaCalendarioEffettiva(nomeVista));
        requestAnimationFrame(() => applicaIntestazioniGiornoListaMobile());
    }
}

let listenersCalendarioOk = false;

function periodoLabelVistaCorrente() {
    if (calendar?.view?.title) return String(calendar.view.title).trim();
    return 'periodo corrente';
}

function esportaExcelVistaCorrente() {
    const btn = document.getElementById('btn-export-excel-cal');
    try {
        if (btn) btn.disabled = true;
        const servizi = (serviziVistaCorrente || []).map(arricchisciNomeOperatore);
        generaExcelCalendarioWeb(servizi, {
            vista: vistaCorrente || calendar?.view?.type || '',
            periodoLabel: periodoLabelVistaCorrente(),
            getMezzo: costruisciStringaMezzo
        });
    } catch (error) {
        console.error('Export Excel calendario:', error);
        alert(error?.message || String(error));
    } finally {
        if (btn) btn.disabled = false;
    }
}

function setupEventListenersCalendario() {
    if (listenersCalendarioOk) return;
    listenersCalendarioOk = true;
    document.querySelectorAll('.btn-vista').forEach(btn => {
        btn.addEventListener('click', () => impostaVista(btn.dataset.vista));
    });

    document.getElementById('btn-export-excel-cal')?.addEventListener('click', esportaExcelVistaCorrente);
    document.getElementById('btn-vai-oggi')?.addEventListener('click', () => {
        calendar?.today();
    });
    document.getElementById('btn-logout')?.addEventListener('click', gestisciLogout);
    document.getElementById('btn-close-modal')?.addEventListener('click', chiudiModalServizio);
    document.getElementById('btn-chiudi-modal')?.addEventListener('click', chiudiModalServizio);
    document.getElementById('btn-compila-fine-servizio')?.addEventListener('click', apriModalCompila);
    document.getElementById('btn-salva-modifiche-servizio')?.addEventListener('click', salvaModificheServizioAdmin);
    document.getElementById('btn-close-compila')?.addEventListener('click', chiudiModalCompila);
    document.getElementById('btn-annulla-compila')?.addEventListener('click', chiudiModalCompila);
    document.getElementById('btn-salva-compila')?.addEventListener('click', salvaDatiFineServizio);

    document.getElementById('compila-km-uscita')?.addEventListener('input', aggiornaKmCalcolatoDaUscitaRientro);
    document.getElementById('compila-km-uscita')?.addEventListener('blur', () => {
        const campo = document.getElementById('compila-km-uscita');
        if (!campo) return;
        verificaKmUscitaCompila();
    });
    document.getElementById('compila-km-rientro')?.addEventListener('input', aggiornaKmCalcolatoDaUscitaRientro);

    const modal = document.getElementById('modal-servizio');
    modal?.addEventListener('click', (e) => {
        if (e.target === modal) chiudiModalServizio();
    });

    const modalCompila = document.getElementById('modal-compila-servizio');
    modalCompila?.addEventListener('click', (e) => {
        if (e.target === modalCompila) chiudiModalCompila();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const dialogKm = document.getElementById('compila-dialog-km');
        if (dialogKm && !dialogKm.hidden) return;
        const compilaAperto = document.getElementById('modal-compila-servizio');
        if (compilaAperto && compilaAperto.style.display === 'flex') {
            chiudiModalCompila();
            return;
        }
        chiudiModalServizio();
    });
}

async function avviaCalendario(user, perm) {
    utenteAuthCorrente = user || null;
    permessiCorrenti = perm || null;
    console.log('Calendario permessi:', permessiCorrenti, 'admin=', isUtenteAdmin(permessiCorrenti));
    mostraCalendario(etichettaUtente(user, perm));
    configuraVistaInizialeMobile();
    aggiornaPulsanteRifornimento();
    setLoading(true, 'Caricamento anagrafiche...');
    await caricaNominativi();
    await caricaAutomezzi();
    avviaMascheraRifornimento({
        getClient: () => supabaseClient,
        nomeTabella: tabella('rifornimenti') || 'Rifornimenti',
        getMezzi: () => (allAutomezzi || [])
            .map((mezzo) => {
                const value = chiaveMezzo(mezzo.id) || chiaveMezzo(mezzo.nr_automezzo);
                if (!value) return null;
                return { value, label: etichettaAutomezzo(mezzo) || `Mezzo ${value}` };
            })
            .filter(Boolean)
            .sort((a, b) => a.label.localeCompare(b.label, 'it')),
        getOperatori: () => (allOperatori || [])
            .map((op) => {
                const label = String(op?.label || '').trim();
                if (!label) return null;
                return { value: label, label };
            })
            .filter(Boolean)
    });
    initCalendario();
    setupEventListenersCalendario();
    if (isVistaMobileCalendario() && calendar) {
        impostaVista('dayGridDay');
        calendar.today();
    }
    setLoading(true);
    if (calendar) await aggiornaEventiCalendario();
}

function dataOggiItaliana() {
    const oggi = new Date();
    const giorno = String(oggi.getDate()).padStart(2, '0');
    const mese = String(oggi.getMonth() + 1).padStart(2, '0');
    return `${giorno}/${mese}/${oggi.getFullYear()}`;
}

function clientSoloAnteprima() {
    return {
        from() {
            return {
                select() {
                    return {
                        limit() {
                            return Promise.resolve({
                                data: [
                                    { Distributore: 'Q8 Asti' },
                                    { Distributore: 'Eni centro' }
                                ],
                                error: null
                            });
                        }
                    };
                },
                insert() {
                    return Promise.resolve({
                        error: {
                            message: 'Anteprima: dal telefono, dopo l’accesso, il rifornimento viene salvato davvero.'
                        }
                    });
                }
            };
        }
    };
}

function mostraAnteprimaMobile() {
    modalitaAnteprima = true;
    const oggi = dataOggiItaliana();
    allAutomezzi = [{
        id: '15',
        nr_automezzo: '8',
        marca: 'FIAT',
        modello: 'DOBLO',
        targa: 'GB372ZG',
        colore_mezzo: 'Bianco'
    }];
    allOperatori = [
        { value: 'Luca Verdi', label: 'Luca Verdi' },
        { value: 'Anna Neri', label: 'Anna Neri' }
    ];
    mostraCalendario('Anteprima · dati di esempio');
    configuraVistaInizialeMobile();
    aggiornaPulsanteRifornimento();
    avviaMascheraRifornimento({
        getClient: clientSoloAnteprima,
        nomeTabella: 'Rifornimenti',
        getMezzi: () => [{ value: '15', label: etichettaAutomezzo(allAutomezzi[0]) }],
        getOperatori: () => allOperatori.map((op) => ({ value: op.label, label: op.label }))
    });
    initCalendario();
    setupEventListenersCalendario();
    if (calendar) {
        impostaVista('dayGridDay');
        calendar.today();
        const esempi = [
            { id: 'a1', data_prelievo: oggi, ora_inizio: '08:30', socio_trasportato: 'Rossi Mario', operatore: 'Luca Verdi', mezzo: '15', stato_servizio: 'DA ESEGUIRE' },
            { id: 'a2', data_prelievo: oggi, ora_inizio: '10:15', socio_trasportato: 'Bianchi Anna', operatore: 'Anna Neri', mezzo: '15', stato_servizio: 'ESEGUITO' },
            { id: 'a3', data_prelievo: oggi, ora_inizio: '14:00', socio_trasportato: 'Neri Paolo', operatore: 'Luca Verdi', mezzo: '15', stato_servizio: 'COMPLETATO' }
        ];
        esempi.forEach((servizio) => serviziById.set(servizio.id, servizio));
        calendar.removeAllEvents();
        calendar.addEventSource(esempi.map(servizioToEvent).filter(Boolean));
        aggiornaContatore(esempi.length);
        aggiornaSottotitoloMobile();
    }
    setLoading(false);
}

function anteprimaRichiesta() {
    return new URLSearchParams(window.location.search).get('anteprima') === 'mobile';
}

// ─── Avvio ───────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
    if (anteprimaRichiesta()) {
        try {
            mostraAnteprimaMobile();
        } catch (err) {
            console.error(err);
            setLoading(true, `Anteprima: ${err?.message || err}`);
        }
        return;
    }
    try {
        await caricaConfigPubblica();
        document.getElementById('web-login-form')?.addEventListener('submit', gestisciLogin);

        const giaLoggato = await controllaSessioneEsistente();
        if (!giaLoggato) mostraSchermataLogin();
    } catch (err) {
        mostraSchermataLogin();
        mostraErroreLogin(err.message || 'Errore di inizializzazione.');
        console.error(err);
    }
});
