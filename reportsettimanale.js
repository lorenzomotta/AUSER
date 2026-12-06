// Report Settimanale — servizi per operatore e giorno (Supabase via Tauri)
import { idMezzo, trovaAutomezzo } from './mezzo-etichetta.js';
import { initModificaServizio, setupModaleModifica, apriModalModifica } from './modifica-servizio.js';

let invoke;

const GIORNI = [
    { key: 1, label: 'LUNEDI' },
    { key: 2, label: 'MARTEDI' },
    { key: 3, label: 'MERCOLEDI' },
    { key: 4, label: 'GIOVEDI' },
    { key: 5, label: 'VENERDI' },
    { key: 6, label: 'SABATO' },
    { key: 0, label: 'DOMENICA' }
];

let lunediSettimana = null;
const serviziSettimanaCache = {};
let rubricaTelefoniCache = null;
let mezziCache = null;
let richiestaReport = 0;

/** Nomi di colore usati in elenco mezzi → colore pieno per la barra. */
const COLORI_MEZZO = [
    ['azzurro', '#3d9ad1'],
    ['celeste', '#5eb6e4'],
    ['blu', '#2f6fdb'],
    ['blue', '#2f6fdb'],
    ['bordeaux', '#8b2942'],
    ['rosso', '#d64545'],
    ['red', '#d64545'],
    ['verde', '#2e9b57'],
    ['green', '#2e9b57'],
    ['giallo', '#e0b400'],
    ['yellow', '#e0b400'],
    ['arancione', '#e67e22'],
    ['arancio', '#e67e22'],
    ['orange', '#e67e22'],
    ['viola', '#8e44ad'],
    ['purple', '#8e44ad'],
    ['rosa', '#e56aa0'],
    ['pink', '#e56aa0'],
    ['marrone', '#8d6e63'],
    ['brown', '#8d6e63'],
    ['beige', '#c4b496'],
    ['oro', '#c9a227'],
    ['gold', '#c9a227'],
    ['argento', '#9aa0a6'],
    ['grigio', '#8d9399'],
    ['grey', '#8d9399'],
    ['gray', '#8d9399'],
    ['nero', '#4a4a4a'],
    ['black', '#4a4a4a']
];

function normalizzaColore(testo) {
    return String(testo || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ');
}

function nomeColoreBianco(nome) {
    return nome === 'bianco' || nome === 'bianca' || nome === 'white'
        || nome.startsWith('bianco ') || nome.startsWith('bianca ')
        || nome.startsWith('white ');
}

function hexValido(testo) {
    const trovato = String(testo || '').trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
    if (!trovato) return '';
    let h = trovato[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return `#${h.toLowerCase()}`;
}

function hexChiaroComeBianco(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return r >= 245 && g >= 245 && b >= 245;
}

/** Sfondo chiaro dello stesso colore, così il nome resta leggibile. */
function tintaChiara(hex) {
    const n = parseInt(hex.slice(1), 16);
    const mix = (canale) => Math.round(canale + (255 - canale) * 0.72);
    const r = mix((n >> 16) & 255);
    const g = mix((n >> 8) & 255);
    const b = mix(n & 255);
    return `rgb(${r}, ${g}, ${b})`;
}

/** null = niente evidenziazione (bianco, vuoto o colore sconosciuto). */
export function evidenziazioneDaColoreMezzo(coloreTesto) {
    const nome = normalizzaColore(coloreTesto);
    if (!nome || nomeColoreBianco(nome)) return null;

    let hex = hexValido(nome);
    if (!hex) {
        const nelTesto = nome.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/i);
        if (nelTesto) hex = hexValido(nelTesto[0]);
    }
    if (!hex) {
        let migliore = '';
        let lunghezza = 0;
        for (const [chiave, valore] of COLORI_MEZZO) {
            if ((nome === chiave || nome.includes(chiave)) && chiave.length > lunghezza) {
                migliore = valore;
                lunghezza = chiave.length;
            }
        }
        hex = migliore;
    }
    if (!hex || hexChiaroComeBianco(hex)) return null;
    return { sfondo: tintaChiara(hex), bordo: hex };
}

function idServizioValido(id) {
    const n = parseInt(id, 10);
    if (!Number.isFinite(n) || n <= 0) return '';
    return String(n);
}

export function testoTooltipMezzo(servizio, mezzi) {
    const idSalvato = String(servizio?.mezzo || '').trim();
    if (!idSalvato || idSalvato === '0') return '';
    const auto = trovaAutomezzo(mezzi, idSalvato);
    if (!auto) return '';
    const parti = [
        idMezzo(auto),
        String(auto.marca || '').trim(),
        String(auto.modello || '').trim(),
        String(auto.targa || '').trim()
    ].filter(Boolean);
    return parti.join(' - ');
}

function evidenziazioneServizio(servizio, mezzi) {
    const idMezzo = String(servizio?.mezzo || '').trim();
    if (!idMezzo || idMezzo === '0') return null;
    const auto = trovaAutomezzo(mezzi, idMezzo);
    if (!auto) return null;
    return evidenziazioneDaColoreMezzo(auto.colore_mezzo);
}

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

function pad2(n) {
    return String(n).padStart(2, '0');
}

function formatDataItaliana(date) {
    return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}`;
}

function escapeHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function normNome(nome) {
    return (nome || '').trim().toUpperCase().replace(/\s+/g, ' ');
}

function getLunediSettimana(date) {
    const d = new Date(date);
    const giorno = d.getDay();
    const diff = giorno === 0 ? -6 : 1 - giorno;
    d.setDate(d.getDate() + diff);
    d.setHours(0, 0, 0, 0);
    return d;
}

function aggiungiGiorni(date, n) {
    const d = new Date(date);
    d.setDate(d.getDate() + n);
    return d;
}

function getNumeroSettimanaISO(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}

function getGiorniSettimana(lunedi) {
    const ordine = [1, 2, 3, 4, 5, 6, 0];
    return ordine.map((dayOfWeek, i) => {
        const data = aggiungiGiorni(lunedi, i);
        return {
            dayOfWeek,
            label: GIORNI.find(g => g.key === dayOfWeek)?.label || '',
            data,
            dataStr: formatDataItaliana(data)
        };
    });
}

function minutiDaOra(oraStr) {
    if (!oraStr || typeof oraStr !== 'string') return 0;
    const p = oraStr.trim().split(':');
    if (p.length < 2) return 0;
    const h = parseInt(p[0], 10);
    const m = parseInt(p[1], 10);
    if (Number.isNaN(h) || Number.isNaN(m)) return 0;
    return h * 60 + m;
}

/** Ore e minuti, senza i secondi. Vuoto se l'orario non c'è. */
function formatOraVisibile(oraStr) {
    const p = String(oraStr || '').trim().split(':');
    if (p.length < 2) return '';
    const h = parseInt(p[0], 10);
    const m = parseInt(p[1], 10);
    if (Number.isNaN(h) || Number.isNaN(m)) return '';
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

async function fetchServiziSettimana(giorni) {
    const dal = giorni[0].dataStr;
    const al = giorni[6].dataStr;
    const chiave = `${dal}|${al}`;
    if (serviziSettimanaCache[chiave]) return serviziSettimanaCache[chiave];
    if (!isTauri() || !invoke) {
        serviziSettimanaCache[chiave] = [];
        return [];
    }
    await invoke('init_supabase_from_config').catch(() => {});
    const servizi = await invoke('get_servizi_report_settimana', { dal, al });
    serviziSettimanaCache[chiave] = Array.isArray(servizi) ? servizi : [];
    return serviziSettimanaCache[chiave];
}

function normNomeSemplice(nome) {
    return normNome(nome).replace(/[''`´]/g, '');
}

function trovaTelefonoOperatore(nomeOperatore, rubrica) {
    const norm = normNome(nomeOperatore);
    const semplice = normNomeSemplice(nomeOperatore);
    if (!norm || !rubrica.length) return '';

    let entry = rubrica.find(r => r.nomeNorm === norm);
    if (entry) return entry.telefono;

    entry = rubrica.find(r => r.nomeSemplice === semplice);
    if (entry) return entry.telefono;

    entry = rubrica.find(r => norm.includes(r.nomeNorm) || r.nomeNorm.includes(norm));
    if (entry) return entry.telefono;

    return '';
}

async function fetchMezzi() {
    if (mezziCache) return mezziCache;
    if (!isTauri() || !invoke) return [];
    try {
        await invoke('init_supabase_from_config').catch(() => {});
        const list = await invoke('get_all_automezzi');
        mezziCache = Array.isArray(list) ? list : [];
        return mezziCache;
    } catch (error) {
        console.warn('Mezzi per colore report:', error);
        return [];
    }
}

async function fetchRubricaTelefoni() {
    if (rubricaTelefoniCache) return rubricaTelefoniCache;
    if (!isTauri() || !invoke) {
        rubricaTelefoniCache = [];
        return [];
    }
    await invoke('init_supabase_from_config').catch(() => {});
    const tesserati = await invoke('get_all_tesserati');
    const lista = Array.isArray(tesserati) ? tesserati : [];
    rubricaTelefoniCache = lista
        .map(t => ({
            nomeNorm: normNome(t.nominativo),
            nomeSemplice: normNomeSemplice(t.nominativo),
            telefono: (t.telefono || '').trim()
        }))
        .filter(e => e.nomeNorm && e.telefono);
    return rubricaTelefoniCache;
}

async function caricaServiziSettimana(giorni) {
    return fetchServiziSettimana(giorni);
}

function indiceGiornoDaData(dataStr, giorni) {
    const idx = giorni.findIndex(g => g.dataStr === dataStr);
    return idx >= 0 ? idx : -1;
}

function costruisciGriglia(servizi, giorni, rubrica, mezzi) {
    const righeMap = new Map();

    servizi.forEach(servizio => {
        const nomeOp = (servizio.operatore || '').trim();
        if (!nomeOp) return;
        const nomeNorm = normNome(nomeOp);
        const idx = indiceGiornoDaData((servizio.data_prelievo || '').trim(), giorni);
        if (idx < 0) return;

        if (!righeMap.has(nomeNorm)) {
            righeMap.set(nomeNorm, {
                nome: nomeOp,
                telefono: trovaTelefonoOperatore(nomeOp, rubrica),
                celle: Array.from({ length: 7 }, () => [])
            });
        }

        const trasportato = (servizio.socio_trasportato || '').trim();
        if (!trasportato) return;

        righeMap.get(nomeNorm).celle[idx].push({
            trasportato,
            ora: servizio.ora_inizio || '',
            id: idServizioValido(servizio.id),
            tooltip: testoTooltipMezzo(servizio, mezzi),
            evidenza: evidenziazioneServizio(servizio, mezzi)
        });
    });

    return [...righeMap.values()]
        .filter(r => r.celle.some(c => c.length > 0))
        .sort((a, b) => a.nome.localeCompare(b.nome, 'it', { sensitivity: 'base' }));
}

function renderIntestazione(giorni, numeroSettimana) {
    const thead = document.getElementById('report-thead');
    if (!thead) return;

    let html = '<tr>';
    html += `<th class="th-settimana">
        <span class="th-label">Settimana</span>
        <span class="th-value">${numeroSettimana}</span>
    </th>`;

    giorni.forEach(g => {
        html += `<th class="th-giorno">
            <span class="th-label">${g.label}</span>
            <span class="th-value">${g.dataStr}</span>
        </th>`;
    });
    html += '</tr>';
    thead.innerHTML = html;
}

function renderCorpo(righe) {
    const tbody = document.getElementById('report-tbody');
    if (!tbody) return;

    if (righe.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" style="padding:20px;text-align:center;">Nessun servizio in questa settimana.</td></tr>`;
        return;
    }

    tbody.innerHTML = righe.map(riga => {
        const celleHtml = riga.celle.map(items => {
            if (!items.length) {
                return '<td class="day-cell"></td>';
            }
            const sorted = [...items].sort((a, b) => minutiDaOra(a.ora) - minutiDaOra(b.ora));
            const contenuto = sorted
                .map(it => {
                    const ora = formatOraVisibile(it.ora);
                    const nome = escapeHtml(it.trasportato);
                    const testo = ora
                        ? `<span class="servizio-ora">${escapeHtml(ora)}</span> ${nome}`
                        : nome;
                    const classe = it.evidenza
                        ? 'servizio-item servizio-colore-mezzo'
                        : 'servizio-item';
                    const stile = it.evidenza
                        ? ` style="--mezzo-bg:${it.evidenza.sfondo};--mezzo-bordo:${it.evidenza.bordo}"`
                        : '';
                    const titolo = it.tooltip || (it.id ? 'Doppio clic per modificare' : '');
                    const idAttr = it.id ? ` data-servizio-id="${escapeHtml(it.id)}"` : '';
                    const titleAttr = titolo ? ` title="${escapeHtml(titolo)}"` : '';
                    return `<span class="${classe}"${idAttr}${titleAttr}${stile}>${testo}</span>`;
                })
                .join('');
            return `<td class="day-cell">${contenuto}</td>`;
        }).join('');

        return `<tr>
            <td class="op-cell">
                <div class="op-nome">${escapeHtml(riga.nome)}</div>
                <div class="op-tel">${riga.telefono ? escapeHtml(riga.telefono) : ''}</div>
            </td>
            ${celleHtml}
        </tr>`;
    }).join('');
}

function aggiornaRangeStampa(giorni) {
    const el = document.getElementById('report-range-label');
    if (!el || !giorni.length) return;
    el.textContent = `${giorni[0].dataStr} — ${giorni[6].dataStr}`;
}

function setLoading(visible) {
    const el = document.getElementById('report-loading');
    if (el) el.style.display = visible ? 'block' : 'none';
}

async function caricaReport() {
    if (!lunediSettimana) {
        lunediSettimana = getLunediSettimana(new Date());
    }

    const giorni = getGiorniSettimana(lunediSettimana);
    const numeroSettimana = getNumeroSettimanaISO(giorni[3].data);
    const richiesta = ++richiestaReport;

    setLoading(true);
    aggiornaRangeStampa(giorni);
    renderIntestazione(giorni, numeroSettimana);

    try {
        const [servizi, mezzi] = await Promise.all([
            caricaServiziSettimana(giorni),
            fetchMezzi()
        ]);
        if (richiesta !== richiestaReport) return;
        const rubrica = rubricaTelefoniCache || [];
        renderCorpo(costruisciGriglia(servizi, giorni, rubrica, mezzi));
        setLoading(false);

        if (!rubricaTelefoniCache) {
            fetchRubricaTelefoni().then((rubricaAgg) => {
                if (richiesta !== richiestaReport) return;
                renderCorpo(costruisciGriglia(servizi, giorni, rubricaAgg, mezzi));
            }).catch((error) => console.warn('Rubrica telefoni:', error));
        }
    } catch (error) {
        if (richiesta !== richiestaReport) return;
        console.error(error);
        const tbody = document.getElementById('report-tbody');
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="8" style="padding:20px;color:red;">Errore: ${escapeHtml(error.message || error)}</td></tr>`;
        }
        setLoading(false);
    }
}

function vaiSettimanaCorrente() {
    lunediSettimana = getLunediSettimana(new Date());
    caricaReport();
}

function vaiSettimanaPrecedente() {
    if (!lunediSettimana) lunediSettimana = getLunediSettimana(new Date());
    lunediSettimana = aggiungiGiorni(lunediSettimana, -7);
    caricaReport();
}

function vaiSettimanaSuccessiva() {
    if (!lunediSettimana) lunediSettimana = getLunediSettimana(new Date());
    lunediSettimana = aggiungiGiorni(lunediSettimana, 7);
    caricaReport();
}

function svuotaCacheServizi() {
    Object.keys(serviziSettimanaCache).forEach((chiave) => {
        delete serviziSettimanaCache[chiave];
    });
}

async function ricaricaDopoModifica() {
    svuotaCacheServizi();
    await caricaReport();
}

async function apriServizioInModifica(id) {
    const idNum = parseInt(id, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) return;
    if (!isTauri() || !invoke) {
        alert('Apri il report dall\'applicazione per modificare il servizio.');
        return;
    }
    try {
        await apriModalModifica(idNum);
    } catch (error) {
        console.error(error);
        alert('Non riesco ad aprire il servizio in modifica.');
    }
}

function setupEventListeners() {
    document.getElementById('report-tbody')?.addEventListener('dblclick', (e) => {
        const voce = e.target.closest?.('.servizio-item[data-servizio-id]');
        if (!voce || !document.getElementById('report-tbody')?.contains(voce)) return;
        apriServizioInModifica(voce.dataset.servizioId);
    });

    document.getElementById('btn-sett-prec')?.addEventListener('click', vaiSettimanaPrecedente);
    document.getElementById('btn-sett-corr')?.addEventListener('click', vaiSettimanaCorrente);
    document.getElementById('btn-sett-succ')?.addEventListener('click', vaiSettimanaSuccessiva);

    document.getElementById('btn-stampa')?.addEventListener('click', () => window.print());

    document.getElementById('btn-chiudi')?.addEventListener('click', async () => {
        if (isTauri()) {
            try {
                const { getCurrent } = await import('@tauri-apps/api/window');
                const win = getCurrent();
                if (win?.label === 'report-settimanale') {
                    await win.close();
                    return;
                }
            } catch (e) {
                console.warn(e);
            }
        }
        if (window.opener) {
            window.close();
        } else {
            window.location.href = 'index.html';
        }
    });
}

if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', async () => {
        await initTauri();
        initModificaServizio({
            getInvoke: () => invoke,
            isTauriEnv: isTauri,
            trovaServizioLocal: () => null,
            onSaveSuccess: ricaricaDopoModifica,
            onDeleteSuccess: ricaricaDopoModifica
        });
        setupModaleModifica();
        lunediSettimana = getLunediSettimana(new Date());
        setupEventListeners();
        await caricaReport();
    });
}
