/**
 * Report temporaneo da SharePoint (LOREAPP_SERVIZI) — sola lettura.
 * Per operatore → per mese → 4 sezioni:
 * ASTI→ASTI | FUORI ASTI | AUSER RIMBORSO | AUSER GRATIS
 */

import { esportaExcelReportSharePoint } from './reportsharepoint-excel.js';

let invoke;

const MESI_IT = [
    'GENNAIO', 'FEBBRAIO', 'MARZO', 'APRILE', 'MAGGIO', 'GIUGNO',
    'LUGLIO', 'AGOSTO', 'SETTEMBRE', 'OTTOBRE', 'NOVEMBRE', 'DICEMBRE'
];

const SEZIONI = [
    { key: 'ASTI_ASTI', label: 'ASTI → ASTI', rimborsabile: true },
    { key: 'FUORI_ASTI', label: 'FUORI ASTI', rimborsabile: true },
    { key: 'AUSER_RIMBORSO', label: 'AUSER RIMBORSO', rimborsabile: true },
    { key: 'AUSER_GRATIS', label: 'AUSER GRATIS', rimborsabile: false }
];

let annoRif = new Date().getFullYear();
/** Periodo mesi: per i dati vecchi di default tutto l'anno (gen–dic) */
let meseDa = 0;
let meseA = 11;
/** Tutti i servizi caricati da SharePoint (tutti gli anni) */
let serviziCache = [];
/** true dopo almeno un caricamento completo */
let datiCaricati = false;
/** Doppio clic sul riepilogo: mostra solo questo operatore (null = tutti) */
let filtroOperatore = null;
/** Doppio clic sull'intestazione: mostra solo questa categoria (null = tutte) */
let filtroCategoria = null;

async function initTauri() {
    try {
        const tauriModule = await import('@tauri-apps/api/tauri');
        invoke = tauriModule.invoke;
        return true;
    } catch (error) {
        console.error('Errore API Tauri:', error);
        return false;
    }
}

function isTauri() {
    return typeof window !== 'undefined' &&
        (window.__TAURI_INTERNALS__ !== undefined ||
            window.__TAURI_IPC__ !== undefined);
}

function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    const div = document.createElement('div');
    div.textContent = String(text);
    return div.innerHTML;
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function popolaSelectMesi() {
    const selDa = document.getElementById('rsp-mese-da');
    const selA = document.getElementById('rsp-mese-a');
    if (!selDa || !selA) return;
    const options = MESI_IT.map((nome, i) =>
        `<option value="${i}">${nome}</option>`
    ).join('');
    selDa.innerHTML = options;
    selA.innerHTML = options;
}

function normalizzaPeriodo() {
    if (meseDa > meseA) {
        const tmp = meseDa;
        meseDa = meseA;
        meseA = tmp;
    }
}

function aggiornaPeriodoUI() {
    const annoEl = document.getElementById('rsp-anno');
    if (annoEl) annoEl.textContent = String(annoRif);
    const selDa = document.getElementById('rsp-mese-da');
    const selA = document.getElementById('rsp-mese-a');
    if (selDa) selDa.value = String(meseDa);
    if (selA) selA.value = String(meseA);
}

function parseData(value) {
    const s = String(value || '').trim();
    if (!s) return null;
    const it = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (it) {
        const d = new Date(parseInt(it[3], 10), parseInt(it[2], 10) - 1, parseInt(it[1], 10));
        return Number.isNaN(d.getTime()) ? null : d;
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const [y, mo, d] = s.slice(0, 10).split('-').map(Number);
        const date = new Date(y, mo - 1, d);
        return Number.isNaN(date.getTime()) ? null : date;
    }
    return null;
}

function formatDataDisplay(value) {
    const d = parseData(value);
    if (!d) return value || '';
    return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function parseKm(value) {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    let s = String(value).trim();
    if (!s) return 0;
    if (s.includes(',') && s.includes('.')) {
        s = s.replace(/\./g, '').replace(',', '.');
    } else {
        s = s.replace(',', '.');
    }
    const n = parseFloat(s.replace(/[^\d.-]/g, ''));
    return Number.isNaN(n) ? 0 : n;
}

function formatKm(value) {
    const n = typeof value === 'number' ? value : parseKm(value);
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(1).replace('.', ',');
}

function normalizzaNome(value) {
    return String(value || '')
        .trim()
        .toUpperCase()
        .replace(/\s+/g, ' ');
}

function isComuneAsti(value) {
    const n = normalizzaNome(value);
    return n === 'ASTI' || n === 'ASTI AT' || n.startsWith('ASTI ');
}

function isAnnullato(servizio) {
    return String(servizio?.stato_servizio || '').toUpperCase().includes('ANNULL');
}

/**
 * Classificazione senza doppioni:
 * 1) AUSER GRATIS  2) AUSER RIMBORSO
 * 3) entrambi comuni ASTI  4) altrimenti FUORI ASTI
 */
function categoriaServizio(servizio) {
    const r = String(servizio?.richiedente || '')
        .trim()
        .toUpperCase()
        .replace(/\s+/g, '_')
        .replace(/-/g, '_');

    if (r.includes('GRATIS')) return 'AUSER_GRATIS';
    if (r.includes('RIMBORSO') || r.includes('RMBORSO')) return 'AUSER_RIMBORSO';

    const partenzaAsti = isComuneAsti(servizio?.comune_prelievo);
    const arrivoAsti = isComuneAsti(servizio?.comune_destinazione);
    if (partenzaAsti && arrivoAsti) return 'ASTI_ASTI';
    return 'FUORI_ASTI';
}

function mostraErrore(msg) {
    const el = document.getElementById('rsp-errore');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || '';
}

function mostraStato(msg) {
    const el = document.getElementById('rsp-stato');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || '';
}

function setLoading(on) {
    const el = document.getElementById('rsp-loading');
    if (el) el.hidden = !on;
}

const SHAREPOINT_URL_DEFAULT = 'https://astiauser.sharepoint.com/sites/CALENDARIOSERVIZISHARE';
const OAUTH_REDIRECT_URI = 'http://localhost:1420';

let oauthInCorso = false;

async function completaOAuthConCodice(code, cfg) {
    const tenantId = cfg.tenant_id || '';
    const clientId = cfg.client_id || '';
    const clientSecret = cfg.client_secret || '';
    const sharepointUrl = cfg.site_url || SHAREPOINT_URL_DEFAULT;

    if (!tenantId || !clientId || !clientSecret) {
        throw new Error('Mancano tenant_id / client_id / client_secret in config.json');
    }

    const result = await invoke('complete_oauth_authentication', {
        code,
        tenantId,
        clientId,
        clientSecret,
        sharepointUrl,
        redirectUri: OAUTH_REDIRECT_URI
    });

    if (!result?.success || !result.access_token) {
        throw new Error('Autenticazione Microsoft non riuscita');
    }

    await invoke('save_credentials', {
        sharepointUrl,
        token: result.access_token
    });

    // Ricarica anche tenant/client da config (per refresh successivi)
    await invoke('init_sharepoint_from_config').catch(() => {});

    const ok = await invoke('ensure_sharepoint_token');
    if (!ok) {
        throw new Error(
            'Login fatto, ma il sito SharePoint non è accessibile. ' +
            'Controlla i permessi Sites.Read.All sull’account Microsoft.'
        );
    }
    return true;
}

async function collegaSharePoint() {
    if (!isTauri() || !invoke) {
        mostraErrore('Apri questa maschera dall’app Tauri (non dal browser).');
        return;
    }
    if (oauthInCorso) {
        mostraStato('Login Microsoft già in corso: completa la finestra aperta…');
        return;
    }

    try {
        await invoke('init_sharepoint_from_config');
        const giaOk = await invoke('ensure_sharepoint_token');
        if (giaOk) {
            mostraStato('SharePoint già collegato. Puoi premere CARICA REPORT.');
            mostraErrore('');
            return;
        }

        const fileConfig = await invoke('load_config_file');
        const cfg = fileConfig?.sharepoint || {};
        const tenantId = cfg.tenant_id || '';
        const clientId = cfg.client_id || '';
        const sharepointUrl = cfg.site_url || SHAREPOINT_URL_DEFAULT;

        if (!tenantId || !clientId) {
            mostraErrore('In config.json mancano tenant_id o client_id nella sezione sharepoint.');
            return;
        }

        oauthInCorso = true;
        mostraStato('Apertura login Microsoft… Accedi e attendi (non chiudere il report).');
        mostraErrore('');

        const { listen } = await import('@tauri-apps/api/event');
        const { WebviewWindow } = await import('@tauri-apps/api/window');

        let unlistenCode = () => {};
        let unlistenErr = () => {};
        const stopListen = () => {
            try { unlistenCode(); } catch (_) { /* ignore */ }
            try { unlistenErr(); } catch (_) { /* ignore */ }
        };

        unlistenCode = await listen('oauth-code-received', async (event) => {
            const code = event?.payload?.code;
            if (!code) return;
            try {
                mostraStato('Codice ricevuto: collegamento SharePoint in corso…');
                // Chiudi subito la finestra Microsoft (a volte non si chiude da sola)
                try {
                    const oauthWin = WebviewWindow.getByLabel('oauth-sharepoint-report');
                    if (oauthWin) await oauthWin.close();
                } catch (_) { /* ignore */ }

                await completaOAuthConCodice(code, cfg);
                mostraStato('SharePoint collegato. Premi CARICA REPORT.');
                mostraErrore('');
            } catch (e) {
                console.error(e);
                mostraErrore(String(e?.message || e));
            } finally {
                oauthInCorso = false;
                stopListen();
            }
        });

        unlistenErr = await listen('oauth-error', (event) => {
            oauthInCorso = false;
            mostraErrore('Errore Microsoft: ' + (event?.payload?.error || 'sconosciuto'));
            stopListen();
        });

        const authUrl = await invoke('get_oauth_authorization_url', {
            tenantId,
            clientId,
            sharepointUrl,
            redirectUri: OAUTH_REDIRECT_URI
        });

        const label = 'oauth-sharepoint-report';
        const existing = WebviewWindow.getByLabel(label);
        if (existing) {
            try { await existing.close(); } catch (_) { /* ignore */ }
        }

        const win = new WebviewWindow(label, {
            url: authUrl,
            title: 'Login Microsoft — SharePoint',
            width: 620,
            height: 740,
            center: true,
            resizable: true,
            focus: true
        });

        win.once('tauri://created', async () => {
            try {
                await win.show();
                await win.setFocus();
            } catch (_) { /* ignore */ }
        });

        win.once('tauri://error', (event) => {
            oauthInCorso = false;
            mostraErrore('Impossibile aprire la finestra Microsoft: ' + (event?.payload || ''));
        });

        // Se l’utente chiude senza completare
        win.once('tauri://destroyed', () => {
            setTimeout(() => {
                if (oauthInCorso) {
                    oauthInCorso = false;
                    mostraStato('Finestra Microsoft chiusa. Se non hai finito, premi di nuovo COLLEGA SHAREPOINT.');
                }
            }, 1500);
        });
    } catch (err) {
        oauthInCorso = false;
        console.error(err);
        mostraErrore(String(err?.message || err || 'Errore collegamento SharePoint'));
    }
}

/** Conta servizi per anno (dalla data) */
function conteggioPerAnno(servizi) {
    const map = new Map();
    servizi.forEach((s) => {
        const d = parseData(s.data_prelievo);
        if (!d) {
            map.set(0, (map.get(0) || 0) + 1);
            return;
        }
        const y = d.getFullYear();
        map.set(y, (map.get(y) || 0) + 1);
    });
    return map;
}

/** Sceglie l'anno con più servizi (i dati vecchi non sono nel 2026) */
function annoConPiuServizi(servizi) {
    const map = conteggioPerAnno(servizi);
    let best = null;
    let bestN = -1;
    map.forEach((n, y) => {
        if (y === 0) return;
        if (n > bestN) {
            bestN = n;
            best = y;
        }
    });
    return best;
}

function testoRiepilogoAnni(servizi) {
    const map = conteggioPerAnno(servizi);
    const parti = [...map.entries()]
        .filter(([y]) => y > 0)
        .sort((a, b) => b[0] - a[0])
        .map(([y, n]) => `${y}: ${n}`);
    const senza = map.get(0) || 0;
    let t = parti.length ? parti.join(' · ') : 'nessuna data valida';
    if (senza) t += ` · senza data: ${senza}`;
    return t;
}

async function caricaDati() {
    if (!isTauri() || !invoke) {
        mostraErrore('Apri questa maschera dall’app Tauri.');
        return;
    }

    setLoading(true);
    mostraErrore('');
    document.getElementById('rsp-contenuto').hidden = true;

    try {
        await invoke('init_sharepoint_from_config').catch(() => {});
        await invoke('ensure_sharepoint_token').catch(() => false);

        // Carica TUTTI gli anni (il filtro anno/mese è solo in schermata)
        const list = await invoke('get_servizi_sharepoint_report', { anno: null });
        serviziCache = Array.isArray(list) ? list : [];
        datiCaricati = true;

        const migliore = annoConPiuServizi(serviziCache);
        if (migliore != null) {
            annoRif = migliore;
            meseDa = 0;
            meseA = 11;
            aggiornaPeriodoUI();
        }

        mostraStato(
            `Scaricato da SharePoint: ${serviziCache.length} servizi (${testoRiepilogoAnni(serviziCache)}). ` +
            `${testoFiltroAnno(serviziCache)}. Cambia anno con ◂ ▸.`
        );
        renderReport();
    } catch (err) {
        console.error(err);
        serviziCache = [];
        datiCaricati = false;
        const msg = String(err?.message || err || 'Errore lettura SharePoint');
        const serveLogin = /401|Unauthorized|autenticato|Accesso al sito/i.test(msg);
        mostraErrore(
            msg +
            (serveLogin
                ? ' → Premi COLLEGA SHAREPOINT e fai il login Microsoft (non basta il solo config.json).'
                : ' — riprova COLLEGA SHAREPOINT e poi CARICA REPORT.')
        );
    } finally {
        setLoading(false);
    }
}

function filtraPeriodo(servizi, { includiAnnullati = false } = {}) {
    return servizi.filter((s) => {
        if (!includiAnnullati && isAnnullato(s)) return false;
        const d = parseData(s.data_prelievo);
        if (!d) return false;
        if (d.getFullYear() !== annoRif) return false;
        const m = d.getMonth();
        return m >= meseDa && m <= meseA;
    });
}

/** Spiega perché 2026 ≠ totale caricato */
function testoFiltroAnno(servizi) {
    const totale = servizi.length;
    const nellAnno = servizi.filter((s) => {
        const d = parseData(s.data_prelievo);
        return d && d.getFullYear() === annoRif;
    });
    const annullatiAnno = nellAnno.filter(isAnnullato).length;
    const mostrati = filtraPeriodo(servizi).length;
    const altriAnni = totale - nellAnno.length;
    return (
        `Anno ${annoRif}: ${mostrati} mostrati` +
        (annullatiAnno ? ` (${annullatiAnno} annullati esclusi)` : '') +
        ` · altri anni: ${altriAnni} · totale scaricato: ${totale}`
    );
}

function raggruppaPerOperatoreEMese(servizi) {
    /** @type {Map<string, Map<number, object[]>>} */
    const map = new Map();

    servizi.forEach((s) => {
        const op = normalizzaNome(s.operatore) || '(SENZA OPERATORE)';
        const d = parseData(s.data_prelievo);
        if (!d) return;
        const mese = d.getMonth();
        if (!map.has(op)) map.set(op, new Map());
        const perMese = map.get(op);
        if (!perMese.has(mese)) perMese.set(mese, []);
        perMese.get(mese).push(s);
    });

    const operatori = [...map.keys()].sort((a, b) => a.localeCompare(b, 'it'));
    return { map, operatori };
}

function renderTableHead(container) {
    const head = document.createElement('div');
    head.className = 'rsp-table-head';
    head.innerHTML = `
        <span>DATA</span>
        <span>SERVIZ</span>
        <span>TRASPORTATO</span>
        <span>PRELIEVO</span>
        <span>DESTINAZIONE</span>
        <span>KM</span>
    `;
    container.appendChild(head);
}

/** Sezione vuota = non disegnata (risparmia spazio in stampa) */
function renderSezione(container, sezione, servizi) {
    if (!servizi.length) {
        return { count: 0, km: 0, rimborsabile: sezione.rimborsabile };
    }

    const wrap = document.createElement('section');
    wrap.className = 'rsp-gruppo';

    const titolo = document.createElement('div');
    titolo.className = 'rsp-gruppo-titolo';
    titolo.textContent = sezione.label;
    wrap.appendChild(titolo);

    servizi
        .slice()
        .sort((a, b) => {
            const da = parseData(a.data_prelievo)?.getTime() || 0;
            const db = parseData(b.data_prelievo)?.getTime() || 0;
            return da - db;
        })
        .forEach((s) => {
            const riga = document.createElement('div');
            riga.className = 'rsp-riga';
            riga.innerHTML = `
                <div class="rsp-cell">${escapeHtml(formatDataDisplay(s.data_prelievo))}</div>
                <div class="rsp-cell">${escapeHtml(s.id)}</div>
                <div class="rsp-cell rsp-cell-left">${escapeHtml(s.socio_trasportato)}</div>
                <div class="rsp-cell">${escapeHtml(s.comune_prelievo)}</div>
                <div class="rsp-cell">${escapeHtml(s.comune_destinazione)}</div>
                <div class="rsp-cell">${escapeHtml(formatKm(s.km_numero ?? s.km))}</div>
            `;
            wrap.appendChild(riga);
        });

    const totKm = servizi.reduce((acc, s) => acc + parseKm(s.km_numero ?? s.km), 0);
    const sub = document.createElement('div');
    sub.className = 'rsp-subtotale';
    sub.innerHTML = `
        <span>N.</span>
        <span class="rsp-subtotale-nome">${escapeHtml(sezione.label)}</span>
        <span class="rsp-box">${servizi.length}</span>
        <span>KM</span>
        <span class="rsp-box">${escapeHtml(formatKm(totKm))}</span>
    `;
    wrap.appendChild(sub);
    container.appendChild(wrap);

    return {
        count: servizi.length,
        km: totKm,
        rimborsabile: sezione.rimborsabile
    };
}

function statsOperatore(serviziOp) {
    const buckets = {
        ASTI_ASTI: { n: 0, km: 0 },
        FUORI_ASTI: { n: 0, km: 0 },
        AUSER_RIMBORSO: { n: 0, km: 0 },
        AUSER_GRATIS: { n: 0, km: 0 }
    };
    let totN = 0;
    let totKm = 0;
    serviziOp.forEach((s) => {
        const cat = categoriaServizio(s);
        const km = parseKm(s.km_numero ?? s.km);
        buckets[cat].n += 1;
        buckets[cat].km += km;
        totN += 1;
        totKm += km;
    });
    return { buckets, totN, totKm };
}

function cellaNKm(bucket) {
    if (!bucket.n) return '0';
    return `${bucket.n}<br><span class="rsp-riepilogo-km">${escapeHtml(formatKm(bucket.km))} km</span>`;
}

function etichettaFiltroCategoria(key) {
    const sez = SEZIONI.find((s) => s.key === key);
    return sez ? sez.label : key;
}

function toggleFiltroCategoria(key) {
    if (!key) {
        filtroCategoria = null;
    } else if (filtroCategoria === key) {
        filtroCategoria = null;
    } else {
        filtroCategoria = key;
    }
    renderReport();
}

function renderRiepilogoOperatori(container, operatori, map) {
    const wrap = document.createElement('div');
    wrap.className = 'rsp-riepilogo';
    const pezziHint = [];
    if (filtroOperatore) pezziHint.push(`solo ${filtroOperatore}`);
    if (filtroCategoria) pezziHint.push(`solo ${etichettaFiltroCategoria(filtroCategoria)}`);
    const hintFiltro = pezziHint.length
        ? ` — ${pezziHint.join(' · ')} (doppio clic di nuovo per togliere)`
        : ' — doppio clic su un operatore o su una colonna per filtrare';
    wrap.innerHTML = `<div class="rsp-riepilogo-titolo">RIEPILOGO PER OPERATORE — ${annoRif} (n. servizi + km)${escapeHtml(hintFiltro)}</div>`;

    const colonne = [
        { key: 'ASTI_ASTI', label: 'ASTI→ASTI' },
        { key: 'FUORI_ASTI', label: 'FUORI ASTI' },
        { key: 'AUSER_RIMBORSO', label: 'A.RIMB.' },
        { key: 'AUSER_GRATIS', label: 'A.GRATIS' }
    ].filter((c) => !filtroCategoria || filtroCategoria === c.key);

    // colonne categoria visibili + TOTALE (l'OPERATORE è la prima colonna a parte)
    wrap.style.setProperty('--rsp-riepilogo-cols', String(colonne.length + 1));

    const head = document.createElement('div');
    head.className = 'rsp-riepilogo-riga rsp-riepilogo-head'
        + (filtroCategoria ? ' rsp-riepilogo-head-filtrata' : '');

    const cellaOpHead = document.createElement('span');
    cellaOpHead.textContent = 'OPERATORE';
    head.appendChild(cellaOpHead);

    colonne.forEach((c) => {
        const cella = document.createElement('span');
        cella.className = 'rsp-riepilogo-head-col'
            + (filtroCategoria === c.key ? ' rsp-riepilogo-col-attiva' : '');
        cella.dataset.categoria = c.key;
        cella.title = 'Doppio clic: filtra / togli filtro su questa colonna';
        cella.innerHTML = `${escapeHtml(c.label)}<br><span class="rsp-riepilogo-km">n · km</span>`;
        cella.addEventListener('dblclick', (ev) => {
            ev.stopPropagation();
            toggleFiltroCategoria(c.key);
        });
        head.appendChild(cella);
    });

    const cellaTotHead = document.createElement('span');
    cellaTotHead.className = 'rsp-riepilogo-head-col';
    cellaTotHead.title = 'Doppio clic: togli filtro colonna';
    cellaTotHead.innerHTML = 'TOTALE<br><span class="rsp-riepilogo-km">n · km</span>';
    cellaTotHead.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        toggleFiltroCategoria(null);
    });
    head.appendChild(cellaTotHead);
    wrap.appendChild(head);

    operatori.forEach((nomeOp) => {
        const perMese = map.get(nomeOp);
        const tutti = [];
        perMese.forEach((lista) => tutti.push(...lista));
        const st = statsOperatore(tutti);
        const riga = document.createElement('div');
        riga.className = 'rsp-riepilogo-riga'
            + (filtroOperatore === nomeOp ? ' rsp-riepilogo-riga-attiva' : '');
        riga.dataset.operatore = nomeOp;
        riga.title = 'Doppio clic: filtra / togli filtro su questo operatore';

        let html = `<span title="${escapeHtml(nomeOp)}">${escapeHtml(nomeOp)}</span>`;
        colonne.forEach((c) => {
            html += `<span>${cellaNKm(st.buckets[c.key])}</span>`;
        });
        html += `<span>${st.totN}<br><span class="rsp-riepilogo-km">${escapeHtml(formatKm(st.totKm))} km</span></span>`;
        riga.innerHTML = html;

        riga.addEventListener('dblclick', () => {
            if (filtroOperatore === nomeOp) {
                filtroOperatore = null;
            } else {
                filtroOperatore = nomeOp;
            }
            renderReport();
            const dettaglio = document.querySelector('.rsp-operatore-blocco');
            if (dettaglio && filtroOperatore) {
                dettaglio.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        });
        wrap.appendChild(riga);
    });

    container.appendChild(wrap);
}

function renderReport() {
    const contenuto = document.getElementById('rsp-contenuto');
    const blocchi = document.getElementById('rsp-blocchi');
    const totaliGen = document.getElementById('rsp-totali-generali');
    if (!contenuto || !blocchi || !totaliGen) return;

    blocchi.innerHTML = '';
    totaliGen.innerHTML = '';

    let filtrati = filtraPeriodo(serviziCache);
    if (filtroCategoria) {
        filtrati = filtrati.filter((s) => categoriaServizio(s) === filtroCategoria);
    }
    if (!filtrati.length) {
        contenuto.hidden = false;
        blocchi.innerHTML = '<div class="rsp-errore">Nessun servizio nel periodo selezionato.</div>';
        return;
    }

    const { map, operatori } = raggruppaPerOperatoreEMese(filtrati);
    // Se il filtro punta a un operatore non più nel periodo, reset
    if (filtroOperatore && !operatori.includes(filtroOperatore)) {
        filtroOperatore = null;
    }
    const operatoriDettaglio = filtroOperatore
        ? operatori.filter((op) => op === filtroOperatore)
        : operatori;

    let totRimb = 0;
    let kmRimb = 0;
    let totNon = 0;
    let kmNon = 0;

    // Con filtro attivo: nel riepilogo resta solo l'operatore scelto
    // (doppio clic di nuovo sulla stessa riga toglie il filtro)
    renderRiepilogoOperatori(blocchi, operatoriDettaglio, map);

    operatoriDettaglio.forEach((nomeOp) => {
        const blocco = document.createElement('div');
        blocco.className = 'rsp-operatore-blocco';

        const perMese = map.get(nomeOp);
        const tuttiOp = [];
        perMese.forEach((lista) => tuttiOp.push(...lista));
        const stOp = statsOperatore(tuttiOp);

        const testa = document.createElement('section');
        testa.className = 'rsp-operatore-riga';
        testa.innerHTML = `
            <span class="rsp-label">OP.</span>
            <div class="rsp-operatore-nome">${escapeHtml(nomeOp)}</div>
            <div class="rsp-operatore-tot">${stOp.totN} serv. · ${escapeHtml(formatKm(stOp.totKm))} km</div>
        `;
        blocco.appendChild(testa);

        const mesi = [...perMese.keys()].sort((a, b) => a - b);

        mesi.forEach((mese) => {
            const serviziMese = perMese.get(mese) || [];
            if (!serviziMese.length) return;

            const titoloMese = document.createElement('div');
            titoloMese.className = 'rsp-mese';
            titoloMese.textContent = `${MESI_IT[mese]} ${annoRif}`;
            blocco.appendChild(titoloMese);

            renderTableHead(blocco);

            const buckets = {
                ASTI_ASTI: [],
                FUORI_ASTI: [],
                AUSER_RIMBORSO: [],
                AUSER_GRATIS: []
            };
            serviziMese.forEach((s) => {
                buckets[categoriaServizio(s)].push(s);
            });

            let meseKm = 0;
            let meseCount = 0;
            SEZIONI.forEach((sez) => {
                if (filtroCategoria && sez.key !== filtroCategoria) return;
                const stats = renderSezione(blocco, sez, buckets[sez.key]);
                meseKm += stats.km;
                meseCount += stats.count;
                if (stats.rimborsabile) {
                    totRimb += stats.count;
                    kmRimb += stats.km;
                } else {
                    totNon += stats.count;
                    kmNon += stats.km;
                }
            });

            const riepilogoMese = document.createElement('div');
            riepilogoMese.className = 'rsp-mese-totali';
            riepilogoMese.textContent =
                `Tot. ${MESI_IT[mese]}: ${meseCount} serv. · ${formatKm(meseKm)} km`;
            blocco.appendChild(riepilogoMese);
        });

        blocchi.appendChild(blocco);
    });

    totaliGen.innerHTML = `
        <div class="rsp-totali-titolo">TOTALE GENERALE — ${annoRif}</div>
        <div class="rsp-totale-riga">
            <span class="rsp-totale-label">RIMBORSABILI</span>
            <div class="rsp-box">${totRimb}</div>
            <span class="rsp-totale-label">KM RIMB.</span>
            <div class="rsp-box">${escapeHtml(formatKm(kmRimb))}</div>
            <span class="rsp-totale-label">NON RIMB. (GRATIS)</span>
            <div class="rsp-box">${totNon}</div>
            <span class="rsp-totale-label">KM NON RIMB.</span>
            <div class="rsp-box">${escapeHtml(formatKm(kmNon))}</div>
            <span class="rsp-totale-label">TOTALE</span>
            <div class="rsp-box">${totRimb + totNon}</div>
            <span class="rsp-totale-label">KM TOT.</span>
            <div class="rsp-box">${escapeHtml(formatKm(kmRimb + kmNon))}</div>
        </div>
    `;

    contenuto.hidden = false;
}

async function chiudiFinestra() {
    if (isTauri()) {
        try {
            const { getCurrent } = await import('@tauri-apps/api/window');
            await getCurrent().close();
            return;
        } catch (_) { /* fallback */ }
    }
    window.close();
}

function etichettaCategoria(key) {
    const sez = SEZIONI.find((s) => s.key === key);
    return sez ? sez.label : key;
}

function esportaExcel() {
    try {
        esportaExcelReportSharePoint(serviziCache, categoriaServizio, etichettaCategoria);
        mostraStato(`Excel creato: ${serviziCache.length} servizi esportati.`);
        mostraErrore('');
    } catch (err) {
        mostraErrore(String(err?.message || err || 'Esportazione Excel non riuscita.'));
    }
}

function setupListeners() {
    document.getElementById('btn-chiudi')?.addEventListener('click', chiudiFinestra);
    document.getElementById('btn-stampa')?.addEventListener('click', () => window.print());
    document.getElementById('btn-excel')?.addEventListener('click', esportaExcel);
    document.getElementById('btn-collega')?.addEventListener('click', collegaSharePoint);
    document.getElementById('btn-carica')?.addEventListener('click', caricaDati);

    document.getElementById('btn-anno-prev')?.addEventListener('click', () => {
        annoRif -= 1;
        aggiornaPeriodoUI();
        if (datiCaricati) {
            mostraStato(testoFiltroAnno(serviziCache) + ' · ' + testoRiepilogoAnni(serviziCache));
            renderReport();
        }
    });
    document.getElementById('btn-anno-next')?.addEventListener('click', () => {
        annoRif += 1;
        aggiornaPeriodoUI();
        if (datiCaricati) {
            mostraStato(testoFiltroAnno(serviziCache) + ' · ' + testoRiepilogoAnni(serviziCache));
            renderReport();
        }
    });

    document.getElementById('rsp-mese-da')?.addEventListener('change', (e) => {
        meseDa = parseInt(e.target.value, 10) || 0;
        normalizzaPeriodo();
        aggiornaPeriodoUI();
        if (datiCaricati) renderReport();
    });
    document.getElementById('rsp-mese-a')?.addEventListener('change', (e) => {
        meseA = parseInt(e.target.value, 10) || 0;
        normalizzaPeriodo();
        aggiornaPeriodoUI();
        if (datiCaricati) renderReport();
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    popolaSelectMesi();
    aggiornaPeriodoUI();
    setupListeners();

    const ok = await initTauri();
    if (!ok) {
        mostraErrore('Tauri non disponibile: apri la maschera dall’applicazione desktop.');
        return;
    }

    try {
        await invoke('init_sharepoint_from_config');
        const authed = await invoke('ensure_sharepoint_token');
        if (authed) {
            mostraStato('SharePoint pronto. Premi CARICA REPORT.');
        } else {
            mostraStato('Serve collegare SharePoint (pulsante COLLEGA SHAREPOINT).');
        }
    } catch (err) {
        mostraStato('Configura SharePoint in config.json, poi COLLEGA SHAREPOINT.');
        console.warn(err);
    }
});
