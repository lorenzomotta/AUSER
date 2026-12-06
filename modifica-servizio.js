// Modale Modifica Servizio — condiviso tra home (index) e elenco servizi

import {
    parseTrattaDaNote,
    mergeTrattaInNote,
    htmlBloccoRiepilogoTratta,
    applicaRiepilogoTrattaNelDom,
    leggiTrattaDalDom,
    normalizzaPayloadTratta,
    apriFinestraSelezioneTratta,
    onTrattaFuoriAstiSelezionata,
    chiediPartenzaOArrivo,
    compilaCampiLocalitaDaTratta,
    rimuoviTrattaDalForm,
    messaggioAvvisoDopoRimozioneTratta
} from './tratta-riepilogo.js';
import { formatoAccountSessione, risolviAccountCollegato, soloUsernameAccount } from './auth-session.js';
import { isServizioSerieAggiuntivo, isServizioSeriePrincipale, idPrincipaleDaServizioAggiuntivo, numeroRicevutaDaServizio } from './nuovoservizio-ripeti.js';
import { apriCalcolaTariffa, ensureCalcolaTariffaMarkup, formatEuroCalcolaTariffa, applicaRiepilogoTariffaNelDom, rimuoviRiepilogoTariffaDalForm, htmlBloccoRiepilogoTariffa, parseTariffaDaNote, mergeTariffaInNote, leggiTariffaDalDom } from './calcola-tariffa.js';
import { collegaHintKmOperatore, avvisaSeLimiteKmOperatore, aggiornaHintKmOperatore } from './operatore-km-mese.js';
import { etichettaMezzo, idMezzo, mezzoSchedaSalvato, trovaAutomezzo, testoMezzoServizio } from './mezzo-etichetta.js';
import { ensureTariffeDonazione, getTariffeDonazione, testoPulsanteTariffa } from './tariffe-donazione.js';
import { infoPagamentoCumulativo } from './pagamento-cumulativo.js';

let getInvokeFn = () => null;
let isTauriEnv = () => false;
let onSaveSuccess = async () => {};
let onDeleteSuccess = async () => {};
let getTipiPagamentoExtra = () => [];
let trovaServizioLocal = () => null;

/** Soci con caselle Operatore, Attivo e Autista tutte spuntate. */
let allOperatori = [];
/** Soci con mansione ACCOMPAGNATORE spuntata. */
let allAccompagnatori = [];
let allAutomezzi = [];
let allStatiServizio = [];
let allRichiedenti = [];
let allTipiPagamento = [];
let servizioInModifica = null;
let solaLetturaAttiva = false;
let azioneSolaLettura = 'pagamento';
let pagamentoModificabile = false;
let chiusuraModificabile = false;
let pagamentoSerieBloccato = false;
/** Prefisso form che riceve la prossima selezione tratta (mod / comp) */
let trattaTargetPrefix = null;
let listenerTrattaFormAttivo = false;
/** Evita di cancellare la tratta mentre la stiamo applicando al campo donazione */
let ignoraCambioPagamentoPerTrattaMod = false;

function avvisaSeTrattaRimossaModifica(trattaRimossa) {
    if (!trattaRimossa) return;
    mostraAvvisoModifica(messaggioAvvisoDopoRimozioneTratta(trattaRimossa)).catch(() => {});
}

const MODALE_MODIFICA_MARKUP = `
<div id="modal-modifica" class="modal-modifica-overlay" style="display: none;" aria-hidden="true">
    <div class="modal-modifica-content" role="dialog" aria-labelledby="modal-modifica-title">
        <header class="ns-header modal-modifica-header">
            <div class="ns-header-left">
                <button type="button" class="btn btn-elimina-modifica" id="btn-elimina-modifica">ELIMINA</button>
                <button type="button" class="btn btn-duplica-modifica" id="btn-duplica-modifica">DUPLICA</button>
                <button type="button" class="btn btn-modifica-pagamento" id="btn-modifica-pagamento" hidden>MODIFICA PAGAMENTO</button>
            </div>
            <div class="modal-modifica-title-row" aria-live="polite">
                <span class="mod-audit-creato" id="mod-audit-creato">Creato da —</span>
                <h1 class="ns-title" id="modal-modifica-title">MODIFICA SERVIZIO</h1>
                <span class="mod-audit-modificato" id="mod-audit-modificato">Modificato da —</span>
            </div>
            <div class="ns-header-right">
                <button type="button" class="btn btn-annulla" id="btn-annulla-modifica">ANNULLA</button>
                <button type="button" class="btn btn-salva" id="btn-salva-modifica">SALVA</button>
            </div>
        </header>
        <div class="modal-modifica-body" id="modal-modifica-body"></div>
    </div>
</div>
<div id="mod-dialog-elimina" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-elimina-messaggio">
        <p id="mod-dialog-elimina-messaggio" class="ns-dialog-messaggio">Vuoi veramente eliminare questo servizio?</p>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-elimina-si" class="ns-dialog-btn ns-dialog-btn-si">Si Elimina</button>
            <button type="button" id="mod-dialog-elimina-no" class="ns-dialog-btn ns-dialog-btn-no">No Annulla</button>
        </div>
    </div>
</div>
<div id="mod-dialog-avviso" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-avviso-messaggio">
        <p id="mod-dialog-avviso-messaggio" class="ns-dialog-messaggio"></p>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-avviso-ok" class="ns-dialog-btn ns-dialog-btn-si">OK</button>
        </div>
    </div>
</div>
<div id="mod-dialog-duplica" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog mod-dialog-duplica" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-duplica-titolo">
        <p id="mod-dialog-duplica-titolo" class="ns-dialog-messaggio mod-dialog-duplica-titolo">Quali dati vuoi mantenere nel servizio duplicato?</p>
        <div class="mod-duplica-opzioni" id="mod-duplica-opzioni"></div>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-duplica-procedi" class="ns-dialog-btn ns-dialog-btn-si">Duplica</button>
            <button type="button" id="mod-dialog-duplica-annulla" class="ns-dialog-btn ns-dialog-btn-no">Annulla</button>
        </div>
    </div>
</div>
<div id="mod-dialog-mezzo-occupato" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog ns-dialog-mezzo-occupato" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-mezzo-occupato-titolo">
        <h2 id="mod-dialog-mezzo-occupato-titolo" class="ns-dialog-titolo">Mezzo già in uso</h2>
        <p id="mod-dialog-mezzo-occupato-sottotitolo" class="ns-dialog-sottotitolo"></p>
        <div class="ns-mezzo-occupato-tabella-wrap">
            <table class="ns-mezzo-occupato-tabella">
                <thead>
                    <tr>
                        <th>Ora</th>
                        <th>Operatore</th>
                        <th>Trasportato</th>
                        <th>Comune destinazione</th>
                        <th>Località destinazione</th>
                    </tr>
                </thead>
                <tbody id="mod-dialog-mezzo-occupato-body"></tbody>
            </table>
        </div>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-mezzo-occupato-chiudi" class="ns-dialog-btn ns-dialog-btn-si">CHIUDI</button>
        </div>
    </div>
</div>
<div id="mod-dialog-carrozzina" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-carrozzina-messaggio">
        <p id="mod-dialog-carrozzina-messaggio" class="ns-dialog-messaggio">DI CHI SARÀ LA CARROZZINA?</p>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-btn-carrozzina-socio" class="ns-dialog-btn ns-dialog-btn-si">SOCIO</button>
            <button type="button" id="mod-dialog-btn-carrozzina-auser" class="ns-dialog-btn ns-dialog-btn-arrivo">AUSER</button>
        </div>
    </div>
</div>
<div id="mod-dialog-sino" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-sino-messaggio">
        <p id="mod-dialog-sino-messaggio" class="ns-dialog-messaggio"></p>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-sino-si" class="ns-dialog-btn ns-dialog-btn-si">SÌ</button>
            <button type="button" id="mod-dialog-sino-no" class="ns-dialog-btn ns-dialog-btn-no">NO</button>
        </div>
    </div>
</div>`;

function injectModaleModificaMarkup() {
    if (!document.getElementById('modal-modifica')) {
        document.body.insertAdjacentHTML('beforeend', MODALE_MODIFICA_MARKUP);
    } else {
        ensureAuditBarInHeader('modal-modifica', 'mod');
    }
    // Se la modale c'era già (vecchia sessione), aggiungi solo il dialog mezzo se manca
    if (!document.getElementById('mod-dialog-mezzo-occupato')) {
        const pezzo = `
<div id="mod-dialog-mezzo-occupato" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog ns-dialog-mezzo-occupato" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-mezzo-occupato-titolo">
        <h2 id="mod-dialog-mezzo-occupato-titolo" class="ns-dialog-titolo">Mezzo già in uso</h2>
        <p id="mod-dialog-mezzo-occupato-sottotitolo" class="ns-dialog-sottotitolo"></p>
        <div class="ns-mezzo-occupato-tabella-wrap">
            <table class="ns-mezzo-occupato-tabella">
                <thead>
                    <tr>
                        <th>Ora</th>
                        <th>Operatore</th>
                        <th>Trasportato</th>
                        <th>Comune destinazione</th>
                        <th>Località destinazione</th>
                    </tr>
                </thead>
                <tbody id="mod-dialog-mezzo-occupato-body"></tbody>
            </table>
        </div>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-mezzo-occupato-chiudi" class="ns-dialog-btn ns-dialog-btn-si">CHIUDI</button>
        </div>
    </div>
</div>`;
        document.body.insertAdjacentHTML('beforeend', pezzo);
    }
    if (!document.getElementById('mod-dialog-km')) {
        document.body.insertAdjacentHTML('beforeend', `
<div id="mod-dialog-km" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-km-titolo">
        <h2 id="mod-dialog-km-titolo" class="mod-km-titolo">ATTENZIONE</h2>
        <p id="mod-dialog-km-messaggio" class="ns-dialog-messaggio"></p>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-km-usa" class="ns-dialog-btn mod-km-btn-usa">Usa KM memorizzati</button>
            <button type="button" id="mod-dialog-km-ignora" class="ns-dialog-btn mod-km-btn-ignora">Ignora</button>
        </div>
    </div>
</div>`);
    }
    if (!document.getElementById('mod-dialog-carrozzina')) {
        document.body.insertAdjacentHTML('beforeend', `
<div id="mod-dialog-carrozzina" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-carrozzina-messaggio">
        <p id="mod-dialog-carrozzina-messaggio" class="ns-dialog-messaggio">DI CHI SARÀ LA CARROZZINA?</p>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-btn-carrozzina-socio" class="ns-dialog-btn ns-dialog-btn-si">SOCIO</button>
            <button type="button" id="mod-dialog-btn-carrozzina-auser" class="ns-dialog-btn ns-dialog-btn-arrivo">AUSER</button>
        </div>
    </div>
</div>`);
    }
    if (!document.getElementById('mod-dialog-sino')) {
        document.body.insertAdjacentHTML('beforeend', `
<div id="mod-dialog-sino" class="mod-dialog-overlay ns-dialog-overlay" hidden aria-hidden="true">
    <div class="ns-dialog" role="dialog" aria-modal="true" aria-labelledby="mod-dialog-sino-messaggio">
        <p id="mod-dialog-sino-messaggio" class="ns-dialog-messaggio"></p>
        <div class="ns-dialog-actions">
            <button type="button" id="mod-dialog-sino-si" class="ns-dialog-btn ns-dialog-btn-si">SÌ</button>
            <button type="button" id="mod-dialog-sino-no" class="ns-dialog-btn ns-dialog-btn-no">NO</button>
        </div>
    </div>
</div>`);
    }
}

/**
 * Assicura Creato da / Modificato da sulla riga del titolo (modale già in pagina).
 * @param {string} modalId
 * @param {'mod'|'comp'} prefix
 */
function ensureAuditBarInHeader(modalId, prefix) {
    const header = document.querySelector(`#${modalId} .modal-modifica-header`);
    if (!header) return;

    // Rimuovi vecchia barra audit sotto il titolo, se presente
    header.querySelectorAll('.modal-modifica-audit').forEach((el) => el.remove());

    let titleRow = header.querySelector('.modal-modifica-title-row');
    const title = header.querySelector('.ns-title, h1');
    if (!titleRow && title) {
        titleRow = document.createElement('div');
        titleRow.className = 'modal-modifica-title-row';
        titleRow.setAttribute('aria-live', 'polite');
        title.parentNode.insertBefore(titleRow, title);
        titleRow.appendChild(title);
    }
    if (!titleRow) return;

    if (!document.getElementById(`${prefix}-audit-creato`)) {
        const creato = document.createElement('span');
        creato.className = 'mod-audit-creato';
        creato.id = `${prefix}-audit-creato`;
        creato.textContent = 'Creato da —';
        titleRow.insertBefore(creato, titleRow.firstChild);
    }
    if (!document.getElementById(`${prefix}-audit-modificato`)) {
        const mod = document.createElement('span');
        mod.className = 'mod-audit-modificato';
        mod.id = `${prefix}-audit-modificato`;
        mod.textContent = 'Modificato da —';
        titleRow.appendChild(mod);
    }

    // Se i pulsanti erano dentro header-top, ripristina layout piatto
    const top = header.querySelector('.modal-modifica-header-top');
    if (top) {
        while (top.firstChild) header.insertBefore(top.firstChild, top);
        top.remove();
    }
}

/** Formatta timestamp Supabase (ISO) in dd/mm/aaaa HH:mm */
function formatTimestampAudit(value) {
    if (value === null || value === undefined) return '';
    const raw = String(value).trim();
    if (!raw) return '';

    // Già in formato italiano con ora
    const it = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?/);
    if (it) {
        if (it[4] != null) {
            return `${it[1]}/${it[2]}/${it[3]} ${String(it[4]).padStart(2, '0')}:${it[5]}`;
        }
        return `${it[1]}/${it[2]}/${it[3]}`;
    }

    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;

    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function timestampCreazioneServizio(servizio) {
    const daColonna = formatTimestampAudit(
        servizio?.created_at
        || servizio?.Created_At
        || servizio?.Created
        || servizio?.created
        || ''
    );
    if (daColonna) return daColonna;
    // Vecchi record Access: data/ora era salvata in CreatoDa
    const legacy = String(servizio?.creato_da || '').trim();
    if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(legacy) || /^\d{4}-\d{2}-\d{2}/.test(legacy)) {
        return formatTimestampAudit(legacy);
    }
    return '';
}

function timestampModificaServizio(servizio) {
    return formatTimestampAudit(
        servizio?.update_at
        || servizio?.updated_at
        || servizio?.Update_At
        || servizio?.Updated_At
        || servizio?.Updated
        || servizio?.updated
        || servizio?.modificated
        || servizio?.Modificated
        || servizio?.modified
        || ''
    );
}

function escapeHtmlAudit(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** Aggiorna le etichette Creato da / Modificato da nell'header (+ data/ora). */
export function aggiornaEtichetteAudit(prefix, servizio) {
    const creatoEl = document.getElementById(`${prefix}-audit-creato`);
    const modEl = document.getElementById(`${prefix}-audit-modificato`);
    // soloUsernameAccount: se CreatoDa è una vecchia data Access, restituisce ''
    const creato = soloUsernameAccount(servizio?.creato_da);
    const modificato = soloUsernameAccount(servizio?.modificato_da);
    const quandoCreato = timestampCreazioneServizio(servizio);
    const quandoModificato = timestampModificaServizio(servizio);

    if (creatoEl) {
        if (creato) {
            creatoEl.innerHTML = `
                <span class="mod-audit-chi">Creato da "${escapeHtmlAudit(creato)}"</span>
                ${quandoCreato ? `<span class="mod-audit-quando">${escapeHtmlAudit(quandoCreato)}</span>` : ''}
            `.trim();
            creatoEl.title = quandoCreato ? `Creato da ${creato} — ${quandoCreato}` : `Creato da ${creato}`;
        } else if (quandoCreato) {
            creatoEl.innerHTML = `
                <span class="mod-audit-chi">Creato da —</span>
                <span class="mod-audit-quando">${escapeHtmlAudit(quandoCreato)}</span>
            `.trim();
            creatoEl.title = quandoCreato;
        } else {
            creatoEl.textContent = 'Creato da —';
            creatoEl.title = '';
        }
    }
    if (modEl) {
        if (modificato) {
            modEl.innerHTML = `
                <span class="mod-audit-chi">Modificato da "${escapeHtmlAudit(modificato)}"</span>
                ${quandoModificato ? `<span class="mod-audit-quando">${escapeHtmlAudit(quandoModificato)}</span>` : ''}
            `.trim();
            modEl.title = quandoModificato
                ? `Modificato da ${modificato} — ${quandoModificato}`
                : `Modificato da ${modificato}`;
        } else if (quandoModificato) {
            modEl.innerHTML = `
                <span class="mod-audit-chi">Modificato da —</span>
                <span class="mod-audit-quando">${escapeHtmlAudit(quandoModificato)}</span>
            `.trim();
            modEl.title = quandoModificato;
        } else {
            modEl.textContent = 'Modificato da —';
            modEl.title = '';
        }
    }
}

export function initModificaServizio(options = {}) {
    getInvokeFn = options.getInvoke || (() => null);
    isTauriEnv = options.isTauriEnv || (() => false);
    onSaveSuccess = options.onSaveSuccess || (async () => {});
    onDeleteSuccess = options.onDeleteSuccess || options.onSaveSuccess || (async () => {});
    getTipiPagamentoExtra = options.getTipiPagamentoExtra || (() => []);
    trovaServizioLocal = options.trovaServizioLocal || (() => null);
    ensureCalcolaTariffaMarkup();
}

function normalizzaNumero(numStrOrNum) {
    if (numStrOrNum === null || numStrOrNum === undefined) return '';
    if (typeof numStrOrNum === 'number') numStrOrNum = numStrOrNum.toString();
    if (typeof numStrOrNum !== 'string') return '';
    const trimmed = numStrOrNum.trim();
    if (!trimmed) return '';
    if (trimmed.endsWith('.0')) return trimmed.slice(0, -2);
    if (trimmed.includes('.')) {
        const num = parseFloat(trimmed);
        if (!Number.isNaN(num) && num % 1 === 0) return num.toString();
    }
    return trimmed;
}

function costruisciStringaMezzo(servizio) {
    return testoMezzoServizio(servizio, allAutomezzi);
}

function getStatiServizioOptions() {
    return allStatiServizio.length ? [...allStatiServizio] : [];
}

function getRichiedentiOptions(valoreCorrente = '') {
    const opts = [{ value: '', label: '— Seleziona —' }];
    allRichiedenti.forEach((r) => {
        const v = String(r || '').trim();
        if (v && !opts.some((o) => String(typeof o === 'object' ? o.value : o).toUpperCase() === v.toUpperCase())) {
            opts.push(v);
        }
    });
    const corrente = String(valoreCorrente || '').trim();
    if (corrente && !opts.some((o) => String(typeof o === 'object' ? o.value : o).toUpperCase() === corrente.toUpperCase())) {
        opts.push(corrente);
    }
    return opts;
}

function getTipiPagamentoOptions(valoreCorrente = '', tipiExtra = null) {
    const opts = [{ value: '', label: '— Nessuno —' }];
    const aggiungi = (lista) => {
        (lista || []).forEach((t) => {
            const v = String(t || '').trim();
            if (v && !opts.some((o) => String(typeof o === 'object' ? o.value : o).toUpperCase() === v.toUpperCase())) {
                opts.push(v);
            }
        });
    };
    aggiungi(allTipiPagamento);
    aggiungi(tipiExtra ?? getTipiPagamentoExtra());
    const corrente = String(valoreCorrente || '').trim();
    if (corrente && !opts.some((o) => String(typeof o === 'object' ? o.value : o).toUpperCase() === corrente.toUpperCase())) {
        opts.push(corrente);
    }
    return opts;
}

/** Stato selezionato solo se presente nella lookup Supabase */
function resolveStatoServizioSelezionato(valoreCorrente) {
    const opzioni = getStatiServizioOptions();
    const corrente = String(valoreCorrente || '').trim();
    if (!corrente || !opzioni.length) return opzioni[0] || '';
    const match = opzioni.find(s => s.toUpperCase() === corrente.toUpperCase());
    return match || opzioni[0] || '';
}

function trovaAutomezzoModifica(idSalvato) {
    return trovaAutomezzo(allAutomezzi, idSalvato);
}

function risolviDotazioneDaMezzo(nrMezzo) {
    return (trovaAutomezzoModifica(nrMezzo)?.dotazione || '').trim();
}

function parseDataScadenzaMezzo(dateStr) {
    if (!dateStr || !String(dateStr).trim()) return null;
    const s = String(dateStr).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const [year, month, day] = s.slice(0, 10).split('-').map(v => parseInt(v, 10));
        const date = new Date(year, month - 1, day);
        if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) {
            return date;
        }
        return null;
    }
    const parts = s.split('/');
    if (parts.length !== 3) return null;
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    const year = parseInt(parts[2], 10);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
        return null;
    }
    return date;
}

function classeStatoScadenza(dateStr) {
    const scadenza = parseDataScadenzaMezzo(dateStr);
    if (!scadenza) return '';
    const oggi = new Date();
    oggi.setHours(0, 0, 0, 0);
    scadenza.setHours(0, 0, 0, 0);
    if (scadenza < oggi) return 'mod-scadenza-scaduta';
    const diffGiorni = (scadenza - oggi) / (1000 * 60 * 60 * 24);
    if (diffGiorni < 60) return 'mod-scadenza-prossima';
    return '';
}

function valoreScadenzaDisplay(valueIso) {
    if (!valueIso) return '';
    return dataIsoToItaliana(valorePerInputData(valueIso));
}

function creaInputScadenzaModifica(id, label, valueIso, fieldClass = '') {
    const display = valoreScadenzaDisplay(valueIso);
    const statoClasse = classeStatoScadenza(valueIso || display);
    return `<div class="ns-field mod-field-scadenza ${fieldClass}${statoClasse ? ` ${statoClasse}` : ''}">
        <label for="${id}">${escapeHtmlModifica(label)}</label>
        <input type="text" id="${id}" class="ns-input mod-input-scadenza" value="${escapeHtmlModifica(display)}" readonly tabindex="-1">
    </div>`;
}

function applicaStileScadenzaCampo(id, valueIso) {
    const input = document.getElementById(id);
    if (!input) return;
    const field = input.closest('.mod-field-scadenza');
    if (!field) return;
    field.classList.remove('mod-scadenza-prossima', 'mod-scadenza-scaduta');
    input.value = valoreScadenzaDisplay(valueIso);
    const classe = classeStatoScadenza(valueIso || input.value);
    if (classe) field.classList.add(classe);
}

function aggiornaDettagliMezzoModifica() {
    const mezzoEl = document.getElementById('mod-mezzo');
    const automezzo = trovaAutomezzoModifica(mezzoEl?.value || '');

    const dotazioneEl = document.getElementById('mod-dotazione');
    if (dotazioneEl) dotazioneEl.value = (automezzo?.dotazione || '').trim();

    applicaStileScadenzaCampo('mod-scadenza-ztl', automezzo?.scadenza_ztl || '');
    applicaStileScadenzaCampo('mod-scadenza-assicurazione', automezzo?.scadenza_assicurazione || '');
    applicaStileScadenzaCampo('mod-scadenza-revisione', automezzo?.scadenza_revisione || '');

    const noteEl = document.getElementById('mod-note-mezzo');
    if (noteEl) noteEl.value = automezzo?.note_mezzo || '';
}

function escapeHtmlMezzoOccupato(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function chiudiModaleMezzoOccupatoModifica() {
    const overlay = document.getElementById('mod-dialog-mezzo-occupato');
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
}

function mostraModaleMezzoOccupatoModifica(lista, mezzo, dataIso) {
    const overlay = document.getElementById('mod-dialog-mezzo-occupato');
    const sottotitolo = document.getElementById('mod-dialog-mezzo-occupato-sottotitolo');
    const tbody = document.getElementById('mod-dialog-mezzo-occupato-body');
    const btnChiudi = document.getElementById('mod-dialog-mezzo-occupato-chiudi');
    if (!overlay || !tbody) return;

    const dataIt = dataIsoToItaliana(dataIso) || dataIso;
    if (sottotitolo) {
        sottotitolo.textContent =
            `Il mezzo ${mezzo || ''} è già usato in questi servizi del ${dataIt}:`;
    }

    tbody.innerHTML = lista.map((s) => {
        const ora = escapeHtmlMezzoOccupato(s.ora || '—');
        const operatore = escapeHtmlMezzoOccupato(s.operatore || '—');
        const trasportato = escapeHtmlMezzoOccupato(s.trasportato || '—');
        const comuneDest = escapeHtmlMezzoOccupato(s.comune_destinazione || '—');
        const luogoDest = escapeHtmlMezzoOccupato(s.luogo_destinazione || '—');
        return `<tr>
            <td>${ora}</td>
            <td>${operatore}</td>
            <td>${trasportato}</td>
            <td>${comuneDest}</td>
            <td>${luogoDest}</td>
        </tr>`;
    }).join('');

    overlay.hidden = false;
    overlay.setAttribute('aria-hidden', 'false');
    btnChiudi?.focus();
}

function idServizioDaEscludere(idPrefix) {
    const raw =
        document.getElementById(`${idPrefix}-id`)?.value ||
        servizioInModifica?.id ||
        '';
    const n = parseInt(String(raw).trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
}

async function controllaMezzoGiaUsatoNellaDataModifica(idPrefix = 'mod') {
    if (solaLetturaAttiva) return;

    const mezzo = getValoreModifica(`${idPrefix}-mezzo`);
    const dataPrelievo = getValoreModifica(`${idPrefix}-data-prelievo`);
    if (!mezzo || !dataPrelievo) return;
    if (!isTauriEnv()) return;

    const invoke = getInvokeFn();
    if (typeof invoke !== 'function') return;

    try {
        const lista = await invoke('get_servizi_mezzo_nella_data', {
            mezzo,
            dataPrelievo,
            escludiIdServizio: idServizioDaEscludere(idPrefix)
        });
        if (Array.isArray(lista) && lista.length > 0) {
            mostraModaleMezzoOccupatoModifica(lista, mezzo, dataPrelievo);
        }
    } catch (err) {
        console.warn('Controllo mezzo già usato (modifica):', err);
    }
}

export function mostraAvvisoModifica(messaggio) {
    return new Promise((resolve) => {
        const overlay = document.getElementById('mod-dialog-avviso');
        const msgEl = document.getElementById('mod-dialog-avviso-messaggio');
        const btnOk = document.getElementById('mod-dialog-avviso-ok');

        if (!overlay || !msgEl || !btnOk) {
            console.warn('Modifica servizio:', messaggio);
            resolve();
            return;
        }

        msgEl.textContent = messaggio;
        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');

        const chiudi = () => {
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            btnOk.removeEventListener('click', onOk);
            resolve();
        };

        const onOk = (event) => {
            event.preventDefault();
            event.stopPropagation();
            chiudi();
        };

        btnOk.addEventListener('click', onOk);
    });
}

function valoreDisplayDuplica(val, maxLen = 50) {
    const s = String(val ?? '').trim();
    if (!s) return '—';
    if (s.length <= maxLen) return s;
    return `${s.slice(0, maxLen - 1)}…`;
}

function getOpzioniDuplicazioneConfig() {
    const s = servizioInModifica || {};
    return [
        { key: 'mantieniOraPartenza', label: 'Ora di partenza', valore: valoreDisplayDuplica(s.ora_inizio) },
        { key: 'mantieniOperatore', label: 'Operatore', valore: valoreDisplayDuplica(s.operatore) },
        {
            key: 'mantieniMezzo',
            label: 'Mezzo',
            valore: valoreDisplayDuplica(costruisciStringaMezzo(s) || s.mezzo || s.mezzo_usato)
        },
        { key: 'mantieniMotivazione', label: 'Motivazione', valore: valoreDisplayDuplica(s.motivazione, 60) },
        { key: 'mantieniNotePartenza', label: 'Note partenza', valore: valoreDisplayDuplica(s.note_prelievo, 60) },
        { key: 'mantieniNoteArrivo', label: 'Note arrivo', valore: valoreDisplayDuplica(s.note_arrivo, 60) },
        { key: 'mantieniStatoIncasso', label: 'Stato incasso', valore: valoreDisplayDuplica(s.stato_incasso) },
        { key: 'mantieniTipoPagamento', label: 'Tipo donazione', valore: valoreDisplayDuplica(s.tipo_pagamento) },
        { key: 'mantieniDonazione', label: 'Donazione', valore: valoreDisplayDuplica(s.pagamento) }
    ];
}

function chiediOpzioniDuplicazione() {
    return new Promise((resolve) => {
        const overlay = document.getElementById('mod-dialog-duplica');
        const btnProcedi = document.getElementById('mod-dialog-duplica-procedi');
        const btnAnnulla = document.getElementById('mod-dialog-duplica-annulla');
        const container = document.getElementById('mod-duplica-opzioni');
        const opzioniConfig = getOpzioniDuplicazioneConfig();

        if (!overlay || !btnProcedi || !btnAnnulla || !container) {
            const fallback = {};
            opzioniConfig.forEach((o) => { fallback[o.key] = false; });
            resolve(fallback);
            return;
        }

        container.innerHTML = opzioniConfig.map((o, i) => `
            <label class="mod-duplica-check">
                <input type="checkbox" id="dup-opt-${i}" data-dup-key="${o.key}">
                <span>${escapeHtmlModifica(o.label)} <span class="mod-duplica-valore">(${escapeHtmlModifica(o.valore)})</span></span>
            </label>
        `).join('');

        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');

        const chiudi = (opzioni) => {
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            btnProcedi.removeEventListener('click', onProcedi);
            btnAnnulla.removeEventListener('click', onAnnulla);
            resolve(opzioni);
        };

        const onProcedi = (event) => {
            event.preventDefault();
            event.stopPropagation();
            const opzioni = {};
            opzioniConfig.forEach((o, i) => {
                const el = document.getElementById(`dup-opt-${i}`);
                opzioni[o.key] = Boolean(el?.checked);
            });
            chiudi(opzioni);
        };

        const onAnnulla = (event) => {
            event.preventDefault();
            event.stopPropagation();
            chiudi(null);
        };

        btnProcedi.addEventListener('click', onProcedi);
        btnAnnulla.addEventListener('click', onAnnulla);
    });
}

function chiediConfermaEliminaModifica() {
    return new Promise((resolve) => {
        const overlay = document.getElementById('mod-dialog-elimina');
        const btnSi = document.getElementById('mod-dialog-elimina-si');
        const btnNo = document.getElementById('mod-dialog-elimina-no');

        if (!overlay || !btnSi || !btnNo) {
            resolve(window.confirm('Vuoi veramente eliminare questo servizio?'));
            return;
        }

        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');

        const chiudi = (risposta) => {
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            btnSi.removeEventListener('click', onSi);
            btnNo.removeEventListener('click', onNo);
            resolve(risposta);
        };

        const onSi = (event) => {
            event.preventDefault();
            event.stopPropagation();
            chiudi(true);
        };

        const onNo = (event) => {
            event.preventDefault();
            event.stopPropagation();
            chiudi(false);
        };

        btnSi.addEventListener('click', onSi);
        btnNo.addEventListener('click', onNo);
    });
}

function escapeHtmlModifica(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function mostraErroreModifica(messaggio, chiudi = false) {
    const body = document.getElementById('modal-modifica-body');
    const modal = document.getElementById('modal-modifica');
    const testo = escapeHtmlModifica(String(messaggio || 'Errore sconosciuto'));

    if (body && modal) {
        body.innerHTML = `<p class="modifica-errore">${testo}</p>`;
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }

    console.error('Modifica servizio:', messaggio);

    if (chiudi) {
        setTimeout(() => chiudiModalModifica(), 4000);
    }
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function dataItalianaToIso(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return '';
    const parts = dateStr.trim().split('/');
    if (parts.length !== 3) return '';
    const [day, month, year] = parts;
    if (!day || !month || !year) return '';
    return `${year}-${pad2(parseInt(month, 10))}-${pad2(parseInt(day, 10))}`;
}

function dataIsoToItaliana(isoStr) {
    if (!isoStr || typeof isoStr !== 'string') return '';
    const trimmed = isoStr.trim();
    if (trimmed.includes('/')) return trimmed;
    const parts = trimmed.split('-');
    if (parts.length !== 3) return trimmed;
    const [year, month, day] = parts;
    return `${pad2(parseInt(day, 10))}/${pad2(parseInt(month, 10))}/${year}`;
}

function valorePerInputData(val) {
    if (!val) return '';
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    return dataItalianaToIso(s);
}

function valorePerInputOra(val) {
    if (!val) return '';
    const s = String(val).trim();
    const parts = s.split(':');
    if (parts.length >= 2) return `${pad2(parseInt(parts[0], 10))}:${pad2(parseInt(parts[1], 10))}`;
    return s;
}

function valoreDaInputData(val) {
    if (!val) return '';
    return dataIsoToItaliana(val);
}

function creaSelectNs(id, label, value, options, fieldClass = '', extraHtml = '') {
    const opts = options.map(opt => {
        const val = typeof opt === 'object' ? opt.value : opt;
        const text = typeof opt === 'object' ? opt.label : opt;
        const selected = String(val) === String(value || '') ? ' selected' : '';
        return `<option value="${escapeHtmlModifica(val)}"${selected}>${escapeHtmlModifica(text)}</option>`;
    }).join('');
    return `<div class="ns-field ${fieldClass}">
        <label for="${id}">${escapeHtmlModifica(label)}</label>
        <select id="${id}" class="ns-input">${opts}</select>
        ${extraHtml || ''}
    </div>`;
}

/** Etichetta "Cumulativo n. X" se il servizio è in un pagamento cumulativo. */
function htmlEtichettaCumulativo(servizio) {
    const info = infoPagamentoCumulativo(servizio);
    if (!info) return '';
    const n = Number(info.numero || 0);
    const testo = Number.isFinite(n) && n > 0 ? `Cumulativo n. ${Math.trunc(n)}` : 'Cumulativo';
    return `<span class="ns-pcum-etichetta" title="Pagamento cumulativo">${escapeHtmlModifica(testo)}</span>`;
}

/** STATO INCASSO + eventuale etichetta cumulativo sulla stessa riga dell'etichetta. */
function creaSelectStatoIncassoNs(id, value, servizio) {
    const opts = ['DA INCASSARE', 'INCASSATO', 'GRATIS', 'ANNULLATO'].map((opt) => {
        const selected = String(opt) === String(value || '') ? ' selected' : '';
        return `<option value="${escapeHtmlModifica(opt)}"${selected}>${escapeHtmlModifica(opt)}</option>`;
    }).join('');
    const badge = htmlEtichettaCumulativo(servizio);
    return `<div class="ns-field ns-field-stato-incasso">
        <div class="ns-label-con-pcum">
            <label for="${id}">STATO INCASSO</label>
            ${badge}
        </div>
        <select id="${id}" class="ns-input">${opts}</select>
    </div>`;
}

/** Select TIPO SERVIZIO con pulsanti rapidi STANDARD / SOLLEVATORE. */
function creaSelectTipoServizioNs(idPrefix, value) {
    const id = `${idPrefix}-tipo-servizio`;
    const valore = String(value || '').trim().toUpperCase();
    const opts = ['', 'STANDARD', 'SOLLEVATORE'].map((opt) => {
        const selected = opt === valore || (opt === '' && !valore) ? ' selected' : '';
        const text = opt === '' ? '— Seleziona —' : opt;
        return `<option value="${escapeHtmlModifica(opt)}"${selected}>${escapeHtmlModifica(text)}</option>`;
    }).join('');
    const attivoStd = valore === 'STANDARD' ? ' ns-btn-tipo-attivo' : '';
    const attivoSol = valore === 'SOLLEVATORE' ? ' ns-btn-tipo-attivo' : '';
    return `<div class="ns-field">
        <div class="ns-label-con-azione">
            <label for="${id}">TIPO SERVIZIO</label>
            <div class="ns-tipo-servizio-azioni" role="group" aria-label="Scelta rapida tipo servizio">
                <button type="button" class="ns-btn-tipo-servizio${attivoStd}" id="${idPrefix}-btn-tipo-standard"
                    data-tipo="STANDARD" data-serv-tipo="${idPrefix}" title="Imposta tipo STANDARD">STANDARD</button>
                <button type="button" class="ns-btn-tipo-servizio${attivoSol}" id="${idPrefix}-btn-tipo-sollevatore"
                    data-tipo="SOLLEVATORE" data-serv-tipo="${idPrefix}" title="Imposta tipo SOLLEVATORE">SOLLEVATORE</button>
            </div>
        </div>
        <select id="${id}" class="ns-input">${opts}</select>
    </div>`;
}

function creaInputNs(id, label, value, fieldClass = '', { type = 'text', readonly = false, inputMode = '' } = {}) {
    const inputModeAttr = inputMode ? ` inputmode="${inputMode}"` : '';
    return `<div class="ns-field ${fieldClass}">
        <label for="${id}">${escapeHtmlModifica(label)}</label>
        <input type="${type}" id="${id}" class="ns-input${type === 'date' ? ' ns-input-data' : ''}" value="${escapeHtmlModifica(value)}"${readonly ? ' readonly tabindex="-1"' : ''}${inputModeAttr}>
    </div>`;
}

function creaTextareaNs(id, label, value, fieldClass = '', rows = 2, { readonly = false, textareaClass = '' } = {}) {
    const readonlyAttr = readonly ? ' readonly tabindex="-1"' : '';
    const extraClass = textareaClass ? ` ${textareaClass}` : '';
    return `<div class="ns-field ${fieldClass}">
        <label for="${id}">${escapeHtmlModifica(label)}</label>
        <textarea id="${id}" class="ns-input ns-textarea${extraClass}" rows="${rows}"${readonlyAttr}>${escapeHtmlModifica(value)}</textarea>
    </div>`;
}

export async function ensureDatiFormServizioCaricati() {
    if (!allOperatori.length || !allAutomezzi.length || !allRichiedenti.length || !allTipiPagamento.length) {
        await caricaDatiModificaServizio();
    }
    await ensureTariffeDonazione(getInvokeFn());
}

function costruisciFormModifica(servizio) {
    return costruisciFormServizio(servizio, { idPrefix: 'mod', chiusuraPrima: false });
}

export function costruisciFormServizio(
    servizio,
    { idPrefix = 'mod', chiusuraPrima = false, tipiPagamentoExtra = null, mostraArchivia = true, pagamentoSecondo = false } = {}
) {
    const p = idPrefix;
    const numeroRicevutaVisibile = numeroRicevutaDaServizio(servizio);
    if (numeroRicevutaVisibile) {
        servizio.numero_ricevuta = numeroRicevutaVisibile;
    }
    const tipiPagamentoOpts = getTipiPagamentoOptions(servizio.tipo_pagamento, tipiPagamentoExtra);

    const operatoriOpts = [{ value: '', label: '— Seleziona operatore —' }].concat(
        allOperatori.map(op => ({
            value: op.nominativo || '',
            label: op.nominativo || ''
        }))
    );
    if (servizio.operatore && !operatoriOpts.some(o => o.value === servizio.operatore)) {
        operatoriOpts.push({ value: servizio.operatore, label: servizio.operatore });
    }

    const accompagnatoreCorrente = String(servizio.operatore_2 || servizio.accompagnatore || '').trim();
    const accompagnatoriOpts = [{ value: '', label: '— Seleziona accompagnatore —' }].concat(
        allAccompagnatori.map((acc) => ({
            value: acc.nominativo || '',
            label: acc.nominativo || ''
        }))
    );
    if (accompagnatoreCorrente && !accompagnatoriOpts.some((o) => o.value === accompagnatoreCorrente)) {
        accompagnatoriOpts.push({ value: accompagnatoreCorrente, label: accompagnatoreCorrente });
    }

    const mezziOpts = [{ value: '', label: '— Nessuno —' }].concat(
        allAutomezzi
            .map(m => {
                const id = idMezzo(m);
                if (!id) return null;
                return { value: id, label: etichettaMezzo(m, { conColore: false }) };
            })
            .filter(Boolean)
    );
    const mezzoCorrente = normalizzaNumero(servizio.mezzo || '');
    if (mezzoCorrente && !mezziOpts.some(o => o.value === mezzoCorrente)) {
        const etichettaCorrente = etichettaMezzo(trovaAutomezzoModifica(mezzoCorrente), { conColore: false });
        const etichettaSalvata = mezzoSchedaSalvato(servizio)?.etichetta || '';
        mezziOpts.push({ value: mezzoCorrente, label: etichettaCorrente || etichettaSalvata || mezzoCorrente });
    }

    const archiviaVal = String(servizio.archivia || '').toLowerCase();
    const archiviaSi = ['true', 'si', 'sì', '1', 'yes'].includes(archiviaVal);
    const automezzoCorrente = trovaAutomezzoModifica(mezzoCorrente);

    const { tratta: trattaDaNote, notePulite: noteDopoTratta } = parseTrattaDaNote(servizio.note_fine_servizio);
    const { tariffa: tariffaDaNote, notePulite } = parseTariffaDaNote(noteDopoTratta);
    const trattaSalvata = normalizzaPayloadTratta(servizio.tratta_fuori_asti)
        || trattaDaNote;
    const noteFineDisplay = notePulite;

    const sezioneChiusura = (num) => {
        const notaClass = mostraArchivia ? 'mod-chiusura-nota' : 'mod-chiusura-nota mod-chiusura-nota-full';
        const noteRows = mostraArchivia ? 3 : 5;
        const archiviaField = mostraArchivia
            ? creaSelectNs(`${p}-archivia`, 'ARCHIVIA', archiviaSi ? 'SI' : 'NO', ['NO', 'SI'], 'mod-chiusura-archivia')
            : '';
        return `
            <section class="ns-section ns-section-chiusura${chiusuraPrima ? ' ns-section-chiusura-prima' : ''}">
                <h2 class="ns-section-title">${num}. Dati di chiusura del servizio</h2>
                <div class="ns-grid mod-chiusura-grid">
                    ${creaInputNs(`${p}-km-uscita`, 'KM USCITA', servizio.km_uscita || '', 'mod-field-km-uscita', { inputMode: 'decimal' })}
                    ${creaInputNs(`${p}-km-rientro`, 'KM RIENTRO', servizio.km_rientro || '', 'mod-field-km-rientro', { inputMode: 'decimal' })}
                    ${creaInputNs(`${p}-km`, 'KM', servizio.km || '', 'mod-field-km', { inputMode: 'decimal' })}
                    ${creaInputNs(`${p}-tempo`, 'TEMPO', valorePerInputOra(servizio.tempo), 'mod-field-tempo', { type: 'time' })}
                    ${creaTextareaNs(`${p}-note-fine-servizio`, 'NOTE FINE SERVIZIO', noteFineDisplay, notaClass, noteRows)}
                    ${archiviaField}
                </div>
            </section>`;
    };

    const sezioneTrasportato = (num) => `
            <section class="ns-section ns-section-trasportato">
                <h2 class="ns-section-title">${num}. Trasportato</h2>
                <div class="ns-row-selezione">
                    ${creaInputNs(`${p}-idsocio`, 'IDSOCIO', servizio.idsocio, 'ns-field-idsocio', { readonly: true })}
                    ${creaInputNs(`${p}-socio-trasportato`, 'TRASPORTATO', servizio.socio_trasportato, 'ns-field-trasportato')}
                </div>
            </section>`;

    const sezionePrelievo = (num) => `
            <section class="ns-section">
                <h2 class="ns-section-title">${num}. Dati prelievo</h2>
                <div class="ns-grid ns-grid-prelievo">
                    ${creaInputNs(`${p}-data-prelievo`, 'DATA PRELIEVO', valorePerInputData(servizio.data_prelievo), 'ns-field-data-prelievo', { type: 'date' })}
                    ${creaInputNs(`${p}-ora-inizio`, 'ORA SOTTO CASA', valorePerInputOra(servizio.ora_inizio), 'ns-field-ora-prelievo', { type: 'time' })}
                    ${creaInputNs(`${p}-comune-prelievo`, 'COMUNE DI PRELIEVO', servizio.comune_prelievo, 'ns-field-comune-prelievo')}
                    ${creaInputNs(`${p}-luogo-prelievo`, 'LUOGO DI PRELIEVO', servizio.luogo_prelievo, 'ns-field-luogo-prelievo')}
                    ${creaTextareaNs(`${p}-note-prelievo`, 'NOTE PRELIEVO', servizio.note_prelievo, 'ns-field-note-prelievo', 2)}
                </div>
            </section>`;

    const sezioneDestinazione = (num) => `
            <section class="ns-section">
                <h2 class="ns-section-title">${num}. Dati destinazione</h2>
                <div class="ns-grid ns-grid-destinazione">
                    ${creaInputNs(`${p}-ora-arrivo`, 'DATA DESTINAZIONE', valorePerInputData(servizio.ora_arrivo), 'ns-field-data-destinazione', { type: 'date' })}
                    ${creaInputNs(`${p}-comune-destinazione`, 'COMUNE DI DESTINAZIONE', servizio.comune_destinazione, 'ns-field-comune-destinazione')}
                    ${creaInputNs(`${p}-luogo-destinazione`, 'LUOGO DI DESTINAZIONE', servizio.luogo_destinazione, 'ns-field-luogo-destinazione')}
                    ${creaTextareaNs(`${p}-note-arrivo`, 'NOTE ARRIVO', servizio.note_arrivo, 'ns-field-note-arrivo', 2)}
                </div>
            </section>`;

    const sezioneServizio = (num) => `
            <section class="ns-section">
                <h2 class="ns-section-title">${num}. Dati servizio</h2>
                <div class="ns-grid">
                    ${creaSelectNs(`${p}-richiedente`, 'RICHIEDENTE', servizio.richiedente, getRichiedentiOptions(servizio.richiedente))}
                    ${creaSelectTipoServizioNs(p, servizio.tipo_servizio)}
                    ${creaSelectNs(`${p}-carrozzina`, 'CARROZZINA', servizio.carrozzina, ['', 'AUSER', 'SOCIO'])}
                    ${creaSelectNs(`${p}-stato-servizio`, 'STATO DEL SERVIZIO', resolveStatoServizioSelezionato(servizio.stato_servizio), getStatiServizioOptions())}
                    ${creaInputNs(`${p}-motivazione`, 'MOTIVAZIONE DEL SERVIZIO', servizio.motivazione, 'span-4')}
                </div>
            </section>`;

    const sezioneOperatore = (num) => `
            <section class="ns-section">
                <div class="ns-section-header ns-section-header-operatore">
                    <h2 class="ns-section-title">${num}. Operatore e mezzo</h2>
                    <div class="ns-km-operatore-hint-wrap">
                        <p class="ns-km-operatore-hint" id="${p}-operatore-km-hint" hidden></p>
                    </div>
                </div>
                <div class="ns-grid ns-grid-operatore-mezzo">
                    ${creaSelectNs(`${p}-operatore`, 'OPERATORE', servizio.operatore, operatoriOpts, 'ns-field-operatore')}
                    ${creaSelectNs(`${p}-mezzo`, 'MEZZO USATO', mezzoCorrente, mezziOpts, 'ns-field-mezzo')}
                    ${creaInputNs(`${p}-dotazione`, 'DOTAZIONE', risolviDotazioneDaMezzo(mezzoCorrente), 'ns-field-dotazioni', { readonly: true })}
                    ${creaInputScadenzaModifica(`${p}-scadenza-ztl`, 'SCADENZA ZTL', automezzoCorrente?.scadenza_ztl || '', 'mod-field-scadenza-ztl')}
                    ${creaInputScadenzaModifica(`${p}-scadenza-assicurazione`, 'SCADENZA ASSICURAZIONE', automezzoCorrente?.scadenza_assicurazione || '', 'mod-field-scadenza-assic')}
                    ${creaInputScadenzaModifica(`${p}-scadenza-revisione`, 'SCADENZA REVISIONE', automezzoCorrente?.scadenza_revisione || '', 'mod-field-scadenza-revisione')}
                    ${creaSelectNs(`${p}-accompagnatore`, 'ACCOMPAGNATORE', accompagnatoreCorrente, accompagnatoriOpts, 'ns-field-accompagnatore')}
                    ${creaTextareaNs(`${p}-note-mezzo`, 'NOTE MEZZO', automezzoCorrente?.note_mezzo || '', 'mod-field-note-mezzo ns-field-note-mezzo-compact ns-field-note-mezzo-span', 1, { readonly: true, textareaClass: 'ns-textarea-note-mezzo-riga' })}
                </div>
            </section>`;

    const idPrincipaleSerie = idPrincipaleDaServizioAggiuntivo(servizio);
    const sezionePagamento = (num) => `
            <section class="ns-section ns-section-pagamento${isServizioSerieAggiuntivo(servizio) ? ' mod-pagamento-serie-bloccato' : ''}">
                ${isServizioSerieAggiuntivo(servizio)
                    ? `<div class="mod-pagamento-serie-hint-wrap">
                    <p class="mod-pagamento-serie-hint">Donazione, numero e data ricevuta sono di questo servizio. Stato incasso e data incasso si modificano sul servizio principale.</p>
                    ${idPrincipaleSerie
                        ? `<button type="button" class="ns-btn-apri-principale-serie" data-id-principale="${idPrincipaleSerie}">APRI SERVIZIO PRINCIPALE n. ${idPrincipaleSerie}</button>`
                        : ''}
                </div>`
                    : ''}
                <div class="ns-pagamento-layout">
                    <h2 class="ns-section-title ns-pagamento-title">${num}. Pagamento e incasso</h2>
                    <div class="ns-pagamento-quick-btns" aria-label="Importi rapidi donazione">
                        <button type="button" class="ns-btn-importo" data-serv-importo="${p}" data-importo="GRATIS" title="Servizio Gratis">NO</button>
                        <button type="button" class="ns-btn-importo" data-serv-importo="${p}" data-importo="tariffa1">${escapeHtmlModifica(testoPulsanteTariffa(getTariffeDonazione().tariffa1))}</button>
                        <button type="button" class="ns-btn-importo" data-serv-importo="${p}" data-importo="tariffa2">${escapeHtmlModifica(testoPulsanteTariffa(getTariffeDonazione().tariffa2))}</button>
                        <button type="button" class="ns-btn-importo" data-serv-importo="${p}" data-importo="LIBERO" title="Donazione Libera">???</button>
                    </div>
                    <div class="ns-pagamento-azioni-destra">
                        <button type="button" class="ns-btn-calcola-tariffa" id="${p}-btn-calcola-tariffa">CALCOLA TARIFFA</button>
                        <button type="button" class="ns-btn-tratta-fuori-asti" id="${p}-btn-tratta-fuori-asti">TRATTA FUORI ASTI</button>
                    </div>
                    <div class="ns-grid ns-grid-pagamento">
                        ${creaSelectStatoIncassoNs(`${p}-stato-incasso`, servizio.stato_incasso, servizio)}
                        ${creaSelectNs(`${p}-tipo-pagamento`, 'TIPO DONAZIONE', servizio.tipo_pagamento, tipiPagamentoOpts, 'ns-field-tipo-pagamento')}
                        ${creaInputNs(`${p}-pagamento`, 'DONAZIONE / PAGAMENTO', servizio.pagamento, 'ns-field-donazione')}
                        ${creaInputNs(`${p}-numero-ricevuta`, 'NUMERO RICEVUTA', servizio.numero_ricevuta || '', 'ns-field-numero-ricevuta')}
                        ${creaInputNs(`${p}-data-ricevuta`, 'DATA RICEVUTA', valorePerInputData(servizio.data_ricevuta), 'ns-field-data-ricevuta', { type: 'date' })}
                        ${creaInputNs(`${p}-data-bonifico`, 'DATA INCASSO', valorePerInputData(servizio.data_bonifico), 'ns-field-data-bonifico', { type: 'date' })}
                    </div>
                    ${htmlBloccoRiepilogoTratta(trattaSalvata, { hiddenId: `${p}-tratta-fuori-asti` })}
                    ${htmlBloccoRiepilogoTariffa(tariffaDaNote, { hiddenId: `${p}-tariffa-calcolata` })}
                </div>
            </section>`;

    const ordineSezioni = chiusuraPrima && pagamentoSecondo
        ? [sezioneChiusura, sezionePagamento, sezioneTrasportato, sezionePrelievo, sezioneDestinazione, sezioneServizio, sezioneOperatore]
        : chiusuraPrima
        ? [sezioneChiusura, sezioneTrasportato, sezionePrelievo, sezioneDestinazione, sezioneServizio, sezioneOperatore, sezionePagamento]
        : [sezioneTrasportato, sezionePrelievo, sezioneDestinazione, sezioneServizio, sezioneOperatore, sezionePagamento, sezioneChiusura];

    const sezioniHtml = ordineSezioni.map((build, index) => build(index + 1)).join('');

    return `
        <form class="ns-form modifica-servizio-form" id="form-${p}-servizio" novalidate>
            <input type="hidden" id="${p}-id" value="${escapeHtmlModifica(servizio.id)}">
            ${sezioniHtml}
        </form>
    `;
}

function formatEuroItalianoModifica(valore) {
    const pulito = String(valore || '')
        .replace(/€/g, '')
        .replace(/\s/g, '')
        .replace(/\./g, '')
        .replace(',', '.');
    const numero = parseFloat(pulito);
    const sicuro = Number.isNaN(numero) ? 0 : numero;
    const parti = sicuro.toFixed(2).split('.');
    parti[0] = parti[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${parti[0]},${parti[1]} €`;
}

function parseNumeroKmModifica(val) {
    const s = String(val || '').trim().replace(',', '.');
    if (!s) return null;
    const n = parseFloat(s);
    return Number.isNaN(n) ? null : n;
}

function formattaKmCalcolatoModifica(n) {
    if (!Number.isFinite(n)) return '';
    return String(Number.isInteger(n) ? n : Math.round(n * 100) / 100);
}

function aggiornaKmCalcolatoServizio(idPrefix) {
    const uscitaEl = document.getElementById(`${idPrefix}-km-uscita`);
    const rientroEl = document.getElementById(`${idPrefix}-km-rientro`);
    const kmEl = document.getElementById(`${idPrefix}-km`);
    if (!uscitaEl || !rientroEl || !kmEl) return;

    const uscita = parseNumeroKmModifica(uscitaEl.value);
    const rientro = parseNumeroKmModifica(rientroEl.value);
    if (uscita === null || rientro === null) return;

    kmEl.value = formattaKmCalcolatoModifica(rientro - uscita);
}

function aggiornaDettagliMezzoServizio(idPrefix) {
    const mezzoEl = document.getElementById(`${idPrefix}-mezzo`);
    const automezzo = trovaAutomezzoModifica(mezzoEl?.value || '');

    const dotazioneEl = document.getElementById(`${idPrefix}-dotazione`);
    if (dotazioneEl) dotazioneEl.value = (automezzo?.dotazione || '').trim();

    applicaStileScadenzaCampo(`${idPrefix}-scadenza-ztl`, automezzo?.scadenza_ztl || '');
    applicaStileScadenzaCampo(`${idPrefix}-scadenza-assicurazione`, automezzo?.scadenza_assicurazione || '');
    applicaStileScadenzaCampo(`${idPrefix}-scadenza-revisione`, automezzo?.scadenza_revisione || '');

    const noteEl = document.getElementById(`${idPrefix}-note-mezzo`);
    if (noteEl) noteEl.value = automezzo?.note_mezzo || '';
}

function isPulsanteApriPrincipaleSerie(el) {
    return el?.classList?.contains('ns-btn-apri-principale-serie');
}

function campoDonazioneRicevutaSerie(el) {
    const id = String(el?.id || '');
    return id.endsWith('-pagamento')
        || id.endsWith('-numero-ricevuta')
        || id.endsWith('-data-ricevuta');
}

function bloccaSezionePagamentoSeSerie(idPrefix) {
    const sezione = document.querySelector(
        `#form-${idPrefix}-servizio .ns-section-pagamento.mod-pagamento-serie-bloccato`
    );
    if (!sezione) return false;

    sezione.querySelectorAll('.ns-pagamento-quick-btns, .ns-pagamento-azioni-destra').forEach((el) => {
        el.hidden = true;
    });
    sezione.querySelectorAll('input, select, textarea, button').forEach((el) => {
        if (isPulsanteApriPrincipaleSerie(el) || campoDonazioneRicevutaSerie(el)) {
            el.disabled = false;
            if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') el.readOnly = false;
            return;
        }
        if (el.tagName === 'BUTTON') {
            el.disabled = true;
            return;
        }
        el.disabled = true;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            el.readOnly = true;
        }
    });
    return true;
}

export function abilitaPulsantiApriPrincipaleSerie(root) {
    (root || document).querySelectorAll('.ns-btn-apri-principale-serie').forEach((btn) => {
        btn.disabled = false;
    });
}

async function apriServizioPrincipaleSerie(idPrincipale) {
    const id = parseInt(idPrincipale, 10);
    if (!id || Number.isNaN(id)) return;

    const solaLettura = solaLetturaAttiva;
    const modalCompleta = document.getElementById('modal-completa');
    if (modalCompleta?.style.display === 'flex') {
        modalCompleta.style.display = 'none';
        modalCompleta.setAttribute('aria-hidden', 'true');
    }

    await apriModalModifica(id, {
        solaLettura,
        apriSezionePagamento: true,
        avvisoIniziale:
            'Questo è il servizio principale della serie.\n\n' +
            'Modifica qui stato incasso e data incasso: al salvataggio verranno copiati sugli altri servizi della serie.'
    });
}

export async function propagaIncassoSerieDaPayload(payload, servizioOriginale) {
    const origine = servizioOriginale || payload;
    if (!isServizioSeriePrincipale(origine)) return 0;
    const invoke = getInvokeFn();
    if (!isTauriEnv() || !invoke || !payload?.id) return 0;
    try {
        const n = await invoke('aggiorna_incasso_serie_servizi', {
            idPrincipale: payload.id,
            statoIncasso: payload.stato_incasso || '',
            dataBonifico: payload.data_bonifico || '',
            numeroRicevuta: '',
            dataRicevuta: '',
            modificatoDa: payload.modificato_da || formatoAccountSessione() || null
        });
        return Number(n) || 0;
    } catch (err) {
        console.warn('Aggiornamento incasso serie:', err);
        return 0;
    }
}

export function setupFormServizioListeners(idPrefix = 'mod') {
    trattaTargetPrefix = idPrefix;
    const hiddenTrattaId = `${idPrefix}-tratta-fuori-asti`;
    let kmHintMod = null;

    const rinfrescaKmDopoRimozioneTratta = () => {
        kmHintMod?.refresh?.({ tratta: null });
    };

    setupPulsantiTipoServizioForm(idPrefix);

    document.querySelectorAll(`[data-serv-importo="${idPrefix}"]`).forEach(btn => {
        btn.addEventListener('click', () => {
            const tipo = btn.getAttribute('data-importo');
            const campo = document.getElementById(`${idPrefix}-pagamento`);
            const statoIncasso = document.getElementById(`${idPrefix}-stato-incasso`);
            if (!campo) return;

            // Qualsiasi bottone importo cambia la donazione → togli tratta / tariffa
            avvisaSeTrattaRimossaModifica(rimuoviTrattaDalForm(hiddenTrattaId));
            rinfrescaKmDopoRimozioneTratta();
            rimuoviRiepilogoTariffaDalForm(`${idPrefix}-tariffa-calcolata`);

            document.querySelectorAll(`[data-serv-importo="${idPrefix}"]`).forEach(b => b.classList.remove('ns-btn-importo-attivo'));
            btn.classList.add('ns-btn-importo-attivo');

            if (tipo === 'GRATIS') {
                campo.value = '0,00 €';
                if (statoIncasso) statoIncasso.value = 'GRATIS';
                campo.readOnly = true;
            } else if (tipo === 'tariffa1' || tipo === '10') {
                campo.value = formatEuroItalianoModifica(getTariffeDonazione().tariffa1);
                if (statoIncasso) statoIncasso.value = 'DA INCASSARE';
                campo.readOnly = true;
            } else if (tipo === 'tariffa2' || tipo === '15') {
                campo.value = formatEuroItalianoModifica(getTariffeDonazione().tariffa2);
                if (statoIncasso) statoIncasso.value = 'DA INCASSARE';
                campo.readOnly = true;
            } else if (tipo === 'LIBERO') {
                campo.readOnly = false;
                campo.focus();
            }
        });
    });

    const campoPagamento = document.getElementById(`${idPrefix}-pagamento`);
    if (campoPagamento) {
        campoPagamento.addEventListener('blur', () => {
            if (campoPagamento.readOnly) return;
            const testo = campoPagamento.value.trim();
            if (testo) campoPagamento.value = formatEuroItalianoModifica(testo);
        });
        campoPagamento.addEventListener('focus', () => {
            if (campoPagamento.readOnly) return;
            campoPagamento.value = campoPagamento.value.replace(/€/g, '').trim();
        });
        const onCambioDonazione = () => {
            if (campoPagamento.readOnly) return;
            if (ignoraCambioPagamentoPerTrattaMod) return;
            avvisaSeTrattaRimossaModifica(rimuoviTrattaDalForm(hiddenTrattaId));
            rinfrescaKmDopoRimozioneTratta();
            rimuoviRiepilogoTariffaDalForm(`${idPrefix}-tariffa-calcolata`);
        };
        campoPagamento.addEventListener('input', onCambioDonazione);
        campoPagamento.addEventListener('change', onCambioDonazione);
    }

    document.getElementById(`${idPrefix}-km-uscita`)?.addEventListener('input', () => aggiornaKmCalcolatoServizio(idPrefix));
    document.getElementById(`${idPrefix}-km-uscita`)?.addEventListener('blur', () => {
        const campo = document.getElementById(`${idPrefix}-km-uscita`);
        if (!campo || campo.readOnly || campo.disabled) return;
        verificaKmUscitaServizio(idPrefix);
    });
    document.getElementById(`${idPrefix}-km-rientro`)?.addEventListener('input', () => aggiornaKmCalcolatoServizio(idPrefix));
    document.getElementById(`${idPrefix}-mezzo`)?.addEventListener('change', async () => {
        precaricaKmMemorizzati(idPrefix);
        aggiornaDettagliMezzoServizio(idPrefix);
        await controllaMezzoGiaUsatoNellaDataModifica(idPrefix);
    });
    document.getElementById(`${idPrefix}-data-prelievo`)?.addEventListener('change', async () => {
        precaricaKmMemorizzati(idPrefix);
        await controllaMezzoGiaUsatoNellaDataModifica(idPrefix);
    });
    document.getElementById(`${idPrefix}-data-prelievo`)?.addEventListener('input', async () => {
        precaricaKmMemorizzati(idPrefix);
        await controllaMezzoGiaUsatoNellaDataModifica(idPrefix);
    });
    precaricaKmMemorizzati(idPrefix);
    kmHintMod = collegaHintKmOperatore({
        hintId: `${idPrefix}-operatore-km-hint`,
        operatoreId: `${idPrefix}-operatore`,
        dataId: `${idPrefix}-data-prelievo`,
        getInvoke: getInvokeFn,
        isTauri: isTauriEnv,
        mostraAvviso: mostraAvvisoModifica,
        getTrattaCorrente: () => leggiTrattaDalDom(`${idPrefix}-tratta-fuori-asti`),
        getStatoServizio: () => document.getElementById(`${idPrefix}-stato-servizio`)?.value || '',
        getKmReali: () => document.getElementById(`${idPrefix}-km`)?.value || '',
        getEscludiId: () => servizioInModifica?.id || '',
        getRichiedente: () => document.getElementById(`${idPrefix}-richiedente`)?.value || ''
    });

    document.getElementById(`${idPrefix}-btn-tratta-fuori-asti`)?.addEventListener('click', () => {
        trattaTargetPrefix = idPrefix;
        apriFinestraSelezioneTratta();
    });

    document.getElementById(`${idPrefix}-btn-calcola-tariffa`)?.addEventListener('click', async () => {
        const hiddenTrattaIdBtn = `${idPrefix}-tratta-fuori-asti`;
        const hiddenTariffaId = `${idPrefix}-tariffa-calcolata`;
        const kmVal = document.getElementById(`${idPrefix}-km`)?.value || '';
        await apriCalcolaTariffa({
            getInvoke: getInvokeFn,
            isTauri: isTauriEnv,
            chilometriIniziali: kmVal,
            onConferma: (totale, dettaglio) => {
                avvisaSeTrattaRimossaModifica(rimuoviTrattaDalForm(hiddenTrattaIdBtn));
                rinfrescaKmDopoRimozioneTratta();
                const campo = document.getElementById(`${idPrefix}-pagamento`);
                const statoIncasso = document.getElementById(`${idPrefix}-stato-incasso`);
                if (!campo) return;
                document.querySelectorAll(`[data-serv-importo="${idPrefix}"]`).forEach((b) => {
                    b.classList.remove('ns-btn-importo-attivo');
                });
                campo.value = formatEuroCalcolaTariffa(totale);
                campo.readOnly = false;
                if (statoIncasso && String(statoIncasso.value || '').toUpperCase() === 'GRATIS') {
                    statoIncasso.value = 'DA INCASSARE';
                }
                applicaRiepilogoTariffaNelDom(dettaglio, { hiddenId: hiddenTariffaId });
            }
        });
    });

    setupListenerTrattaPerFormServizio();
    bloccaSezionePagamentoSeSerie(idPrefix);
    document.querySelector(`#form-${idPrefix}-servizio .ns-btn-apri-principale-serie`)
        ?.addEventListener('click', (e) => {
            e.preventDefault();
            const id = parseInt(e.currentTarget.getAttribute('data-id-principale'), 10);
            apriServizioPrincipaleSerie(id);
        });
}

function chiediSiNoModifica(messaggio) {
    return new Promise((resolve) => {
        const overlay = document.getElementById('mod-dialog-sino');
        const msgEl = document.getElementById('mod-dialog-sino-messaggio');
        const btnSi = document.getElementById('mod-dialog-sino-si');
        const btnNo = document.getElementById('mod-dialog-sino-no');

        if (!overlay || !msgEl || !btnSi || !btnNo) {
            resolve(window.confirm(messaggio));
            return;
        }

        msgEl.textContent = messaggio;
        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');

        const chiudi = (risposta) => {
            btnSi.disabled = true;
            btnNo.disabled = true;
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            window.setTimeout(() => {
                btnSi.disabled = false;
                btnNo.disabled = false;
                resolve(risposta);
            }, 150);
        };

        const onSi = (event) => {
            event.preventDefault();
            event.stopPropagation();
            btnSi.removeEventListener('click', onSi);
            btnNo.removeEventListener('click', onNo);
            chiudi(true);
        };

        const onNo = (event) => {
            event.preventDefault();
            event.stopPropagation();
            btnSi.removeEventListener('click', onSi);
            btnNo.removeEventListener('click', onNo);
            chiudi(false);
        };

        btnSi.addEventListener('click', onSi);
        btnNo.addEventListener('click', onNo);
    });
}

async function applicaTrattaSelezionataAlForm(idPrefix, tratta) {
    if (!idPrefix || !tratta) return;
    if (!document.getElementById(`${idPrefix}-tratta-fuori-asti`)) return;

    let conRuolo = { ...tratta };
    ignoraCambioPagamentoPerTrattaMod = true;
    try {
        const dove = await chiediPartenzaOArrivo();
        conRuolo = { ...tratta, ruolo: dove };
        compilaCampiLocalitaDaTratta(conRuolo, dove, idPrefix);
    } catch (err) {
        console.warn('Scelta partenza/arrivo tratta (modifica):', err);
    }

    applicaRiepilogoTrattaNelDom(conRuolo, { hiddenId: `${idPrefix}-tratta-fuori-asti` });
    rimuoviRiepilogoTariffaDalForm(`${idPrefix}-tariffa-calcolata`);

    const motivazioneFuori = await chiediSiNoModifica('La motivazione è TRASPORTO EXTRA CITTADINO?');
    if (motivazioneFuori) {
        const campoMotivazione = document.getElementById(`${idPrefix}-motivazione`);
        if (campoMotivazione) campoMotivazione.value = 'TRASPORTO EXTRA CITTADINO';
    }

    const campo = document.getElementById(`${idPrefix}-pagamento`);
    if (campo && conRuolo.totale != null && String(conRuolo.totale).trim() !== '') {
        campo.value = formatEuroItalianoModifica(conRuolo.totale);
        campo.readOnly = false;
    }

    window.setTimeout(() => {
        ignoraCambioPagamentoPerTrattaMod = false;
    }, 300);

    const op = document.getElementById(`${idPrefix}-operatore`)?.value || '';
    const data = document.getElementById(`${idPrefix}-data-prelievo`)?.value || '';
    const hintEl = document.getElementById(`${idPrefix}-operatore-km-hint`);
    if (op && data) {
        const ctx = {
            tratta: conRuolo,
            statoServizio: document.getElementById(`${idPrefix}-stato-servizio`)?.value || '',
            kmReali: document.getElementById(`${idPrefix}-km`)?.value || '',
            escludiId: servizioInModifica?.id || '',
            richiedente: document.getElementById(`${idPrefix}-richiedente`)?.value || '',
            comuneDestinazione: document.getElementById(`${idPrefix}-comune-destinazione`)?.value || '',
            comunePrelievo: document.getElementById(`${idPrefix}-comune-prelievo`)?.value || ''
        };
        aggiornaHintKmOperatore({
            el: hintEl,
            operatore: op,
            dataPrelievo: data,
            getInvoke: getInvokeFn,
            isTauri: isTauriEnv,
            ...ctx
        });
        avvisaSeLimiteKmOperatore({
            getInvoke: getInvokeFn,
            isTauri: isTauriEnv,
            operatore: op,
            dataPrelievo: data,
            ...ctx,
            mostraAvviso: mostraAvvisoModifica,
            chiaveEl: hintEl
        }).catch(() => {});
    }
}

async function setupListenerTrattaPerFormServizio() {
    if (listenerTrattaFormAttivo) return;
    listenerTrattaFormAttivo = true;
    await onTrattaFuoriAstiSelezionata((tratta) => {
        const modVisibile = document.getElementById('modal-modifica')?.style.display === 'flex';
        const compVisibile = document.getElementById('modal-completa')?.style.display === 'flex';
        if (!modVisibile && !compVisibile) return;

        let prefix = trattaTargetPrefix;
        if (prefix === 'mod' && !modVisibile) prefix = null;
        if (prefix === 'comp' && !compVisibile) prefix = null;
        if (!prefix) {
            if (compVisibile && document.getElementById('comp-tratta-fuori-asti')) prefix = 'comp';
            else if (modVisibile && document.getElementById('mod-tratta-fuori-asti')) prefix = 'mod';
        }
        if (!prefix) return;
        applicaTrattaSelezionataAlForm(prefix, tratta);
    });
}

function aggiornaPulsantiTipoServizioForm(idPrefix) {
    const select = document.getElementById(`${idPrefix}-tipo-servizio`);
    const valore = String(select?.value || '').trim().toUpperCase();
    document.querySelectorAll(`[data-serv-tipo="${idPrefix}"]`).forEach((btn) => {
        const tipo = String(btn.getAttribute('data-tipo') || '').toUpperCase();
        btn.classList.toggle('ns-btn-tipo-attivo', tipo !== '' && tipo === valore);
    });
}

/**
 * Modale: di chi sarà la carrozzina?
 * @returns {Promise<'SOCIO'|'AUSER'|null>}
 */
function chiediCarrozzinaSocioOAuserModifica() {
    return new Promise((resolve) => {
        const overlay = document.getElementById('mod-dialog-carrozzina');
        const btnSocio = document.getElementById('mod-dialog-btn-carrozzina-socio');
        const btnAuser = document.getElementById('mod-dialog-btn-carrozzina-auser');

        if (!overlay || !btnSocio || !btnAuser) {
            const scelta = window.prompt('DI CHI SARÀ LA CARROZZINA? (SOCIO / AUSER)', 'SOCIO');
            const v = String(scelta || '').trim().toUpperCase();
            resolve(v === 'SOCIO' || v === 'AUSER' ? v : null);
            return;
        }

        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');

        const chiudi = (risposta) => {
            btnSocio.disabled = true;
            btnAuser.disabled = true;
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            window.setTimeout(() => {
                btnSocio.disabled = false;
                btnAuser.disabled = false;
                resolve(risposta);
            }, 150);
        };

        const onSocio = (event) => {
            event.preventDefault();
            event.stopPropagation();
            btnSocio.removeEventListener('click', onSocio);
            btnAuser.removeEventListener('click', onAuser);
            chiudi('SOCIO');
        };

        const onAuser = (event) => {
            event.preventDefault();
            event.stopPropagation();
            btnSocio.removeEventListener('click', onSocio);
            btnAuser.removeEventListener('click', onAuser);
            chiudi('AUSER');
        };

        btnSocio.addEventListener('click', onSocio);
        btnAuser.addEventListener('click', onAuser);
    });
}

async function onClickTipoServizioRapidoForm(idPrefix, tipo) {
    const selectTipo = document.getElementById(`${idPrefix}-tipo-servizio`);
    const selectCarr = document.getElementById(`${idPrefix}-carrozzina`);
    if (!selectTipo || selectTipo.disabled) return;

    const valore = String(tipo || '').trim().toUpperCase();
    if (valore !== 'STANDARD' && valore !== 'SOLLEVATORE') return;

    selectTipo.value = valore;
    selectTipo.dispatchEvent(new Event('change', { bubbles: true }));
    aggiornaPulsantiTipoServizioForm(idPrefix);

    if (valore === 'STANDARD') {
        if (selectCarr && !selectCarr.disabled) selectCarr.value = '';
        return;
    }

    const scelta = await chiediCarrozzinaSocioOAuserModifica();
    if (scelta && selectCarr && !selectCarr.disabled) {
        selectCarr.value = scelta;
        selectCarr.dispatchEvent(new Event('change', { bubbles: true }));
    }
}

function setupPulsantiTipoServizioForm(idPrefix) {
    document.getElementById(`${idPrefix}-btn-tipo-standard`)?.addEventListener('click', () => {
        onClickTipoServizioRapidoForm(idPrefix, 'STANDARD');
    });
    document.getElementById(`${idPrefix}-btn-tipo-sollevatore`)?.addEventListener('click', () => {
        onClickTipoServizioRapidoForm(idPrefix, 'SOLLEVATORE');
    });
    document.getElementById(`${idPrefix}-tipo-servizio`)?.addEventListener('change', () => {
        aggiornaPulsantiTipoServizioForm(idPrefix);
    });
    aggiornaPulsantiTipoServizioForm(idPrefix);
}

function setupFormModificaListeners() {
    setupFormServizioListeners('mod');
}

function getValoreModifica(id) {
    const el = document.getElementById(id);
    return el ? el.value.trim() : '';
}

export function raccogliPayloadServizio(idPrefix = 'mod') {
    const get = (suffix) => getValoreModifica(`${idPrefix}-${suffix}`);
    const noteUtente = document.getElementById(`${idPrefix}-note-fine-servizio`)?.value || '';
    const tratta = leggiTrattaDalDom(`${idPrefix}-tratta-fuori-asti`);
    return {
        id: parseInt(get('id'), 10),
        data_prelievo: valoreDaInputData(get('data-prelievo')),
        idsocio: get('idsocio'),
        socio_trasportato: get('socio-trasportato'),
        ora_inizio: get('ora-inizio'),
        comune_prelievo: get('comune-prelievo'),
        luogo_prelievo: get('luogo-prelievo'),
        tipo_servizio: get('tipo-servizio'),
        carrozzina: get('carrozzina'),
        richiedente: get('richiedente'),
        motivazione: get('motivazione'),
        ora_arrivo: valoreDaInputData(get('ora-arrivo')),
        comune_destinazione: get('comune-destinazione'),
        luogo_destinazione: get('luogo-destinazione'),
        pagamento: get('pagamento'),
        stato_incasso: get('stato-incasso'),
        operatore: get('operatore'),
        operatore_2: get('accompagnatore'),
        mezzo: get('mezzo'),
        tempo: get('tempo'),
        km: get('km'),
        km_uscita: get('km-uscita'),
        km_rientro: get('km-rientro'),
        tipo_pagamento: get('tipo-pagamento'),
        data_bonifico: valoreDaInputData(get('data-bonifico')),
        data_ricevuta: valoreDaInputData(get('data-ricevuta')),
        numero_ricevuta: get('numero-ricevuta'),
        stato_servizio: get('stato-servizio'),
        note_prelievo: document.getElementById(`${idPrefix}-note-prelievo`)?.value || '',
        note_arrivo: document.getElementById(`${idPrefix}-note-arrivo`)?.value || '',
        note_fine_servizio: mergeTariffaInNote(
            mergeTrattaInNote(noteUtente, tratta),
            leggiTariffaDalDom(`${idPrefix}-tariffa-calcolata`)
        ),
        archivia: get('archivia') === 'SI' ? 'SI' : 'NO',
        modificato_da: formatoAccountSessione() || null
    };
}

function raccogliPayloadModifica() {
    const payload = raccogliPayloadServizio('mod');
    if (!pagamentoSerieBloccato || !servizioInModifica) return payload;
    return {
        ...payload,
        stato_incasso: servizioInModifica.stato_incasso || '',
        tipo_pagamento: servizioInModifica.tipo_pagamento || '',
        data_bonifico: servizioInModifica.data_bonifico || ''
    };
}

function codiciDisponibilita(value) {
    if (!value) return [];
    return String(value)
        .split(/[,;]/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
}

/** La casella è spuntata se il valore arriva come true, SI, 1, e simili. */
function isFlagSpuntato(value) {
    if (value === true || value === 1) return true;
    const s = String(value ?? '').trim().toUpperCase();
    return s === 'SI' || s === 'SÌ' || s === 'TRUE' || s === '1'
        || s === 'YES' || s === 'Y' || s === 'S' || s === 'ATTIVO';
}

/** Operatore del servizio: caselle Operatore, Attivo e Autista tutte spuntate. */
function isAutistaAttivo(tesserato) {
    return isFlagSpuntato(tesserato?.operatore)
        && isFlagSpuntato(tesserato?.attivo)
        && codiciDisponibilita(tesserato?.disponibilita).includes('AUTISTA');
}

let caricaDatiInCorso = null;

export function caricaDatiModificaServizio() {
    if (caricaDatiInCorso) return caricaDatiInCorso;
    caricaDatiInCorso = eseguiCaricaDatiModificaServizio().finally(() => {
        caricaDatiInCorso = null;
    });
    return caricaDatiInCorso;
}

async function eseguiCaricaDatiModificaServizio() {
    const invoke = getInvokeFn();
    if (!isTauriEnv() || !invoke) return;

    try {
        await invoke('init_supabase_from_config').catch(() => {});

        const [tesserati, automezzi, statiServizio, richiedenti, tipiPagamento] = await Promise.all([
            invoke('get_all_tesserati'),
            invoke('get_all_automezzi'),
            invoke('get_all_stati_servizio').catch(err => {
                console.warn('Errore caricamento stati servizio:', err);
                return [];
            }),
            invoke('get_all_richiedenti').catch(err => {
                console.warn('Errore caricamento richiedenti:', err);
                return [];
            }),
            invoke('get_all_tipi_pagamento').catch(err => {
                console.warn('Errore caricamento tipi pagamento:', err);
                return [];
            })
        ]);

        allOperatori = (tesserati || []).filter((t) => isAutistaAttivo(t) && String(t.nominativo || '').trim());
        allAccompagnatori = (tesserati || []).filter((t) => {
            const codici = String(t.disponibilita || '')
                .split(/[,;]/)
                .map((s) => s.trim().toUpperCase())
                .filter(Boolean);
            return codici.includes('ACCOMPAGNATORE');
        });
        allAutomezzi = Array.isArray(automezzi) ? automezzi : [];
        allStatiServizio = Array.isArray(statiServizio)
            ? statiServizio.filter(s => String(s || '').trim())
            : [];
        allRichiedenti = Array.isArray(richiedenti)
            ? richiedenti.filter(r => String(r || '').trim())
            : [];
        allTipiPagamento = Array.isArray(tipiPagamento)
            ? tipiPagamento.filter(t => String(t || '').trim())
            : [];

        console.log(`Modifica servizio: ${allOperatori.length} operatori, ${allAccompagnatori.length} accompagnatori, ${allAutomezzi.length} mezzi, ${allStatiServizio.length} stati, ${allRichiedenti.length} richiedenti, ${allTipiPagamento.length} tipi pagamento`);
    } catch (error) {
        console.error('Errore caricamento dati modifica servizio:', error);
    }
}

function applicaModalitaSolaLettura(attiva) {
    solaLetturaAttiva = !!attiva;
    pagamentoModificabile = false;
    chiusuraModificabile = false;
    const modal = document.getElementById('modal-modifica');
    const btnElimina = document.getElementById('btn-elimina-modifica');
    const btnDuplica = document.getElementById('btn-duplica-modifica');
    const btnSalva = document.getElementById('btn-salva-modifica');
    const btnAnnulla = document.getElementById('btn-annulla-modifica');
    const btnModPag = document.getElementById('btn-modifica-pagamento');
    const body = document.getElementById('modal-modifica-body');

    if (modal) {
        modal.classList.toggle('modal-modifica-sola-lettura', solaLetturaAttiva);
        modal.classList.remove('modal-modifica-pagamento-edit');
        modal.classList.remove('modal-modifica-chiusura-edit');
    }
    if (btnElimina) btnElimina.hidden = solaLetturaAttiva;
    if (btnDuplica) btnDuplica.hidden = solaLetturaAttiva;
    if (btnSalva) btnSalva.hidden = solaLetturaAttiva;
    if (btnModPag) {
        btnModPag.hidden = !solaLetturaAttiva;
        btnModPag.textContent = azioneSolaLettura === 'km' ? 'MODIFICA KM' : 'MODIFICA PAGAMENTO';
    }
    if (btnAnnulla) btnAnnulla.textContent = solaLetturaAttiva ? 'CHIUDI' : 'ANNULLA';

    if (!solaLetturaAttiva || !body) return;

    body.querySelectorAll('.ns-section-pagamento').forEach(el => {
        el.classList.remove('mod-pagamento-editabile');
    });
    body.querySelectorAll('.ns-pagamento-quick-btns').forEach(el => {
        el.hidden = true;
    });
    body.querySelectorAll('.ns-pagamento-azioni-destra').forEach(el => {
        el.hidden = true;
    });
    body.querySelectorAll('.ns-tipo-servizio-azioni').forEach(el => {
        el.hidden = true;
    });
    body.querySelectorAll('input, select, textarea, button').forEach(el => {
        if (el.tagName === 'BUTTON') {
            el.disabled = true;
            return;
        }
        el.disabled = true;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            el.readOnly = true;
        }
    });
}

function applicaBloccoPagamentoSerie(servizio) {
    pagamentoSerieBloccato = isServizioSerieAggiuntivo(servizio);
    const body = document.getElementById('modal-modifica-body');
    const btnModPag = document.getElementById('btn-modifica-pagamento');
    const sezione = body?.querySelector('.ns-section-pagamento');

    if (!pagamentoSerieBloccato || !sezione) return;

    if (btnModPag && azioneSolaLettura !== 'km') btnModPag.hidden = true;

    sezione.querySelectorAll('.ns-pagamento-quick-btns, .ns-pagamento-azioni-destra').forEach((el) => {
        el.hidden = true;
    });
    sezione.querySelectorAll('input, select, textarea, button').forEach((el) => {
        if (isPulsanteApriPrincipaleSerie(el) || campoDonazioneRicevutaSerie(el)) {
            el.disabled = false;
            if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') el.readOnly = false;
            return;
        }
        if (el.tagName === 'BUTTON') {
            el.disabled = true;
            return;
        }
        el.disabled = true;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            el.readOnly = true;
        }
    });
}

function abilitaModificaPagamento() {
    if (!solaLetturaAttiva || pagamentoModificabile || pagamentoSerieBloccato) return;

    const body = document.getElementById('modal-modifica-body');
    const modal = document.getElementById('modal-modifica');
    const sezione = body?.querySelector('.ns-section-pagamento');
    if (!sezione) return;

    pagamentoModificabile = true;
    if (modal) modal.classList.add('modal-modifica-pagamento-edit');
    sezione.classList.add('mod-pagamento-editabile');

    sezione.querySelectorAll('.ns-pagamento-quick-btns').forEach(el => {
        el.hidden = false;
    });
    sezione.querySelectorAll('.ns-pagamento-azioni-destra').forEach(el => {
        el.hidden = false;
    });
    sezione.querySelectorAll('input, select, textarea, button').forEach(el => {
        el.disabled = false;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            // LIBERO gestisce readOnly sul campo importo; gli altri restano editabili
            if (!el.classList.contains('mod-input-scadenza')) {
                el.readOnly = false;
            }
        }
    });

    trattaTargetPrefix = 'mod';

    const btnModPag = document.getElementById('btn-modifica-pagamento');
    const btnSalva = document.getElementById('btn-salva-modifica');
    const title = document.getElementById('modal-modifica-title');
    if (btnModPag) btnModPag.hidden = true;
    if (btnSalva) btnSalva.hidden = false;
    if (title && servizioInModifica) {
        title.textContent = `SERVIZIO ${servizioInModifica.id || ''} — PAGAMENTO`;
    }

    sezione.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function abilitaModificaChiusura() {
    if (!solaLetturaAttiva || chiusuraModificabile || azioneSolaLettura !== 'km') return;

    const body = document.getElementById('modal-modifica-body');
    const modal = document.getElementById('modal-modifica');
    const sezione = body?.querySelector('.ns-section-chiusura');
    if (!sezione) return;

    chiusuraModificabile = true;
    if (modal) modal.classList.add('modal-modifica-chiusura-edit');
    sezione.classList.add('mod-chiusura-editabile');

    sezione.querySelectorAll('input, select, textarea').forEach((el) => {
        el.disabled = false;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            el.readOnly = false;
        }
    });

    const btnKm = document.getElementById('btn-modifica-pagamento');
    const btnSalva = document.getElementById('btn-salva-modifica');
    const title = document.getElementById('modal-modifica-title');
    if (btnKm) btnKm.hidden = true;
    if (btnSalva) btnSalva.hidden = false;
    if (title && servizioInModifica) {
        title.textContent = `SERVIZIO ${servizioInModifica.id || ''} — KM`;
    }

    sezione.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

export async function apriModalModifica(servizioId, options = {}) {
    const avvisoIniziale = options.avvisoIniziale || '';
    const solaLettura = !!options.solaLettura;
    const modal = document.getElementById('modal-modifica');
    const body = document.getElementById('modal-modifica-body');
    const title = document.getElementById('modal-modifica-title');
    if (!modal || !body) {
        console.error('Modale modifica servizio non trovato nel DOM');
        mostraErroreModifica('Errore: modale modifica non trovato nella pagina.');
        return;
    }

    const idNumerico = parseInt(servizioId, 10);
    if (!idNumerico || Number.isNaN(idNumerico)) {
        mostraErroreModifica('ID servizio non valido.');
        return;
    }

    const invoke = getInvokeFn();
    let servizio = trovaServizioLocal(servizioId);

    if (isTauriEnv() && invoke) {
        try {
            await invoke('init_supabase_from_config').catch(() => {});
            if (!allOperatori.length || !allAutomezzi.length || !allRichiedenti.length || !allTipiPagamento.length) {
                await caricaDatiModificaServizio();
            }
            servizio = await invoke('get_servizio_completo', { servizioId: idNumerico });
        } catch (error) {
            console.warn('Caricamento servizio da server:', error);
            if (!servizio) {
                mostraErroreModifica('Impossibile caricare il servizio: ' + (error.message || error));
                return;
            }
        }
    }

    if (!servizio) {
        mostraErroreModifica('Servizio non trovato.');
        return;
    }

    servizioInModifica = servizio;
    azioneSolaLettura = (solaLettura && options.modificaKm) ? 'km' : 'pagamento';
    if (title) {
        title.textContent = solaLettura
            ? `SERVIZIO ${servizio.id || ''}`
            : `MODIFICA SERVIZIO ${servizio.id || ''}`;
    }
    aggiornaEtichetteAudit('mod', servizio);
    await ensureTariffeDonazione(invoke);
    body.innerHTML = costruisciFormModifica(servizio);
    setupFormModificaListeners();
    applicaModalitaSolaLettura(solaLettura);
    applicaBloccoPagamentoSerie(servizio);
    abilitaPulsantiApriPrincipaleSerie(body);

    if (options.apriSezionePagamento) {
        const sezione = body.querySelector('.ns-section-pagamento');
        sezione?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (solaLettura && !isServizioSerieAggiuntivo(servizio)) {
            abilitaModificaPagamento();
        }
    }

    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');

    if (avvisoIniziale) {
        await mostraAvvisoModifica(avvisoIniziale);
    }
}

export function chiudiModalModifica() {
    const modal = document.getElementById('modal-modifica');
    if (!modal) return;
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
    servizioInModifica = null;
    pagamentoModificabile = false;
    chiusuraModificabile = false;
    azioneSolaLettura = 'pagamento';
    pagamentoSerieBloccato = false;
    if (solaLetturaAttiva) {
        applicaModalitaSolaLettura(false);
    } else {
        const btnModPag = document.getElementById('btn-modifica-pagamento');
        if (btnModPag) btnModPag.hidden = true;
        modal.classList.remove('modal-modifica-pagamento-edit');
        modal.classList.remove('modal-modifica-chiusura-edit');
    }
}

async function eliminaServizioModifica() {
    const id = parseInt(servizioInModifica?.id, 10);
    if (!id || Number.isNaN(id)) {
        mostraErroreModifica('ID servizio non valido.');
        return;
    }

    const conferma = await chiediConfermaEliminaModifica();
    if (!conferma) return;

    const btnElimina = document.getElementById('btn-elimina-modifica');
    if (btnElimina) btnElimina.disabled = true;

    try {
        const invoke = getInvokeFn();
        if (isTauriEnv() && invoke) {
            await invoke('init_supabase_from_config').catch(() => {});
            await invoke('delete_servizio', { servizioId: id });
            await onDeleteSuccess(id);
            chiudiModalModifica();
        } else {
            await onDeleteSuccess(id);
            chiudiModalModifica();
        }
    } catch (error) {
        console.error('Errore eliminazione servizio:', error);
        mostraErroreModifica('Errore nell\'eliminazione: ' + (error.message || error));
    } finally {
        if (btnElimina) btnElimina.disabled = false;
    }
}

async function duplicaServizioModifica() {
    const id = parseInt(servizioInModifica?.id, 10);
    if (!id || Number.isNaN(id)) {
        mostraErroreModifica('ID servizio non valido.');
        return;
    }

    const opzioni = await chiediOpzioniDuplicazione();
    if (!opzioni) return;

    const btnDuplica = document.getElementById('btn-duplica-modifica');
    if (btnDuplica) btnDuplica.disabled = true;

    try {
        const invoke = getInvokeFn();
        if (isTauriEnv() && invoke) {
            await invoke('init_supabase_from_config').catch(() => {});
            const creatoDa = await risolviAccountCollegato(invoke);
            const nuovoId = await invoke('duplicate_servizio', {
                servizioId: id,
                opzioni,
                creatoDa: creatoDa || null
            });
            const nuovoServizio = await invoke('get_servizio_completo', { servizioId: nuovoId });
            await onSaveSuccess(nuovoServizio);
            chiudiModalModifica();
            await apriModalModifica(nuovoId, {
                avvisoIniziale:
                    'Servizio duplicato. Imposta la nuova data di prelievo e controlla i dati prima di salvare.'
            });
        } else {
            mostraErroreModifica('Duplicazione disponibile solo con connessione al database.');
        }
    } catch (error) {
        console.error('Errore duplicazione servizio:', error);
        mostraErroreModifica('Errore nella duplicazione: ' + (error.message || error));
    } finally {
        if (btnDuplica) btnDuplica.disabled = false;
    }
}

function parseKmConfrontoModifica(raw) {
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

function formattaKmMemorizzatiModifica(n) {
    const arrotondato = Math.round(n * 100) / 100;
    if (Number.isInteger(arrotondato)) return String(arrotondato);
    return String(arrotondato).replace('.', ',');
}

function chiediKmUscitaDiversiModifica(kmMemorizzati) {
    return new Promise((resolve) => {
        const overlay = document.getElementById('mod-dialog-km');
        const messaggio = document.getElementById('mod-dialog-km-messaggio');
        const btnUsa = document.getElementById('mod-dialog-km-usa');
        const btnIgnora = document.getElementById('mod-dialog-km-ignora');
        if (!overlay || !messaggio || !btnUsa || !btnIgnora) {
            resolve('ignora');
            return;
        }

        messaggio.textContent = `KM IN USCITA DIVERSI DA ULTIMI KM IN RIENTRO (${formattaKmMemorizzatiModifica(kmMemorizzati)})`;
        overlay.hidden = false;
        overlay.setAttribute('aria-hidden', 'false');
        // Il clic che fa uscire dal campo non deve chiudere subito l'avviso.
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

let verificaKmInCorso = null;
let kmUscitaIgnorato = null;
let kmMemorizzatiCache = null;
let kmMemorizzatiToken = 0;

function chiaveKmMemorizzati(idPrefix) {
    return [
        idPrefix,
        getValoreModifica(`${idPrefix}-mezzo`),
        String(parseInt(getValoreModifica(`${idPrefix}-id`), 10) || 0),
        valoreDaInputData(getValoreModifica(`${idPrefix}-data-prelievo`))
    ].join('|');
}

function precaricaKmMemorizzati(idPrefix) {
    const chiave = chiaveKmMemorizzati(idPrefix);
    if (kmMemorizzatiCache && kmMemorizzatiCache.chiave === chiave) {
        return kmMemorizzatiCache.promise;
    }

    const mezzo = getValoreModifica(`${idPrefix}-mezzo`);
    const invoke = getInvokeFn();
    const token = ++kmMemorizzatiToken;
    const promise = (async () => {
        if (!mezzo || !isTauriEnv() || typeof invoke !== 'function') return null;
        await invoke('init_supabase_from_config').catch(() => {});
        const risposta = await invoke('get_ultimo_km_rientro_precedente', {
            mezzo,
            escludiId: parseInt(getValoreModifica(`${idPrefix}-id`), 10) || 0,
            dataServizio: valoreDaInputData(getValoreModifica(`${idPrefix}-data-prelievo`))
        });
        const km = Number(risposta?.km);
        return Number.isFinite(km) && km > 0 ? km : null;
    })().then((km) => {
        if (kmMemorizzatiCache && kmMemorizzatiCache.token === token) {
            kmMemorizzatiCache.km = km;
            kmMemorizzatiCache.pronto = true;
        }
        return km;
    }).catch((error) => {
        console.warn('Controllo km precedenti:', error);
        if (kmMemorizzatiCache && kmMemorizzatiCache.token === token) {
            kmMemorizzatiCache.km = null;
            kmMemorizzatiCache.pronto = true;
        }
        return null;
    });

    kmMemorizzatiCache = { chiave, token, promise, pronto: false, km: null };
    return promise;
}

export function verificaKmUscitaServizio(idPrefix = 'mod') {
    if (verificaKmInCorso) return verificaKmInCorso;
    verificaKmInCorso = eseguiVerificaKmUscita(idPrefix).finally(() => {
        verificaKmInCorso = null;
    });
    return verificaKmInCorso;
}

async function eseguiVerificaKmUscita(idPrefix) {
    const campo = document.getElementById(`${idPrefix}-km-uscita`);
    const kmInseriti = parseKmConfrontoModifica(campo?.value);
    const mezzo = getValoreModifica(`${idPrefix}-mezzo`);
    if (kmInseriti == null || !mezzo) return 'procedi';

    const chiave = chiaveKmMemorizzati(idPrefix);
    let memorizzati = null;
    if (kmMemorizzatiCache && kmMemorizzatiCache.chiave === chiave && kmMemorizzatiCache.pronto) {
        memorizzati = kmMemorizzatiCache.km;
    } else {
        try {
            memorizzati = await precaricaKmMemorizzati(idPrefix);
        } catch (error) {
            console.warn('Controllo km precedenti:', error);
            return 'procedi';
        }
    }

    if (memorizzati == null || Math.abs(kmInseriti - memorizzati) < 0.01) {
        kmUscitaIgnorato = null;
        return 'procedi';
    }

    if (
        kmUscitaIgnorato
        && kmUscitaIgnorato.prefix === idPrefix
        && Math.abs(kmUscitaIgnorato.inseriti - kmInseriti) < 0.01
        && Math.abs(kmUscitaIgnorato.memorizzati - memorizzati) < 0.01
    ) {
        return 'procedi';
    }

    const scelta = await chiediKmUscitaDiversiModifica(memorizzati);
    if (scelta === 'usa' && campo) {
        campo.value = formattaKmMemorizzatiModifica(memorizzati);
        campo.dispatchEvent(new Event('input', { bubbles: true }));
        kmUscitaIgnorato = null;
        return 'procedi';
    }
    if (scelta === 'ignora') {
        kmUscitaIgnorato = { prefix: idPrefix, inseriti: kmInseriti, memorizzati };
        return 'procedi';
    }
    return 'annulla';
}

async function salvaModificaServizio() {
    const esitoKm = await verificaKmUscitaServizio('mod');
    if (esitoKm === 'annulla') return;

    const payload = raccogliPayloadModifica();
    if (!payload.id || Number.isNaN(payload.id)) {
        mostraErroreModifica('ID servizio non valido.');
        return;
    }

    const btnSalva = document.getElementById('btn-salva-modifica');
    if (btnSalva) btnSalva.disabled = true;

    try {
        const invoke = getInvokeFn();
        if (isTauriEnv() && invoke) {
            await invoke('init_supabase_from_config').catch(() => {});
            const account = await risolviAccountCollegato(invoke);
            if (account) payload.modificato_da = account;
            await invoke('update_servizio_completo', { payload });
            const extraSerie = await propagaIncassoSerieDaPayload(payload, servizioInModifica);
            const aggiornato = await invoke('get_servizio_completo', { servizioId: payload.id });
            await onSaveSuccess(aggiornato, payload);
            if (extraSerie > 0) {
                await mostraAvvisoModifica(
                    `Stato incasso e data incasso aggiornati anche su ${extraSerie} servizi della serie.`
                );
            }
            chiudiModalModifica();
        } else {
            const demo = { ...servizioInModifica, ...payload, id: String(payload.id) };
            await onSaveSuccess(demo, payload);
            chiudiModalModifica();
        }
    } catch (error) {
        console.error('Errore salvataggio servizio:', error);
        mostraErroreModifica('Errore nel salvataggio: ' + (error.message || error));
    } finally {
        if (btnSalva) btnSalva.disabled = false;
    }
}

export function setupModaleModifica() {
    injectModaleModificaMarkup();

    document.getElementById('btn-annulla-modifica')?.addEventListener('click', chiudiModalModifica);
    document.getElementById('btn-salva-modifica')?.addEventListener('click', salvaModificaServizio);
    document.getElementById('btn-elimina-modifica')?.addEventListener('click', eliminaServizioModifica);
    document.getElementById('btn-duplica-modifica')?.addEventListener('click', duplicaServizioModifica);
    document.getElementById('btn-modifica-pagamento')?.addEventListener('click', () => {
        if (azioneSolaLettura === 'km') abilitaModificaChiusura();
        else abilitaModificaPagamento();
    });
    document.getElementById('mod-dialog-mezzo-occupato-chiudi')
        ?.addEventListener('click', chiudiModaleMezzoOccupatoModifica);

    const modal = document.getElementById('modal-modifica');
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) chiudiModalModifica();
        });
    }

    document.addEventListener('keydown', (e) => {
        const dialogKm = document.getElementById('mod-dialog-km');
        if (dialogKm && !dialogKm.hidden) return;
        if (e.key === 'Escape' && modal?.style.display === 'flex') {
            chiudiModalModifica();
        }
    });
}
